/** The linker in Rust gives what the TypeScript gives, and writes the same into its input. */
import { resolve } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FileAnalysis, SymbolLink } from "../types/analysis.js";
import { compareJson, type Shape, type ShapeTable } from "./canonical-json.js";
import { takeEngineDifferences } from "./engine-switch.js";
import { linkChain } from "./link-chain.js";
import type { ChainInput, ChainOutput } from "./linker-boundary.js";
import { hasLinkerModule } from "./linker-module.js";
import { analysesOf, leagueAnalyses, leagueInput } from "./linker-project-testkit.js";
import { CHAIN_OUTPUT_SHAPE, LINKER_SHAPES, SYMBOL_LINK_SHAPE } from "./linker-shapes.js";
import { nativeModule } from "./native-module.js";

// scripts/lib/type-shapes.mjs is plain JavaScript a script runs; a variable path keeps tsc out of it.
const path = "../../scripts/lib/type-shapes.mjs";
const { readShapes } = (await import(/* @vite-ignore */ path)) as {
  readShapes: (roots: Array<{ name: string; file: string; type: string }>) => Promise<{ shapes: Record<string, Shape>; table: ShapeTable; unread: Map<string, string> }>;
};

interface Native {
  LINKER: string;
  sourcesHash(root: string, name: string): string;
  stampOf(module: WebAssembly.Module): string | null;
}
const nativePath = "../../scripts/native-readers.mjs";
const native = (await import(/* @vite-ignore */ nativePath)) as Native;

/** What the test project of the linker has no case of: a route nothing registers, and a request handed to a mediator. */
const MORE: Record<string, string> = {
  "old/routes.js": `const express = require("express");
const { sell } = require("./shop");
const app = express();
app.get("/clubs", (req, res) => { res.send(sell()); });
function registerOld(router) {
  router.get("/old-clubs", (req, res) => { res.send(sell()); });
}
`,
  "old/shop.js": `function sell() { return 1; }
module.exports = { sell };
`,
  "league/ClubsController.cs": `namespace League;
public class ClubsController {
  private readonly IMediator _mediator;
  public object All() { return _mediator.Send(new GetClubsQuery()); }
}
`,
  "league/GetClubs.cs": `namespace League;
public class GetClubsQuery : IRequest<string> { }
public class GetClubsHandler : IRequestHandler<GetClubsQuery, string> {
  public string Handle(GetClubsQuery request) { return "clubs"; }
}
`,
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
    expect(spelled(SYMBOL_LINK_SHAPE)).toEqual(spelled(shapes.link!));
  });
});

describe("the linker in Rust", () => {
  let analyses: FileAnalysis[];
  beforeAll(async () => {
    analyses = [...(await leagueAnalyses()), ...(await analysesOf(MORE))].sort((a, b) => (a.filePath < b.filePath ? -1 : 1));
  }, 60_000);
  beforeEach((context) => context.skip(!hasLinkerModule(), "native/linker.wasm is not built: node scripts/build-linker.mjs"));
  afterEach(() => {
    vi.unstubAllEnvs();
    takeEngineDifferences();
  });

  const input = (): ChainInput => ({ ...leagueInput([]), analyses: structuredClone(analyses), pendingLinks: [{ ...PAIR }, { ...PAIR, sourceLine: 7 }] });
  const link = (engine: string, own: ChainInput): { output: ChainOutput; warnings: string[] } => {
    const warnings: string[] = [];
    vi.stubEnv("CLARIFYDOC_ENGINE", engine);
    return { output: linkChain(own, undefined, (message) => warnings.push(message)), warnings };
  };

  it("is built from the sources that stand here: node scripts/build-linker.mjs", () => {
    expect(native.stampOf(nativeModule(native.LINKER))).toBe(native.sourcesHash(resolve(import.meta.dirname, "../.."), native.LINKER));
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

  it("agrees where both run, with little asked for as well", () => {
    expect(link("both", input()).output.links.length).toBeGreaterThan(0);
    const { wants: _, packages: _packages, ...little } = input();
    expect(link("both", { ...little, loopOrder: little.analyses.map((_a, at) => at).reverse() }).output).not.toHaveProperty("attributeWrites");
    expect(link("both", { analyses: [], packageKeys: [], testDirectories: [], pendingLinks: [] }).output.links).toEqual([]);
  });

  it("leaves a project to the TypeScript that it cannot read, with one warning and a whole result", () => {
    const own = input();
    const stranger = { ...PAIR, targetFile: "engine/lost.h" };
    const { output, warnings } = link("rust", { ...own, pendingLinks: [stranger] });
    expect(warnings).toEqual(["The linker in Rust failed, so TypeScript links this project: a pending link names engine/lost.h, which has no analysis"]);
    expect(output).toEqual(link("ts", { ...input(), pendingLinks: [stranger] }).output);
    expect(link("rust", { ...own, analyses: own.analyses.reverse(), pendingLinks: [] }).warnings).toEqual([expect.stringContaining("not in the order of their paths")]);
    expect(() => link("both", { ...input(), pendingLinks: [stranger] })).toThrow('differ in unit "linker": only Rust fails (a pending link names engine/lost.h');
  });
});
