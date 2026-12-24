import type { CallInfo, ValueFlowFact } from "../../../types/analysis.js";
import type { ParsedFunctionSpan, ParsedStructure } from "../../../types/language-plugin.js";
import { normalizeSource } from "../../../parsers/normalize-source.js";
import type { PatternCallName } from "../shared/antlr-calls.js";
import { nativeReader } from "../shared/native-reader.js";
import { recordGoCalls } from "./record-calls.js";

/**
 * Go's functions and calls read with tree-sitter-go inside one WebAssembly module (`native/go-reader/`, Rust): the
 * same reading as the ANTLR reader (antlr.ts, value-flow.ts) — function spans, calls named as the regex scan names
 * them, method values handed on as arguments and function-value flow — for the files tree-sitter parses without an
 * `ERROR` or `MISSING` node. A file with one reports syntax errors, and the ANTLR reader reads it (`readWithParser`).
 *
 * The module parses, walks and names; this side normalizes the source as the ANTLR reader does (`normalizeSource`),
 * records the calls with the shared recorder and appends the passed method values the recorded calls do not name.
 */

/** The module's `READER_VERSION` (native/go-reader/src/lib.rs): a module built from other sources is refused. */
export const GO_READER_VERSION = 1;

interface RawNamed {
  name: string;
  leafName: string;
  line: number;
  column: number;
  fallbackName?: string;
  receiverCut?: true;
}

interface RawFunction {
  n: string;
  l: number;
  el: number;
  /** Calls found, unrecorded. */
  c: RawNamed[];
  /** Method values handed to a call, in the order written. */
  p: RawNamed[];
  v: ValueFlowFact[];
}

type RawFile = { e: number; f?: RawFunction[]; t?: RawNamed[]; m?: ValueFlowFact[] };

/** The module's reading of normalized source, decoded. */
const readRaw = nativeReader<RawFile>("go-reader", GO_READER_VERSION);

/** antlr.ts `withPassedValues`, past the walk: the method values no recorded call names, each once. */
function withPassedValues(calls: CallInfo[], passed: readonly RawNamed[]): CallInfo[] {
  if (passed.length === 0) return calls;
  const invoked = new Set(calls.map((c) => c.name));
  for (const value of passed) {
    if (invoked.has(value.name)) continue;
    invoked.add(value.name);
    calls.push({ name: value.name, kind: "internal", target: null, line: value.line, column: value.column, passed: "argument" });
  }
  return calls;
}

/** Go's functions and calls as tree-sitter-go reads them; see the file comment. */
export function readGoTreeSitter(source: string): ParsedStructure {
  const raw = readRaw(normalizeSource(source));
  if (raw.e > 0) return { functions: [], topLevelCalls: [], syntaxErrors: raw.e };
  const functions: ParsedFunctionSpan[] = (raw.f ?? []).map((f) => {
    const span: ParsedFunctionSpan = { name: f.n, line: f.l, endLine: f.el, calls: withPassedValues(recordGoCalls(f.c as PatternCallName[]), f.p) };
    if (f.v.length > 0) span.valueFlow = f.v;
    return span;
  });
  const moduleValueFlow = raw.m ?? [];
  return { functions, topLevelCalls: recordGoCalls((raw.t ?? []) as PatternCallName[]), syntaxErrors: 0, ...(moduleValueFlow.length > 0 ? { moduleValueFlow } : {}) };
}
