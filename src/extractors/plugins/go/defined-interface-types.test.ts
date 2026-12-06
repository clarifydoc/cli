import { describe, it, expect } from "vitest";
import { extractFunctionsWithSpec } from "../shared/regex-base.js";
import { goSpec } from "./index.js";
import { scanFiles } from "../../../core/scan-testkit.js";

const classesOf = (src: string) => {
  const l = src.split("\n");
  return goSpec.extractClasses!(l, extractFunctionsWithSpec(l, goSpec));
};

describe("a Go defined type states the one named type it is written over", () => {
  const classes = Object.fromEntries(classesOf(`package league

type Referee Whistle[Match]

type Level pkg.Base

type Status int

type Clubs []Club

type Grid [3]Club

type Handler func(c Club) error
`).map((c) => [c.name, c]));

  it("names a bare, qualified or generic underlying type", () => {
    expect(classes["Referee"]).toMatchObject({ kind: "type", definedOver: "Whistle" });
    expect(classes["Level"]).toMatchObject({ kind: "type", definedOver: "Base" });
  });

  it("names nothing over a predeclared, collection, array or func type", () => {
    for (const name of ["Status", "Clubs", "Grid", "Handler"]) expect(classes[name]!.definedOver).toBeUndefined();
  });
});

describe("a defined type over an interface has the interface's method set", () => {
  const league = {
    "go.mod": "module example.com/league\n\ngo 1.22\n",
    "prov/whistle.go": `package prov

type Match struct{}

type Whistle[T any] interface {
	Blow(m T) error
	Stop() error
}

type Referee Whistle[Match]

type Level Base

type Base struct{}

func (Base) Blow(m Match) error { return nil }
`,
    "noop/referee.go": `package noop

import "example.com/league/prov"

type Silent struct{}

func (Silent) Blow(m prov.Match) error { return nil }
func (Silent) Stop() error             { return nil }
`,
  };

  it("redirects a value of the type to the one type that has the methods", async () => {
    const scan = await scanFiles({
      ...league,
      "app/game.go": `package app

import "example.com/league/prov"

func Play(r prov.Referee) {
	r.Blow(prov.Match{})
}
`,
    });
    try {
      const links = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === "app/game.go");
      expect(links.map((l) => `${l.callName}>${l.targetFile}:${l.targetSymbol}:${l.strategy}`)).toContain("r.Blow>noop/referee.go:Silent.Blow:interface-redirect");
    } finally {
      await scan.done();
    }
  });

  it("answers with the interface's method where several types have them", async () => {
    const scan = await scanFiles({
      ...league,
      "fifa/whistle.go": `package fifa

import "example.com/league/prov"

type Whistle struct{}

func (Whistle) Blow(m prov.Match) error { return nil }
func (Whistle) Stop() error             { return nil }
`,
      "app/game.go": `package app

import "example.com/league/prov"

func Play(r prov.Referee) {
	r.Stop()
}
`,
    });
    try {
      const links = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === "app/game.go");
      expect(links.map((l) => `${l.callName}>${l.targetFile}:${l.targetSymbol}`)).toContain("r.Stop>prov/whistle.go:Whistle.Stop");
    } finally {
      await scan.done();
    }
  });

  it("is no interface when written over a struct", async () => {
    const scan = await scanFiles({
      ...league,
      "app/game.go": `package app

import "example.com/league/prov"

func Play(l prov.Level) {
	l.Blow(prov.Match{})
}
`,
    });
    try {
      const links = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === "app/game.go" && l.callName === "l.Blow");
      expect(links.filter((l) => l.strategy === "interface-redirect")).toEqual([]);
    } finally {
      await scan.done();
    }
  });
});

describe("a result written through an aliased import", () => {
  const files = {
    "go.mod": "module example.com/league\n\ngo 1.22\n",
    "prov/whistle.go": `package prov

type Referee struct{}

func (Referee) Stop() {}
`,
    "other/referee.go": `package other

type Referee struct{ Id int }

func (Referee) Stop() {}
`,
    "other/third/referee.go": `package third

type Referee struct{}

func (Referee) Stop() {}
`,
    "app/make.go": `package app

import leagueprov "example.com/league/prov"

func newReferee() *leagueprov.Referee { return &leagueprov.Referee{} }
`,
    "app/game.go": `package app

func Play() {
	r := newReferee()
	r.Stop()
}
`,
  };

  it("types a local by the package the callee's file names, not by a namesake", async () => {
    const scan = await scanFiles(files);
    try {
      const links = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === "app/game.go" && l.callName === "r.Stop");
      expect(links.map((l) => `${l.targetFile}:${l.targetSymbol}`)).toEqual(["prov/whistle.go:Referee.Stop"]);
    } finally {
      await scan.done();
    }
  });
});

describe("a field read is no call of a namesake's method", () => {
  it("links no method of another package's type for a field the declared type holds", async () => {
    const scan = await scanFiles({
      "go.mod": "module example.com/league\n\ngo 1.22\n",
      "schema/club.go": `package schema

type Club struct{}

func (Club) Edges() []string { return nil }
`,
      "db/club.go": `package db

type Club struct {
	Edges ClubEdges
}

type ClubEdges struct{}
`,
      "app/map.go": `package app

import "example.com/league/db"

func Map(c db.Club) any {
	return keep(c, c.Edges)
}

func keep(c db.Club, edges any) any { return edges }
`,
    });
    try {
      const links = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === "app/map.go" && l.callName !== "keep");
      expect(links.map((l) => `${l.callName}>${l.targetFile}:${l.targetSymbol}`)).toEqual([]);
    } finally {
      await scan.done();
    }
  });
});
