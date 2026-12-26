import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { FileAnalysis, SymbolLink } from "../types/analysis.js";
import type { LinkerInput, LinkerOutput } from "./linker-boundary.js";
import type { RecordingMeta } from "./linker-recording.js";

/**
 * Reads what `linker-recording.ts` wrote and runs it again: for the tests, and for a check of a recording made of a large
 * project. Not imported by the product.
 */

/** A recorded run of the linker, its input and output as data. */
export interface Recording {
  folder: string;
  meta: RecordingMeta;
  input: LinkerInput;
  output: LinkerOutput;
}

const readJson = <T>(folder: string, name: string): T => JSON.parse(readFileSync(join(folder, `${name}.json`), "utf8")) as T;

/** The lines of an `.ndjson` part, one at a time: a part can be longer than one string can. */
export function* linesOf(folder: string, name: string): Generator<string> {
  const bytes = readFileSync(join(folder, `${name}.ndjson`));
  for (let from = 0; from < bytes.length; ) {
    const to = bytes.indexOf(10, from);
    yield bytes.toString("utf8", from, to);
    from = to + 1;
  }
}

/** Each line of an `.ndjson` part as what it says. */
export const readList = <T>(folder: string, name: string): T[] => Array.from(linesOf(folder, name), (line) => JSON.parse(line) as T);

export function readRecording(folder: string): Recording {
  const meta = readJson<RecordingMeta>(folder, "meta");
  const packages = readJson<LinkerInput["packages"] | null>(folder, "packages");
  return {
    folder,
    meta,
    input: {
      analyses: readList<FileAnalysis>(folder, "analyses"),
      subProjects: readJson(folder, "sub-projects"),
      testDirectories: meta.testDirectories,
      wants: meta.wants,
      ...(packages ? { packages } : {}),
      ...(meta.loopOrder ? { loopOrder: meta.loopOrder } : {}),
    },
    output: { links: readList<SymbolLink>(folder, "links-13-rows"), ...readJson<Omit<LinkerOutput, "links">>(folder, "output") },
  };
}
