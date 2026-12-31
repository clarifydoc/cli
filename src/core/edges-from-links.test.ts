/** What the links say to the graphs, by both engines: on written projects with a case of each branch, and a namesake beside it. */
import { describe, expect, it, vi } from "vitest";
import { createEmptyAnalysis, type FileAnalysis, type ForeignBindingRule, type LinkInfo, type SymbolLink } from "../types/analysis.js";
import { compareJson } from "./canonical-json.js";
import { buildClassIndex } from "./class-index.js";
import { edgesFromLinks, type EdgesFromLinks, type EdgesJoined } from "./edges-from-links.js";
import { needsLinker, resetEngines } from "./engine-testkit.js";
import { tempTree } from "./files-testkit.js";
import { collectForeignBindingRules } from "./foreign-bindings.js";
import { buildImportIndex } from "./import-index.js";
import { linkChain } from "./link-chain.js";
import { analysesOf } from "./linker-project-testkit.js";
import { SYMBOL_LINK_SHAPE } from "./linker-shapes.js";
import { byOrdinalKey } from "./ordinal.js";

interface Given {
  rules?: ForeignBindingRule[];
  componentGraph?: Record<string, string[]>;
  linkGraph?: LinkInfo[];
  /** The files on the disk that have no analysis. */
  onDisk?: string[];
  /** Links that a pass before the linker found. */
  pendingLinks?: SymbolLink[];
  /** What happens between the linker and the steps. */
  between?: (input: EdgesFromLinks) => void;
  /** For `linkChain`. */
  testDirectories?: string[];
}

interface Ran extends EdgesJoined {
  analyses: FileAnalysis[];
  componentGraph: Record<string, string[]>;
  linkGraph: LinkInfo[];
  /** What the steps told, in order. */
  said: string[];
}

/** The linker and the steps behind it with one engine, on a copy of everything. */
async function run(engine: string, analyses: readonly FileAnalysis[], given: Given = {}): Promise<Ran> {
  vi.stubEnv("CLARIFYDOC_ENGINE", engine);
  const { rules = [], componentGraph = {}, linkGraph = [], onDisk = [], pendingLinks = [], between, testDirectories = [] } = structuredClone({ ...given, between: undefined }) as Given;
  const own = structuredClone([...analyses]);
  const said: string[] = [];
  const classes = buildClassIndex(own, buildImportIndex(own, []));
  const { links, session } = linkChain({ analyses: own, testDirectories, packageKeys: [], pendingLinks }, undefined, (message) => said.push(message));
  const input: EdgesFromLinks = {
    analyses: own, links, session, rules: () => rules, classes, componentGraph, linkGraph,
    onDisk: async (file) => onDisk.includes(file),
    bridged: (count) => said.push(`bridged ${count}`),
    joining: () => said.push("joining"),
    inTypeScript: (why) => said.push(why),
    warn: (message) => said.push(message),
  };
  (between ?? given.between)?.(input);
  return { ...(await edgesFromLinks(input)), analyses: own, componentGraph, linkGraph, said };
}

/** Both engines alone, then the two in one run, which throws where they differ. Gives what TypeScript said. */
async function agreed(analyses: readonly FileAnalysis[], given?: Given): Promise<Ran> {
  const [ts, rust] = [await run("ts", analyses, given), await run("rust", analyses, given)];
  const { links: mine, ...rest } = ts;
  const { links: theirs, ...others } = rust;
  expect(compareJson(mine, theirs, { shape: { kind: "array", items: SYMBOL_LINK_SHAPE } }).differences).toEqual([]);
  expect(others).toEqual(rest);
  // The order of the files in the graph counts too.
  expect(Object.entries(rust.componentGraph)).toEqual(Object.entries(ts.componentGraph));
  await run("both", analyses, given);
  return ts;
}

const said = (links: readonly SymbolLink[], from: string): string[] =>
  links.filter((l) => l.sourceFile === from && l.strategy === "dispatch:foreign-binding").map((l) => `${l.sourceLine} ${l.callName} → ${l.targetFile}::${l.targetSymbol}`).sort();

/** A link that a pass before the linker found. */
const link = (sourceFile: string, sourceSymbol: string, targetFile: string, targetSymbol: string, more: Partial<SymbolLink> = {}): SymbolLink => ({
  sourceFile, sourceSymbol, sourceLine: 1, callName: targetSymbol, targetFile, targetSymbol, targetLine: 1, confidence: "EXTRACTED", strategy: "direct", relation: "calls", ...more,
});

const WASM: ForeignBindingRule = {
  tool: "wasm-pack", source: "squad/src", sourceExtension: ".rs", output: "web/pkg/squad", outputExtension: ".js", single: true, rename: "same",
  decorator: { name: "wasm_bindgen", required: true, renameArgument: "js_name", skipArgument: "skip", classes: true, constructorArgument: "constructor" },
};
const FRB: ForeignBindingRule = {
  tool: "flutter_rust_bridge", source: "bridge/src/api", sourceExtension: ".rs", indexFiles: ["mod.rs", "lib.rs"], output: "app/lib/src/rust/api", outputExtension: ".dart",
  importPrefix: "package:app/src/rust/api", barePaths: true, rename: "camel", decorator: { name: "frb", required: false, renameArgument: "name", skipArgument: "ignore" },
};

