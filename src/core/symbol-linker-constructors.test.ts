/**
 * A call constructing a class reaches the constructor its arguments choose:
 * Kotlin secondary constructors (all named `constructor`), Java and C#
 * class-named ones, and a class built in the file that declares it. Through
 * the real per-file pipeline, then the linker.
 */
import { describe, it, expect } from "vitest";
import { join } from "node:path";
import { buildSymbolLinks } from "./symbol-linker.js";
import type { FileAnalysis, Language } from "../types/analysis.js";
import { analyzeEach } from "./scan-testkit.js";

async function analyzeAll(files: Record<string, string>, language: Language): Promise<FileAnalysis[]> {
  return analyzeEach(files, { language });
}

/** Each call `from` makes, as `line callName -> file::symbol@line [strategy]`. */
function callsFrom(analyses: FileAnalysis[], from: string): string[] {
  return buildSymbolLinks(analyses)
    .filter((l) => l.sourceFile === from && l.sourceSymbol !== "(reference)")
    .map((l) => `${l.sourceLine} ${l.callName} -> ${l.targetFile}::${l.targetSymbol}@${l.targetLine} [${l.strategy}]`)
    .sort();
}

const kotlinClub = [
  "package league",
  "",
  "class Club(val name: String) {",
  "    constructor(id: Int) : this(id.toString())",
  "    constructor(name: String, founded: Int) : this(name)",
  "}",
  "",
].join("\n");

describe("constructor overloads", () => {
  it("Kotlin: a call naming the class reaches the primary or secondary constructor its arguments fit", async () => {
    const analyses = await analyzeAll({
      "league/Club.kt": kotlinClub,
      "league/Main.kt": [
        "package league",
        "",
        "fun main() {",
        "    val a = Club(\"Rovers\")",
        "    val b = Club(3)",
        "    val c = Club(\"United\", 1900)",
        "}",
        "",
      ].join("\n"),
    }, "kotlin");
    expect(callsFrom(analyses, "league/Main.kt")).toEqual([
      "4 Club -> league/Club.kt::Club.constructor@3 [constructor]",
      "5 Club -> league/Club.kt::Club.constructor@4 [constructor]",
      "6 Club -> league/Club.kt::Club.constructor@5 [constructor]",
    ]);
  });

  it("Kotlin: in the file declaring the class, the call reaches the chosen constructor, not the class", async () => {
    const analyses = await analyzeAll({
      "league/Club.kt": `${kotlinClub}\nclass Cup {\n    fun draw() {\n        val c = Club(3)\n        val d = Club("Town")\n    }\n}\n`,
    }, "kotlin");
    expect(callsFrom(analyses, "league/Club.kt")).toEqual([
      "10 Club -> league/Club.kt::Club.constructor@4 [constructor]",
      "11 Club -> league/Club.kt::Club.constructor@3 [constructor]",
      // Both secondary constructors (`constructor(id: Int) : this(id.toString())`) run the primary one.
      "4 new Club -> league/Club.kt::Club.constructor@3 [constructor]",
      "5 new Club -> league/Club.kt::Club.constructor@3 [constructor]",
    ]);
  });

  it("Java: `new Garage(…)` in the file declaring it reaches the class-named constructor its arguments fit", async () => {
    const analyses = await analyzeAll({
      "garage/Garage.java": [
        "package garage;",
        "",
        "public class Garage {",
        "    public Garage(String name) {}",
        "    public Garage(int bays) {}",
        "",
        "    static Garage open() {",
        "        return new Garage(3);",
        "    }",
        "}",
        "",
        "class Car {",
        "    void park() {",
        "        Garage g = new Garage(\"West\");",
        "    }",
        "}",
        "",
      ].join("\n"),
    }, "java");
    expect(callsFrom(analyses, "garage/Garage.java")).toEqual([
      "14 new Garage -> garage/Garage.java::Garage.Garage@4 [constructor]",
      "8 new Garage -> garage/Garage.java::Garage.Garage@5 [constructor]",
    ]);
  });

  it("C#: `new Garage(…)` beside the class reaches the constructor its arguments fit, and a class without one", async () => {
    const analyses = await analyzeAll({
      "Cars/Garage.cs": [
        "namespace Cars",
        "{",
        "    public class Garage",
        "    {",
        "        public Garage(string name) {}",
        "        public Garage(int bays) {}",
        "    }",
        "",
        "    public class Tyre {}",
        "",
        "    public class Fitter",
        "    {",
        "        public void Run()",
        "        {",
        "            var a = new Garage(\"North\");",
        "            var b = new Garage(4);",
        "            var t = new Tyre();",
        "        }",
        "    }",
        "}",
        "",
      ].join("\n"),
    }, "csharp");
    expect(callsFrom(analyses, "Cars/Garage.cs")).toEqual([
      "15 new Garage -> Cars/Garage.cs::Garage.Garage@5 [constructor]",
      "16 new Garage -> Cars/Garage.cs::Garage.Garage@6 [constructor]",
      "17 new Tyre -> Cars/Garage.cs::Tyre@9 [constructor]",
    ]);
  });
});

