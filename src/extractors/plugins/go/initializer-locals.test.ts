import { describe, it, expect } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";
import { extractGoLocalTypes } from "./locals.js";
import { libraryGenericResults } from "./library-generics.js";

/** (real-repo FP) an if/switch initializer's short declaration types its name; a conversion receiver is a call of its type. */
const files: Record<string, string> = {
  "go.mod": "module example.com/league\n\ngo 1.22\n",
  "squad/player.go": `package squad

type Player struct{ Label string }

func (p *Player) Name() string { return p.Label }

type Coach struct{ Label string }

func (c *Coach) Name() string { return c.Label }

type Club struct {
	Captain *Player
	Staff   *Coach
}

func NewPlayer() *Player { return &Player{} }
`,
  "match/play.go": `package match

import (
	"example.com/league/squad"
	"example.org/stadium"
)

func Lineup(c *squad.Club) string {
	out := ""
	if p := c.Captain; p != nil {
		out += p.Name()
	}
	if s := c.Staff; s != nil && len(out) > 0 {
		out += s.Name()
	}
	switch q := squad.NewPlayer(); {
	case q != nil:
		out += q.Name()
	}
	return out
}

func Own() string {
	return (*squad.Player)(nil).Name()
}

func Twice(c *squad.Club) string {
	out := ""
	if x := c.Captain; x != nil {
		out += x.Name()
	}
	if x := c.Staff; x != nil {
		out += x.Name()
	}
	return out
}

func Library() string {
	return (*stadium.Player)(nil).Name()
}

func Value(x any) string {
	return (squad.Coach)(x.(squad.Coach)).Name()
}
`,
};

describe.each([["default", undefined], ["no ANTLR", "no-antlr"], ["no tree-sitter, no ANTLR", "no-tree-sitter:go,no-antlr"]])("a Go initializer's short declaration and a conversion receiver (%s reading)", (_name, features) => {
  it("type the name and link the converted type", async () => {
    const saved = process.env.CLARIFYDOC_FEATURES;
    if (features) process.env.CLARIFYDOC_FEATURES = features;
    else delete process.env.CLARIFYDOC_FEATURES;
    const scan = await scanFiles(files);
    try {
      const seen = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === "match/play.go").map((l) => `${l.sourceSymbol}:${l.callName}>${l.targetSymbol}`).sort();
      expect(seen).toEqual([
        "Lineup:p.Name>Player.Name",
        "Lineup:q.Name>Player.Name",
        "Lineup:s.Name>Coach.Name",
        "Lineup:squad.NewPlayer>NewPlayer",
        "Own:squad.Player.Name>Player.Name",
        "Value:squad.Coach.Name>Coach.Name",
      ]);
    } finally {
      if (saved === undefined) delete process.env.CLARIFYDOC_FEATURES;
      else process.env.CLARIFYDOC_FEATURES = saved;
      await scan.done();
    }
  });
});

/** (real-repo FP) an initializer named like a field the body also reads must not hide that field's chain: the tail reading of the chain names a member. */
describe("a Go initializer that shares a name with a member written in the body", () => {
  it("is typed, and the field chain keeps its link", async () => {
    const scan = await scanFiles({
      "go.mod": "module example.com/league\n\ngo 1.22\n",
      "tree/node.go": "package tree\n\ntype Node[T any] struct{ v T }\n\nfunc (n *Node[T]) Value() T { return n.v }\n\nfunc (n *Node[T]) IsLeaf() bool { return true }\n",
      "pitch/path.go": `package pitch

import "example.com/league/tree"

type Rule interface {
	IsStrict() bool
	Describe() string
}

type Referee struct {
	name string
	rule Rule
}

func walk(visit func(n *tree.Node[*Referee]) bool) {}

func Path() string {
	out := ""
	walk(func(n *tree.Node[*Referee]) bool {
		ref := n.Value()
		if ref.rule != nil {
			if ref.rule.IsStrict() {
				out += "?"
			}
			if rule := ref.rule.Describe(); rule != "" {
				out += rule
			}
		}
		return false
	})
	return out
}
`,
    });
    try {
      const seen = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === "pitch/path.go").map((l) => `${l.callName}>${l.targetSymbol}`).filter((s) => s.startsWith("ref.rule"));
      expect(seen.sort()).toEqual(["ref.rule.Describe>Rule.Describe", "ref.rule.IsStrict>Rule.IsStrict"]);
    } finally {
      await scan.done();
    }
  });
});

/** An initializer named like the field it reads (`if captain := c.captain; …`) is typed. */
describe("a Go initializer named like the field it reads", () => {
  it("types the name from its own right side", async () => {
    const scan = await scanFiles({
      "go.mod": "module example.com/league\n\ngo 1.22\n",
      "squad/club.go": `package squad

type Player struct{ Label string }

func (p *Player) Name() string { return p.Label }

type Club struct{ captain *Player }

func (c *Club) Pick() string {
	if captain := c.captain; captain != nil {
		return captain.Name()
	}
	return ""
}
`,
    });
    try {
      const seen = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === "squad/club.go").map((l) => `${l.callName}>${l.targetSymbol}`);
      expect(seen).toEqual(["captain.Name>Player.Name"]);
    } finally {
      await scan.done();
    }
  });
});

