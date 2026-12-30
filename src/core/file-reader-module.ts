import { isUtf8 } from "node:buffer";
import { FRAMEWORK_IMPORT_HINTS } from "../extractors/registry.js";
import type { FileAnalysis, Language } from "../types/analysis.js";
import { rewriteModuleSources } from "./module-sources.js";
import { checkNativeVersion, nativeCalls, nativeInstance, nativeModule, type AnsweringExports, type NativeCalls, type TextPiece } from "./native-module.js";
import { encodeFileAnalysis } from "./output-writer.js";
import type { RegexFile, RegexReading } from "./regex-file.js";

/** The crate's `VERSION` (`native/file-reader/src/lib.rs`): what the two sides hand each other. */
const READER_VERSION = 5;
const READER = "file-reader";
/** What it answers instead of an analysis: why the file is none of its language, or the language that reads it. */
const [REFUSED, READ_AS] = [3, 4];

interface ReaderExports extends AnsweringExports {
  reader_version(): number;
  reader_open(): number;
  begin(open: number, ptr: number, len: number): number;
  read_file(open: number, language: number, ptr: number, len: number): number;
}

/** An instance of the module that reads one file after the other. */
interface Reader extends Pick<NativeCalls, "result" | "text"> {
  /** The languages it reads, each at the number a file of it is asked for with. */
  languages: string[];
  /** A call of the module with a text: its status. Throws with what the module says where it fails. */
  ask(call: (x: ReaderExports, open: number, ptr: number, length: number) => number, text: TextPiece | readonly TextPiece[]): number;
}

/**
 * The most memory an instance is kept with, in bytes. It never gives any back, and the largest file it has read sets how
 * much it holds, so the one that read a giant is let go.
 */
const KEPT_MEMORY = 32 << 20;

let compiled: WebAssembly.Module | undefined;
/** The instance of this thread. A file that ends in a trap leaves it in no known state, and the next file gets a new one. */
let kept: Reader | undefined;
/** Why this thread could not open the module. It is not tried again: the next file would fail for the same reason. */
let unopened: { error: unknown } | undefined;

/** Whether this thread has tried to open the module and could not. */
export const isReaderClosed = (): boolean => unopened !== undefined;

function openReader(): Reader {
  if (unopened) throw unopened.error;
  try {
    return newReader();
  } catch (error) {
    unopened = { error };
    throw error;
  }
}

function newReader(): Reader {
  const instance = nativeInstance<ReaderExports>(READER, (compiled ??= nativeModule(READER)));
  const { exports: x } = instance;
  checkNativeVersion(READER, x.reader_version(), READER_VERSION);
  const open = x.reader_open();
  const { askWith, result, text } = nativeCalls(instance, open);
  const ask: Reader["ask"] = (call, given) => askWith(given, (ptr, length) => call(x, open, ptr, length), [REFUSED, READ_AS]);
  ask((_, o, ptr, length) => x.begin(o, ptr, length), [...FRAMEWORK_IMPORT_HINTS].map(([source, framework]) => `${source}\t${framework}\n`).join(""));
  return { languages: text().split("\n"), ask, result, text };
}

/** A field of the input, as the crate's comment says it: its name, how many bytes its value has, and the value. */
const field = (name: string, value: string): string => `${name} ${Buffer.byteLength(value)}\n${value}`;

/** What the module is handed for a file: the fields, an empty line and the text. */
const inputOf = (file: RegexFile, bytes: Uint8Array | undefined): TextPiece[] => [
  `${field("path", file.relativePath)}${field("project", file.projectId)}${file.readAs ? field("owner", file.language) : ""}${file.testDirectories.map((folder) => field("tests", folder)).join("")}\n`,
  // The bytes of a file in UTF-8 are its text as the module wants it, and to encode that again takes longer than most readings.
  bytes && isUtf8(bytes) ? bytes : file.source,
];

/** The languages the module reads. */
export const moduleLanguages = (): readonly string[] => openReader().languages;

/**
 * Reads a file with native/file-reader: the text goes in, and the JSON of its analysis comes out, from which the analysis
 * in memory is parsed. What the project calls the modules it imports only this side knows: where it gives an import
 * another source, and where the JSON is to have a value on each line, the JSON is written here from the analysis. A file
 * that is none of its language comes back as the reason for it, or as the language that reads it. `bytes`: what the text was
 * read from, where the caller has it.
 */
export function readWithModule(file: RegexFile, bytes?: Uint8Array): RegexReading {
  const reader = (kept ??= openReader());
  // Set again once the file is through: whatever is thrown before leaves the thread without an instance.
  kept = undefined;
  const name = file.readAs ?? file.language;
  const language = reader.languages.indexOf(name);
  if (language < 0) throw new Error(`the module reads no ${name}`);
  const status = reader.ask((x, open, ptr, length) => x.read_file(open, language, ptr, length), inputOf(file, bytes));
  const read = reader.result();
  const keep = <R>(reading: R): R => {
    if (read.buffer.byteLength <= KEPT_MEMORY) kept = reader;
    return reading;
  };
  if (status === REFUSED) return keep({ refused: reader.text() });
  if (status === READ_AS) return keep({ readAs: reader.text() as Language });
  const analysis = JSON.parse(reader.text()) as FileAnalysis;
  rewriteModuleSources(analysis.imports, analysis.language, file);
  const asRead = file.json === "compact" && !analysis.imports.some((imported) => imported.rewritten);
  const json = asRead ? read.slice() : file.json && encodeFileAnalysis(analysis, { pretty: file.json === "indented" });
  return keep(json ? { analysis, json } : { analysis });
}
