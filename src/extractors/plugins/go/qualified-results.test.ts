import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import type { ProjectAnalysis } from "../../../types/analysis.js";

/**
 * A package-qualified function whose result names a type of the callee's own package (`squad.Picker[Fan](…)` returning
 * `*SquadQuery[T]`, `squad.Plain()` returning `[]*Player`): the result is read in the callee's file, never in the
 * caller's, where a namesake type of the caller's package or of another package would be taken for it.
 */
const FILES: Record<string, string> = {
  "go.mod": "module example.com/league\n\ngo 1.22\n",
  "squad/squad.go": `package squad

type SquadQuery[T any] struct{ items []T }

func (q *SquadQuery[T]) Select(cols ...string) *SquadQuery[T] { return q }
func (q *SquadQuery[T]) Get() []T { return q.items }

type Player struct{}

func (p *Player) Sign() {}

type Roster []*Player

func Picker[T any](model T) *SquadQuery[T] { return &SquadQuery[T]{} }
func PickBoth[T any](n T) []*Player { return nil }
func Wrap[T any](x T) Roster { return nil }
func Plain() []*Player { return nil }
`,
  "rival/rival.go": `package rival

type SquadQuery[T any] struct{}

func (q *SquadQuery[T]) Select(cols ...string) *SquadQuery[T] { return q }

type Player struct{}

func (p *Player) Sign() {}

type Roster []*Player

func Picker[T any](model T) *SquadQuery[T] { return nil }
func PickBoth[T any](n T) []*Player { return nil }
func Plain() []*Player { return nil }
`,
  "run/run.go": `package run

import (
	"example.com/league/squad"
	"github.com/example/vendored"
)

type SquadQuery[T any] struct{}

func (q *SquadQuery[T]) Select(cols ...string) *SquadQuery[T] { return q }

type Player struct{}

func (p *Player) Sign() {}

type Fan struct{}

func chained(fan Fan) {
	squad.Picker[Fan](fan).Select("typed")
	squad.Picker(fan).Get()
	vendored.Picker[Fan](fan).Select("external")
}

func ranges() {
	for _, alpha := range squad.PickBoth(1) {
		alpha.Sign()
	}
	for _, beta := range squad.Wrap(1) {
		beta.Sign()
	}
	for _, gamma := range squad.Plain() {
		gamma.Sign()
	}
	for _, delta := range vendored.PickBoth(1) {
		delta.Sign()
	}
}
`,
};

describe.each([["ANTLR", undefined], ["regex", "no-antlr"]])("Go qualified results naming the callee package's types (%s front end)", (_name, features) => {
  let dir = "";
  let summary: ProjectAnalysis;
  let saved: string | undefined;
  beforeAll(async () => {
    saved = process.env.CLARIFYDOC_FEATURES;
    if (features) process.env.CLARIFYDOC_FEATURES = features;
    else delete process.env.CLARIFYDOC_FEATURES;
    dir = await mkdtemp(join(tmpdir(), "cd-go-qresult-"));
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
    summary.symbolLinks.filter((l) => l.sourceSymbol === from && l.callName === callName).map((l) => `${l.targetFile}:${l.targetSymbol}`);

  it("links a method called on a qualified generic call's result to the callee package's type", () => {
    // The regex reading names no call written with explicit type arguments (`Picker[Fan](fan)`); the parser does.
    if (!features) expect(target("chained", "squad.Picker().Select")).toEqual(["squad/squad.go:SquadQuery.Select"]);
    expect(target("chained", "squad.Picker().Get")).toEqual(["squad/squad.go:SquadQuery.Get"]);
    expect(target("chained", "vendored.Picker().Select")).toEqual([]);
  });

  it("types a range over a qualified call's slice or named collection result", () => {
    expect(target("ranges", "alpha.Sign")).toEqual(["squad/squad.go:Player.Sign"]);
    expect(target("ranges", "beta.Sign")).toEqual(["squad/squad.go:Player.Sign"]);
    expect(target("ranges", "gamma.Sign")).toEqual(["squad/squad.go:Player.Sign"]);
  });

  it("never reads the caller's namesake or a package outside the project for it", () => {
    expect(target("ranges", "delta.Sign")).toEqual([]);
  });
});
