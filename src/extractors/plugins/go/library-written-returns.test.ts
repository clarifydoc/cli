import { describe, it, expect } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";

const mod = "module example.com/league\n\ngo 1.22\n\nrequire example.org/stadium v1.3.0\n";

/** (real-repo FP) an interface returning a library's `*stadium.Session` beside the package's own `Session` interface. */
const files: Record<string, string> = {
  "go.mod": mod,
  "models/db/engine.go": `package db

import "example.org/stadium"

type Query interface {
	Where(any, ...any) *stadium.Session
}

type Session interface {
	Query
	Close() error
	Commit() error
	And(query any, args ...any) *stadium.Session
}

type Engine interface {
	Query
	NewSession() *stadium.Session
	Sync(...any) error
}

type Ground struct {
	*stadium.Session
}

var _ Session = (*stadium.Session)(nil)
`,
  "models/migrations/base/db.go": `package base

import "example.com/league/models/db"

type Engine = db.Engine
`,
  "models/migrations/v1/club.go": `package v1

import (
	"example.com/league/models/db"
	"example.com/league/models/migrations/base"
)

func AddClub(x base.Engine) error {
	sess := x.NewSession()
	defer sess.Close()
	x.Where("a").And("b")
	x.Sync(1)
	return sess.Commit()
}

func OpenGround(g *db.Ground) error { return g.Commit() }
`,
  "garage/door.go": `package garage

type Door struct{}

func (d *Door) Close() error  { return nil }
func (d *Door) Commit() error { return nil }
func (d *Door) And() error    { return nil }
`,
};

describe("a Go type written through a library package", () => {
  it("is the library's, never the declaring package's namesake interface", async () => {
    const scan = await scanFiles(files);
    try {
      const seen = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === "models/migrations/v1/club.go").map((l) => `${l.callName}>${l.targetFile}:${l.targetSymbol}`);
      expect(seen).toContain("x.NewSession>models/db/engine.go:Engine.NewSession");
      expect(seen).toContain("x.Sync>models/db/engine.go:Engine.Sync");
      expect(seen.filter((s) => /^sess\.|\.And>|^g\.Commit/.test(s))).toEqual([]);
    } finally {
      await scan.done();
    }
  });
});

describe("a Go composite literal written through a package as a call's receiver", () => {
  it("is the library's when the package is one, the project's when the package is the project's (real-repo FP)", async () => {
    const scan = await scanFiles({
      "go.mod": "module example.com/league\n\ngo 1.22\n\nrequire example.org/kit v1.0.0\n",
      "lineup/step.go": `package lineup

import "example.org/kit/model"

type Step struct {
	Name string
}

func (s *Step) String() string {
	return (&model.Step{Name: s.Name}).String()
}

func (s *Step) Label() string {
	return model.Step{Name: s.Name}.String()
}
`,
      "squad/pick.go": `package squad

import "example.com/league/lineup"

func Pick() string {
	return (&lineup.Step{Name: "kickoff"}).String()
}
`,
    });
    try {
      const links = (scan.summary.symbolLinks ?? []).filter((l) => l.callName.endsWith("Step.String"));
      expect(links.filter((l) => l.sourceFile === "lineup/step.go")).toEqual([]);
      expect(links.some((l) => l.sourceFile === "squad/pick.go" && l.targetSymbol === "Step.String")).toBe(true);
    } finally {
      await scan.done();
    }
  });
});
