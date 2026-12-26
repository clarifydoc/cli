import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { compareJson, type Shape, type ShapeTable } from "./canonical-json.js";

// scripts/lib/type-shapes.mjs is plain JavaScript a script runs; a variable path keeps tsc out of it.
const path = "../../scripts/lib/type-shapes.mjs";
const lib = (await import(/* @vite-ignore */ path)) as {
  readShapes: (roots: Array<{ name: string; file: string; type: string }>, options?: { root?: string }) => Promise<{ shapes: Record<string, Shape>; table: ShapeTable; unread: Map<string, string> }>;
  outputShapes: () => Promise<{ of: (path: string) => Shape; table: ShapeTable; unread: Map<string, string> }>;
  outputTypes: () => Promise<{ of: (path: string) => unknown; table: object }>;
};
const modelPath = "../../scripts/lib/type-model.mjs";
const model = (await import(/* @vite-ignore */ modelPath)) as {
  readTypes: (roots: Array<{ name: string; file: string; type: string }>, options?: { root?: string }) => Promise<{ types: Record<string, unknown>; table: object; unread: Map<string, string> }>;
  misfits: (value: unknown, type: unknown, table: object) => Map<string, string>;
};

const REPO_ROOT = resolve(import.meta.dirname, "..", "..");

/** Every recorded output of the fixtures, parsed. */
function* recordedOutputs(): Generator<{ fixture: string; name: string; value: unknown }> {
  for (const fixture of readdirSync(join(REPO_ROOT, "test-output"))) {
    const folder = join(REPO_ROOT, "test-output", fixture);
    if (!statSync(folder).isDirectory()) continue;
    for (const name of readdirSync(folder, { recursive: true }) as string[]) {
      if (name.endsWith(".json")) yield { fixture, name: name.replaceAll("\\", "/"), value: JSON.parse(readFileSync(join(folder, name), "utf8")) };
    }
  }
}

describe("the shapes of what an analysis writes", async () => {
  const { of, table, unread } = await lib.outputShapes();

  it("reads every type it meets", () => {
    expect([...unread]).toEqual([]);
  });

  // The types are what a comparison of two outputs knows records from dictionaries by: a field they do not state is
  // compared in the order of its keys, which a second implementation need not keep.
  it("describes every object of the recorded outputs", { timeout: 30_000 }, () => {
    const undescribed = new Map<string, string>();
    let files = 0;
    for (const { fixture, name, value } of recordedOutputs()) {
      files++;
      const result = compareJson(value, value, { shape: of(name), table });
      for (const field of result.undescribed.keys()) if (!undescribed.has(field)) undescribed.set(field, `${fixture}/${name}`);
    }
    expect(files).toBeGreaterThan(50);
    // What a route fact holds is private to the framework that wrote it (`unknown` in its type).
    undescribed.delete("routeFacts[].data");
    expect([...undescribed]).toEqual([]);
  });

  // The Rust data model is generated from these types and refuses what they do not say: a path in a field typed as a
  // number, a literal its union does not list, a required field that is not written.
  it("says of every recorded value what it is", { timeout: 30_000 }, async () => {
    const types = await lib.outputTypes();
    const wrong = new Map<string, string>();
    for (const { fixture, name, value } of recordedOutputs()) {
      for (const [field, why] of model.misfits(value, types.of(name), types.table)) if (!wrong.has(field)) wrong.set(field, `${why} (${fixture}/${name})`);
    }
    expect([...wrong]).toEqual([]);
  });
});

it("knows what the engine keeps beside its facts from the facts of a file", async () => {
  const { of, table } = await lib.outputTypes();
  const history = { format: 1, head: "0a1b2c3", answers: { "docs/club.md": { deletedIn: "4d5e6f7 (2026-01-02)" }, "docs/cup.md": null } };
  expect(Object.fromEntries(model.misfits(history, of(".doc-history.json"), table))).toEqual({});
});

