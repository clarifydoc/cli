import { describe, expect, it } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";

/** (real-repo FP) inside a function literal its parameter is the name, whatever else the function binds under it. */
const PLAYER = `package club

import "example.org/vendor/kit"

type Player struct{ name string }

func (p *Player) Next() error { return nil }
func (p *Player) Run() error  { return nil }

type Coach struct{}

func (c *Coach) Next() error { return nil }
func (c *Coach) Run() error  { return nil }

func NewPlayer() *Player { return &Player{} }

`;
const callsOn = async (body: string): Promise<string[]> => {
  const { summary, done } = await scanFiles({ "go.mod": "module example.com/club\n\ngo 1.22\n", "club.go": PLAYER + body });
  await done();
  const first = PLAYER.split("\n").length;
  return summary.symbolLinks.filter((l) => /^c\./.test(l.callName ?? "")).map((l) => `${l.sourceLine! - first + 1} ${l.callName} ${l.targetSymbol}`).sort();
};

describe("Go function-literal parameters beside another binding of the name", () => {
  it("a library type in the literal is not the local a later literal declares", async () => {
    expect(await callsOn(`func Kickoff(use func(func(c *kit.Ctx) error)) {
	use(func(c *kit.Ctx) error {
		return c.Next()
	})
	use(func(x *kit.Ctx) error {
		c := NewPlayer()
		return c.Run()
	})
}
`)).toEqual(["7 c.Run Player.Run"]);
  });

  it("each site sees its own declaration: a parameter, a local, a nested literal", async () => {
    expect(await callsOn(`func Outer(c *Coach, use func(func(c *Player) error)) {
	c.Next()
	use(func(c *Player) error {
		return c.Next()
	})
}

func Nested(use func(func(c *kit.Ctx) error)) {
	c := NewPlayer()
	c.Next()
	use(func(c *kit.Ctx) error {
		each(func(c *Coach) {
			c.Next()
		})
		return c.Next()
	})
}

func each(f func(c *Coach)) {}
`)).toEqual(["10 c.Next Player.Next", "13 c.Next Coach.Next", "2 c.Next Coach.Next", "4 c.Next Player.Next"]);
  });

  it("the receiver's name, one line, and a name the literal declares again", async () => {
    expect(await callsOn(`func (c *Coach) Train(use func(func(c *Player) error)) {
	use(func(c *Player) error { return c.Run() })
	c.Run()
}

func Again(use func(func(c *kit.Ctx) error)) {
	use(func(c *kit.Ctx) error {
		c := NewPlayer()
		return c.Next()
	})
}

func Same(c *Coach, use func(func(c *Coach))) {
	use(func(c *Coach) {
		c.Next()
	})
}
`)).toEqual(["15 c.Next Coach.Next", "2 c.Run Player.Run", "3 c.Run Coach.Run", "9 c.Next Player.Next"]);
  });
});
