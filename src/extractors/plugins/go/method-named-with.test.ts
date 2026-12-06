import { beforeAll, describe, expect, it } from "vitest";
import { ensureLanguagesLoaded } from "../../registry.js";
import { extractFunctionsWithSpec } from "../shared/regex-base.js";
import { goSpec } from "./index.js";
import { readGo } from "./antlr.js";
import { readGoTreeSitter } from "./tree-sitter.js";

beforeAll(async () => {
  await ensureLanguagesLoaded(["go"]);
});

// Names that are control-flow words in another language (`with`, `do`, `not`, `when`, `try`) are plain names in Go.
const SOURCE = `package league

type Lineup struct{ players []string }

func (l Lineup) With(p string) Lineup { return l }

func (l Lineup) Without(p string) Lineup { return l }

func (l Lineup) Do(f func(string)) {
	if len(l.players) > 0 {
		for _, p := range l.players {
			f(p)
		}
	}
}

func With(p string) Lineup { return Lineup{} }

func Not(l Lineup) Lineup { return l }

func Try(l Lineup) Lineup { return l }
`;

const NAMES = ["With", "Without", "Do", "With", "Not", "Try"];

describe("a Go function or method named like another language's keyword", () => {
  it("is a function of the regex reader, and nothing a statement inside a body says is", () => {
    const names = extractFunctionsWithSpec(SOURCE.split("\n"), goSpec).map((f) => f.name);
    expect(names).toEqual(NAMES);
  });

  it("is read the same by the tree-sitter and the ANTLR readers", () => {
    const fromTreeSitter = readGoTreeSitter(SOURCE);
    expect(fromTreeSitter.syntaxErrors).toBe(0);
    expect(fromTreeSitter.functions.map((f) => f.name)).toEqual(NAMES);
    expect(readGo(SOURCE).functions.map((f) => f.name)).toEqual(NAMES);
  });

  // The call guard drops a keyword in any case where a language's names may be spelled like one (VB `If (x)`); Go's
  // keywords are lowercase, so `With(x)` and `Not(x)` are calls on every reader.
  const CALLER = `package league

func Compose(l Lineup) Lineup {
	a := With("x")
	b := Not(a)
	if len(b.players) > 0 {
		b = Try(b)
	}
	for _, p := range b.players {
		defer Do(p)
	}
	return b.With(a.players[0])
}
`;
  it("records a bare call of a name that only differs from a keyword in case, on all three readers", () => {
    const names = (calls: Array<{ name: string }>) => calls.map((c) => c.name);
    const expected = ["With", "Not", "Try", "Do", "b.With"];
    expect(names(extractFunctionsWithSpec(CALLER.split("\n"), goSpec)[0]!.calls)).toEqual(expected);
    expect(names(readGoTreeSitter(CALLER).functions[0]!.calls)).toEqual(expected);
    expect(names(readGo(CALLER).functions[0]!.calls)).toEqual(expected);
  });
});
