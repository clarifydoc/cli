import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { analyzeEach, scanFiles, type Scan } from "../../../core/scan-testkit.js";
import type { FunctionInfo } from "../../../types/analysis.js";
import { goFuncVarParams } from "./func-vars.js";
import { goFunctions } from "./path-arg-calls.js";
import { goMethodSpecLists, goSignature } from "./signature.js";

const read = (source: string, name?: string) => goSignature(source.split("\n"), 0, name);

describe("a Go signature", () => {
  it("is read past the line it starts on, results over lines included", () => {
    const s = read("func Load(\n\tname string, // the club's\n\tseason int,\n) (\n\tclub *Club,\n\terr error,\n) {\n\treturn nil, nil\n}")!;
    expect(s.params).toEqual(["name string", "season int"]);
    expect(s.results).toEqual(["*Club", "error"]);
    expect(s.endLine).toBe(6);
  });

  it("reads a list of any length whole", () => {
    const names = Array.from({ length: 30 }, (_, k) => `shirt${k}`);
    const s = read(`func Line(\n${names.map((n) => `\t${n} int,`).join("\n")}\n) *Squad {`)!;
    expect(s.params).toEqual(names.map((n) => `${n} int`));
    expect(s.results).toEqual(["*Squad"]);
  });

  it("takes the arrow of a channel for no bracket", () => {
    expect(read("func Watch(ch <-chan []byte, out chan<- *Goal, wait time.Duration) <-chan *Goal {")).toMatchObject({
      params: ["ch <-chan []byte", "out chan<- *Goal", "wait time.Duration"],
      results: ["<-chan *Goal"],
    });
  });

  it("matches the brackets of type parameters", () => {
    expect(read("func First[S ~[]E, E any](list S, at int) E {")).toMatchObject({ typeParams: "S ~[]E, E any", params: ["list S", "at int"], results: ["E"] });
    expect(read("func Join[T string | []byte](\n\ta T,\n\tb T,\n) T {")).toMatchObject({ params: ["a T", "b T"], results: ["T"] });
    expect(read("func Each[F func(a []int) error](fn F) (int, error) {")).toMatchObject({ params: ["fn F"], results: ["int", "error"] });
    expect(read("func Sum[\n\tT interface{ ~int | ~string },\n](a T) T {")).toMatchObject({ params: ["a T"], results: ["T"], endLine: 2 });
  });

  it("leaves comments out and keeps what only looks like one", () => {
    expect(read("func Sign(name string, /* the shirt, (old) */ shirt int) *Player {")).toMatchObject({ params: ["name string", "shirt int"], results: ["*Player"] });
    expect(read("func Sign(\n\t/* two\n\tlines ) */\n\tname string, // a ) here\n) *Player {")).toMatchObject({ params: ["name string"], results: ["*Player"], endLine: 4 });
    expect(read('func Get(in *struct {\n\tID int `path:"club" doc:"see https://example.com/a, b"`\n}) error {')!.params).toEqual(['in *struct { ID int `path:"club" doc:"see https://example.com/a, b"` }']);
  });

  it("keeps a function parameter's own result apart, and a type's brace from the body's", () => {
    expect(read("func Each(cb func(a int) error, n int) *Club {")).toMatchObject({ params: ["cb func(a int) error", "n int"], results: ["*Club"] });
    expect(read("func Any() map[string]interface{} {")!.results).toEqual(["map[string]interface{}"]);
    expect(read("func Kick() struct{ At int } { return x }")!.results).toEqual(["struct{ At int }"]);
    expect(read("func Kick() {")!.results).toEqual([]);
    expect(read("func Asm(a int) int\nfunc Next() *Club {")!.results).toEqual(["int"]);
  });

  it("names the method, not its receiver, and the second function of a line", () => {
    expect(read("func (s *Squad[Car]) Add(c Car) error {")).toMatchObject({ name: "Add", method: true, params: ["c Car"], results: ["error"] });
    expect(read("func Home() *Club { return a }; func Away(n int) *Car { return b }", "Away")).toMatchObject({ params: ["n int"], results: ["*Car"] });
    expect(read("func Ω(actual any) Assertion {")).toMatchObject({ name: "Ω", params: ["actual any"], results: ["Assertion"] });
  });

  it("gives a body's calls the parameters they pass on, where the results take lines of their own", async () => {
    const source = "package store\n\nfunc Find(\n\tid string,\n) (\n\tclub *Club,\n\terr error,\n) {\n\treturn load(id), nil\n}\n\nfunc Next() {}\n";
    expect(goFunctions(source.split("\n")).map((f) => [f.start, f.end])).toEqual([[2, 9], [11, 11]]);
    const [file] = await analyzeEach({ "store.go": source }, { language: "go" });
    expect(file!.functions[0]!.calls.find((c) => c.name === "load")!.argOrigins).toEqual([{ index: 0, origin: { kind: "param", name: "id", index: 0 } }]);
  });

  it("states nothing for a list that never closes, and reads no other declaration for it", () => {
    expect(read("func Broken(a int,\n\tb string\n\nfunc Load(c int) *Club {\n}")).toBeNull();
    expect(read("var x = 1")).toBeNull();
  });

  it("is the same for a function variable and an interface's method", () => {
    const lines = "var watch = func(\n\tch <-chan int,\n\t/* seconds */ wait int,\n) error {".split("\n");
    expect(goFuncVarParams(lines, 0, "watch")).toEqual(["ch <-chan int", "wait int"]);
    expect(goMethodSpecLists("Find(name string, /* the shirt */ shirt int) (*Player, error)")).toEqual({ params: ["name string", "shirt int"], results: ["*Player", "error"], paramText: expect.any(String) });
  });

  it("keeps the place of a blank parameter, which an argument's origin counts", () => {
    expect(goFunctions(["func (s *Store) Find(_ context.Context, id string) error {", "}"])[0]!.params).toEqual(["_", "id"]);
  });
});

