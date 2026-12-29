import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Shape } from "./canonical-json.js";
import { ENGINE_UNITS, EngineDifferenceError, engineCheck, engineOf, noteEngineDifferences, runUnit, takeEngineDifferences } from "./engine-switch.js";
import { EXTRACTOR_VERSION, extractorStamp } from "./manifest.js";
import { recordStep, type SeamCase } from "./seam-recorder.js";

interface Bay {
  cars: string[];
  washed?: number;
}

const VALUE: Shape = { kind: "value" };
const bay: Shape = { kind: "record", fields: { cars: { kind: "array", items: VALUE }, washed: VALUE } };

/** A made-up unit: it counts the cars of a bay and notes on the bay how many it washed. */
const wash = (b: Bay): { first: string | undefined; count: number } => {
  recordStep("queue", () => [...b.cars].reverse());
  b.washed = b.cars.length;
  return { first: b.cars[0], count: b.cars.length };
};
const garage = (cars: string[], rust: (b: Bay) => ReturnType<typeof wash> = wash) => runUnit("garage", { cars }, { ts: wash, rust });

const saved = { engine: process.env.CLARIFYDOC_ENGINE, record: process.env.CLARIFYDOC_RECORD_SEAM };
const restore = (name: string, value: string | undefined) => {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
};

beforeEach(() => {
  delete process.env.CLARIFYDOC_ENGINE;
  delete process.env.CLARIFYDOC_RECORD_SEAM;
  ENGINE_UNITS.garage = { description: "a made-up unit", default: "ts" };
});
afterEach(() => {
  delete ENGINE_UNITS.garage;
  delete ENGINE_UNITS.pit;
  takeEngineDifferences();
  restore("CLARIFYDOC_ENGINE", saved.engine);
  restore("CLARIFYDOC_RECORD_SEAM", saved.record);
});

