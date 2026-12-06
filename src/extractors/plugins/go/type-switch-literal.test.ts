import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import type { ProjectAnalysis } from "../../../types/analysis.js";

// (real-repo FP) a type switch binds one name per clause; a composite literal is a receiver of its own type.
const FILES: Record<string, string> = {
  "go.mod": "module example.com/league\n\ngo 1.22\n",
  "model/club.go": `package model

type Club struct{ Code string }

func (c *Club) Validate() error { return nil }

type Cup struct{ Code string }

func (c *Cup) Validate() error { return nil }
`,
  "league/keys.go": `package league

import "example.com/league/model"

type Key interface{ Scope() string }

type ClubKey struct{ Code string }

func (k ClubKey) Scope() string { return k.Code }
func (k ClubKey) Crest() string { return k.Code }

type PlayerKey struct{ Number int }

func (k PlayerKey) Scope() string { return "p" }
func (k PlayerKey) Crest() string { return "c" }
func (k PlayerKey) Shirt() int    { return k.Number }

func Lookup(key Key) string {
	switch k := key.(type) {
	case ClubKey:
		return k.Scope()
	case PlayerKey:
		return k.Scope() + k.Crest()
	case *ClubKey, nil:
		return k.Crest()
	}
	return ""
}

func Kinds(key Key) {
	switch k := key.(type) {
	case ClubKey:
		_ = k.Crest()
	case PlayerKey:
		_ = k.Shirt()
	}
}

func Spanning(code string) error {
	err := (&model.Club{
		Code: code,
	}).Validate()
	return err
}

func Qualified(code string) error {
	return model.Club{Code: code}.Validate()
}

func Cups(code string) error {
	if err := (&model.Cup{Code: code}).Validate(); err != nil {
		return err
	}
	return new(model.Cup).Validate()
}

func With(code string) ClubKey { return ClubKey{Code: code} }

func Not(k ClubKey) ClubKey { return k }

func Options(code string) ClubKey {
	return Not(With(code))
}

func Block(club *model.Club) error {
	if club == nil {
		return nil
	}
	return club.Validate()
}
`,
};

describe.each([["tree-sitter", undefined], ["ANTLR", "no-tree-sitter"], ["regex", "no-antlr no-tree-sitter"]])("Go type switches and literal receivers (%s front end)", (_name, features) => {
  let dir = "";
  let summary: ProjectAnalysis;
  let saved: string | undefined;
  beforeAll(async () => {
    saved = process.env.CLARIFYDOC_FEATURES;
    if (features) process.env.CLARIFYDOC_FEATURES = features;
    else delete process.env.CLARIFYDOC_FEATURES;
    dir = await mkdtemp(join(tmpdir(), "cd-go-switch-"));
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

  const target = (from: string, callName: string) =>
    summary.symbolLinks.filter((l) => l.sourceSymbol === from && l.callName === callName && l.relation !== "reference").map((l) => `${l.targetSymbol}@${l.sourceLine}`).sort();

  it("types the switch variable of each clause that names one type, at every site", () => {
    expect(target("Lookup", "k.Scope")).toEqual(["ClubKey.Scope@21", "PlayerKey.Scope@23"]);
    expect(target("Lookup", "k.Crest")).toEqual(["PlayerKey.Crest@23"]);
    expect(target("Kinds", "k.Crest")).toEqual(["ClubKey.Crest@33"]);
    expect(target("Kinds", "k.Shirt")).toEqual(["PlayerKey.Shirt@35"]);
  });

  it("types a composite literal receiver written over lines, qualified, or built with new", () => {
    expect(target("Spanning", "model.Club.Validate").map((t) => t.split("@")[0])).toEqual(["Club.Validate"]);
    expect(target("Qualified", "model.Club.Validate").map((t) => t.split("@")[0])).toEqual(["Club.Validate"]);
    expect(target("Cups", "model.Cup.Validate").map((t) => t.split("@")[0])).toEqual(["Cup.Validate"]);
    expect(target("Cups", "model.Club.Validate")).toEqual([]);
  });

  it("links a bare call of a name that only differs from a keyword in case", () => {
    expect(target("Options", "With").map((t) => t.split("@")[0])).toEqual(["With"]);
    expect(target("Options", "Not").map((t) => t.split("@")[0])).toEqual(["Not"]);
  });

  it("keeps a typed parameter's call as it was", () => {
    expect(target("Block", "club.Validate").map((t) => t.split("@")[0])).toEqual(["Club.Validate"]);
  });
});
