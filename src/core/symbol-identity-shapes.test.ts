import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";
import { ownerIndex, symbolAnswersTo, functionIds, bareSymbol } from "./owner-paths.js";
import type { ClassInfo, FileAnalysis, FunctionInfo, ParamInfo } from "../types/analysis.js";

/**
 * S8.3 leftover shapes: local functions always owned, Rust inherent vs trait `Club.name(Named)`,
 * `#[cfg]` id split, C++ raw param types + header pairing, anonymous-class methods, Python nested ORM exclusion.
 */

const param = (type: string | null, name = "p"): ParamInfo => ({ name, type, defaultValue: null });
const fn = (name: string, line: number, endLine = line + 2, extra: Partial<FunctionInfo> = {}): FunctionInfo =>
  ({ name, line, endLine, params: [], calls: [], returnType: null, isAsync: false, isExported: true, decorators: [], ...extra });
const cls = (name: string, line: number, endLine: number, methods: FunctionInfo[] = [], extra: Partial<ClassInfo> = {}): ClassInfo =>
  ({ name, kind: "class", extends: null, implements: [], methods, properties: [], decorators: [], isExported: true, line, endLine, ...extra });
const file = (language: string, classes: ClassInfo[], functions: FunctionInfo[] = []): FileAnalysis =>
  ({ filePath: "x.rs", projectId: "root", language, functions, classes, imports: [], exports: [], routes: [], dataSources: [], complexities: [] } as unknown as FileAnalysis);

describe("local functions always owned", () => {
  it("gives via_def.kickoff when a nested kickoff sits inside via_def beside a module-level decoy", () => {
    const a = file("python", [], [fn("kickoff", 1, 2), fn("via_def", 4, 12), fn("kickoff", 6, 8)]);
    a.complexities = [
      { functionName: "kickoff", complexity: 1, line: 1, endLine: 2, cognitive: 0, nestingDepth: 0, paramCount: 0 },
      { functionName: "via_def", complexity: 1, line: 4, endLine: 12, cognitive: 0, nestingDepth: 0, paramCount: 0 },
      { functionName: "kickoff", complexity: 1, line: 6, endLine: 8, cognitive: 0, nestingDepth: 0, paramCount: 0 },
    ];
    const ix = ownerIndex(a);
    expect(ix.functionSymbol("kickoff", 1)).toBe("kickoff");
    expect(ix.functionSymbol("kickoff", 6)).toBe("via_def.kickoff");
    expect(symbolAnswersTo("via_def.kickoff", "kickoff")).toBe(true);
  });

  it("keeps a test case whose label already opens with the suite name", () => {
    const a = file("typescript", [], [fn("league", 1, 10), fn("league › builds", 3, 8)]);
    expect(ownerIndex(a).functionSymbol("league › builds", 3)).toBe("league › builds");
  });
});

