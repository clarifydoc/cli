/**
 * Minimal worker pool for per-file analysis. Each worker handles one task at
 * a time (the work is CPU-bound) and is sent the next when it answers, until
 * `finish` hands out all that is left. An ordinary error in a file is caught
 * inside the worker (`analyzeFileOutcome` settles with null). A worker that
 * DIES on a file — out of memory, killed past the per-file deadline, exited —
 * settles that file as failed (`FailedFile`) and is replaced: the file is
 * never re-run in-process, where the same file would take the whole run down
 * with it, and one pathological file cannot hang a run. After `finish` it is
 * not replaced, and everything it still held fails with it (the buffers went
 * along). The deadline runs from the moment a worker takes the file up (its
 * `begin` message), so a fresh worker's start-up is not the file's time. Only
 * when workers cannot run at all (the first ones die before taking up any
 * file, or none can be started again) do tasks go through the in-process
 * fallback.
 *
 * A pool holds V8's heap growth bound (`boundHeapGrowth`) while it runs, because each worker has its own heap and
 * V8's headroom made eight workers hold several times what they used.
 */
import { Worker } from "worker_threads";
import os from "os";
import v8 from "v8";
import { visibleName } from "./visible-text.js";
import type { FileTask, FileResult, SkippedFile } from "./file-analyzer.js";

/** A file its worker died on, and why: the run goes on without it. */
export interface FailedFile {
  failed: string;
}

/** What a pool needs of a task: the file it is about, to say which one a worker died on. */
export interface PoolTask {
  file: { relativePath: string };
}

/** What one task settles with: its result (for a file: an analysis, or a file its plugin refused when the task asks), a file that killed its worker, or nothing. */
type Outcome<R> = R | FailedFile | null;

interface Pending<T, R> {
  id: number;
  task: T;
  /** Buffers of the task that change hands instead of being copied. */
  transfer?: ArrayBuffer[];
  resolve: (r: Outcome<R>) => void;
  timer?: ReturnType<typeof setTimeout>;
}

/**
 * How far past its live size a heap may grow before the next full collection, as V8's
 * `--heap-growing-percent`, while a pool or a run holds the bound (`CLARIFYDOC_HEAP_GROWING_PERCENT`, `0` leaves V8's own).
 * V8 sizes that headroom for throughput — up to four times what survived the last collection — and every
 * worker has a heap of its own, so eight workers reading large files held several times the memory their
 * files needed: a mostly-C repository peaked at 10 GB, at 50 % 6 GB, in the same time. A collection
 * never changes what a file reads as.
 */
const HEAP_GROWING_PERCENT = heapGrowingPercentFromEnv();

function heapGrowingPercentFromEnv(): number {
  const raw = process.env.CLARIFYDOC_HEAP_GROWING_PERCENT;
  const n = raw === undefined || raw === "" ? NaN : Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : 50;
}

/** Pools and runs that hold the bound now: the first sets it, the last lifts it. */
let boundHolders = 0;

/** Whether the process was started with its own heap growth, which the bound then leaves alone. */
function heapGrowthGivenByUser(): boolean {
  return [...process.execArgv, process.env.NODE_OPTIONS ?? ""].some((a) => a.includes("heap-growing-percent"));
}

/**
 * Bounds the heap growth of this whole process, workers and main thread, until the returned function is called. A
 * pool holds it while it runs; an analysis holds it from start to end, because V8 sizes the headroom for
 * throughput: without a pool the token and DFA garbage of the file stage sits in it, and with one the garbage of
 * the passes that follow. Holders are counted, so pools within a run and analyses that overlap in one process lift
 * it once, after the last. Does nothing when the process was started with its own growth, or with
 * `CLARIFYDOC_HEAP_GROWING_PERCENT=0`.
 */
export function boundHeapGrowth(): () => void {
  if (HEAP_GROWING_PERCENT <= 0 || heapGrowthGivenByUser()) return () => undefined;
  if (boundHolders++ === 0) v8.setFlagsFromString(`--heap-growing-percent=${HEAP_GROWING_PERCENT}`);
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    // 0 is V8's own default: growth by its throughput heuristic.
    if (--boundHolders === 0) v8.setFlagsFromString("--heap-growing-percent=0");
  };
}