const WASM_FILES: Record<string, string> = {
  "squad/src/lib.rs": `use wasm_bindgen::prelude::*;

#[wasm_bindgen(js_name = listClubs)]
pub fn list_clubs_js() -> u32 { 1 }

#[wasm_bindgen]
pub fn sell_club() -> u32 { 1 }

#[wasm_bindgen(skip)]
pub fn hide_club() -> u32 { 1 }

#[wasm_bindgen]
pub fn twice() -> u32 { 1 }

pub fn inner_club() -> u32 { 1 }

#[wasm_bindgen]
fn quiet_club() -> u32 { 1 }

#[wasm_bindgen(js_name = SquadIndex)]
pub struct Index { names: Vec<String> }

#[wasm_bindgen]
impl Index {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Index { Index { names: vec![] } }
    pub fn search(&self) -> u32 { 1 }
    #[wasm_bindgen(js_name = openAll)]
    pub fn open_all(&self) -> u32 { 1 }
}

#[wasm_bindgen]
pub struct Pitch { width: u32 }

#[wasm_bindgen]
pub struct Bench { seats: u32 }

#[wasm_bindgen]
impl Bench {
    pub fn count(&self) -> u32 { self.seats }
}

pub struct Shed { width: u32 }
`,
  // The same names once more in the crate: neither is bound.
  "squad/src/more.rs": `use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub fn twice() -> u32 { 2 }

#[wasm_bindgen]
pub struct Bench { seats: u32 }

#[wasm_bindgen]
impl Index {
    pub fn report(&self) -> u32 { 1 }
}
`,
  "web/use.ts": `import { listClubs, sell_club as sell, twice, inner_club, hide_club, SquadIndex, Bench, Pitch } from "./pkg/squad";
import * as squad from "./pkg/squad.js";
export function all() { listClubs(); sell(); }
export function none() { twice(); inner_club(); hide_club(); squad.quiet_club(); }
export function whole() { squad.sell_club(); squad.SquadIndex.search(); squad.lost(); }
export function local() { const index = new SquadIndex(); index.search(); index.openAll(); index.report(); index.close(); }
export function bench() { const bench = new Bench(); bench.count(); }
export function pitch(pitch: Pitch) { pitch.width(); }
export function either(index: SquadIndex | null) { index.search(); }
export class Coach {
  private readonly index: Promise<SquadIndex>;
  private readonly shed: Shed;
  async look() { (await this.index).search(); this.shed.search(); }
  near() { this.index.search(); }
}
`,
  "web/later.ts": `export async function later() { (await import("./pkg/squad")).listClubs(); }
export async function lost() { (await import("./pkg/other")).listClubs(); }
`,
  // Namesakes: the file's own, one of another module, and a class that another import brings in beside the module.
  "web/decoy.ts": `import { SquadIndex } from "./own";
import { listClubs as list } from "./own";
import "./pkg/squad";
function sell_club() { return 2; }
export function go() { list(); sell_club(); const index = new SquadIndex(); index.search(); }
`,
  // A package whose name is spelled as the folder of the module is.
  "web/package.ts": `import { sell_club } from "pkg/squad";
export function away() { sell_club(); }
`,
  "web/own.ts": `export function listClubs() { return 1; }
export class SquadIndex { search() { return 1; } }
`,
};

const DART_FILES: Record<string, string> = {
  "bridge/src/api/contracts.rs": `pub fn renew_contract(id: u32) -> u32 { id }

pub fn _end_contract_now(id: u32) -> u32 { id }

#[frb(ignore)]
pub fn scout_report() -> u32 { 1 }

#[frb(name = "signAll")]
pub fn sign_everyone() -> u32 { 1 }
`,
  "bridge/src/api/clubs/mod.rs": "pub fn list_clubs() -> u32 { 1 }\n",
  "bridge/src/api/players.rs": "pub fn list_players() -> u32 { 1 }\npub fn list_clubs() -> u32 { 2 }\n",
  "app/lib/desk.dart": `import 'package:app/src/rust/api/contracts.dart' as contracts;
import './src/rust/api/clubs.dart' show listClubs;
import 'package:app/src/rust/api/players.dart' show listPlayers;

void desk() {
  contracts.renewContract(1);
  contracts.endContractNow(1);
  contracts.scoutReport();
  contracts.signAll();
  listClubs();
  listPlayers();
}
`,
  // Two modules bring the name in: neither is meant.
  "app/lib/both.dart": `import './src/rust/api/clubs.dart';
import './src/rust/api/players.dart';

void both() {
  listClubs();
  listPlayers();
}
`,
  "app/lib/hidden.dart": `import './src/rust/api/clubs.dart' hide listClubs;
import './src/rust/api/players.dart' hide listPlayers;
import 'desk.dart';

void hidden() {
  listClubs();
  listPlayers();
}
`,
  "app/lib/bare.dart": "import 'src/rust/api/players.dart';\n\nvoid bare() {\n  listPlayers();\n}\n",
  "app/lib/away.dart": "bool renewContract(int id) => true;\n\nvoid away() {\n  renewContract(1);\n}\n",
};

