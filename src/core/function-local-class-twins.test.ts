import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";
import { classesByName } from "./twin-classes.js";
import type { FileAnalysis } from "../types/analysis.js";

/**
 * A class a function declares for itself beside a class of the same name no function holds: the name means the second
 * everywhere outside that function, and the first is reached from inside it or through what the function returns.
 */
const FILES: Record<string, string[]> = {
  "ts/engine.ts": ["export class Engine { start() {} }"],
  "ts/league.ts": [
    "import { Engine } from './engine.js';",
    "export class Club {",
    "  engine: Engine = new Engine();",
    "  train() {}",
    "  warm() { this.train(); this.engine.start(); }",
    "}",
    "class Mast { start() {} }",
    "export function setup() {",
    "  class Club {",
    "    engine: Mast = new Mast();",
    "    train() {}",
    "    drill() {}",
    "    hoist() { this.engine.start(); }",
    "  }",
    "  const c = new Club();",
    "  c.train();",
    "  c.drill();",
    "  return c;",
    "}",
    "export function outside() { setup().drill(); setup().train(); }",
  ],
  "ts/app.ts": [
    "import { Club, setup } from './league.js';",
    "import * as league from './league.js';",
    "export function start() {",
    "  const c = new Club();",
    "  c.train();",
    "  c.drill();",
    "}",
    "export function typed(c: Club) { c.train(); c.engine.start(); }",
    "export class Away extends Club { run() { super.train(); } }",
    "export function qualified() { const c = new league.Club(); c.train(); }",
    "export function made() {",
    "  const c = setup();",
    "  c.train();",
    "  c.drill();",
    "}",
  ],
  "js/ground.js": [
    "export class Ground { kick() {} }",
    "export function first() {",
    "  class Ground {",
    "    kick() {}",
    "    mow() {}",
    "  }",
    "  class Club extends Ground {",
    "    run() { this.mow(); super.kick(); }",
    "  }",
    "  return new Club();",
    "}",
    "export function second() {",
    "  class Ground {",
    "    kick() {}",
    "  }",
    "  const g = new Ground();",
    "  g.kick();",
    "}",
    "export class Match extends Ground { play() { super.kick(); } }",
    "export class Kit { wash() {} }",
    "export function makeKit() {",
    "  class Kit {",
    "    fold() {}",
    "  }",
    "  return new Kit();",
    "}",
    "export function pack() { makeKit().fold(); new Kit().wash(); }",
    "export function store() {",
    "  class Kit { fold() {} }",
    "  class Bay {",
    "    constructor() { this.kit = new Kit(); }",
    "    tidy() { this.kit.fold(); }",
    "  }",
    "  return new Bay();",
    "}",
  ],
  "js/kit.test.js": [
    "module('kits', function () {",
    "  test('folds', function (assert) {",
    "    class Bib { fold() {} }",
    "    const bib = new Bib();",
    "    assert.ok(bib.fold());",
    "  });",
    "  test('washes', function (assert) {",
    "    class Bib { wash() {} }",
    "    const bib = new Bib();",
    "    assert.ok(bib.wash());",
    "  });",
    "});",
  ],
  "ts/side.ts": [
    "export interface Side { play(): void }",
    "export function home() {",
    "  class Team implements Side { play() {} }",
    "  return new Team();",
    "}",
    "export function away() {",
    "  class Team implements Side { play() {} }",
    "  return new Team();",
    "}",
    "export interface Hall { open(): void }",
    "export class Lounge { open() {} }",
    "export function host() {",
    "  class Lounge implements Hall { open() {} }",
    "  return new Lounge();",
    "}",
    "export function visit(h: Hall) { h.open(); }",
  ],
  "py/league.py": [
    "class Club:",
    "    def __init__(self): pass",
    "    def train(self): return 1",
    "",
    "def make_club():",
    "    class Club:",
    "        def train(self): return 2",
    "        def drill(self): return 3",
    "    return Club()",
    "",
    "def plain() -> Club:",
    "    return Club()",
  ],
  "py/app.py": [
    "from league import Club, make_club, plain",
    "def start():",
    "    c = Club()",
    "    c.train()",
    "def made():",
    "    c = make_club()",
    "    c.train()",
    "    c.drill()",
    "def stated():",
    "    c = plain()",
    "    c.train()",
  ],
  "rs/src/club.rs": [
    "pub struct Club;",
    "impl Club {",
    "    pub fn train(&self) {}",
    "}",
    "pub fn setup() {",
    "    struct Club;",
    "    impl Club {",
    "        fn train(&self) {}",
    "    }",
    "    let c = Club;",
    "    c.train();",
    "}",
  ],
  "rs/src/wash.rs": [
    "pub trait Wash { fn wash(&self); }",
    "pub fn home() {",
    "    struct Shed;",
    "    impl Wash for Shed { fn wash(&self) {} }",
    "}",
    "pub fn away() {",
    "    struct Shed;",
    "    impl Wash for Shed { fn wash(&self) {} }",
    "}",
  ],
  "rs/src/main.rs": [
    "mod wash;",
    "mod club;",
    "use club::Club;",
    "fn typed(c: &Club) {",
    "    c.train();",
    "}",
    "fn main() {}",
  ],
  "rs/Cargo.toml": ["[package]", 'name = "league"', 'version = "0.1.0"'],
  "swift/League.swift": [
    "class Club {",
    "  func train() {}",
    "  func warm() { train() }",
    "}",
    "func setup() {",
    "  class Club {",
    "    func train() {}",
    "  }",
    "  let c = Club()",
    "  c.train()",
    "}",
  ],
  "swift/App.swift": ["func typed(c: Club) {", "  c.train()", "}"],
};

