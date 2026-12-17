/** `FunctionInfo.onlyCalled`: an inner function whose every mention is a call its declarer's own body makes. */
import { describe, it, expect } from "vitest";
import { analyzeEach } from "../../../core/scan-testkit.js";

const marked = async (body: string, after = "function Board({ report }) { report(); }"): Promise<boolean> => {
  const [analysis] = await analyzeEach({ "src/Season.jsx": `export function Season({ tally, ready }) {\n${body}\n}\n${after}\n` }, { language: "javascript" });
  return analysis!.functions.some((f) => f.name === "report" && f.onlyCalled === true);
};

describe("inner functions that are only called", () => {
  it("marks a helper the declarer calls, or never mentions again", async () => {
    expect(await marked("  function report() { return 1; }\n  report();\n  return <Board report={tally} />;")).toBe(true);
    expect(await marked("  const report = () => 1;\n  return ready && report();")).toBe(true);
    expect(await marked("  function report() { return 1; }\n  return <Board report={tally} />;")).toBe(true);
    expect(await marked("  function report(n) { return n ? report(n - 1) : 0; }\n  return report(2);")).toBe(true);
  });

  it("marks none that is a value, bound again, or called from a function that may be handed on", async () => {
    const helper = "  function report() { return 1; }\n  report();\n";
    for (const use of [
      "  return report;", "  return { report };", "  return { go: report };", "  return [report];", "  return <Board report={report} />;",
      "  return <Board {...{ report }} />;", "  ready(report);", "  tally = report;", "  tally ??= report;", "  ready.go = report;",
      "  const go = report.bind(null);", "  return report.call(null);", "  return ready ? report : tally;", "  return <Board report={() => report()} />;",
      "  function go() { report(); }\n  return <Board report={go} />;", "  report = tally;", "  return ready.map((report) => report());",
      "  return ({ go = report }) => go;",
    ]) expect(await marked(helper + use), use).toBe(false);
  });

  it("marks none held by another name, wrapped, or in a file that does not parse whole", async () => {
    expect(await marked("  const report = function go() { ready(go); };\n  report();")).toBe(false);
    expect(await marked("  const report = register(() => 1);\n  report();")).toBe(false);
    expect(await marked("  function report() { return 1; }\n  report();\n  const = ;")).toBe(false);
  });

  it("states nothing where no parameter of the file has the name, or for a function of the top level", async () => {
    expect(await marked("  function report() { return 1; }\n  report();", "")).toBe(false);
    expect(await marked("  report();", "function report() {}\nfunction Board({ report }) { report(); }")).toBe(false);
  });
});
