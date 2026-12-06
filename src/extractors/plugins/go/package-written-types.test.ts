import { describe, it, expect } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";

/** The typed (injection) links of one source file as `call>target:symbol` strings: a name-only guess never counts. */
async function linksOf(files: Record<string, string>, file: string, run: (seen: string[]) => void): Promise<void> {
  const scan = await scanFiles(files);
  try {
    run((scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === file && l.strategy === "injection").map((l) => `${l.callName}>${l.targetFile}:${l.targetSymbol}`));
  } finally {
    await scan.done();
  }
}

const mod = "module example.com/league\n\ngo 1.22\n";

describe("a Go type written through its package, beside a namesake", () => {
  it("types a package variable by the written package, not the file's own namesake", async () => {
    await linksOf({
      "go.mod": mod,
      "entity/session.go": `package entity

type Session struct{}

func (m *Session) SetReferee(name string) {}
func (m *Session) Expired() bool           { return false }
`,
      "auth/session.go": `package auth

type Session struct{ ID string }

func (s *Session) Kickoff() {}
`,
      "auth/public.go": `package auth

import "example.com/league/entity"

var public *entity.Session

func (s *Session) Public() {
	public.Expired()
	public.SetReferee("a")
}
`,
    }, "auth/public.go", (seen) => {
      expect(seen).toContain("public.SetReferee>entity/session.go:Session.SetReferee");
      expect(seen).toContain("public.Expired>entity/session.go:Session.Expired");
    });
  });

  it("follows a method chain on a returned package type whose name many packages declare", async () => {
    const files: Record<string, string> = {
      "go.mod": mod,
      "hub/club.go": `package hub

type Club struct{}

func (c *Club) Stadium() string { return "" }
func (c *Club) Tier() int       { return 0 }
`,
      "hub/player.go": `package hub

type Player struct{ Stadium string }
`,
      "team/club.go": `package team

import "example.com/league/hub"

type Club struct{}

func (c *Club) Hub() *hub.Club { return &hub.Club{} }
`,
      "team/share.go": `package team

func (c *Club) Share() string { return c.Hub().Stadium() }
`,
  "decoy0/club.go": `package decoy0

type Club struct{}
`,
  "decoy1/club.go": `package decoy1

type Club struct{}
`,
  "decoy2/club.go": `package decoy2

type Club struct{}
`,
  "decoy3/club.go": `package decoy3

type Club struct{}
`,
  "decoy4/club.go": `package decoy4

type Club struct{}
`,
  "decoy5/club.go": `package decoy5

type Club struct{}
`,
  "decoy6/club.go": `package decoy6

type Club struct{}
`,
  "decoy7/club.go": `package decoy7

type Club struct{}
`,
  "decoy8/club.go": `package decoy8

type Club struct{}
`,
  "decoy9/club.go": `package decoy9

type Club struct{}
`,
  "decoy10/club.go": `package decoy10

type Club struct{}
`,
  "decoy11/club.go": `package decoy11

type Club struct{}
`,
  "decoy12/club.go": `package decoy12

type Club struct{}
`,
  "decoy13/club.go": `package decoy13

type Club struct{}
`,
  "decoy14/club.go": `package decoy14

type Club struct{}
`,
  "decoy15/club.go": `package decoy15

type Club struct{}
`,
  "decoy16/club.go": `package decoy16

type Club struct{}
`,
  "decoy17/club.go": `package decoy17

type Club struct{}
`,
  "decoy18/club.go": `package decoy18

type Club struct{}
`,
  "decoy19/club.go": `package decoy19

type Club struct{}
`,
  "decoy20/club.go": `package decoy20

type Club struct{}
`,
  "decoy21/club.go": `package decoy21

type Club struct{}
`,
  "decoy22/club.go": `package decoy22

type Club struct{}
`,
  "decoy23/club.go": `package decoy23

type Club struct{}
`,
  "decoy24/club.go": `package decoy24

type Club struct{}
`,
  "decoy25/club.go": `package decoy25

type Club struct{}
`,
  "decoy26/club.go": `package decoy26

type Club struct{}
`,
  "decoy27/club.go": `package decoy27

type Club struct{}
`,
  "decoy28/club.go": `package decoy28

type Club struct{}
`,
  "decoy29/club.go": `package decoy29

type Club struct{}
`,
  "decoy30/club.go": `package decoy30

type Club struct{}
`,
  "decoy31/club.go": `package decoy31

type Club struct{}
`,
  "decoy32/club.go": `package decoy32

type Club struct{}
`,
  "decoy33/club.go": `package decoy33

type Club struct{}
`,
  "decoy34/club.go": `package decoy34

type Club struct{}
`,
  "decoy35/club.go": `package decoy35

type Club struct{}
`,
  "decoy36/club.go": `package decoy36

type Club struct{}
`,
  "decoy37/club.go": `package decoy37

type Club struct{}
`,
  "decoy38/club.go": `package decoy38

type Club struct{}
`,
  "decoy39/club.go": `package decoy39

type Club struct{}
`,
    };
    await linksOf(files, "team/share.go", (seen) => {
      expect(seen).toContain("c.Hub().Stadium>hub/club.go:Club.Stadium");
    });
  });

  it("types a slice element written through an import alias", async () => {
    await linksOf({
      "go.mod": mod,
      "model/shirt.go": `package model

type Shirt struct{ Number int }

func (s *Shirt) Label() string { return "" }
`,
      "mail/shirt.go": `package mail

type Shirt struct{ Name string }

func (s *Shirt) Label() string { return s.Name }
`,
      "svc/kit.go": `package svc

import club_model "example.com/league/model"

func Wash() {
	shirts := make([]*club_model.Shirt, 0, 20)
	labels := make([]string, 0, len(shirts))
	for i := 0; i < len(shirts); i++ {
		labels = append(labels, shirts[i].Label())
	}
}
`,
    }, "svc/kit.go", (seen) => {
      expect(seen).toContain("shirts[].Label>model/shirt.go:Shirt.Label");
    });
  });

  it("follows an alias of the same name for another package's type", async () => {
    await linksOf({
      "go.mod": mod,
      "pitch/pitch.go": `package pitch

type Turf struct{ Size int }

func (t *Turf) Validate() error { return nil }
`,
      "stadium/turf.go": `package stadium

import "example.com/league/pitch"

type Turf = pitch.Turf
`,
      "league/ground.go": `package league

import "example.com/league/stadium"

type Ground interface{ GetTurf() *stadium.Turf }
`,
      "groundsman/turf.go": `package groundsman

type Turf struct{}
`,
      "groundsman/roll.go": `package groundsman

import "example.com/league/league"

func (m *Turf) Mow(g league.Ground) error {
	turf := g.GetTurf()
	return turf.Validate()
}
`,
    }, "groundsman/roll.go", (seen) => {
      expect(seen).toContain("turf.Validate>pitch/pitch.go:Turf.Validate");
    });
  });

  it("types a type-switch case written through its package, beside the file's own interface of that name", async () => {
    await linksOf({
      "go.mod": mod,
      "kickoff/key.go": `package kickoff

type Key interface{ Name() string }
`,
      "kickoff/scope/key.go": `package scope

type Key struct{ Club string }

func (k Key) Name() string       { return k.Club }
func (k Key) ClubScope() string  { return k.Club }
`,
      "kickoff/pitch/key.go": `package pitch

type Key struct{ Ground string }

func (k Key) Name() string { return k.Ground }
`,
      "kickoff/target.go": `package kickoff

import (
	"example.com/league/kickoff/pitch"
	"example.com/league/kickoff/scope"
)

func Identity(key Key) string {
	switch key := key.(type) {
	case scope.Key:
		return key.ClubScope()
	case pitch.Key:
		return key.Ground
	}
	return ""
}
`,
    }, "kickoff/target.go", (seen) => {
      expect(seen).toContain("key.ClubScope>kickoff/scope/key.go:Key.ClubScope");
    });
  });

  it("types a method called on a composite literal written through its package", async () => {
    await linksOf({
      "go.mod": mod,
      "tactics/tax.go": `package tactics

type Formation struct{ Code string }

func (f *Formation) Validate() error { return nil }
`,
      "rival/formation.go": `package rival

type Formation struct{ Code string }

func (f *Formation) Validate() error { return nil }
`,
      "coach/convert.go": `package coach

import "example.com/league/tactics"

func From(code string) error {
	return (&tactics.Formation{Code: code}).Validate()
}
`,
    }, "coach/convert.go", (seen) => {
      expect(seen).toContain("tactics.Formation.Validate>tactics/tax.go:Formation.Validate");
      expect(seen.filter((x) => x.includes("rival/"))).toEqual([]);
    });
  });
});