const UNIFFI_FILES: Record<string, string> = {
  "league/Cargo.toml": `[package]\nname = "league-kit"\n[dependencies]\nuniffi = "0.28"\n`,
  "league/src/lib.rs": `uniffi::setup_scaffolding!();

#[uniffi::export]
pub fn start_match(id: u32) -> u32 { id }

#[derive(uniffi::Object)]
pub struct Garage { spaces: u32 }

#[uniffi::export]
impl Garage {
    #[uniffi::constructor]
    pub fn new(spaces: u32) -> Self { Garage { spaces } }
    #[uniffi::constructor]
    pub fn with_roof() -> Self { Garage { spaces: 2 } }
    pub fn park_car(&self, car: String) {}
}

impl Garage {
    pub fn wash_car(&self) {}
}

#[derive(Debug)]
pub struct Shed { spaces: u32 }
`,
  "garage/Cargo.toml": `[package]\nname = "garage-kit"\n[dependencies]\nuniffi = "0.28"\n`,
  "garage/src/lib.rs": `uniffi::include_scaffolding!("garage");

pub fn open_garage(name: String) -> u32 { 0 }

pub fn close_garage() {}

pub struct Car {}

impl Car {
    pub fn new() -> Self { Car {} }
    pub fn drive(&self) {}
    pub fn wax(&self) {}
}
`,
  "garage/src/garage.udl": `namespace garage {
  u32 open_garage(string name);
};

interface Car {
  constructor();
  void drive();
};
`,
  "android/Garages.kt": `package com.example.app

import uniffi.garage.*
import uniffi.league_kit.startMatch
import uniffi.league_kit.Garage

class Garages {
    fun go() {
        openGarage("north")
        closeGarage()
        val c = Car()
        c.drive()
        c.wax()
        startMatch(1u)
        val g = Garage(2u)
        g.parkCar("x")
        g.washCar()
        Garage.withRoof()
    }
}
`,
  "android/Decoy.kt": "package com.example.other\n\nimport uniffi.unrelated.*\n\nfun go() {\n    startMatch(1u)\n    openGarage(\"x\")\n}\n",
  "ios/Kit/Package.swift": `// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "LeagueKit",
    targets: [
        .target(name: "LeagueKit", dependencies: ["league_kitFFI"], path: "Sources/LeagueKit"),
        .binaryTarget(name: "league_kitFFI", path: "Frameworks/League.xcframework"),
    ]
)
`,
  "ios/Kit/Sources/LeagueKit/Wrapper.swift": "func kickOff() {\n    startMatch(id: 1)\n}\n",
  "ios/Kit/Sources/Away/Decoy.swift": "func kickOff() {\n    startMatch(id: 1)\n}\n",
};

/** The files a file has edges to. */
const edges = ({ componentGraph }: Ran, file: string): string[] => componentGraph[file] ?? [];

needsLinker();
resetEngines();