/** The tail reading of a longer chain (`ref.rule.Describe` read as `rule.Describe`) names a member: no local or parameter of that name types it. */
describe("a Go chain whose head is another name, beside a parameter or local named like its member", () => {
  it("links the member's declared type, not the namesake binding's", async () => {
    const scan = await scanFiles({
      "go.mod": "module example.com/league\n\ngo 1.22\n",
      "tree/node.go": "package tree\n\ntype Node[T any] struct{ v T }\n\nfunc (n *Node[T]) Value() T { return n.v }\n",
      "pitch/path.go": `package pitch

import "example.com/league/tree"

type Rule interface{ Describe() string }

type Whistle struct{}

func (w *Whistle) Describe(loud bool) string { return "" }

type Referee struct{ rule Rule }

func Mixed(n *tree.Node[*Referee], rule *Whistle) string {
	ref := n.Value()
	return ref.rule.Describe() + rule.Describe(true)
}

func Local(n *tree.Node[*Referee]) string {
	ref := n.Value()
	rule := &Whistle{}
	return ref.rule.Describe() + rule.Describe(true)
}
`,
    });
    try {
      const seen = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === "pitch/path.go" && l.callName.includes("Describe")).map((l) => `${l.sourceSymbol}:${l.callName}>${l.targetSymbol}`);
      expect(seen.sort()).toEqual([
        "Local:ref.rule.Describe>Rule.Describe",
        "Local:rule.Describe>Whistle.Describe",
        "Mixed:ref.rule.Describe>Rule.Describe",
        "Mixed:rule.Describe>Whistle.Describe",
      ]);
    } finally {
      await scan.done();
    }
  });
});

/**
 * The tail of a chain whose head types nothing is first a member of that head; where that finds nothing, a local or
 * parameter named like it is the guess (a field is often named like the value stored in it), except where that name
 * is the head itself, the guess is the caller itself (a receiver named like the member), or the guessed class holds a field
 * of that name (the path reads that field). (real-repo FP)
 */
describe("a Go chain whose head types nothing, beside a binding named like its member", () => {
  const linksOf = async (body: string, call: string) => {
    const scan = await scanFiles({
      "go.mod": "module example.com/league\n\ngo 1.22\n",
      "pitch/path.go": `package pitch

import "database/sql"

type Match struct{}

func (m *Match) Kickoff() bool { return true }

func NewMatch() *Match { return &Match{} }

func build() (int, Unknown) { return 0, Unknown{} }

${body}
`,
    });
    try {
      return (scan.summary.symbolLinks ?? []).filter((l) => l.callName === call).map((l) => `${l.targetSymbol}:${l.confidence}`);
    } finally {
      await scan.done();
    }
  };

  it("links through a local or a parameter of that name, and makes no link without one", async () => {
    expect(await linksOf("func Play() bool {\n\t_, desc := build()\n\treturn desc.match.Kickoff()\n}", "desc.match.Kickoff")).toEqual([]);
    expect(await linksOf("func Play() bool {\n\tmatch := NewMatch()\n\t_ = match\n\t_, desc := build()\n\treturn desc.match.Kickoff()\n}", "desc.match.Kickoff")).toEqual(["Match.Kickoff:INFERRED"]);
    expect(await linksOf("func Play(match *Match) bool {\n\t_, desc := build()\n\treturn desc.match.Kickoff()\n}", "desc.match.Kickoff")).toEqual(["Match.Kickoff:INFERRED"]);
  });

  it("never reads the head itself as its own member", async () => {
    expect(await linksOf("func Play() bool {\n\tmatch := NewMatch()\n\t_ = match\n\treturn match.match.Kickoff()\n}", "match.match.Kickoff")).toEqual([]);
  });

  it("never reads it through a binding whose class holds a field of that name", async () => {
    const body = "type Kit struct{ card *sql.DB }\n\nfunc (k *Kit) Ping() error { return nil }\n\nfunc Show() error {\n\tcard := &Kit{}\n\t_ = card\n\t_, kit := build()\n\treturn kit.card.Ping()\n}";
    expect(await linksOf(body, "kit.card.Ping")).toEqual([]);
  });

  it("never links the caller to itself through its receiver", async () => {
    const body = "type kitDriver struct{ squad *sql.DB }\n\ntype Squad struct{ driver any }\n\nfunc (squad *Squad) Ping() error {\n\tkitDriver := squad.driver.(*kitDriver)\n\treturn kitDriver.squad.Ping()\n}";
    expect(await linksOf(body, "kitDriver.squad.Ping")).toEqual([]);
  });
});

