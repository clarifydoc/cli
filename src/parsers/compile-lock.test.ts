import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { execFile } from "child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { pathToFileURL } from "url";
import { promisify } from "util";
import v8 from "v8";
import { Worker } from "worker_threads";
import { CLI, WORKER_BUILT } from "../core/built-cli-fixture.js";
import { compileLock, underCompileLock } from "./compile-lock.js";
import { compileBaselineOnly } from "./parser-manager.js";

const EMPTY_MODULE = new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]);
const newLock = () => new Int32Array(new SharedArrayBuffer(4));
/** A holder no thread of this process is. */
const GONE = 1_000_000;

/** What `run` does to V8's flags, `note()` said of each. */
function flagCalls(run: () => void, note: (flag: string) => string = (flag) => flag): string[] {
  const calls: string[] = [];
  const spy = vi.spyOn(v8, "setFlagsFromString").mockImplementation((flag) => void calls.push(note(flag)));
  try {
    run();
  } finally {
    spy.mockRestore();
  }
  return calls;
}

const SET = ["--no-wasm-lazy-compilation", "--wasm-tier-up-filter=2147483647"];
const PUT_BACK = ["--wasm-tier-up-filter=-1", "--wasm-lazy-compilation"];

describe("the lock around a compile that changes V8's flags", () => {
  it("leaves the flags alone while another thread compiles under them", async () => {
    // The other thread takes the lock and gives it back 100 ms after this one was told: 1 in `state` says it still compiles.
    const state = newLock();
    const other = new Worker(
      `const { parentPort, workerData: { lock, state }, threadId } = require("worker_threads");
       Atomics.store(lock, 0, threadId + 1);
       Atomics.store(state, 0, 1);
       parentPort.postMessage("compiling");
       Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
       Atomics.store(state, 0, 0);
       Atomics.store(lock, 0, 0);
       Atomics.notify(lock, 0, 1);`,
      { eval: true, workerData: { lock: compileLock, state } },
    );
    const ended = new Promise((resolve) => other.once("exit", resolve));
    await new Promise((resolve) => other.once("message", resolve));
    const calls = flagCalls(() => compileBaselineOnly(EMPTY_MODULE), (flag) => `${Atomics.load(state, 0) ? "during " : ""}${flag}`);
    await ended;
    expect(calls).toEqual([...SET, ...PUT_BACK]);
    expect(compileLock[0]).toBe(0);
  });

  it("puts the flags back and gives the lock back when the compile throws", () => {
    const calls = flagCalls(() => expect(() => compileBaselineOnly(new Uint8Array([1, 2, 3]))).toThrow(WebAssembly.CompileError));
    expect(calls).toEqual([...SET, ...PUT_BACK]);
    expect(compileLock[0]).toBe(0);
  });

  it("takes the lock over from a thread that died with it, and puts back what that one left", () => {
    const lock = newLock();
    lock[0] = GONE;
    const done: string[] = [];
    expect(underCompileLock(() => (done.push("work"), 7), () => done.push("put back"), lock, 20)).toBe(7);
    expect(done).toEqual(["work", "put back"]);
    expect(lock[0]).toBe(0);
  });

  it("leaves flags and lock to the thread that took over from it", () => {
    const lock = newLock();
    const putBack = vi.fn();
    underCompileLock(() => { lock[0] = GONE; }, putBack, lock);
    expect(putBack).not.toHaveBeenCalled();
    expect(lock[0]).toBe(GONE);
    // That one is done too: whatever this thread changed since is its own to put back.
    lock[0] = 0;
    underCompileLock(() => { lock[0] = 0; }, putBack, lock);
    expect(putBack).toHaveBeenCalledTimes(1);
  });

  it("runs without the lock in a thread that may not wait", () => {
    const lock = newLock();
    lock[0] = GONE;
    const wait = vi.spyOn(Atomics, "wait").mockImplementation(() => { throw new TypeError("Atomics.wait cannot be called in this context"); });
    try {
      expect(underCompileLock(() => 7, () => undefined, lock)).toBe(7);
    } finally {
      wait.mockRestore();
    }
    expect(lock[0]).toBe(GONE);
  });
});

describe("the workers of one run", () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-compile-lock-"));
    await mkdir(join(dir, "app"));
    for (let i = 0; i < 8; i++) await writeFile(join(dir, "app", `kickoff${i}.sh`), `#!/bin/bash\npromote${i}() {\n  echo "$1"\n}\npromote${i} club\n`);
    // Notes each thread's flag calls in the order they happen. Every call that sets one is followed by a pause, so
    // that threads which do not wait for each other are certain to meet.
    await writeFile(join(dir, "note.mjs"), `import { appendFileSync } from "fs";
import v8 from "v8";
import { threadId } from "worker_threads";
const set = v8.setFlagsFromString;
v8.setFlagsFromString = (flag) => {
  if (flag.includes("wasm")) appendFileSync(${JSON.stringify(join(dir, "notes.txt"))}, threadId + " " + flag + "\\n");
  set(flag);
  if (flag.includes("wasm")) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
};
`);
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it.skipIf(!WORKER_BUILT)("compile one after the other", async () => {
    const env: NodeJS.ProcessEnv = { ...process.env, CLARIFYDOC_WORKERS: "4" };
    delete env.NODE_OPTIONS;
    await promisify(execFile)(process.execPath, ["--import", pathToFileURL(join(dir, "note.mjs")).href, CLI, "analyze", join(dir, "app"), "-o", join(dir, "out"), "--no-lsp", "--no-git-history"], { env });
    const notes = (await readFile(join(dir, "notes.txt"), "utf8")).trim().split("\n").map((line) => line.split(" ") as [string, string]);
    const threads = notes.filter(([, flag]) => flag === SET[0]).map(([thread]) => thread);
    expect(new Set(threads).size).toBeGreaterThan(1);
    expect(notes).toEqual(threads.flatMap((thread) => [...SET, ...PUT_BACK].map((flag) => [thread, flag])));
  }, 60_000);
});
