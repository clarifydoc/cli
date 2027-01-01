import { isUtf8 } from "node:buffer";
import { astHooksFor, FRAMEWORK_IMPORT_HINTS, manifestFor, pluginFor } from "../extractors/registry.js";
import type { FileAnalysis, Language } from "../types/analysis.js";
import { componentNames, rewriteModuleSources } from "./module-sources.js";
import { checkNativeVersion, nativeCalls, nativeInstance, nativeModule, type AnsweringExports, type NativeCalls, type TextPiece } from "./native-module.js";
import { readOther } from "./other-files.js";
import { encodeFileAnalysis } from "./output-writer.js";
import type { RegexFile, RegexReading } from "./regex-file.js";

/** The `VERSION` of native/file/file-module: what the two sides hand each other. */
const READER_VERSION = 10;
/** What a module answers instead of an analysis: the other files it asks for, why the file is none of its language, or the language that reads it. */
const [ASKS, REFUSED, READ_AS] = [2, 3, 4];

interface ReaderExports extends AnsweringExports {
  reader_version(): number;
  reader_open(): number;
  begin(open: number, ptr: number, len: number): number;
  tell(open: number, language: number, searched: number, ptr: number, len: number): number;
  read_file(open: number, language: number, ptr: number, len: number): number;
}

/** An instance of the module that reads one file after the other. */
interface Reader extends Pick<NativeCalls, "result" | "text"> {
  /** The languages it reads, each at the number a file of it is asked for with. */
  languages: string[];
  /** Those of them that it was told of. */
  told: Set<Language>;
  /** A call of the module with a text: its status. Throws with what the module says where it fails. */
  ask(call: (x: ReaderExports, open: number, ptr: number, length: number) => number, text: TextPiece | readonly TextPiece[]): number;
}

/**
 * The most memory that the instances of a thread are kept with, in bytes: of all modules together, as each language with a
 * grammar has one of its own. An instance never gives any back, and the largest file it has read sets how much it holds,
 * so the one that read a giant is let go.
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

/** The memory of an instance, in bytes. */
const memoryOf = (reader: Reader): number => reader.result().buffer.byteLength;

/** Keeps the instance for the next file of its module. The others are let go where there is no room for all: to open one again compiles nothing. */
function keep(module: ReaderModule, reader: Reader): void {
  if (memoryOf(reader) > KEPT_MEMORY) return;
  module.kept = reader;
  const others = [...modules.values()].filter((other) => other !== module && other.kept);
  if (others.reduce((sum, { kept }) => sum + memoryOf(kept!), memoryOf(reader)) > KEPT_MEMORY) for (const other of others) other.kept = undefined;
}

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
  return { languages: text().split("\n"), told: new Set(), ask, result, text };
}

/** Hands over what a language says of all its files. Its plugin says it, which is loaded with the first of them and not with the module. */
function tell(reader: Reader, language: Language): void {
  if (reader.told.has(language)) return;
  const { skipSecurityScan, builtinTypes = [] } = pluginFor(language)!;
  const number = reader.languages.indexOf(language);
  reader.ask((x, open, ptr, length) => x.tell(open, number, skipSecurityScan ? 0 : 1, ptr, length), [...builtinTypes].join("\n"));
  reader.told.add(language);
}

/** A field of the input, as the crate's comment says it: its name, how many bytes its value has, and the value. */
const field = (name: string, value: string): string => `${name} ${Buffer.byteLength(value)}\n${value}`;

/** Where a file lies and with what, in a language that reads routes from that. */
function scopeOf({ language, readAs, routeScope }: RegexFile): string {
  if (!routeScope || !astHooksFor(readAs ?? language)?.fileRoutes) return "";
  return field("scoped", routeScope.relativePath) + routeScope.frameworkIds.map((id) => field("framework", id)).join("");
}

