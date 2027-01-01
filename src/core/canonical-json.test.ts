import { describe, it, expect } from "vitest";
import { canonicalText, compareJson, type Shape, type ShapeTable } from "./canonical-json.js";

const VALUE: Shape = { kind: "value" };
const player: Shape = { kind: "record", fields: { name: VALUE, shirt: VALUE, positions: { kind: "array", items: VALUE } } };
const club: Shape = {
  kind: "record",
  fields: { name: VALUE, players: { kind: "array", items: player }, byShirt: { kind: "dictionary", values: player } },
};

const HONEST = { name: "Rovers", players: [{ name: "Ada", shirt: 7 }, { name: "Bo", shirt: 9 }], byShirt: { seven: { name: "Ada", shirt: 7 }, nine: { name: "Bo", shirt: 9 } } };

const fieldsOf = (a: unknown, b: unknown, shape: Shape = club, table?: ShapeTable): string[] =>
  compareJson(a, b, { shape, ...(table ? { table } : {}) }).differences.map((d) => `${d.kind} ${d.path}`);

describe("compareJson", () => {
  it("reads a record's keys in any order", () => {
    const reordered = { players: [{ shirt: 7, name: "Ada" }, { shirt: 9, name: "Bo" }], byShirt: { seven: { shirt: 7, name: "Ada" }, nine: { name: "Bo", shirt: 9 } }, name: "Rovers" };
    expect(fieldsOf(HONEST, reordered)).toEqual([]);
  });

  it("reports two array items that changed places", () => {
    expect(fieldsOf(HONEST, { ...HONEST, players: [...HONEST.players].reverse() })).toEqual([
      "value $.players[0].name", "value $.players[0].shirt", "value $.players[1].name", "value $.players[1].shirt",
    ]);
  });

  it("reports a dictionary whose keys changed places", () => {
    const { seven, nine } = HONEST.byShirt;
    const result = compareJson(HONEST, { ...HONEST, byShirt: { nine, seven } }, { shape: club });
    expect(result.differences).toEqual([{ path: "$.byShirt", field: "byShirt", kind: "keys", a: "seven", b: "nine" }]);
  });

  it("names the place, the field and both values", () => {
    const other = structuredClone(HONEST);
    other.byShirt.nine.shirt = 10;
    const result = compareJson(HONEST, other, { shape: club });
    expect(result.differences).toEqual([{ path: "$.byShirt.nine.shirt", field: "byShirt{}.shirt", kind: "value", a: 9, b: 10 }]);
    expect([...result.fields]).toEqual([["byShirt{}.shirt", 1]]);
  });

  it("tells a missing key, an added key and another length apart", () => {
    expect(fieldsOf({ name: "Rovers" }, { players: [] })).toEqual(["missing $.name", "added $.players"]);
    expect(fieldsOf({ players: [{ name: "Ada" }] }, { players: [] })).toEqual(["length $.players"]);
    // `null` is a value, `undefined` is no key.
    expect(fieldsOf({ name: undefined }, {})).toEqual([]);
    expect(fieldsOf({ name: null }, {})).toEqual(["missing $.name"]);
  });

  it("counts every difference and keeps the first ones", () => {
    const many = (n: number) => ({ players: Array.from({ length: 50 }, (_, i) => ({ shirt: i * n })) });
    const result = compareJson(many(1), many(2), { shape: club, limit: 3 });
    expect(result.differences).toHaveLength(3);
    expect(result.fields.get("players[].shirt")).toBe(49);
  });

  it("compares an object no shape describes in the order of its keys, and says so", () => {
    const shape: Shape = { kind: "record", fields: { extra: { kind: "unknown" } } };
    const a = { extra: { home: { goals: 1, cards: 2 }, away: 0 } };
    const same = compareJson(a, structuredClone(a), { shape });
    expect(same.differences).toEqual([]);
    // What is in it is undescribed for the same reason: one entry.
    expect([...same.undescribed]).toEqual([["extra", 1]]);
    expect(compareJson(a, { extra: { home: { cards: 2, goals: 1 }, away: 0 } }, { shape }).differences.map((d) => d.path)).toEqual(["$.extra.home"]);
    // A key its record does not state is such an object too.
    expect([...compareJson({ stand: { seats: 1 } }, { stand: { seats: 1 } }, { shape }).undescribed]).toEqual([["stand", 1]]);
  });

  it("reports a key its record does not state, whatever it holds, and compares the order of such keys", () => {
    const car = (...odd: string[]) => ({ ...Object.fromEntries(odd.map((k) => [k, 1])), name: "Ada", shirt: 7 });
    const result = compareJson(car("wing", "roof"), { name: "Ada", roof: 1, shirt: 7, wing: 1 }, { shape: player });
    expect([...result.undescribed]).toEqual([["wing", 1], ["roof", 1]]);
    expect(result.differences).toEqual([{ path: "$", field: "$", kind: "keys", a: "wing", b: "roof" }]);
    expect(compareJson(car("wing", "roof"), { shirt: 7, wing: 1, name: "Ada", roof: 1 }, { shape: player }).differences).toEqual([]);
    expect(canonicalText(car("wing", "roof"), player)).toBe('{"name":"Ada","shirt":7,"wing":1,"roof":1}');
  });

  it("takes neither side where a union could be a record or a dictionary", () => {
    const either: Shape = { kind: "union", members: [player, { kind: "dictionary", values: VALUE }] };
    expect(compareJson({ name: "Ada", shirt: 7 }, { shirt: 7, name: "Ada" }, { shape: either })).toMatchObject({ differences: [{ kind: "keys" }] });
    expect(compareJson({ Ada: 7 }, { Ada: 7 }, { shape: either }).undescribed.size).toBe(0);
  });

  it("follows a type that holds itself, and `A & B`", () => {
    const table: ShapeTable = {
      Squad: { kind: "record", fields: { captain: { kind: "all", members: [player, { kind: "record", fields: { since: VALUE } }] }, reserves: { kind: "named", name: "Squad" } } },
    };
    const squad = (since: number, flip: boolean) => ({ reserves: { reserves: { captain: flip ? { since, name: "Ada" } : { name: "Ada", since } } } });
    expect(fieldsOf(squad(1, false), squad(1, true), { kind: "named", name: "Squad" }, table)).toEqual([]);
    expect(fieldsOf(squad(1, false), squad(2, true), { kind: "named", name: "Squad" }, table)).toEqual(["value $.reserves.reserves.captain.since"]);
  });

  it("takes `(A | B) & C` for a record with the fields of all three", () => {
    const goal: Shape = { kind: "record", fields: { minute: VALUE } };
    const card: Shape = { kind: "record", fields: { colour: VALUE } };
    const event = (...of: Shape[]): Shape => ({ kind: "all", members: [{ kind: "union", members: of }, { kind: "record", fields: { player: player } }] });
    const booked = (flip: boolean) => (flip ? { player: { shirt: 9, name: "Ada" }, colour: "red" } : { colour: "red", player: { name: "Ada", shirt: 9 } });
    const read = compareJson(booked(false), booked(true), { shape: event(goal, card) });
    expect([read.differences, read.undescribed.size]).toEqual([[], 0]);
    // One of the alternatives may hold keys that are data: then nothing is known of the whole.
    const unsure = compareJson(booked(false), booked(true), { shape: event(goal, { kind: "dictionary", values: VALUE }) });
    expect(unsure.differences[0]).toMatchObject({ kind: "keys" });
    expect(unsure.undescribed.size).toBe(1);
  });

  it("masks a value, never whether it is there", () => {
    const masks = { "byShirt{}.shirt": () => 0 };
    const other = structuredClone(HONEST);
    other.byShirt.nine.shirt = 10;
    const result = compareJson(HONEST, other, { shape: club, masks });
    expect(result.differences).toEqual([]);
    expect([...result.masked]).toEqual([["byShirt{}.shirt", 1]]);
    expect(compareJson(HONEST, { ...HONEST, byShirt: { ...HONEST.byShirt, nine: { name: "Bo" } } }, { shape: club, masks }).differences).toMatchObject([{ kind: "missing" }]);
    // A dictionary's entries as a whole.
    expect(compareJson(HONEST, other, { shape: club, masks: { "byShirt{}": () => 0 } }).differences).toEqual([]);
    // The same name elsewhere is no masked field.
    expect(compareJson({ players: [{ shirt: 1 }] }, { players: [{ shirt: 2 }] }, { shape: club, masks }).differences).toHaveLength(1);
  });

  it("reads live values as JSON does, and a Map in its order", () => {
    expect(fieldsOf({ s: new Set([1, 2]) }, { s: [1, 2] }, { kind: "unknown" })).toEqual([]);
    expect(fieldsOf([Number.NaN, -0], [null, 0], { kind: "unknown" })).toEqual([]);
    expect(fieldsOf(new Map([["a", 1], ["b", 2]]), new Map([["b", 2], ["a", 1]]), { kind: "dictionary", values: VALUE })).toContain("value $[0].key");
    expect(fieldsOf(new Map(), {}, { kind: "unknown" })).toEqual(["value $"]);
    expect(fieldsOf([1, , 2], [1, null, 2], { kind: "unknown" })).toEqual([]);
  });

  it("compares bytes where they lie, more of them than an array holds items too", () => {
    const { differences, fields } = compareJson({ json: new Uint8Array([1, 2, 3]) }, { json: new Uint8Array([1, 9]) });
    expect(differences.map(({ path, kind, a, b }) => [path, kind, a, b])).toEqual([["$.json[1]", "value", 2, 9], ["$.json", "length", 3, 2]]);
    expect([...fields]).toEqual([["json[]", 1], ["json", 1]]);
    const many = new Uint8Array(2 ** 27);
    expect(compareJson(many, many).differences).toEqual([]);
  });

  it("refuses what JSON writes as an empty object", () => {
    for (const [value, name] of [[/home/, "a regular expression"], [new Error("away"), "an error"], [new ArrayBuffer(1), "a buffer"], [new DataView(new ArrayBuffer(1)), "a buffer"], [Promise.resolve(), "a promise"], [() => 1, "a function"], [1n, "a bigint"]] as const) {
      expect(() => compareJson({ kit: value }, { kit: value })).toThrow(name);
      expect(() => canonicalText({ kit: value })).toThrow("has no JSON form");
    }
  });
});

describe("canonicalText", () => {
  it("sorts a record's keys and nothing else", () => {
    expect(canonicalText({ name: "Rovers", byShirt: { nine: { shirt: 9, name: "Bo" }, eight: {} }, players: [] }, club)).toBe(
      '{"byShirt":{"nine":{"name":"Bo","shirt":9},"eight":{}},"name":"Rovers","players":[]}',
    );
  });

  it("writes the same text exactly for what compares as equal", () => {
    const reordered = { byShirt: HONEST.byShirt, players: HONEST.players, name: "Rovers" };
    expect(canonicalText(reordered, club)).toBe(canonicalText(HONEST, club));
    expect(canonicalText({ ...HONEST, players: [...HONEST.players].reverse() }, club)).not.toBe(canonicalText(HONEST, club));
  });

  it("writes an array's hole as null", () => {
    expect(canonicalText([1, , 2])).toBe("[1,null,2]");
  });

  it("writes a Map as a list of entries", () => {
    expect(canonicalText(new Map([["b", { y: 1, x: 2 }]]), { kind: "dictionary", values: { kind: "record", fields: { x: VALUE, y: VALUE } } })).toBe('{"$map":[["b",{"x":2,"y":1}]]}');
  });
});
