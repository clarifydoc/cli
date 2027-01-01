/**
 * A file on its way from its text to its analysis. {@link readEither} is where the engine is chosen: a file of a language
 * that says so (`readInRust`) is an input of the unit `files` (engine-switch.ts), which a module of native/ can answer
 * too. What the language makes of the file before it is read (`preprocess`) belongs to the unit. It can refuse the file, or
 * hand it on to another language: then the unit has ended, that language is loaded, and it is asked again where the module
 * reads that language too.
 *
 * {@link readWithPatterns} is how TypeScript reads a file of a language without a grammar in use: what the patterns of its
 * `RegexLangSpec` read, and what core adds to every file. A file with a grammar it reads in file-analyzer.ts.
 */
import { countLines } from "../extractors/shared/source-lines.js";
import { ensureLanguagesLoaded, manifestFor, inferFileFrameworks, pluginFor, regexSpecFor } from "../extractors/registry.js";
import type { CallInfo, ComplexityInfo, FileAnalysis, Language, SecurityIssue, TaintFacts } from "../types/analysis.js";
import type { ParsedStructure, PreprocessOutcome } from "../types/language-plugin.js";
import { computeRegexComplexity } from "./complexity-regex.js";
import { attachDocComments } from "./doc-comments.js";
import { engineOf, runUnit } from "./engine-switch.js";
import { featureAtDefault } from "./feature-flags.js";
import { isReaderClosed, readWithModule } from "./file-reader-module.js";
import { stampFlags, type FileFlags } from "./file-flags.js";
import { fragmentClaim, isFragmentCandidate } from "./fragment-files.js";
import { rewriteModuleSources, type ImportingFile } from "./module-sources.js";
import { encodeFileAnalysis } from "./output-writer.js";
import { extractWithRegex, linesFor } from "./regex-extractor.js";
import { dropSecretConstants, scanSecurity } from "./security-scanner.js";
import { mergeTaint } from "./taint-findings.js";
import { withProjectTestDirectories } from "./test-file-detector.js";
import { extractTypeReferences } from "./type-reference-extractor.js";
import { restoreTypedReceiverCalls } from "./typed-receivers.js";
import { visibleName } from "./visible-text.js";

/** A file as the unit takes it: plain data. */
export interface RegexFile extends ImportingFile {
  /** The text as it was read. It can be a getter that decodes the file when it is asked for: a module takes the bytes. */
  readonly source: string;
  /** The language whose file it is. */
  language: Language;
  /** The language that reads it, where that one has handed it on. */
  readAs?: Language;
  /** The part of the project it lies in. */
  projectId: string;
  /** The folders the project has declared test code (test-file-detector.ts). */
  testDirectories: readonly string[];
  /** Where it lies in that part and the frameworks of the part, for a language whose routes follow from them. */
  routeScope?: { relativePath: string; frameworkIds: readonly string[] };
  /** How its JSON is laid out where the caller writes it; absent: it asks for none. */
  json?: { pretty: boolean };
}

/** A file that was read. */
export interface RegexAnalysis {
  analysis: FileAnalysis;
  /** The analysis as its output file holds it, for a file that asks for it. */
  json?: Uint8Array;
}

/** A file that is none of its language, and why. */
export interface RefusedFile {
  refused: string;
}

/** What the unit gives. `readAs`: the file is to be read by that language. */
export type RegexReading = RegexAnalysis | RefusedFile | { readAs: Language };

/** What is known of a file besides its text, each only where its language has it. */
export interface RegexParts {
  /** A parser's reading (`readWithParser`). */
  read?: { parsed?: ParsedStructure; frontEnd: NonNullable<FileAnalysis["frontEnd"]> } | null;
  /** What the taint walk found. */
  taint?: { issues: SecurityIssue[]; facts: TaintFacts } | null;
}

/**
 * The module in Rust that can be asked for the file: its language names it (`readInRust`), and the one that has handed it
 * on names the same. TypeScript alone reads a fragment that other files include, and a language of which this run has
 * switched a part on or off: the module knows of no switch.
 */