describe("construction reaches the constructor the class itself declares", () => {
  /** Each call `from` makes, as `line callName -> file::symbol [strategy/relation]`. */
  function made(analyses: FileAnalysis[], from: string): string[] {
    return buildSymbolLinks(analyses)
      .filter((l) => l.sourceFile === from && l.sourceSymbol !== "(reference)")
      .map((l) => `${l.sourceLine} ${l.callName} -> ${l.targetFile}::${l.targetSymbol} [${l.strategy}/${l.relation}]`)
      .sort();
  }

  it("Python: an imported or same-file class called by name reaches its own __init__, never a base's", async () => {
    const analyses = await analyzeAll({
      "league/models.py": [
        "class Model:",
        "    def __init__(self, **kw):",
        "        self.kw = kw",
        "",
        "class Player(Model):",
        "    def __init__(self, name, number):",
        "        super().__init__(name=name)",
        "",
        "class Coach(Model):",
        "    pass",
        "",
      ].join("\n"),
      "league/squad.py": [
        "from league.models import Player, Coach",
        "",
        "class Kit:",
        "    def __init__(self, colour):",
        "        self.colour = colour",
        "",
        "def pick_squad():",
        "    p = Player(\"Nine\", 9)",
        "    c = Coach(name=\"Boss\")",
        "    k = Kit(\"red\")",
        "    return [p, c, k]",
        "",
      ].join("\n"),
    }, "python");
    expect(made(analyses, "league/squad.py")).toEqual([
      "10 Kit -> league/squad.py::Kit.__init__ [constructor/instantiates]",
      "8 Player -> league/models.py::Player.__init__ [constructor/instantiates]",
      // No constructor of its own: the class, never `Model.__init__`.
      "9 Coach -> league/models.py::Coach [direct/calls]",
    ]);
  });

  it("TypeScript: `new X(…)` imported or beside the class reaches its own constructor; a JSX element stays on the class", async () => {
    const analyses = await analyzeAll({
      "src/models.tsx": [
        "export class Base { constructor(public id: string) {} }",
        "export class Player extends Base {",
        "  constructor(public name: string, public shirt: number) { super(name); }",
        "}",
        "export class Coach extends Base {}",
        "export class Board { constructor(props: object) {} render() { return null; } }",
        "",
      ].join("\n"),
      "src/squad.tsx": [
        "import { Player, Coach, Board } from \"./models\";",
        "class Kit { constructor(public colour: string) {} }",
        "export function pickSquad() {",
        "  const p = new Player(\"Nine\", 9);",
        "  const c = new Coach(\"Boss\");",
        "  const k = new Kit(\"red\");",
        "  return <Board />;",
        "}",
        "",
      ].join("\n"),
    }, "typescript");
    expect(made(analyses, "src/squad.tsx")).toEqual([
      "4 Player -> src/models.tsx::Player.constructor [constructor/instantiates]",
      "5 Coach -> src/models.tsx::Coach [direct/calls]",
      "6 Kit -> src/squad.tsx::Kit.constructor [constructor/instantiates]",
      "7 Board -> src/models.tsx::Board [direct/calls]",
    ]);
  });

  it("Rust: a tuple struct built by name never reaches its `new` function", async () => {
    const analyses = await analyzeAll({
      "src/score.rs": [
        "pub struct Score(pub u32);",
        "impl Score {",
        "    pub fn new(v: u32) -> Self { Score(v) }",
        "}",
        "pub fn opening() -> Score {",
        "    Score(0)",
        "}",
        "",
      ].join("\n"),
    }, "rust");
    expect(made(analyses, "src/score.rs").filter((l) => l.includes(" Score -> "))).toEqual([
      "3 Score -> src/score.rs::Score [direct/calls]",
      "6 Score -> src/score.rs::Score [direct/calls]",
    ]);
  });

  it("Swift: a call naming the class reaches its own `init`", async () => {
    const analyses = await analyzeAll({
      "Sources/League/Models.swift": [
        "class Person {",
        "    init(name: String) {}",
        "}",
        "class Player: Person {",
        "    init(name: String, number: Int) { super.init(name: name) }",
        "}",
        "class Coach: Person {}",
        "",
      ].join("\n"),
      "Sources/League/Squad.swift": [
        "func pick() {",
        "    let p = Player(name: \"Nine\", number: 9)",
        "    let c = Coach(name: \"Boss\")",
        "}",
        "",
      ].join("\n"),
    }, "swift");
    expect(made(analyses, "Sources/League/Squad.swift")).toEqual([
      "2 Player -> Sources/League/Models.swift::Player.init [constructor/instantiates]",
      "3 Coach -> Sources/League/Models.swift::Coach [constructor/instantiates]",
    ]);
  });
});

