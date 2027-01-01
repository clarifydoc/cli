/** The linker in Rust gives what the TypeScript gives, and writes the same into its input. */
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { FileAnalysis, SymbolLink } from "../types/analysis.js";
import { compareJson, type Shape, type ShapeTable } from "./canonical-json.js";
import { expectOfItsSources, needsLinker, resetEngines } from "./engine-testkit.js";
import { linkChain } from "./link-chain.js";
import type { ChainInput, ChainOutput } from "./linker-boundary.js";
import { analysesOf, CHAIN_FILES, LEAGUE_FILES, leagueInput } from "./linker-project-testkit.js";
import { CHAIN_OUTPUT_SHAPE, EDGES_SHAPES, LINKER_SHAPES, SYMBOL_LINK_SHAPE } from "./linker-shapes.js";
import { nativeInstance } from "./native-module.js";

// scripts/lib/type-shapes.mjs is plain JavaScript a script runs; a variable path keeps tsc out of it.
const path = "../../scripts/lib/type-shapes.mjs";
const { readShapes } = (await import(/* @vite-ignore */ path)) as {
  readShapes: (roots: Array<{ name: string; file: string; type: string }>) => Promise<{ shapes: Record<string, Shape>; table: ShapeTable; unread: Map<string, string> }>;
};

/** A link of an earlier pass. */
const PAIR: SymbolLink = {
  sourceFile: "engine/club.cpp", sourceSymbol: "Away::Club.points", sourceLine: 2, callName: "declaration", targetFile: "engine/club.h", targetSymbol: "Away::Club.points", targetLine: 5,
  confidence: "EXTRACTED", strategy: "header-pair", relation: "reference", navigational: true,
};

describe("the shapes of the unit", () => {
  it("are those of the types", async () => {
    const { shapes, table, unread } = await readShapes([
      { name: "output", file: "src/core/linker-boundary.ts", type: "ChainOutput" },
      { name: "link", file: "src/types/analysis.ts", type: "SymbolLink" },
      { name: "edges", file: "src/core/edges-from-links.ts", type: "JoinedEdges" },
    ]);
    /** A shape with every name replaced by what it stands for, and the fields of a record in one order. */
    const spelled = (shape: Shape): unknown => {
      if (shape.kind === "named") return spelled(table[shape.name]!);
      if (shape.kind === "array") return { kind: "array", items: spelled(shape.items) };
      if (shape.kind === "dictionary") return { kind: "dictionary", values: spelled(shape.values) };
      if (shape.kind === "union") return shape.members.map(spelled);
      if (shape.kind !== "record") return shape;
      return { kind: "record", fields: Object.fromEntries(Object.entries(shape.fields).sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, field]) => [name, spelled(field)])) };
    };
    expect([...unread]).toEqual([]);
    expect(spelled(CHAIN_OUTPUT_SHAPE)).toEqual(spelled(shapes.output!));
    expect(spelled(EDGES_SHAPES.output!)).toEqual(spelled(shapes.edges!));
    expect(spelled(SYMBOL_LINK_SHAPE)).toEqual(spelled(shapes.link!));
  });
});

