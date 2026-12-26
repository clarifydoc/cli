/**
 * Writes the analyzer's run of the symbol linker, with the steps after it (`linkChain`), down: what went in and what
 * came out. `CLARIFYDOC_RECORD_SEAM=<folder>` turns it on, as it does for the units of engine-switch.ts. A run over a
 * large project is longer than one string can be, so a recording is a folder of part files written in pieces,
 * `<folder>/linkProject/<hash of the parts>/`: the same run recorded twice by one build is one folder. It is there
 * whole or not at all, and a recording that fails (a full disk) says so and leaves the run alone.
 *
 * `.ndjson` is one JSON text a line. The keys of an object stand in the order they have in memory.
 *
 * - `meta.json` ({@link RecordingMeta}): the parts of the input that are small, the engine, how many lines each part has;
 * - `analyses.ndjson`: `LinkerInput.analyses`, in the order the caller holds them in;
 * - `sub-projects.json`, `packages.json` (null where the input names none), `plugin-facts.json` (`pluginFactsTable` of the
 *   languages of the analyses), `pending-links.ndjson`: the rest of what goes in;
 * - `tables/<name>.ndjson`: the indexes the calls are resolved with (linker-tables.ts);
 * - `runs.ndjson` ({@link RecordedRun}): each call resolved from scratch, in the order of its number, those of steps after
 *   the loop among them;
 * - `links-<step>.ndjson` ({@link LinkStep}): the whole list of links as it stands after the step; `08-fanouts` is not that
 *   list but the links an interface's methods get, then those of an abstract class's, which join it at step 10. The links
 *   `04-extra` has more than `03-loop` are those a resolution keeps beside its own;
 * - `links-<step>.calls.json`: for each link of a list of the linker the {@link Place} of the call it was made for, or null;
 * - `dispatch-links.ndjson`: what the dispatch resolvers found, repeats and all; `links-16-dispatch` is the list with it,
 *   the last one;
 * - `state.json` ({@link RecordedState}): what else a step leaves for the ones after it;
 * - `output.json`: the output of the linker without its links, which are `links-13-rows`;
 * - `times.json` ({@link RecordedTimes}): not part of the hash.
 */
import { createHash, type Hash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { threadId } from "node:worker_threads";
import type { CallInfo, Language, SymbolLink } from "../types/analysis.js";
import { cutText } from "./cut-text.js";
import type { ChainInput, ChainResults, ChainStep, LinkerInput, LinkerOutput, LinkerRun, LinkerState, LinkerWatch, LinkStep, StepResults } from "./linker-boundary.js";
import { placesOf, tableLines, type Place } from "./linker-tables.js";
import { EXTRACTOR_VERSION } from "./manifest.js";
import { pluginFactsTable } from "./plugin-facts.js";
import { notRecorded, recordingFolder } from "./seam-recorder.js";
import type { AttributeWriteSite, LinkContext, LoneBody } from "./symbol-linker.js";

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
  /** The routes step 15 took out. */
  droppedRoutes: Place[];
}

/** `times.json` of a recording: milliseconds, the writing left out. What each run costs to be told of is in them. */
export interface RecordedTimes {
  /** Building the indexes. */
  indexes: number;
  /** The loop over the files that resolves their calls. */
  loop: number;
  /** The linker, those two in it. */
  linker: number;
  /** The linker and the steps after it. */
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
  runs: Partial<Record<LinkStep | ChainStep, number>>;
  /** How many of `links-08-fanouts` are an interface's; the rest are an abstract class's. */
  fanouts: number;
  /** How long the list of links is once a function has done its part of a step (`LinkerWatch.within`). */
  within: Record<string, number>;
}

/** The folder under the one the switch names, by the function a recording is about. */
export const RECORDINGS = "linkProject";

const RUNS = "runs.ndjson";
const TABLES = "tables";

function* jsonLines(values: readonly unknown[]): Generator<string> {
  for (const value of values) yield JSON.stringify(value);
}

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
  readonly #times: RecordedTimes = { indexes: 0, loop: 0, linker: 0, whole: 0 };
  readonly #state: RecordedState = { settledTwins: {}, loneBody: [], members: [], overloaded: [], droppedRoutes: [] };
  /** The caller's files, in the order of `analyses.ndjson`. */
  readonly #files: readonly string[];
  #places: ReadonlyMap<object, Place> = new Map();
  #runs?: Part;
  /** How many calls had settled a twin when last asked. */
  #settled = 0;
  #failed = false;

  constructor(folder: string, input: ChainInput) {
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
    this.#files = input.analyses.map((a) => a.filePath);
    this.#attempt(() => {
      mkdirSync(join(this.#partial, TABLES), { recursive: true });
      this.#list("analyses", input.analyses);
      this.#json("sub-projects", input.subProjects ?? []);
      this.#json("packages", input.packages ?? null);
      this.#json("package-keys", input.packageKeys ?? null);
      this.#json("plugin-facts", pluginFactsTable(this.#meta.languages));
      this.#list("pending-links", input.pendingLinks);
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

  #lines(name: string, lines: Iterable<string>): void {
    const part = this.#part(`${name}.ndjson`);
    for (const line of lines) part.line(line);
    this.#end(`${name}.ndjson`);
  }

  #list(name: string, values: readonly unknown[]): void {
    this.#lines(name, jsonLines(values));
  }

  ready(context: LinkContext): void {
    this.#times.indexes = this.#elapsed();
    this.#attempt(() => {
      this.#places = placesOf(this.#files, context.analyses);
      for (const [name, lines] of tableLines(context, this.#places)) this.#lines(`${TABLES}/${name}`, lines);
      this.#runs = this.#part(RUNS);
    });
  }

  /** The place of a record the linker took from its input. */
  #placeOf(record: object): Place {
    const place = this.#places.get(record);
    if (place === undefined) throw new Error(`no record of the input: ${cutText(JSON.stringify(record), 200)}`);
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
    this.#times.linker = this.#elapsed();
    this.#attempt(() => this.#json("output", rest));
  }

  dispatch(links: readonly SymbolLink[]): void {
    this.#attempt(() => this.#list("dispatch-links", links));
  }

  chain(step: ChainStep, links: readonly SymbolLink[], { droppedRoutes }: ChainResults = {}): void {
    this.#attempt(() => {
      this.#meta.runs[step] = this.#runs!.lines;
      this.#list(`links-${step}`, links);
      if (droppedRoutes) this.#state.droppedRoutes = droppedRoutes.map((route) => this.#placeOf(route));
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
      this.#end(RUNS);
      this.#json("state", this.#state);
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

/** Runs the linker and the steps after it, and writes the run down when recording is on: `run` then gets the recording as what looks on. */
export function recorded<T>(input: ChainInput, run: (watch?: LinkerWatch) => T): T {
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