describe("runUnit", () => {
  const which = () => runUnit("garage", null, { ts: () => "ts", rust: () => "rust" });

  it("runs the unit's default, or what CLARIFYDOC_ENGINE says", () => {
    expect(which()).toBe("ts");
    ENGINE_UNITS.garage!.default = "rust";
    expect(which()).toBe("rust");
    process.env.CLARIFYDOC_ENGINE = "ts";
    expect(which()).toBe("ts");
    process.env.CLARIFYDOC_ENGINE = " Rust ";
    ENGINE_UNITS.garage!.default = "ts";
    expect(which()).toBe("rust");
  });

  it("refuses an engine and a unit it does not know", () => {
    process.env.CLARIFYDOC_ENGINE = "rusty";
    expect(which).toThrow('CLARIFYDOC_ENGINE is "rusty"');
    expect(() => extractorStamp()).toThrow("must be ts, rust or both");
    process.env.CLARIFYDOC_ENGINE = "";
    expect(which()).toBe("ts");
    expect(() => engineOf("toString")).toThrow('no unit "toString"');
  });

  it("goes on with the output of two implementations that agree", () => {
    process.env.CLARIFYDOC_ENGINE = "both";
    const input: Bay = { cars: ["Ada's", "Bo's"] };
    let seen: Bay | undefined;
    const agree = engineCheck();
    expect(runUnit("garage", input, { ts: wash, rust: (b) => { seen = structuredClone(b); return wash(b); } })).toEqual({ first: "Ada's", count: 2 });
    // The second one starts from the input as it was, not from what the first made of it.
    expect(seen).toEqual({ cars: ["Ada's", "Bo's"] });
    expect(input.washed).toBe(2);
    expect(agree).not.toThrow();
  });

  it("fails on another output, naming the unit, the place and both values", () => {
    process.env.CLARIFYDOC_ENGINE = "both";
    const run = () => garage(["Ada's", "Bo's"], (b) => ({ ...wash(b), count: 3 }));
    expect(run).toThrow(EngineDifferenceError);
    expect(run).toThrow('the two engines differ in unit "garage": its output at $.count, 2 in TypeScript and 3 in Rust');
    expect(() => garage(["Ada's"], () => undefined as never)).toThrow("its output at $, ");
    // Nothing is compared when one of them runs.
    process.env.CLARIFYDOC_ENGINE = "rust";
    expect(garage([], () => ({ first: "none", count: 9 }))).toEqual({ first: "none", count: 9 });
  });

  it("fails on another change of the input", () => {
    process.env.CLARIFYDOC_ENGINE = "both";
    expect(() => garage(["Ada's"], (b) => ({ first: b.cars[0], count: 1 }))).toThrow('unit "garage": what it did to its input, at $.washed, 1 in TypeScript and nothing in Rust');
  });

  it("knows a record's keys from the unit's shapes", () => {
    process.env.CLARIFYDOC_ENGINE = "both";
    const flipped = (b: Bay) => { const { first, count } = wash(b); return { count, first }; };
    expect(() => garage(["Ada's"], flipped)).toThrow("its output at $, the order of the keys");
    ENGINE_UNITS.garage!.shapes = { output: { kind: "named", name: "Washed" }, table: { Washed: { kind: "record", fields: { first: VALUE, count: VALUE } } } };
    expect(garage(["Ada's"], flipped)).toEqual({ first: "Ada's", count: 1 });
  });

  it("fails when one of the two fails, or the data is no data", () => {
    process.env.CLARIFYDOC_ENGINE = "both";
    const flat = () => { throw new Error("flat tyre"); };
    expect(() => garage([], flat)).toThrow("only Rust fails (flat tyre)");
    expect(() => runUnit("garage", {}, { ts: flat, rust: () => null })).toThrow("only TypeScript fails (flat tyre)");
    expect(() => runUnit("garage", { drive: () => 1 }, { ts: () => 1, rust: () => 1 })).toThrow("its input is no plain data");
    // A promise would compare as an empty object.
    expect(() => runUnit("garage", {}, { ts: async () => 1, rust: async () => 2 })).toThrow("its output cannot be compared (a promise has no JSON form)");
    takeEngineDifferences();
    // Both fail: that is the unit's own error, and no difference.
    expect(() => runUnit("garage", {}, { ts: flat, rust: flat })).toThrow(/^flat tyre$/);
    expect(takeEngineDifferences()).toEqual([]);
    expect(() => runUnit("garage", {}, { ts: flat, rust: () => { throw new Error("no fuel"); } })).toThrow('both fail, with "flat tyre" in TypeScript and "no fuel" in Rust');
  });

  it("asks for what the Rust implementation needs before it runs, and for nothing where TypeScript runs alone", () => {
    ENGINE_UNITS.garage!.require = () => { throw new Error("the garage is not built"); };
    const warnings: string[] = [];
    const washed = () => runUnit("garage", { cars: ["Ada's"] }, { ts: wash, rust: wash }, (why) => warnings.push(why));
    expect(washed()).toEqual({ first: "Ada's", count: 1 });
    for (const engine of ["rust", "both"]) {
      process.env.CLARIFYDOC_ENGINE = engine;
      expect(washed).toThrow(/^the garage is not built$/);
    }
    expect(warnings).toEqual([]);
    expect(takeEngineDifferences()).toEqual([]);
  });

  it("falls back to TypeScript with one warning where the caller takes one, but not where both run", () => {
    const warnings: string[] = [];
    const input: Bay = { cars: ["Ada's"] };
    const flat = () => { throw new Error("flat tyre"); };
    const washed = (ts: (b: Bay) => unknown = wash) => runUnit("garage", input, { ts, rust: flat }, (why) => warnings.push(why));
    process.env.CLARIFYDOC_ENGINE = "rust";
    expect(washed()).toEqual({ first: "Ada's", count: 1 });
    expect(input.washed).toBe(1);
    expect(warnings).toEqual(["flat tyre"]);
    expect(() => washed(() => { throw new Error("no fuel"); })).toThrow(/^no fuel$/);
    expect(() => runUnit("garage", input, { ts: wash, rust: flat })).toThrow(/^flat tyre$/);
    warnings.length = 0;
    process.env.CLARIFYDOC_ENGINE = "both";
    expect(() => washed()).toThrow("only Rust fails (flat tyre)");
    expect(warnings).toEqual([]);
  });

  it("remembers a difference for a caller that swallowed the error", () => {
    process.env.CLARIFYDOC_ENGINE = "both";
    const early = engineCheck();
    const swallow = () => { try { garage(["Ada's"], (b) => ({ ...wash(b), count: 0 })); } catch { /* a pass that goes on without its result */ } };
    swallow();
    expect(early).toThrow(/^the two engines differ in unit "garage": .* 0 in Rust$/);
    // A later run in this process is not charged with it, and one that saw both says how many.
    expect(engineCheck()).not.toThrow();
    noteEngineDifferences(["another thread's"]);
    expect(early).toThrow("(the first of 2 such calls)");
  });
});

describe("extractorStamp with units", () => {
  it("names each unit that runs in Rust, also when that is its default", () => {
    expect(extractorStamp()).toBe(EXTRACTOR_VERSION);
    ENGINE_UNITS.pit = { description: "another", default: "rust" };
    expect(extractorStamp()).toBe(`${EXTRACTOR_VERSION}+rust:pit`);
    process.env.CLARIFYDOC_ENGINE = "rust";
    expect(extractorStamp()).toBe(`${EXTRACTOR_VERSION}+rust:edges,rust:files,rust:garage,rust:graph,rust:linker,rust:pit`);
    process.env.CLARIFYDOC_ENGINE = "ts";
    expect(extractorStamp()).toBe(EXTRACTOR_VERSION);
    // What one engine wrote was never compared: a comparing run does not reuse it.
    process.env.CLARIFYDOC_ENGINE = "both";
    expect(extractorStamp()).toBe(`${EXTRACTOR_VERSION}+both:edges,both:files,both:garage,both:graph,both:linker,both:pit`);
  });

  it("puts the units after the features", () => {
    const features = process.env.CLARIFYDOC_FEATURES;
    process.env.CLARIFYDOC_FEATURES = "no-antlr";
    process.env.CLARIFYDOC_ENGINE = "rust";
    try {
      expect(extractorStamp()).toBe(`${EXTRACTOR_VERSION}+-antlr,rust:edges,rust:files,rust:garage,rust:graph,rust:linker`);
    } finally {
      restore("CLARIFYDOC_FEATURES", features);
    }
  });
});

