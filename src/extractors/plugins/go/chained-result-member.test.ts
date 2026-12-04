import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "../../../core/analyzer.js";
import { readWithParser } from "../../../core/file-analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import type { ProjectAnalysis } from "../../../types/analysis.js";

/**
 * A member written after a call's `)` (`club.Builder[Player](ctx).Create(p)`) is a method of that call's result, never
 * the package-level function of the same name in the package the head names (real-repo FP).
 */
const FILES: Record<string, string> = {
  "go.mod": "module example.com/league\n\ngo 1.22\n",
  "club/club.go": `package club

type Club struct{}
type Player struct{}

func Create(c Club) error { return nil }

type Builder[T any] interface{ Sign(p T) }

func Make[T any](ctx int) Builder[T] { return nil }

type Plain struct{}

func (p *Plain) Rename(name string) {}

func NewPlain(ctx int) *Plain { return &Plain{} }

type Level int

func (l Level) Label() string { return "" }
`,
  "run/run.go": `package run

import "example.com/league/club"

func generic() { club.Make[club.Player](1).Create(2) }
func plain() { club.NewPlain(1).Create(2) }
func direct() { club.Create(club.Club{}) }
func method() { club.NewPlain(1).Rename("x") }
func conversion() { club.Level(3).Label() }
`,
};

describe.each([
  ["tree-sitter", undefined, "tree-sitter"],
  ["ANTLR", "no-tree-sitter:go", "antlr"],
  ["regex", "no-tree-sitter:go,no-antlr:go", undefined],
])("Go member after a call's result (%s front end)", (_name, features, parser) => {
  let dir = "";
  let summary: ProjectAnalysis;
  let saved: string | undefined;
  beforeAll(async () => {
    saved = process.env.CLARIFYDOC_FEATURES;
    if (features) process.env.CLARIFYDOC_FEATURES = features;
    else delete process.env.CLARIFYDOC_FEATURES;
    dir = await mkdtemp(join(tmpdir(), "cd-go-chain-member-"));
    for (const [rel, text] of Object.entries(FILES)) {
      await mkdir(dirname(join(dir, rel)), { recursive: true });
      await writeFile(join(dir, rel), text);
    }
    await analyze({ projectRoot: dir, outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    summary = await loadReportSummary(join(dir, "out"));
  });
  afterAll(async () => {
    if (saved === undefined) delete process.env.CLARIFYDOC_FEATURES;
    else process.env.CLARIFYDOC_FEATURES = saved;
    await rm(dir, { recursive: true, force: true });
  });

  const target = (from: string, suffix: string) =>
    summary.symbolLinks.filter((l) => l.sourceSymbol === from && l.callName.endsWith(suffix)).map((l) => `${l.targetFile}:${l.targetSymbol}`);

  it("reads the files with the front end the case names", async () => {
    const read = await readWithParser("go", FILES["club/club.go"], "club/club.go");
    expect(read?.frontEnd?.parser).toBe(parser);
    expect(read?.frontEnd?.fallback).toBeUndefined();
  });

  it("links a member of a call's result to no package function of the same name", () => {
    expect(target("generic", ".Create")).toEqual([]);
    expect(target("plain", ".Create")).toEqual([]);
  });

  it("keeps the package-qualified call and the typed method link", () => {
    expect(target("direct", "club.Create")).toEqual(["club/club.go:Create"]);
    expect(target("method", ".Rename")).toEqual(["club/club.go:Plain.Rename"]);
    // A type conversion's method is a method of the converted type.
    expect(target("conversion", ".Label")).toEqual(["club/club.go:Level.Label"]);
  });
});