describe("C# accessors and chained constructors link", () => {
  it("links accessor calls from the property and `this(…)`/`base(…)` to the overload the arguments choose", async () => {
    const analyses = await analyzeAll({
      "League/Club.cs": [
        "namespace League",
        "{",
        "    public class Club",
        "    {",
        "        public Club(string name) {}",
        "        public Club(string name, int rank) : this(name) {}",
        "        public int Total { get { return Tally(); } }",
        "        private int Tally() { return 1; }",
        "    }",
        "",
        "    public class Giants : Club",
        "    {",
        "        public Giants(string n) : base(n, 1) {}",
        "    }",
        "}",
        "",
      ].join("\n"),
    }, "csharp");
    const links = buildSymbolLinks(analyses).filter((l) => l.sourceSymbol !== "(reference)");
    const from = (sym: string) => links.filter((l) => (l.sourceSymbol === sym || l.sourceSymbol.endsWith(`.${sym}`))).map((l) => `${l.callName} -> ${l.targetSymbol}@${l.targetLine} [${l.strategy}]`);
    expect(from("Club.Total")).toEqual(["Tally -> Club.Tally@8 [direct]"]);
    expect(from("Club.Club")).toEqual(expect.arrayContaining(["new Club -> Club.Club@5 [constructor]"]));
    expect(from("Giants.Giants")).toEqual(["new Club -> Club.Club@6 [constructor]"]);
  });
});