/** What the module is handed for a file: the fields, the `further` ones among them, an empty line and the text. */
const inputOf = (file: RegexFile, bytes: Uint8Array | undefined, further: string): TextPiece[] => [
  `${field("path", file.relativePath)}${field("project", file.projectId)}${file.readAs ? field("owner", file.language) : ""}${file.testDirectories.map((folder) => field("tests", folder)).join("")}${scopeOf(file)}${further}\n`,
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

/** The fields for what the project calls by another name than the file, modules and the components of routes: none where it has read them all. */
function renamedOf(analysis: FileAnalysis, file: RegexFile): string {
  const named = (kind: string, names: Iterable<[string, string]>): string =>
    [...names].map(([written, name]) => (written === name ? "" : field(kind, written) + field("named", name))).join("");
  const modulesOf = (kind: string, written: string[], commonJs: boolean): string => {
    const known = written.map((source) => ({ source, commonJs }));
    rewriteModuleSources(known, analysis.language, file);
    return named(kind, new Map(written.map((source, i) => [source, known[i]!.source])));
  };
  const sources = (commonJs: boolean): string[] => analysis.imports.filter((imported) => (imported.commonJs === true) === commonJs).map(({ source }) => source);
  return modulesOf("module", [...sources(false), ...(analysis.mockedModules ?? [])], false) + modulesOf("required", sources(true), true) + named("component", componentNames(analysis, file));
}

/** The languages the module reads. */
export const moduleLanguages = (name: string): readonly string[] => openReader(name).languages;

/**
 * Reads a file with the module `name` of native/: the text goes in, and the JSON of its analysis comes out, from which the analysis
 * in memory is parsed. What the project calls the modules it imports only this side knows: where it gives an import
 * another source, and where the JSON is to have a value on each line, the JSON is written here from the analysis. In a language
 * with a grammar the source says what a call reaches, so there the module reads the file once more, with the other names. A file
 * that is none of its language comes back as the reason for it, or as the language that reads it. `bytes`: what the text
 * was read from, where the caller has it.
 */
export function readWithModule(name: string, file: RegexFile, bytes?: Uint8Array): RegexReading {
  const module = moduleOf(name);
  const reader = (module.kept ??= openReader(name));
  // Set again once the file is through: whatever is thrown before leaves the thread without an instance.
  module.kept = undefined;
  const reading = readFileWith(reader, file, bytes);
  keep(module, reader);
  return reading;
}

function readFileWith(reader: Reader, file: RegexFile, bytes?: Uint8Array): RegexReading {
  const asked = file.readAs ?? file.language;
  const language = reader.languages.indexOf(asked);
  if (language < 0) throw new Error(`the module reads no ${asked}`);
  tell(reader, file.language);
  const readFile = (further: string): number => reader.ask((x, open, ptr, length) => x.read_file(open, language, ptr, length), inputOf(file, bytes, further));
  let others = "";
  let status = readFile(others);
  // It asks for a path once, and then for those which what it got names.
  while (status === ASKS) status = readFile((others += answersTo(reader.text(), file.projectRoot)));
  if (status === REFUSED) return { refused: reader.text() };
  if (status === READ_AS) return { readAs: reader.text() as Language };
  let analysis = JSON.parse(reader.text()) as FileAnalysis;
  let isWhole = true;
  if (manifestFor(asked)?.parsing === "tree-sitter") {
    const renamed = renamedOf(analysis, file);
    if (renamed) {
      status = readFile(others + renamed);
      if (status !== 0) throw new Error(`the module answers ${status} for a file it has read`);
      analysis = JSON.parse(reader.text()) as FileAnalysis;
    }
  } else {
    rewriteModuleSources(analysis.imports, analysis.language, file);
    isWhole = !analysis.imports.some((imported) => imported.rewritten);
  }
  const json = file.json && (isWhole && !file.json.pretty ? reader.result().slice() : encodeFileAnalysis(analysis, file.json));
  return json ? { analysis, json } : { analysis };
}
