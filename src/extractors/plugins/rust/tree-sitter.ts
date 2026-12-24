import type { ValueFlowFact } from "../../../types/analysis.js";
import type { ParsedFunctionSpan, ParsedStructure } from "../../../types/language-plugin.js";
import { normalizeSource } from "../../../parsers/normalize-source.js";
import { recordPatternCalls, type PatternCallName } from "../shared/antlr-calls.js";
import { nativeReader } from "../shared/native-reader.js";

/**
 * Rust's functions and calls read with tree-sitter-rust inside one WebAssembly module (`native/rust-reader/`, Rust):
 * the same reading as the ANTLR reader (antlr.ts, nearer-binding.ts, value-flow.ts) — function spans, macros opened,
 * calls named as the regex scan names them, what the nearest binding of a receiver states and function-value flow —
 * for the files tree-sitter parses without an `ERROR` or `MISSING` node. A file with one reports syntax errors, and
 * the ANTLR reader reads it (`readWithParser`).
 *
 * The module parses, walks and names; this side normalizes the source as the ANTLR reader does (`normalizeSource`)
 * and records the calls with the shared recorder.
 */

/** The module's `READER_VERSION` (native/rust-reader/src/lib.rs): a module built from other sources is refused. */
export const RUST_READER_VERSION = 1;

interface RawFunction {
  n: string;
  l: number;
  el: number;
  /** Calls found, unrecorded. */
  c: PatternCallName[];
  v: ValueFlowFact[];
}

type RawFile = { e: number; f?: RawFunction[]; m?: ValueFlowFact[] };

/** The module's reading of normalized source, decoded. */
const readRaw = nativeReader<RawFile>("rust-reader", RUST_READER_VERSION);

/** Rust's functions and calls as tree-sitter-rust reads them; see the file comment. */
export function readRustTreeSitter(source: string): ParsedStructure {
  const raw = readRaw(normalizeSource(source));
  if (raw.e > 0) return { functions: [], topLevelCalls: [], syntaxErrors: raw.e };
  const functions: ParsedFunctionSpan[] = (raw.f ?? []).map((f) => {
    const span: ParsedFunctionSpan = { name: f.n, line: f.l, endLine: f.el, calls: recordPatternCalls(f.c) };
    if (f.v.length > 0) span.valueFlow = f.v;
    return span;
  });
  const moduleValueFlow = raw.m ?? [];
  return { functions, topLevelCalls: [], syntaxErrors: 0, ...(moduleValueFlow.length > 0 ? { moduleValueFlow } : {}) };
}
