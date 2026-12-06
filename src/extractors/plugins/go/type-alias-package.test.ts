import { describe, it, expect } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";

/** A value whose type is an alias of a package-written type (`type Lineups = squad.Lineup[Kind]`) has that package's methods. */
const league = {
  "go.mod": "module example.com/league\n\ngo 1.22\n",
  "squad/lineup.go": `package squad

type Lineup[T comparable] []T

func (l Lineup[T]) Validate() error { return nil }
func (l Lineup[T]) Has(v T) bool    { return false }
`,
  "rival/lineup.go": `package rival

type Lineup struct{}

func (l Lineup) Validate() error { return nil }
`,
  "match/match.go": `package match

import "example.com/league/squad"

type Kind string

type Lineups = squad.Lineup[Kind]

type Report struct {
	Lineup Lineups
}

func (r Report) Check() error {
	return r.Lineup.Validate()
}

func Run(x Lineups) bool {
	return x.Has("a")
}
`,
};

describe("a Go alias of a package-written type", () => {
  it("links a call on a parameter and on a field to the package's own type, never a namesake", async () => {
    const scan = await scanFiles(league);
    try {
      const links = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === "match/match.go");
      const seen = links.map((l) => `${l.callName}>${l.targetFile}:${l.targetSymbol}`);
      expect(seen).toContain("x.Has>squad/lineup.go:Lineup.Has");
      expect(seen.filter((s) => s.includes("rival/"))).toEqual([]);
      expect(seen.some((s) => /Validate>squad\/lineup.go:Lineup.Validate/.test(s))).toBe(true);
    } finally {
      await scan.done();
    }
  });
});