export function readerInRust(file: Pick<RegexFile, "language" | "relativePath" | "readAs">): string | undefined {
  const plugin = pluginFor(file.readAs ?? file.language);
  const module = plugin?.readInRust;
  if (!module || pluginFor(file.language)?.readInRust !== module || isFragmentCandidate(file.relativePath)) return undefined;
  const { treeSitter, antlr, regexTaint } = plugin;
  const parts = [treeSitter && `tree-sitter:${treeSitter.grammar}`, antlr && `antlr:${antlr.grammar}`, regexTaint && "taint"];
  return parts.every((part) => !part || featureAtDefault(part)) ? module : undefined;
}

/**
 * Reads a file, or says why it is none of its language, with the engine that `CLARIFYDOC_ENGINE` picks. `readTs` is the way
 * of TypeScript, from the `preprocess` on: under `rust` it is taken only where no module reads the file or the module fails,
 * and otherwise it is through before the unit runs, because its steps wait and the unit does not. `bytes`: what the text was
 * read from, all of them.
 */
export async function readEither(
  file: RegexFile,
  bytes: Uint8Array | undefined,
  readTs: () => Promise<RegexAnalysis | RefusedFile>,
  warn: (message: string) => void = console.warn,
): Promise<RegexAnalysis | RefusedFile> {
  const inTypeScript = async () => withJson(file, await readTs());
  const module = readerInRust(file);
  if (!module) return inTypeScript();
  const ts = engineOf("files") === "rust" ? undefined : await settled(inTypeScript);
  /** No answer where the module has failed: then the whole way is TypeScript's. */
  const ask = (given: RegexFile): RegexReading | undefined => {
    const wasClosed = isReaderClosed(module);
    const path = visibleName(file.relativePath);
    const failing = (why: string): void => {
      // A module that cannot be opened fails for every file of its languages, which is said once.
      if (!wasClosed) warn(`  ${isReaderClosed(module) ? `native/${module}.wasm cannot be opened, so TypeScript reads its files` : `The file reader in Rust failed on ${path}, so TypeScript reads it`}: ${visibleName(why)}`);
    };
    return runUnit<RegexFile, RegexReading | undefined>("files", given, { ts: () => ts && answerTo(given, ts()), rust: (input) => readWithModule(module, input, bytes) }, failing, path);
  };
  let reading = ask(file);
  if (reading && "readAs" in reading) {
    const handedOn = { ...file, readAs: reading.readAs };
    await ensureLanguagesLoaded([reading.readAs]);
    if (readerInRust(handedOn)) reading = ask(handedOn);
  }
  return !reading || "readAs" in reading ? (ts ?? inTypeScript)() : reading;
}

/** What has come of `work`, to be asked for as often as needed: its value, or what it threw. */
async function settled<T>(work: () => Promise<T>): Promise<() => T> {
  try {
    const value = await work();
    return () => value;
  } catch (error) {
    return () => { throw error; };
  }
}

/**
 * What TypeScript has made of a file as the answer to one question of the unit: a file that another language has read was handed
 * on to it. Not where the language has a grammar: there the module picks the language of a component by its script, and reads it.
 */
function answerTo(given: RegexFile, made: RegexAnalysis | RefusedFile): RegexReading {
  if ("refused" in made || manifestFor(given.language)?.parsing === "tree-sitter") return made;
  const { language } = made.analysis;
  return language === (given.readAs ?? given.language) ? made : { readAs: language as Language };
}

/** A reading without the constants that are secrets, as the module gives it, and with its JSON where the file asks for that. */
function withJson(file: RegexFile, reading: RegexAnalysis | RefusedFile): RegexAnalysis | RefusedFile {
  if ("refused" in reading) return reading;
  dropSecretConstants(reading.analysis);
  if (!file.json) return reading;
  return { ...reading, json: encodeFileAnalysis(reading.analysis, file.json) };
}

/**
 * Reads a file by the patterns of its language, or says why it is none of it. `adopted` is what another language that takes
 * files of this ending has made of it (`adoptedFile`). `parse` gives a parser's reading of the text and the taint walk, each
 * by the language that reads it.
 */
