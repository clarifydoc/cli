/**
 * A file of a language without a grammar in use, from its text to its analysis: what the patterns of its `RegexLangSpec`
 * read, and what core adds to every file.
 *
 * {@link readPreparedFile} is the one way through here. A file of a language that says so (`readInRust`) is an input of
 * the unit `files` (engine-switch.ts), which a module of native/ can answer too: {@link readRegexFile}, where no step
 * waits for anything. A file with a grammar goes to the same unit from file-analyzer.ts ({@link readEither}). What the
 * language makes of the file before it is read (`preprocess`) belongs to the unit. It can refuse the file, or hand it on to
 * another language: then the unit has ended, that language is loaded, and it is asked again where the module reads that
 * language too.
 */
import { splitLines, countLines } from "../extractors/shared/source-lines.js";
import { ensureLanguagesLoaded, manifestFor, inferFileFrameworks, pluginFor, regexSpecFor } from "../extractors/registry.js";
import type { CallInfo, ComplexityInfo, FileAnalysis, Language, SecurityIssue, TaintFacts } from "../types/analysis.js";
import type { ParsedStructure, PreprocessOutcome } from "../types/language-plugin.js";
import { computeRegexComplexity } from "./complexity-regex.js";
import { attachDocComments } from "./doc-comments.js";
import { runUnit } from "./engine-switch.js";
import { featureEnabled } from "./feature-flags.js";
import { isReaderClosed, readWithModule } from "./file-reader-module.js";
import { flagsOf, stampFlags, type FileFlags } from "./file-flags.js";
import { fragmentClaim } from "./fragment-files.js";
import { rewriteModuleSources, type ImportingFile } from "./module-sources.js";
import { encodeFileAnalysis } from "./output-writer.js";
import { extractWithRegex } from "./regex-extractor.js";
import { dropSecretConstants, scanSecurity } from "./security-scanner.js";
import { mergeTaint } from "./taint-findings.js";
import { withProjectTestDirectories } from "./test-file-detector.js";
import { extractTypeReferences } from "./type-reference-extractor.js";
import { restoreTypedReceiverCalls } from "./typed-receivers.js";
import { visibleName } from "./visible-text.js";

