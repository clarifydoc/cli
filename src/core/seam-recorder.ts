/**
 * Writes the calls of a unit with two implementations (engine-switch.ts) down as test cases: what went in, what came
 * out, and what the unit named in between. `CLARIFYDOC_RECORD_SEAM=<folder>` turns it on, for a test run as for an
 * analysis; worker threads inherit it. A run that reuses its cache calls no unit for the files it reuses. The cases
 * test one implementation without the rest of the pipeline, and keep what the tests of the other one checked.
 *
 * A case is `<folder>/<unit>/<hash of its text>.json`, canonical JSON (canonical-json.ts): the same call recorded
 * twice, by another thread or in another run, is one file. A copy as JSON has no shared objects: two places that held
 * the same object hold two equal ones, and a unit that tells them apart has to be recorded in another form.
 *
 * The symbol linker is recorded as a folder of files instead (linker-recording.ts): a run of it is too long for one text.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteSync } from "./atomic-write.js";
import { canonicalText, type Shape } from "./canonical-json.js";
import { ownValue } from "../extractors/shared/own-value.js";
import type { UnitShapes } from "./engine-switch.js";

/**
 * A recorded call:
 *
 * - `input` as the call got it, and `inputAfter` when the call changed it;
 * - `steps`, what {@link recordStep} was given during the call, in order;
 * - `output`, or `error` with the message of what the call threw;
 * - `unwritten`, what of all this has no JSON form and is therefore missing, and why. The call itself goes on as it
 *   would unrecorded.
 */
export interface SeamCase {
  unit: string;
  input?: unknown;
  steps?: Array<{ name: string; value: unknown }>;
  inputAfter?: unknown;
  output?: unknown;
  error?: string;
  unwritten?: string[];
}

const ENV = "CLARIFYDOC_RECORD_SEAM";

/** The folder recordings go to, or undefined when recording is off. */
export const recordingFolder = (): string | undefined => process.env[ENV] || undefined;

/** Says that something is missing from the recordings: a recording that fails never fails what it records. */
export const notRecorded = (what: string, error: unknown): void => console.error(`${ENV}: ${what} is not recorded: ${messageOf(error)}`);

/** What a thrown value says. */
export const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

interface Recording {
  shapes: UnitShapes;
  steps: string[];
  unwritten: string[];
}

/** The calls being recorded, the innermost last: a unit may call another. Null: a call that is not to be. */
const open: Array<Recording | null> = [];

/** The text of a part of a call, or null when it has none: that is noted in the case. */
function textOf(call: Recording, part: string, value: () => unknown, shape: Shape | undefined): string | null {
  try {
    return canonicalText(value(), shape, call.shapes.table);
  } catch (error) {
    call.unwritten.push(`${part}: ${messageOf(error)}`);
    return null;
  }
}

/**
 * Record a value a unit has computed inside a call, under a name: a checkpoint for an implementation that gives the
 * right output at the wrong place. Does nothing, and makes no value, when no call is being recorded.
 */
export function recordStep(name: string, value: () => unknown): void {
  const call = open.at(-1);
  if (!call) return;
  const text = textOf(call, `step ${name}`, value, ownValue(call.shapes.steps, name));
  if (text !== null) call.steps.push(`{"name":${JSON.stringify(name)},"value":${text}}`);
}

/** Run the second implementation of a call that is recorded already: its steps are not that call's. */
export function unrecorded<O>(run: () => O): O {
  open.push(null);
  try {
    return run();
  } finally {
    open.pop();
  }
}

/** Run a call of a unit, and write it down when recording is on. */
export function recordCall<O>(unit: string, shapes: UnitShapes, input: unknown, run: () => O): O {
  const folder = recordingFolder();
  if (!folder) return run();
  const call: Recording = { shapes, steps: [], unwritten: [] };
  // The text is made before the call: the unit may change what it is given.
  const before = textOf(call, "input", () => input, shapes.input);
  open.push(call);
  let end: string | null = null;
  try {
    const output = run();
    const text = textOf(call, "output", () => output, shapes.output);
    if (text !== null) end = `"output":${text}`;
    return output;
  } catch (error) {
    end = `"error":${JSON.stringify(messageOf(error))}`;
    throw error;
  } finally {
    open.pop();
    const after = before === null ? null : textOf(call, "inputAfter", () => input, shapes.input);
    const parts = [
      `"unit":${JSON.stringify(unit)}`,
      ...(before === null ? [] : [`"input":${before}`]),
      ...(call.steps.length > 0 ? [`"steps":[${call.steps.join(",")}]`] : []),
      ...(after === null || after === before ? [] : [`"inputAfter":${after}`]),
      ...(end === null ? [] : [end]),
      ...(call.unwritten.length > 0 ? [`"unwritten":${JSON.stringify(call.unwritten)}`] : []),
    ];
    try {
      write(join(folder, unit), `{${parts.join(",\n")}}\n`);
    } catch (error) {
      // Thrown from here it would take the place of the call's own result.
      notRecorded(`a call of "${unit}"`, error);
    }
  }
}

function write(folder: string, text: string): void {
  const file = join(folder, `${createHash("sha256").update(text).digest("hex").slice(0, 24)}.json`);
  // Whole or not at all: threads and processes that record the same call write the same file.
  if (!existsSync(file)) atomicWriteSync(file, text);
}
