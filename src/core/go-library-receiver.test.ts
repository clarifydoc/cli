import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { ProjectAnalysis } from "../types/analysis.js";
import { scanFiles as scan } from "./scan-testkit.js";

const reached = (summary: ProjectAnalysis, from: string, symbol: string, callName: string): string[] =>
  summary.symbolLinks.filter((l) => l.sourceFile === from && l.sourceSymbol === symbol && l.callName === callName && l.relation !== "reference").map((l) => l.targetSymbol);

// (real-repo FP) a receiver whose chain passes through a library type was guessed onto a project method of the same name.
describe("Go: a receiver that comes out of a library type is no project value", () => {
  let summary: ProjectAnalysis;
  let done: () => Promise<void>;
  beforeAll(async () => {
    ({ summary, done } = await scan({
      "go.mod": "module example.com/league\n\ngo 1.22\n",
      "clock/clock.go": `package clock

import "time"

func Now() time.Time { return time.Now() }
`,
      "league/whistle.go": `package league

type Whistle struct{}

func (w Whistle) Before(o Whistle) bool { return false }
func (w Whistle) Truncate(d int) Whistle { return w }
func (w Whistle) Apply(x int) error      { return nil }
func (w Whistle) IsPresent() bool        { return true }

type file struct{}

func (f *file) Close() error { return nil }
`,
      "league/scorer.go": `package league

import "github.com/example/club/api"

type Scorer struct{}

func (s *Scorer) Count() int { return 1 }

// A project method named like the wrapper's accessor, so the call is not one no project function bears.
func (s *Scorer) Get() (int, error) { return 1, nil }

// A library's interface the project implements: the function builds the project type.
func NewScorer() api.Counter { return &Scorer{} }
`,
  "league/render.go": `package league

import (
	"io"

	"github.com/urfave/cli/v2"
)

type Flagset []string

func (f Flagset) Cli() (result []cli.Flag) { return nil }

var Registered = Flagset{}

type processor struct{}

func (p *processor) Close() error { return nil }

type Render struct{}

// A library's interface the project implements: the method builds the project type.
func (r *Render) Init() io.WriteCloser { return &processor{} }
`,
  "league/match.go": `package league

import (
	"os"
	"time"

	"example.com/league/clock"
	"github.com/aarondl/null/nullable"
	"github.com/samber/mo"
	"github.com/urfave/cli/v2"
)

type Match struct {
	Lines mo.Option[[]int]
	Start time.Time
}

type Input struct{ AsOf time.Time }

type Referee struct{ Whistle Whistle }

var KickoffCommand = &cli.Command{Name: "kickoff"}

func Wrapped(m Match) bool { return m.Lines.IsPresent() }

func ThroughField(in Input, end time.Time) bool {
	asOf := in.AsOf.Truncate(1)
	return asOf.Before(end)
}

func ThroughFunction(end time.Time) bool { return clock.Now().Before(end) }

func Flags() {
	for _, f := range KickoffCommand.Flags {
		f.Apply(nil)
	}
}

func Registry() {
	for _, f := range Registered.Cli() {
		f.Apply(nil)
	}
}

func Create(path string) {
	out, err := os.Create(path)
	if err != nil {
		return
	}
	out.Close()
}

func OwnChain(r Referee, o Whistle) bool { return r.Whistle.Before(o) }

type Ruling struct{ Checked nullable.Nullable[Whistle] }

// The wrapper's own type argument is the project type, which Get hands out.
func Unwrapped(r Ruling) bool {
	w, err := r.Checked.Get()
	if err != nil {
		return false
	}
	return w.IsPresent()
}

func Finish(r *Render) error {
	processor := r.Init()
	return processor.Close()
}

func Tally() int {
	sc := NewScorer()
	return sc.Count()
}

// A name two blocks declare, one of them a library's: the call may sit in either.
func Both(end time.Time) bool {
	{
		w := Whistle{}
		_ = w
	}
	t := clock.Now()
	t2, _ := Pair()
	_ = t2
	return t.Before(end)
}

func Pair() (Whistle, error) { return Whistle{}, nil }
`,
    }));
  });
  afterAll(async () => { await done(); });

  it("refuses the project namesake for a chain through a generic wrapper, a library field or a library function", () => {
    expect(reached(summary, "league/match.go", "Wrapped", "m.Lines.IsPresent")).toEqual([]);
    expect(reached(summary, "league/match.go", "ThroughField", "asOf.Before")).toEqual([]);
    expect(reached(summary, "league/match.go", "ThroughFunction", "clock.Now().Before")).toEqual([]);
  });

  it("refuses the project namesake for a range variable over a library slice and a value a library function made", () => {
    expect(reached(summary, "league/match.go", "Flags", "f.Apply")).toEqual([]);
    expect(reached(summary, "league/match.go", "Registry", "f.Apply")).toEqual([]);
    expect(reached(summary, "league/match.go", "Create", "out.Close")).toEqual([]);
  });

  it("keeps a chain of the project's own types", () => {
    expect(reached(summary, "league/match.go", "OwnChain", "r.Whistle.Before")).toEqual(["Whistle.Before"]);
  });

  it("keeps the project class a library wrapper holds as its type argument, and one a library interface is built from", () => {
    expect(reached(summary, "league/match.go", "Unwrapped", "w.IsPresent")).toEqual(["Whistle.IsPresent"]);
    expect(reached(summary, "league/match.go", "Tally", "sc.Count")).toEqual(["Scorer.Count"]);
    expect(reached(summary, "league/match.go", "Finish", "processor.Close")).toEqual(["processor.Close"]);
  });
});

// A directory named like a major version may hold `package v2`: the import binds that name too.
describe("Go: an in-module package directory named v2", () => {
  it("links `v2.NewClub` written through the package clause", async () => {
    const { summary, done } = await scan({
      "go.mod": "module example.com/league\n\ngo 1.22\n",
      "handlers/v2/club.go": `package v2

type Club struct{}

func NewClub() *Club { return &Club{} }

func (c *Club) Promote() {}
`,
      "cmd/main.go": `package main

import "example.com/league/handlers/v2"

func main() {
	c := v2.NewClub()
	c.Promote()
}
`,
    });
    try {
      expect(reached(summary, "cmd/main.go", "main", "v2.NewClub")).toEqual(["NewClub"]);
    } finally {
      await done();
    }
  });
});
