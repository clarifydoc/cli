import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import { restrictedScope, seesRestrictedRustMember } from "./module-privacy.js";
import type { ImportResolveContext } from "../../../types/language-plugin.js";

describe("the module a method's declaration keeps it to", () => {
  it.each([
    ["    fn is_vacant(&self) -> bool {", "self"],
    ["    async fn is_vacant(&self) {", "self"],
    ["    pub fn is_vacant(&self) {", undefined],
    ["    pub const unsafe extern \"C\" fn is_vacant() {", undefined],
    ["    pub(super) async fn is_vacant(&self) {", "super"],
    ["    pub (crate) fn is_vacant(&self) {", "crate"],
    ["    pub(self) fn is_vacant(&self) {", "self"],
    ["    pub(in crate::league::table) fn is_vacant(&self) {", "crate::league::table"],
    ["    #[inline(always)] pub fn is_vacant(&self) {", undefined],
    ["    #[inline] fn r#is_vacant(&self) {", "self"],
    ["impl Bay { pub fn park(&self) {} fn is_vacant(&self) {} }", "self"],
    ["impl Bay { fn park(&self) {} pub fn is_vacant(&self) {} }", undefined],
    ["    $vis fn is_vacant(&self) {", undefined],
    ["    is_vacant,", undefined],
  ])("reads %s as %s", (line, scope) => {
    expect(restrictedScope([line], 0, "is_vacant")).toBe(scope);
  });

  it.each([
    ["struct Bay {", "self"],
    ["pub struct Bay {", undefined],
    ["#[derive(Clone)] pub(super) enum Bay {", "super"],
    ["pub unsafe auto trait Bay {}", undefined],
    ["pub(in crate::garage) union r#Bay {", "crate::garage"],
    ["$vis struct Bay;", undefined],
    ["struct Lift; pub struct Bay;", undefined],
    ["fn Bay() {}", undefined],
  ])("reads the type of %s as %s", (line, scope) => {
    expect(restrictedScope([line], 0, "Bay", "type")).toBe(scope);
  });

  it.each([
    ["    pub", "    fn is_vacant(&self) {", undefined],
    ["    pub(crate)", "    async fn is_vacant(&self) {", "crate"],
    ["    pub fn park(&self) {}", "    fn is_vacant(&self) {", "self"],
    ["    pub", "    fn park(&self) {} fn is_vacant(&self) {", "self"],
  ])("reads a `pub` on the line above: %s / %s as %s", (above, line, scope) => {
    expect(restrictedScope([above, line], 1, "is_vacant")).toBe(scope);
  });
});

