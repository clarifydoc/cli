/**
 * A file of a language without a grammar in use, from its text to its analysis: what the patterns of its `RegexLangSpec`
 * read, and what core adds to every file. No step of it waits for anything: what does (a preprocess, a parser's reading,
 * the taint walk) is over before it and handed in (`RegexParts`).
 *
 * {@link readRegexFile} is the one way through here. A file that needs none of those parts, of a language that says so
 * (`readInRust`), is an input of the unit `files` (engine-switch.ts), which native/file-reader can answer too.
 */
import { splitLines, countLines } from "../extractors/shared/source-lines.js";
import { manifestFor, inferFileFrameworks, pluginFor, regexSpecFor } from "../extractors/registry.js";
import type { CallInfo, ComplexityInfo, FileAnalysis, Language, SecurityIssue, TaintFacts } from "../types/analysis.js";
import type { ParsedStructure } from "../types/language-plugin.js";
import { computeRegexComplexity } from "./complexity-regex.js";
import { attachDocComments } from "./doc-comments.js";
import { runUnit } from "./engine-switch.js";
import { readWithModule } from "./file-reader-module.js";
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
  language: Language;
  /** The part of the project it lies in. */
  projectId: string;
  /** The folders the project has declared test code (test-file-detector.ts). */
  testDirectories: readonly string[];
  /** How its JSON is laid out where the caller writes it; absent: it asks for none. */
  json?: "compact" | "indented";
}

/** What the unit gives. */
export interface RegexReading {
  analysis: FileAnalysis;
  /** The analysis as its output file holds it, for a file that asks for it. */
  json?: Uint8Array;
}

/** What was found out about a file before its patterns are read, each only where its language has it. */
export interface RegexParts {
  /** What a preprocess made of it: the text and the language that are read, and what is to be done with the analysis. */
  sourceText?: string;
  language?: Language;
  postExtract?: (analysis: FileAnalysis, rawSource: string) => void;
  restoreTypedCalls?: boolean;
  /** A parser's reading (`readWithParser`). */
  read?: { parsed?: ParsedStructure; frontEnd: NonNullable<FileAnalysis["frontEnd"]> } | null;
  /** What the taint walk found. */
  taint?: { issues: SecurityIssue[]; facts: TaintFacts } | null;
  /** What its text as a whole says of it, where the caller asks for that too. */
  flags?: () => FileFlags;
}

/**
 * Whether the module in Rust can be asked for the file: its language says so, and no part of its reading is one that only
 * TypeScript has. Those are what a preprocess made of the file, a parser of the language, its taint walk, and a fragment
 * that other files include.
 */
export function readsInRust(file: Pick<RegexFile, "language" | "relativePath">, parts: RegexParts = {}): boolean {
  const plugin = pluginFor(file.language);
  if (plugin?.readInRust !== true) return false;
  const preprocessed = parts.sourceText !== undefined || parts.postExtract !== undefined;
  return !(preprocessed || plugin.treeSitter || plugin.antlr || plugin.regexTaint || fragmentClaim(file.relativePath));
}

/** Reads a file, with the implementation `CLARIFYDOC_ENGINE` picks where there are two (`readsInRust`). */
export function readRegexFile(file: RegexFile, parts: RegexParts = {}, warn: (message: string) => void = console.warn): RegexReading {
  const ts = (given: RegexFile): RegexReading => readInTypeScript(given, parts);
  if (!readsInRust(file, parts)) return ts(file);
  const path = visibleName(file.relativePath);
  return runUnit("files", file, { ts, rust: readWithModule }, (why) => warn(`  The file reader in Rust failed on ${path}, so TypeScript reads it: ${why}`), path);
}

function readInTypeScript(file: RegexFile, parts: RegexParts): RegexReading {
  const analysis = withProjectTestDirectories(file.testDirectories, () => analyzeRegexFile(file, parts));
  if (!file.json) return { analysis };
  dropSecretConstants(analysis);
  return { analysis, json: encodeFileAnalysis(analysis, { pretty: file.json === "indented" }) };
}

/** The analysis of a file, from its text and what was found out about it before. */
function analyzeRegexFile(file: RegexFile, parts: RegexParts): FileAnalysis {
  const { source: rawSource, relativePath } = file;
  const { sourceText = rawSource, language = file.language, read, taint } = parts;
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
  parts.postExtract?.(analysis, rawSource);
  if (parts.restoreTypedCalls) restoreTypedReceiverCalls(analysis, caseInsensitive);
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