describe("recording the seam", () => {
  let folder: string;
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "clarifydoc-seam-"));
    process.env.CLARIFYDOC_RECORD_SEAM = folder;
    ENGINE_UNITS.garage!.shapes = { input: bay };
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));
  const files = (): string[] => (readdirSync(folder, { recursive: true }) as string[]).filter((f) => f.includes(".")).sort();
  const cases = (): SeamCase[] => files().map((f) => JSON.parse(readFileSync(join(folder, f), "utf8")) as SeamCase);

  it("writes what went in, the steps, what the call changed and what came out", () => {
    garage(["Ada's", "Bo's"]);
    expect(cases()).toEqual([{
      unit: "garage",
      input: { cars: ["Ada's", "Bo's"] },
      steps: [{ name: "queue", value: ["Bo's", "Ada's"] }],
      inputAfter: { cars: ["Ada's", "Bo's"], washed: 2 },
      output: { first: "Ada's", count: 2 },
    }]);
    expect(files()[0]).toMatch(/^garage[\\/][0-9a-f]{24}\.json$/);
  });

  it("writes one file for a call made twice, whichever engine ran it", () => {
    garage(["Ada's"]);
    garage(["Ada's"]);
    process.env.CLARIFYDOC_ENGINE = "rust";
    garage(["Ada's"]);
    process.env.CLARIFYDOC_ENGINE = "both";
    garage(["Ada's"]);
    expect(files()).toHaveLength(1);
    garage(["Bo's"]);
    expect(files()).toHaveLength(2);
    // The keys of a record are written sorted: the same input spelled the other way round is the same case.
    process.env.CLARIFYDOC_ENGINE = "ts";
    for (const input of [{ cars: ["Cy's"], washed: 0 }, { washed: 0, cars: ["Cy's"] }]) runUnit("garage", input as Bay, { ts: wash, rust: wash });
    expect(files()).toHaveLength(3);
  });

  it("writes a call that failed with its error", () => {
    expect(() => runUnit("garage", { cars: [] }, { ts: () => { throw new Error("no cars"); }, rust: wash })).toThrow("no cars");
    expect(cases()).toEqual([{ unit: "garage", input: { cars: [] }, error: "no cars" }]);
  });

  it("leaves out what has no JSON form and says so, and the call goes on", () => {
    const drive = () => 1;
    const rust = wash as never;
    expect(runUnit("garage", { cars: [] as string[] }, { ts: () => { recordStep("queue", () => 1n); recordStep("bays", () => 2); return drive; }, rust })).toBe(drive);
    expect(runUnit("garage", { cars: [] as string[], drive }, { ts: () => 1, rust })).toBe(1);
    expect(cases()).toHaveLength(2);
    expect(cases()).toEqual(expect.arrayContaining([
      { unit: "garage", input: { cars: [] }, steps: [{ name: "bays", value: 2 }], unwritten: ["step queue: a bigint has no JSON form", "output: a function has no JSON form"] },
      { unit: "garage", output: 1, unwritten: ["input: a function has no JSON form"] },
    ]));
  });

  it("keeps the result of a call it cannot write down", () => {
    writeFileSync(join(folder, "garage"), "a file where the folder of the cases goes");
    const said = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      expect(garage(["Ada's"])).toEqual({ first: "Ada's", count: 1 });
      expect(() => runUnit("garage", { cars: [] }, { ts: () => { throw new Error("no cars"); }, rust: wash })).toThrow("no cars");
      expect(said.mock.calls.map(([text]) => String(text).split(": ").slice(0, 2).join(": "))).toEqual(Array(2).fill('CLARIFYDOC_RECORD_SEAM: a call of "garage" is not recorded'));
    } finally {
      said.mockRestore();
    }
  });

  it("gives a step to the unit that made it", () => {
    ENGINE_UNITS.pit = { description: "calls the other", default: "ts" };
    runUnit("pit", 1, { ts: () => { recordStep("before", () => 1); garage(["Ada's"]); recordStep("after", () => 2); return 0; }, rust: () => 0 });
    expect(cases().map((c) => [c.unit, c.steps?.map((s) => s.name)])).toEqual([["garage", ["queue"]], ["pit", ["before", "after"]]]);
  });

  it("makes no step value when nothing is recorded", () => {
    delete process.env.CLARIFYDOC_RECORD_SEAM;
    let made = 0;
    runUnit("garage", { cars: [] }, { ts: () => recordStep("queue", () => made++), rust: () => undefined });
    expect(made).toBe(0);
    expect(files()).toEqual([]);
  });
});
