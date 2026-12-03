import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";
import type { ProjectAnalysis } from "../types/analysis.js";

/**
 * `use crate::garage::*;` where `garage` re-exports `Engine` (`pub use self::engine::Engine;`): a typed receiver
 * `let e = Engine::new(); e.start_engine()` is the re-exported `Engine`, never a namesake in a sibling module.
 */
const ENGINE = `pub struct Engine {}

impl Engine {
    pub fn new() -> Engine {
        Engine {}
    }

    pub fn start_engine(&self) {}
}
`;
const FILES: Record<string, string> = {
  "Cargo.toml": `[package]\nname = "workshop"\nversion = "0.1.0"\n`,
  "src/main.rs": `mod garage;\nmod depot;\nmod bay;\nmod shed;\nmod pit;\nmod pit2;\nuse crate::garage::*;\n\nfn main() {\n    let e = Engine::new();\n    e.start_engine();\n}\n`,
  "src/garage/mod.rs": `mod engine;\npub use self::engine::Engine;\n`,
  "src/garage/engine.rs": ENGINE,
  "src/depot.rs": ENGINE,
  // A module alias is no glob: it brings no `Engine` into scope, so the file's own `Engine` stays the one it means.
  // The file's own `Engine` beats the one a glob re-exports.
  "src/shed/mod.rs": `use crate::garage::*;\n\nstruct Engine {}\nimpl Engine {\n    fn start_engine(&self) {}\n}\n\nfn run(e: Engine) {\n    e.start_engine();\n}\n`,
  // Two globs bringing different `Engine`s settle nothing: the order they are written in decides nothing.
  "src/pit/mod.rs": `use crate::garage::*;\nuse crate::depot::*;\n\nfn run(e: Engine) {\n    e.start_engine();\n}\n`,
  "src/pit2/mod.rs": `use crate::depot::*;\nuse crate::garage::*;\n\nfn run(e: Engine) {\n    e.start_engine();\n}\n`,
  "src/bay.rs": `use crate::depot as shop;\n\n${ENGINE}\npub fn tune(e: Engine) {\n    e.start_engine();\n}\n`,
};

describe("Rust glob import through a re-export", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-rust-glob-reexport-"));
    for (const [rel, text] of Object.entries(FILES)) {
      await mkdir(dirname(join(dir, "repo", rel)), { recursive: true });
      await writeFile(join(dir, "repo", rel), text);
    }
    await analyze({ projectRoot: join(dir, "repo"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    summary = await loadReportSummary(join(dir, "out"));
  }, 180_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const targets = (callName: string) => summary.symbolLinks.filter((l) => l.sourceSymbol === "main" && l.callName === callName).map((l) => `${l.targetFile} ${l.targetSymbol}`);

  it("links the typed receiver's method to the re-exported declaration", () => {
    expect(targets("e.start_engine")).toEqual(["src/garage/engine.rs Engine.start_engine"]);
  });

  it("never reads a module alias (`use depot as shop;`) as a glob", () => {
    expect(summary.symbolLinks.filter((l) => l.sourceSymbol === "tune" && l.callName === "e.start_engine").map((l) => l.targetFile)).toEqual(["src/bay.rs"]);
  });

  it("keeps the file's own declaration over a glob's", () => {
    expect(summary.symbolLinks.filter((l) => l.sourceSymbol === "run" && l.sourceFile === "src/shed/mod.rs" && l.callName === "e.start_engine").map((l) => l.targetFile)).toEqual(["src/shed/mod.rs"]);
  });

  it("decides nothing by the order of two globs that reach different declarations", () => {
    const of = (file: string) => summary.symbolLinks.filter((l) => l.sourceFile === file && l.callName === "e.start_engine").map((l) => l.targetFile);
    expect(of("src/pit/mod.rs")).toEqual(of("src/pit2/mod.rs"));
  });

  it("links the path call there too, and the namesake gets none", () => {
    expect(targets("Engine.new")).toEqual(["src/garage/engine.rs Engine.new"]);
    expect(summary.symbolLinks.filter((l) => l.sourceSymbol === "main" && l.targetFile === "src/depot.rs")).toEqual([]);
  });
});