/**
 * The young generation a worker may grow to, in MB (`CLARIFYDOC_WORKER_YOUNG_MB`, `0` leaves V8's own).
 * Left to V8 a worker's young generation scales with the machine's memory and the extraction's short-lived
 * garbage (ANTLR tokens, trees) fills it, so eight workers held about 600 MB more than their live data on
 * a 4,000-file repository; at 16 MB the cold peak RSS of a pool run is 20-35 % lower for about 3 % more CPU.
 */
const WORKER_YOUNG_MB = youngFromEnv();

function youngFromEnv(): number {
  const raw = process.env.CLARIFYDOC_WORKER_YOUNG_MB;
  const n = raw === undefined || raw === "" ? NaN : Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : 16;
}

const WORKER_OPTIONS = WORKER_YOUNG_MB > 0 ? { resourceLimits: { maxYoungGenerationSizeMb: WORKER_YOUNG_MB } } : {};

/** How long one file may take in a worker before it is killed and reported failed. */
const DEFAULT_DEADLINE_MS = 180_000;

/** `CLARIFYDOC_FILE_DEADLINE_MS` (0 = none), else the default. */
function deadlineFromEnv(): number {
  const raw = process.env.CLARIFYDOC_FILE_DEADLINE_MS;
  const n = raw === undefined || raw === "" ? NaN : Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_DEADLINE_MS;
}

export interface PoolOptions {
  /** Per-file deadline in milliseconds; 0 turns it off. Default: `CLARIFYDOC_FILE_DEADLINE_MS`, else 180 s. */
  deadlineMs?: number;
  /** The worker script (tests); default `./analyze-worker.js` beside this module. */
  workerUrl?: URL;
}

/**
 * A fixed set of worker threads that run `analyzeFile` off the main thread.
 *
 * Create one with `AnalysisWorkerPool.create`; `run` hands a task to the next
 * idle worker and resolves with its result, and `destroy` terminates the
 * threads. See the module comment for what a dying worker does.
 */
export class AnalysisWorkerPool<T extends PoolTask = FileTask, R = FileResult | SkippedFile> {
  private workers: Worker[] = [];
  private idle: Worker[] = [];
  // Index-pointer queue per repo convention (no Array.shift()).
  private queue: Pending<T, R>[] = [];
  private queueHead = 0;
  /** What each worker has in hand, oldest first: one task, or several once `finish` handed out the queue. */
  private pending = new Map<Worker, Pending<T, R>[]>();
  /** Workers that answered their last task and are ending by themselves (`finish`). */
  private ending = new Set<Worker>();
  private finishing = false;
  private nextId = 0;
  /** Set once any worker has taken up a file: from then on a dead worker is its file's doing, not the pool's. */
  private started = false;
  private destroyed = false;
  /** Lets go of the heap-growth bound the pool holds while it runs. */
  private liftBound: () => void = () => undefined;
  private readonly fallback: (task: T) => Promise<Outcome<R>>;
  private readonly workerUrl: URL;
  private readonly deadlineMs: number;

  private constructor(fallback: (task: T) => Promise<Outcome<R>>, workerUrl: URL, deadlineMs: number) {
    this.fallback = fallback;
    this.workerUrl = workerUrl;
    this.deadlineMs = deadlineMs;
  }

  /**
   * Try to create a pool. Returns null when workers can't be used (e.g.
   * running from source where dist/analyze-worker.js doesn't exist) — the
   * caller then analyzes in-process as before.
   */
  static create<T extends PoolTask = FileTask, R = FileResult | SkippedFile>(
    size: number,
    fallback: (task: T) => Promise<Outcome<R>>,
    options: PoolOptions = {},
  ): AnalysisWorkerPool<T, R> | null {
    const workerUrl = options.workerUrl ?? new URL("./analyze-worker.js", import.meta.url);
    const pool = new AnalysisWorkerPool<T, R>(fallback, workerUrl, options.deadlineMs ?? deadlineFromEnv());
    pool.liftBound = boundHeapGrowth();
    try {
      for (let i = 0; i < size; i++) {
        const worker = new Worker(workerUrl, WORKER_OPTIONS);
        pool.attach(worker);
      }
    } catch {
      void pool.destroy();
      return null;
    }
    return pool;
  }

