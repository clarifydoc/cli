/**
 * What a struct gets from the structs it embeds (Go promotion): the nearest level that has the name decides, and structs
 * that embed each other through pointers are each asked once, so a name none of them has ends the lookup, not the run.
 */
import { describe, expect, it } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";

/** Scans `files` and gives the calls `run` makes, each with its target. */
async function calls(files: Record<string, string>): Promise<string[]> {
  const { summary, done } = await scanFiles({ "go.mod": "module example.com/league\n\ngo 1.22\n", ...files });
  await done();
  return summary.symbolLinks.filter((l) => l.sourceSymbol === "run").map((l) => `${l.callName} -> ${l.targetSymbol}`).sort();
}

/** One package: the type lines, an unrelated type that has every name asked for, and the calls. */
const league = (types: string, body: string) => ({
  "league/league.go": `package league

${types}

type Garage struct {
	Lift *Crane
}
type Bay struct{}
type Crane struct{}

func (g *Garage) Missing() {}
func (g *Garage) Save() {}
func (b *Bay) Raise() {}
func (c *Crane) Raise() {}

${body}
`,
});

describe("Go structs that embed each other", () => {
  it("ends the lookup of a method neither has", async () => {
    const files = league(
      "type Club struct {\n\t*Player\n}\ntype Player struct {\n\t*Club\n}\nfunc (p *Player) Train() {}",
      "func run(c *Club) {\n\tc.Missing()\n\tc.Train()\n}",
    );
    expect(await calls(files)).toEqual(["c.Train -> Player.Train"]);
  });

  it("ends the lookup of a field neither has", async () => {
    const files = league(
      "type Club struct {\n\t*Player\n}\ntype Player struct {\n\t*Club\n\t*Referee\n}\ntype Referee struct {\n\t*Player\n}",
      "func run(c *Club, g *Garage) {\n\tc.Lift.Raise()\n\tg.Lift.Raise()\n}",
    );
    expect(await calls(files)).toEqual(["g.Lift.Raise -> Crane.Raise"]);
  });

  it("ends in a struct that embeds itself, and in type parameters", async () => {
    const files = league(
      "type Club[T any] struct {\n\t*Club[T]\n\t*Player[T]\n}\ntype Player[T any] struct {\n\t*Club[T]\n\tLift *Bay\n}",
      "func run(c *Club[int]) {\n\tc.Missing()\n\tc.Lift.Raise()\n}",
    );
    expect(await calls(files)).toEqual(["c.Lift.Raise -> Bay.Raise"]);
  });

  it("finds the member of the ring that has the name, from each of the three", async () => {
    const files = league(
      "type Club struct {\n\t*Player\n}\ntype Player struct {\n\t*Referee\n}\ntype Referee struct {\n\t*Club\n\tLift *Bay\n}\nfunc (r *Referee) Save() {}",
      "func run(c *Club, p *Player, r *Referee) {\n\tc.Save()\n\tp.Save()\n\tr.Save()\n\tc.Lift.Raise()\n\tp.Lift.Raise()\n\tc.Missing()\n}",
    );
    expect(await calls(files)).toEqual([
      "c.Lift.Raise -> Bay.Raise", "c.Save -> Referee.Save", "p.Lift.Raise -> Bay.Raise", "p.Save -> Referee.Save", "r.Save -> Referee.Save",
    ]);
  });

  it("does so where the ring is declared over a package and used from another", async () => {
    const files = {
      "club/club.go": "package club\n\ntype Club struct {\n\t*Player\n\tLift *Bay\n}\ntype Bay struct{}\n\nfunc (b *Bay) Raise() {}\n",
      "club/player.go": "package club\n\ntype Player struct {\n\t*Club\n}\ntype Garage struct{}\n\nfunc (g *Garage) Missing() {}\n",
      "club/save.go": "package club\n\nfunc (c *Club) Save() {}\n",
      "coach/coach.go": 'package coach\n\nimport "example.com/league/club"\n\ntype Coach struct {\n\t*club.Player\n}\n\nfunc run(c *Coach) {\n\tc.Save()\n\tc.Lift.Raise()\n\tc.Missing()\n}\n',
    };
    expect(await calls(files)).toEqual(["c.Lift.Raise -> Bay.Raise", "c.Save -> Club.Save"]);
  });

  it("asks each struct once where many embed one another", async () => {
    const names = Array.from({ length: 12 }, (_, i) => `Club${i}`);
    const types = names.map((n) => `type ${n} struct {\n${names.filter((o) => o !== n).map((o) => `\t*${o}`).join("\n")}\n}`).join("\n");
    expect(await calls(league(types, "func run(c *Club0, g *Garage) {\n\tc.Missing()\n\tc.Lift.Raise()\n\tg.Missing()\n}"))).toEqual(["g.Missing -> Garage.Missing"]);
  });
});