describe("the linker in Rust", () => {
  let analyses: FileAnalysis[];
  beforeAll(async () => {
    analyses = await analysesOf({ ...LEAGUE_FILES, ...CHAIN_FILES });
  }, 60_000);
  needsLinker();
  resetEngines();

  const input = (): ChainInput => ({ ...leagueInput([]), analyses: structuredClone(analyses), pendingLinks: [{ ...PAIR }, { ...PAIR, sourceLine: 7 }] });
  const link = (engine: string, own: ChainInput): { output: ChainOutput; warnings: string[] } => {
    const warnings: string[] = [];
    vi.stubEnv("CLARIFYDOC_ENGINE", engine);
    const { session, ...output } = linkChain(own, undefined, (message) => warnings.push(message));
    if (engine === "ts") expect(session).toBeUndefined();
    session?.close();
    return { output, warnings };
  };

  it("is built from the sources that stand here: node scripts/build-engine.mjs", async () => {
    await expectOfItsSources("linker");
  });

  it("grows its memory in few steps, and up to the last of its 4 GB", () => {
    const MB = 1 << 20;
    const { alloc, memory } = nativeInstance("linker").exports;
    let [steps, held] = [0, 0];
    /** One more buffer. Nothing is written into it, so it takes no memory of the machine. */
    const add = (size: number): void => {
      const { buffer } = memory;
      alloc(size);
      held += size;
      if (memory.buffer !== buffer) steps++;
    };
    while (held < 256 * MB) add(MB / 8);
    expect(steps).toBeLessThan(20);
    // There is no room for half as much again behind 2.7 GB.
    expect(() => { for (;;) add(16 * MB); }).toThrow(WebAssembly.RuntimeError);
    expect(held).toBeGreaterThan(4000 * MB);
  });

  it("gives the output of the TypeScript and leaves its input as that does", () => {
    const [mine, theirs] = [input(), input()];
    const [ts, rust] = [link("ts", mine), link("rust", theirs)];
    expect(rust.warnings).toEqual([]);
    expect(compareJson(ts.output, rust.output, { shape: LINKER_SHAPES.output! }).differences).toEqual([]);
    expect(compareJson(mine, theirs, { shape: LINKER_SHAPES.input! }).differences).toEqual([]);

    // The project has a case of everything that goes over.
    const { output } = rust;
    expect(output).toMatchObject({ droppedRoutes: 1, dispatchLinks: expect.any(Number) });
    expect(output.dispatchLinks).toBeGreaterThan(0);
    for (const list of [output.links, output.needs, output.attributeWrites!, output.libraryTypes!]) expect(list.length).toBeGreaterThan(0);
    const file = (path: string): FileAnalysis => theirs.analyses.find((a) => a.filePath === path)!;
    expect(file("old/routes.js").routes.map((route) => route.path)).toEqual(["/clubs"]);
    expect(file("garage/play/play.go").imports[0]!.specifiers).not.toEqual(analyses.find((a) => a.filePath === "garage/play/play.go")!.imports[0]!.specifiers);
    // The pending link itself stands in the list, with the place of the one that was folded into it.
    expect(theirs.pendingLinks[0]!.alsoAt).toEqual([{ line: 7, confidence: "EXTRACTED" }]);
    expect(output.links).toContain(theirs.pendingLinks[0]);
  });

  it("agrees where both run, with little asked for and in any order of the files as well", () => {
    expect(link("both", input()).output.links.length).toBeGreaterThan(0);
    const { wants: _, packages: _packages, ...little } = input();
    expect(link("both", { ...little, loopOrder: little.analyses.map((_a, at) => at).reverse() }).output).not.toHaveProperty("attributeWrites");
    expect(link("both", { ...input(), analyses: structuredClone(analyses).reverse() }).output).toEqual(link("ts", input()).output);
    expect(link("both", { analyses: [], packageKeys: [], testDirectories: [], pendingLinks: [] }).output.links).toEqual([]);
  });

  it("chooses the overload of a type written through its module, whatever marks stand around the name", async () => {
    const swift = await analysesOf({
      "Match.swift": "public class Match: NSObject {}\npublic protocol Scoring {}\n",
      "MatchSync.swift": `struct MatchSync {
    func markAsPlayed(_ match: LeagueData.Match, completion: (() -> Void)? = nil) {}
    func markAsPlayed(_ matches: [LeagueData.Match], completion: (() -> Void)? = nil) {}
    func show(_ item: any LeagueData.Scoring) {}
    func show(_ items: [any LeagueData.Scoring]) {}
}
`,
      "MatchScreen.swift": `class MatchScreen: UIViewController {
    var match: LeagueData.Match!
    var item: LeagueData.Scoring
    func close() {
        MatchSync().markAsPlayed(match)
        MatchSync().show(item)
    }
}
`,
    });
    const chosen = (engine: string): string[] => {
      const { output, warnings } = link(engine, { ...leagueInput([]), analyses: structuredClone(swift), pendingLinks: [] });
      expect(warnings).toEqual([]);
      return output.links.filter((l) => /^MatchSync\.[ms]/.test(l.targetSymbol)).map((l) => `${l.targetSymbol}@${l.targetLine} ${l.confidence}`);
    };
    expect(chosen("ts")).toEqual(["MatchSync.markAsPlayed@2 INFERRED", "MatchSync.show@4 INFERRED"]);
    expect(chosen("rust")).toEqual(chosen("ts"));
  });

  it("reads a file whose components stand in one another thousands of times", async () => {
    const nested = (tag: string) => `<${tag}>`.repeat(3000) + `</${tag}>`.repeat(3000);
    const deep = await analysesOf({
      "Stand.vue": `<template>${nested("SeatRow")}</template>\n`,
      "Stand.svelte": nested("SeatRow"),
      "Stand.tsx": `export const Stand = () => ${`<SeatRow>`.repeat(400)}${`</SeatRow>`.repeat(400)};\n`,
      "stand.component.html": nested("seat-row"),
    });
    expect(deep.length).toBe(4);
    expect(link("rust", { ...leagueInput([]), analyses: deep, pendingLinks: [] }).warnings).toEqual([]);
  });

  it("leaves a project to the TypeScript that it cannot read, with one warning and a whole result", () => {
    const own = input();
    const stranger = { ...PAIR, targetFile: "engine/lost.h" };
    const { output, warnings } = link("rust", { ...own, pendingLinks: [stranger] });
    expect(warnings).toEqual(["The linker in Rust failed, so TypeScript links this project: a pending link names engine/lost.h, which has no analysis"]);
    expect(output).toEqual(link("ts", { ...input(), pendingLinks: [stranger] }).output);
    expect(() => link("both", { ...input(), pendingLinks: [stranger] })).toThrow('differ in unit "linker": only Rust fails (a pending link names engine/lost.h');
  });
});