describe("the calls through generated bindings", () => {
  it("of a module of one crate go to what carries the attribute, by the name it is bound under", async () => {
    const analyses = await analysesOf(WASM_FILES);
    const ran = await agreed(analyses, { rules: [WASM] });
    expect(said(ran.links, "web/use.ts")).toEqual([
      "13 (await this.index).search → squad/src/lib.rs::Index.search",
      "14 this.index.search → squad/src/lib.rs::Index.search",
      "3 listClubs → squad/src/lib.rs::list_clubs_js",
      "3 sell → squad/src/lib.rs::sell_club",
      "5 squad.SquadIndex.search → squad/src/lib.rs::Index.search",
      "5 squad.sell_club → squad/src/lib.rs::sell_club",
      "6 SquadIndex → squad/src/lib.rs::Index.new",
      "6 index.openAll → squad/src/lib.rs::Index.open_all",
      "6 index.report → squad/src/more.rs::Index.report",
      "6 index.search → squad/src/lib.rs::Index.search",
      "9 index.search → squad/src/lib.rs::Index.search",
    ]);
    expect(said(ran.links, "web/later.ts")).toEqual(["1 listClubs → squad/src/lib.rs::list_clubs_js"]);
    for (const decoy of ["web/decoy.ts", "web/package.ts"]) expect(said(ran.links, decoy)).toEqual([]);
    expect(ran.said[0]).toMatch(/^bridged \d+$/);
    expect(edges(ran, "web/later.ts")).toEqual(["squad/src/lib.rs"]);
    // The same declaration bound once more, by a second rule for the module, is the same.
    expect((await agreed(analyses, { rules: [WASM, { ...WASM, tool: "wasm-bindgen" }] })).links).toEqual(ran.links);
  });

  it("take the place of what the linker guessed for the call, and of nothing else", async () => {
    const analyses = await analysesOf({ ...WASM_FILES, "web/pkg/squad.d.ts": "export function sell_club(): number;\n" });
    const guess = link("web/use.ts", "all", "web/own.ts", "listClubs", { sourceLine: 3 });
    const kept = link("web/use.ts", "none", "web/own.ts", "listClubs", { sourceLine: 4 });
    const { links } = await agreed(analyses, { rules: [WASM], pendingLinks: [guess, kept] });
    expect(links.filter((l) => l.sourceFile === "web/use.ts" && l.targetFile === "web/own.ts").map((l) => l.sourceLine)).toEqual([4]);
  });

  it("of a module for each file go by the name in camel case, through a prefix or a name in scope", async () => {
    const { links } = await agreed(await analysesOf(DART_FILES), { rules: [FRB] });
    expect(said(links, "app/lib/desk.dart")).toEqual([
      "10 listClubs → bridge/src/api/clubs/mod.rs::list_clubs",
      "11 listPlayers → bridge/src/api/players.rs::list_players",
      "6 contracts.renewContract → bridge/src/api/contracts.rs::renew_contract",
      "7 contracts.endContractNow → bridge/src/api/contracts.rs::_end_contract_now",
      "9 contracts.signAll → bridge/src/api/contracts.rs::sign_everyone",
    ]);
    expect(said(links, "app/lib/both.dart")).toEqual(["6 listPlayers → bridge/src/api/players.rs::list_players"]);
    expect(said(links, "app/lib/bare.dart")).toEqual(["4 listPlayers → bridge/src/api/players.rs::list_players"]);
    expect(said(links, "app/lib/away.dart")).toEqual([]);
    // An import that leaves a name out leaves it to the other.
    expect(said(links, "app/lib/hidden.dart")).toEqual(["6 listClubs → bridge/src/api/players.rs::list_clubs"]);
  });

  it("need a name, and a module that has a path", async () => {
    const { importPrefix: _, ...relative } = FRB;
    // In camel case nothing is left of `__`.
    const unnamed = await analysesOf({ "bridge/src/api/clubs.rs": "pub fn __() -> u32 { 1 }\n", "desk.dart": "import './pkg/clubs.dart';\n\nvoid desk() {\n  other();\n}\n" });
    unnamed.find((a) => a.filePath === "desk.dart")!.functions[0]!.calls[0]!.name = "";
    expect(said((await agreed(unnamed, { rules: [{ ...relative, output: "pkg" }] })).links, "desk.dart")).toEqual([]);
    // The index file of the root is the output itself, here the empty path.
    const rootless = await analysesOf({ "bridge/src/api/lib.rs": "pub fn list_clubs() -> u32 { 1 }\n", "desk.dart": "import './.dart';\n\nvoid desk() {\n  listClubs();\n}\n" });
    expect(said((await agreed(rootless, { rules: [{ ...relative, output: "" }] })).links, "desk.dart")).toEqual([]);
  });

  it("of a package go by the attributes of the crate, or by what its declaration lists", async () => {
    const analyses = await analysesOf(Object.fromEntries(Object.entries(UNIFFI_FILES).filter(([path]) => /\.(rs|kt|swift)$/.test(path))));
    const rules = collectForeignBindingRules(tempTree("clarifydoc-edges-", UNIFFI_FILES), [{ root: "league" }, { root: "garage" }, { root: "ios/Kit" }], analyses);
    expect(rules.map((rule) => !!rule.declared)).toEqual(expect.arrayContaining([true, false]));
    const { links } = await agreed(analyses, { rules });
    expect(said(links, "android/Garages.kt")).toEqual([
      "11 Car → garage/src/lib.rs::Car.new",
      "12 c.drive → garage/src/lib.rs::Car.drive",
      "14 startMatch → league/src/lib.rs::start_match",
      "15 Garage → league/src/lib.rs::Garage.new",
      "16 g.parkCar → league/src/lib.rs::Garage.park_car",
      "18 Garage.withRoof → league/src/lib.rs::Garage.with_roof",
      "9 openGarage → garage/src/lib.rs::open_garage",
    ]);
    expect(said(links, "ios/Kit/Sources/LeagueKit/Wrapper.swift")).toEqual(["2 startMatch → league/src/lib.rs::start_match"]);
    for (const decoy of ["android/Decoy.kt", "ios/Kit/Sources/Away/Decoy.swift"]) expect(said(links, decoy)).toEqual([]);
  });

  it("are one for each caller, of two methods of one name one each, and take the place of every guess", async () => {
    const analyses = await analysesOf({
      ...WASM_FILES,
      "android/Referee.kt": "import com.example.kit.sell_club\n\nclass Referee {\n    fun whistle(id: Int) {\n        sell_club()\n    }\n    fun whistle(home: String) {\n        sell_club()\n    }\n    fun rest() {\n        sell_club()\n    }\n}\n",
    });
    // One caller that calls it once more, and what the linker guessed for both calls.
    const rest = analyses.find((a) => a.filePath === "android/Referee.kt")!.classes[0]!.methods[2]!;
    rest.calls.push({ ...rest.calls[0]!, line: 13 });
    const guesses = [11, 13].map((sourceLine) => link("android/Referee.kt", "Referee.rest", "web/own.ts", "listClubs", { sourceLine, callName: "sell_club" }));
    const { links } = await agreed(analyses, { rules: [{ ...WASM, importModule: "com.example.kit", importerExtensions: [".kt"] }], pendingLinks: guesses });
    expect(links.filter((l) => l.sourceFile === "android/Referee.kt").map((l) => [l.sourceSymbol, l.sourceLine, l.targetFile, l.twin, l.alsoAt?.map((at) => at.line)])).toEqual([
      ["Referee.whistle", 5, "squad/src/lib.rs", "Referee.whistle(Int)", undefined],
      ["Referee.whistle", 8, "squad/src/lib.rs", "Referee.whistle(String)", undefined],
      ["Referee.rest", 11, "squad/src/lib.rs", undefined, [13]],
    ]);
  });
});

