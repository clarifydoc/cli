import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { execFile } from "child_process";
import { promisify } from "util";
import { pathToFileURL } from "url";
import { CLI, WORKER_BUILT } from "./built-cli-fixture.js";

/**
 * What a run with a worker pool holds after its file stage. Four workers write the output and the rest are stopped before
 * it is handed over. The four end themselves, because linking blocks the thread that would stop them. The passes from
 * there on fill the main thread's heap: V8's growth bound stays on it to the run's end, long after the pool.
 */

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "cd-pooled-memory-"));
  await mkdir(join(dir, "app"));
  for (let i = 0; i < 12; i++) await writeFile(join(dir, "app", `club${i}.ts`), `export function promote${i}(club: string): string {\n  return club;\n}\n`);
  // Notes the growth bounds the run sets, the stages it enters, the workers it stops, the output it hands over and the
  // workers that ended themselves. No output file is written before linking starts, so the writers cannot be done, and be
  // stopped, by then; linking starts with this thread blocked until all four have ended (or for ten seconds), as a long
  // one blocks it.
  await writeFile(join(dir, "note.mjs"), `import fs, { appendFileSync, readFileSync } from "fs";
import { syncBuiltinESMExports } from "module";
import v8 from "v8";
import { isMainThread, Worker } from "worker_threads";
const notes = ${JSON.stringify(join(dir, "notes.txt"))};
const note = (line) => appendFileSync(notes, line + "\\n");
const noted = (line) => { try { return readFileSync(notes, "utf8").split("\\n").filter((l) => l === line).length; } catch { return 0; } };
const until = (done) => { for (let i = 0; i < 1000 && !done(); i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10); };
if (!isMainThread) {
  process.on("exit", () => note("worker ended"));
  const rename = fs.renameSync;
  fs.renameSync = (...args) => { until(() => noted("Resolving cross-file symbols") > 0); rename(...args); };
  syncBuiltinESMExports();
} else {
  const set = v8.setFlagsFromString;
  v8.setFlagsFromString = (flag) => { note(flag); set(flag); };
  const { terminate, postMessage } = Worker.prototype;
  Worker.prototype.terminate = function () { note("worker stopped"); return terminate.call(this); };
  Worker.prototype.postMessage = function (message, transfer) { if (message.task?.write) note("output handed over"); postMessage.call(this, message, transfer); };
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = (text, ...rest) => {
    const stage = /Analyzing files|Resolving cross-file symbols|Writing project summary/.exec(String(text));
    if (stage) note(stage[0]);
    if (stage?.[0] === "Resolving cross-file symbols") {
      until(() => noted("worker ended") >= 4);
      note("linking");
    }
    return write(text, ...rest);
  };
}
`);
}, 60_000);
afterAll(() => rm(dir, { recursive: true, force: true }));

describe("a pooled run after its file stage", () => {
  it.skipIf(!WORKER_BUILT)("keeps four workers to write, has none left while it links, and the heap-growth bound until the summary is written", async () => {
    const env: NodeJS.ProcessEnv = { ...process.env, CLARIFYDOC_WORKERS: "6" };
    delete env.CLARIFYDOC_HEAP_GROWING_PERCENT;
    delete env.NODE_OPTIONS;
    await promisify(execFile)(process.execPath, ["--import", pathToFileURL(join(dir, "note.mjs")).href, CLI, "analyze", join(dir, "app"), "-o", join(dir, "out"), "--no-lsp", "--no-git-history"], { env });
    const notes = (await readFile(join(dir, "notes.txt"), "utf8")).trim().split("\n");
    const summary = notes.indexOf("Writing project summary");
    const linking = notes.indexOf("linking");
    const handedOver = notes.indexOf("output handed over");
    expect(notes.slice(0, handedOver).filter((n) => n === "worker stopped")).toHaveLength(2);
    expect(notes.slice(handedOver, linking).filter((n) => n.startsWith("worker"))).toEqual(Array(4).fill("worker ended"));
    expect(summary).toBeGreaterThan(linking);
    expect(notes.indexOf("--heap-growing-percent=50")).toBeGreaterThanOrEqual(0);
    expect(notes.indexOf("--heap-growing-percent=0")).toBeGreaterThan(summary);
  }, 60_000);
});
