/**
 * An inner helper handed down through components' props: a tag's attributes and the members of an object literal spread
 * into it are the object handed to the component (value-flow `arg` facts), and a destructuring formal binds the member
 * under its key, so the handed-parameter rule follows the helper however many components down. A namesake prop of a
 * helper its declarer only calls stays unlinked; one that is a value anywhere may be what a prop of its name holds.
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

  describe("a tag keeps the last value written under a key", () => {
    it("states no attribute a later spread of anything else may replace, and still links the helper it carries", async () => {
      const club = [
        "export function Club({ squad }) {",
        "  function train() {",
        "    return 'club';",
        "  }",
        "  return <Coach train={train} squad={squad} />;",
        "}",
        "function Coach({ squad, ...rest }) {",
        "  return <Drill train={squad} {...rest} />;",
        "}",
        "function Drill({ train }) {",
        "  train();",
        "  return null;",
        "}",
        "",
      ].join("\n");
      const { analyses, links } = await linksOf({ "src/Club.jsx": club });
      const coachFlow = analyses[0]!.functions.find((f) => f.name === "Coach")!.valueFlow ?? [];
      expect(coachFlow.some((f) => f.kind === "copy" && f.to.member === "train")).toBe(false);
      expect(from(links, "Drill", "train")).toEqual([expect.objectContaining({ targetSymbol: "train", targetLine: 2, confidence: "INFERRED" })]);
    });

    it("still links a helper spread from an object after an attribute of its key", async () => {
      const season = [
        "export function Season({ fallback }) {",
        "  function report() {",
        "    return 'season';",
        "  }",
        "  const handlers = { report };",
        "  return <Board report={fallback} {...handlers} />;",
        "}",
        "function Board({ report }) {",
        "  report();",
        "  return null;",
        "}",
        "",
      ].join("\n");
      const { links } = await linksOf({ "src/Season.jsx": season });
      expect(from(links, "Board", "report")).toEqual([expect.objectContaining({ targetSymbol: "report", targetLine: 2, confidence: "INFERRED" })]);
    });

    it("states a later attribute in place of a spread literal's member of its key", async () => {
      const final = [
        "export function Final({ tally }) {",
        "  function report() {",
        "    return 'final';",
        "  }",
        "  report();",
        "  return <Board {...{ report, rank: tally }} report={tally} />;",
        "}",
        "function Board({ report }) {",
        "  return <Panel report={report} />;",
        "}",
        "function Panel({ report }) {",
        "  return <Tile report={report} />;",
        "}",
        "function Tile({ report }) {",
        "  return <Digit report={report} />;",
        "}",
        "function Digit({ report }) {",
        "  report();",
        "  return null;",
        "}",
        "",
      ].join("\n");
      const { analyses, links } = await linksOf({ "src/Final.jsx": final });
      const finalFlow = analyses[0]!.functions.find((f) => f.name === "Final")!.valueFlow ?? [];
      const copies = finalFlow.filter((f) => f.kind === "copy" && f.to.name.startsWith("<arg@") && f.to.member !== undefined);
      expect(copies.map((f) => f.kind === "copy" && [f.from.name, f.to.member])).toEqual([["tally", "rank"], ["tally", "report"]]);
      expect(from(links, "Digit", "report")).toEqual([]);
    });
  });

  it("still links a helper a tag spreads from an object into a component that hands it on", async () => {
    const season = [
      "export function Season() {",
      "  function report() {",
      "    return 'season';",
      "  }",
      "  const props = { tally: report };",
      "  return <Cup {...props} />;",
      "}",
      "function Cup({ tally }) {",
      "  return <Board report={tally} />;",
      "}",
      "function Board({ report }) {",
      "  report();",
      "  return null;",
      "}",
      "",
    ].join("\n");
    const { links } = await linksOf({ "src/Season.jsx": season });
    expect(from(links, "Board", "report")).toEqual([expect.objectContaining({ targetSymbol: "report", targetLine: 2, confidence: "INFERRED" })]);
  });

  describe("a hand-down through a prop leaves the hop count no further reach", () => {
    it("does not link a namesake prop three calls past the component a declarer hands the helper", async () => {
      const league = [
        "export function League({ fixtures }) {",
        "  function score() {",
        "    return 'league';",
        "  }",
        "  return <Round score={score} fixtures={fixtures} />;",
        "}",
        "function Round({ score, fixtures }) {",
        "  score();",
        "  return fixtures.map(({ score }) => <Pitch score={score} />);",
        "}",
        "function Pitch({ score }) {",
        "  return <Goal score={score} />;",
        "}",
        "function Goal({ score }) {",
        "  return <Net score={score} />;",
        "}",
        "function Net({ score }) {",
        "  score();",
        "  return null;",
        "}",
        "",
      ].join("\n");
      const { links } = await linksOf({ "src/League.jsx": league });
      expect(from(links, "Round", "score")).toEqual([expect.objectContaining({ targetSymbol: "score", targetLine: 2 })]);
      expect(from(links, "Net", "score")).toEqual([]);
    });
  });

  describe("an object literal handed to a call keeps the last value written under a key", () => {
    const helper = async (source: string, caller: string, callName: string) => from((await linksOf({ "src/club.js": source })).links, caller, callName);
    const linked = (targetLine: number) => [expect.objectContaining({ targetLine, confidence: "INFERRED" })];

    it("still links a helper spread from an object after a default of its key", async () => {
      const source = [
        "export function season({ fallback }) {",
        "  function report() { return 1; }",
        "  const handlers = { report };",
        "  return board({ report: fallback, ...handlers });",
        "}",
        "function board({ report }) {",
        "  return report();",
        "}",
        "",
      ].join("\n");
      const { analyses } = await linksOf({ "src/club.js": source });
      // The default stays stated, as one value the member may hold.
      expect(analyses[0]!.functions.find((f) => f.name === "season")!.valueFlow).toContainEqual(
        expect.objectContaining({ kind: "copy", from: { name: "fallback" }, to: expect.objectContaining({ member: "report" }) }));
      expect(await helper(source, "board", "report")).toEqual(linked(2));
    });

    it("still links a helper a later spread literal, or the rest of the parameter, hands on", async () => {
      expect(await helper([
        "export function coach(tally) {",
        "  function train() { return 1; }",
        "  return drill({ train: tally, ...{ train } });",
        "}",
        "function drill({ train }) {",
        "  return train();",
        "}",
        "",
      ].join("\n"), "drill", "train")).toEqual(linked(2));
      expect(await helper([
        "export function garage({ squad }) {",
        "  function honk() { return 1; }",
        "  return bay({ honk, squad });",
        "}",
        "function bay({ squad, ...rest }) {",
        "  return lift({ honk: squad, ...rest });",
        "}",
        "function lift({ honk }) {",
        "  return honk();",
        "}",
        "",
      ].join("\n"), "lift", "honk")).toEqual(linked(2));
    });

    it("still links a helper written into an object held by a name", async () => {
      expect(await helper([
        "export function referee(fallback) {",
        "  function tackle() { return 1; }",
        "  const options = { tackle: fallback };",
        "  Object.assign(options, { tackle });",
        "  return foul(options);",
        "}",
        "function foul({ tackle }) {",
        "  return tackle();",
        "}",
        "",
      ].join("\n"), "foul", "tackle")).toEqual(linked(2));
    });

    it("states nothing for a member a later one of its key replaces", async () => {
      const { analyses } = await linksOf({ "src/club.js": [
        "export function final({ tally, ...rest }) {",
        "  function report() { return 1; }",
        "  return board({ ...rest, ...{ report }, report: tally });",
        "}",
        "",
      ].join("\n") });
      const copies = analyses[0]!.functions.find((f) => f.name === "final")!.valueFlow!.filter((f) => f.kind === "copy" && f.to.member === "report");
      expect(copies).toEqual([expect.objectContaining({ from: { name: "tally" } })]);
    });
  });

  describe("a value whose sources are not all known is no evidence of another value", () => {
    const board = ["function Board({ report }) {", "  report();", "  return null;", "}", ""];
    const season = async (body: string[], params = "{ tally, ready }") => {
      const { links } = await linksOf({ "src/Season.jsx": [`export function Season(${params}) {`, "  function report() { return 1; }", ...body, "}", ...board].join("\n") });
      return from(links, "Board", "report");
    };
    const linked = [expect.objectContaining({ targetLine: 2, confidence: "INFERRED" })];

    it("links a helper read from an object's member into a local", async () => {
      expect(await season(["  const actions = { go: report };", "  const { go } = actions;", "  return <Board report={go} ready={ready} />;"])).toEqual(linked);
      expect(await season(["  const actions = { go: report };", "  const go = actions.go;", "  return <Board report={go} ready={ready} />;"])).toEqual(linked);
      expect(await season(["  const actions = { go: report };", "  return <Board report={actions.go} ready={ready} />;"])).toEqual(linked);
    });

    it("links a helper a call wraps on one branch, in a local or in place", async () => {
      expect(await season(["  let go = tally;", "  if (ready) go = debounce(report, 3);", "  return <Board report={go} />;"])).toEqual(linked);
      expect(await season(["  return <Board report={ready ? tally : debounce(report, 3)} />;"])).toEqual(linked);
    });

    it("links a helper one of two tags on a line hands wrapped", async () => {
      expect(await season(["  return <><Board report={tally} /><Board report={debounce(report, 3)} /></>;"])).toEqual(linked);
    });

    it("does not link a local copied from another parameter", async () => {
      expect(await season(["  report();", "  const go = tally;", "  return <Board report={go} ready={ready} />;"], "tally, ready")).toEqual([]);
    });

    it("links a helper a destructured parameter falls back to, by an assignment or a default", async () => {
      for (const fallback of ["  if (!tally) tally = report;", "  tally = tally || report;", "  tally ||= report;", "  tally ??= report;", "  [tally] = [report];", "  function reset() { tally = report; }\n  reset();", "  for (tally of [report]) ready();"]) {
        expect((await season([fallback, "  return <Board report={tally} />;"]))[0], fallback).toMatchObject({ targetLine: 2, confidence: "INFERRED" });
      }
      expect(await season(["  const Row = ({ go = report }) => <Board report={go} />;", "  return <Row go={tally} />;"])).toEqual(linked);
    });

    it("links a helper handed to a component another name of a function's body runs", async () => {
      for (const body of [
        ["  const View = ready ? Board : Other;", "  return <><Board report={tally} /><View report={report} /></>;"],
        ["  const View = Board;", "  return <><Board report={tally} /><View report={report} /></>;"],
        ["  return <><Board report={tally} /><List row={Board} report={report} /></>;"],
        ["  return [<Board report={tally} />, createElement(Board, { report })];"],
        ["  const views = [Board];", "  return [<Board report={tally} />, ready(views, { report })];"],
      ]) expect(await season(body), body.join(" ")).toEqual(linked);
    });

    it("links a helper handed inside a callback that calls it", async () => {
      expect(await season(["  report();", "  return <Board report={ready ? tally : () => report()} />;"])).toEqual(linked);
      expect(await season(["  const go = () => report();", "  return <><Board report={tally} /><Board report={go} /></>;"])).toEqual(linked);
    });

    it("links a helper a destructured parameter of its name hands to a plain one", async () => {
      const { links } = await linksOf({ "src/derby.js": [
        "export function derby(tally) {",
        "  function report() { return 1; }",
        "  return half({ report, tally });",
        "}",
        "function half({ report, tally }) { return full(report, tally); }",
        "function full(report) { return report(); }",
        "",
      ].join("\n") });
      expect(from(links, "full", "report")).toEqual([expect.objectContaining({ targetLine: 2, confidence: "INFERRED" })]);
    });

    it("links a helper handed through a component another name runs (memo)", async () => {
      const { links } = await linksOf({ "src/Garage.jsx": [
        'import { memo } from "react";',
        "export function Garage({ fallback }) {",
        "  function steer() { return 1; }",
        "  return <><Dash tally={fallback} /><DashOnce tally={steer} /></>;",
        "}",
        "function Dash({ tally }) {",
        "  return <Wheel steer={tally} />;",
        "}",
        "const DashOnce = memo(Dash);",
        "function Wheel({ steer }) {",
        "  steer();",
        "  return null;",
        "}",
        "",
      ].join("\n") });
      expect(from(links, "Wheel", "steer")).toEqual([expect.objectContaining({ targetLine: 3, confidence: "INFERRED" })]);
    });

    it("links a helper handed beside another value of its name, in a nested object", async () => {
      const { links } = await linksOf({ "src/Bag.jsx": [
        "export function Bag({ fallback }) {",
        "  function report() { return 1; }",
        "  return <Board report={fallback} helpers={{ report }} />;",
        "}",
        "function Board({ report, helpers }) {",
        "  return <Row report={helpers.report} />;",
        "}",
        "function Row({ report }) {",
        "  report();",
        "  return null;",
        "}",
        "",
      ].join("\n") });
      expect(from(links, "Row", "report")).toEqual([expect.objectContaining({ targetLine: 2, confidence: "INFERRED" })]);
    });
  });

  it("never reads a destructured name handed on as the module variable of its name", async () => {
    const { links } = await linksOf({ "src/match.js": [
      "let whistle;",
      "export function setUp() { whistle = blow; }",
      "function blow() { return 1; }",
      "export function cup({ whistle }) { return kick(whistle); }",
      "function kick(onGoal) { return onGoal(); }",
      "",
    ].join("\n") });
    expect(from(links, "kick", "onGoal")).toEqual([]);
  });

  it("follows a function handed to a call of the module's own code", async () => {
    const { links } = await linksOf({ "src/table.js": [
      "function shortScore() { return 1; }",
      "export const scores = { short: nullable(shortScore) };",
      "function nullable(formatter) { return (n) => formatter(n); }",
      "",
    ].join("\n") });
    expect(from(links, "nullable", "formatter")).toEqual([expect.objectContaining({ targetSymbol: "shortScore", strategy: "value-flow" })]);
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