describe("construction without a written constructor call", () => {
  const relations = (analyses: FileAnalysis[], from: string) =>
    buildSymbolLinks(analyses)
      .filter((l) => l.sourceFile === from && l.relation === "instantiates")
      .map((l) => `${l.callName} -> ${l.targetFile}::${l.targetSymbol}`)
      .sort();

  it("Java: `new Club()` with no declared constructor reaches the same-package class, never a namesake", async () => {
    const analyses = await analyzeAll({
      "com/example/league/Club.java": "package com.example.league;\npublic class Club { public String name; }\n",
      "com/example/other/Club.java": "package com.example.other;\npublic class Club { public Club(int x) {} }\n",
      "com/example/league/Main.java": "package com.example.league;\npublic class Main { void run() { Club c = new Club(); } }\n",
    }, "java");
    expect(relations(analyses, "com/example/league/Main.java")).toEqual(["new Club -> com/example/league/Club.java::Club"]);
  });

  it("Java: `super(...)` and `this(...)` reach the constructor the language runs", async () => {
    const analyses = await analyzeAll({
      "com/example/league/Base.java": "package com.example.league;\npublic class Base { public Base(String n) {} }\n",
      "com/example/other/Base.java": "package com.example.other;\npublic class Base { public Base(String n) {} }\n",
      "com/example/league/Derived.java": [
        "package com.example.league;",
        "public class Derived extends Base {",
        "  public Derived() { this(\"x\"); }",
        "  public Derived(String s) { super(s); }",
        "}",
        "",
      ].join("\n"),
    }, "java");
    expect(relations(analyses, "com/example/league/Derived.java")).toEqual([
      "new Base -> com/example/league/Base.java::Base.Base",
      "new Derived -> com/example/league/Derived.java::Derived.Derived",
    ]);
  });

  it("Go: a composite literal constructs its struct; a namesake package and a slice literal link nothing", async () => {
    const analyses = await analyzeAll({
      "models/club.go": "package models\ntype Club struct { Name string }\nfunc New() Club { return Club{} }\n",
      "other/club.go": "package other\ntype Club struct { ID int }\n",
      "svc/svc.go": "package svc\nimport \"example.com/league/models\"\nfunc Make() *models.Club { c := &models.Club{Name: \"x\"}; s := []string{\"a\"}; _ = s; return c }\n",
    }, "go");
    expect(relations(analyses, "svc/svc.go")).toEqual(["models.Club -> models/club.go::Club"]);
  });

  it("Go: a literal inside a method named like its type builds the type, never calls the method (real-repo FP)", async () => {
    const analyses = await analyzeAll({
      "models/club.go": [
        "package models",
        "type Player struct { Name string }",
        "type Club struct { player *Player }",
        "func (c *Club) Player() *Player {",
        "  if c.player != nil { return c.player }",
        "  return &Player{}",
        "}",
        "",
      ].join("\n"),
    }, "go");
    const links = buildSymbolLinks(analyses).filter((l) => l.callName === "Player").map((l) => `${l.sourceSymbol} -> ${l.targetSymbol} [${l.relation}]`);
    expect(links).toEqual(["Club.Player -> Player [instantiates]"]);
  });

  it("Rust: a struct expression constructs its struct, not `Club::new`; a match pattern constructs nothing", async () => {
    const analyses = await analyzeAll({
      "src/models.rs": "pub struct Club { pub name: String }\nimpl Club {\n    pub fn new() -> Club { Club { name: String::new() } }\n}\n",
      "src/other.rs": "pub struct Club { pub id: u32 }\n",
      "src/main.rs": "mod models;\nmod other;\nmod svc;\nfn main() {}\n",
      "src/svc.rs": "use crate::models::Club;\npub fn make() -> Club { let c = Club { name: String::from(\"x\") }; c }\npub fn check(c: Club) -> bool { match c { Club { name } => name.is_empty() } }\n",
    }, "rust");
    expect(relations(analyses, "src/svc.rs")).toEqual(["Club -> src/models.rs::Club"]);
  });
});

describe("struct literals of foreign or non-literal shape", () => {
  it("Go: `http.Client{}` never reaches a project `Client`; `a && b {` and a rune holding a quote are read right", async () => {
    const analyses = await analyzeAll({
      "net/client.go": "package net\ntype Client struct { ID int }\ntype Garage struct { Cars int }\n",
      "svc/svc.go": [
        "package svc",
        "import \"net/http\"",
        "func Make(ok bool, Garage bool) {",
        "  c := http.Client{}",
        "  if ok && Garage {",
        "  }",
        "  q := '\"'; _ = q; _ = c",
        "}",
        "",
      ].join("\n"),
    }, "go");
    expect(buildSymbolLinks(analyses).filter((l) => l.relation === "instantiates")).toEqual([]);
  });
});

