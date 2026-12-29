import { FRAMEWORK_IMPORT_HINTS } from "../extractors/registry.js";
import type { FileAnalysis } from "../types/analysis.js";
import { rewriteModuleSources } from "./module-sources.js";
import { checkNativeVersion, nativeCalls, nativeInstance, nativeModule, type AnsweringExports, type NativeCalls } from "./native-module.js";
import type { RegexFile, RegexReading } from "./regex-file.js";

/** The crate's `VERSION` (`native/file-reader/src/lib.rs`): what the two sides hand each other. */
const READER_VERSION = 2;
const READER = "file-reader";

interface ReaderExports extends AnsweringExports {
  reader_version(): number;
  reader_open(): number;
  begin(open: number, ptr: number, len: number): number;
  read_file(open: number, language: number, ptr: number, len: number): number;
  rewrite(open: number, ptr: number, len: number): number;
  indent(open: number): number;
}

/** An instance of the module that reads one file after the other. */
interface Reader extends Pick<NativeCalls, "result" | "text"> {
  /** The languages it reads, each at the number a file of it is asked for with. */
  languages: string[];
  /** A call of the module with a text; throws with what the module says where it fails. */
  ask(call: (x: ReaderExports, open: number, ptr: number, length: number) => number, text: string): void;
}

/**
 * The most memory an instance is kept with, in bytes. It never gives any back, and the largest file it has read sets how
 * much it holds, so the one that read a giant is let go.
 */
const KEPT_MEMORY = 32 << 20;

let compiled: WebAssembly.Module | undefined;
/** The instance of this thread. A file that ends in a trap leaves it in no known state, and the next file gets a new one. */
let kept: Reader | undefined;

function openReader(): Reader {
  const instance = nativeInstance<ReaderExports>(READER, (compiled ??= nativeModule(READER)));
  const { exports: x } = instance;
  checkNativeVersion(READER, x.reader_version(), READER_VERSION);
  const open = x.reader_open();
  const { askWith, result, text } = nativeCalls(instance, open);
  const ask: Reader["ask"] = (call, given) => void askWith(given, (ptr, length) => call(x, open, ptr, length));
  ask((_, o, ptr, length) => x.begin(o, ptr, length), [...FRAMEWORK_IMPORT_HINTS].map(([source, framework]) => `${source}\t${framework}\n`).join(""));
  return { languages: text().split("\n"), ask, result, text };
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
  let analysis = JSON.parse(reader.text()) as FileAnalysis;

  rewriteModuleSources(analysis.imports, analysis.language, file);
  const changed = analysis.imports.flatMap(({ source, rewritten }, i) => (rewritten ? [String(i), source] : []));
  if (changed.length > 0) {
    reader.ask((x, open, ptr, length) => x.rewrite(open, ptr, length), packed(changed));
    analysis = JSON.parse(reader.text()) as FileAnalysis;
  }
  let json: Uint8Array | undefined;
  if (file.json === "indented") reader.ask((x, open) => x.indent(open), "");
  if (file.json) json = reader.result().slice();
  // Only who writes the JSON is told what is wrong with it.
  else delete analysis.extractorWarnings;

  if (reader.result().buffer.byteLength <= KEPT_MEMORY) kept = reader;
  return json ? { analysis, json } : { analysis };
}
