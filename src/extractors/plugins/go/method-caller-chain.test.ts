import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "../../../core/analyzer.js";
import { readWithParser } from "../../../core/file-analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import type { ProjectAnalysis } from "../../../types/analysis.js";

/**
 * A method calling `kitType(p).Label()`, where `kitType` is a free function of its own file declared between the
 * methods of a type declared in another file, links `Label` on the function's declared result — as the same chain
 * does from a free function (real-repo FP).
 */
const FILES: Record<string, string> = {
  "go.mod": "module example.com/league\n\ngo 1.22\n",
  "kit/kind.go": `package kit

type Kind string

const Home Kind = "home"

func (k Kind) Label() string { return string(k) }

func Label() string { return "" }
`,
  "club/club.go": `package club

type Club struct{ Name string }

type Player struct{ Keeper bool }

type Badge struct{}

func (b Badge) Label() string { return "" }
`,
  "club/club_kit.go": `package club

import "example.com/league/kit"

func kitType(p *Player) kit.Kind {
	if p.Keeper {
		return kit.Home
	}
	return kit.Home
}

func (c *Club) findKit(p *Player) string {
	return kitType(p).Label()
}

func (c *Club) kitName(p *Player) (string, error) {
	return join(c.Name, kitType(p).Label()), nil
}

func findKitFree(p *Player) string {
	return kitType(p).Label()
}

func join(a, b string) string { return a + b }
`,
};

describe.each([
  ["tree-sitter", undefined, "tree-sitter"],
  ["ANTLR", "no-tree-sitter:go", "antlr"],
  ["regex", "no-tree-sitter:go,no-antlr:go", undefined],
])("Go method caller's chain through a free function (%s front end)", (_name, features, parser) => {
  let dir = "";
  let summary: ProjectAnalysis;
  let saved: string | undefined;
  beforeAll(async () => {
    saved = process.env.CLARIFYDOC_FEATURES;
    if (features) process.env.CLARIFYDOC_FEATURES = features;
    else delete process.env.CLARIFYDOC_FEATURES;
    dir = await mkdtemp(join(tmpdir(), "cd-go-method-chain-"));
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
    const read = await readWithParser("go", FILES["club/club_kit.go"], "club/club_kit.go");
    expect(read?.frontEnd?.parser).toBe(parser);
    expect(read?.frontEnd?.fallback).toBeUndefined();
  });

  it("links the method's chain on the free function's declared result", () => {
    expect(target("Club.findKit", ".Label")).toEqual(["kit/kind.go:Kind.Label"]);
    // Written inside an argument list.
    expect(target("Club.kitName", ".Label")).toEqual(["kit/kind.go:Kind.Label"]);
  });

  it("links the same chain from a free function, and the call itself", () => {
    expect(target("findKitFree", ".Label")).toEqual(["kit/kind.go:Kind.Label"]);
    expect(target("Club.findKit", "kitType")).toEqual(["club/club_kit.go:kitType"]);
  });
});