describe("the links that only a name makes", () => {
  it("go where both files define the name and nothing between them says that one uses the other", async () => {
    const service = (name: string, base = ""): string => `namespace ${name};\npublic class Internals${base} { public void Ping() { } public void ${name}Only() { } }\n`;
    const analyses = await analysesOf({
      "home/Internals.cs": service("Home"),
      "away/Internals.cs": service("Away"),
      "cup/Base.cs": "namespace Cup;\npublic class Table { public virtual void Rank() { } }\npublic class Sheet { public void Rank() { } }\n",
      "cup/League.cs": "namespace Cup;\npublic class Middle : Table { }\npublic class League : Middle { public override void Rank() { } }\n",
      "cup/Loop.cs": "namespace Cup;\npublic class Left : Right { public void Turn() { } }\n",
      "cup/Loop2.cs": "namespace Cup;\npublic class Right : Left { public void Turn() { } }\n",
    });
    const at = (sourceLine: number, sourceFile: string, targetFile: string, targetSymbol: string, relation: SymbolLink["relation"] = "reference"): SymbolLink =>
      link(sourceFile, relation === "reference" ? "(reference)" : "Internals.Ping", targetFile, targetSymbol, { sourceLine, relation });
    const { links } = await agreed(analyses, {
      pendingLinks: [
        // Both files define it.
        at(101, "home/Internals.cs", "away/Internals.cs", "Internals.Ping"),
        // Only the other file defines it, or the link is a call, or it has no class.
        at(102, "home/Internals.cs", "away/Internals.cs", "Internals.AwayOnly"),
        at(103, "home/Internals.cs", "away/Internals.cs", "Internals.Ping", "calls"),
        at(104, "home/Internals.cs", "away/Internals.cs", "Ping"),
        // A base does not depend on what derives from it, however far, and what derives from it does on the base.
        at(105, "cup/Base.cs", "cup/League.cs", "League.Rank"),
        at(106, "cup/League.cs", "cup/Base.cs", "Table.Rank"),
        // Two classes that extend each other: the way up ends.
        at(107, "home/Internals.cs", "cup/Loop.cs", "Left.Turn"),
        at(108, "cup/Loop2.cs", "cup/Loop.cs", "Left.Turn"),
      ],
    });
    expect(links.map((l) => l.sourceLine).filter((line) => line > 100)).toEqual([102, 103, 104, 106, 107]);
  });
});

describe("the graph of the components", () => {
  it("gets an edge for each link but those of a user, of a fan-out and within a file, and the graph of the links what it lacks", async () => {
    const analyses = await analysesOf({ "a.ts": "export const a = 1;\n", "b.ts": "export const b = 1;\n", "c.ts": "export const c = 1;\n", "d.ts": "export const d = 1;\n" });
    const ran = await agreed(analyses, {
      componentGraph: { "b.ts": ["kit.css"], "a.ts": ["b.ts"], "kit.css": [] },
      linkGraph: [{ source: "a.ts", target: "b.ts", proximity: 1, reason: "imports", calls: [] } as unknown as LinkInfo],
      pendingLinks: [
        link("d.ts", "d", "a.ts", "a"),
        link("a.ts", "a", "b.ts", "b"),
        link("a.ts", "a", "d.ts", "d"),
        link("a.ts", "a", "a.ts", "x"),
        link("a.ts", "a", "c.ts", "c", { navigational: true }),
        link("b.ts", "b", "c.ts", "c", { viaUsage: [{ file: "a.ts", line: 1 }] }),
        link("c.ts", "c", "b.ts", "b", { viaUsage: [] }),
      ],
    });
    expect(Object.entries(ran.componentGraph)).toEqual([["b.ts", ["kit.css"]], ["a.ts", ["b.ts", "d.ts"]], ["kit.css", []], ["d.ts", ["a.ts"]], ["c.ts", ["b.ts"]]]);
    expect(ran.importsOnly).toEqual({ "b.ts": ["kit.css"], "a.ts": ["b.ts"], "kit.css": [] });
    expect(ran.linkGraph.map(({ source, target, proximity }) => `${source} ${target} ${proximity}`)).toEqual(["a.ts b.ts 1", "b.ts kit.css 3", "a.ts d.ts 3", "d.ts a.ts 3", "c.ts b.ts 3"]);
  });

  it("gets the files that a file is built with, where they are", async () => {
    const analyses = await analysesOf({
      "lawn/src/lib.rs": `const A: &str = include_str!("../data/banner.txt");
const B: &str = include_str!("../data/lost.txt");
const C: &str = include_str!("rules.rs");
const D: &str = include_str!("/etc/club.txt");
const E: &str = include_str!("../../../club.txt");
const F: &str = include_str!("../data/banner.txt");
const G: &str = include_str!("lib.rs");
`,
      "lawn/src/rules.rs": "pub fn rules() {}\n",
      "main.rs": `const A: &str = include_str!("banner.txt");\n`,
    });
    const ran = await agreed(analyses, { onDisk: ["lawn/data/banner.txt", "banner.txt", "etc/club.txt"] });
    expect(ran.componentGraph).toEqual({ "lawn/src/lib.rs": ["lawn/data/banner.txt", "lawn/src/rules.rs"], "main.rs": ["banner.txt"] });
  });
});

