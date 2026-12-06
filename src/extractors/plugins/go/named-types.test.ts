import { describe, it, expect } from "vitest";
import { extractFunctionsWithSpec } from "../shared/regex-base.js";
import { goSpec } from "./index.js";
import { scanFiles } from "../../../core/scan-testkit.js";

const classesOf = (src: string) => {
  const l = src.split("\n");
  return goSpec.extractClasses!(l, extractFunctionsWithSpec(l, goSpec));
};
const byName = <T extends { name: string }>(xs: T[]) => Object.fromEntries(xs.map((x) => [x.name, x]));

describe("Go defined types over a non-struct type are classes of kind type", () => {
  const src = `package league

type Status int

type Clubs []Club

type Standings map[string]int

type Handler func(c Club,
	m Match) error

type Grid [3]Club

type Buffer [Size * 2]byte

type Pair [N + 1]Club

type Set[T any] []T

type Alias = Club

type Club struct{ Name string }

type (
	Level uint8
	Squad []Player
	Table = struct {
		Rank Position
		Club Club
	}
	Lineup map[string]struct {
		Name string
	}
)

func (s Status) Label() string { return "x" }

func (h Handler) Run(c Club) error { return nil }
`;
  const classes = byName(classesOf(src));

  it("declares each one, with the methods written on it", () => {
    for (const name of ["Status", "Clubs", "Standings", "Handler", "Grid", "Set", "Level", "Squad"]) expect(classes[name]?.kind).toBe("type");
    expect(classes["Status"]!.methods.map((m) => m.name)).toEqual(["Label"]);
    expect(classes["Handler"]!.methods.map((m) => m.name)).toEqual(["Run"]);
    expect(classes["Handler"]).toMatchObject({ line: 9, endLine: 10 });
    expect(classes["Status"]!.memberSpanOnly).toBeUndefined();
  });

  it("keeps an alias, a struct and a type-parameter list apart", () => {
    expect(classes["Alias"]).toBeUndefined();
    // The fields of an alias's struct body are no declarations.
    expect(classes["Rank"]).toBeUndefined();
    expect(classes["Club"]!.kind).toBeUndefined();
    expect(classes["Table"]).toBeUndefined();
    expect(classes["Lineup"]!.kind).toBe("type");
    expect(classes["Name"]).toBeUndefined();
    expect(classes["Club"]!.kind).toBeUndefined();
    expect(classes["Set"]!.typeParameterNames).toEqual(["T"]);
    expect(classes["Grid"]!.typeParameterNames).toBeUndefined();
    expect(classes["Buffer"]!.typeParameterNames).toBeUndefined();
    expect(classes["Pair"]!.typeParameterNames).toBeUndefined();
  });
});

describe("a generic type whose constraint holds brackets is declared", () => {
  const classes = byName(classesOf(`package league

type Config[C Like[C, B], B any] struct {
	Name string
}

type Expand[T Expandable[T]] []T

type Table[K comparable, V Row[K]] interface {
	Get(k K) V
}

func (c Config[C, B]) Validate() error {
	return nil
}

func (e Expand[T]) Push(x T) int {
	return 1
}
`));

  it("reads a struct, a defined type and an interface whose type-parameter list nests brackets", () => {
    expect(classes["Config"]).toMatchObject({ line: 3, typeParameterNames: ["C", "B"] });
    expect(classes["Config"]!.memberSpanOnly).toBeUndefined();
    expect(classes["Config"]!.methods.map((m) => m.name)).toEqual(["Validate"]);
    expect(classes["Expand"]).toMatchObject({ kind: "type", typeParameterNames: ["T"] });
    expect(classes["Expand"]!.memberSpanOnly).toBeUndefined();
    expect(classes["Expand"]!.methods.map((m) => m.name)).toEqual(["Push"]);
    expect(classes["Table"]).toMatchObject({ kind: "interface", typeParameterNames: ["K", "V"] });
  });
});

describe("a conversion through an import links the type", () => {
  it("links a method-less type and keeps a standard-library namesake out", async () => {
    const scan = await scanFiles({
      "go.mod": "module example.com/league\n\ngo 1.22\n",
      "league/level.go": `package league

type Level uint8

type Duration int64
`,
      "app/kick.go": `package app

import (
	"time"

	"example.com/league/league"
)

func Kick(x int) {
	_ = league.Level(x)
	_ = time.Duration(x)
	_ = string(rune(x))
}
`,
    });
    try {
      const links = scan.summary.symbolLinks ?? [];
      const from = links.filter((l) => l.sourceFile === "app/kick.go");
      expect(from.map((l) => `${l.callName}>${l.targetSymbol}`)).toEqual(["league.Level>Level"]);
    } finally {
      await scan.done();
    }
  });

  it("names the file that declares a type whose methods sit in other files", async () => {
    const scan = await scanFiles({
      "go.mod": "module example.com/league\n\ngo 1.22\n",
      "referee/kind.go": `package referee

type Card int
`,
      "referee/methods.go": `package referee

func (c Card) Label() string { return "card" }
`,
      "app/report.go": `package app

import "example.com/league/referee"

func Report(n int) string {
	return referee.Card(n).Label()
}
`,
    });
    try {
      const links = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === "app/report.go");
      expect(links.map((l) => `${l.callName}>${l.targetFile}:${l.targetSymbol}`)).toContain("referee.Card>referee/kind.go:Card");
    } finally {
      await scan.done();
    }
  });

  it("types a local assigned from the conversion, so its methods link", async () => {
    const scan = await scanFiles({
      "go.mod": "module example.com/league\n\ngo 1.22\n",
      "league/status.go": `package league

type Status int

func (s Status) Label() string { return "open" }
`,
      "other/status.go": `package other

type Status struct{ ID int }

func (s Status) Label() string { return "other" }
`,
      "app/show.go": `package app

import "example.com/league/league"

func Show(code int) string {
	s := league.Status(code)
	return s.Label()
}
`,
    });
    try {
      const links = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === "app/show.go");
      expect(links.map((l) => `${l.callName}>${l.targetFile}:${l.targetSymbol}`)).toEqual(["league.Status>league/status.go:Status", "s.Label>league/status.go:Status.Label"]);
    } finally {
      await scan.done();
    }
  });

  it("is no namesake of a method called through a value", async () => {
    const scan = await scanFiles({
      "go.mod": "module example.com/league\n\ngo 1.22\n",
      "query/ids.go": `package query

type IDs []string
`,
      "squad/players.go": `package squad

type Players []string

func (p Players) IDs() []string { return nil }

func Fetch() any { return nil }
`,
      "app/roster.go": `package app

import "example.com/league/squad"

func Roster() []string {
	order := squad.Fetch()
	return order.IDs()
}
`,
    });
    try {
      const links = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === "app/roster.go");
      expect(links.map((l) => `${l.callName}>${l.targetSymbol}`)).toContain("order.IDs>Players.IDs");
    } finally {
      await scan.done();
    }
  });
});
