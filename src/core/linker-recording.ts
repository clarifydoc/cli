/**
 * Writes the analyzer's run of the symbol linker (`linkProject`) down: what went in and what came out.
 * `CLARIFYDOC_RECORD_SEAM=<folder>` turns it on, as it does for the units of engine-switch.ts. A run over a large project
 * is longer than one string can be, so a recording is a folder of part files, `<folder>/linkProject/<hash of the parts>/`, written in pieces: the same run
 * recorded twice by one build is one folder. It is there whole or not at all, and a recording that fails (a full disk)
 * says so and leaves the run alone.
 *
 * `.ndjson` is one JSON text a line. The keys of an object stand in the order they have in memory.
 *
 * - `meta.json` ({@link RecordingMeta}): the parts of the input that are small, the engine, how many lines each part has;
 * - `analyses.ndjson`: `LinkerInput.analyses`, in the order the caller holds them in;
 * - `sub-projects.json`, `packages.json` (null where the input names none), `plugin-facts.json` (`pluginFactsTable` of the
 *   languages of the analyses): the rest of what the linker reads;
 * - `runs.ndjson` ({@link RecordedRun}): each call resolved from scratch, in the order of its number, those of steps after
 *   the loop among them;
 * - `links-<step>.ndjson` ({@link LinkStep}): the whole list of links as it stands after the step; `08-fanouts` is not that
 *   list but the links an interface's methods get, then those of an abstract class's, which join it at step 10. The links
 *   `04-extra` has more than `03-loop` are those a resolution keeps beside its own;
 * - `links-<step>.calls.json`: for each link of the list the {@link Place} of the call it was made for, or null;
 * - `state.json` ({@link RecordedState}): what else a step leaves for the ones after it;
 * - `output.json`: the output without its links, which are `links-13-rows`;
 * - `times.json` ({@link RecordedTimes}): not part of the hash.
 */
