import { spawnSync } from "node:child_process";
import { symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { tempTree } from "./files-testkit.js";

interface Problem {
  path: string;
  line: number;
  rule: string;
  name: string;
}
const script = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts", "check-rust-source.mjs");
const { rustSourceProblems } = (await import(/* @vite-ignore */ script)) as {
  rustSourceProblems: (folder: string, registry: { ids: string[]; endings: string[]; plugins: string[] }) => Promise<Problem[]>;
};

const REGISTRY = {
  ids: ["go", "kotlin", "java", "typescript", "sql", "batch", "csharp", "pascal", "coredata", "less"],
  endings: [".go", ".kt", ".kts", ".ts", ".page", ".h", ".json", ".lsp"],
  plugins: ["go", "java-kotlin"],
};
const WORKSPACE = '[workspace]\nmembers = ["league", "club"]\n\n[workspace.metadata.languages]\ngo = ["club"]\njava-kotlin = ["league/src/duels"]\n';
const crate = (name: string, dependencies = "") => `[package]\nname = "${name}"\n\n[dependencies]\n${dependencies}\n`;

/** Writes a folder with a core crate `league` and Go's crate `club`; `<rule> <name>` of each problem, by its file. */
async function problems(files: Record<string, string>): Promise<string[]> {
  const dir = tempTree("rust-source-", { "Cargo.toml": WORKSPACE, "league/Cargo.toml": crate("league"), "club/Cargo.toml": crate("club", 'league = { workspace = true }\ntree-sitter-go = "1"'), "league/src/duels/lib.rs": "", ...files });
  return (await rustSourceProblems(dir, REGISTRY)).map((p) => `${p.path}:${p.line} ${p.rule} ${p.name}`);
}
const core = (source: string) => problems({ "league/src/lib.rs": source });

describe("check-rust-source", () => {
  it("passes on the crates as they are", () => {
    const run = spawnSync("node", [script], { encoding: "utf8" });
    expect(run.stderr).toBe("");
    expect(run.stdout).toContain("every rule holds");
  }, 60_000);

  it("fails on a planted break of each rule, on an exception that allows nothing and on one without a reason", () => {
    const dir = tempTree("rust-source-", {
      "Cargo.toml": "[workspace]\n",
      "league/Cargo.toml": crate("league"),
      "league/src/lib.rs": 'pub fn is_goal(file: &str) -> bool { file.ends_with(".kt") }\nstatic mut GOALS: u32 = 0;\n',
      "allow.json": JSON.stringify({ "native/league/src/lib.rs:global:GOALS": "a test", "native/league/src/lib.rs:global:CARDS": "gone", "native/league/src/lib.rs:language:.kt": "" }),
    });
    const run = spawnSync("node", [script, dir, join(dir, "allow.json")], { encoding: "utf8" });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('allow key: "native/league/src/lib.rs:language:.kt"');
    expect(run.stderr).toContain('"native/league/src/lib.rs:global:CARDS" allows nothing');
    expect(run.stderr).not.toContain("GOALS:");
  }, 60_000);

  it("takes an exception for all languages that one file names and one manifest depends on", () => {
    const dir = tempTree("rust-source-", {
      "Cargo.toml": '[workspace]\n\n[workspace.metadata.languages]\ngo = ["club"]\n',
      "club/Cargo.toml": crate("club"),
      "league/Cargo.toml": crate("league", 'club = { path = "../club" }'),
      "league/src/lib.rs": 'pub const ALL: [&str; 2] = ["kotlin", "java"];\n',
      "allow.json": JSON.stringify({ "native/league/src/lib.rs:language": "the list", "native/league/Cargo.toml:language": "the list" }),
    });
    const run = spawnSync("node", [script, dir, join(dir, "allow.json")], { encoding: "utf8" });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    writeFileSync(join(dir, "league/Cargo.toml"), crate("league", 'club = { path = "../club" }\ntree-sitter-vue = "1"'));
    expect(spawnSync("node", [script, dir, join(dir, "allow.json")], { encoding: "utf8" }).stderr).toContain("dependency  tree-sitter-vue");
  }, 60_000);

  describe("core names no language", () => {
    it("finds one in a name, a text, a variant, a file and a crate", async () => {
      for (const [source, name] of [
        ["fn read_kotlin_club() {}", "kotlin"],
        ["struct TypeScriptMatch;", "typescript"],
        ["fn f(type_script: bool) {}", "typescript"],
        ['fn f(l: &str) -> bool { l == "go" }', "go"],
        ['fn f(l: &str) -> bool { matches!(l, r"java" | "x") }', "java"],
        ['fn f(l: &str) -> bool { l.ends_with(".go") }', ".go"],
        ['const GLOB: &str = "*.kt";', "*.kt"],
        ["fn f(l: Language) -> bool { l == Language::Go }", "go"],
        ["fn is_go(l: &str) -> bool { true }", "go"],
        ['fn f() { panic!("no club in this Kotlin file"); }', "kotlin"],
        ["#[cfg(not(test))]\nfn csharp() {}", "csharp"],
        ['fn f(p: &Path) -> bool { p.extension().is_some_and(|e| e == "kt") }', "kt"],
        ['fn f(e: &str) -> bool { matches!(e, "ts" | "x") }', "ts"],
        ['fn f(l: &str) -> bool { l.ends_with(".page") }', ".page"],
        ['fn f(club: &str) -> String { format!("{club}.kt") }', "{club}.kt"],
        ['fn f() { js_regex!(r"\\.kts?$"); }', "\\.kts?$"],
        ["fn f(l: Lang) -> bool { l == Lang::Go }", "go"],
        ["impl Language { fn f(self) -> bool { self == Self::Go } }", "go"],
        ["use club::Language as L;\nfn f(l: L) -> bool { l == L::Go }", "go"],
        ["use club::Language::{self, Batch as B};", "batch"],
        ["fn f() { crate::plugins::go::link(); }", "go"],
        ["enum Language { Unknown = 0, Go }", "go"],
        ["const LANG_GO: u8 = 3;", "go"],
        ["enum Language { #[default] Go, Unknown }", "go"],
        ["fn f(p: Plugin) -> bool { p == Plugin::Go }", "go"],
        ['const GLOB: &str = "**/*.{vue,kts}";', "**/*.{vue,kts}"],
      ]) {
        expect((await core(source!)).map((p) => p.replace(/^\S+ /, "")), source).toEqual([`language ${name}`]);
      }
      expect(await problems({ "league/src/kotlin.rs": "" })).toEqual(["native/league/src/kotlin.rs:1 language kotlin"]);
      expect(await problems({ "league/src/go/mod.rs": "" })).toEqual(["native/league/src/go/mod.rs:1 language go"]);
      expect(await problems({ "java-names/Cargo.toml": crate("java_names") })).toEqual(["native/java-names/Cargo.toml:1 language java"]);
      expect(await problems({ "go/Cargo.toml": crate("go") })).toEqual(["native/go/Cargo.toml:1 language go"]);
    });

    it("leaves comments, tests, ordinary words and a language's own code alone", async () => {
      for (const source of [
        "/// As in Kotlin, `.kt`.\nfn f() {} // java",
        "#[cfg(test)]\nmod tests { fn kotlin() {} }",
        '#[cfg(all(test, unix))]\nfn f() { let club = "java"; }',
        'fn go_on(batch: Batch, sql: &str) { goal("let us go", less, category, "go.mod"); }',
        '#[expect(dead_code, reason = "Kotlin asks for it")]\nfn f() {}',
        "fn javanese() {}",
        "fn to_pascal_case(core_data: &str) -> Case { Case::Pascal }",
        "enum Sport { Football, #[default] Go }",
        'const GLOB: &str = "**/*.{json,page}";',
        "fn f(a: Ordering) -> bool { a == Ordering::Less && kind == Kind::Batch }",
        'fn f(kind: &str) -> bool { kind == "page" || kind == "h" || kind == "club.page" || kind == "lsp" || kind.ends_with(".json") }',
      ]) {
        expect(await core(source), source).toEqual([]);
      }
      expect(await problems({ "batch-jobs/Cargo.toml": crate("batch_jobs") })).toEqual([]);
      expect(await problems({ "club/src/go.rs": 'fn go() -> &\'static str { "go" }', "league/src/duels/lib.rs": "fn kotlin() {}", "league/tests/clubs.rs": "fn java() {}" })).toEqual([]);
    });

    it("lets no core crate depend on a language's crate or a grammar", async () => {
      expect(
        await problems({ "league/Cargo.toml": crate("league", 'club = { path = "../club" }\ntree-sitter = "1"\ntree-sitter-language = "1"\ngrammar = { package = "tree-sitter-kotlin", version = "1" }') }),
      ).toEqual(["native/league/Cargo.toml:1 language club", "native/league/Cargo.toml:1 dependency tree-sitter-kotlin"]);
      expect(await problems({ "league/Cargo.toml": `${crate("league")}\n[target.'cfg(unix)'.dev-dependencies.club]\npath = "../club"\n` })).toEqual(["native/league/Cargo.toml:1 language club"]);
      // The workspace says what a name stands for, and a grammar need not be called after one of the languages.
      const shared = `${WORKSPACE}\n[workspace.dependencies]\nreader = { package = "club", path = "club" }\ngrammar = { package = "tree-sitter-vue", version = "1" }\nkeeper = { package = "regress", version = "1" }\n`;
      expect(await problems({ "Cargo.toml": shared, "league/Cargo.toml": crate("league", "reader = { workspace = true }\ngrammar.workspace = true\nkeeper.workspace = true") })).toEqual([
        "native/league/Cargo.toml:1 dependency regress",
        "native/league/Cargo.toml:1 language club",
        "native/league/Cargo.toml:1 dependency tree-sitter-vue",
      ]);
      expect(await problems({ "Cargo.toml": shared, "js-regex/Cargo.toml": crate("js_regex", "keeper = { workspace = true }") })).toEqual([]);
      expect(await problems({ "Cargo.toml": shared, "club/Cargo.toml": crate("club", "keeper = { workspace = true }") })).toEqual(["native/club/Cargo.toml:1 dependency regress"]);
    });

    it("lets no language's crate depend on another language's", async () => {
      const table = '[workspace]\n\n[workspace.dependencies]\nplayer = { package = "duels", path = "duels" }\n\n[workspace.metadata.languages]\ngo = ["club", "club-kit"]\njava-kotlin = ["duels", "league/src/duels"]\n';
      const own = { "Cargo.toml": table, "club-kit/Cargo.toml": crate("club-kit"), "duels/Cargo.toml": crate("duels") };
      expect(await problems({ ...own, "club/Cargo.toml": crate("club", 'league = { path = "../league" }\nclub-kit = { path = "../club-kit" }\ntree-sitter-go = "1"') })).toEqual([]);
      expect(await problems({ ...own, "club/Cargo.toml": crate("club", "player = { workspace = true }") })).toEqual(["native/club/Cargo.toml:1 dependency duels"]);
      expect(await problems({ ...own, "club/Cargo.toml": `${crate("club")}\n[dev-dependencies]\nduels = { path = "../duels" }\n` })).toEqual(["native/club/Cargo.toml:1 dependency duels"]);
    });

    it("reads the manifest of a crate also through a link, and no file whose name only ends like one", async () => {
      const dir = tempTree("rust-source-", {
        "Cargo.toml": WORKSPACE,
        "club/Cargo.toml": crate("club"),
        "league/src/duels/lib.rs": "",
        "league/manifest.toml": crate("league", 'club = { path = "../club" }'),
        "referee/Cargo.toml": crate("referee"),
        "referee/old.Cargo.toml": crate("referee", 'club = { path = "../club" }'),
      });
      symlinkSync("manifest.toml", join(dir, "league", "Cargo.toml"));
      expect((await rustSourceProblems(dir, REGISTRY)).map((p) => `${p.path} ${p.rule} ${p.name}`)).toEqual(["native/league/Cargo.toml language club"]);
    });

    it("says which entry of the table names nothing", async () => {
      expect(await problems({ "Cargo.toml": '[workspace.metadata.languages]\ngo = ["club", "match"]\nkotlin = []\njava-kotlin = ["league/src/duels"]\n' })).toEqual([
        "native/Cargo.toml:1 table match",
        "native/Cargo.toml:1 table kotlin",
      ]);
    });
  });

  describe("nothing changes at module level", () => {
    const names = async (source: string, more: Record<string, string> = {}) => (await problems({ "club/src/lib.rs": source, ...more })).map((p) => p.replace(/^\S+ global /, ""));

    it("finds a changing static however its type is written", async () => {
      for (const source of [
        "static mut GOALS: u32 = 0;",
        "static GOALS: AtomicU32 = AtomicU32::new(0);",
        "static GOALS: std::sync::Mutex<Vec<u32>> = std::sync::Mutex::new(Vec::new());",
        "static GOALS: LazyLock<Mutex<Vec<u32>>> = LazyLock::new(|| Mutex::new(vec![]));",
        "use std::sync::{Mutex as Lock, OnceLock};\nstatic GOALS: Lock<u32> = Lock::new(0);",
        "type Goals = [RwLock<u32>; 2];\nfn f() { static GOALS: Goals = [RwLock::new(0), RwLock::new(1)]; }",
        "struct Match { club: Club }\nstruct Club { goals: Vec<u32>, seen: Box<Seen> }\nenum Seen { No, Yes(Mutex<u32>) }\nstatic GOALS: Match = Match::new();",
        "thread_local! { static GOALS: Vec<u32> = Vec::new(); }",
        "std::thread_local!(pub static GOALS: RefCell<u32> = const { RefCell::new(0) });",
        "macro_rules! goals { () => { static GOALS: AtomicBool = AtomicBool::new(false); }; }",
        "lazy_static! { static ref GOALS: Mutex<u32> = Mutex::new(0); }",
        "static GOALS: OnceLock<String> = OnceLock::new();\nfn f(root: String) { GOALS.set(root); }",
        'extern "C" { static mut GOALS: i32; }',
        "static GOALS: OnceLock<String> = OnceLock::new();\nfn f(root: String) { OnceLock::set(&GOALS, root); }",
        "struct Match { root: OnceLock<String> }\nstatic GOALS: Match = Match::new();\nfn f(root: String) { GOALS.root.set(root); }",
        "static GOALS: OnceLock<String> = OnceLock::new();\nfn f(root: &str) -> &'static str { GOALS.get_or_init(|| root.to_string()) }",
        "static GOALS: OnceLock<u32> = OnceLock::new();\nfn f(root: &str) -> u32 { let goals = root.len(); *GOALS.get_or_init(move || goals) }",
        "mod a { struct Seen { club: RefCell<u32> } static GOALS: Seen = Seen::new(); }\nmod b { struct Seen { club: u32 } }",
        ...['format!("{root}/goals")', '{ format!("{root:?}") }', 'format!("{:root$}", 1)', 'format!("{0:.root$} {{", 1.5)', "Match { root }", "{ let root = root.trim(); root.into() }"].map(
          (value) => `static GOALS: OnceLock<String> = OnceLock::new();\nfn f(root: usize) -> &'static str { GOALS.get_or_init(|| ${value}) }`,
        ),
        ...["let lock = &GOALS; lock.set(root);", "put(root, &GOALS);", "put(&[&self::GOALS], root);"].map((use) => `static GOALS: OnceLock<String> = OnceLock::new();\nfn f(root: String) { ${use} }`),
        "fn goals() -> &'static OnceLock<u32> { static GOALS: OnceLock<u32> = OnceLock::new(); &GOALS }",
      ]) {
        expect(await names(source), source).toEqual(["GOALS"]);
      }
      expect(await names("static GOALS: league::Seen = league::Seen::new();", { "league/src/lib.rs": "pub struct Seen(std::cell::UnsafeCell<u32>);" })).toEqual(["GOALS"]);
      for (const set of ["fn f(root: String) { roots::GOALS.set(root); }", "use crate::roots::GOALS as ROOT;\nfn f(root: String) { ROOT.set(root); }"])
        expect(await names(set, { "club/src/roots.rs": "pub static GOALS: OnceLock<String> = OnceLock::new();" }), set).toEqual(["GOALS"]);
      // A core crate is held to it as well.
      expect(await core("static mut GOALS: u32 = 0;")).toEqual(["native/league/src/lib.rs:1 global GOALS"]);
    });

    it("passes what is computed once, constants, and other things of these names", async () => {
      for (const source of [
        "static GOALS: OnceLock<Vec<u32>> = OnceLock::new();\nfn goals() -> &'static Vec<u32> { GOALS.get_or_init(Vec::new) }",
        "static GOALS: LazyLock<BTreeMap<u32, &'static str>> = LazyLock::new(BTreeMap::new);",
        "const GOALS: Cell<u32> = Cell::new(0);\nstruct Match { seen: RefCell<u32> }",
        "enum Cell { Mutex, Goal(u32) }\nstatic GOALS: [Cell; 2] = [Cell::Mutex, Cell::Goal(1)];",
        "struct Match { mutex: u32, cell: u32 }\nstatic GOALS: Match = Match { mutex: 0, cell: 1 };",
        "fn f(goals: &'static mut Vec<u32>) { let static_mut = 1; }",
        "#[cfg(test)]\nmod tests { static GOALS: AtomicU32 = AtomicU32::new(0); }",
        "struct Pitch { inner: Option<Box<Pitch>> }\nstatic GOALS: Pitch = Pitch { inner: None };",
        "struct Hooks { link: fn(&RefCell<u32>) -> Mutex<u32>, name: &'static str }\nstatic GOALS: &[Hooks] = &[];",
        "static GOALS: OnceLock<Vec<u32>> = OnceLock::new();\nfn goals() -> &'static Vec<u32> { GOALS.get_or_init(|| { let goals = MAX; (0..goals).map(|goal| goal).collect() }) }\nstruct Match { seen: OnceLock<u32> }\nimpl Match { fn seen(&self) -> u32 { *self.seen.get_or_init(|| self.count()) } }",
        "static GOALS: OnceLock<u32> = OnceLock::new();\n#[cfg(test)]\nmod tests { fn f() { super::GOALS.set(1); } }",
        // What the function binds itself, or only names.
        ...["{ let mut root = Vec::new(); root.push(1); root }", "{ let root = 1; format!(\"{root}\") }", "{ for root in 0..9 { goal(root); } }", "(0..9).map(|root| root + 1).collect()", "Match { root: 1 }", "root::all()", 'format!("{{root}} {root}", root = 1)', "{ if let Some(root) = MAX { goal(root); } }", "match MAX { Some(root) => root, None => 0 }"].map(
          (value) => `static GOALS: OnceLock<u32> = OnceLock::new();\nfn f(root: u32) { GOALS.get_or_init(|| ${value}); }`,
        ),
        "static GOALS: OnceLock<u32> = OnceLock::new();\nfn f() { OnceLock::get(&GOALS); OnceLock::get_or_init(&GOALS, || 1); &GOALS.get(); }",
        "static GOALS: LazyLock<u32> = LazyLock::new(|| 1);\nfn f() { goal(&GOALS); }",
      ]) {
        expect(await names(source), source).toEqual([]);
      }
      expect(await names("", { "club/src/tests.rs": "static mut GOALS: u32 = 0;" })).toEqual([]);
      // This `GOALS` is a constant of its own.
      expect(await names("const GOALS: [u32; 2] = [1, 2];\nfn f() { sum(&GOALS); }", { "club/src/goals.rs": "static GOALS: OnceLock<u32> = OnceLock::new();" })).toEqual([]);
      // `league` sets one of its own.
      expect(await names("static GOALS: OnceLock<u32> = OnceLock::new();", { "league/src/lib.rs": "struct Goals;\nfn f(GOALS: &OnceLock<u32>) {}\nstatic GOALS: Goals = Goals;\nfn g() { GOALS.set(1); }" })).toEqual([]);
    });
  });

  it("wants a reason for each lint of Clippy that is turned off, in tests too", async () => {
    const lints = async (source: string) => (await problems({ "club/src/tests.rs": source })).map((p) => p.replace(/^\S+ lint /, ""));
    for (const source of [
      "#[allow(clippy::disallowed_types)]\nfn f() {}",
      '#![allow(clippy::disallowed_types, reason = "clubs")]',
      "#[warn(clippy::disallowed_types)]\nfn f() {}",
      "#[expect(clippy::disallowed_types)]\nfn f() {}",
      "#[cfg_attr(unix, allow(dead_code, clippy::disallowed_types))]\nfn f() {}",
      "macro_rules! club { () => { #[allow(clippy::disallowed_types)] fn f() {} }; }",
      '#[expect(clippy::disallowed_types, reason = "")]\nfn f() {}',
    ]) {
      expect(await lints(source), source).toEqual(["clippy::disallowed_types"]);
    }
    expect(await lints("#![allow(warnings)]")).toEqual(["warnings"]);
    for (const table of ['[lints.clippy]\nptr_arg = "allow"', '[lints]\nclippy.ptr_arg = { level = "allow", priority = 1 }', '[lints]\nclippy = { all = "deny", ptr_arg = "allow" }', '[lints.clippy.ptr_arg]\nlevel = "allow"']) {
      expect(await problems({ "league/Cargo.toml": `${crate("league")}\n${table}\n` }), table).toEqual(["native/league/Cargo.toml:1 lint clippy::ptr_arg"]);
    }
    expect(await problems({ "Cargo.toml": `${WORKSPACE}\n[workspace.lints.clippy]\nptr_arg = "allow"\n[workspace.lints.rust]\ndead_code = "allow"\n` })).toEqual(["native/Cargo.toml:1 lint clippy::ptr_arg"]);
    for (const source of ['#[expect(clippy::disallowed_types, reason = "clubs")]\nfn f() {}', "#[allow(dead_code)]\nfn f() {}", "// #[allow(clippy::all)]\nfn allow(clippy: u32) {}", "#[deny(clippy::all)]\nfn f() {}"]) {
      expect(await lints(source), source).toEqual([]);
    }
  });
});
