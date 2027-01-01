/**
 * Canonical JSON: what it means for two outputs to be equal. The keys of a *record* (an object with a fixed set of
 * field names) have no order; arrays keep theirs, and so do the keys of a *dictionary* (an object whose keys are data,
 * such as file paths). A key whose value is `undefined` is absent, as `JSON.stringify` writes it.
 *
 * Which objects are dictionaries is stated by a {@link Shape}: for the files an analysis writes, read from their
 * TypeScript types (`scripts/lib/type-shapes.mjs`). An object no shape describes is compared as a dictionary, the
 * stricter of the two, and reported, and so are the keys a record holds beside the ones its type states: a change of
 * order is never missed for a guess.
 *
 * Values may be parsed JSON or live objects: a `Map` is an ordered list of entries, a `Set` a list. This module imports
 * nothing and keeps to syntax Node can strip, so a script can load the source as it is.
 */

/** What a JSON value is, as its type states it. */
export type Shape =
  /** A string, number, boolean or null. */
  | { kind: "value" }
  /** Nothing is known (`any`, `unknown`): an object found here is reported. */
  | { kind: "unknown" }
  | { kind: "record"; fields: Readonly<Record<string, Shape>> }
  | { kind: "dictionary"; values: Shape }
  | { kind: "array"; items: Shape }
  | { kind: "union"; members: readonly Shape[] }
  /** All of them at once (`A & B`): their fields together. */
  | { kind: "all"; members: readonly Shape[] }
  /** A type of the table, by name: how a type that holds itself is written. */
  | { kind: "named"; name: string };

/** The named shapes the others refer to. */
export type ShapeTable = Readonly<Record<string, Shape>>;

export const UNKNOWN: Shape = { kind: "unknown" };

/** One place where two values differ. */
export interface JsonDifference {
  /** `$.links[3].target`, `$.graph["src/car.ts"][0]`. */
  path: string;
  /** The path with its data left out (`links[].target`, `graph{}[]`): the field that differs. */
  field: string;
  /** `keys`: the same keys, in another order, where the order counts. */
  kind: "value" | "missing" | "added" | "length" | "keys";
  a: unknown;
  b: unknown;
}

export interface JsonComparison {
  /** The first differences, in the order the values are walked; at most `limit`. */
  differences: JsonDifference[];
  /** Every differing field, with how often. Empty: the two are equal. */
  fields: Map<string, number>;
  /**
   * Fields holding an object no shape describes, and fields their record does not state, with how many: compared with
   * the order of their keys, and so is all that is in them.
   */
  undescribed: Map<string, number>;
  /** Fields that were masked and did differ, with how often. */
  masked: Map<string, number>;
}

export interface CompareOptions {
  shape?: Shape;
  table?: ShapeTable;
  /**
   * What a field is compared as, by its field path: a masked field is there on both sides or on neither, and its two
   * values are compared as this function returns them (a constant: not at all).
   */
  masks?: Readonly<Record<string, (value: unknown) => unknown>>;
  /** Differences kept in full (default 20); all of them are counted. */
  limit?: number;
}

type Step = string | number;
type Entries = Array<[key: string, value: unknown]>;

/** What a value reads as in JSON. */
type Read =
  | { is: "value"; value: string | number | boolean | null }
  | { is: "array"; items: readonly unknown[] }
  | { is: "object"; entries: Entries }
  | { is: "map"; entries: Array<[key: unknown, value: unknown]> };

const WITHOUT_FORM: ReadonlyArray<[new (...args: never[]) => object, string]> = [
  [Promise, "a promise"],
  [RegExp, "a regular expression"],
  [Error, "an error"],
  [WeakMap, "a weak map"],
  [WeakSet, "a weak set"],
  [ArrayBuffer, "a buffer without a type"],
  [DataView, "a buffer without a type"],
];