import { createHash, type Hash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { threadId } from "node:worker_threads";
import type { CallInfo, FileAnalysis, Language, SymbolLink } from "../types/analysis.js";
import type { LinkerInput, LinkerOutput, LinkerRun, LinkerState, LinkerWatch, LinkStep, StepResults } from "./linker-boundary.js";
import { EXTRACTOR_VERSION } from "./manifest.js";
import { pluginFactsTable } from "./plugin-facts.js";
import { notRecorded, recordingFolder } from "./seam-recorder.js";
import type { AttributeWriteSite, LoneBody } from "./symbol-linker.js";

/**
 * Where a record of the input is: `12.functions.3.calls.4` is the fifth call of the fourth function of the file on line
 * 12 of `analyses.ndjson`, all counted from 0. That is the caller's order, not the path order the linker works in.
 */
export type Place = string;

/** A line of `runs.ndjson`: a {@link LinkerRun} with what is empty left out. */
export interface RecordedRun {
  n: number;
  file: string;
  symbol: string;
  /** The place of the call, or the call itself where the linker made it. */
  at?: Place;
  call?: CallInfo;
  reference?: true;
  /** `LinkerRun.tailHead`. */
  tail?: string;
  /** `LinkerRun.receiverWrittenIn`. */
  written?: string;
  resolving?: string[];
  extra?: number;
  /** As the run gave it. */
  link: SymbolLink | null;
}

/** `state.json` of a recording. */
export interface RecordedState {
  /** `LinkerState.attributeWrites` after the loop. */
  attributeWrites?: readonly AttributeWriteSite[];
  /** `LinkerState.settledTwins` after the loop, and after each later step it grew in. */
  settledTwins: Partial<Record<LinkStep, string[]>>;
  /** `AnonymousInstances.loneBody`, the member by its place. */
  loneBody: Array<[string, Omit<LoneBody, "member"> & { member: Place }]>;
  /** `AnonymousInstances.members`. */
  members: string[];
  /** The links of overloaded methods, as positions in `links-12-overloads`. */
  overloaded: number[];
}

/** `times.json` of a recording: milliseconds, the writing left out. What each run costs to be told of is in them. */
export interface RecordedTimes {
  /** Building the indexes. */
  indexes: number;
  /** The loop over the files that resolves their calls. */
  loop: number;
  /** The whole run. */
  whole: number;
}

/** `meta.json` of a recording. */
export interface RecordingMeta {
  format: 1;
  /** `EXTRACTOR_VERSION` of the build that wrote it. */
  engine: string;
  /** The languages of the analyses, sorted: the plugins a replay loads. */
  languages: Language[];
  testDirectories: readonly string[];
  wants: NonNullable<LinkerInput["wants"]>;
  loopOrder?: readonly number[];
  /** The number of lines of each `.ndjson` part. */
  lines: Record<string, number>;
  /** How many runs there were by the end of each step. */
  runs: Partial<Record<LinkStep, number>>;
  /** How many of `links-08-fanouts` are an interface's; the rest are an abstract class's. */
  fanouts: number;
  /** How long the list of links is once a function has done its part of a step (`LinkerWatch.within`). */
  within: Record<string, number>;
}

/** The folder under the one the switch names, by the function a recording holds a run of. */
export const RECORDINGS = "linkProject";

const RUNS = "runs.ndjson";

/** A part being written. */
class Part {
  lines = 0;
  readonly #file: number;
  readonly #hash: Hash = createHash("sha256");
  #held: string[] = [];
  #length = 0;

  constructor(path: string) {
    this.#file = openSync(path, "wx");
  }

  text(text: string): void {
    this.#held.push(text);
    this.#length += text.length;
    if (this.#length > 8_000_000) this.#flush();
  }

  line(text: string): void {
    this.lines++;
    this.text(`${text}\n`);
  }

  #flush(): void {
    const bytes = Buffer.from(this.#held.join(""));
    this.#hash.update(bytes);
    writeFileSync(this.#file, bytes);
    this.#held = [];
    this.#length = 0;
  }

  /** The hash of what the part holds. */
  end(): string {
    this.#flush();
    closeSync(this.#file);
    return this.#hash.digest("hex");
  }

  close(): void {
    closeSync(this.#file);
  }
}

let recordings = 0;

/** A recording being written: a watch that keeps what it is told. */
class LinkerRecording implements LinkerWatch {
  readonly #started = performance.now();
  /** The time spent on the recording itself. */
  #writing = 0;
  readonly #folder: string;
  readonly #partial: string;
  readonly #meta: RecordingMeta;
  readonly #hashes = new Map<string, string>();
  readonly #open = new Map<string, Part>();
  readonly #times: RecordedTimes = { indexes: 0, loop: 0, whole: 0 };
  readonly #state: RecordedState = { settledTwins: {}, loneBody: [], members: [], overloaded: [] };
  readonly #lineOf: ReadonlyMap<string, number>;
  /** The place of each call and each method. */
  readonly #places = new Map<object, Place>();
  #runs?: Part;
  /** How many calls had settled a twin when last asked. */
  #settled = 0;
  #failed = false;

  constructor(folder: string, input: LinkerInput) {
    this.#folder = join(folder, RECORDINGS);
    this.#partial = join(this.#folder, `${process.pid}-${threadId}-${recordings++}.partial`);
    this.#meta = {
      format: 1,
      engine: EXTRACTOR_VERSION,
      languages: [...new Set(input.analyses.map((a) => a.language))].sort(),
      testDirectories: input.testDirectories,
      wants: input.wants ?? {},
      ...(input.loopOrder ? { loopOrder: input.loopOrder } : {}),
      lines: {},
      runs: {},
      fanouts: 0,
      within: {},
    };
    this.#lineOf = new Map(input.analyses.map((a, line) => [a.filePath, line]));
    this.#attempt(() => {
      mkdirSync(this.#partial, { recursive: true });
      this.#list("analyses", input.analyses);
      this.#json("sub-projects", input.subProjects ?? []);
      this.#json("packages", input.packages ?? null);
      this.#json("plugin-facts", pluginFactsTable(this.#meta.languages));
    });
  }

  /** Does a piece of the writing; the first that fails is the end of the recording, and of nothing else. */
  #attempt(write: () => void): void {
    if (this.#failed) return;
    const from = performance.now();
    try {
      write();
    } catch (error) {
      this.drop();
      notRecorded("a run of the symbol linker", error);
    }
    this.#writing += performance.now() - from;
  }

  #part(name: string): Part {
    const part = new Part(join(this.#partial, name));
    this.#open.set(name, part);
    return part;
  }

  #end(name: string): void {
    const part = this.#open.get(name)!;
    this.#hashes.set(name, part.end());
    this.#open.delete(name);
    if (name.endsWith(".ndjson")) this.#meta.lines[name.slice(0, -".ndjson".length)] = part.lines;
  }

  #json(name: string, value: unknown): void {
    this.#part(`${name}.json`).line(JSON.stringify(value));
    this.#end(`${name}.json`);
  }

  #list(name: string, values: readonly unknown[]): void {
    const part = this.#part(`${name}.ndjson`);
    for (const value of values) part.line(JSON.stringify(value));
    this.#end(`${name}.ndjson`);
  }

  ready({ analyses }: LinkerState): void {
    this.#times.indexes = this.#elapsed();
    this.#attempt(() => {
      for (const analysis of analyses) this.#place(analysis, String(this.#lineOf.get(analysis.filePath)));
      this.#runs = this.#part(RUNS);
    });
  }

  /** Notes where the calls and methods of a file are. Two places can hold one record: the first names it. */
  #place(analysis: FileAnalysis, line: string): void {
    const note = (record: object, at: Place): void => {
      if (!this.#places.has(record)) this.#places.set(record, at);
    };
    const callers = (list: ReadonlyArray<{ calls: readonly CallInfo[] }>, at: Place): void =>
      list.forEach((caller, i) => {
        note(caller, `${at}.${i}`);
        caller.calls.forEach((call, k) => note(call, `${at}.${i}.calls.${k}`));
      });
    callers(analysis.functions, `${line}.functions`);
    analysis.classes.forEach((cls, i) => callers(cls.methods, `${line}.classes.${i}.methods`));
    callers(analysis.routes, `${line}.routes`);
    callers(analysis.dataSources, `${line}.dataSources`);
  }

  /** The place of a record the linker took from its input. */
  #placeOf(record: object): Place {
    const place = this.#places.get(record);
    if (place === undefined) throw new Error(`no record of the input: ${JSON.stringify(record).slice(0, 200)}`);
    return place;
  }

  run({ n, file, symbol, call, reference, tailHead: tail, receiverWrittenIn: written, resolving, unrepeatable, extra, link }: LinkerRun): void {
    this.#attempt(() => {
      if (unrepeatable) throw new Error(`run ${n} (${call.name} in ${file}) reads what no recording says`);
      const at = this.#places.get(call);
      const run: RecordedRun = { n, file, symbol, ...(at ? { at } : { call }), ...(reference ? { reference } : {}), tail, written, resolving, ...(extra ? { extra } : {}), link };
      this.#runs!.line(JSON.stringify(run));
    });
  }

  list(step: LinkStep, links: readonly SymbolLink[], state: LinkerState, results: StepResults = {}): void {
    if (step === "03-loop") this.#times.loop = this.#elapsed() - this.#times.indexes;
    this.#attempt(() => {
      const { overrides, instances, overloaded } = results;
      this.#meta.runs[step] = this.#runs!.lines;
      if (overrides) this.#meta.fanouts = links.length;
      const listed = overrides ? [...links, ...overrides] : links;
      this.#list(`links-${step}`, listed);
      this.#json(`links-${step}.calls`, listed.map((link) => {
        const call = state.callOf.get(link);
        return call ? this.#placeOf(call) : null;
      }));
      const kept = this.#state;
      if (step === "03-loop" && state.attributeWrites) kept.attributeWrites = [...state.attributeWrites];
      const settled = state.settledTwins?.size ?? 0;
      if (settled > this.#settled) kept.settledTwins[step] = [...state.settledTwins!];
      this.#settled = settled;
      if (instances) {
        kept.loneBody = [...instances.loneBody].map(([method, body]) => [method, { ...body, member: this.#placeOf(body.member) }]);
        kept.members = [...instances.members];
      }
      if (overloaded) kept.overloaded = links.flatMap((link, i) => (overloaded.has(link) ? [i] : []));
    });
  }

  within(part: string, length: number): void {
    this.#meta.within[part] = length;
  }

  output({ links: _, ...rest }: LinkerOutput): void {
    this.#attempt(() => {
      this.#end(RUNS);
      this.#json("state", this.#state);
      this.#json("output", rest);
    });
  }

  /** The time of the run so far, in milliseconds. */
  #elapsed(): number {
    return Math.round(performance.now() - this.#started - this.#writing);
  }

  /** Gives the recording its name. */
  keep(): void {
    this.#times.whole = this.#elapsed();
    this.#attempt(() => {
      this.#json("meta", this.#meta);
      const parts = [...this.#hashes].map(([name, hash]) => `${name} ${hash}\n`).sort();
      const name = createHash("sha256").update(parts.join("")).digest("hex").slice(0, 24);
      writeFileSync(join(this.#partial, "times.json"), `${JSON.stringify(this.#times)}\n`);
      const named = join(this.#folder, name);
      try {
        renameSync(this.#partial, named);
      } catch (error) {
        // The same run is there already.
        if (!existsSync(named)) throw error;
        rmSync(this.#partial, { recursive: true });
      }
    });
  }

  /** Leaves nothing of it: it is not whole. */
  drop(): void {
    this.#failed = true;
    try {
      for (const part of this.#open.values()) part.close();
      rmSync(this.#partial, { recursive: true, force: true });
    } catch {
      // What made the recording fail is what gets said.
    }
  }
}

/** Runs the linker, and writes the run down when recording is on: `run` then gets the recording as what looks on. */
export function recorded<T>(input: LinkerInput, run: (watch?: LinkerWatch) => T): T {
  const folder = recordingFolder();
  if (!folder) return run();
  const recording = new LinkerRecording(folder, input);
  let done = false;
  try {
    const result = run(recording);
    done = true;
    return result;
  } finally {
    if (done) recording.keep();
    else recording.drop();
  }
}
