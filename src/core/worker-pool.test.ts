import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { pathToFileURL } from "url";
import v8 from "v8";
import { AnalysisWorkerPool, boundHeapGrowth } from "./worker-pool.js";
import { engineCheck, takeEngineDifferences } from "./engine-switch.js";
import type { FileTask } from "./file-analyzer.js";

/**
 * A worker that dies on a file must cost that file, not the run: the file is
 * reported failed, never re-run on the main thread (where the same file would
 * end the process), and a fresh worker takes the rest of the queue. A file
 * that never finishes is killed at the deadline the same way.
 */
const NEVER_RETURNS = [
  "0061736d01000000", "010401600000", "03020100", // the header, the type of a function without arguments or result, one such function
  "070d0109726561645f66696c650000", // it is exported as `read_file`
  "0a0901070003400c000b0b", // loop br 0 end
].join("");
let dir: string;
let workerUrl: URL;
let brokenUrl: URL;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "clarifydoc-pool-"));
  const script = join(dir, "worker.mjs");
  // Behaves by file name: answers, exits, throws outside the task, or spins (in JavaScript, or in a WebAssembly module
  // whose one function never returns); told to end, it closes its port.
  // `marks` names a file it leaves behind when its thread ends; `beat` counts up for as long as the thread lives,
  // which then outlives its port.
  writeFileSync(
    script,
    `import { parentPort } from "worker_threads";
import { writeFileSync } from "fs";
parentPort.on("message", ({ id, task, end }) => {
  if (end) return parentPort.close();
  parentPort.postMessage({ id, begin: true });
  const name = task.file.relativePath;
  if (task.marks) process.on("exit", () => writeFileSync(task.marks, name));
  if (task.beat) setInterval(() => Atomics.add(task.beat, 0, 1), 1);
  if (name.startsWith("exit")) process.exit(3);
  if (name.startsWith("throw")) setTimeout(() => { throw new Error("gearbox seized"); });
  else if (name.startsWith("late")) setTimeout(() => parentPort.postMessage({ id, result: { analysis: { filePath: name } } }), 200);
  else if (name.startsWith("spin")) for (;;) {}
  else if (name.startsWith("stay")) new WebAssembly.Instance(new WebAssembly.Module(Buffer.from("${NEVER_RETURNS}", "hex"))).exports.read_file();
  else if (name.startsWith("differ")) parentPort.postMessage({ id, result: null, differences: [name] });
  else if (task.write) parentPort.postMessage({ id, result: { received: task.write.map((f) => f.data.byteLength) } });
  else parentPort.postMessage({ id, result: { analysis: { filePath: name } } });
});
`,
  );
  workerUrl = pathToFileURL(script);
  // A worker that cannot even start (its engine is missing).
  const broken = join(dir, "broken.mjs");
  writeFileSync(broken, `throw new Error("no engine");\n`);
  brokenUrl = pathToFileURL(broken);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const task = (name: string) => ({ file: { relativePath: name } }) as unknown as FileTask;