/** A file as the unit takes it: plain data. */
export interface RegexFile extends ImportingFile {
  /** The text as it was read. */
  source: string;
  /** The language whose file it is. */
  language: Language;
  /** The language that reads it, where that one has handed it on. */
  readAs?: Language;
  /** The part of the project it lies in. */
  projectId: string;
  /** The folders the project has declared test code (test-file-detector.ts). */
  testDirectories: readonly string[];
  /** How its JSON is laid out where the caller writes it; absent: it asks for none. */
  json?: "compact" | "indented";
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

type Prepared = PreprocessOutcome | { skip: string } | null;

/** What is known of a file besides its text, each only where its language has it. */
export interface RegexParts {
  /** What a preprocess makes of it; absent: the `preprocess` of its language is asked. */
  prepared?: () => Prepared;
  /** A parser's reading (`readWithParser`). */
  read?: { parsed?: ParsedStructure; frontEnd: NonNullable<FileAnalysis["frontEnd"]> } | null;
  /** What the taint walk found. */
  taint?: { issues: SecurityIssue[]; facts: TaintFacts } | null;
  /** What its text as a whole says of it, where the caller asks for that too. */
  flags?: () => FileFlags;
  /** The bytes its text was read from, all of them. */
  bytes?: Uint8Array;
}

/**
 * The module in Rust that can be asked for the file: its language names it (`readInRust`), and the one that has handed it
 * on names the same. TypeScript alone reads a fragment that other files include, and a language of which this run has
 * switched a part off: the module knows of no switch.
 */
export function readerInRust(file: Pick<RegexFile, "language" | "relativePath" | "readAs">): string | undefined {
  const plugin = pluginFor(file.readAs ?? file.language);
  const module = plugin?.readInRust;
  if (!module || pluginFor(file.language)?.readInRust !== module || fragmentClaim(file.relativePath)) return undefined;
  const { treeSitter, antlr, regexTaint } = plugin;
  const parts = [treeSitter && `tree-sitter:${treeSitter.grammar}`, antlr && `antlr:${antlr.grammar}`, regexTaint && "taint"];
  return parts.every((part) => !part || featureEnabled(part)) ? module : undefined;
}

/** What the `preprocess` of the file's language makes of it. It is run once, however often the outcome is asked for. */
function ownPreprocess(file: RegexFile): () => Prepared {
  let known: { outcome: Prepared } | undefined;
  return () => (known ??= { outcome: pluginFor(file.language)?.preprocess?.(file.source, file.relativePath, { absolutePath: file.absolutePath, projectRoot: file.projectRoot }) ?? null }).outcome;
}

/**
 * Reads a file, or says why it is none of its language. `adopted` is what another language that takes files of this
 * ending has made of it (`adoptedFile`). `parse` gives what is waited for where TypeScript reads: a parser's reading of the
 * text and the taint walk, each by the language that reads it.
 */
export async function readPreparedFile(
  file: RegexFile,
  adopted: PreprocessOutcome | null,
  { flags, bytes }: Required<Pick<RegexParts, "flags">> & Pick<RegexParts, "bytes">,
  parse: (language: Language, sourceText: string, prepared: boolean) => Promise<Pick<RegexParts, "read" | "taint">>,
  warn: (message: string) => void = console.warn,
): Promise<RegexAnalysis | RefusedFile> {
  const prepared = adopted ? () => adopted : ownPreprocess(file);
  if (!adopted && readerInRust(file)) {
    let failed = false;
    const failing = (message: string): void => {
      failed = true;
      warn(message);
    };
    let reading = readRegexFile(file, { prepared, flags, bytes }, failing);
    // Where the module has failed on the file, all of it is TypeScript's.
    if ("readAs" in reading && !failed) {
      const { readAs } = reading;
      await ensureLanguagesLoaded([readAs]);
      if (readerInRust({ ...file, readAs })) reading = readRegexFile({ ...file, readAs }, { prepared, flags, bytes }, failing);
    }
    if (!("readAs" in reading)) return reading;
  }
  const outcome = prepared();
  if (outcome && "skip" in outcome) return { refused: outcome.skip };
  const { language, sourceText } = outcome ?? { language: file.language, sourceText: file.source };
  // A file handed to another language's reader (a WSDL saved as `.xml`): that plugin may not be loaded yet.
  if (language !== file.language) await ensureLanguagesLoaded([language]);
  return readText(file, outcome, { flags, ...(await parse(language, sourceText, outcome !== null)) });
}

/** Reads a file of a language read by patterns with the implementation `CLARIFYDOC_ENGINE` picks where there are two. */
export function readRegexFile(file: RegexFile, parts: Pick<RegexParts, "prepared" | "flags" | "bytes"> = {}, warn?: (message: string) => void): RegexReading {
  return readEither(file, (given) => readInTypeScript(given, parts), parts.bytes, warn);
}

/** The unit `files`: reads a file as `ts` does or with its module in Rust, as `CLARIFYDOC_ENGINE` says, where it has one ({@link readerInRust}). */
export function readEither(file: RegexFile, ts: (file: RegexFile) => RegexReading, bytes?: Uint8Array, warn: (message: string) => void = console.warn): RegexReading {
  const module = readerInRust(file);
  if (!module) return ts(file);
  const path = visibleName(file.relativePath);
  const wasClosed = isReaderClosed(module);
  const failing = (why: string): void => {
    // A module that cannot be opened fails for every file of its languages, which is said once.
    if (!wasClosed) warn(`  ${isReaderClosed(module) ? `native/${module}.wasm cannot be opened, so TypeScript reads its files` : `The file reader in Rust failed on ${path}, so TypeScript reads it`}: ${visibleName(why)}`);
  };
  return runUnit("files", file, { ts, rust: (given) => readWithModule(module, given, bytes) }, failing, path);
}

function readInTypeScript(file: RegexFile, { prepared = ownPreprocess(file), flags }: RegexParts): RegexReading {
  const outcome = prepared();
  if (outcome && "skip" in outcome) return { refused: outcome.skip };
  if (outcome && outcome.language !== (file.readAs ?? file.language)) return { readAs: outcome.language };
  return readText(file, outcome, { flags });
}

function readText(file: RegexFile, prepared: PreprocessOutcome | null, parts: RegexParts): RegexAnalysis {
  return asReading(file, withProjectTestDirectories(file.testDirectories, () => analyzeRegexFile(file, prepared, parts)));
}

/** An analysis as the unit gives it: with its JSON, where the file asks for that. */
export function asReading(file: RegexFile, analysis: FileAnalysis): RegexAnalysis {
  if (!file.json) return { analysis };
  dropSecretConstants(analysis);
  return { analysis, json: encodeFileAnalysis(analysis, { pretty: file.json === "indented" }) };
}

/** The analysis of a file, from its text and what was found out about it before. */
function analyzeRegexFile(file: RegexFile, prepared: PreprocessOutcome | null, parts: RegexParts): FileAnalysis {
  const { source: rawSource, relativePath } = file;
  const { sourceText, language } = prepared ?? { sourceText: rawSource, language: file.language };
  const { read, taint } = parts;
  const lines = splitLines(sourceText);
  const analysis = extractWithRegex(sourceText, relativePath, language, lines, read?.parsed);
  if (read) analysis.frontEnd = read.frontEnd;
  // A table of macro calls (`CLUB(Rovers, 1902)`) holds no function: nothing that parses out of it is one.
  if (fragmentClaim(relativePath)?.dataOnly) {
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
  stampFlags(analysis, parts.flags?.() ?? flagsOf(rawSource, file.language));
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