describe("the files inside a restricted member's module", () => {
  const REFS: Record<string, string[]> = {
    "clubs/src/lib.rs": ["mod:squad", "mod:kit"],
    "clubs/src/squad.rs": ["mod:bench", "path:squad_tests.rs", "include:squad_parts.rs", "include:squad_more.rs"],
    "clubs/src/squad/bench.rs": [],
    "clubs/src/squad_tests.rs": ["mod:cases"],
    "clubs/src/cases.rs": [],
    "clubs/src/squad_parts.rs": [],
    "clubs/src/squad_more.rs": [],
    "clubs/src/kit/mod.rs": ["mod:shirt"],
    "clubs/src/kit/shirt.rs": [],
    "clubs/src/unlisted/deep.rs": [],
    "clubs/tests/season.rs": [],
    "garage/src/lib.rs": ["path:../../clubs/src/kit/shirt.rs"],
    "garage/src/bay.rs": [],
  };
  const ctx = { files: new Set(Object.keys(REFS)), pathReferencesOf: (f: string) => REFS[f] ?? [] } as unknown as ImportResolveContext;
  const sees = (from: string, declaring: string, scope: string) => seesRestrictedRustMember(`clubs/src/${declaring}`, scope, from, ctx);

  it.each([
    // A private method: its own module, by directory, by `#[path]` and what that file declares, by `include!`.
    ["clubs/src/squad/bench.rs", "squad.rs", "self", true],
    ["clubs/src/squad_tests.rs", "squad.rs", "self", true],
    ["clubs/src/cases.rs", "squad.rs", "self", true],
    ["clubs/src/squad_parts.rs", "squad.rs", "self", true],
    ["clubs/src/squad.rs", "squad_parts.rs", "self", true],
    ["clubs/src/squad_more.rs", "squad_parts.rs", "self", true],
    ["clubs/src/lib.rs", "squad.rs", "self", false],
    ["clubs/src/kit/shirt.rs", "squad.rs", "self", false],
    ["clubs/src/squad.rs", "squad/bench.rs", "self", false],
    ["garage/src/bay.rs", "squad.rs", "self", false],
    ["clubs/tests/season.rs", "lib.rs", "self", false],
    // A file no declaration names is below what its directories say.
    ["clubs/src/unlisted/deep.rs", "lib.rs", "self", true],
    // `pub(super)`, `pub(in super::super)`.
    ["clubs/src/squad.rs", "squad/bench.rs", "super", true],
    ["clubs/src/kit/mod.rs", "squad/bench.rs", "super", false],
    ["clubs/src/kit/mod.rs", "squad/bench.rs", "super::super", true],
    // `pub(crate)`: every crate that builds the declaring file.
    ["clubs/src/kit/shirt.rs", "squad.rs", "crate", true],
    ["garage/src/bay.rs", "squad.rs", "crate", false],
    ["clubs/tests/season.rs", "squad.rs", "crate", false],
    ["garage/src/bay.rs", "kit/shirt.rs", "crate", true],
    // `pub(in crate::kit)`; a path no file answers is its nearest module that one does.
    ["clubs/src/kit/mod.rs", "kit/shirt.rs", "crate::kit", true],
    ["clubs/src/squad.rs", "kit/shirt.rs", "crate::kit", false],
    ["clubs/src/kit/mod.rs", "kit/shirt.rs", "crate::kit::inline", true],
    ["clubs/src/squad.rs", "kit/shirt.rs", "crate::inline", true],
  ])("%s sees a member of %s kept to `%s`: %s", (from, declaring, scope, expected) => {
    expect(sees(from, declaring, scope)).toBe(expected);
  });
});