/** (real-repo FP) a library generic call writing its result as a type argument (`lo.ErrorsAs[*Foul](err)`) types the first result. */
describe("a Go library generic call that writes its result type", () => {
  const files = {
    "go.mod": "module example.com/league\n\ngo 1.22\n\nrequire github.com/samber/lo v1.47.0\n",
    "ref/foul.go": `package ref

type Foul struct{ Text string }

func (f *Foul) Message() string { return f.Text }

type Card struct{}

func (c *Card) Message() string { return "" }
`,
    "ref/use.go": `package ref

import "github.com/samber/lo"

func Initializer(err error) string {
	if foul, ok := lo.ErrorsAs[*Foul](err); ok {
		return foul.Message()
	}
	return ""
}

func Declaration(err error) string {
	foul, ok := lo.ErrorsAs[*Foul](err)
	if ok {
		return foul.Message()
	}
	return lo.Empty[*Foul]().Message()
}

func Inferred(err error) string {
	foul, ok := lo.ErrorsAs(err)
	if ok {
		return foul.Message()
	}
	return ""
}
`,
    "other/use.go": `package other

import "example.com/league/lo"

func Own(err error) string {
	foul, ok := lo.ErrorsAs[*Foul](err)
	if ok {
		return foul.Message()
	}
	return ""
}

type Foul struct{}
`,
    "lo/lo.go": "package lo\n\nfunc ErrorsAs[T any](err error) (string, bool) { return \"\", false }\n",
  };

  it("types the name from the written type argument, and only for the library's own import", async () => {
    const scan = await scanFiles(files);
    try {
      const seen = (scan.summary.symbolLinks ?? []).filter((l) => l.callName.endsWith("Message")).map((l) => `${l.sourceFile}:${l.sourceSymbol}:${l.callName}>${l.targetSymbol}`);
      expect(seen.sort()).toEqual([
        "ref/use.go:Declaration:foul.Message>Foul.Message",
        "ref/use.go:Initializer:foul.Message>Foul.Message",
      ]);
    } finally {
      await scan.done();
    }
  });
});

/** A name an `if` initializer binds again: a second `ok`, or the one type every binding states, does not shadow it. */
describe("a Go if initializer that binds a name again", () => {
  const rows = (body: string) =>
    extractGoLocalTypes(body.split("\n"), [], undefined, undefined, {
      env: { fields: new Map(), packageVars: new Map(), results: new Map() },
      libraryGenerics: new Map([["lo.ErrorsAs", 0], ["lo.Must", 0]]),
    }).map((l) => `${l.name}<-${l.from ?? l.type}`);

  it("types it where the repeated names get no type or the same one", () => {
    expect(rows("if foul, ok := lo.ErrorsAs[*Foul](err); ok {\n\treturn foul.Message()\n}\nif foul, ok := lo.ErrorsAs[*Foul](other); ok {\n\treturn foul.Message()\n}")).toEqual(["foul<-*Foul"]);
    expect(rows("if _, ok := seen[k]; ok {\n\treturn\n}\nif foul, ok := lo.ErrorsAs[*Foul](err); ok {\n\treturn foul.Message()\n}")).toEqual(["foul<-*Foul"]);
    expect(rows("if card := lo.Must[*Card](draw()); card != nil {\n\tcard.Show()\n}")).toEqual(["card<-*Card"]);
  });

  it("knows the library generics that return a written type argument", () => {
    const known = libraryGenericResults(["package ref", "", "import \"github.com/samber/lo\""]);
    expect(["lo.ErrorsAs", "lo.Empty", "lo.Must", "lo.ToPtr", "lo.FromPtr"].map((n) => known.get(n))).toEqual([0, 0, 0, 0, 0]);
  });

  it("leaves it untyped where the bindings state two types", () => {
    expect(rows("foul := &Card{}\nfoul.Show()\nif foul, ok := lo.ErrorsAs[*Foul](err); ok {\n\treturn foul.Message()\n}")).toEqual([]);
  });
});

/** The error a call returns adds no row no link reads; a member read on it (`err.Error()`) or a copy keeps one. */
describe("a Go `err` initializer", () => {
  const rows = (body: string) => extractGoLocalTypes(body.split("\n"), [], undefined, undefined, { env: { fields: new Map(), packageVars: new Map(), results: new Map() } }).map((l) => `${l.name}<-${l.from ?? l.type}`);

  it("leaves no row where the name is only compared and returned", () => {
    expect(rows("if err := load(); err != nil {\n\treturn err\n}\nerr = save()\nif err := other(); err != nil {\n\treturn fmt.Errorf(\"x: %w\", err)\n}")).toEqual([]);
    expect(rows("err := load()\nif err != nil {\n\treturn err\n}\nclub := find()\nclub.Name()")).toEqual(["club<-find()"]);
  });

  it("keeps the row where a member is read on the error or the error is copied", () => {
    expect(rows("if err := load(); err != nil {\n\treturn err.Error()\n}")).toEqual(["err<-load()"]);
    expect(rows("err := load()\nwrapped := err\n_ = wrapped")).toContain("err<-load()");
  });
});