function read(value: unknown): Read {
  switch (typeof value) {
    case "string":
    case "boolean":
      return { is: "value", value };
    case "number":
      // JSON has no NaN, no infinity and one zero.
      return { is: "value", value: Number.isFinite(value) ? value + 0 : null };
    case "object":
      break;
    case "undefined":
      return { is: "value", value: null };
    default:
      throw new TypeError(`a ${typeof value} has no JSON form`);
  }
  if (value === null) return { is: "value", value: null };
  // Array.from makes `undefined` of a hole, which map() would pass over.
  if (Array.isArray(value)) return { is: "array", items: Array.from(value as unknown[]) };
  // As JSON these are `{}`, whatever is in them: two different ones would compare as equal.
  for (const [type, name] of WITHOUT_FORM) if (value instanceof type) throw new TypeError(`${name} has no JSON form`);
  if (value instanceof Map) return { is: "map", entries: [...(value as Map<unknown, unknown>)] };
  if (value instanceof Set) return { is: "array", items: [...(value as Set<unknown>)] };
  if (ArrayBuffer.isView(value)) return { is: "array", items: Array.from(value as unknown as ArrayLike<number>) };
  const toJson = (value as { toJSON?: unknown }).toJSON;
  if (typeof toJson === "function") return read(toJson.call(value));
  return { is: "object", entries: Object.entries(value).filter(([, v]) => v !== undefined) };
}

/** The shapes a value of this kind can have, with names, unions and intersections resolved. */
class Shapes {
  private readonly members = new Map<Shape, Shape[]>();
  private readonly records = new Map<Shape, Shape>();
  private readonly parts = new Map<Shape, Map<string, Shape | null>>();
  private readonly table: ShapeTable;
  constructor(table: ShapeTable) {
    this.table = table;
  }

  /** The alternatives of a shape: no name and no union left. */
  private alternatives(shape: Shape): Shape[] {
    const known = this.members.get(shape);
    if (known) return known;
    const out: Shape[] = [];
    const open = [shape];
    const seen = new Set<Shape>();
    while (open.length) {
      const next = open.pop()!;
      if (seen.has(next)) continue;
      seen.add(next);
      if (next.kind === "named") open.push(this.table[next.name] ?? UNKNOWN);
      else if (next.kind === "union") open.push(...[...next.members].reverse());
      else if (next.kind === "all") out.push(this.together(next));
      else out.push(next);
    }
    this.members.set(shape, out);
    return out;
  }

  /**
   * `A & B` as one record, with the fields of every alternative where a part is a union of records; unknown when a
   * part can be anything else.
   */
  private together(shape: Shape & { kind: "all" }): Shape {
    const known = this.records.get(shape);
    if (known) return known;
    const fields: Record<string, Shape> = Object.create(null) as Record<string, Shape>;
    let result: Shape = { kind: "record", fields };
    for (const member of shape.members) {
      const parts = this.alternatives(member);
      if (parts.length === 0 || parts.some((part) => part.kind !== "record")) {
        result = UNKNOWN;
        break;
      }
      for (const part of parts as Array<Shape & { kind: "record" }>) {
        for (const [name, field] of Object.entries(part.fields)) {
          // Several may state a field: what any of them says of it describes it.
          fields[name] = fields[name] ? { kind: "union", members: [fields[name], field] } : field;
        }
      }
    }
    this.records.set(shape, result);
    return result;
  }

  /** What an array's items are. */
  items(shape: Shape): Shape {
    return this.part(shape, "[]", (s) => (s.kind === "array" ? s.items : undefined)) ?? UNKNOWN;
  }

  /** What a dictionary's values are. */
  values(shape: Shape): Shape {
    return this.part(shape, "{}", (s) => (s.kind === "dictionary" ? s.values : undefined)) ?? UNKNOWN;
  }

  /**
   * How an object with these keys is described: as a dictionary, as a record (whose fields may come from several
   * alternatives of a union), or not at all. `field` is null for a key the record does not state.
   */
  object(shape: Shape, keys: readonly string[]): { ordered: boolean; described: boolean; field: (key: string) => Shape | null } {
    const alternatives = this.alternatives(shape);
    const records = alternatives.filter((s) => s.kind === "record");
    const dictionary = alternatives.some((s) => s.kind === "dictionary");
    // Both a record and a dictionary could look like this: neither is taken.
    const either = dictionary && keys.length > 0 && records.some((r) => keys.every((k) => Object.hasOwn(r.fields, k)));
    if (either || (!dictionary && records.length === 0)) return { ordered: true, described: false, field: () => UNKNOWN };
    if (dictionary) {
      const values = this.values(shape);
      return { ordered: true, described: true, field: () => values };
    }
    return { ordered: false, described: true, field: (key) => this.part(shape, `.${key}`, (s) => (s.kind === "record" && Object.hasOwn(s.fields, key) ? s.fields[key] : undefined)) };
  }