describe("Rust inherent vs trait method ids", () => {
  it("spells a trait method Club.name(Named) only when an inherent Club.name also exists", () => {
    const club = cls("Club", 1, 20, [
      fn("name", 3, 5),
      fn("name", 10, 12, { traitImpl: "Named" }),
      fn("save", 14, 16, { traitImpl: "Persist" }),
    ]);
    const ix = ownerIndex(file("rust", [club]));
    expect(ix.functionSymbol("Club.name", 3)).toBe("Club.name");
    expect(ix.functionSymbol("Club.name", 10)).toBe("Club.name(Named)");
    expect(ix.functionSymbol("Club.save", 14)).toBe("Club.save");
    expect(symbolAnswersTo("Club.name(Named)", "club.name")).toBe(true);
    expect(symbolAnswersTo("Club.name(Named)", "club.name(Named)")).toBe(true);
    expect(symbolAnswersTo("Club.name", "club.name(Named)")).toBe(false);
  });

  it("splits two trait methods of the same name (Display/Debug fmt) even without an inherent", () => {
    const club = cls("Club", 1, 20, [
      fn("fmt", 3, 5, { traitImpl: "Display" }),
      fn("fmt", 10, 12, { traitImpl: "Debug" }),
    ]);
    const ix = ownerIndex(file("rust", [club]));
    expect(ix.functionSymbol("Club.fmt", 3)).toBe("Club.fmt(Display)");
    expect(ix.functionSymbol("Club.fmt", 10)).toBe("Club.fmt(Debug)");
  });

  it("spells trait / cfg suffixes like overload ids (:: → ., whitespace dropped) so search matches", () => {
    const club = cls("Club", 1, 30, [
      fn("fmt", 3, 5, { traitImpl: "fmt::Display" }),
      fn("fmt", 10, 12, { traitImpl: "fmt::Debug" }),
      fn("from", 14, 16, { traitImpl: "From<std::collections::HashMap<u8, u8>>" }),
      fn("from", 18, 20, { traitImpl: "From<u8>" }),
      fn("save", 22, 24, { cfg: 'feature = "x"' }),
      fn("save", 26, 28, { cfg: "unix" }),
    ]);
    const ix = ownerIndex(file("rust", [club]));
    expect(ix.functionSymbol("Club.fmt", 3)).toBe("Club.fmt(fmt.Display)");
    expect(ix.functionSymbol("Club.from", 14)).toBe("Club.from(From<std.collections.HashMap<u8,u8>>)");
    expect(ix.functionSymbol("Club.save", 22)).toBe('Club.save#feature="x"');
    expect(symbolAnswersTo("Club.fmt(fmt.Display)", "Club.fmt(fmt::Display)")).toBe(true);
    expect(symbolAnswersTo("Club.from(From<std.collections.HashMap<u8,u8>>)", "Club.from(From<std::collections::HashMap<u8, u8>>)")).toBe(true);
    expect(symbolAnswersTo('Club.save#feature="x"', 'Club.save#feature = "x"')).toBe(true);
  });

  it("keeps a JS private member's # through bareSymbol and cfg stripping", () => {
    const club = cls("Club", 1, 20, [fn("#secret", 3, 5), fn("#other", 10, 12)]);
    const a = file("typescript", [club]);
    a.filePath = "club.ts";
    const ix = ownerIndex(a);
    expect(ix.functionSymbol("Club.#secret", 3)).toBe("Club.#secret");
    expect(ix.functionSymbol("Club.#other", 10)).toBe("Club.#other");
    expect(bareSymbol("Club.#secret")).toBe("Club.#secret");
    expect(bareSymbol("Club.save#unix")).toBe("Club.save");
  });

  it("splits cfg variants only when two predicates collide", () => {
    const club = cls("Club", 1, 20, [
      fn("save", 3, 5, { cfg: "unix" }),
      fn("save", 10, 12, { cfg: "windows" }),
      fn("load", 14, 16, { cfg: "unix" }),
    ]);
    const ix = ownerIndex(file("rust", [club]));
    expect(ix.functionSymbol("Club.save", 3)).toBe("Club.save#unix");
    expect(ix.functionSymbol("Club.save", 10)).toBe("Club.save#windows");
    expect(ix.functionSymbol("Club.load", 14)).toBe("Club.load");
  });
});