/** A held class that uses its own members, builds itself through a static method and stands beside a function returning the outer one. */
const OWN: Record<string, string[]> = {
  "own/club.ts": [
    "class Club {",
    "  name = '';",
    "  train() {}",
    "}",
    "export function setup() {",
    "  class Club {",
    "    constructor(kit: number) {}",
    "    static make() { return new Club(1); }",
    "    train() {}",
    "    drill() { this.train(); this.sign(); }",
    "    sign() {}",
    "  }",
    "  const c = new Club(2);",
    "  const d = Club.make();",
    "  d.drill();",
    "  d.train();",
    "}",
    "export function convert(kit: number): Club {",
    "  class Club { train() {} }",
    "  new Club().train();",
    "  return find(kit);",
    "}",
    "export function go() { convert(1).train(); }",
  ],
  "own/club.py": [
    "class Club:",
    "    kits = 1",
    "    def train(self): pass",
    "def setup():",
    "    class Club:",
    "        def __init__(self): pass",
    "        def train(self): pass",
    "        def drill(self):",
    "            self.train()",
    "            self.sign()",
    "        def sign(self): pass",
    "    c = Club()",
    "    c.drill()",
    "def convert(kit) -> Club:",
    "    class Club:",
    "        def train(self): pass",
    "    return find(kit)",
    "def go():",
    "    convert(1).train()",
  ],
  "own/src/lib.rs": [
    "pub struct Club;",
    "impl Club {",
    "    pub fn train(&self) {}",
    "}",
    "pub fn setup() {",
    "    struct Club;",
    "    impl Club {",
    "        fn make() -> Self { Club }",
    "        fn train(&self) {}",
    "        fn drill(&self) {",
    "            self.train();",
    "            self.sign();",
    "        }",
    "        fn sign(&self) {}",
    "    }",
    "    let c = Club::make();",
    "    c.drill();",
    "    c.train();",
    "}",
    "pub fn convert(kit: u8) -> Club {",
    "    struct Club;",
    "    impl Club { fn train(&self) {} }",
    "    find(kit)",
    "}",
    "pub fn go() {",
    "    convert(1).train();",
    "}",
  ],
  "own/Cargo.toml": ["[package]", 'name = "club"', 'version = "0.1.0"'],
  "own/Club.swift": [
    "class Club {",
    "  func train() {}",
    "}",
    "func setup() {",
    "  class Club {",
    "    func train() {}",
    "    func drill() {",
    "      self.train()",
    "      self.sign()",
    "    }",
    "    func sign() {}",
    "  }",
    "  Club().drill()",
    "}",
  ],
  "own/club.cpp": [
    "struct Club {",
    "  void train() {}",
    "};",
    "void setup() {",
    "  struct Club {",
    "    void train() {}",
    "    void sign() {}",
    "    void drill() {",
    "      this->train();",
    "      this->sign();",
    "    }",
    "  };",
    "  Club c;",
    "  c.drill();",
    "}",
  ],
};
Object.assign(FILES, OWN);

interface Link { sourceFile: string; sourceSymbol: string; sourceLine: number; callName: string; targetFile: string; targetSymbol: string; targetLine: number; confidence: string; strategy: string }