  /** What the alternatives that state this part of a shape say of it, together; null when none does. Made once: a shape is known by the object it is. */
  private part(of: Shape, name: string, state: (alternative: Shape) => Shape | undefined): Shape | null {
    let known = this.parts.get(of);
    if (!known) this.parts.set(of, (known = new Map()));
    let part = known.get(name);
    if (part === undefined) {
      const stated = this.alternatives(of).map(state).filter((s) => s !== undefined);
      part = stated.length > 1 ? { kind: "union", members: stated } : (stated[0] ?? null);
      known.set(name, part);
    }
    return part;
  }
}

const PLAIN_KEY = /^[A-Za-z_$][\w$]*$/;

/** `$.links[3].target` of a walk's steps. */
function pathOf(steps: readonly Step[]): string {
  let out = "$";
  for (const s of steps) out += typeof s === "number" ? `[${s}]` : PLAIN_KEY.test(s) ? `.${s}` : `[${JSON.stringify(s)}]`;
  return out;
}

const count = (of: Map<string, number>, key: string): void => {
  of.set(key, (of.get(key) ?? 0) + 1);
};

/** Compare two values as canonical JSON. */
export function compareJson(a: unknown, b: unknown, options: CompareOptions = {}): JsonComparison {
  const shapes = new Shapes(options.table ?? {});
  const masks = options.masks ?? {};
  const limit = options.limit ?? 20;
  const result: JsonComparison = { differences: [], fields: new Map(), undescribed: new Map(), masked: new Map() };
  const steps: Step[] = [];
  let found = 0;
  const differ = (field: string, kind: JsonDifference["kind"], x: unknown, y: unknown): void => {
    found++;
    count(result.fields, field || "$");
    if (result.differences.length < limit) result.differences.push({ path: pathOf(steps), field: field || "$", kind, a: x, b: y });
  };

  // `inside`: within an object already reported as described by no shape.
  const walk = (x: unknown, y: unknown, shape: Shape, field: string, inside: boolean): void => {
    // Bytes are compared where they lie: the JSON of one file can have more of them than an array holds items.
    if (x instanceof Uint8Array && y instanceof Uint8Array) {
      for (let i = 0; i < x.length && i < y.length; i++) {
        if (x[i] === y[i]) continue;
        steps.push(i);
        differ(`${field}[]`, "value", x[i], y[i]);
        steps.pop();
      }
      if (x.length !== y.length) differ(field, "length", x.length, y.length);
      return;
    }
    const p = read(x);
    const q = read(y);
    if (p.is !== q.is) {
      differ(field, "value", x, y);
      return;
    }
    if (p.is === "value") {
      if (p.value !== (q as typeof p).value) differ(field, "value", x, y);
      return;
    }
    if (p.is === "array") {
      const other = (q as typeof p).items;
      const items = shapes.items(shape);
      const within = `${field}[]`;
      const shared = Math.min(p.items.length, other.length);
      for (let i = 0; i < shared; i++) {
        steps.push(i);
        walk(p.items[i], other[i], items, within, inside);
        steps.pop();
      }
      if (p.items.length !== other.length) differ(field, "length", p.items.length, other.length);
      return;
    }
    if (p.is === "map") {
      const other = (q as typeof p).entries;
      const values = shapes.values(shape);
      const shared = Math.min(p.entries.length, other.length);
      for (let i = 0; i < shared; i++) {
        steps.push(i, "key");
        walk(p.entries[i]![0], other[i]![0], UNKNOWN, `${field}{key}`, inside);
        steps[steps.length - 1] = "value";
        walk(p.entries[i]![1], other[i]![1], values, `${field}{}`, inside);
        steps.length -= 2;
      }
      if (p.entries.length !== other.length) differ(field, "length", p.entries.length, other.length);
      return;
    }

    const mine = p.entries;
    const theirs = (q as typeof p).entries;
    const mineByKey = new Map(mine);
    const theirsByKey = new Map(theirs);
    const how = shapes.object(shape, [...new Set([...mineByKey.keys(), ...theirsByKey.keys()])]);
    const unknown = inside || !how.described;
    if (unknown && !inside && mine.length + theirs.length > 0) count(result.undescribed, field || "$");
    // A dictionary's keys are data: they stay out of the field's name.
    const dictionary = how.ordered && how.described;
    const within = (key: string): string => (dictionary ? `${field}{}` : field ? `${field}.${key}` : key);
    for (const [key, value] of mine) {
      steps.push(key);
      const name = within(key);
      if (!theirsByKey.has(key)) differ(name, "missing", value, undefined);
      else {
        const other = theirsByKey.get(key);
        const mask = Object.hasOwn(masks, name) ? masks[name] : undefined;
        const stated = how.field(key);
        if (!stated && !unknown) count(result.undescribed, name);
        const [described, below] = [stated ?? UNKNOWN, unknown || !stated];
        if (!mask) walk(value, other, described, name, below);
        else {
          const before = found;
          walk(mask(value), mask(other), described, name, below);
          if (found === before && !sameText(value, other)) count(result.masked, name);
        }
      }
      steps.pop();
    }
    for (const [key, value] of theirs) {
      if (mineByKey.has(key)) continue;
      steps.push(key);
      differ(within(key), "added", undefined, value);
      steps.pop();
    }
    // The keys whose order counts: all of a dictionary, and of a record those it does not state.
    const [first, second] = how.ordered ? [mine, theirs] : [mine, theirs].map((entries) => entries.filter(([key]) => !how.field(key))) as [Entries, Entries];
    if (first.length === second.length && first.every(([key]) => theirsByKey.has(key))) {
      const at = first.findIndex(([key], i) => second[i]![0] !== key);
      if (at >= 0) differ(field, "keys", first[at]![0], second[at]![0]);
    }
  };

  walk(a, b, options.shape ?? UNKNOWN, "", false);
  return result;
}