export async function readWithPatterns(
  file: RegexFile,
  adopted: PreprocessOutcome | null,
  flags: () => FileFlags,
  parse: (language: Language, sourceText: string, prepared: boolean) => Promise<RegexParts>,
): Promise<RegexAnalysis | RefusedFile> {
  const { source, relativePath, absolutePath, projectRoot } = file;
  const prepared = adopted ?? pluginFor(file.language)?.preprocess?.(source, relativePath, { absolutePath, projectRoot }) ?? null;
  if (prepared && "skip" in prepared) return { refused: prepared.skip };
  const { language, sourceText } = prepared ?? { language: file.language, sourceText: source };
  // A file handed to another language's reader (a WSDL saved as `.xml`): that plugin may not be loaded yet.
  if (language !== file.language) await ensureLanguagesLoaded([language]);
  const parts = await parse(language, sourceText, prepared !== null);
  return { analysis: withProjectTestDirectories(file.testDirectories, () => analyzeRegexFile(file, prepared, flags, parts)) };
}

/** The analysis of a file, from its text and what was found out about it before. */
function analyzeRegexFile(file: RegexFile, prepared: PreprocessOutcome | null, flags: () => FileFlags, parts: RegexParts): FileAnalysis {
  const { source: rawSource, relativePath } = file;
  const { sourceText, language } = prepared ?? { sourceText: rawSource, language: file.language };
  const { read, taint } = parts;
  const lines = linesFor(language, sourceText);
  const analysis = extractWithRegex(sourceText, relativePath, language, lines, read?.parsed);
  if (read) analysis.frontEnd = read.frontEnd;
  // A table of macro calls (`CLUB(Rovers, 1902)`) holds no function: nothing that parses out of it is one.
  if (fragmentClaim(relativePath, file.language)?.dataOnly) {
    analysis.functions = [];
    analysis.classes = [];
  }
  const caseInsensitive = pluginFor(analysis.language)?.caseInsensitiveNames === true;
  restoreTypedReceiverCalls(analysis, caseInsensitive);
  importedNameCalls(analysis);
  prepared?.postExtract?.(analysis, rawSource);
  if (prepared?.restoreTypedCalls) restoreTypedReceiverCalls(analysis, caseInsensitive);
  analysis.frameworks = inferFileFrameworks(analysis.imports, relativePath);
  analysis.projectId = file.projectId;
  analysis.lineCount = countLines(rawSource);
  stampFlags(analysis, flags());
  rewriteModuleSources(analysis.imports, analysis.language, file);
  attachDocComments(analysis, rawSource, manifestFor(analysis.language)?.docComments);
  let issues = scanSecurity(rawSource, relativePath, file.language);
  if (taint) {
    issues = mergeTaint(taint.issues, sourceText, issues, taint.facts);
    if (taint.facts.summaries.length || taint.facts.calls.length) analysis.taintFacts = taint.facts;
  }
  if (issues.length > 0) analysis.securityIssues = issues;
  const typeReferences = extractTypeReferences(analysis, file.language);
  if (typeReferences.length > 0) analysis.typeReferences = typeReferences;
  const spec = regexSpecFor(analysis.language);
  const complexities: ComplexityInfo[] = spec ? computeRegexComplexity(lines, analysis, spec, caseInsensitive) : [];
  if (complexities.length > 0) analysis.complexities = complexities;
  return analysis;
}

/**
 * A bare call to a name the file imports (`use crate::util::{is_hidden}` …
 * `is_hidden(p)`) is a call into the importing module — for a language whose
 * plugin resolves its own import paths (`resolveImport`), so the linker can
 * follow it. Names the file defines itself stay internal.
 */
function importedNameCalls(analysis: FileAnalysis): void {
  if (!pluginFor(analysis.language)?.resolveImport) return;
  const imported = new Map<string, string>();
  for (const imp of analysis.imports) if (!imp.isType) for (const s of imp.specifiers) if (!imported.has(s)) imported.set(s, imp.source);
  if (imported.size === 0) return;
  const own = new Set([...analysis.functions.map((f) => f.name), ...analysis.classes.map((c) => c.name)]);
  const promote = (calls: CallInfo[]) => {
    for (const c of calls) {
      const source = c.kind === "internal" && !own.has(c.name) ? imported.get(c.name) : undefined;
      if (source) {
        c.kind = "cross-file";
        c.target = source;
        // The import names it — the same evidence as classifyCalls' exact specifier match.
        c.confidence = "EXTRACTED";
      }
    }
  };
  for (const fn of analysis.functions) promote(fn.calls);
  for (const cls of analysis.classes) for (const m of cls.methods) promote(m.calls);
  for (const r of analysis.routes) promote(r.calls);
}
