import { describe, it, expect, vi } from "vitest";
import { EventEmitter } from "events";

const { port, sent } = vi.hoisted(() => ({ port: { current: undefined as unknown as EventEmitter }, sent: [] as unknown[] }));
vi.mock("worker_threads", async (original) => {
  const { EventEmitter: Emitter } = await import("events");
  const parentPort = Object.assign(new Emitter(), {
    postMessage: (msg: unknown) => sent.push(msg),
    close: () => sent.push("closed"),
  });
  port.current = parentPort;
  return { ...(await original<typeof import("worker_threads")>()), parentPort };
});

/** The worker's side of `AnalysisWorkerPool.finish`: told to end, it closes its port, but only after its answers. */
describe("analyze-worker", () => {
  it("answers every task it took up before it ends", async () => {
    await import("./analyze-worker.js");
    port.current.emit("message", { id: 7, task: { file: { relativePath: "club.ts" }, loopShapes: { projectRoot: "/no/such/stadium" } } });
    port.current.emit("message", { id: 8, task: { file: { relativePath: "one batch" }, write: [] } });
    port.current.emit("message", { end: true });
    await vi.waitFor(() => expect(sent).toContain("closed"));
    expect(sent.slice(0, 2)).toEqual([{ id: 7, begin: true }, { id: 8, begin: true }]);
    expect(sent.slice(2, -1)).toHaveLength(2);
    expect(sent.slice(2, -1)).toContainEqual({ id: 8, result: { unwritten: [] } });
    expect(sent.at(-1)).toBe("closed");
  });

  it("sends the differences between two implementations with its answer, once", async () => {
    await import("./analyze-worker.js");
    const { noteEngineDifferences } = await import("./engine-switch.js");
    noteEngineDifferences(["garage differs"]);
    const answers = () => sent.filter((m) => m !== null && typeof m === "object" && "id" in m && "result" in m && Number(m.id) < 3);
    for (const id of [1, 2]) {
      port.current.emit("message", { id, task: { file: { relativePath: "one batch" }, write: [] } });
      await vi.waitFor(() => expect(answers()).toHaveLength(id));
    }
    expect(answers()).toEqual([{ id: 1, result: { unwritten: [] }, differences: ["garage differs"] }, { id: 2, result: { unwritten: [] } }]);
  });
});