describe("the edge to what a class extends", () => {
  /** The files each file extends from, without the edges that the links make. */
  const bases = async (files: Record<string, string>, change?: (analyses: FileAnalysis[]) => void, projectOf?: (rel: string) => string): Promise<Record<string, string[]>> => {
    const analyses = await analysesOf(files, projectOf);
    change?.(analyses);
    return (await agreed(analyses)).componentGraph;
  };

  it("goes to the one class of the name, the nearest of the project, or to none", async () => {
    const graph = await bases({
      "league/base/Club.java": "package league.base;\npublic class Club { }\n",
      "league/a/Table.java": "package league.a;\npublic class Table { }\n",
      "league/b/Table.java": "package league.b;\npublic class Table { }\n",
      "league/a/x/Cup.java": "package league.a.x;\npublic class Cup extends Table { }\n",
      "league/c/Tie.java": "package league.c;\npublic class Tie extends Table { }\n",
      "league/c/Near.java": "package league.c;\npublic class Near extends Club implements Unknown { }\n",
      "league/c/Self.java": "package league.c;\npublic class Self extends Self { }\n",
    });
    expect(graph["league/a/x/Cup.java"]).toEqual(["league/a/Table.java"]);
    expect(graph["league/c/Tie.java"] ?? []).toEqual([]);
    expect(graph["league/c/Near.java"]).toEqual(["league/base/Club.java"]);
    expect(graph["league/c/Self.java"] ?? []).toEqual([]);
  });

  it("stays in the project of the class before it leaves it, and in its languages", async () => {
    const graph = await bases(
      {
        "one/Club.cs": "public class Club { }\n",
        "two/Club.cs": "public class Club { }\n",
        "two/sub/Away.cs": "public class Away : Club { }\n",
        "three/Lost.cs": "public class Lost : Club { }\n",
        "three/Pitch.py": "class Lawn:\n    pass\n",
        "three/Green.cs": "public class Green : Lawn { }\n",
      },
      undefined,
      (rel) => rel.split("/")[0]!,
    );
    expect(graph).toEqual({ "two/sub/Away.cs": ["two/Club.cs"] });
  });

  it("goes by the qualifier: the class that it names, never a namesake beside it", async () => {
    const graph = await bases({
      "league/base.py": "class Club:\n    pass\n",
      "league/other.py": "class Club:\n    pass\nclass Car:\n    pass\n",
      "league/use.py": "from league import base\nimport league.other\nimport lost\n\nclass Home(base.Club):\n    pass\n\nclass Away(league.other.Car):\n    pass\n\nclass Gone(lost.Club):\n    pass\n",
      "shop/Base.php": "<?php\nnamespace Shop\\Base;\nclass Till { }\n",
      "shop/Till.php": "<?php\nnamespace Shop;\nclass Till extends \\Shop\\Base\\Till { }\n",
      "shop/Lost.php": "<?php\nnamespace Shop;\nclass Lost extends \\Other\\Till { }\n",
    });
    expect(graph["league/use.py"]).toEqual(expect.arrayContaining(["league/base.py", "league/other.py"]));
    expect(graph["shop/Till.php"]).toEqual(["shop/Base.php"]);
    expect(graph["shop/Lost.php"] ?? []).toEqual([]);
  });

  it("asks the default export of a file whose name an import chose, and for a named import any class of the name", async () => {
    const graph = await bases({
      "web/rest.ts": "class RestModel { }\nexport default RestModel;\n",
      "web/plain.ts": "export class Plain { }\n",
      "web/inner.ts": "export class Inner { }\n",
      "web/club.ts": `import Model from "./rest";\nexport class Club extends Model.Inner { }\n`,
      "web/car.ts": `import { Plain } from "./plain";\nexport class Car extends Plain.Inner { }\n`,
    });
    expect(graph["web/club.ts"]).toEqual(["web/rest.ts"]);
    expect(graph["web/car.ts"]).toEqual(["web/plain.ts", "web/inner.ts"]);
  });

  it("does not follow a name that two functions import from two modules", async () => {
    const use = (other: string): string => `def one():\n    import pit.kit as parts\n\ndef two():\n    import pit.${other} as parts\n\nclass Home(parts.Car):\n    pass\n`;
    const graph = await bases({
      "pit/kit.py": "class Car:\n    pass\n",
      "pit/shed.py": "class Car:\n    pass\n",
      "pit/apart.py": use("shed"),
      "pit/same.py": use("kit"),
      // Beside an import of the whole file that one counts.
      "pit/wide.py": `import pit.kit as parts\n\n${use("shed")}`,
    });
    expect(graph["pit/apart.py"] ?? []).toEqual([]);
    expect(graph["pit/same.py"]).toEqual(["pit/kit.py"]);
    expect(graph["pit/wide.py"]).toEqual(["pit/kit.py"]);
  });
});