describe("a construction beside a part of the type (`ClassInfo.extension`)", () => {
  it("Rust: a literal in an impl block of another file builds the struct its import names", async () => {
    const analyses = await analyzeAll({
      "src/main.rs": "mod models;\nmod rows;\nmod kits;\nfn main() {}\n",
      "src/models.rs": "pub struct ClubRow { pub name: String }\n",
      "src/rows.rs": "use crate::models::ClubRow;\nimpl ClubRow {\n    pub fn blank() -> ClubRow { ClubRow { name: String::new() } }\n}\n",
      // The struct a macro writes is not read: its impl block stands for it.
      "src/kits.rs": "kit_type!(KitRow);\nimpl KitRow {\n    pub fn blank() -> KitRow { KitRow { shirt: 1 } }\n}\n",
    }, "rust");
    expect(callsFrom(analyses, "src/rows.rs").filter((l) => l.includes(" ClubRow "))).toEqual(["3 ClubRow -> src/models.rs::ClubRow@1 [constructor]"]);
    expect(callsFrom(analyses, "src/kits.rs").filter((l) => l.includes(" KitRow "))).toEqual(["3 KitRow -> src/kits.rs::KitRow@2 [constructor]"]);
  });

  it("C++: the header's class, or the constructor its `.cc` defines for the count", async () => {
    const analyses = await analyzeAll({
      "club/club.h": "class Club {\n public:\n  Club(int id, int founded);\n  void Sign();\n};\nclass Stadium {\n public:\n  Stadium() = default;\n  void Open();\n};\n",
      "club/club.cc": [
        "#include \"club.h\"",
        "Club::Club(int id, int founded) {}",
        "void Club::Sign() {}",
        "void Stadium::Open() {}",
        "void Build() {",
        "  Club* c = new Club(1, 1900);",
        "  Stadium* s = new Stadium();",
        "}",
        "",
      ].join("\n"),
    }, "cpp");
    expect(callsFrom(analyses, "club/club.cc").filter((l) => /Club|Stadium/.test(l)).map((l) => l.replace(/ \[.*/, ""))).toEqual([
      "6 Club -> club/club.cc::Club.Club@2",
      "7 Stadium -> club/club.h::Stadium@6",
    ]);
  });

  /** The links of `callName` from `from`, with what they claim. */
  const built = (analyses: FileAnalysis[], from: string, callName: string): string[] =>
    buildSymbolLinks(analyses).filter((l) => l.sourceFile === from && l.callName === callName && l.sourceSymbol !== "(reference)")
      .map((l) => `${l.sourceLine} ${l.targetFile}@${l.targetLine} ${l.relation} ${l.confidence}`);

  it("Rust: a type a macro or another package declares keeps its part, never a namesake of another module (real-repo FP)", async () => {
    const analyses = await analyzeAll({
      "src/main.rs": "mod ids;\nmod table;\nmod pitch;\nmod sides;\nfn main() {}\n",
      "src/ids.rs": "macro_rules! id_type { ($n:ident) => { pub struct $n(pub u64); } }\nid_type!(ClubId);\nimpl ClubId {\n    pub fn zero() -> ClubId { ClubId(0) }\n}\n",
      "src/table.rs": "use crate::ids::ClubId;\npub fn first() -> ClubId { ClubId(1) }\n",
      "src/sides.rs": "use league_proto::Side;\nimpl From<u32> for Side {\n    fn from(n: u32) -> Side { Side { n } }\n}\n",
      "src/pitch.rs": "pub struct ClubId(pub String);\npub struct Side { pub left: bool }\n",
    }, "rust");
    expect(built(analyses, "src/ids.rs", "ClubId")).toEqual(["4 src/ids.rs@3 calls EXTRACTED"]);
    expect(built(analyses, "src/table.rs", "ClubId")).toEqual(["2 src/ids.rs@3 calls EXTRACTED"]);
    expect(built(analyses, "src/sides.rs", "Side").filter((l) => l.includes("pitch.rs"))).toEqual([]);
  });

  it("Rust: an impl block of another module leaves the type the one declaration of its name (real-repo gap)", async () => {
    const analyses = await analyzeAll({
      "src/main.rs": "mod model;\nmod screens;\nmod table;\nmod pitch;\nmod generated;\nfn main() {}\n",
      "src/model/mod.rs": "pub struct Club { pub name: String }\npub struct Badge { pub id: u32 }\n",
      "src/pitch/mod.rs": "pub struct Referee { pub id: u32 }\n",
      "src/screens/mod.rs": [
        "use crate::model::Club;",
        "use crate::generated::Referee;",
        "impl Club { pub fn title(&self) -> u32 { 1 } }",
        "impl Referee { pub fn warn(&self) -> u32 { 1 } }",
        "",
      ].join("\n"),
      "src/generated/mod.rs": "referee_type!(Referee);\n",
      "src/table/mod.rs": "use crate::*;\npub fn table() {\n    let c = Club { name: String::new() };\n    let r = Referee { id: 1 };\n}\n",
    }, "rust");
    expect(built(analyses, "src/table/mod.rs", "Club")).toEqual(["3 src/model/mod.rs@1 instantiates INFERRED"]);
    // The impl block adds to the type a macro writes: its namesake is not the only one.
    expect(built(analyses, "src/table/mod.rs", "Referee")).toEqual([]);
  });

  it("Rust: a call builds no type with named fields: it is an enum's variant of the name (real-repo FP)", async () => {
    const analyses = await analyzeAll({
      "src/lib.rs": "pub mod source;\npub mod impls;\npub mod api;\n",
      "src/source/mod.rs": [
        "pub struct Club { pub id: i32 }",
        "pub struct Match<T>",
        "where T: Clone {",
        "    pub half: T,",
        "}",
        "pub enum Referee { Head, Fourth }",
        "pub struct Kit(pub i32);",
        "pub struct Bay<T>(",
        "    pub T,",
        ");",
        "",
      ].join("\n"),
      "src/impls/mod.rs": "use crate::source::{Club, Kit};\nimpl Club { pub fn title(&self) -> i32 { 1 } }\nimpl Kit { pub fn wear(&self) -> i32 { 1 } }\n",
      "src/api/mod.rs": [
        "use crate::source::*;",
        "pub enum Found { Club(i32), Match(i32), Referee(i32), Car(i32) }",
        "pub fn lookup(id: i32) {",
        "    use Found::*;",
        "    let c = Club(id);",
        "    let m = Match(id);",
        "    let r = Referee(id);",
        "    let q = Found::Club(id);",
        "    let k = Kit(id);",
        "    let b = Bay(id);",
        "    let l = Club { id };",
        "}",
        "pub fn nested(id: i32) {",
        "    struct Car { id: i32 }",
        "    let c = Car(id);",
        "    let d = Car { id };",
        "}",
        "",
      ].join("\n"),
    }, "rust");
    const lines = (name: string): string[] => built(analyses, "src/api/mod.rs", name).map((l) => l.split(" ").slice(0, 2).join(" "));
    expect(["Club", "Match", "Referee", "Found::Club", "Found.Club", "Car"].flatMap(lines)).toEqual(["11 src/source/mod.rs@1", "16 src/api/mod.rs@14"]);
    expect(lines("Kit")).toEqual(["9 src/source/mod.rs@7"]);
    expect(lines("Bay")).toEqual(["10 src/source/mod.rs@8"]);
  });

  it("Rust: a call reaches the function of the type's name, where the caller may name it", async () => {
    const analyses = await analyzeAll({
      "src/lib.rs": "pub mod garage;\npub mod named;\npub mod wild;\n",
      "src/garage.rs": [
        "pub struct Wheel { pub size: u8 }",
        "pub fn Wheel(size: u8) -> Wheel { Wheel { size } }",
        "pub struct Brake { pub disc: u8 }",
        "fn Brake(disc: u8) -> Brake { Brake { disc } }",
        "pub struct Horn { pub volume: u8 }",
        "pub fn tools() {",
        "    fn Horn(volume: u8) -> u8 { volume }",
        "}",
        "pub fn fit() {",
        "    let b = Brake(2);",
        "    let h = Horn(3);",
        "}",
        "",
      ].join("\n"),
      "src/named.rs": "use crate::garage::Wheel;\npub fn fit() {\n    let w = Wheel(7);\n}\npub fn write() {\n    let w = Wheel { size: 7 };\n}\n",
      "src/wild.rs": "use crate::garage::*;\npub enum Part { Brake(u8) }\nuse Part::*;\npub fn fit() {\n    let w = Wheel(7);\n    let b = Brake(8);\n}\n",
    }, "rust");
    expect(["Wheel", "Brake", "Horn"].map((n) => built(analyses, "src/garage.rs", n).filter((l) => /^1\d /.test(l)))).toEqual([[], ["10 src/garage.rs@4 calls EXTRACTED"], []]);
    expect(built(analyses, "src/named.rs", "Wheel")).toEqual(["3 src/garage.rs@2 calls EXTRACTED", "6 src/garage.rs@1 instantiates EXTRACTED"]);
    expect(built(analyses, "src/wild.rs", "Wheel")).toEqual(["5 src/garage.rs@2 calls INFERRED"]);
    expect(built(analyses, "src/wild.rs", "Brake")).toEqual([]);
  });

  it("Rust: of two `#[cfg]` twins a call builds the one with a tuple's fields", async () => {
    const analyses = await analyzeAll({
      "src/lib.rs": "pub mod source;\npub mod impls;\npub mod api;\n",
      "src/source/mod.rs": "#[cfg(feature = \"id\")]\npub struct Club { pub id: i32 }\n#[cfg(not(feature = \"id\"))]\npub struct Club(pub i32);\n",
      "src/impls/mod.rs": "use crate::source::Club;\nimpl Club { pub fn title(&self) -> i32 { 1 } }\n",
      "src/api/mod.rs": "use crate::source::*;\npub fn lookup(id: i32) {\n    let c = Club(id);\n}\n",
    }, "rust");
    expect(built(analyses, "src/api/mod.rs", "Club").map((l) => l.split(" ").slice(0, 2).join(" "))).toEqual(["3 src/source/mod.rs@4"]);
  });

  it("Kotlin: a class another file of the package keeps private is a library's of that name there", async () => {
    const analyses = await analyzeAll({
      "src/league/Rows.kt": "package com.example.league\nprivate class Row(val id: Int)\nclass Badge(val id: Int)\nclass Rows {\n    fun own() { Row(1) }\n}\n",
      "src/league/Screen.kt": "package com.example.league\nimport com.vendor.layout.*\nclass Screen {\n    fun draw() {\n        Row(1)\n        Badge(2)\n    }\n}\nfun top() {\n    Row(2)\n}\n",
    }, "kotlin");
    expect(built(analyses, "src/league/Screen.kt", "Row")).toEqual([]);
    expect(built(analyses, "src/league/Screen.kt", "Badge").map((l) => l.split(" ").slice(0, 2).join(" "))).toEqual(["6 src/league/Rows.kt@3"]);
    expect(built(analyses, "src/league/Rows.kt", "Row").map((l) => l.split(" ").slice(0, 2).join(" "))).toEqual(["5 src/league/Rows.kt@2"]);
  });

  it("C++: members defined in another folder leave the header's class the one declaration, two headers decide nothing", async () => {
    const files = {
      "include/club.h": "class Club {\n public:\n  Club(int id);\n  int Title();\n};\n",
      "src/club.cc": "#include \"../include/club.h\"\nClub::Club(int id) {}\nint Club::Title() { return 1; }\n",
      "app/squad.h": "#include \"../include/club.h\"\n",
      "app/table.cc": "#include \"squad.h\"\nvoid Table() {\n  auto* c = new Club(4);\n}\n",
    };
    const table = async (more: Record<string, string>): Promise<string[]> => built(await analyzeAll({ ...files, ...more }, "cpp"), "app/table.cc", "Club").map((l) => l.split(" ")[1]!);
    expect(await table({})).toEqual(["include/club.h@1"]);
    expect(await table({ "other/club.h": "class Club {\n public:\n  Club(int id) {}\n};\n", "app/squad.h": "" })).toEqual([]);
  });

  it("C++: a class whose members stand in other folders is built only where the includes lead to its header", async () => {
    const analyses = await analyzeAll({
      "garage/wheel.h": "class Wheel {\n public:\n  explicit Wheel(int size);\n  void Turn();\n};\n",
      "garage/src/wheel.cc": "#include \"../wheel.h\"\nWheel::Wheel(int size) {}\nvoid Wheel::Turn() {}\n",
      "league/bay.h": "#include \"../garage/wheel.h\"\n",
      "league/reached.cc": "#include \"bay.h\"\nvoid Reached() {\n  auto* w = new Wheel(1);\n}\n",
      "league/written.cc": "#include \"wheel.h\"\nvoid Written() {\n  auto* w = new Wheel(2);\n}\n",
      "tools/vendor.cc": "#include <vendor/wheel_kit.h>\nvoid Vendor() {\n  auto* w = new Wheel(3);\n  auto p = std::make_unique<Wheel>(4);\n}\n",
      "tools/none.cc": "void None() {\n  auto* w = new Wheel(5);\n}\n",
    }, "cpp");
    const at = (file: string): string[] => built(analyses, file, "Wheel").map((l) => l.split(" ").slice(0, 2).join(" "));
    expect(at("league/reached.cc")).toEqual(["3 garage/wheel.h@1"]);
    expect(at("league/written.cc")).toEqual(["3 garage/wheel.h@1"]);
    expect(at("tools/vendor.cc")).toEqual([]);
    expect(at("tools/none.cc")).toEqual([]);
  });

  it("Rust: the declaration the part's import binds is certain, the one a wildcard brings a guess, the caller's own renamed import first", async () => {
    const analyses = await analyzeAll({
      "src/main.rs": "mod models;\nmod rows;\nmod old;\nmod tables;\nfn main() {}\n",
      "src/models.rs": "pub struct Row { pub name: String }\npub struct Tally { pub goals: u32 }\n",
      "src/old.rs": "pub struct Row { pub old: String }\n",
      "src/rows.rs": "use crate::models::Row;\nimpl Row {\n    pub fn blank() -> Row { Row { name: String::new() } }\n}\n",
      "src/tables.rs": "use crate::models::*;\nimpl Tally {\n    pub fn nil() -> Tally { Tally { goals: 0 } }\n}\n",
      "src/import.rs": "use crate::old::Row as OldRow;\npub fn read() -> OldRow { OldRow { old: String::new() } }\n",
    }, "rust");
    expect(built(analyses, "src/rows.rs", "Row")).toEqual(["3 src/models.rs@1 instantiates EXTRACTED"]);
    expect(built(analyses, "src/tables.rs", "Tally")).toEqual(["3 src/models.rs@2 instantiates INFERRED"]);
    expect(built(analyses, "src/import.rs", "OldRow")).toEqual(["2 src/old.rs@1 instantiates INFERRED"]);
  });

  it("Rust: a name bound twice, once by a test module, follows the import that leads to the declaration (real-repo regression)", async () => {
    const analyses = await analyzeAll({
      "src/main.rs": "mod league;\nmod score;\nmod report;\nfn main() {}\n",
      "src/score.rs": "pub struct Goal { pub minute: u32 }\npub struct Card { pub minute: u32 }\n",
      "src/league.rs": "mod bench;\npub use crate::score::Card;\n",
      "src/league/bench.rs": "use super::Card;\nuse crate::score::Goal;\nimpl Goal {\n    fn first() -> Goal { Goal { minute: 1 } }\n}\nimpl Card {\n    fn first() -> Card { Card { minute: 1 } }\n}\nmod tests {\n    use super::{Goal};\n    fn check() -> Goal { Goal { minute: 2 } }\n}\n",
    }, "rust");
    expect(built(analyses, "src/league/bench.rs", "Goal").map((l) => l.split(" ")[1])).toEqual(["src/score.rs@1", "src/score.rs@1"]);
    expect(built(analyses, "src/league/bench.rs", "Card").map((l) => l.split(" ")[1])).toEqual(["src/score.rs@2"]);
  });

  it("Rust: a variant of an enum is not the type of its name a part adds to (real-repo FP)", async () => {
    const analyses = await analyzeAll({
      "src/main.rs": "mod score;\nmod event;\nmod report;\nfn main() {}\n",
      "src/score.rs": "pub struct Goal { pub minute: u32 }\n",
      "src/event.rs": "use crate::score;\npub enum Event { None, Goal { minute: u32 } }\npub struct Info { pub minute: u32 }\nimpl From<Info> for score::Goal {\n    fn from(i: Info) -> Self { score::Goal { minute: i.minute } }\n}\n",
      "src/report.rs": "use crate::event::{Event, Info};\nfn build() -> Event { Event::Goal { minute: 3 } }\n",
    }, "rust");
    expect(built(analyses, "src/event.rs", "score::Goal").map((l) => l.split(" ")[1])).toEqual(["src/score.rs@1"]);
    expect(built(analyses, "src/report.rs", "Event::Goal").filter((l) => l.includes("score.rs"))).toEqual([]);
  });

  it("C++: a class of a header not read keeps its part, never a namesake of another namespace or of a header not included", async () => {
    const analyses = await analyzeAll({
      "car/car.cc": "#include \"generated/car.pb.h\"\n#include \"club/club.h\"\nnamespace garage {\nPoint Point::turn() const { return Point(1, 2); }\nWheel* Wheel::copy() { return new Wheel(1); }\n}\n",
      "club/club.h": "#pragma once\nnamespace league {\nstruct Point { int x; int y; Point flip() const; };\n}\n",
      "car/other.h": "#pragma once\nnamespace shop { class Wheel { public: Wheel(int a); }; }\n",
      "club/club.cc": "#include \"club/club.h\"\nnamespace league {\nPoint Point::flip() const { return Point(y, x); }\n}\n",
    }, "cpp");
    expect(built(analyses, "car/car.cc", "Point").map((l) => l.split(" ")[1])).toEqual(["car/car.cc@4"]);
    expect(built(analyses, "car/car.cc", "Wheel").map((l) => l.split(" ")[1])).toEqual(["car/car.cc@5"]);
    expect(built(analyses, "club/club.cc", "Point").map((l) => l.split(" ")[1])).toEqual(["club/club.h@3"]);
  });
});