describe("symbol identity shapes, end to end", () => {
  let dir = "";
  let summary: Record<string, any>;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "clarifydoc-symbol-id-"));
    const root = join(dir, "repo");
    const files: Record<string, string> = {
      "kickoff.py": [
        "def kickoff():", "    return 0", "",
        "def via_def():", "    def kickoff():", "        return 1", "    return kickoff()", "",
      ].join("\n"),
      "club.rs": [
        "trait Named { fn name(&self) -> &str; }",
        "struct Club;",
        "impl Club {", "    fn name(&self) -> &str { \"home\" }", "    fn save(&self) {}", "}",
        "impl Named for Club {", "    fn name(&self) -> &str { \"named\" }", "}",
        "fn go(c: &Club) {", "    let _ = c.name();", "}", "",
      ].join("\n"),
      "cfg.rs": [
        "struct Club;",
        "impl Club {",
        "    #[cfg(unix)]", "    fn save(&self) {}",
        "    #[cfg(windows)]", "    fn save(&self) {}",
        "}", "",
      ].join("\n"),
      "Club.h": [
        "#pragma once", "#include <string>",
        "class Club {", "public:",
        "    void record(int n);",
        "    void record(const std::string& name);",
        "};", "",
      ].join("\n"),
      "Club.cpp": [
        "#include \"Club.h\"",
        "void Club::record(int n) { (void)n; }",
        "void Club::record(const std::string& name) { (void)name; }", "",
      ].join("\n"),
      "Anon.java": [
        "class Garage {",
        "  void park() {",
        "    Runnable r = new Runnable() {",
        "      public void run() { System.out.println(\"go\"); }",
        "    };",
        "    r.run();",
        "  }",
        "}", "",
      ].join("\n"),
      "nested_orm.py": [
        "from sqlalchemy import Column, Integer",
        "from sqlalchemy.orm import relationship, declarative_base",
        "Base = declarative_base()",
        "class Player(Base):",
        "    __tablename__ = 'players'",
        "    id = Column(Integer, primary_key=True)",
        "class Left(Base):",
        "    __tablename__ = 'lefts'",
        "    id = Column(Integer, primary_key=True)",
        "    class Squad(Base):",
        "        __tablename__ = 'left_squads'",
        "        id = Column(Integer, primary_key=True)",
        "        player = relationship('Player')",
        "",
      ].join("\n"),
    };
    for (const [rel, text] of Object.entries(files)) {
      await mkdir(dirname(join(root, rel)), { recursive: true });
      await writeFile(join(root, rel), text);
    }
    await analyze({ projectRoot: root, outputDir: join(dir, "out"), lsp: false, gitHistory: false, stableOutput: true });
    summary = (await loadReportSummary(join(dir, "out"))) as Record<string, any>;
  }, 90_000);
  afterAll(async () => { if (dir) await rm(dir, { recursive: true, force: true }); });

  const functions = (path: string): string[] =>
    ((summary.complexity ?? []) as Array<{ filePath: string; functions: Array<{ functionName: string }> }>)
      .find((c) => c.filePath === path)?.functions.map((f) => f.functionName).sort() ?? [];
  const targets = (path: string) =>
    ((summary.symbolLinks ?? []) as Array<{ sourceFile: string; targetSymbol: string; targetLine: number }>)
      .filter((l) => l.sourceFile === path).map((l) => `${l.targetSymbol}@${l.targetLine}`).sort();

  it("owns a Python nested kickoff as via_def.kickoff", () => {
    expect(functions("kickoff.py")).toEqual(expect.arrayContaining(["kickoff", "via_def", "via_def.kickoff"]));
  });

  it("Rust: inherent Club.name vs trait Club.name(Named); a concrete call prefers inherent", () => {
    expect(functions("club.rs")).toEqual(expect.arrayContaining(["Club.name", "Club.name(Named)", "Club.save", "go"]));
    const hits = targets("club.rs").filter((t) => t.startsWith("Club.name"));
    expect(hits.some((t) => t.startsWith("Club.name@") && !t.includes("(Named)"))).toBe(true);
  });

  it("Rust: cfg variants split the id", () => {
    expect(functions("cfg.rs")).toEqual(expect.arrayContaining(["Club.save#unix", "Club.save#windows"]));
  });

  it("C++: raw param types in overload ids and header ↔ definition pairing", async () => {
    expect(functions("Club.cpp")).toEqual([
      "Club.record(const std::string&)",
      "Club.record(int)",
    ]);
    const nodes = ((summary.classGraph?.nodes ?? []) as Array<{ id: string }>).map((n) => n.id);
    expect(nodes).toContain("Club.cpp::Club");
    // Join is links only — not stored in per-file JSON (would go stale on incremental / header edits).
    const cppJson = JSON.parse(await (await import("fs/promises")).readFile(join(dir, "out", "Club.cpp.json"), "utf8")) as {
      classes: Array<{ extension?: boolean; methods: Array<{ pairedWith?: unknown }> }>;
    };
    expect(cppJson.classes.find((c) => c.extension)?.methods.every((m) => !m.pairedWith)).toBe(true);
    const pairLinks = ((summary.symbolLinks ?? []) as Array<{
      strategy?: string; sourceFile: string; targetFile: string; callName: string; sourceSymbol: string; targetSymbol: string;
    }>).filter((l) => l.strategy === "header-pair");
    expect(pairLinks).toHaveLength(4);
    expect(pairLinks.some((l) => l.sourceFile === "Club.cpp" && l.targetFile === "Club.h" && l.callName === "declaration")).toBe(true);
    expect(pairLinks.some((l) => l.sourceFile === "Club.h" && l.targetFile === "Club.cpp" && l.callName === "definition")).toBe(true);
    // Both ends carry the definition's overload id (header prototypes are not functions to qualify).
    expect(pairLinks.map((l) => l.sourceSymbol).sort()).toEqual([
      "Club.record(const std::string&)",
      "Club.record(const std::string&)",
      "Club.record(int)",
      "Club.record(int)",
    ]);
  });

  it("C++: an incremental no-change run keeps the same header-pair links", async () => {
    const { analyze: run } = await import("./analyzer.js");
    const out = join(dir, "out");
    await run({ projectRoot: join(dir, "repo"), outputDir: out, lsp: false, gitHistory: false, stableOutput: true, incremental: true });
    const again = (await loadReportSummary(out)) as Record<string, any>;
    const pairs = ((again.symbolLinks ?? []) as Array<{ strategy?: string }>).filter((l) => l.strategy === "header-pair");
    expect(pairs).toHaveLength(4);
  });

  it("anonymous-class methods appear in complexity", () => {
    const names = functions("Anon.java");
    expect(names.some((n) => /Runnable\$\d+_\d+\.run/.test(n) || n.endsWith(".run"))).toBe(true);
  });

  it("Python: nested ORM attributes stay off the outer entity", () => {
    const edges = ((summary.entityGraph?.edges ?? []) as Array<{ source: string; target: string }>)
      .map((e) => [e.source, e.target].map((id) => id.replace(/^[^:]+::/, "")).sort().join("--"));
    expect(edges).toContain(["Left.Squad", "Player"].sort().join("--"));
    expect(edges).not.toContain(["Left", "Player"].sort().join("--"));
  });
});