describe("what the linker changes is what the steps read", () => {
  it("a class part that the linker names is a class of that name for them", async () => {
    const files = {
      "engine/include/club.h": "#pragma once\nnamespace Away {\nclass Club {\n public:\n  int points();\n};\n}\n",
      "engine/src/club.cpp": '#include "../include/club.h"\nint Away::Club::points() { return 3; }\n',
      "engine/src/keeper.cpp": "class Keeper : public Club { };\n",
    };
    const analyses = await analysesOf(files);
    const part = analyses.find((a) => a.filePath === "engine/src/club.cpp")!.classes[0]!;
    expect(part.name).toBe("Away::Club");
    const ran = await agreed(analyses);
    expect(ran.analyses.find((a) => a.filePath === "engine/src/club.cpp")!.classes[0]).toMatchObject({ name: "Club", namespace: "Away" });
    // The part is the nearest class of the name. Unnamed it would be the header.
    expect(edges(ran, "engine/src/keeper.cpp")).toEqual(["engine/src/club.cpp"]);
    analyses.find((a) => a.filePath === "engine/src/club.cpp")!.classes = [];
    expect(edges(await agreed(analyses), "engine/src/keeper.cpp")).toEqual(["engine/include/club.h"]);
  });

  it("a route that the linker drops takes its link along, and with it the edge", async () => {
    const routes = (called: string): Record<string, string> => ({
      "old/routes.js": `const express = require("express");
const shop = require("./shop");
const app = express();
function registerOld(router) {
  router.get("/old-clubs", shop.sell);
}
${called}
module.exports = {};
`,
      "old/shop.js": "function sell(req, res) { res.send(1); }\nmodule.exports = { sell };\n",
    });
    const [dropped, kept] = [await agreed(await analysesOf(routes(""))), await agreed(await analysesOf(routes("registerOld(app);")))];
    const routesOf = (ran: Ran): number => ran.analyses.find((a) => a.filePath === "old/routes.js")!.routes.length;
    expect([routesOf(dropped), routesOf(kept)]).toEqual([0, 1]);
    expect([dropped.componentGraph, kept.componentGraph]).toEqual([{}, { "old/routes.js": ["old/shop.js"] }]);
  });
});

describe("what opens a component or a form", () => {
  it("is the function that loads it and whatever calls that function", async () => {
    const dialog = "<template><p>Kit</p></template>\n<script setup lang=\"ts\">\nconst size = 1;\n</script>\n";
    const analyses = await analysesOf({
      "web/Kit.vue": dialog,
      "web/plain.ts": "export default function plain() { return 1; }\n",
      "web/dialogs.ts": `export async function KitDialog() { return import("./Kit.vue"); }
export async function PlainDialog() { return import("./plain"); }
`,
      "web/page.ts": `import { KitDialog, PlainDialog } from "./dialogs";
export function open() { KitDialog(); KitDialog(); PlainDialog(); }
export function other() { KitDialog(); }
`,
    });
    const used = link("web/child.ts", "emit", "web/dialogs.ts", "KitDialog", { viaUsage: [{ file: "web/page.ts", line: 1 }] });
    const child = createEmptyAnalysis("web/child.ts", "typescript");
    const { launches } = await agreed([...analyses, child].sort(byOrdinalKey((a) => a.filePath)), { pendingLinks: [used] });
    expect(launches).toEqual([
      { sourceFile: "web/dialogs.ts", sourceSymbol: "KitDialog", targetFile: "web/Kit.vue", launcher: "KitDialog", line: 1 },
      { sourceFile: "web/page.ts", sourceSymbol: "open", targetFile: "web/Kit.vue", launcher: "KitDialog", line: 2 },
    ]);
  });

  it("is the unit that makes a form or shows its instance, and for one that opens its own form who calls it", async () => {
    const form = (instance: string, cls: string): string => `object ${instance}: ${cls}\n  Caption = 'x'\nend\n`;
    const unit = (name: string, cls: string, methods: Record<string, string>, more = ""): string =>
      `unit ${name};\ninterface\ntype\n  ${cls} = class(TForm)\n${Object.keys(methods).map((m) => `    procedure ${m};\n`).join("")}  end;\n${more}implementation\n${Object.entries(methods).map(([m, body]) => `procedure ${cls}.${m};\nbegin\n  ${body}\nend;\n`).join("")}end.\n`;
    const analyses = await analysesOf({
      "Main.dfm": form("frmMain", "TfrmMain"),
      "Main.pas": unit("Main", "TfrmMain", {
        Edit: "frmKit := TfrmKit.Create(Self);",
        Wait: "frmWait.ShowModal;\n  frmWait.Show;",
        None: "x := TFileStream.Create(1);\n  DM.frmKit.Create;\n  frmKit.Close;\n  y := TfrmTwin.Create(Self);",
        Ask: "TfrmAsk.Ask;",
      }),
      "Kit.dfm": form("frmKit", "TfrmKit"),
      "Wait.dfm": form("frmWait", "TfrmWait"),
      "TwinA.dfm": form("frmTwinA", "TfrmTwin"),
      "TwinB.dfm": form("frmTwinB", "TfrmTwin"),
      "Ask.dfm": form("frmAsk", "TfrmAsk"),
      "Ask.pas": unit("Ask", "TfrmAsk", { Ask: "f := TfrmAsk.Create(nil);" }),
      "Helpers.pas": "unit Helpers;\ninterface\nprocedure ShowKit;\nimplementation\nprocedure ShowKit;\nbegin\n  f := TfrmKit.Create(nil);\nend;\nend.\n",
    });
    const calls = [
      link("Main.pas", "TfrmMain.Ask", "Ask.pas", "TfrmAsk.Ask", { sourceLine: 31 }),
      link("Helpers.pas", "<setup>", "Ask.pas", "TfrmAsk.Ask", { sourceLine: 9 }),
    ];
    const { launches } = await agreed(analyses, { pendingLinks: calls });
    const spelled = launches.map((l) => `${l.sourceFile} ${l.sourceSymbol} → ${l.targetFile} by ${l.launcher}`);
    expect(spelled).toEqual([
      "Helpers.pas ShowKit → Kit.dfm by ShowKit",
      "Main.dfm Edit → Kit.dfm by Edit",
      "Main.dfm Wait → Wait.dfm by Wait",
      "Main.dfm TfrmMain.Ask → Ask.dfm by Ask",
      "Helpers.pas Ask → Ask.dfm by Ask",
    ]);
    // No form, no registry.
    expect((await agreed(analyses.filter((a) => a.language !== "dfm"))).launches).toEqual([]);
  });
});