describe("the level a promoted name comes from", () => {
  it("takes the nearest one's method and field", async () => {
    const files = league(
      "type Club struct {\n\t*Player\n\t*Referee\n}\ntype Player struct {\n\t*Base\n}\ntype Referee struct {\n\tLift *Crane\n}\ntype Base struct {\n\tLift *Bay\n}\nfunc (b *Base) Save() {}\nfunc (r *Referee) Save() {}",
      "func run(c *Club) {\n\tc.Save()\n\tc.Lift.Raise()\n}",
    );
    expect(await calls(files)).toEqual(["c.Lift.Raise -> Crane.Raise", "c.Save -> Referee.Save"]);
  });

  it("refuses two at one level, and takes one type reached twice", async () => {
    const tie = league(
      "type Club struct {\n\t*Player\n\t*Referee\n}\ntype Player struct {\n\tLift *Bay\n}\ntype Referee struct {\n\tLift *Crane\n}\nfunc (p *Player) Save() {}\nfunc (r *Referee) Save() {}",
      "func run(c *Club, p *Player) {\n\tc.Save()\n\tc.Lift.Raise()\n\tp.Save()\n}",
    );
    expect(await calls(tie)).toEqual(["p.Save -> Player.Save"]);
    const twice = league(
      "type Club struct {\n\t*Player\n\t*Referee\n}\ntype Player struct {\n\t*Base\n}\ntype Referee struct {\n\t*Base\n}\ntype Base struct {\n\tLift *Bay\n}\nfunc (b *Base) Save() {}",
      "func run(c *Club) {\n\tc.Save()\n\tc.Lift.Raise()\n}",
    );
    expect(await calls(twice)).toEqual(["c.Lift.Raise -> Bay.Raise", "c.Save -> Base.Save"]);
  });

  it("takes an embedded interface's method, its own embeddings included, before a deeper struct's", async () => {
    const files = league(
      "type Reader interface {\n\tSave()\n}\ntype Store interface {\n\tReader\n}\ntype Club struct {\n\tStore\n\t*Player\n}\ntype Player struct {\n\t*Base\n}\ntype Base struct{}\nfunc (b *Base) Save() {}",
      "func run(c *Club) {\n\tc.Save()\n}",
    );
    expect(await calls(files)).toEqual(["c.Save -> Reader.Save"]);
  });

  it("goes no deeper where a nearer interface gets the method from two it embeds", async () => {
    const files = league(
      "type Reader interface {\n\tClose()\n}\ntype Writer interface {\n\tClose()\n\tWrite()\n}\ntype Store interface {\n\tReader\n\tWriter\n}\ntype Club struct {\n\tStore\n\t*Player\n}\ntype Player struct {\n\t*Base\n}\ntype Base struct{}\nfunc (b *Base) Close() {}",
      "func run(c *Club) {\n\tc.Close()\n\tc.Write()\n}",
    );
    expect(await calls(files)).toEqual(["c.Write -> Writer.Write"]);
  });

  it("stops at a field of the name, the struct's own or a nearer one", async () => {
    const files = league(
      "type Whistle func()\ntype Club struct {\n\t*Base\n\tSave Whistle\n}\ntype Coach struct {\n\t*Player\n\t*Referee\n}\ntype Player struct {\n\tSave Whistle\n}\ntype Referee struct {\n\t*Base\n}\ntype Base struct{}\nfunc (b *Base) Save() {}",
      "func run(c *Club, o *Coach, r *Referee) {\n\tc.Save()\n\to.Save()\n\tr.Save()\n}",
    );
    expect(await calls(files)).toEqual(["r.Save -> Base.Save"]);
  });

  it("passes over an unexported name of another package, a field or a method", async () => {
    const files = {
      "squad/squad.go": "package squad\n\ntype Player struct {\n\tlift *Crane\n\tsave bool\n\tLift *Crane\n}\ntype Crane struct{}\n\nfunc (c *Crane) Raise() {}\nfunc (p *Player) train() {}\nfunc (p *Player) Train() {}\n",
      "league/league.go": `package league

import "example.com/league/squad"

type Club struct {
	*squad.Player
	*Coach
}
type Coach struct {
	*Base
}
type Base struct {
	lift *Bay
	Lift *Bay
}
type Bay struct{}

func (b *Bay) Raise() {}
func (b *Base) save() {}
func (b *Base) train() {}
func (b *Base) Train() {}

func run(c *Club) {
	c.lift.Raise()
	c.save()
	c.train()
	c.Lift.Raise()
	c.Train()
}
`,
    };
    expect(await calls(files)).toEqual([
      "c.Lift.Raise -> Crane.Raise", "c.Train -> Player.Train", "c.lift.Raise -> Bay.Raise", "c.save -> Base.save", "c.train -> Base.train",
    ]);
  });

  it("does so for an embedded interface, and for the ones it embeds", async () => {
    const files = {
      "squad/squad.go": "package squad\n\ntype Reader interface {\n\tsave()\n\tBlow()\n}\n",
      "league/league.go": `package league

import "example.com/league/squad"

type Writer interface {
	save()
}
type Store interface {
	squad.Reader
	Writer
	Close()
}
type Club struct {
	squad.Reader
	*Player
}
type Player struct {
	*Base
}
type Base struct{}

func (b *Base) save() {}

func run(c *Club, s Store) {
	c.save()
	c.Blow()
	s.save()
}
`,
    };
    expect(await calls(files)).toEqual(["c.Blow -> Reader.Blow", "c.save -> Base.save", "s.save -> Writer.save"]);
  });

  it("goes no deeper where a nearer struct, or the struct itself, has the method in one file per platform", async () => {
    const files = {
      ...league(
        "type Club struct {\n\t*Player\n}\ntype Player struct {\n\t*Base\n}\ntype Base struct{}\nfunc (b *Base) Save() {}\nfunc (b *Base) Train() {}",
        "func run(c *Club, p *Player) {\n\tc.Save()\n\tp.Save()\n\tc.Train()\n}",
      ),
      "league/save_linux.go": "package league\n\nfunc (p *Player) Save() {}\n",
      "league/save_windows.go": "package league\n\nfunc (p *Player) Save() {}\n",
    };
    expect(await calls(files)).toEqual(["c.Train -> Base.Train"]);
  });
});
