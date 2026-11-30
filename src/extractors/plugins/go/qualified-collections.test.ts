import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import type { ProjectAnalysis } from "../../../types/analysis.js";

/**
 * A named collection type and a generic function the caller reaches through an import (`model.Clubs`, `model.Pick`),
 * a one-variable `range` over a named channel, and a `range` over a generic call's slice result. A qualified name is
 * the package the import names: the other package's namesake `Clubs` and `Pick` are never read for it.
 */
const FILES: Record<string, string> = {
  "go.mod": "module example.com/league\n\ngo 1.22\n",
  "model/club.go": `package model

type Club struct{}

func (c *Club) Sign() {}

type Clubs []*Club
type Squads map[string]*Club
type Feed chan *Club

func Pick[T any](xs []T) T {
	return xs[0]
}

func Wrap[T any](x T) []T {
	return nil
}
`,
  "rival/rival.go": `package rival

type Rival struct{}

func (r *Rival) Sign() {}

type Clubs []*Rival
type Feed chan *Rival

func Pick[T any](xs []T) T {
	return xs[0]
}
`,
  "run/run.go": `package run

import (
	"example.com/league/model"
	"example.com/league/rival"
	"github.com/example/vendored"
)

func run(cs model.Clubs, feed chan *model.Club, raw []*model.Club) {
	for _, a := range cs {
		a.Sign()
	}
	for _, b := range model.Clubs{nil} {
		b.Sign()
	}
	c := cs[0]
	c.Sign()
	first := model.Pick(cs)
	first.Sign()
	second := model.Pick[*model.Club](raw)
	second.Sign()
	for d := range feed {
		d.Sign()
	}
	for _, e := range model.Pick[[]*model.Club]([][]*model.Club{cs}) {
		e.Sign()
	}
}

func channels(f model.Feed, sq model.Squads, g model.Clubs) {
	for h := range f {
		h.Sign()
	}
	j := <-f
	j.Sign()
	// A one-variable range over a slice or a map is the index or the key.
	for i := range g {
		i.Sign()
	}
	for k := range sq {
		k.Sign()
	}
	// Two variables over a map: the value.
	for _, m := range sq {
		m.Sign()
	}
}

func wrapped(club *model.Club) {
	for _, n := range model.Wrap(club) {
		n.Sign()
	}
}

func namesakes(rs rival.Clubs, rf rival.Feed, rraw []*rival.Rival, ext vendored.Clubs) {
	for _, r := range rs {
		r.Sign()
	}
	for s := range rf {
		s.Sign()
	}
	t := rival.Pick(rs)
	t.Sign()
	u := rival.Pick(rraw)
	u.Sign()
	for _, v := range ext {
		v.Sign()
	}
	w := vendored.Pick(rraw)
	w.Sign()
}
`,
  // A generator of another package clause in the imported package's directory declares the same name: not part of it.
  "model/tool.go": `//go:build ignore

package main

type Mascot struct{}

func (m *Mascot) Sign() {}

type Squads []*Mascot
`,
  // The same in the caller's own directory: the caller's package declares it, the generator does not.
  "gen/club.go": `package gen

type Player struct{}

func (p *Player) Sign() {}

type Squad []*Player

func hire(s Squad) {
	for _, p := range s {
		p.Sign()
	}
}
`,
  "gen/tool.go": `//go:build ignore

package main

type Mascot struct{}

func (m *Mascot) Sign() {}

type Squad []*Mascot
`,
  // A test file sees the helper type a sibling test file of its package declares.
  "help/a.go": `package help

type Local struct{}

func (l *Local) Sign() {}
`,
  "help/h_test.go": `package help

type HelperList []*Local
`,
  "help/c_test.go": `package help

func usesHelper(ts HelperList) {
	for _, t := range ts {
		t.Sign()
	}
}
`,
  // The bare spelling inside the package of a named channel.
  "model/stream.go": `package model

func drain(f Feed, g Clubs) {
	for x := range f {
		x.Sign()
	}
	for y := range g {
		y.Sign()
	}
}
`,
};

describe.each([["ANTLR", undefined], ["regex", "no-antlr"]])("Go named collections and generic calls through an import (%s front end)", (_name, features) => {
  let dir = "";
  let summary: ProjectAnalysis;
  let saved: string | undefined;
  beforeAll(async () => {
    saved = process.env.CLARIFYDOC_FEATURES;
    if (features) process.env.CLARIFYDOC_FEATURES = features;
    else delete process.env.CLARIFYDOC_FEATURES;
    dir = await mkdtemp(join(tmpdir(), "cd-go-qualified-"));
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
  const club = ["model/club.go:Club.Sign"];

  it("types a range, a literal range and an index over a package-qualified named collection", () => {
    expect(target("run", "a.Sign")).toEqual(club);
    expect(target("run", "b.Sign")).toEqual(club);
    expect(target("run", "c.Sign")).toEqual(club);
  });

  it("types a qualified generic call's result", () => {
    expect(target("run", "first.Sign")).toEqual(club);
    expect(target("run", "second.Sign")).toEqual(club);
  });

  it("types the payload of a one-variable range over a channel, named or written", () => {
    expect(target("run", "d.Sign")).toEqual(club);
    expect(target("channels", "h.Sign")).toEqual(club);
    expect(target("channels", "j.Sign")).toEqual(club);
    expect(target("drain", "x.Sign")).toEqual(club);
  });

  it("types nothing from the index or the key of a one-variable range", () => {
    expect(target("channels", "i.Sign")).toEqual([]);
    expect(target("channels", "k.Sign")).toEqual([]);
    expect(target("drain", "y.Sign")).toEqual([]);
    expect(target("channels", "m.Sign")).toEqual(club);
  });

  it("types a range over a generic call's slice result", () => {
    expect(target("run", "e.Sign")).toEqual(club);
    expect(target("wrapped", "n.Sign")).toEqual(club);
  });

  it("ignores a generator file of another package clause in either directory", () => {
    expect(target("channels", "m.Sign")).toEqual(club);
    expect(target("hire", "p.Sign")).toEqual(["gen/club.go:Player.Sign"]);
  });

  it("reads a helper type a sibling test file declares", () => {
    expect(target("usesHelper", "t.Sign")).toEqual(["help/a.go:Local.Sign"]);
  });

  it("reads the package the import names, never its namesake or a package outside the project", () => {
    const rival = ["rival/rival.go:Rival.Sign"];
    expect(target("namesakes", "r.Sign")).toEqual(rival);
    expect(target("namesakes", "s.Sign")).toEqual(rival);
    expect(target("namesakes", "t.Sign")).toEqual(rival);
    expect(target("namesakes", "u.Sign")).toEqual(rival);
    expect(target("namesakes", "v.Sign")).toEqual([]);
    expect(target("namesakes", "w.Sign")).toEqual([]);
    for (const name of ["a", "b", "c", "first", "second", "d", "e"]) expect(target("run", `${name}.Sign`)).not.toContain("rival/rival.go:Rival.Sign");
  });
});