  /** A sensible pool size: leave a core for the main thread, cap the total. */
  static defaultSize(fileCount: number): number {
    const envOverride = Number(process.env.CLARIFYDOC_WORKERS);
    if (Number.isInteger(envOverride) && envOverride >= 0) return envOverride;
    // Workers only pay off once there are enough files to amortize pool
    // startup (~0.5-1s for module + WASM grammar init across the pool).
    if (fileCount < 200) return 0;
    const cores = typeof os.availableParallelism === "function"
      ? os.availableParallelism()
      : os.cpus().length;
    return Math.min(8, Math.max(1, cores - 1));
  }

  /**
   * Hand a task to the next idle worker.
   *
   * @param task - What the worker runs
   * @param transfer - Buffers inside the task that move to the worker without a copy; they are empty here afterwards
   * @returns The task's result, `FailedFile` when its worker died on it, or null
   */
  run(task: T, transfer?: ArrayBuffer[]): Promise<Outcome<R>> {
    // No worker left (none could be started, or all are ending): analyze in-process instead of queueing forever.
    if (this.workers.length === 0 || this.finishing) return this.fallback(task);
    return new Promise((resolve) => {
      const item: Pending<T, R> = { id: this.nextId++, task, resolve, ...(transfer?.length ? { transfer } : {}) };
      const worker = this.idle.pop();
      if (worker) {
        this.dispatch(worker, item);
      } else {
        this.queue.push(item);
      }
    });
  }

  /**
   * Stop idle workers until `keep` remain (busy ones are never stopped). Each worker holds a V8 heap and
   * the WASM memory of its grammars, which a worker only grows: once the files are read and only a few
   * workers still have work to do, the rest are held memory and nothing else.
   */
  shrinkTo(keep: number): void {
    if (this.destroyed) return;
    while (this.workers.length > keep && this.idle.length > 0) {
      const worker = this.idle.pop()!;
      this.workers = this.workers.filter((w) => w !== worker);
      void worker.terminate();
    }
  }

  /**
   * No task will follow: everything still queued goes out now, and each worker ends itself once it has
   * answered what it holds. For a caller that blocks this thread next: the pool sends a queued task when
   * an answer arrives, and `destroy` runs when all have, so a blocked thread keeps idle workers (each a
   * V8 heap, its grammars' WASM memory and the buffers it was handed) for as long as it is busy.
   */
  finish(): void {
    if (this.destroyed || this.finishing) return;
    this.finishing = true;
    const queued = this.queue.slice(this.queueHead);
    this.queue = [];
    this.queueHead = 0;
    this.idle = [];
    const workers = this.workers;
    queued.forEach((item, i) => this.dispatch(workers[i % workers.length]!, item));
    for (const worker of workers) {
      worker.postMessage({ end: true });
      if (!this.pending.has(worker)) this.letEnd(worker);
    }
  }

  /** The worker has nothing left to answer: its exit is not a death, and `destroy` stops it should it still run. */
  private letEnd(worker: Worker): void {
    this.workers = this.workers.filter((w) => w !== worker);
    this.ending.add(worker);
  }

  async destroy(): Promise<void> {
    this.liftBound();
    this.destroyed = true;
    const workers = [...this.workers, ...this.ending];
    this.workers = [];
    this.ending.clear();
    this.idle = [];
    for (const item of [...this.pending.values()].flat()) clearTimeout(item.timer);
    await Promise.allSettled(workers.map((w) => w.terminate()));
  }