describe("who works them out", () => {
  const files = { "a.ts": `import { b } from "./b";\nexport const a = () => b();\n`, "b.ts": "export const b = () => 1;\n" };

  it("is TypeScript where the linker left no session, and it says so to whoever asks for Rust alone", async () => {
    const analyses = await analysesOf(files);
    const closed: string[] = [];
    const without = (input: EdgesFromLinks): void => {
      input.session?.close();
      delete input.session;
    };
    for (const engine of ["rust", "both"]) {
      expect((await run(engine, analyses, { between: without })).said).toEqual(["the linker left no session", "bridged 0", "joining"]);
      const enhanced = (input: EdgesFromLinks): void => {
        const { close } = input.session!;
        input.session = { ...input.session!, close: () => void (closed.push(engine), close()) };
        input.enhanced = async (links) => (closed.push("LSP"), links.slice(1));
      };
      const ran = await run(engine, analyses, { between: enhanced });
      expect(ran.said).toEqual(["LSP may change the links", "bridged 0", "joining"]);
    }
    // The memory of the session is free before the servers start.
    expect(closed).toEqual(["rust", "LSP", "both", "LSP"]);
    expect((await run("ts", analyses)).said).toEqual(["bridged 0", "joining"]);
  });

  it("is TypeScript where the files are not in path order, as the first or the last of several may decide", async () => {
    const extending = await analysesOf({
      "@spec/kit.cs": "public class Kit : Base { }\npublic class Cup : Other { }\n",
      "api/base.cs": "public class Base { public void Rank() { } }\n",
      "api/cup.cs": "public class Cup : Base { public void Rank() { } }\n",
    });
    const overrides: Given = { pendingLinks: [link("api/base.cs", "(reference)", "api/cup.cs", "Cup.Rank", { relation: "reference", sourceLine: 101 })] };
    // Two modules end as the import does, and only the last one has the class.
    const importing = await analysesOf({ "cup/club.dart": "", "kit/club.dart": "class Club {}\n", "squad/car.dart": "import 'league.club';\n\nclass Car implements Club {}\n" });
    for (const [analyses, given] of [[extending, overrides], [importing, {}]] as const) {
      const turned = [...analyses.slice(1), analyses[0]!];
      const { said: _, ...ts } = await run("ts", turned, given);
      for (const engine of ["rust", "both"]) {
        const { said: told, ...rest } = await run(engine, turned, given);
        expect(told).toEqual(["the files are not in the order of their paths", "bridged 0", "joining"]);
        expect(rest).toEqual(ts);
      }
      await agreed(analyses, given);
    }
  });

  it("is TypeScript after an error of the module, on graphs that nothing has touched, with one warning", async () => {
    const analyses = await analysesOf(files);
    const broken = (message: string) => (input: EdgesFromLinks): void => {
      input.session = { ...input.session!, run: () => { throw new Error(message); } };
    };
    const { said: told, ...rest } = await run("rust", analyses, { between: broken("the pit is closed") });
    const { said: _, ...ts } = await run("ts", analyses);
    expect(told).toEqual(["The edges of the links in Rust failed, so TypeScript works them out: the pit is closed", "bridged 0", "joining"]);
    expect(rest).toEqual(ts);
    await expect(run("both", analyses, { between: broken("the pit is closed") })).rejects.toThrow('the two engines differ in unit "edges": only Rust fails (the pit is closed)');
  });

  it("ends with an error where the two start from other facts, and closes the session all the same", async () => {
    const analyses = await analysesOf(files);
    const kept: EdgesFromLinks[] = [];
    const changed = (change: (input: EdgesFromLinks) => void) => (input: EdgesFromLinks): void => void (kept.push(input), change(input));
    await expect(run("both", analyses, { between: changed((input) => void (input.analyses[0]!.imports = [])) })).rejects.toThrow('in unit "edges": the analyses it starts from at ');
    await expect(run("both", analyses, { between: changed((input) => void input.links.pop()) })).rejects.toThrow('in unit "edges": the links it starts from at ');
    await expect(run("rust", analyses, { between: changed((input) => void (input.rules = () => { throw new Error("no rules"); })) })).rejects.toThrow("no rules");
    expect(kept).toHaveLength(3);
    for (const { session } of kept) expect(() => session!.run("edges", [])).toThrow("the session of the linker is closed");
  });
});
