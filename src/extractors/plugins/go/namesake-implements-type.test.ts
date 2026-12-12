/**
 * A parameter named like an unexported struct and typed as an interface that struct satisfies (`whistle
 * referee.Whistle` beside `type whistle struct` with `var _ Whistle = (*whistle)(nil)`) is a value of that struct at
 * run time: `whistle.Blow(..)` keeps its link to the struct's method by the struct's name, as does a method the struct
 * takes from an interface it embeds, implemented by a struct of the same name in another package. A parameter of a
 * type the namesake struct neither implements nor embeds still hides it. (real-repo FP)
 */
import { describe, expect, it } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";

const LEAGUE = {
  "go.mod": "module example.com/league\n\ngo 1.22\n",
  "signal/signal.go": `package signal

type Whistle interface {
	Call(key string) string
	Heard(key string) bool
}

type WhistleCall interface {
	Club() string
	Heard(key string) bool
	Call(key string) string
	Blow(key string) string
}

type whistle struct {
	club string
}

var _ Whistle = (*whistle)(nil)

func Get(club string) (Whistle, bool) {
	return &whistle{club: club}, true
}

func (w *whistle) Call(key string) string {
	return w.club + key
}

func (w *whistle) Heard(key string) bool {
	return key != ""
}
`,
  "referee/referee.go": `package referee

import "example.com/league/signal"

type Whistle = signal.WhistleCall

type whistle struct {
	signal.Whistle
	club string
}

var _ Whistle = (*whistle)(nil)

func NewWhistle(club string) Whistle {
	c, _ := signal.Get(club)
	return &whistle{Whistle: c, club: club}
}

func (w *whistle) Club() string {
	return w.club
}

func (w *whistle) Blow(key string) string {
	return w.Call(key)
}
`,
  "referee/mock.go": `package referee

type MockWhistle struct {
	club string
}

var _ Whistle = (*MockWhistle)(nil)

func (m MockWhistle) Club() string { return m.club }

func (m MockWhistle) Heard(key string) bool { return true }

func (m MockWhistle) Call(key string) string { return key }

func (m MockWhistle) Blow(key string) string { return key }
`,
  "match/match.go": `package match

import (
	"example.com/league/referee"
)

type Flag interface {
	Wave() string
}

func Kickoff(whistle referee.Whistle) string {
	return whistle.Blow("start")
}

func Caller(whistle referee.Whistle) string {
	return whistle.Call("half") + whistle.Club()
}

func Signal(whistle Flag) string {
	return whistle.Blow("end")
}
`,
};

describe("a parameter typed as an interface its namesake struct satisfies", () => {
  it("links the struct's methods by its name, own and promoted", async () => {
    const { summary, done } = await scanFiles(LEAGUE);
    try {
      const links = summary.symbolLinks
        .filter((l) => l.sourceFile === "match/match.go" && l.callName.startsWith("whistle."))
        .map((l) => `${l.sourceSymbol} ${l.callName} -> ${l.targetFile}:${l.targetSymbol}`)
        .sort();
      expect(links).toEqual(expect.arrayContaining([
        "Caller whistle.Call -> signal/signal.go:whistle.Call",
        "Caller whistle.Club -> referee/referee.go:whistle.Club",
        "Kickoff whistle.Blow -> referee/referee.go:whistle.Blow",
      ]));
      expect(links.filter((l) => l.startsWith("Signal "))).toEqual([]);
    } finally {
      await done();
    }
  });
});