  private attach(worker: Worker): void {
    this.workers.push(worker);
    this.idle.push(worker);
    worker.on("message", (msg: { id: number; result?: Outcome<R>; begin?: true }) => {
      this.started = true;
      const items = this.pending.get(worker) ?? [];
      const item = items.find((i) => i.id === msg.id);
      if (msg.begin) {
        if (item) this.startDeadline(worker, item);
        return;
      }
      const left = items.filter((i) => i !== item);
      if (left.length > 0) this.pending.set(worker, left);
      else this.pending.delete(worker);
      if (item) {
        clearTimeout(item.timer);
        item.resolve(msg.result ?? null);
      }
      if (left.length === 0) this.takeNext(worker);
    });
    worker.on("error", (err: Error & { code?: string }) => {
      const oom = err.code === "ERR_WORKER_OUT_OF_MEMORY";
      this.retire(worker, oom ? "out of memory" : `worker error: ${err.message}`, oom);
    });
    // A worker that ends without an error event (`process.exit`): `retire`
    // ignores one already retired, and every one `destroy` stops.
    worker.on("exit", (code: number) => {
      this.ending.delete(worker);
      this.retire(worker, `worker exited with code ${code}`, false);
    });
  }

  /**
   * Take a dead (or killed) worker out of the pool. What it had in hand settles
   * as failed and a fresh worker takes its place, unless the pool is finishing.
   * Before any worker has taken up a file, a death that is not the file's own
   * (`fatal`: out of memory, past the deadline) says workers cannot run here:
   * the file goes to the in-process fallback and nothing is respawned.
   */
  private retire(worker: Worker, reason: string, fatal: boolean): void {
    if (this.destroyed || !this.workers.includes(worker)) return;
    this.workers = this.workers.filter((w) => w !== worker);
    this.idle = this.idle.filter((w) => w !== worker);
    const items = this.pending.get(worker) ?? [];
    this.pending.delete(worker);
    for (const item of items) {
      clearTimeout(item.timer);
      if (this.started || fatal) {
        console.error(`  Analysis worker died on ${visibleName(`${item.task.file.relativePath} (${reason})`)}; file skipped`);
        item.resolve({ failed: reason });
      } else {
        console.error(`  Analysis worker failed (${visibleName(reason)}); analyzing ${visibleName(item.task.file.relativePath)} in-process`);
        void this.fallback(item.task).then(item.resolve);
      }
    }
    if (items.length > 0 && (this.started || fatal) && !this.finishing) this.respawn();
    // Last worker gone: drain anything still queued through the fallback.
    if (this.workers.length === 0) {
      const remaining = this.queue.slice(this.queueHead);
      this.queue = [];
      this.queueHead = 0;
      for (const queued of remaining) {
        void this.fallback(queued.task).then(queued.resolve);
      }
    }
  }

  /** A fresh worker in a dead one's place, straight onto the queue. */
  private respawn(): void {
    let worker: Worker;
    try {
      worker = new Worker(this.workerUrl, WORKER_OPTIONS);
    } catch {
      return;
    }
    this.attach(worker);
    this.idle.pop();
    this.takeNext(worker);
  }

  private dispatch(worker: Worker, item: Pending<T, R>): void {
    this.pending.set(worker, [...(this.pending.get(worker) ?? []), item]);
    worker.postMessage({ id: item.id, task: item.task }, item.transfer ?? []);
  }

  /**
   * From the moment the worker takes the file up (its `begin` message), not from dispatch. A thread that was
   * blocked past the deadline runs its timers before it reads the messages that came in meanwhile, so the
   * answers waiting are read first.
   */
  private startDeadline(worker: Worker, item: Pending<T, R>): void {
    if (this.deadlineMs <= 0) return;
    item.timer = setTimeout(() => setImmediate(() => {
      if (!this.pending.get(worker)?.includes(item)) return;
      this.retire(worker, `no result within ${this.deadlineMs / 1000} s`, true);
      void worker.terminate();
    }), this.deadlineMs);
    item.timer.unref?.();
  }

  private takeNext(worker: Worker): void {
    if (!this.workers.includes(worker)) return;
    if (this.finishing) {
      this.letEnd(worker);
    } else if (this.queueHead < this.queue.length) {
      const item = this.queue[this.queueHead++]!;
      if (this.queueHead === this.queue.length) {
        this.queue = [];
        this.queueHead = 0;
      }
      this.dispatch(worker, item);
    } else {
      this.idle.push(worker);
    }
  }
}
