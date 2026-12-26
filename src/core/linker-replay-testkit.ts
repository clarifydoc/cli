import { closeSync, openSync, readFileSync, readSync } from "node:fs";
import { join } from "node:path";
import type { CallInfo, FileAnalysis, FunctionInfo, SymbolLink } from "../types/analysis.js";
import { canonicalText } from "./canonical-json.js";
import { cutText } from "./cut-text.js";
import { linkChain } from "./link-chain.js";
import type { ChainInput, ChainStep, LinkerInput, LinkerOutput, LinkerRun, LinkerWatch, LinkStep } from "./linker-boundary.js";
import type { RecordedRun, RecordedState, RecordingMeta } from "./linker-recording.js";
import { placesOf, tableLines, type Place } from "./linker-tables.js";
import { linkProject, type LoneBody } from "./symbol-linker.js";

/**
 * Reads what `linker-recording.ts` wrote and runs it again: for the tests, and for a check of a recording made of a large
 * project. Not imported by the product.
 */

/** A recorded run of the linker and the steps after it, its input and output as data. */
export interface Recording {
  folder: string;
  meta: RecordingMeta;
  input: ChainInput;
  /** Of the linker alone. */
  output: LinkerOutput;
  /** The list the steps after it leave. */
  links: SymbolLink[];
}

/** JSON this engine wrote. Half a character comes back as half a one: a replay that got something else would show a difference. */
const parsed = <T>(json: string): T => JSON.parse(json) as T;

/** As much of a text as a difference shows. */
const shown = (text: string | undefined): string | undefined => text && cutText(text, 300);

export const readJson = <T>(folder: string, name: string): T => parsed(readFileSync(join(folder, `${name}.json`), "utf8"));

/** The lines of an `.ndjson` part, one at a time: a part can be longer than one string can. */
export function* linesOf(folder: string, name: string): Generator<string> {
  const file = openSync(join(folder, `${name}.ndjson`), "r");
  try {
    // The start of a line that is not read to its end yet, in pieces: a piece ends inside a character at times.
    let held: Buffer[] = [];
    for (;;) {
      const chunk = Buffer.allocUnsafe(1 << 20);
      const bytes = chunk.subarray(0, readSync(file, chunk));
      if (bytes.length === 0) break;
      let from = 0;
      for (let to = bytes.indexOf(10); to >= 0; to = bytes.indexOf(10, from)) {
        const rest = bytes.subarray(from, to);
        yield (held.length > 0 ? Buffer.concat([...held, rest]) : rest).toString("utf8");
        held = [];
        from = to + 1;
      }
      if (from < bytes.length) held.push(bytes.subarray(from));
    }
  } finally {
    closeSync(file);
  }
}

/** Each line of an `.ndjson` part as what it says. */
export const readList = <T>(folder: string, name: string): T[] => Array.from(linesOf(folder, name), (line) => parsed<T>(line));

/** What went into a recorded run. */
export function readInput(folder: string): Pick<Recording, "meta" | "input"> {
  const meta = readJson<RecordingMeta>(folder, "meta");
  const packages = readJson<LinkerInput["packages"] | null>(folder, "packages");
  return {
    meta,
    input: {
      analyses: readList<FileAnalysis>(folder, "analyses"),
      subProjects: readJson(folder, "sub-projects"),
      testDirectories: meta.testDirectories,
      wants: meta.wants,
      ...(packages ? { packages } : {}),
      packageKeys: readJson(folder, "package-keys"),
      ...(meta.loopOrder ? { loopOrder: meta.loopOrder } : {}),
      pendingLinks: readList(folder, "pending-links"),
    },
  };
}

export function readRecording(folder: string): Recording {
  return {
    folder,
    ...readInput(folder),
    output: { links: readList(folder, "links-13-rows"), ...readJson<Omit<LinkerOutput, "links">>(folder, "output") },
    links: readList(folder, "links-16-dispatch"),
  };
}

/** A recorded input for one run: the steps after the linker write into the analyses and the pending links. */
const forOneRun = (input: ChainInput): ChainInput => ({ ...input, analyses: structuredClone(input.analyses), pendingLinks: structuredClone(input.pendingLinks) });

