/**
 * Pieces of the analysis that have two implementations, one in TypeScript and one in Rust, and which of the two runs.
 *
 * A *unit* is a piece that moves as a whole. Its input and its output are plain data, and the one function that takes
 * the first and gives the second (its *seam*) calls {@link runUnit}, which picks the implementation. That function is
 * the exported one, so whatever calls the unit, a test included, goes through the switch.
 *
 * `CLARIFYDOC_ENGINE` picks for every unit, and worker threads inherit it: `ts` or `rust` runs that implementation,
 * `both` runs the two on the same input and fails the analysis when they differ in their output or in what they did
 * to the input, naming the unit. Unset, each unit runs its default.
 *
 * Which units ran in Rust is part of the incremental cache's stamp (`extractorStamp` in manifest.ts), also when Rust
 * is their default: a run whose units run otherwise than those of the run that wrote the cache starts anew.
 *
 * `CLARIFYDOC_RECORD_SEAM=<folder>` writes every call of a unit down as a test case (seam-recorder.ts).
 */
import { compareJson, type Shape, type ShapeTable } from "./canonical-json.js";
import { EDGES_SHAPES, LINKER_SHAPES } from "./linker-shapes.js";
import { hasNativeModule } from "./native-module.js";
import { messageOf, recordCall, unrecorded } from "./seam-recorder.js";
import { shortened } from "./cut-text.js";
import { byOrdinalKey } from "./ordinal.js";
import { manifestFor, REGISTERED_LANGUAGES } from "../extractors/registry.js";
import { ownValue } from "../extractors/shared/own-value.js";

/**
 * What a unit's data looks like: which of its objects are records, whose keys have no order. An object it does not
 * describe is compared in the order of its keys. `readShapes` (scripts/lib/type-shapes.mjs) makes them from the types.
 */
export interface UnitShapes {
  input?: Shape;
  output?: Shape;
  /** The values of the steps the unit records inside a call, by name. */
  steps?: Readonly<Record<string, Shape>>;
  /** The named shapes the others refer to. */
  table?: ShapeTable;
}

export interface EngineUnit {
  description: string;
  default: "ts" | "rust";
  shapes?: UnitShapes;
  /** Throws where something is not there that the Rust implementation needs. Asked before every run that is not TypeScript's alone. */
  require?: () => void;
}

/** Throws unless the module of a unit is there. Once it is, the disk is not asked again: a unit may run for every file. */
function needsModule(name: string, what: string): () => void {
  let there = false;
  return () => {
    there ||= hasNativeModule(name);
    if (!there) throw new Error(`CLARIFYDOC_ENGINE asks for ${what} in Rust, and native/${name}.wasm is not built: run \`node scripts/build-engine.mjs\`, then build the CLI, or unset the variable`);
  };
}

/** The modules that read files, each named by a language (`readInRust`). */
const readerModules = (): string[] => [...new Set(REGISTERED_LANGUAGES.flatMap((language) => manifestFor(language)?.readInRust ?? []))];

let readers: Array<() => void> | undefined;

/** The units this build has two implementations of, by name (lower case, no comma, colon or plus). */
export const ENGINE_UNITS: Record<string, EngineUnit> = {
  files: {
    description: "a file of a language that a module in Rust reads too, from its text to its JSON (regex-file.ts)",
    default: "ts",
    require: () => {
      for (const needed of (readers ??= readerModules().map((name) => needsModule(name, "the file reader")))) needed();
    },
  },
  edges: {
    description: "what the final links say to the graphs, on the session of the linker (edges-from-links.ts)",
    default: "ts",
    shapes: EDGES_SHAPES,
    require: needsModule("linker", "the edges of the links"),
  },
  graph: {
    description: "the communities, the topology insights and the blast radius of a project (graph-insights.ts)",
    default: "ts",
    require: needsModule("linker", "the graph insights"),
  },
  linker: {
    description: "the symbol links of a project (link-chain.ts)",
    default: "ts",
    shapes: LINKER_SHAPES,
    require: needsModule("linker", "the linker"),
  },
};

/**
 * The two implementations of a unit. Each may change the input it is given. The one in Rust of a unit that falls back
 * (the `warn` of {@link runUnit}) changes it only once nothing can fail any more: TypeScript goes on with the same input.
 */
export interface UnitImplementations<I, O> {
  ts: (input: I) => O;
  rust: (input: I) => O;
}

export type EngineChoice = "ts" | "rust" | "both";

const ENV = "CLARIFYDOC_ENGINE";

/** What `CLARIFYDOC_ENGINE` says, or undefined when it is unset. A word it does not know is an error, not a default. */
function setting(): EngineChoice | undefined {
  const value = process.env[ENV]?.trim().toLowerCase();
  if (!value) return undefined;
  if (value === "ts" || value === "rust" || value === "both") return value;
  throw new Error(`${ENV} is "${value}": it must be ts, rust or both`);
}

function unitNamed(name: string): EngineUnit {
  const unit = ownValue(ENGINE_UNITS, name);
  if (!unit) throw new Error(`no unit "${name}" in ENGINE_UNITS`);
  return unit;
}

/** Which implementation of the unit runs. */
export function engineOf(name: string): EngineChoice {
  return setting() ?? unitNamed(name).default;
}

/**
 * The units that do not run in TypeScript alone, as one string for the cache stamp (`rust:garage,rust:pit`); empty
 * when all do. A `both` run has a stamp of its own (`both:garage`): reusing a cache would leave its units uncompared.
 */
