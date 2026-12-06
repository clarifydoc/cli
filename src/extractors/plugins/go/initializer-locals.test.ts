import { describe, it, expect } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";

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

/** (real-repo FP) an initializer named like a field the body also reads must not hide that field's chain; nor a generic call. */
describe("a Go initializer that shares a name with a member written in the body", () => {
  it("leaves the name untyped, so the field chain keeps its link", async () => {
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

/** An initializer named like the field it reads (`if captain := c.captain; …`) is still typed: only a member written elsewhere vetoes. */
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
