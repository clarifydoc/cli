import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

// scripts/lib/type-model.mjs is plain JavaScript a script runs; a variable path keeps tsc out of it.
const path = "../../scripts/lib/type-model.mjs";
type Type = { kind: string; [more: string]: unknown };
const model = (await import(/* @vite-ignore */ path)) as {
  readTypes: (roots: Array<{ name: string; file: string; type: string }>, options: { root: string }) => Promise<{ types: Record<string, Type>; table: Record<string, Type>; unread: Map<string, string> }>;
  misfits: (value: unknown, type: Type, table: Record<string, Type>) => Map<string, string>;
};

const root = mkdtempSync(join(tmpdir(), "type-model-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
writeFileSync(
  join(root, "match.ts"),
  `type Side = "home" | "away";
export interface Match {
  side: Side;
  kickOff: string | null;
  result: \`won:\${string}\` | "draw";
  half?: 1 | 2 | -1;
  extra: true | "golden";
  goal?: { minute: number; by?: string } | { own: true };
  card: [player: string, minute?: number, ...reasons: string[]];
  bench: Record<string, Player>;
  only: Extract<Side | "none", "home" | "none">;
  rest: Exclude<Side, "home">;
  same: Match["side"];
  captain: Omit<Player, "age"> & { since: number };
  loan?: Partial<Pick<Player, "age">>;
}
interface Player { name: string; age: number }
export interface Broken { score: Side extends string ? 1 : 2 }
`,
);
const readMatch = () => model.readTypes([{ name: "match", file: "match.ts", type: "Match" }], { root });
const literals = (name: string, ...values: unknown[]) => ({ kind: "union", name, members: values.map((value) => ({ kind: "literal", value })) });

describe("readTypes", () => {
  it("keeps literals, null, optional marks and tuple places apart", async () => {
    const { types, table, unread } = await readMatch();
    expect([...unread]).toEqual([]);
    const { fields } = table[types["match"]!["name"] as string] as unknown as { fields: Record<string, { type: Type; optional: boolean }> };
    expect(table["match.ts#Side"]).toEqual(literals("Side", "home", "away"));
    expect(fields["kickOff"]!.type).toEqual({ kind: "union", name: "Match.kickOff", members: [{ kind: "string" }, { kind: "null" }] });
    expect(fields["result"]!.type).toEqual({ kind: "union", name: "Match.result", members: [{ kind: "template", text: "won:${string}" }, { kind: "literal", value: "draw" }] });
    expect(fields["half"]).toEqual({ type: literals("Match.half", 1, 2, -1), optional: true, of: "Match.half" });
    expect(fields["extra"]).toEqual({ type: literals("Match.extra", true, "golden"), optional: false, of: "Match.extra" });
    expect((fields["card"]!.type["items"] as Array<Record<string, unknown>>).map(({ label, optional, rest }) => ({ label, optional, rest }))).toEqual([
      { label: "player", optional: false, rest: false },
      { label: "minute", optional: true, rest: false },
      { label: "reasons", optional: false, rest: true },
    ]);
    expect(fields["only"]!.type).toEqual(literals("Match.only", "home", "none"));
    expect(fields["rest"]!.type).toEqual({ kind: "literal", value: "away" });
  });

  it("calls an object with no name of its own after its owner and field, each at its place", async () => {
    const { types, table } = await readMatch();
    const { fields } = table[types["match"]!["name"] as string] as unknown as { fields: Record<string, { type: Type }> };
    const goals = (fields["goal"]!.type["members"] as Type[]).map((t) => [t["name"], t["at"]]);
    expect(goals).toEqual([
      ["Match.goal", "match.ts:8:10"],
      ["Match.goal", "match.ts:8:44"],
    ]);
    expect(fields["captain"]!.type["name"]).toBe("Match.captain");
  });

  it("says where each field of a type made from another is declared", async () => {
    const { types, table } = await readMatch();
    const { fields } = table[types["match"]!["name"] as string] as unknown as { fields: Record<string, { type: Type }> };
    const declared = (field: string) => Object.entries(fields[field]!.type["fields"] as Record<string, { of: string }>).map(([name, { of }]) => [name, of]);
    expect(declared("captain")).toEqual([
      ["name", "Player.name"],
      ["since", "Match.captain.since"],
    ]);
    expect(declared("loan")).toEqual([["age", "Player.age"]]);
  });

  it("names a construct it cannot read", async () => {
    const { unread } = await model.readTypes([{ name: "broken", file: "match.ts", type: "Broken" }], { root });
    expect([...unread]).toEqual([["match.ts:18", "a conditional type"]]);
  });
});

describe("misfits", () => {
  const good = {
    side: "home",
    kickOff: null,
    result: "won:late",
    extra: true,
    goal: { own: true },
    card: ["Ada", 12, "foul", "dissent"],
    bench: { "Grace": { name: "Grace", age: 20 } },
    only: "none",
    rest: "away",
    same: "away",
    captain: { name: "Ada", since: 2020 },
  };
  const of = async (value: unknown) => {
    const { types, table } = await readMatch();
    return Object.fromEntries(model.misfits(value, types["match"]!, table));
  };

  it("finds nothing in a value its type describes", async () => {
    expect(await of(good)).toEqual({});
  });

  it("names each field that holds something else", async () => {
    const odd = { ...good, side: "left", kickOff: 3, result: "won", half: 3, goal: { minute: "late" }, bench: { Grace: { name: "Grace", age: null } }, referee: "Lin", card: [7] };
    expect(await of(odd)).toEqual({
      side: 'string "left", where the type says "home" | "away"',
      kickOff: "number 3, where the type says string | null",
      result: 'string "won", where the type says template | "draw"',
      half: "number 3, where the type says 1 | 2 | -1",
      "goal.minute": 'string "late", where the type says number',
      "bench{}.age": "null, where the type says number",
      "card[0]": "number 7, where the type says string",
      referee: "a field the type does not state",
    });
  });

  it("names a required field that is not there", async () => {
    const { side: _side, ...rest } = good;
    expect(await of(rest)).toEqual({ side: "a required field that is not there" });
  });
});