describe("a class a function declares beside a namesake no function holds", () => {
  let dir: string;
  let links: Link[];
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-local-twins-"));
    for (const [rel, text] of Object.entries(FILES)) {
      await mkdir(dirname(join(dir, "app", rel)), { recursive: true });
      await writeFile(join(dir, "app", rel), `${text.join("\n")}\n`);
    }
    await analyze({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false, stableOutput: true });
    links = ((await loadReportSummary(join(dir, "out"))).symbolLinks ?? []) as Link[];
  }, 180_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  /** Where a call lands: `file:line`, with `?` after it for a tie; null when it links nothing. */
  const at = (file: string, line: number, callName: string): string | null => {
    const hits = links.filter((l) => l.sourceFile === file && l.sourceLine === line && l.callName === callName && l.strategy !== "reference");
    return hits.length === 0 ? null : hits.map((l) => `${l.targetFile}:${l.targetLine}${l.confidence === "AMBIGUOUS" ? "?" : ""}`).join(" ");
  };

  it("is not what an import of the name reaches", () => {
    expect(at("ts/app.ts", 4, "Club")).toBe("ts/league.ts:2");
    expect(at("ts/app.ts", 5, "c.train")).toBe("ts/league.ts:4");
    expect(at("ts/app.ts", 6, "c.drill")).toBeNull();
    expect(at("ts/app.ts", 8, "c.train")).toBe("ts/league.ts:4");
    expect(at("ts/app.ts", 9, "super.train")).toBe("ts/league.ts:4");
    expect(at("ts/app.ts", 10, "league.Club")).toBe("ts/league.ts:2");
    expect(at("ts/app.ts", 10, "c.train")).toBe("ts/league.ts:4");
    expect(at("py/app.py", 3, "Club")).toBe("py/league.py:2");
    expect(at("py/app.py", 4, "c.train")).toBe("py/league.py:3");
    expect(at("rs/src/main.rs", 5, "c.train")).toBe("rs/src/club.rs:3");
    expect(at("swift/App.swift", 2, "c.train")).toBe("swift/League.swift:2");
  });

  it("is what its own function's lines reach", () => {
    expect(at("ts/league.ts", 16, "c.train")).toBe("ts/league.ts:11");
    expect(at("ts/league.ts", 17, "c.drill")).toBe("ts/league.ts:12");
    expect(at("rs/src/club.rs", 11, "c.train")).toBe("rs/src/club.rs:8");
    expect(at("swift/League.swift", 10, "c.train")).toBe("swift/League.swift:7");
  });

  it("leaves the outer class's own calls certain", () => {
    expect(at("ts/league.ts", 5, "this.train")).toBe("ts/league.ts:4");
    expect(at("swift/League.swift", 3, "train")).toBe("swift/League.swift:2");
  });

  it("types a field each declares by its own declaration", () => {
    expect(at("ts/league.ts", 5, "this.engine.start")).toBe("ts/engine.ts:1");
    expect(at("ts/league.ts", 13, "this.engine.start")).toBe("ts/league.ts:7");
    expect(at("ts/app.ts", 8, "c.engine.start")).toBe("ts/engine.ts:1");
  });

  it("types a field of a class beside it", () => {
    expect(at("js/ground.js", 32, "this.kit.fold")).toBe("js/ground.js:29");
  });

  it("is what a call of the function that returns it hands back", () => {
    expect(at("ts/app.ts", 13, "c.train")).toBe("ts/league.ts:11");
    expect(at("ts/app.ts", 14, "c.drill")).toBe("ts/league.ts:12");
    expect(at("ts/league.ts", 20, "setup().drill")).toBe("ts/league.ts:12");
    expect(at("ts/league.ts", 20, "setup().train")).toBe("ts/league.ts:11");
    expect(at("js/ground.js", 27, "makeKit().fold")).toBe("js/ground.js:23");
    expect(at("js/ground.js", 27, "new Kit().wash")).toBe("js/ground.js:20");
    expect(at("py/app.py", 7, "c.train")).toBe("py/league.py:7");
    expect(at("py/app.py", 8, "c.drill")).toBe("py/league.py:8");
    expect(at("py/app.py", 11, "c.train")).toBe("py/league.py:3");
  });

  it("calls its own members through this and self", () => {
    expect(at("own/club.ts", 10, "this.train")).toBe("own/club.ts:9");
    expect(at("own/club.ts", 10, "this.sign")).toBe("own/club.ts:11");
    expect(at("own/club.py", 9, "self.train")).toBe("own/club.py:7");
    expect(at("own/club.py", 10, "self.sign")).toBe("own/club.py:11");
    expect(at("own/src/lib.rs", 11, "self.train")).toBe("own/src/lib.rs:9");
    expect(at("own/src/lib.rs", 12, "self.sign")).toBe("own/src/lib.rs:14");
    expect(at("own/Club.swift", 8, "self.train")).toBe("own/Club.swift:6");
    expect(at("own/Club.swift", 9, "self.sign")).toBe("own/Club.swift:11");
    expect(at("own/club.cpp", 9, "this.train")).toBe("own/club.cpp:6");
    expect(at("own/club.cpp", 10, "this.sign")).toBe("own/club.cpp:7");
  });

  it("runs its own constructor", () => {
    expect(at("own/club.ts", 13, "Club")).toBe("own/club.ts:7");
    expect(at("own/club.py", 12, "Club")).toBe("own/club.py:6");
  });

  it("is what its static method builds", () => {
    expect(at("own/club.ts", 14, "Club.make")).toBe("own/club.ts:8");
    expect(at("own/club.ts", 15, "d.drill")).toBe("own/club.ts:10");
    expect(at("own/club.ts", 16, "d.train")).toBe("own/club.ts:9");
    expect(at("own/src/lib.rs", 16, "Club.make")).toBe("own/src/lib.rs:8");
    expect(at("own/src/lib.rs", 17, "c.drill")).toBe("own/src/lib.rs:10");
    expect(at("own/src/lib.rs", 18, "c.train")).toBe("own/src/lib.rs:9");
  });

  it("is not what the header of its function names", () => {
    expect(at("own/club.ts", 23, "convert(1).train")).toBe("own/club.ts:3");
    expect(at("own/club.py", 19, "convert(1).train")).toBe("own/club.py:3");
    expect(at("own/src/lib.rs", 26, "convert().train")).toBe("own/src/lib.rs:3");
  });

  it("types a name of the module's own code by the callback the call stands in", () => {
    const module = links.filter((l) => l.sourceFile === "js/kit.test.js" && l.sourceSymbol === "<setup>" && l.callName.startsWith("bib."));
    expect(module.map((l) => `${l.callName}:${l.targetLine}`).sort()).toEqual(["bib.fold:3", "bib.wash:8"]);
  });

  it("implements an interface as itself, beside a namesake that does or does not", () => {
    const fanned = (file: string) => links.filter((l) => l.strategy === "interface-fanout" && l.sourceFile === file && l.sourceLine === 1).map((l) => l.targetLine).sort();
    expect(fanned("ts/side.ts")).toEqual([3, 7]);
    expect(fanned("rs/src/wash.rs")).toEqual([4, 8]);
    expect(links.filter((l) => l.targetSymbol.includes("@L"))).toEqual([]);
    expect(at("ts/side.ts", 16, "h.open")).toBe("ts/side.ts:13");
  });

  it("is read for each of several functions, and as the base a class beside it extends", () => {
    expect(at("js/ground.js", 8, "this.mow")).toBe("js/ground.js:5");
    expect(at("js/ground.js", 8, "super.kick")).toBe("js/ground.js:4");
    expect(at("js/ground.js", 17, "g.kick")).toBe("js/ground.js:14");
    expect(at("js/ground.js", 19, "super.kick")).toBe("js/ground.js:1");
  });
});

describe("classesByName", () => {
  const cls = (name: string, line: number, endLine: number) => ({ name, line, endLine, methods: [], properties: [], implements: [], decorators: [] });
  const read = (classes: ReturnType<typeof cls>[]) =>
    classesByName({ classes, functions: [{ name: "setup", line: 10, endLine: 20, calls: [], params: [] }] } as unknown as FileAnalysis).map((c) => c.line);

  it("leaves out a function's own class beside one at the top of the file", () => {
    expect(read([cls("Club", 1, 3), cls("Club", 11, 13), cls("Kit", 14, 16)])).toEqual([1, 14]);
  });

  it("keeps both where the other is nested in a class", () => {
    expect(read([cls("League", 1, 6), cls("Club", 2, 4), cls("Club", 11, 13)])).toEqual([1, 2, 11]);
  });
});
