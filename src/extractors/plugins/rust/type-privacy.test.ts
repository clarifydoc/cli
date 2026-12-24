import { beforeAll, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";

/** Files each keeping a `Kit` to themselves: more than the linker's class lists hold, all sorted before the ones meant. */
const LOCKERS = Array.from({ length: 40 }, (_, i) => `a_locker_${String(i).padStart(2, "0")}`);

const FILES: Record<string, string> = {
  "Cargo.toml": '[workspace]\nmembers = ["club", "garage"]\n',
  "garage/Cargo.toml": '[package]\nname = "garage"\nversion = "0.1.0"\n\n[dependencies]\nclub = { path = "../club" }\nstorage = "1"\nturnstile = "2"\n',
  "garage/src/lib.rs": "mod bays;\nmod gate;\nmod lifts;\nmod wash;\nmod exits;\nmod tyres;\nmod paint;\nmod crew;\nmod desk;\nmod tickets;\nmod fans;\n",
  // A private type, the only declaration of its name: a library's namesake elsewhere is not it.
  "garage/src/bays.rs": [
    "struct Shelf { at: String }",
    "impl Shelf {",
    "    fn path(&self) -> &str { &self.at }",
    "}",
    "pub fn store() { let shelf = Shelf { at: String::new() }; shelf.path(); }",
    "",
  ].join("\n"),
  "garage/src/wash.rs": [
    "pub fn rinse(shelf: &storage::Shelf) { shelf.path(); }",
    "pub fn dry() { let shelf = storage::Shelf::open(); shelf.path(); }",
    "",
  ].join("\n"),
  // The file is named as the library module `use turnstile::gate::Barrier` names.
  "garage/src/gate.rs": [
    "struct Latch;",
    "impl Latch {",
    "    fn new() -> Self { Latch }",
    "    fn swing(self) -> Self { self }",
    "}",
    "pub fn shut() { Latch::new().swing(); }",
    "",
  ].join("\n"),
  "garage/src/exits.rs": [
    "use std::fs::DirBuilder;",
    "use turnstile::gate::Barrier;",
    "use club::table::standings;",
    "use club::{PITCHES, STANDS};",
    "pub fn leave() {",
    "    standings();",
    "    Barrier::new().swing();",
    "    DirBuilder::new().recursive(true).create(\"cones\").hoist(\"rope\");",
    "}",
    "",
  ].join("\n"),
  // One open namesake left beside a hidden one: the file's own alias, and a library's path, mean neither.
  "garage/src/lifts.rs": "pub struct Outcome;\nimpl Outcome { pub fn finish(&self) {} }\npub struct Paint;\nimpl Paint { pub fn mix(&self) {} }\n",
  "garage/src/tyres.rs": "struct Outcome;\nimpl Outcome { fn finish(&self) {} }\nstruct Paint;\nimpl Paint { fn mix(&self) {} }\nstruct Mechanic;\nimpl Mechanic { fn tighten(&self) {} }\n",
  "garage/src/paint.rs": [
    "type Outcome = Result<(), String>;",
    "pub struct Booth { tone: storage::Paint }",
    "impl Booth {",
    "    pub fn spray(&self, outcome: Outcome) { outcome.finish(); self.tone.mix(); }",
    "}",
    "pub fn blend(tone: &storage::Paint) { tone.mix(); }",
    "",
  ].join("\n"),

  // `crew::Mechanic` where `crew` comes with a glob: the module hands on what the file below it declares.
  "garage/src/crew.rs": "mod mechanic;\npub use mechanic::Mechanic;\n",
  "garage/src/crew/mechanic.rs": "pub struct Mechanic;\nimpl Mechanic {\n    pub fn tighten(&self) {}\n}\n",
  "garage/src/desk.rs": "use crate::*;\nmod rota;\nmod greeting;\n",
  "garage/src/desk/rota.rs": "use super::super::*;\npub fn assign(on_duty: &crew::Mechanic) { on_duty.tighten(); }\n",
  // A part adding to a library's type is open wherever the type is, whatever a private namesake is called.
  "garage/src/desk/greeting.rs": [
    "use storage::Shelf;",
    "impl Shelf {",
    "    pub fn dust(&self) {}",
    "}",
    "pub fn sweep(shelf: &Shelf) { shelf.dust(); }",
    "",
  ].join("\n"),

  // A private type handed out under an alias, and by a function of its module.
  "garage/src/tickets.rs": [
    "struct Ticket;",
    "impl Ticket {",
    "    pub fn punch(&self) {}",
    "}",
    "pub type Pass = Ticket;",
    "pub(crate) fn issue() -> Ticket { Ticket }",
    "",
  ].join("\n"),
  "garage/src/fans.rs": "use crate::tickets::{issue, Pass};\npub fn enter(pass: &Pass) { pass.punch(); }\npub fn queue() { let ticket = issue(); ticket.punch(); }\n",

  "club/Cargo.toml": '[package]\nname = "club"\nversion = "0.1.0"\n',
  "club/src/lib.rs": ["pub mod table;", "mod squad;", "mod zone;", ...LOCKERS.map((l) => `mod ${l};`), ""].join("\n"),
  "club/src/table.rs": [
    "pub fn standings() {}",
    "mod sums {",
    "    fn hoist(rows: &[u8]) {}",
    "    pub fn add_up() { hoist(&[]); }",
    "}",
    "",
  ].join("\n"),
  ...Object.fromEntries(LOCKERS.map((l) => [`club/src/${l}.rs`, "struct Kit;\nimpl Kit {\n    fn fold(&self) {}\n}\npub fn tidy() { let kit = Kit; kit.fold(); }\n"])),
  "club/src/zone.rs": "mod support;\nmod warmup;\nmod cooldown;\n",
  "club/src/zone/support.rs": "pub(super) struct Kit;\nimpl Kit {\n    pub(super) fn fold(&self) {}\n}\n",
  "club/src/zone/warmup.rs": "use super::support;\npub fn stretch(kit: &support::Kit) { kit.fold(); }\n",
  // The type a module around the file keeps to itself, through `use super::*` of a child a `#[path]` places.
  "club/src/zone/cooldown.rs": [
    "struct Kit;",
    "impl Kit {",
    "    fn fold(&self) {}",
    "}",
    '#[path = "cooldown_checks.rs"]',
    "mod checks;",
    "",
  ].join("\n"),
  "club/src/zone/cooldown_checks.rs": "use super::*;\nfn walk(kit: &Kit) { kit.fold(); }\n",

  "club/src/squad.rs": "mod bench;\nmod pitch;\n",
  "club/src/squad/bench.rs": [
    "pub struct Striker;",
    "impl Striker {",
    "    fn attempt(&self) {}",
    "    pub fn rest(&self) { self.attempt(); }",
    "}",
    "",
  ].join("\n"),
  // The method is a part's in the module below, the type its parent's.
  "club/src/squad/pitch.rs": "pub struct Striker;\nmod shots;\nmod drills;\n",
  "club/src/squad/pitch/shots.rs": "use super::Striker;\nimpl Striker {\n    pub(super) fn attempt(&self) {}\n}\n",
  "club/src/squad/pitch/drills.rs": [
    "use super::*;",
    "fn striker() -> Striker { Striker }",
    "fn shoot() { let forward = striker(); forward.attempt(); }",
    "",
  ].join("\n"),
};

/** Analyzes the files and lists the symbol links as `file call -> file::symbol`. */
async function linksOf(files: Record<string, string>): Promise<string[]> {
  const dir = await mkdtemp(join(tmpdir(), "cd-rust-type-privacy-"));
  try {
    for (const [rel, text] of Object.entries(files)) {
      await mkdir(dirname(join(dir, "app", rel)), { recursive: true });
      await writeFile(join(dir, "app", rel), text);
    }
    await analyze({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    const summary = await loadReportSummary(join(dir, "out"));
    return summary.symbolLinks.map((l) => `${l.sourceFile} ${l.callName} -> ${l.targetFile}::${l.targetSymbol}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("a Rust type and its members are named from inside their module only", () => {
  let links: string[] = [];
  const from = (file: string): string[] => links.filter((l) => l.startsWith(`${file} `)).map((l) => l.slice(file.length + 1));
  beforeAll(async () => {
    links = await linksOf(FILES);
  }, 120_000);

  it("takes no private type of another module for a library's", () => {
    expect(from("garage/src/wash.rs")).toEqual([]);
  });

  it("takes no private method for a library type's an import's module names", () => {
    expect(from("garage/src/exits.rs").filter((l) => !l.startsWith("standings "))).toEqual([]);
  });

  it("settles for no open namesake a file's alias or a library path rules out", () => {
    expect(from("garage/src/paint.rs")).toEqual([]);
  });

  it("finds the type meant behind more private namesakes than a class list holds", () => {
    expect(from("club/src/zone/warmup.rs")).toEqual(["kit.fold -> club/src/zone/support.rs::Kit.fold"]);
  });

  it("reads `use super::*` of a `#[path]` child as the private type around it", () => {
    expect(from("club/src/zone/cooldown_checks.rs")).toEqual(["kit.fold -> club/src/zone/cooldown.rs::Kit.fold"]);
  });

  it("moves a call to the part whose method the caller may name", () => {
    expect(from("club/src/squad/pitch/drills.rs")).toContain("forward.attempt -> club/src/squad/pitch/shots.rs::Striker.attempt");
  });

  it("keeps a type a module hands on, and a part of a library's type", () => {
    expect(from("garage/src/desk/rota.rs")).toEqual(["on_duty.tighten -> garage/src/crew/mechanic.rs::Mechanic.tighten"]);
    expect(from("garage/src/desk/greeting.rs")).toEqual(["shelf.dust -> garage/src/desk/greeting.rs::Shelf.dust"]);
  });

  it("keeps a private type its module hands out", () => {
    expect(from("garage/src/fans.rs")).toEqual(expect.arrayContaining(["pass.punch", "ticket.punch"].map((c) => `${c} -> garage/src/tickets.rs::Ticket.punch`)));
  });

  it("keeps every call inside the module", () => {
    expect(from("garage/src/bays.rs")).toContain("shelf.path -> garage/src/bays.rs::Shelf.path");
    expect(from("garage/src/gate.rs")).toContain("Latch.new -> garage/src/gate.rs::Latch.new");
    expect(from("club/src/table.rs")).toEqual(["hoist -> club/src/table.rs::sums.hoist"]);
    for (const locker of LOCKERS) expect(from(`club/src/${locker}.rs`)).toContain(`kit.fold -> club/src/${locker}.rs::Kit.fold`);
  });
});

/** One private namesake of each open type in an unrelated crate: it rules nothing out for the crate that names the open one. */
const NAMESAKES: Record<string, string> = {
  "Cargo.toml": '[workspace]\nmembers = ["club", "depot"]\n',
  "depot/Cargo.toml": '[package]\nname = "depot"\nversion = "0.1.0"\n',
  "depot/src/lib.rs": "mod own;\n",
  "depot/src/own.rs": ["Lane", "Tyre", "Pump", "Medal", "Barrel", "File", "Held"].map((n) => `struct ${n};\nimpl ${n} {\n    fn spin(&self) {}\n}\n`).join(""),

  "club/Cargo.toml": '[package]\nname = "club"\nversion = "0.1.0"\n\n[dependencies]\nstorage = "1"\n',
  "club/src/lib.rs": "pub mod gear;\nmod renamed;\nmod aliased;\nmod inline;\npub mod api { pub use crate::gear::*; }\nmod loads;\nmod medals;\nmod wins;\nmod handed;\nmod cellar;\nmod locks;\nmod keys;\nmod gate;\nmod shelf;\nmod vault;\nmod yard;\nmod pits;\n",
  "club/src/gear.rs": "pub mod lane;\npub use lane::*;\npub mod tyre;\npub use tyre::Tyre;\npub mod cask;\n",
  "club/src/gear/lane.rs": "pub struct Lane;\nimpl Lane {\n    pub fn spin(&self) {}\n}\n",
  "club/src/gear/tyre.rs": "pub struct Tyre;\nimpl Tyre {\n    pub fn spin(&self) {}\n}\n",
  "club/src/gear/cask.rs": "pub struct Barrel;\nimpl Barrel {\n    pub fn spin(&self) {}\n}\n",
  "club/src/renamed.rs": [
    "use crate::gear as g;",
    "pub struct Rack { held: g::Lane }",
    "impl Rack {",
    "    pub fn turn(&self) { self.held.spin(); }",
    "}",
    "pub fn mark(first: &g::Lane, second: &g::Tyre) { first.spin(); second.spin(); }",
    "",
  ].join("\n"),
  "club/src/aliased.rs": "type Lane = crate::gear::Lane;\npub type Tyre = super::gear::Tyre;\npub fn mark(first: &Lane, second: &Tyre) { first.spin(); second.spin(); }\n",
  "club/src/inline.rs": "pub fn mark(lane: &crate::api::Lane) { lane.spin(); }\n",
  // A module that hands a library's type on: the path stands in the project, the type does not.
  "club/src/handed.rs": "pub use storage::Barrel;\n",
  "club/src/cellar.rs": "pub fn roll(barrel: &crate::handed::Barrel) { barrel.spin(); }\n",

  "club/src/loads.rs": [
    "include!(concat!(",
    '    env!("CARGO_MANIFEST_DIR"),',
    '    "/src/parts/pump.rs"',
    "));",
    "pub fn go() { let pump = Pump; pump.spin(); }",
    "",
  ].join("\n"),
  "club/src/parts/pump.rs": "struct Pump;\nimpl Pump {\n    fn spin(&self) {}\n}\n",
  "club/src/medals.rs": "macro_rules! open { (struct $n:ident;) => { pub struct $n; } }\nopen! {\n    struct Medal;\n}\nimpl Medal {\n    pub fn spin(&self) {}\n}\n",
  "club/src/wins.rs": "use crate::medals::Medal;\npub fn show(medal: &Medal) { medal.spin(); }\n",

  // `File` is the standard library's: no project class of another name has its members.
  "club/src/locks.rs": "pub struct Padlock;\nimpl Padlock {\n    pub fn try_latch(&self) {}\n}\n",
  "club/src/keys.rs": 'pub(super) fn gate_token() -> std::io::Result<std::fs::File> {\n    std::fs::File::open("key")\n}\n',
  "club/src/gate.rs": "use super::keys::gate_token;\npub fn shut() { let latch = gate_token().unwrap(); latch.try_latch(); }\n",

  // A library's wrapper stands for what it holds; a trait's method is any type's.
  "club/src/shelf.rs": [
    "pub struct Trophy;",
    "impl Trophy {",
    "    pub fn polish_up(&self) {}",
    "}",
    "pub trait Latch {",
    "    fn latch_on(&self) {}",
    "}",
    "impl<T: std::io::Read> Latch for T {}",
    "",
  ].join("\n"),
  "club/src/vault.rs": [
    "use crate::shelf::{Latch, Trophy};",
    "fn lent() -> storage::Held<Trophy> { storage::lend() }",
    "pub fn tidy() {",
    "    spawn(async move {",
    "        let held = lent();",
    "        let done = held",
    "            .polish_up();",
    "    });",
    "    let key = crate::keys::gate_token().unwrap();",
    "    key.latch_on();",
    "}",
    "",
  ].join("\n"),

  // What the module around a `#[path]` child imports is in the child's scope through `use super::*`.
  "club/src/yard.rs": 'mod engine;\nuse engine::Engine;\npub fn start() -> Engine { Engine }\n#[cfg(test)]\n#[path = "../checks/yard/owned.rs"]\nmod checks;\n',
  "club/src/yard/engine.rs": "pub(crate) struct Engine;\nimpl Engine {\n    pub(super) fn revs(&self) {}\n}\n",
  "club/src/pits.rs": "pub mod tower;\nstruct Engine;\nimpl Engine {\n    fn revs(&self) {}\n}\n",
  "club/src/pits/tower.rs": "pub struct Engine;\nimpl Engine {\n    pub fn revs(&self) {}\n}\n",
  "club/checks/yard/owned.rs": "use super::*;\nfn warm(engine: &Engine) { engine.revs(); }\n",
};

describe("a private Rust namesake elsewhere rules nothing out for a type the file states", () => {
  let links: string[] = [];
  const from = (file: string): string[] => links.filter((l) => l.startsWith(`${file} `)).map((l) => l.slice(file.length + 1));
  beforeAll(async () => {
    links = await linksOf(NAMESAKES);
  }, 120_000);

  it("reads a path through a module imported under another name", () => {
    expect(from("club/src/renamed.rs").sort()).toEqual([
      "first.spin -> club/src/gear/lane.rs::Lane.spin",
      "held.spin -> club/src/gear/lane.rs::Lane.spin",
      "second.spin -> club/src/gear/tyre.rs::Tyre.spin",
    ]);
  });

  it("reads an alias that keeps the type's name by its path", () => {
    expect(from("club/src/aliased.rs").sort()).toEqual(["first.spin -> club/src/gear/lane.rs::Lane.spin", "second.spin -> club/src/gear/tyre.rs::Tyre.spin"]);
  });

  it("keeps a type whose path it cannot follow, but not a library's type a module hands on", () => {
    expect(from("club/src/inline.rs")).toEqual(["lane.spin -> club/src/gear/lane.rs::Lane.spin"]);
    expect(from("club/src/cellar.rs")).toEqual([]);
  });

  it("reads a file included by its path in the crate as part of the module", () => {
    expect(from("club/src/loads.rs")).toContain("pump.spin -> club/src/parts/pump.rs::Pump.spin");
  });

  it("takes no missing `pub` for a statement where a macro writes the item out", () => {
    expect(from("club/src/wins.rs")).toContain("medal.spin -> club/src/medals.rs::Medal.spin");
  });

  it("guesses no method of another class for a library's type a private one is named as", () => {
    expect(from("club/src/gate.rs").filter((l) => !l.startsWith("gate_token "))).toEqual([]);
  });

  it("keeps a guess through a library's wrapper, and one at a trait's method", () => {
    expect(from("club/src/vault.rs").filter((l) => /^(?:held|key)\./.test(l)).sort()).toEqual([
      "held.polish_up -> club/src/shelf.rs::Trophy.polish_up",
      "key.latch_on -> club/src/shelf.rs::Latch.latch_on",
    ]);
  });

  it("finds what the module around a `#[path]` child imports", () => {
    expect(from("club/checks/yard/owned.rs")).toEqual(["engine.revs -> club/src/yard/engine.rs::Engine.revs"]);
  });
});
