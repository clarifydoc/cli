/** A method with type parameters of its own (`func (c *Club) Pick[T any](from []T) T`): read whole, and what it calls and who calls it linked. */
import { beforeAll, describe, expect, it } from "vitest";
import { readWithParser } from "../../../core/file-analyzer.js";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import { ensureLanguagesLoaded } from "../../registry.js";

beforeAll(async () => {
  await ensureLanguagesLoaded(["go"]);
});

const CLUB = `package league

type Club struct{ shirts []Shirt }

type Box[E any] struct{ held E }

func (c *Club) Pick[T any](from []T) T {
	c.warm()
	return from[0]
}

func (c *Club) warm() {}

func (b *Box[E]) Turn[R any](to []R) R { return to[0] }

func (b *Box[E]) Both[R any](to []R) (E, R) { return b.held, to[0] }

func (c *Club) Field(box *Box[Shirt]) {
	c.Pick[Shirt](c.shirts)
	c.Pick(c.shirts)
	box.Turn(c.shirts)
}
`;

// Methods of the same names on types that nothing in the club holds.
const GARAGE = `package league

type Garage struct{}

func (g *Garage) Pick(from []string) string { return from[0] }
func (g *Garage) Turn() {}
func (g *Garage) warm() {}
`;

const read = async (source: string, file: string) => {
  const parser = await readWithParser("go", source, file);
  expect(parser?.frontEnd).toEqual({ parser: "tree-sitter", grammar: "go" });
  return extractWithRegex(source, file, "go", undefined, parser!.parsed);
};

describe("Go methods with type parameters of their own", () => {
  it("states the method's own type parameters beside its receiver's", async () => {
    const { classes } = await read(CLUB, "league/club.go");
    const method = (type: string, name: string) => classes.find((c) => c.name === type)!.methods.find((m) => m.name === name)!;
    expect(method("Club", "Pick")).toMatchObject({ generic: { typeParams: ["T"], params: ["[]T"] }, declaredReturnType: "T", pointerReceiver: true });
    expect(method("Club", "Pick").typeParameterNames).toBeUndefined();
    expect(method("Box", "Turn")).toMatchObject({ generic: { typeParams: ["R"], params: ["[]R"] }, typeParameterNames: ["E", "R"], declaredReturnType: "R" });
    expect(method("Box", "Both").declaredReturnType).toBe("E");
    expect(method("Club", "warm").generic).toBeUndefined();
  });

  it("links the calls to one and inside one, never to a namesake", async () => {
    const links = buildSymbolLinks([await read(CLUB, "league/club.go"), await read(GARAGE, "league/garage.go")]);
    const calls = links.filter((l) => l.relation === "calls").map((l) => `${l.sourceSymbol} → ${l.targetFile} ${l.targetSymbol}`);
    expect(calls.sort()).toEqual(["Club.Field → league/club.go Box.Turn", "Club.Field → league/club.go Club.Pick", "Club.Pick → league/club.go Club.warm"]);
  });
});