describe("readShapes", () => {
  const root = mkdtempSync(join(tmpdir(), "type-shapes-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "parts"));
  writeFileSync(join(root, "parts", "index.ts"), `export * from "./engine.js";\n`);
  writeFileSync(join(root, "parts", "engine.ts"), `export interface Engine { power: number; /** by code */ faults: Map<string, Fault>; }\nexport interface Fault { code: string }\n`);
  writeFileSync(
    join(root, "car.ts"),
    `import type { Engine as Motor } from "./parts/index.js";
type Side = "left" | "right";
interface Named { name: string }
interface Page<T> { items: T[]; next?: Page<T> }
export interface Car extends Named {
  // a comment between two fields
  engine: Motor;
  doors: Partial<Record<Side, { open: boolean }>>;
  plates: { [country: string]: string };
  short: Omit<Motor, "faults">;
  code: import("./parts/engine.js").Fault;
  owners: Page<Named & { since: number }>;
  spare?: Car["doors"];
  axle: [front: Named, rear: Named];
  wheel: Motor | null;
  park(): void;
}
export interface Van { abstract?: true; load: { weight: number } }
export interface Bus { seats: number; ??; doors: number }
export type Odd = { held: string extends Side ? 1 : 2 };
`,
  );
  const car = (flip: boolean) => {
    const o = <T extends object>(value: T): T => (flip ? (Object.fromEntries(Object.entries(value).reverse()) as T) : value);
    return o({
      name: "Roadster",
      engine: o({ power: 90, faults: { P1: o({ code: "P1", x: undefined }) } }),
      doors: { left: { open: true }, right: { open: false } },
      plates: { GB: "A1", FR: "B2" },
      short: { power: 90 },
      code: { code: "P1" },
      owners: o({ items: [o({ name: "Ada", since: 1 })], next: { items: [] } }),
      spare: { left: { open: true } },
      axle: [{ name: "f" }, { name: "r" }],
      wheel: null,
    });
  };

  it("describes what the types state, through imports, aliases and utility types", async () => {
    const { shapes, table, unread } = await lib.readShapes([{ name: "car", file: "car.ts", type: "Car" }], { root });
    expect([...unread]).toEqual([]);
    const result = compareJson(car(false), car(true), { shape: shapes["car"]!, table });
    expect(result.differences).toEqual([]);
    expect([...result.undescribed]).toEqual([]);
  });

  it("knows a dictionary however its type is spelled", async () => {
    const { shapes, table } = await lib.readShapes([{ name: "car", file: "car.ts", type: "Car" }], { root });
    const other = car(false);
    other.doors = { right: { open: false }, left: { open: true } };
    other.plates = { FR: "B2", GB: "A1" };
    expect(compareJson(car(false), other, { shape: shapes["car"]!, table }).differences.map((d) => `${d.kind} ${d.field}`)).toEqual(["keys doors", "keys plates"]);
  });

  it("does not state a field the type left out", async () => {
    const { shapes, table } = await lib.readShapes([{ name: "car", file: "car.ts", type: "Car" }], { root });
    const odd = { short: { faults: { a: 1 } } };
    expect([...compareJson(odd, odd, { shape: shapes["car"]!, table }).undescribed.keys()]).toEqual(["short.faults"]);
  });

  it("lists a construct it cannot read, and describes nothing there", async () => {
    const { shapes, table, unread } = await lib.readShapes([{ name: "odd", file: "car.ts", type: "Odd" }], { root });
    expect([...unread]).toEqual([["car.ts:20", "a conditional type"]]);
    expect([...compareJson({ held: { a: 1 } }, { held: { a: 1 } }, { shape: shapes["odd"]!, table }).undescribed.keys()]).toEqual(["held"]);
  });

  it("reads a field the grammar stumbles over, and lists what it cannot", async () => {
    const { shapes, table, unread } = await lib.readShapes([{ name: "van", file: "car.ts", type: "Van" }, { name: "bus", file: "car.ts", type: "Bus" }], { root });
    expect([...unread]).toEqual([["car.ts:19", "a member that could not be parsed"]]);
    const van = { abstract: true, load: { weight: 2 } };
    expect([...compareJson(van, van, { shape: shapes["van"]!, table }).undescribed]).toEqual([]);
  });
});