export function engineStamp(): string {
  const chosen = setting();
  return Object.entries(ENGINE_UNITS)
    .sort(byOrdinalKey(([name]) => name))
    .map(([name, unit]) => ({ name, runs: chosen ?? unit.default }))
    .filter(({ runs }) => runs !== "ts")
    .map(({ name, runs }) => `${runs}:${name}`)
    .join(",");
}

/** Every difference found in this process, in order. */
const found: string[] = [];

/** The two implementations of a unit gave different results. */
export class EngineDifferenceError extends Error {
  override readonly name = "EngineDifferenceError";
}

/** Keep a difference another thread found, for {@link engineCheck}. */
export function noteEngineDifferences(messages: readonly string[]): void {
  found.push(...messages);
}

/** The differences found in this thread since the last call: what a worker sends with its answer. */
export function takeEngineDifferences(): string[] {
  return found.splice(0);
}

/** Throws where the engine asked for needs something that is not there: said before a run, not once per file. */
function requireEngine(): void {
  const chosen = setting();
  for (const unit of Object.values(ENGINE_UNITS)) if ((chosen ?? unit.default) !== "ts") unit.require?.();
}

/**
 * What a run asks first: whether the engine asked for is there, which throws, and the check for its end. That one throws
 * once a unit has differed since. A difference is thrown where it is found as well, but most passes of an analysis
 * survive an error of a part, and a run that compares must not.
 */
export function engineCheck(): () => void {
  requireEngine();
  const before = found.length;
  return () => {
    const count = found.length - before;
    if (count > 0) throw new EngineDifferenceError(count === 1 ? found[before]! : `${found[before]!} (the first of ${count} such calls)`);
  };
}

function differ(where: string, what: string): never {
  const message = `the two engines differ in ${where}: ${what}`;
  found.push(message);
  throw new EngineDifferenceError(message);
}

const shown = (value: unknown): string => shortened(value === undefined ? "nothing" : JSON.stringify(value), 80, 77, "...");

function agree(where: string, what: string, a: unknown, b: unknown, shape: Shape | undefined, table: ShapeTable = {}): void {
  const comparison = attempt(() => compareJson(a, b, { limit: 1, table, ...(shape ? { shape } : {}) }));
  if ("error" in comparison) differ(where, `${what} cannot be compared (${messageOf(comparison.error)})`);
  const { differences, fields } = comparison.output;
  const [first] = differences;
  if (!first) return;
  const order = first.kind === "keys" ? "the order of the keys, " : first.kind === "length" ? "the length, " : "";
  const more = [...fields.values()].reduce((sum, n) => sum + n, 0) - 1;
  differ(where, `${what} at ${first.path}, ${order}${shown(first.a)} in TypeScript and ${shown(first.b)} in Rust${more > 0 ? `, and ${more} more` : ""}`);
}

/**
 * Compares, where `both` run, what each implementation of an earlier unit left on its own side and a later unit starts
 * from: it is no part of that unit's input.
 */
export function agreeBetween(where: string, what: string, ts: unknown, rust: unknown, shape?: Shape): void {
  agree(where, what, ts, rust, shape);
}

type Outcome<O> = { output: O } | { error: unknown };

function attempt<O>(run: () => O): Outcome<O> {
  try {
    return { output: run() };
  } catch (error) {
    return { error };
  }
}

/**
 * Run a unit with the implementation `CLARIFYDOC_ENGINE` picks. A unit runs in one go: what it returns is no promise.
 *
 * Under `both` the Rust implementation gets a copy of the input, so the two start from the same data, and what
 * TypeScript gave is what the caller goes on with. Where both fail with the same message, that error is the unit's:
 * the message ends up in the output of an analysis.
 *
 * With a `warn`, a unit whose Rust implementation fails under `rust` is run by TypeScript, and `warn` is told why once.
 * Under `both` that failure is a difference all the same. `of` says which of many inputs this one is, a file's path: a
 * difference names it behind the unit.
 */
export function runUnit<I, O>(name: string, input: I, implementations: UnitImplementations<I, O>, warn?: (why: string) => void, of?: string): O {
  const { shapes = {}, require } = unitNamed(name);
  const engine = engineOf(name);
  if (engine !== "ts") require?.();
  if (engine !== "both") {
    return recordCall(name, shapes, input, () => {
      if (engine === "ts" || !warn) return implementations[engine](input);
      const rust = attempt(() => implementations.rust(input));
      if ("output" in rust) return rust.output;
      warn(messageOf(rust.error));
      return implementations.ts(input);
    });
  }

  const where = `unit "${name}"${of === undefined ? "" : `, ${of}`}`;
  const copy = attempt(() => structuredClone(input));
  if ("error" in copy) differ(where, `its input is no plain data (${messageOf(copy.error)})`);
  const ts = attempt(() => recordCall(name, shapes, input, () => implementations.ts(input)));
  const rust = attempt(() => unrecorded(() => implementations.rust(copy.output)));
  if ("error" in ts) {
    if (!("error" in rust)) differ(where, `only TypeScript fails (${messageOf(ts.error)})`);
    const [mine, other] = [messageOf(ts.error), messageOf(rust.error)];
    if (mine !== other) differ(where, `both fail, with ${shown(mine)} in TypeScript and ${shown(other)} in Rust`);
    throw ts.error;
  }
  if ("error" in rust) differ(where, `only Rust fails (${messageOf(rust.error)})`);
  agree(where, "its output", ts.output, rust.output, shapes.output, shapes.table);
  agree(where, "what it did to its input,", input, copy.output, shapes.input, shapes.table);
  return ts.output;
}