describe("a restricted method is no name-only guess outside its module", () => {
  const FILES: Record<string, string> = {
    "Cargo.toml": '[workspace]\nmembers = ["store", "api"]\n',
    "store/Cargo.toml": '[package]\nname = "store"\nversion = "0.1.0"\n',
    "store/src/lib.rs": "pub mod bays;\npub mod lifts;\npub mod wax;\npub mod racks;\npub mod engine;\n",
    "store/src/bays.rs": [
      "pub struct BayForm { pub width: Option<i32> }",
      "impl BayForm {",
      "    fn is_vacant(&self) -> bool { self.width.is_none() }",
      "    pub fn hand_over_keys(&self) -> bool { self.is_vacant() }",
      "    pub(crate) fn sweep_floor(&self) -> bool { true }",
      "}",
      "mod checks;",
      '#[path = "bays_tests.rs"]',
      "mod tests;",
      "",
    ].join("\n"),
    "store/src/bays/checks.rs": "use super::*;\npub fn check(forms: Vec<BayForm>) { let form = pick(forms); form.is_vacant(); }\n",
    "store/src/bays_tests.rs": "use super::*;\nfn vacant() { let form = sample(); form.is_vacant(); }\n",
    // The inherent `polish` is private, the library trait's of the same name is open to whoever imports the trait.
    "store/src/lifts.rs": [
      "use gloss::Shine;",
      "pub struct Lift;",
      "impl Lift {",
      "    fn polish(&self) {}",
      "}",
      "impl Shine for Lift {",
      "    fn polish(&self) {}",
      "}",
      "pub fn sweep(form: &str) { let bay = lookup(form); bay.sweep_floor(); }",
      "",
    ].join("\n"),
    // An extension trait's attribute macro writes a trait of these methods, open to whoever imports it.
    "store/src/wax.rs": [
      "use easy_ext::ext;",
      "#[ext(CarExt)]",
      "pub impl Car {",
      "    fn wax_twice(&self) {}",
      "}",
      "#[extend::ext(",
      "    name = LineupMore",
      ")]",
      "impl Lineup {",
      "    fn shuffle_down(&self) {}",
      "}",
      "#[cfg(unix)]",
      "impl Van {",
      "    fn wash_once(&self) {}",
      "}",
      "",
    ].join("\n"),
    // One name in two parts of a type: open where either part opens it, in either order.
    "store/src/racks.rs": [
      "pub struct Rack<T> { tone: T }",
      "impl Rack<Red> {",
      "    pub fn hang_tire(&self) {}",
      "    fn hang_rim(&self) {}",
      "    fn hang_hose(&self) {}",
      "}",
      "impl Rack<Blue> {",
      "    fn hang_tire(&self) {}",
      "    pub fn hang_rim(&self) {}",
      "    fn hang_hose(&self) {}",
      "}",
      "",
    ].join("\n"),
    "store/src/engine.rs": [
      "pub struct Engine;",
      "impl Engine {",
      "    fn prime_pump(&self) {}",
      "}",
      '#[cfg_attr(unix, path = "../platform/unix_engine.rs")]',
      '#[cfg_attr(windows, path = "../platform/win_engine.rs")]',
      "mod imp;",
      "",
    ].join("\n"),
    "store/platform/unix_engine.rs": "use super::*;\npub fn boot(raw: Handle) { let engine = grab(raw); engine.prime_pump(); }\n",
    "store/platform/win_engine.rs": "use super::*;\npub fn boot(raw: Handle) { let engine = grab(raw); engine.prime_pump(); }\n",
    "api/Cargo.toml": '[package]\nname = "api"\nversion = "0.1.0"\n\n[dependencies]\nstore = { path = "../store" }\n',
    "api/src/lib.rs": "mod mechanics;\n",
    "api/src/mechanics.rs": [
      "use store::lifts::sweep;",
      "pub fn hire(request: Request) {",
      "    sweep(\"bay\");",
      "    let notes = read_notes(request);",
      "    if notes.is_vacant() { return; }",
      "    notes.hand_over_keys();",
      "    notes.sweep_floor();",
      "    notes.polish();",
      "    notes.wax_twice();",
      "    notes.shuffle_down();",
      "    notes.wash_once();",
      "    notes.hang_tire();",
      "    notes.hang_rim();",
      "    notes.hang_hose();",
      "    notes.prime_pump();",
      "}",
      "",
    ].join("\n"),
  };
  let dir = "";
  let links: string[] = [];
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-rust-privacy-"));
    for (const [rel, text] of Object.entries(FILES)) {
      await mkdir(dirname(join(dir, "app", rel)), { recursive: true });
      await writeFile(join(dir, "app", rel), text);
    }
    await analyze({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    const summary = await loadReportSummary(join(dir, "out"));
    links = summary.symbolLinks.map((l) => `${l.sourceFile} ${l.callName} -> ${l.targetFile}::${l.targetSymbol}`);
  }, 120_000);
  afterAll(async () => rm(dir, { recursive: true, force: true }));

  it("leaves another crate's call of the name alone", () => {
    expect(links.filter((l) => l.startsWith("api/") && /is_vacant|sweep_floor|wash_once|hang_hose|prime_pump/.test(l))).toEqual([]);
  });

  it("keeps the calls from inside the module and those of open methods", () => {
    expect(links).toContain("store/src/bays/checks.rs form.is_vacant -> store/src/bays.rs::BayForm.is_vacant");
    expect(links).toContain("store/src/bays_tests.rs form.is_vacant -> store/src/bays.rs::BayForm.is_vacant");
    expect(links).toContain("store/src/lifts.rs bay.sweep_floor -> store/src/bays.rs::BayForm.sweep_floor");
    expect(links).toContain("api/src/mechanics.rs notes.hand_over_keys -> store/src/bays.rs::BayForm.hand_over_keys");
    expect(links).toContain("api/src/mechanics.rs notes.polish -> store/src/lifts.rs::Lift.polish");
  });

  it("keeps a call of a method an extension attribute or `pub impl` opens", () => {
    expect(links).toContain("api/src/mechanics.rs notes.wax_twice -> store/src/wax.rs::Car.wax_twice");
    expect(links).toContain("api/src/mechanics.rs notes.shuffle_down -> store/src/wax.rs::Lineup.shuffle_down");
  });

  it("keeps a call of a name one of the type's parts opens", () => {
    expect(links).toContain("api/src/mechanics.rs notes.hang_tire -> store/src/racks.rs::Rack.hang_tire");
    expect(links).toContain("api/src/mechanics.rs notes.hang_rim -> store/src/racks.rs::Rack.hang_rim");
  });

  it("knows a child module whose file `cfg_attr` names", () => {
    for (const os of ["unix", "win"]) {
      expect(links).toContain(`store/platform/${os}_engine.rs engine.prime_pump -> store/src/engine.rs::Engine.prime_pump`);
    }
  });
});
