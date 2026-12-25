/**
 * The temp-and-rename write every output file and every installed file goes through, kept apart from the output
 * writer so a command that only installs files (`install`, `hook`) loads nothing of the analysis model.
 */
import { mkdir, rename, rm } from "fs/promises";
import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from "fs";
import { dirname } from "path";
import { threadId } from "worker_threads";

/** The sibling an output file is written to before it is renamed over its final name; two threads that write one file have one each. */
function partialPathOf(outPath: string): string {
  return `${outPath}.${process.pid}-${threadId}.partial`;
}

/**
 * The one temp-and-rename write every output file goes through: `write` fills `<name>.<pid>-<thread>.partial`
 * beside the final path (made with its directory when that is not there yet — it exists for every file but the first
 * in it, so the directory is made only on a miss), and a rename puts it in place. A run killed mid-write, or a
 * writer that throws, leaves the previous file whole; a killed run's leftover is swept by `sweepPartialFiles`.
 */
export async function atomicWrite(outPath: string, write: (partial: string) => Promise<void>): Promise<void> {
  const partial = partialPathOf(outPath);
  try {
    try {
      await write(partial);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      await mkdir(dirname(outPath), { recursive: true });
      await write(partial);
    }
    await renameReplacing(partial, outPath);
  } catch (err) {
    await rm(partial, { force: true });
    throw err;
  }
}

/** The codes a rename over an existing file fails with while a Windows reader or scanner holds it for a moment. */
const TRANSIENT_RENAME = new Set(["EPERM", "EBUSY", "EACCES"]);
const RENAME_RETRIES = 3;
const retryDelay = (attempt: number): number => 50 * (attempt + 1);

/** A rename over an existing file that a Windows reader or scanner holds for a moment fails with EPERM/EBUSY/EACCES; retried a few times. */
async function renameReplacing(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(from, to);
      return;
    } catch (err) {
      if (attempt >= RENAME_RETRIES || !TRANSIENT_RENAME.has((err as NodeJS.ErrnoException).code ?? "")) throw err;
      await new Promise((r) => setTimeout(r, retryDelay(attempt)));
    }
  }
}

/** `renameReplacing` for a worker thread: the same retries, waiting on the thread. */
function renameReplacingSync(from: string, to: string): void {
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(from, to);
      return;
    } catch (err) {
      if (attempt >= RENAME_RETRIES || !TRANSIENT_RENAME.has((err as NodeJS.ErrnoException).code ?? "")) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, retryDelay(attempt));
    }
  }
}

/** `atomicWrite` for a worker thread, which has nothing else in hand: the same shape, synchronously. `mode` is set on the partial file before the rename. */
export function atomicWriteSync(outPath: string, data: Uint8Array | string, mode?: number): void {
  const partial = partialPathOf(outPath);
  try {
    // Created with the target mode, so a private file is never readable by others, even briefly (the umask may still narrow it).
    const options = mode === undefined ? undefined : { mode };
    try {
      writeFileSync(partial, data, options);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      mkdirSync(dirname(outPath), { recursive: true });
      writeFileSync(partial, data, options);
    }
    if (mode !== undefined) chmodSync(partial, mode);
    renameReplacingSync(partial, outPath);
  } catch (err) {
    rmSync(partial, { force: true });
    throw err;
  }
}
