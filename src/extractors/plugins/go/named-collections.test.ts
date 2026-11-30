import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { analyze } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import type { ProjectAnalysis } from "../../../types/analysis.js";
import { extractGoCollectionTypes } from "./collection-types.js";
import { goCollectionElement } from "./collection-element.js";

describe("Go collection types", () => {
  it("reads a named slice, array, map and channel type, alone or in a block", () => {
    const lines = [
      "type Clubs []*Club",
      "type Grid [3]Club",
      "type Squads map[string]*Club",
      "type Feed <-chan *Club",
      "type Set[T any] []T",
      "type Club struct{ Names []string }",
      "type (",
      "\tLeague []Club",
      "\tCup struct {",
      "\t\tTeams []Club",
      "\t}",
      ")",
    ];
    expect(extractGoCollectionTypes(lines).map((t) => `${t.name}=${t.type}`)).toEqual([
      "Clubs=[]*Club",
      "Grid=[3]Club",
      "Squads=map[string]*Club",
      "Feed=<-chan *Club",
      "League=[]Club",
    ]);
  });

  it("reads the element a range, index or receive hands out", () => {
    expect(goCollectionElement("[]*Club")).toBe("Club");
    expect(goCollectionElement("[3]Club")).toBe("Club");
    expect(goCollectionElement("map[string]*Club")).toBe("Club");
    expect(goCollectionElement("map[Key[int]]Club")).toBe("Club");
    expect(goCollectionElement("<-chan *Club")).toBe("Club");
    expect(goCollectionElement("chan Club")).toBe("Club");
    expect(goCollectionElement("<-chan Club")).toBe("Club");
    expect(goCollectionElement("chan *Club")).toBe("Club");
    expect(goCollectionElement("chan<- Club")).toBe("Club");
    // A type merely starting with the letters `chan` is no channel.
    expect(goCollectionElement("changeSet")).toBeNull();
    expect(goCollectionElement("chanState")).toBeNull();
    expect(goCollectionElement("Club")).toBeNull();
    expect(goCollectionElement("map[string][]Club")).toBeNull();
  });
});

const FILES: Record<string, string> = {
  "go.mod": "module example.com/league\ngo 1.21\n",
  "club.go": `package main

type Club struct{}

func (c *Club) Sign() {}

type Car struct{}

func (c *Car) Sign() {}

type Clubs []*Club
type Cars []*Car
type Squads map[string]*Club
type Feed chan *Club

func Pick[T any](xs []T) T {
	return xs[0]
}

func Wrap[T any](x T) T {
	return x
}

func Both[K comparable, V any](m map[K]V) V {
	var zero V
	return zero
}
`,
  "run.go": `package main

func run(cs Clubs, raw []*Club, sq Squads, feed Feed) {
	for _, c := range cs {
		c.Sign()
	}
	for _, m := range sq {
		m.Sign()
	}
	first := Pick[*Club](raw)
	first.Sign()
	second := Pick(raw)
	second.Sign()
	third := cs[0]
	third.Sign()
	fourth := sq["a"]
	fourth.Sign()
	fifth := <-feed
	fifth.Sign()
}

func inferred(club *Club, byName map[string]*Club) {
	a := Wrap(club)
	a.Sign()
	b := Wrap(&Club{})
	b.Sign()
	c := Both(byName)
	c.Sign()
}

func decoys(cars Cars, raw []*Car, unknown []string, other Garage) {
	for _, c := range cars {
		c.Sign()
	}
	x := Pick[*Car](raw)
	x.Sign()
	y := Pick(raw)
	y.Sign()
	for _, z := range other {
		z.Sign()
	}
	w := Pick(unknown)
	w.Sign()
	v := Pick(missing)
	v.Sign()
}
`,
  "twice.go": `package main

func twice(raw []*Club) {
	x := Pick(missing)
	x.Sign()
	if true {
		x := Pick(raw)
		x.Sign()
	}
}
`,
  "garage.go": `package main

type Garage struct{}
`,
};

describe.each([["ANTLR", undefined], ["regex", "no-antlr"]])("Go named collections and generic results (%s front end)", (_name, features) => {
  let dir = "";
  let summary: ProjectAnalysis;
  let saved: string | undefined;
  beforeAll(async () => {
    saved = process.env.CLARIFYDOC_FEATURES;
    if (features) process.env.CLARIFYDOC_FEATURES = features;
    else delete process.env.CLARIFYDOC_FEATURES;
    dir = await mkdtemp(join(tmpdir(), "cd-go-named-"));
    for (const [rel, text] of Object.entries(FILES)) await writeFile(join(dir, rel), text);
    await analyze({ projectRoot: dir, outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    summary = await loadReportSummary(join(dir, "out"));
  });
  afterAll(async () => {
    if (saved === undefined) delete process.env.CLARIFYDOC_FEATURES;
    else process.env.CLARIFYDOC_FEATURES = saved;
    await rm(dir, { recursive: true, force: true });
  });

  const target = (from: string, callName: string) =>
    summary.symbolLinks.filter((l) => l.sourceSymbol === from && l.callName === callName).map((l) => l.targetSymbol);

  it("types a range, an index and a receive over a named slice, map and channel", () => {
    expect(target("run", "c.Sign")).toEqual(["Club.Sign"]);
    expect(target("run", "m.Sign")).toEqual(["Club.Sign"]);
    expect(target("run", "third.Sign")).toEqual(["Club.Sign"]);
    expect(target("run", "fourth.Sign")).toEqual(["Club.Sign"]);
    expect(target("run", "fifth.Sign")).toEqual(["Club.Sign"]);
  });

  it("types a generic call's result from its type arguments and from its argument types", () => {
    expect(target("run", "first.Sign")).toEqual(["Club.Sign"]);
    expect(target("run", "second.Sign")).toEqual(["Club.Sign"]);
    expect(target("inferred", "a.Sign")).toEqual(["Club.Sign"]);
    expect(target("inferred", "b.Sign")).toEqual(["Club.Sign"]);
    expect(target("inferred", "c.Sign")).toEqual(["Club.Sign"]);
  });

  it("never reaches the namesake, and states nothing it cannot read", () => {
    expect(target("decoys", "c.Sign")).toEqual(["Car.Sign"]);
    expect(target("decoys", "x.Sign")).toEqual(["Car.Sign"]);
    expect(target("decoys", "y.Sign")).toEqual(["Car.Sign"]);
    // A range over a type that is no collection, a `[]string` argument and an unknown argument type: no link.
    expect(target("decoys", "z.Sign")).toEqual([]);
    expect(target("decoys", "w.Sign")).toEqual([]);
    expect(target("decoys", "v.Sign")).toEqual([]);
    expect(target("run", "c.Sign")).not.toContain("Car.Sign");
    // One name bound by an untyped generic call and a typed one: neither types it.
    expect(target("twice", "x.Sign")).toEqual([]);
  });
});