describe("AnalysisWorkerPool", () => {
  it("reports a file whose worker died as failed, respawns, and finishes the queue", async () => {
    const fallback = vi.fn(async () => null);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const pool = AnalysisWorkerPool.create(1, fallback, { workerUrl, deadlineMs: 0 })!;
    try {
      expect(await pool.run(task("car.c"))).toEqual({ analysis: { filePath: "car.c" } });
      const results = await Promise.all(["exit-garage.c", "throw-garage.c", "bay.c", "lane.c"].map((n) => pool.run(task(n))));
      expect(results[0]).toEqual({ failed: "worker exited with code 3" });
      expect(results[1]).toEqual({ failed: "worker error: gearbox seized" });
      expect(results.slice(2)).toEqual([{ analysis: { filePath: "bay.c" } }, { analysis: { filePath: "lane.c" } }]);
      expect(fallback).not.toHaveBeenCalled();
    } finally {
      errors.mockRestore();
      await pool.destroy();
    }
  });

  it("passes a difference between two implementations on, from a file that came to nothing", async () => {
    const pool = AnalysisWorkerPool.create(1, async () => null, { workerUrl, deadlineMs: 0 })!;
    const check = engineCheck();
    try {
      expect(await pool.run(task("ok.ts"))).toMatchObject({ analysis: {} });
      expect(check).not.toThrow();
      expect(await pool.run(task("differ.ts"))).toBeNull();
      expect(check).toThrow("differ.ts");
    } finally {
      takeEngineDifferences();
      await pool.destroy();
    }
  });

  it("moves a task's buffers to the worker instead of copying them", async () => {
    const pool = AnalysisWorkerPool.create(1, vi.fn(async () => null), { workerUrl, deadlineMs: 0 })!;
    try {
      const moved = new TextEncoder().encode("{\"club\":1}");
      const copied = new TextEncoder().encode("{}");
      const batch = { file: { relativePath: "two files" }, write: [{ key: "club.ts", path: "club.ts.json", data: moved }, { key: "match.ts", path: "match.ts.json", data: copied }] };
      expect(await pool.run(batch as unknown as FileTask, [moved.buffer as ArrayBuffer])).toEqual({ received: [10, 2] });
      expect(moved.byteLength).toBe(0);
      expect(copied.byteLength).toBe(2);
    } finally {
      await pool.destroy();
    }
  });

  it("kills a file past the deadline and goes on", async () => {
    const fallback = vi.fn(async () => null);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const pool = AnalysisWorkerPool.create(1, fallback, { workerUrl, deadlineMs: 1500 })!;
    try {
      const [spun, next] = await Promise.all([pool.run(task("spin-engine.c")), pool.run(task("wheel.c"))]);
      expect(spun).toEqual({ failed: "no result within 1.5 s" });
      expect(next).toEqual({ analysis: { filePath: "wheel.c" } });
      expect(fallback).not.toHaveBeenCalled();
    } finally {
      errors.mockRestore();
      await pool.destroy();
    }
  });

  it("kills a file whose WebAssembly module does not return, as any other", async () => {
    const fallback = vi.fn(async () => null);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const pool = AnalysisWorkerPool.create(1, fallback, { workerUrl, deadlineMs: 1000 })!;
    try {
      const [stayed, next] = await Promise.all([pool.run(task("stay-in-bay.scss")), pool.run(task("wheel.scss"))]);
      expect(stayed).toEqual({ failed: "no result within 1 s" });
      expect(next).toEqual({ analysis: { filePath: "wheel.scss" } });
      expect(fallback).not.toHaveBeenCalled();
    } finally {
      errors.mockRestore();
      await pool.destroy();
    }
  });

  it("takes an answer that came in while this thread was blocked past the deadline", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const pool = AnalysisWorkerPool.create(1, vi.fn(async () => null), { workerUrl, deadlineMs: 600 })!;
    try {
      await pool.run(task("warm-up.c"));
      const late = pool.run(task("late-lap.c"));
      // Long enough for the worker's `begin` to start the deadline, not for its answer.
      await new Promise((resolve) => setTimeout(resolve, 100));
      // Past the poll phase, as after a file read: the event loop's next turn starts with the timers.
      await new Promise((resolve) => setImmediate(resolve));
      const until = Date.now() + 1200;
      while (Date.now() < until);
      expect(await late).toEqual({ analysis: { filePath: "late-lap.c" } });
      // The deadline that ran out finds its task answered: the worker lives on and takes the next one.
      expect(await pool.run(task("next-lap.c"))).toEqual({ analysis: { filePath: "next-lap.c" } });
      expect(errors).not.toHaveBeenCalled();
    } finally {
      errors.mockRestore();
      await pool.destroy();
    }
  });

  it("runs files in-process when no worker can start", async () => {
    const fallback = vi.fn(async (t: FileTask) => ({ analysis: { filePath: `main:${t.file.relativePath}` } }) as never);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const pool = AnalysisWorkerPool.create(1, fallback, { workerUrl: brokenUrl, deadlineMs: 0 })!;
    try {
      const results = await Promise.all([pool.run(task("car.c")), pool.run(task("tyre.c"))]);
      expect(results).toEqual([{ analysis: { filePath: "main:car.c" } }, { analysis: { filePath: "main:tyre.c" } }]);
    } finally {
      errors.mockRestore();
      await pool.destroy();
    }
  });

  it("shrinks to the workers it keeps and still runs tasks on them", async () => {
    const pool = AnalysisWorkerPool.create(4, vi.fn(async () => null), { workerUrl, deadlineMs: 0 })!;
    pool.shrinkTo(2);
    const done = await Promise.all([pool.run(task("a.ts")), pool.run(task("b.ts")), pool.run(task("c.ts"))]);
    expect(done.map((d) => (d as unknown as { analysis: { filePath: string } }).analysis.filePath)).toEqual(["a.ts", "b.ts", "c.ts"]);
    await pool.destroy();
  });

  it("finishes on workers that end themselves while this thread is blocked, queued tasks included", async () => {
    const fallback = vi.fn(async () => null);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const pool = AnalysisWorkerPool.create(2, fallback, { workerUrl, deadlineMs: 0 })!;
    try {
      const names = ["club.ts", "match.ts", "player.ts", "referee.ts", "league.ts"];
      const marks = names.map((n) => join(dir, `ended-${n}`));
      let answered = 0;
      const results = names.map((n, i) => pool.run({ ...task(n), marks: marks[i] } as unknown as FileTask).finally(() => answered++));
      pool.finish();
      // No turn of the event loop from here on: nothing can be sent, received or terminated by this thread.
      const until = Date.now() + 10_000;
      while (!marks.every((m) => existsSync(m)) && Date.now() < until);
      expect(marks.map((m) => existsSync(m))).toEqual(names.map(() => true));
      expect(answered).toBe(0);
      expect(await Promise.all(results)).toEqual(names.map((n) => ({ analysis: { filePath: n } })));
      await pool.destroy();
      expect(errors).not.toHaveBeenCalled();
      expect(fallback).not.toHaveBeenCalled();
    } finally {
      errors.mockRestore();
      await pool.destroy();
    }
  });

  it("reports everything a worker that dies after `finish` still had in hand, and starts no other", async () => {
    const fallback = vi.fn(async () => null);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    let started = 0;
    const count = (): void => void started++;
    process.on("worker", count);
    const pool = AnalysisWorkerPool.create(1, fallback, { workerUrl, deadlineMs: 0 })!;
    try {
      const results = ["bay.c", "exit-garage.c", "lane.c"].map((n) => pool.run(task(n)));
      pool.finish();
      // The pool takes no more work, also while its workers still have some: a late task runs in this process.
      const tooLate = pool.run(task("mechanic.c"));
      expect(fallback).toHaveBeenCalledTimes(1);
      expect(await tooLate).toBeNull();
      const died = { failed: "worker exited with code 3" };
      expect(await Promise.all(results)).toEqual([{ analysis: { filePath: "bay.c" } }, died, died]);
      expect(errors.mock.calls.map((c) => String(c[0]).trim())).toEqual([
        "Analysis worker died on exit-garage.c (worker exited with code 3); file skipped",
        "Analysis worker died on lane.c (worker exited with code 3); file skipped",
      ]);
      expect(fallback).toHaveBeenCalledTimes(1);
      await new Promise((resolve) => setImmediate(resolve));
      expect(started).toBe(1);
    } finally {
      process.off("worker", count);
      errors.mockRestore();
      await pool.destroy();
    }
  });

  it("stops a worker that was told to end and lives on", async () => {
    const pool = AnalysisWorkerPool.create(1, vi.fn(async () => null), { workerUrl, deadlineMs: 0 })!;
    const beat = new Int32Array(new SharedArrayBuffer(4));
    const result = pool.run({ ...task("warm-up.c"), beat } as unknown as FileTask);
    pool.finish();
    expect(await result).toEqual({ analysis: { filePath: "warm-up.c" } });
    const answered = Atomics.load(beat, 0);
    await vi.waitFor(() => expect(Atomics.load(beat, 0)).toBeGreaterThan(answered));
    await pool.destroy();
    const stopped = Atomics.load(beat, 0);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(Atomics.load(beat, 0)).toBe(stopped);
  });
});

describe("boundHeapGrowth", () => {
  it("holds from the first holder to the last, whatever order they let go in", () => {
    const flags = vi.spyOn(v8, "setFlagsFromString").mockImplementation(() => {});
    const set = (): string[] => flags.mock.calls.map(([flag]) => flag.replace("--heap-growing-percent=", ""));
    try {
      // Two analyses that overlap in one process.
      const first = boundHeapGrowth();
      const second = boundHeapGrowth();
      first();
      expect(set()).toEqual(["50"]);
      second();
      expect(set()).toEqual(["50", "0"]);
      boundHeapGrowth()();
      expect(set()).toEqual(["50", "0", "50", "0"]);
    } finally {
      flags.mockRestore();
    }
  });
});
