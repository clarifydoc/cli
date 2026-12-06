import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { CallInfo, ValueFlowFact } from "../../../types/analysis.js";
import type { ParsedFunctionSpan, ParsedStructure } from "../../../types/language-plugin.js";
import { normalizeSource } from "../../../parsers/normalize-source.js";
import { recordPatternCalls, type PatternCallName } from "../shared/antlr-calls.js";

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

interface ReaderExports {
  memory: WebAssembly.Memory;
  _initialize?: () => void;
  reader_version(): number;
  alloc(len: number): number;
  dealloc(ptr: number, len: number): void;
  read_go(ptr: number, len: number): number;
  result_ptr(): number;
  result_len(): number;
}

/**
 * The WASI calls the module imports, answered without a file system or an environment: the reader reads only the
 * buffer it is handed. A write (a Rust panic message) is dropped and an exit throws, so a failing file reads as a
 * parser error.
 */
function wasiImports(memory: () => WebAssembly.Memory): WebAssembly.ModuleImports {
  const EBADF = 8;
  return {
    environ_get: () => 0,
    environ_sizes_get: (count: number, size: number) => {
      const view = new DataView(memory().buffer);
      view.setUint32(count, 0, true);
      view.setUint32(size, 0, true);
      return 0;
    },
    clock_time_get: (_id: number, _precision: bigint, out: number) => {
      new DataView(memory().buffer).setBigUint64(out, 0n, true);
      return 0;
    },
    random_get: (ptr: number, len: number) => {
      new Uint8Array(memory().buffer, ptr, len).fill(0);
      return 0;
    },
    fd_close: () => EBADF,
    fd_prestat_get: () => EBADF,
    fd_prestat_dir_name: () => EBADF,
    fd_seek: () => EBADF,
    fd_write: (_fd: number, iovs: number, count: number, written: number) => {
      const view = new DataView(memory().buffer);
      let total = 0;
      for (let i = 0; i < count; i++) total += view.getUint32(iovs + i * 8 + 4, true);
      view.setUint32(written, total, true);
      return 0;
    },
    proc_exit: (code: number) => {
      throw new Error(`go reader exited with ${code}`);
    },
  };
}

/** The module beside the bundle (`dist/native/`, scripts/copy-grammars.mjs), else the source tree's. */
function modulePath(): string {
  const bundled = fileURLToPath(new URL("./native/go-reader.wasm", import.meta.url));
  if (existsSync(bundled)) return bundled;
  return fileURLToPath(new URL("../../../../native/go-reader.wasm", import.meta.url));
}

let instance: ReaderExports | null = null;

function reader(): ReaderExports {
  if (instance) return instance;
  const module = new WebAssembly.Module(readFileSync(modulePath()));
  let exports: ReaderExports | null = null;
  const made = new WebAssembly.Instance(module, { wasi_snapshot_preview1: wasiImports(() => exports!.memory) });
  exports = made.exports as unknown as ReaderExports;
  exports._initialize?.();
  const version = exports.reader_version();
  if (version !== GO_READER_VERSION) throw new Error(`go reader module is version ${version}, expected ${GO_READER_VERSION}`);
  instance = exports;
  return exports;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();
let buffer = { ptr: 0, size: 0 };

/** The module's reading of `text` (normalized source), decoded. */
function readRaw(text: string): RawFile {
  const x = reader();
  // UTF-8 takes at most three bytes per UTF-16 code unit.
  const need = Math.max(text.length * 3, 1);
  if (need > buffer.size) {
    if (buffer.size > 0) x.dealloc(buffer.ptr, buffer.size);
    const size = Math.max(need, 1 << 16);
    buffer = { ptr: x.alloc(size), size };
  }
  const { written } = encoder.encodeInto(text, new Uint8Array(x.memory.buffer, buffer.ptr, buffer.size));
  if (x.read_go(buffer.ptr, written) !== 0) throw new Error("go reader returned no tree");
  return JSON.parse(decoder.decode(new Uint8Array(x.memory.buffer, x.result_ptr(), x.result_len()))) as RawFile;
}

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
    const span: ParsedFunctionSpan = { name: f.n, line: f.l, endLine: f.el, calls: withPassedValues(recordPatternCalls(f.c as PatternCallName[], undefined, false, true), f.p) };
    if (f.v.length > 0) span.valueFlow = f.v;
    return span;
  });
  const moduleValueFlow = raw.m ?? [];
  return { functions, topLevelCalls: recordPatternCalls((raw.t ?? []) as PatternCallName[], undefined, false, true), syntaxErrors: 0, ...(moduleValueFlow.length > 0 ? { moduleValueFlow } : {}) };
}