/** Whether two masked values were the same to begin with. */
function sameText(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

/**
 * The canonical text of a value: the keys a record states sorted, everything else as it stands. A `Map` is written
 * `{"$map":[[key,value],…]}`, an object no shape describes keeps the order of its keys, and so do the keys its record
 * does not state, after the others.
 */
export function canonicalText(value: unknown, shape: Shape = UNKNOWN, table: ShapeTable = {}): string {
  const shapes = new Shapes(table);
  const text = (v: unknown, s: Shape): string => {
    const r = read(v);
    if (r.is === "value") return JSON.stringify(r.value);
    if (r.is === "array") {
      const items = shapes.items(s);
      return `[${r.items.map((item) => text(item, items)).join(",")}]`;
    }
    if (r.is === "map") {
      const values = shapes.values(s);
      return `{"$map":[${r.entries.map(([k, e]) => `[${text(k, UNKNOWN)},${text(e, values)}]`).join(",")}]}`;
    }
    const how = shapes.object(s, r.entries.map(([k]) => k));
    const entries = how.ordered
      ? r.entries
      : [...r.entries.filter(([k]) => how.field(k)).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)), ...r.entries.filter(([k]) => !how.field(k))];
    return `{${entries.map(([k, e]) => `${JSON.stringify(k)}:${text(e, how.field(k) ?? UNKNOWN)}`).join(",")}}`;
  };
  return text(value, shape);
}

/**
 * Where two values that say the same as canonical JSON do not: undefined for equal ones, else the first difference as
 * JSON, or "another order" where only the order of a list that has none told them apart.
 */
export function firstDifference(a: unknown, b: unknown, { shape, table }: Pick<CompareOptions, "shape" | "table">): string | undefined {
  if (canonicalText(a, shape, table) === canonicalText(b, shape, table)) return undefined;
  const [first] = compareJson(a, b, { shape, table }).differences;
  return first ? JSON.stringify(first) : "another order";
}