const files: Record<string, string> = {
  "go.mod": "module example.com/league\n\ngo 1.22\n",
  "club/club.go": `package club

type Club struct{ name string }

func (c *Club) Play() {}

type Car struct{ plate string }

func (c *Car) Play() {}

type Finder interface {
	Find(name string, /* the shirt */ shirt int) (*Club, error)
	Watch(<-chan int, func(a int) error) *Car
}

func Load(
	name string,
	season int,
) (*Club, error) {
	return &Club{name}, nil
}

func Watch(ch <-chan []byte, wait time.Duration) *Club { return nil }

func First[S ~[]E, E any](list S, at int) E { return list[at] }

func Sign(name string, /* the shirt */ shirt int) *Club { return nil }

func Long(
	a, b string,
	c string,
	d string,
	e string,
	f string,
	g string,
	h string,
	i string,
	j string,
	k string,
	l string,
	m string,
	garage *Car,
) *Club {
	garage.Play()
	return nil
}

func Each(cb func(a int) error) *Club { return nil }

func Home() []*Club { return nil }; func Away(n int) *Car { return nil }
`,
  "shop/shop.go": `package shop

type Item struct{ name string }

func (i *Item) Play() {}

type Player struct{ name string }

func (p *Player) Play() {}
`,
  "kit/kit.go": `package kit

import (
	"example.com/league/shop"
	"github.com/other/remote"
)

func First[S ~[]Item, Item any](list S, at int) Item { return list[at] }

func Lead[A, B []Item, Item any](home A, away B) Item { return home[0] }

func Top[M interface{ ~map[int]Item }, Item any](
	byShirt M,
) (*Item, error) {
	return nil, nil
}

func Keep[S ~[]Item, Item any](list S, keep func(Item) bool) S { return list }

func Decode[Item any](
	raw []byte,
	strict bool,
) (*Item, error) {
	return nil, nil
}

func Near(players []*shop.Player) {
	x := First(players, 0)
	x.Play()
	for _, y := range Keep(players, nil) {
		y.Play()
	}
}

func NearFar(players []*remote.Player) {
	x := First(players, 0)
	x.Play()
}

type Squad[Item any] struct{ items []Item }

func (s *Squad[Item]) Captain() Item { return s.items[0] }

type Bench[Item any] interface {
	Next() (Item, error)
}
`,
  "match/generic.go": `package match

import (
	"example.com/league/kit"
	"example.com/league/shop"
	"github.com/other/remote"
)

func PlayFirst(players []*shop.Player) {
	x := kit.First(players, 0)
	x.Play()
}

func PlayLead(home []*shop.Player, away []*shop.Player) {
	x := kit.Lead(home, away)
	x.Play()
}

func PlayTop(byShirt map[int]*shop.Player) {
	x, _ := kit.Top(byShirt)
	x.Play()
}

func PlayKept(players []*shop.Player) {
	for _, x := range kit.Keep(players, nil) {
		x.Play()
	}
}

func PlayDecoded() {
	x, _ := kit.Decode[shop.Player](nil, true)
	x.Play()
}

func FarFirst(players []*remote.Player) {
	x := kit.First(players, 0)
	x.Play()
}

func FarDecoded() {
	x, _ := kit.Decode[remote.Player](nil, true)
	x.Play()
}

func FarCaptain(squad *kit.Squad[*remote.Player]) {
	x := squad.Captain()
	x.Play()
}

func FarNext(bench kit.Bench[*remote.Player]) {
	x, _ := bench.Next()
	x.Play()
}
`,
  "match/match.go": `package match

import "example.com/league/club"

func Kickoff() {
	d, _ := club.Load("a", 1)
	d.Play()
}

func Rerun() {
	d := club.Long("a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l", "m", nil)
	d.Play()
}
`,
};

