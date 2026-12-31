import { beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { readWithParser } from "../../../core/file-analyzer.js";
import { ensureLanguagesLoaded } from "../../registry.js";
import { readGo } from "./antlr.js";
import { GO_READER_VERSION, readGoTreeSitter } from "./tree-sitter.js";

beforeAll(async () => {
  await ensureLanguagesLoaded(["go"]);
});

// The forms where tree-sitter-go's tree and the ANTLR grammar's differ, each read as the ANTLR reader reads it.
const SHAPES: Record<string, string> = {
  // `lookup[k](x)` and `c.rules[k](x)` are a conversion of a generic type to tree-sitter, index-then-call to ANTLR.
  indexedCall: `package league

func (c *Club) Award(k string, p Player) {
	lookup[k](p)
	c.rules[k](p)
	cache.New[string, Player](64)
}
`,
  // `*registry.Get[*Player](ctx)` reads as a conversion to a pointer type; ANTLR reads a call under a dereference.
  pointerConversion: `package league

func Sign(ctx Context) {
	player := *registry.Get[*Player](ctx)
	squad := *NewSquadWithCapacity[string, Player](ctx.Size())
	_ = (*Club)(nil)
	keep(player, squad)
}
`,
  // `(*[unsafe.Sizeof(p)]byte)(…)` is a conversion; `(*Club)(nil)` the same; `(c.Kick)(3)` a call in parentheses.
  parenthesizedType: `package league

import "unsafe"

func Bytes(p Player, c *Club) []byte {
	raw := (*[unsafe.Sizeof(p)]byte)(unsafe.Pointer(&p))
	(c.Kick)(3)
	return raw[:]
}
`,
  // A long parameter list whose first name tree-sitter reads as a type-only parameter: every name is still a
  // parameter, so \`coach.Sign\` handed to a call is a method value of one (real-repo FP).
  longParameters: `package league

func Open(coach, captain, keeper, striker, winger, defender, midfielder, scout, physio, kitman string) {
	scout.Report(kitman)
	notify(coach.Sign)
	db.Open(captain)
}
`,
  // \`make\` and \`new\` take a type first; a method value handed to a call is recorded as passed.
  makeAndPassed: `package league

type Referee struct{ log *Log }

func (r *Referee) Whistle(m *Match) {
	cards := make(map[string]Card, m.Size())
	go m.Notify(r.Announce)
	defer r.log.Flush()
	register(r.Book, cards)
}

var kickoff = func(m *Match) { m.Start() }
`,
  // `new` takes a value too since Go 1.26; what reads as a type stays one.
  newOfValue: `package league

func Draw(h *Handler, seats int, clubs []Club) {
	h.Play(new(h.repo.LoadMatch(7)))
	h.Seat(new(seats), new(3), new("home"), new(seats*2), new(!open), new(true))
	h.Host(new(Seats(3)), new(clubs[0]), new(&Club{Name: town.Name()}), new([]int{first(clubs)}))
	h.Later(new(func() int { return h.Count() }()))
	keep(new(Club), new(store.Club), new([]Club), new(map[string]Club), new(*Club), new(Box[Club]), new(func(int) string), new(struct{ A int }))
}
`,
  // A method takes type parameters of its own. A function literal whose result is a generic type starts with the same words.
  genericMethod: `package league

func (c *Club) Pick[T any, S ~[]T](from S) T { return c.first(from) }

func (b *Box[E]) Turn[R any](to func(E) R) (R, error) {
	pair := func(c Club) Pair[int, string] { return c.Pair() }
	b.Turn[Shirt](nil)
	return to(b.held), pair
}
`,
  // Function values that flow through locals, fields and returns.
  valueFlow: `package league

type Coach struct{ onGoal func(int) }

func (c *Coach) Train(score func(int)) func(int) {
	cheer := score
	c.onGoal = cheer
	run(cheer)
	return c.onGoal
}
`,
};

describe("Go through tree-sitter (WebAssembly)", () => {
  for (const [name, source] of Object.entries(SHAPES)) {
    it(`reads ${name} as the ANTLR reader does`, () => {
      const parsed = readGoTreeSitter(source);
      expect(parsed.syntaxErrors).toBe(0);
      expect(parsed).toEqual(readGo(source));
    });
  }

  it("binds every name of a long parameter list", () => {
    const open = readGoTreeSitter(SHAPES.longParameters!).functions[0]!;
    expect(open.calls.filter((c) => c.passed).map((c) => c.name)).toEqual(["coach.Sign"]);
  });

  it("reports a syntax error for a form the grammar does not parse: the patterns read the file, or ANTLR where it is switched on", async () => {
    // A `switch` with an empty statement before the `;`: tree-sitter-go 0.25 parses none.
    const source = `package league

func (c *Club) Sign(h *Handler, player Player) {
	switch ; {
	case player.Ready:
		h.Play(player)
	}
}
`;
    expect(readGoTreeSitter(source).syntaxErrors).toBeGreaterThan(0);
    expect(await readWithParser("go", source, "league/draw.go")).toEqual({ frontEnd: { parser: "tree-sitter", grammar: "go", fallback: "syntax-errors", syntaxErrors: 1 } });
    vi.stubEnv("CLARIFYDOC_FEATURES", "antlr:go");
    const read = await readWithParser("go", source, "league/draw.go");
    vi.unstubAllEnvs();
    expect(read).toEqual({ parsed: readGo(source), frontEnd: { parser: "antlr", grammar: "go" } });
  });

  it("reads a file it parses with tree-sitter, and one without a final newline", async () => {
    const source = "package league\n\nfunc Win(c *Club) { c.Celebrate() }";
    const read = await readWithParser("go", source, "league/win.go");
    expect(read?.frontEnd).toEqual({ parser: "tree-sitter", grammar: "go" });
    expect(read?.parsed?.functions.map((f) => [f.name, f.calls.map((c) => c.name)])).toEqual([["Win", ["c.Celebrate"]]]);
    expect(readGo(source).syntaxErrors).toBeGreaterThan(0);
    // The ANTLR grammar wants the newline; the reading is the one it gives the file with one.
    expect(readGoTreeSitter(source)).toEqual(readGo(`${source}\n`));
  });

  it("loads a module built from this version of the crate", () => {
    const crate = readFileSync(new URL("../../../../native/go-reader/src/lib.rs", import.meta.url), "utf8");
    expect(crate).toContain(`pub const READER_VERSION: u32 = ${GO_READER_VERSION};`);
    expect(readGoTreeSitter("package league\n").syntaxErrors).toBe(0);
  });
});
