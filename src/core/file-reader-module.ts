import { FRAMEWORK_IMPORT_HINTS } from "../extractors/registry.js";
import type { FileAnalysis } from "../types/analysis.js";
import { rewriteModuleSources } from "./module-sources.js";
import { checkNativeVersion, nativeInstance, nativeModule, textWriter, type NativeExports } from "./native-module.js";
import type { RegexFile, RegexReading } from "./regex-file.js";

/** The crate's `VERSION` (`native/file-reader/src/lib.rs`): what the two sides hand each other. */
const READER_VERSION = 2;
const READER = "file-reader";

interface ReaderExports extends NativeExports {
  reader_version(): number;
  reader_open(): number;
  begin(open: number, ptr: number, len: number): number;
  read_file(open: number, language: number, ptr: number, len: number): number;
  rewrite(open: number, ptr: number, len: number): number;
  indent(open: number): number;
  result_ptr(open: number): number;
  result_len(open: number): number;
}

/** An instance of the module that reads one file after the other. */
interface Reader {
  /** The languages it reads, each at the number a file of it is asked for with. */
  languages: string[];
  /** A call of the module with a text; throws with what the module says where it fails. */
  ask(call: (x: ReaderExports, open: number, ptr: number, length: number) => number, text: string): void;
  /** What the last call gave. It lies in the memory of the module until the next one. */
  result(): Uint8Array;
}

/**
 * The most memory an instance is kept with, in bytes. It never gives any back, and the largest file it has read sets how
 * much it holds, so the one that read a giant is let go.
 */
const KEPT_MEMORY = 32 << 20;

let compiled: WebAssembly.Module | undefined;
/** The instance of this thread. A file that ends in a trap leaves it in no known state, and the next file gets a new one. */
let kept: Reader | undefined;

const decoder = new TextDecoder();

function openReader(): Reader {
  const { exports: x, said } = nativeInstance<ReaderExports>(READER, (compiled ??= nativeModule(READER)));
  checkNativeVersion(READER, x.reader_version(), READER_VERSION);
  const put = textWriter(x);
  const open = x.reader_open();
  const result = (): Uint8Array => new Uint8Array(x.memory.buffer, x.result_ptr(open) >>> 0, x.result_len(open));
  const ask: Reader["ask"] = (call, text) => {
    const { ptr, length } = put(text);
    let status: number;
    try {
      status = call(x, open, ptr, length);
    } catch (error) {
      // A panic writes its message before it traps, in two lines.
      throw new Error(said().trim().replace(/\s*\n\s*/g, " ") || (error as Error).message);
    }
    if (status !== 0) throw new Error(decoder.decode(result()));
  };
  ask((_, o, ptr, length) => x.begin(o, ptr, length), [...FRAMEWORK_IMPORT_HINTS].map(([source, framework]) => `${source}\t${framework}\n`).join(""));
  return { languages: decoder.decode(result()).split("\n"), ask, result };
}

/** Texts that the module takes apart again: how many there are, then each behind its length in bytes. Any sign may stand in one. */
const packed = (texts: readonly string[]): string => `${texts.length}\n${texts.map((text) => `${Buffer.byteLength(text)}\n${text}`).join("")}`;

/** The languages the module reads. */
export const moduleLanguages = (): readonly string[] => openReader().languages;

/**
 * Reads a file with native/file-reader: the text goes in, and the JSON of its analysis comes out, from which the analysis
 * in memory is parsed. What the project calls the modules it imports only this side knows, so the sources that changes go
 * back in, and the JSON comes out again.
 */
export function readWithModule(file: RegexFile): RegexReading {
  const reader = (kept ??= openReader());
  // Set again once the file is through: whatever is thrown before leaves the thread without an instance.
  kept = undefined;
  const language = reader.languages.indexOf(file.language);
  if (language < 0) throw new Error(`the module reads no ${file.language}`);
  reader.ask((x, open, ptr, length) => x.read_file(open, language, ptr, length), packed([file.relativePath, file.projectId, ...file.testDirectories]) + file.source);
  let analysis = JSON.parse(decoder.decode(reader.result())) as FileAnalysis;

  rewriteModuleSources(analysis.imports, analysis.language, file);
  const changed = analysis.imports.flatMap(({ source, rewritten }, i) => (rewritten ? [String(i), source] : []));
  if (changed.length > 0) {
    reader.ask((x, open, ptr, length) => x.rewrite(open, ptr, length), packed(changed));
    analysis = JSON.parse(decoder.decode(reader.result())) as FileAnalysis;
  }
  let json: Uint8Array | undefined;
  if (file.json === "indented") reader.ask((x, open) => x.indent(open), "");
  if (file.json) json = reader.result().slice();
  // Only who writes the JSON is told what is wrong with it.
  else delete analysis.extractorWarnings;

  if (reader.result().buffer.byteLength <= KEPT_MEMORY) kept = reader;
  return json ? { analysis, json } : { analysis };
}
