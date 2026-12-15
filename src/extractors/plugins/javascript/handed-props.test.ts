/**
 * An inner helper handed down through components' props: a tag's attributes and the members of an object literal spread
 * into it are the object handed to the component (value-flow `arg` facts), and a destructuring formal binds the member
 * under its key, so the handed-parameter rule follows the helper however many components down. A namesake prop handed
 * another value stays unlinked.
 */
import { describe, it, expect } from "vitest";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import type { FileAnalysis, SymbolLink } from "../../../types/analysis.js";
import { analyzeEach } from "../../../core/scan-testkit.js";

const linksOf = async (files: Record<string, string>): Promise<{ analyses: FileAnalysis[]; links: SymbolLink[] }> => {
  const analyses = await analyzeEach(files, { language: "javascript" });
  return { analyses, links: buildSymbolLinks(analyses) };
};
const from = (links: SymbolLink[], sourceSymbol: string, callName: string) => links.filter((l) => l.sourceSymbol === sourceSymbol && l.callName === callName);

describe("handed props (jsx)", () => {
  const season = [
    "export function Season() {",
    "  function report() {",
    "    return 'season';",
    "  }",
    "  return <Table {...{ report }} />;",
    "}",
    "function Table({ report }) {",
    "  return <Row report={report} />;",
    "}",
    "function Row({ report: sheet }) {",
    "  return <Cell report={sheet} />;",
    "}",
    "function Cell({ report }) {",
    "  report();",
    "  return null;",
    "}",
    "",
  ].join("\n");

  it("states the tag's attributes and a spread literal's members as the object handed to the component", async () => {
    const { analyses } = await linksOf({ "src/Season.jsx": season });
    const fns = analyses[0]!.functions;
    const seasonFlow = fns.find((f) => f.name === "Season")!.valueFlow ?? [];
    expect(seasonFlow).toContainEqual({ kind: "arg", call: "Table", line: 5, index: 0, from: { name: "<arg@5#0>" } });
    expect(seasonFlow).toContainEqual({ kind: "copy", from: { name: "report" }, to: { name: "<arg@5#0>", member: "report" }, line: 5 });
    // A destructured prop is read as the value handed in, never as the namesake inner function.
    const rowFlow = fns.find((f) => f.name === "Row")!.valueFlow ?? [];
    expect(rowFlow).toContainEqual({ kind: "copy", from: { name: "sheet" }, to: { name: "<arg@11#0>", member: "report" }, line: 11 });
    expect(rowFlow.some((f) => f.kind === "seed")).toBe(false);
  });

  it("links the helper three components down through a spread and renamed props", async () => {
    const { links } = await linksOf({ "src/Season.jsx": season });
    expect(from(links, "Cell", "report")).toEqual([expect.objectContaining({ targetSymbol: "report", targetLine: 2, confidence: "INFERRED" })]);
  });

  it("links the helper four components down through attributes", async () => {
    const cup = [
      "export function Cup() {",
      "  function draw() {",
      "    return 'cup';",
      "  }",
      "  return <Round draw={draw} />;",
      "}",
      "function Round({ draw }) {",
      "  return <Fixture draw={draw} />;",
      "}",
      "function Fixture({ draw }) {",
      "  return <Pitch draw={draw} />;",
      "}",
      "function Pitch({ draw }) {",
      "  return <Goal draw={draw} />;",
      "}",
      "function Goal({ draw }) {",
      "  draw();",
      "  return null;",
      "}",
      "",
    ].join("\n");
    const { links } = await linksOf({ "src/Cup.jsx": cup });
    expect(from(links, "Goal", "draw")).toEqual([expect.objectContaining({ targetSymbol: "draw", targetLine: 2, confidence: "INFERRED" })]);
  });

  it("does not link a namesake prop every tag hands another value", async () => {
    const league = [
      "export function League({ tally }) {",
      "  function report() {",
      "    return 'league';",
      "  }",
      "  report();",
      "  return <Board report={tally} />;",
      "}",
      "function Board({ report }) {",
      "  report();",
      "  return null;",
      "}",
      "",
    ].join("\n");
    const { links } = await linksOf({ "src/League.jsx": league });
    expect(from(links, "Board", "report")).toEqual([]);
    expect(from(links, "League", "report")).toEqual([expect.objectContaining({ targetSymbol: "report", targetLine: 2 })]);
  });

  it("leaves a local a destructured parameter is copied into unwritten: its typed member calls keep their links (real-repo FP)", async () => {
    const garage = [
      "export class PitCrew {",
      "  update(id: string) { return id; }",
      "}",
      "export interface GarageHelpers { crew?: PitCrew }",
      "function save() { return 1; }",
      "const other: { update?: () => number } = {};",
      "export function wire() { other.update = save; }",
      "export const tools = [",
      "  {",
      "    name: 'service',",
      "    fn: async ({ args, helpers }: { args: string; helpers: unknown }) => {",
      "      const h = helpers as GarageHelpers;",
      "      if (!h.crew) return 0;",
      "      return h.crew.update(args);",
      "    },",
      "  },",
      "];",
      "",
    ].join("\n");
    const analyses = await analyzeEach({ "src/garage.ts": garage }, { language: "typescript" });
    const links = buildSymbolLinks(analyses).filter((l) => l.callName === "h.crew.update");
    expect(links).toEqual([expect.objectContaining({ targetSymbol: "PitCrew.update" })]);
  });
});
