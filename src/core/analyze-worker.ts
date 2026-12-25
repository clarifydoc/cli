/**
 * Worker-thread entry for per-file analysis. The main thread (analyzer.ts)
 * spawns a small pool of these and dispatches one FileTask at a time to each.
 * Tree-sitter WASM + extractors are CPU-bound, so this is what lets analysis
 * use more than one core. Structured clone carries the task (including the
 * tsconfigAliases Map) and the FileResult back without manual serialization.
 */
import { parentPort } from "worker_threads";
import { analyzeFileOutcome, type FileTask } from "./file-analyzer.js";
import { loopShapes } from "./query-in-loop.js";
import type { LoopShapeTask } from "./loop-shape-batch.js";
import { writeOutputFilesSync, type OutputWriteTask } from "./output-writer.js";
import { takeEngineDifferences } from "./engine-switch.js";
import { visibleName } from "./visible-text.js";

interface WorkerRequest {
  id: number;
  task: FileTask | LoopShapeTask | OutputWriteTask;
}

/** No task follows: the worker ends once it has answered the ones it took up. */
interface EndRequest {
  end: true;
}

if (!parentPort) {
  throw new Error("analyze-worker must be run as a worker thread");
}

let inHand = 0;
let ending = false;

/** A closed port leaves this thread nothing to wait for, so it ends and gives its heap and WASM memory back. */
function endWhenDone(): void {
  if (ending && inHand === 0) parentPort!.close();
}

parentPort.on("message", (msg: WorkerRequest | EndRequest) => {
  if ("end" in msg) {
    ending = true;
    endWhenDone();
    return;
  }
  inHand++;
  // The file's deadline runs from here: module and grammar start-up of a
  // fresh worker are not the file's time.
  parentPort!.postMessage({ id: msg.id, begin: true });
  void (async () => {
    // analyzeFileOutcome catches per-file errors internally (returns null); this
    // outer catch only guards infrastructure failures so the pool's pending
    // promise always settles.
    let result: unknown = null;
    try {
      // The other work a pool hands out: one file's loops, for the query-in-loop
      // pass, and a batch of finished output files to write.
      result = "loopShapes" in msg.task
        ? { shapes: await loopShapes(msg.task.loopShapes.projectRoot, msg.task.file.relativePath) }
        : "write" in msg.task
          ? writeOutputFilesSync(msg.task.write)
          : await analyzeFileOutcome(msg.task);
    } catch (err) {
      console.error(`  Worker error analyzing ${visibleName(msg.task.file.relativePath)}: ${visibleName((err as Error).message)}`);
    }
    // A file's output JSON (a task with `deferWrite`) changes hands without a copy.
    const json = result && typeof result === "object" && "json" in result ? (result as { json?: Uint8Array }).json : undefined;
    // A difference between two implementations fails the run, whatever the task made of the error.
    const differences = takeEngineDifferences();
    parentPort!.postMessage({ id: msg.id, result, ...(differences.length > 0 ? { differences } : {}) }, json ? [json.buffer as ArrayBuffer] : []);
    inHand--;
    endWhenDone();
  })();
});
