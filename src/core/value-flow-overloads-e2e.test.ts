import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";

/**
 * A function value handed to one overload of a callee reaches that overload's parameter only, never a sibling's:
 * overloads of one name in one class share a symbol, and the solver keeps each one's formals apart.
 */
describe("value-flow: overloads of a callee keep their own formals", () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "clarifydoc-overloads-"));
    const root = join(dir, "league");
    await mkdir(root, { recursive: true });
    await writeFile(join(root, "announcer.cpp"), [
      "struct Announcer {",
      "  void announce(void (*cb)()) { cb(); }",
      "  void announce(void (*cb)(), int minute) { cb(); }",
      "  void substitute(void (*cb)(), int shirt) { cb(); }",
      "  void substitute(int shirt, void (*cb)()) { cb(); }",
      "};",
      "void kickoff() {}",
      "void whistle() {}",
      "void run(Announcer& a) {",
      "  a.announce(kickoff);",
      "  a.announce(whistle, 90);",
      "  a.substitute(kickoff, 7);",
      "  a.substitute(7, whistle);",
      "}",
      "",
    ].join("\n"));
    await analyze({ projectRoot: root, outputDir: join(dir, "out"), lsp: false, gitHistory: false, stableOutput: true });
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("binds each function to its own overload", async () => {
    const summary = await loadReportSummary(join(dir, "out"));
    const flows = (summary.symbolLinks ?? [])
      .filter((l) => l.strategy === "value-flow")
      .map((l) => `${l.sourceSymbol}@${l.sourceLine} -> ${l.targetSymbol}`)
      .sort();
    expect(flows).toEqual([
      "Announcer.announce(void(*cb)(),int)@3 -> whistle",
      "Announcer.announce(void(*cb)())@2 -> kickoff",
      "Announcer.substitute(int,void(*cb)())@5 -> whistle",
      "Announcer.substitute(void(*cb)(),int)@4 -> kickoff",
    ].sort());
  });
});
