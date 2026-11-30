import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import type { ProjectAnalysis } from "../../../types/analysis.js";
import { extractRustEmbeddedFiles } from "./embedded-files.js";
import { rustHarnessDirectories } from "./harness-crates.js";

describe("extractRustEmbeddedFiles", () => {
  const read = (src: string) => extractRustEmbeddedFiles(src).map((r) => `${r.parts[0]}@${r.line}`);

  it("states the literal path of include_str!, include_bytes! and a non-rs include!", () => {
    const src = [
      'const BANNER: &str = include_str!("../data/banner.txt");',
      'static LOGO: &[u8] = include_bytes!("logo.png");',
      'include!("table.inc");',
      'const RAW: &str = include_str! (\n    "notes/rules.md",\n);',
    ].join("\n");
    expect(read(src)).toEqual(["../data/banner.txt@1", "logo.png@2", "table.inc@3", "notes/rules.md@4"]);
    expect(extractRustEmbeddedFiles(src).every((r) => r.anchor === "file" && r.embedded)).toBe(true);
  });

  it("states nothing for a computed path, an rs include!, or the macro name in a comment or a string", () => {
    const src = [
      'const A: &str = include_str!(concat!(env!("OUT_DIR"), "/banner.txt"));',
      'include!("generated.rs");',
      '// include_str!("commented.txt")',
      '/* include_bytes!("block.bin") /* nested */ include_str!("still-block.txt") */',
      'const S: &str = "include_str!(\\"quoted.txt\\")";',
      'const R: &str = r#"include_str!("raw.txt")"#;',
      "const Q: char = '\"'; const T: &str = include_str!(\"after-char.txt\");",
      'fn my_include_str() {}',
    ].join("\n");
    expect(read(src)).toEqual(["after-char.txt@7"]);
  });
});

describe("rustHarnessDirectories", () => {
  const view = (toml: string) => ({ entries: ["Cargo.toml"], read: (rel: string) => (rel === "Cargo.toml" ? toml : undefined), exists: () => true });

  it("takes an unpublished crate whose name or folder says test", () => {
    expect(rustHarnessDirectories(view('[package]\nname = "league-tests"\npublish = false\n'), "crates/x")).toEqual([""]);
    expect(rustHarnessDirectories(view('[package]\nname = "kit"\npublish = false\n'), "crates/test-support")).toEqual([""]);
    expect(rustHarnessDirectories(view('[package]\nname = "tests_garage"\npublish = []\n'), "crates/garage")).toEqual([""]);
  });

  it("leaves a published test library, an unpublished application and a decoy name alone", () => {
    expect(rustHarnessDirectories(view('[package]\nname = "league-tests"\n'), "crates/league-tests")).toEqual([]);
    expect(rustHarnessDirectories(view('[package]\nname = "league-app"\npublish = false\n'), "crates/league-app")).toEqual([]);
    expect(rustHarnessDirectories(view('[package]\nname = "latest-news"\npublish = false\n'), "crates/contest")).toEqual([]);
    expect(rustHarnessDirectories(view('[workspace]\nmembers = ["a"]\n[workspace.package]\npublish = false\n'), "tests-league")).toEqual([]);
  });
});

const FILES: Record<string, string> = {
  "Cargo.toml": `[workspace]\nmembers = ["crates/league", "crates/tests-league"]\n`,
  "crates/league/Cargo.toml": `[package]\nname = "league"\nversion = "0.1.0"\n`,
  "crates/league/src/lib.rs": `pub fn welcome() -> &'static str {\n    include_str!("../data/banner.txt")\n}\n\npub fn kit() -> Vec<u8> {\n    include_bytes!("../data/kit.bin").to_vec()\n}\n\npub fn decoy() -> &'static str {\n    // include_str!("../data/ghost.txt")\n    include_str!(concat!(env!("OUT_DIR"), "/generated.txt"))\n}\n\npub fn build_pitch() {}\n`,
  "crates/league/data/banner.txt": "Welcome to the League\n",
  "crates/league/data/kit.bin": "KIT",
  "crates/league/data/ghost.txt": "never embedded\n",
  "crates/tests-league/Cargo.toml": `[package]\nname = "tests-league"\nversion = "0.0.0"\npublish = false\n`,
  "crates/tests-league/src/lib.rs": `pub fn build_pitch() {}\n\npub fn prepare_club() {}\n`,
  "crates/tests-league/src/main.rs": `fn main() {\n    tests_league::prepare_club();\n}\n`,
};

describe("embedded files and harness crates in a run", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-rust-embed-"));
    for (const [rel, text] of Object.entries(FILES)) {
      await mkdir(dirname(join(dir, "app", rel)), { recursive: true });
      await writeFile(join(dir, "app", rel), text);
    }
    await analyze({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    summary = await loadReportSummary(join(dir, "out"));
  }, 180_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("names the embedding file in the blast radius of the embedded file", () => {
    const banner = summary.blastRadius?.find((b) => b.filePath === "crates/league/data/banner.txt");
    expect(banner?.affectedFiles).toEqual(["crates/league/src/lib.rs"]);
    expect(summary.blastRadius?.find((b) => b.filePath === "crates/league/data/kit.bin")?.affectedFiles).toEqual(["crates/league/src/lib.rs"]);
  });

  it("states no dependency for the commented or computed paths", () => {
    expect(summary.componentGraph?.["crates/league/src/lib.rs"]?.slice().sort()).toEqual(["crates/league/data/banner.txt", "crates/league/data/kit.bin"]);
  });

  it("reads the harness crate as test code and links no production call into it", () => {
    expect(summary.fileLayerMap?.["crates/tests-league/src/lib.rs"]).toBe("test");
    expect(summary.fileLayerMap?.["crates/league/src/lib.rs"]).not.toBe("test");
    expect(summary.symbolLinks.filter((l) => l.sourceFile.startsWith("crates/league/") && l.targetFile.startsWith("crates/tests-league/"))).toEqual([]);
  });
});