/** Runs the linker and the steps after it on a recorded input. Gives where what comes out is not what was recorded. */
export function replayOutput({ input, output, links }: Recording): string[] {
  const differences: string[] = [];
  const hold = (what: string, now: readonly unknown[], recorded: readonly unknown[]): void => {
    for (let i = 0; i < Math.max(now.length, recorded.length); i++) {
      const [a, b] = [JSON.stringify(now[i]), JSON.stringify(recorded[i])];
      if (a !== b) differences.push(`${what} ${i}: ${shown(a)} instead of ${shown(b)}`);
    }
  };
  const last = linkChain(forOneRun(input), {
    output({ links: now, ...rest }) {
      const { links: recorded, ...recordedRest } = output;
      hold("link of the linker", now, recorded);
      hold("output of the linker", [rest], [recordedRest]);
    },
  });
  hold("link", last.links, links);
  return differences;
}

/** Whether two JSON texts say the same, whatever order their keys have. */
const sameText = (a: string, b: string): boolean => a === b || canonicalText(parsed(a)) === canonicalText(parsed(b));

/** Puts `values` in the place of what `list` holds. */
function refill<T>(list: T[], values: readonly T[]): void {
  list.length = 0;
  for (const value of values) list.push(value);
}

/** The records of a run by their place, and the other way round. */
class Placed {
  readonly #analyses: Map<string, FileAnalysis>;
  readonly #paths: string[];

  constructor(input: LinkerInput, analyses: readonly FileAnalysis[]) {
    this.#paths = input.analyses.map((a) => a.filePath);
    this.#analyses = new Map(analyses.map((a) => [a.filePath, a]));
  }

