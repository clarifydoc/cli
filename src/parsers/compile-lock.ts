import { threadId, workerData } from "worker_threads";

/**
 * One lock for the compiles that change V8's flags (`compileBaselineOnly`). The flags belong to the process, the
 * threads that compile do not know of each other: without it the first to finish put the flags back while another
 * was still compiling under them.
 *
 * The lock is one word of shared memory: 0 when free, else the holder's thread id + 1. The thread that starts a
 * worker pool hands its word to the workers (`workerData.compileLock`), so all pools of a process share one. A
 * thread that was handed none has a word of its own, and locks nobody out but itself and its own workers.
 */
export const compileLock: Int32Array<SharedArrayBuffer> = handedOver() ?? new Int32Array(new SharedArrayBuffer(4));

function handedOver(): Int32Array<SharedArrayBuffer> | null {
  const lock: unknown = (workerData as { compileLock?: unknown } | null | undefined)?.compileLock;
  return lock instanceof Int32Array && lock.buffer instanceof SharedArrayBuffer ? (lock as Int32Array<SharedArrayBuffer>) : null;
}

/** How long one holder may keep the others waiting. A compile under the lock takes a few milliseconds. */
const PATIENCE_MS = 2_000;

/**
 * Runs `work` while no other thread that shares `lock` runs one, and then `putBack`, also after a throw.
 *
 * A thread that dies while it holds the lock never gives it back. So whoever has waited `patience` for the same
 * holder takes the lock over, and puts back what the dead one left. Where a thread may not wait at all (a browser
 * window's), `work` runs without the lock.
 */
export function underCompileLock<T>(work: () => T, putBack: () => void, lock = compileLock, patience = PATIENCE_MS): T {
  const me = threadId + 1;
  take(lock, me, patience);
  try {
    return work();
  } finally {
    // Taken over by a thread that is at work now: that one puts back when it is done.
    const holder = Atomics.load(lock, 0);
    if (holder === me || holder === 0) putBack();
    if (Atomics.compareExchange(lock, 0, me, 0) === me) Atomics.notify(lock, 0, 1);
  }
}

function take(lock: Int32Array<SharedArrayBuffer>, me: number, patience: number): void {
  for (;;) {
    const holder = Atomics.compareExchange(lock, 0, 0, me);
    if (holder === 0) return;
    let waited: string;
    try {
      waited = Atomics.wait(lock, 0, holder, patience);
    } catch {
      return;
    }
    if (waited === "timed-out" && Atomics.compareExchange(lock, 0, holder, me) === holder) return;
  }
}
