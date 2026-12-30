import { isUtf8 } from "node:buffer";
import { FRAMEWORK_IMPORT_HINTS } from "../extractors/registry.js";
import type { FileAnalysis, Language } from "../types/analysis.js";
import { rewriteModuleSources } from "./module-sources.js";
import { checkNativeVersion, nativeCalls, nativeInstance, nativeModule, type AnsweringExports, type NativeCalls, type TextPiece } from "./native-module.js";
import { readOther } from "./other-files.js";
import { encodeFileAnalysis } from "./output-writer.js";
import type { RegexFile, RegexReading } from "./regex-file.js";

/** The `VERSION` of native/file/file-module: what the two sides hand each other. */
const READER_VERSION = 5;
/** What a module answers instead of an analysis: the other files it asks for, why the file is none of its language, or the language that reads it. */
const [ASKS, REFUSED, READ_AS] = [2, 3, 4];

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

/** A module of this thread. What happens to one is nothing to the others. */
interface ReaderModule {
  compiled?: WebAssembly.Module;
  /** Its instance. A file that ends in a trap leaves it in no known state, and the next file gets a new one. */
  kept?: Reader;
  /** Why it could not be opened. It is not tried again: the next file would fail for the same reason. */
  unopened?: { error: unknown };
}

const modules = new Map<string, ReaderModule>();

/** The module of a name, which is opened with the first file that it reads. */
function moduleOf(name: string): ReaderModule {
  const known = modules.get(name) ?? {};
  modules.set(name, known);
  return known;
}

/** Whether this thread has tried to open the module and could not. */
export const isReaderClosed = (name: string): boolean => moduleOf(name).unopened !== undefined;

function openReader(name: string): Reader {
  const module = moduleOf(name);
  if (module.unopened) throw module.unopened.error;
  try {
    return newReader(name, module);
  } catch (error) {
    module.unopened = { error };
    throw error;
  }
}

function newReader(name: string, module: ReaderModule): Reader {
  const instance = nativeInstance<ReaderExports>(name, (module.compiled ??= nativeModule(name)));
  const { exports: x } = instance;
  checkNativeVersion(name, x.reader_version(), READER_VERSION);
  const open = x.reader_open();
  const { askWith, result, text } = nativeCalls(instance, open);
  const ask: Reader["ask"] = (call, given) => askWith(given, (ptr, length) => call(x, open, ptr, length), [ASKS, REFUSED, READ_AS]);
  ask((_, o, ptr, length) => x.begin(o, ptr, length), [...FRAMEWORK_IMPORT_HINTS].map(([source, framework]) => `${source}\t${framework}\n`).join(""));
  return { languages: text().split("\n"), ask, result, text };
}

/** A field of the input, as the crate's comment says it: its name, how many bytes its value has, and the value. */
const field = (name: string, value: string): string => `${name} ${Buffer.byteLength(value)}\n${value}`;

/** What the module is handed for a file: the fields, those of the `others` it has asked for among them, an empty line and the text. */
const inputOf = (file: RegexFile, bytes: Uint8Array | undefined, others: string): TextPiece[] => [
  `${field("path", file.relativePath)}${field("project", file.projectId)}${file.readAs ? field("owner", file.language) : ""}${file.testDirectories.map((folder) => field("tests", folder)).join("")}${others}\n`,
  // The bytes of a file in UTF-8 are its text as the module wants it, and to encode that again takes longer than most readings.
  bytes && isUtf8(bytes) ? bytes : file.source,
];

/** The fields that answer a module which asks for other files: its own, a path each, and behind each what there is of it. */
function answersTo(asked: string, projectRoot: string): string {
  const bytes = Buffer.from(asked);
  let answers = "";
  for (let at = 0; at < bytes.length; ) {
    const value = bytes.indexOf("\n", at) + 1;
    const end = value + Number(bytes.toString("latin1", at, value - 1).split(" ")[1]);
    const path = bytes.toString("utf8", value, end);
    const text = readOther(projectRoot, path);
    answers += field("other", path) + (text === null ? "" : field("holds", text));
    at = end;
  }
  return answers;
}

/** The languages the module reads. */
export const moduleLanguages = (name: string): readonly string[] => openReader(name).languages;

/**
 * Reads a file with the module `name` of native/: the text goes in, and the JSON of its analysis comes out, from which the analysis
 * in memory is parsed. What the project calls the modules it imports only this side knows: where it gives an import
 * another source, and where the JSON is to have a value on each line, the JSON is written here from the analysis. A file
 * that is none of its language comes back as the reason for it, or as the language that reads it. `bytes`: what the text was
 * read from, where the caller has it.
 */
export function readWithModule(name: string, file: RegexFile, bytes?: Uint8Array): RegexReading {
  const module = moduleOf(name);
  const reader = (module.kept ??= openReader(name));
  // Set again once the file is through: whatever is thrown before leaves the thread without an instance.
  module.kept = undefined;
  const asked = file.readAs ?? file.language;
  const language = reader.languages.indexOf(asked);
  if (language < 0) throw new Error(`the module reads no ${asked}`);
  const readFile = (others: string): number => reader.ask((x, open, ptr, length) => x.read_file(open, language, ptr, length), inputOf(file, bytes, others));
  let others = "";
  let status = readFile(others);
  // It asks for a path once, and then for those which what it got names.
  while (status === ASKS) status = readFile((others += answersTo(reader.text(), file.projectRoot)));
  const read = reader.result();
  const keep = <R>(reading: R): R => {
    if (read.buffer.byteLength <= KEPT_MEMORY) module.kept = reader;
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