/** The patterns alone, which read one function per line and no call that writes its type arguments. */
const PATTERNS = "no-tree-sitter:go,no-antlr:go";

describe.each([
  ["tree-sitter", undefined],
  ["ANTLR", "no-tree-sitter:go"],
  ["regex", PATTERNS],
])("Go signatures with the %s front end", (_name, features) => {
  const before = process.env.CLARIFYDOC_FEATURES;
  let scan: Scan;
  let shape: (name: string) => [string, string | null];
  let declared: (name: string) => string | undefined;
  beforeAll(async () => {
    if (features) process.env.CLARIFYDOC_FEATURES = features;
    else delete process.env.CLARIFYDOC_FEATURES;
    scan = await scanFiles(files);
    const [file] = await analyzeEach({ "club.go": files["club/club.go"]! }, { language: "go" });
    const all: FunctionInfo[] = [...file!.functions, ...file!.classes.filter((c) => c.kind === "interface").flatMap((c) => c.methods.map((m) => ({ ...m, name: `${c.name}.${m.name}` })))];
    declared = (name) => all.find((f) => f.name === name)!.declaredReturnType;
    shape = (name) => {
      const fn = all.find((f) => f.name === name)!;
      return [fn.params.map((p) => `${p.name}:${p.type}`).join(" "), fn.returnType];
    };
  });
  afterAll(async () => {
    if (before === undefined) delete process.env.CLARIFYDOC_FEATURES;
    else process.env.CLARIFYDOC_FEATURES = before;
    await scan.done();
  });

  it("states the parameters and results of the source", () => {
    expect(shape("Load")).toEqual(["name:string season:int", "Club"]);
    expect(shape("Watch")).toEqual(["ch:byte wait:time.Duration", "Club"]);
    expect(shape("First")).toEqual(["list:S at:int", "E"]);
    expect(shape("Sign")).toEqual(["name:string shirt:int", "Club"]);
    expect(shape("Long")[0].split(" ")).toHaveLength(14);
    expect(shape("Long")[0]).toMatch(/^a:string b:string .* garage:Car$/);
    expect(shape("Long")[1]).toBe("Club");
    expect(shape("Home")).toEqual(["", "Club"]);
    if (features !== PATTERNS) {
      expect(shape("Away")).toEqual(["n:int", "Car"]);
      expect(declared("Away")).toBeUndefined();
    }
    expect(declared("Home")).toBe("[]*Club");
    expect(shape("Each")).toEqual([expect.stringMatching(/^cb:/), "Club"]);
    expect(shape("Finder.Find")).toEqual(["name:string shirt:int", "Club"]);
    expect(shape("Finder.Watch")).toEqual([expect.stringMatching(/^_:int _:/), "Car"]);
  });

  const targets = (from: string) => (scan.summary.symbolLinks ?? []).filter((l) => l.sourceSymbol === from && /Play$/.test(l.callName ?? "")).map((l) => l.targetSymbol);

  it("links a call on the result to its type's method, not a namesake", () => {
    expect(targets("Kickoff")).toEqual(["Club.Play"]);
    expect(targets("Rerun")).toEqual(["Club.Play"]);
    expect(targets("Long")).toEqual(["Car.Play"]);
  });

  it("binds a type parameter through the constraint of another", () => {
    expect(targets("PlayFirst")).toEqual(["Player.Play"]);
    expect(targets("Near")).toEqual(["Player.Play", "Player.Play"]);
    expect(targets("PlayLead")).toEqual(["Player.Play"]);
    expect(targets("PlayTop")).toEqual(["Player.Play"]);
    expect(targets("PlayKept")).toEqual(["Player.Play"]);
    if (features !== PATTERNS) expect(targets("PlayDecoded")).toEqual(["Player.Play"]);
  });

  it("takes a type parameter nothing of the project binds for no class of its name", () => {
    expect(targets("FarFirst")).toEqual([]);
    expect(targets("NearFar")).toEqual([]);
    expect(targets("FarDecoded")).toEqual([]);
    expect(targets("FarCaptain")).toEqual([]);
    expect(targets("FarNext")).toEqual([]);
  });
});