  at<T>(place: Place): T {
    const [line, ...way] = place.split(".");
    const found = way.reduce<unknown>((held, key) => (held as Record<string, unknown> | undefined)?.[key], this.#analyses.get(this.#paths[Number(line)]!));
    if (found === undefined) throw new Error(`nothing is at ${place}`);
    return found as T;
  }
}

/**
 * Runs the linker and the steps after it on a recorded input, and after each step holds what it left against what the
 * recording says, then puts the recorded links and state in its place: each step works on what was written down, so it
 * shows whether that is all a step needs. Gives the differences, none when each step does what it did.
 */
export function replaySteps({ folder, meta, input: recordedInput }: Recording): string[] {
  const input = forOneRun(recordedInput);
  const differences: string[] = [];
  const state = readJson<RecordedState>(folder, "state");
  let settled: string[] = [];
  let places: ReadonlyMap<object, Place> = new Map();
  const hold = (step: LinkStep | ChainStep, what: string, now: unknown, recorded: unknown): void => {
    const [a, b] = [JSON.stringify(now), JSON.stringify(recorded)];
    if (!sameText(a, b)) differences.push(`${step}, ${what}: ${shown(a)} instead of ${shown(b)}`);
  };
  linkChain(input, {
    dispatch(links) {
      hold("16-dispatch", "links of the dispatch resolvers", links, readList(folder, "dispatch-links"));
    },
    chain(step, links, { droppedRoutes } = {}) {
      const recorded = readList<SymbolLink>(folder, `links-${step}`);
      hold(step, "links", links.length, recorded.length);
      recorded.forEach((link, i) => links[i] && hold(step, `link ${i}`, links[i], link));
      refill(links, recorded);
      if (step === "14-merged") places = placesOf(input.analyses.map((a) => a.filePath), input.analyses);
      if (droppedRoutes) hold(step, "routes taken out", droppedRoutes.map((route) => places.get(route)), state.droppedRoutes);
    },
    list(step, links, live, { overrides, instances, overloaded } = {}) {
      const placed = new Placed(input, live.analyses);
      const now = overrides ? [...links, ...overrides] : [...links];
      const recorded = readList<SymbolLink>(folder, `links-${step}`);
      const calls = readJson<Array<Place | null>>(folder, `links-${step}.calls`);
      hold(step, "links", now.length, recorded.length);
      recorded.forEach((link, i) => {
        const call = calls[i] ? placed.at<CallInfo>(calls[i]) : null;
        if (now[i]) {
          hold(step, `link ${i}`, now[i], link);
          // The text, not the record: a call two places of the input share has one place in a recording, and two copies here.
          hold(step, `the call of link ${i}`, live.callOf.get(now[i]!) ?? null, call);
        }
        if (call) live.callOf.set(link, call);
      });
      if (overrides) {
        refill(links, recorded.slice(0, meta.fanouts));
        refill(overrides, recorded.slice(meta.fanouts));
      } else refill(links, recorded);

      settled = state.settledTwins[step] ?? settled;
      hold(step, "settled twins", [...(live.settledTwins ?? [])], settled);
      live.settledTwins = settled.length > 0 ? new Set(settled) : undefined;
      if (step === "03-loop") hold(step, "attribute writes", live.attributeWrites ?? null, state.attributeWrites ?? null);
      if (instances) {
        const bodies = state.loneBody.map(([method, body]): [string, LoneBody] => [method, { ...body, member: placed.at<FunctionInfo>(body.member) }]);
        hold(step, "lone bodies", [...instances.loneBody], bodies);
        hold(step, "members of instances", [...instances.members], state.members);
        instances.loneBody = new Map(bodies);
        instances.members = new Set(state.members);
      }
      if (overloaded) {
        hold(step, "overloaded", links.flatMap((_, i) => (overloaded.has(now[i]!) ? [i] : [])), state.overloaded);
        overloaded.clear();
        for (const i of state.overloaded) overloaded.add(links[i]!);
      }
    },
  });
  return differences;
}

/** Ends a run of the linker that has shown what it was started for. */
class Enough extends Error {}

/** Builds the linker's indexes from `input`, hands them over and resolves nothing. */
function withIndexes(input: LinkerInput, use: NonNullable<LinkerWatch["ready"]>): void {
  try {
    linkProject(input, {}, {
      ready(context, again) {
        use(context, again);
        throw new Enough();
      },
    });
  } catch (error) {
    if (!(error instanceof Enough)) throw error;
  }
}

/** Builds the linker's indexes from a recorded input. Gives where they are not the recorded tables, a line of each table. */
export function replayTables({ folder, meta, input }: Recording): string[] {
  const differences: string[] = [];
  withIndexes(input, (context) => {
    const recorded = new Set(Object.keys(meta.lines).filter((name) => name.startsWith("tables/")));
    for (const [table, lines] of tableLines(context, placesOf(input.analyses.map((a) => a.filePath), context.analyses))) {
      const name = `tables/${table}`;
      const [now, then] = [[...lines], recorded.delete(name) ? [...linesOf(folder, name)] : []];
      const at = Array.from({ length: Math.max(now.length, then.length) }).findIndex((_, i) => now[i] !== then[i]);
      if (at >= 0) differences.push(`${name}, line ${at + 1}: ${shown(now[at])} instead of ${shown(then[at])}`);
    }
    for (const name of recorded) differences.push(`${name} is not built`);
  });
  return differences;
}

/** Builds the linker's indexes from a recorded input and repeats each recorded run on them. Gives the differences. */
export function replayRuns({ folder, input }: Recording): string[] {
  const differences: string[] = [];
  withIndexes(input, ({ analyses }, again) => {
    const placed = new Placed(input, analyses);
    for (const line of linesOf(folder, "runs")) {
      const { at, call = placed.at<CallInfo>(at!), tail, written, extra = 0, link: recorded, ...run } = parsed<RecordedRun>(line);
      const { link, extra: kept } = again({ ...run, call, reference: !!run.reference, tailHead: tail, receiverWrittenIn: written, unrepeatable: false, extra, link: null } satisfies LinkerRun);
      const [a, b] = [JSON.stringify({ link, extra: kept }), JSON.stringify({ link: recorded, extra })];
      if (!sameText(a, b)) differences.push(`run ${run.n}, ${call.name} in ${run.file}: ${shown(a)} instead of ${shown(b)}`);
    }
  });
  return differences;
}
