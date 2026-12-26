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
 * - `links-13-rows.ndjson`: `LinkerOutput.links`; `output.json`: everything else of the output;
 * - `times.json`: how long the run took, in milliseconds, the writing left out. Not part of the hash.
 */
import { createHash, type Hash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { threadId } from "node:worker_threads";
import type { Language, SymbolLink } from "../types/analysis.js";
import type { LinkerInput, LinkerOutput, LinkerWatch } from "./linker-boundary.js";
import { EXTRACTOR_VERSION } from "./manifest.js";
import { pluginFactsTable } from "./plugin-facts.js";
import { notRecorded, recordingFolder } from "./seam-recorder.js";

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
}

/** The folder under the one the switch names, by the function a recording holds a run of. */
export const RECORDINGS = "linkProject";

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
    };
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

  output({ links, ...rest }: LinkerOutput): void {
    this.#attempt(() => {
      this.#links("13-rows", links);
      this.#json("output", rest);
    });
  }

  #links(step: string, links: readonly SymbolLink[]): void {
    this.#list(`links-${step}`, links);
  }

  /** The time of the run so far, in milliseconds. */
  #elapsed(): number {
    return Math.round(performance.now() - this.#started - this.#writing);
  }

  /** Gives the recording its name. */
  keep(): void {
    const whole = this.#elapsed();
    this.#attempt(() => {
      this.#json("meta", this.#meta);
      const parts = [...this.#hashes].map(([name, hash]) => `${name} ${hash}\n`).sort();
      const name = createHash("sha256").update(parts.join("")).digest("hex").slice(0, 24);
      writeFileSync(join(this.#partial, "times.json"), `${JSON.stringify({ whole })}\n`);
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
