import { writeFile, mkdir, access, open, rename, rm, readdir, stat } from "fs/promises";
import { writeJsonStream } from "./json-stream.js";
import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from "fs";
import { resolve, dirname, join, relative, isAbsolute } from "path";
import type {
  FileAnalysis,
  ProjectAnalysis,
  LspStats,
  SymbolLink,
  BlastRadiusInfo,
  LinkInfo,
  LspDefinitionRecord,
  LspReferenceRecord,
  LspImplementationRecord,
} from "../types/analysis.js";
import { validateFileAnalysis } from "./fileanalysis-validator.js";
import { normalizeProject } from "./element-registry.js";
import type { ImpactDiffResult } from "./impact-diff.js";

/**
 * LSP enhancement delta — written as a SEPARATE file from the base summary
 * so that `analyze --no-lsp` and `lsp-update` can run independently in parallel.
 * When an HTML report is generated, it merges this delta onto the base summary.
 */
export interface LspEnhancement {
  /** Merged symbolLinks (text + LSP) — full replacement of base summary's field. */
  symbolLinks: SymbolLink[];
  /** Enriched componentGraph (base edges + edges derived from new symbolLinks). */
  componentGraph: Record<string, string[]>;
  /** Enriched linkGraph matching componentGraph. */
  linkGraph: LinkInfo[];
  /** Recomputed blast radius (depends on enriched graph + symbolLinks). */
  blastRadius: BlastRadiusInfo[];
  /** Stats describing LSP servers used and counts. */
  lspStats: LspStats;
  /** ISO timestamp of when the enhancement was produced. */
  enhancedAt: string;
  /**
   * The links layer 2 added, and the content hash (manifest SHA-256) of every
   * file they touch, as of this run. When the summary is re-analyzed after the
   * delta, the links whose files still hash the same carry over; the rest of
   * the delta describes code that has since changed and is left out.
   */
  added?: { links: SymbolLink[]; files: Record<string, string> };
}

/**
 * Raw LSP query/answer log — written as a SEPARATE file from the merged links
 * so the text-based linker can be optimized against it: re-run text analysis,
 * then compare its links to these records. Unlike
 * `lsp-enhancement.json`, this keeps pre-redirect targets and unresolved
 * queries, which the merged output loses.
 */
export interface LspGroundTruth {
  schemaVersion: 1;
  projectRoot: string;
  serversUsed: string[];
  stats: {
    definitionQueries: number;
    definitionsResolved: number;
    definitionsUnresolved: number;
    referenceQueries: number;
    referencesFound: number;
    enhancementTimeMs: number;
  };
  definitions: LspDefinitionRecord[];
  references: LspReferenceRecord[];
  /** Implementations at the calls dependency injection left on an interface (ground truth for its refusals). */
  implementations?: LspImplementationRecord[];
  generatedAt: string;
}

/** Where per-file JSON and summaries are written, and whether to indent them. */
export interface OutputOptions {
  outputDir: string;
  pretty?: boolean;
}

/**
 * Keep a project-local analysis out of git without touching the user's own
 * .gitignore: drop a `.gitignore` containing `*` INTO the analysis directory, so
 * it ignores itself and everything beside it. Git then reports no untracked
 * files there at all, and VS Code's search and Quick Open skip it too.
 *
 * Only written when the analysis actually lives inside the project (the VS Code
 * extension can put it in its own private storage instead, where a marker would
 * be pointless), and only when absent — emptying the file is how a team opts
 * into committing the analysis so teammates and CI agents get the map with no
 * scan of their own.
 */
export async function ensureSelfIgnored(outputDir: string, projectRoot: string): Promise<void> {
  const rel = relative(resolve(projectRoot), resolve(outputDir));
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return;

  const marker = join(resolve(outputDir), ".gitignore");
  try {
    await access(marker);
    return; // already there (possibly emptied on purpose) — never overwrite
  } catch {
    // not there yet
  }
  await mkdir(dirname(marker), { recursive: true });
  await writeFile(
    marker,
    [
      "# ClarifyDoc keeps this project's analysis here so the CLI, the VS Code",
      "# extension and any MCP client read one copy. This file makes the whole",
      "# directory — itself included — invisible to git.",
      "#",
      "# To commit the analysis instead, so teammates and CI agents get the map",
      "# without scanning, empty this file: ClarifyDoc only writes it when absent.",
      "*",
      "",
    ].join("\n"),
    "utf-8",
  );
}

/** Where one file's analysis is kept: `<outputDir>/<relativePath>.json`. */
export function fileAnalysisPath(filePath: string, options: OutputOptions): string {
  return resolve(options.outputDir, `${filePath}.json`);
}

/**
 * One file's analysis as the JSON text its output file holds.
 *
 * Runs schema validation once per file. Warnings are collected, not thrown —
 * an extractor producing malformed output should still produce visible output
 * with the issue flagged inline.
 */
export function serializeFileAnalysis(analysis: FileAnalysis, options: OutputOptions): string {
  const warnings = validateFileAnalysis(analysis);
  if (warnings.length > 0) {
    analysis.extractorWarnings = warnings;
  }
  return options.pretty ? JSON.stringify(analysis, null, 2) : JSON.stringify(analysis);
}

/** The sibling an output file is written to before it is renamed over its final name. */
function partialPathOf(outPath: string): string {
  return `${outPath}.${process.pid}.partial`;
}

/**
 * The one temp-and-rename write every output file goes through: `write` fills `<name>.<pid>.partial` beside
 * the final path (made with its directory when that is not there yet — it exists for every file but the first
 * in it, so the directory is made only on a miss), and a rename puts it in place. A run killed mid-write, or a
 * writer that throws, leaves the previous file whole; a killed run's leftover is swept by `sweepPartialFiles`.
 */
export async function atomicWrite(outPath: string, write: (partial: string) => Promise<void>): Promise<void> {
  const partial = partialPathOf(outPath);
  try {
    try {
      await write(partial);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      await mkdir(dirname(outPath), { recursive: true });
      await write(partial);
    }
    await renameReplacing(partial, outPath);
  } catch (err) {
    await rm(partial, { force: true });
    throw err;
  }
}

/** The codes a rename over an existing file fails with while a Windows reader or scanner holds it for a moment. */
const TRANSIENT_RENAME = new Set(["EPERM", "EBUSY", "EACCES"]);
const RENAME_RETRIES = 3;
const retryDelay = (attempt: number): number => 50 * (attempt + 1);

/** A rename over an existing file that a Windows reader or scanner holds for a moment fails with EPERM/EBUSY/EACCES; retried a few times. */
async function renameReplacing(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(from, to);
      return;
    } catch (err) {
      if (attempt >= RENAME_RETRIES || !TRANSIENT_RENAME.has((err as NodeJS.ErrnoException).code ?? "")) throw err;
      await new Promise((r) => setTimeout(r, retryDelay(attempt)));
    }
  }
}

/** `renameReplacing` for a worker thread: the same retries, waiting on the thread. */
function renameReplacingSync(from: string, to: string): void {
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(from, to);
      return;
    } catch (err) {
      if (attempt >= RENAME_RETRIES || !TRANSIENT_RENAME.has((err as NodeJS.ErrnoException).code ?? "")) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, retryDelay(attempt));
    }
  }
}

/** `atomicWrite` for a worker thread, which has nothing else in hand: the same shape, synchronously. `mode` is set on the partial file before the rename. */
export function atomicWriteSync(outPath: string, data: Uint8Array | string, mode?: number): void {
  const partial = partialPathOf(outPath);
  try {
    // Created with the target mode, so a private file is never readable by others, even briefly (the umask may still narrow it).
    const options = mode === undefined ? undefined : { mode };
    try {
      writeFileSync(partial, data, options);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      mkdirSync(dirname(outPath), { recursive: true });
      writeFileSync(partial, data, options);
    }
    if (mode !== undefined) chmodSync(partial, mode);
    renameReplacingSync(partial, outPath);
  } catch (err) {
    rmSync(partial, { force: true });
    throw err;
  }
}

/** A name `atomicWrite` produced: `<output name>.<decimal pid>.partial`, the output being a `.json` or `.html` file. */
const OWN_PARTIAL = /\.(?:json|html)\.\d+\.partial$/;
/** What the writer before the pid spelling left at the top level: `<fixed artifact>.json.partial`. */
const LEGACY_PARTIAL = /^(?:project-summary|summary-head|report-data|impact-latest|lsp-enhancement|lsp-ground-truth)\.json\.partial$/;
/** Present from the start of a run to its clean end: still there at the next run, the last one was killed. */
const RUN_MARKER = ".clarifydoc-writing";

/**
 * Delete the partial files `atomicWrite` left, last modified before `before` (ms since the epoch). Only that name
 * shape goes (a user's `notes.partial` or `x.json.partial` stays; the legacy `<artifact>.json.partial` at the top
 * level only), and a symlink is never followed. `deep` walks every real folder (per-file JSON mirrors the analyzed
 * tree, `fileAnalysisPath`); otherwise only the top level is read. A file newer than `before` is left alone.
 */
export async function sweepPartialFiles(outputDir: string, before: number, deep = true): Promise<number> {
  let removed = 0;
  const walk = async (dir: string, top: boolean): Promise<void> => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (deep) await walk(full, false);
      } else if (entry.isFile() && (OWN_PARTIAL.test(entry.name) || (top && LEGACY_PARTIAL.test(entry.name)))) {
        try {
          if ((await stat(full)).mtimeMs < before) {
            await rm(full, { force: true });
            removed++;
          }
        } catch {
          // gone already
        }
      }
    }
  };
  await walk(resolve(outputDir), true);
  return removed;
}

/**
 * Start of a run, with the analysis lock held: sweep the top level (one directory read), and the whole tree only
 * when the last run left its marker (it was killed). Then set the marker; the returned function removes it at the
 * run's clean end, so a normal run pays one read, one write and one unlink however large the tree is.
 */
export async function beginOutputRun(outputDir: string, before: number): Promise<() => Promise<void>> {
  const dir = resolve(outputDir);
  const marker = join(dir, RUN_MARKER);
  const killed = await access(marker).then(() => true, () => false);
  await sweepPartialFiles(dir, before, killed);
  await mkdir(dir, { recursive: true });
  await writeFile(marker, "");
  return () => rm(marker, { force: true });
}

/** Write one output file (atomically), making its directory when it is not there yet. */
export async function writeOutputFile(outPath: string, data: string | Uint8Array): Promise<void> {
  await atomicWrite(outPath, (partial) => writeFile(partial, data, "utf-8"));
}

/** One output file to write: its bytes, where they go, and the key its writer answers a failure under. */
export interface OutputFile {
  key: string;
  path: string;
  data: Uint8Array;
}

/** A batch of output files for one thread to write (a pool task: `file` says what it is when a worker dies on it). */
export interface OutputWriteTask {
  file: { relativePath: string };
  write: OutputFile[];
}

/** The files of a batch that could not be written. */
export interface OutputWriteResult {
  unwritten: Array<{ key: string; error: string }>;
}

/**
 * Write a batch of output files one after the other, on the calling thread,
 * making a directory when it is not there yet. This is what a worker thread
 * runs: it has nothing else in hand, so nothing waits on its event loop.
 */
export function writeOutputFilesSync(files: readonly OutputFile[]): OutputWriteResult {
  const unwritten: OutputWriteResult["unwritten"] = [];
  for (const file of files) {
    try {
      // Bytes handed to another thread and back are gone from this one: an analysis is never empty.
      if (file.data.byteLength === 0) throw new Error("its JSON was handed to a worker that died");
      atomicWriteSync(file.path, file.data);
    } catch (err) {
      unwritten.push({ key: file.key, error: (err as Error).message });
    }
  }
  return { unwritten };
}

/**
 * Write a single file analysis result as JSON.
 * Creates: <outputDir>/<relativePath>.json
 */
export async function writeFileAnalysis(
  analysis: FileAnalysis,
  options: OutputOptions,
): Promise<string> {
  const outPath = fileAnalysisPath(analysis.filePath, options);
  await writeOutputFile(outPath, serializeFileAnalysis(analysis, options));
  return outPath;
}

/** Characters encoded and written at a time by {@link writeTextFile}. */
const TEXT_WRITE_CHUNK = 1 << 23;

/**
 * Write a large string as UTF-8 in slices. `writeFile(path, text)` encodes the whole string into one buffer
 * first — for a 120 MB artifact a second 120 MB held at once and a slower write; slices keep the same bytes
 * (a slice never ends inside a surrogate pair) with that buffer never made.
 */
export async function writeTextFile(outPath: string, text: string): Promise<void> {
  await atomicWrite(outPath, async (partial) => {
    if (text.length <= TEXT_WRITE_CHUNK) {
      await writeFile(partial, text, "utf-8");
      return;
    }
    const handle = await open(partial, "w");
    try {
      for (let start = 0; start < text.length; ) {
        let end = Math.min(start + TEXT_WRITE_CHUNK, text.length);
        if (end < text.length) {
          const last = text.charCodeAt(end - 1);
          if (last >= 0xd800 && last < 0xdc00) end--;
        }
        await handle.write(text.slice(start, end));
        start = end;
      }
    } finally {
      await handle.close();
    }
  });
}

/** Write a fixed-name JSON artifact into the output dir. */
async function writeJson(
  fileName: string,
  data: unknown,
  options: OutputOptions,
): Promise<string> {
  const outPath = join(resolve(options.outputDir), fileName);
  await mkdir(dirname(outPath), { recursive: true });

  // Streamed (no whole-file string), into a sibling file renamed on success: a value that cannot be
  // serialized leaves the previous artifact untouched, as stringify-then-write did.
  await atomicWrite(outPath, (partial) => writeJsonStream(partial, data, options.pretty ? 2 : 0));
  return outPath;
}

/**
 * Write the project-level summary.
 * Creates: <outputDir>/project-summary.json
 */
export async function writeProjectSummary(
  summary: ProjectAnalysis,
  options: OutputOptions,
): Promise<string> {
  return writeJson("project-summary.json", normalizeProject(summary), options);
}

/**
 * The extension's `summarize()` view of one analysis — the few-KB
 * `summary-head.json` written beside `project-summary.json` so a host that
 * wants the headline numbers (the status bar) never has to parse the full
 * summary. Same fields, same names as the extension's AnalysisSummary.
 */
export interface SummaryHead {
  schemaVersion: 1;
  projectRoot: string;
  analyzedAt: string;
  frameworks: Array<{ name: string; confidence?: string; detectedVia?: string }>;
  health?: { score: number; grade: string };
  counts: {
    files: number;
    routes: number;
    links: number;
    traces: number;
    screens: number;
    apiCalls: number;
    entities: number;
    security: number;
    suggestions: number;
    subProjects: number;
    layerViolations: number;
    duplicates: number;
  };
}

const headLen = (v: unknown): number => (Array.isArray(v) ? v.length : 0);

/**
 * The fields the extension's `summarize()` reads — the big arrays as lengths
 * only; everything else in the summary stays out of the head.
 */
export function summaryHeadOf(summary: ProjectAnalysis): SummaryHead {
  return {
    schemaVersion: 1,
    projectRoot: summary.projectRoot,
    analyzedAt: summary.analyzedAt,
    frameworks: Array.isArray(summary.detectedFrameworks)
      ? summary.detectedFrameworks.map((f) => ({ name: f.name, confidence: f.confidence, detectedVia: f.detectedVia }))
      : [],
    ...(summary.healthScore
      ? { health: { score: summary.healthScore.score, grade: summary.healthScore.grade } }
      : {}),
    counts: {
      files: headLen(summary.files),
      routes: headLen(summary.routeMap),
      links: headLen(summary.linkGraph),
      traces: headLen(summary.symbolLinks),
      screens: headLen(summary.screens),
      apiCalls: headLen(summary.apiCalls),
      // The extension's summarize reads both spellings of the ER graph.
      entities:
        headLen((summary.entityGraph as { entities?: unknown[] } | undefined)?.entities) ||
        headLen(summary.entityGraph?.nodes) ||
        0,
      security: headLen(summary.securityIssues),
      suggestions: headLen(summary.suggestions),
      subProjects: headLen(summary.subProjects),
      layerViolations: headLen(summary.layerViolations),
      duplicates: headLen(summary.duplicates),
    },
  };
}

/**
 * Write the extension's headline view beside the summary.
 * Pass the summary AS THE EXTENSION LOADS IT (the `loadReportSummary` result:
 * base summary + the LSP delta merge, when one applies) so the head always
 * equals what its `summarize()` computes.
 * Creates: <outputDir>/summary-head.json
 */
export async function writeSummaryHead(
  summary: ProjectAnalysis,
  options: OutputOptions,
): Promise<string> {
  return writeJson("summary-head.json", summaryHeadOf(summary), options);
}

/**
 * Write the diff-scoped impact of the latest incremental run.
 * Creates: <outputDir>/impact-latest.json
 */
export async function writeImpactDiff(
  impact: ImpactDiffResult,
  options: OutputOptions,
): Promise<string> {
  return writeJson("impact-latest.json", impact, options);
}

/**
 * Write the LSP enhancement delta.
 * Creates: <outputDir>/lsp-enhancement.json
 */
export async function writeLspEnhancement(
  enhancement: LspEnhancement,
  options: OutputOptions,
): Promise<string> {
  return writeJson("lsp-enhancement.json", enhancement, options);
}

/** The slice of an LSP enhancement result the ground-truth export needs. */
export interface LspGroundTruthInput {
  serversUsed: string[];
  timeMs: number;
  definitionRecords: LspDefinitionRecord[];
  referenceRecords: LspReferenceRecord[];
  implementationRecords?: LspImplementationRecord[];
}

/**
 * Assemble and write the raw LSP query/answer log from an enhancement run.
 * Creates: <outputDir>/lsp-ground-truth.json
 */
export async function writeLspGroundTruth(
  projectRoot: string,
  result: LspGroundTruthInput,
  options: OutputOptions,
): Promise<string> {
  const resolved = result.definitionRecords.filter((r) => r.target !== null).length;
  const groundTruth: LspGroundTruth = {
    schemaVersion: 1,
    projectRoot,
    serversUsed: result.serversUsed,
    stats: {
      definitionQueries: result.definitionRecords.length,
      definitionsResolved: resolved,
      definitionsUnresolved: result.definitionRecords.length - resolved,
      referenceQueries: result.referenceRecords.length,
      referencesFound: result.referenceRecords.reduce((n, r) => n + r.references.length, 0),
      enhancementTimeMs: result.timeMs,
    },
    definitions: result.definitionRecords,
    references: result.referenceRecords,
    ...(result.implementationRecords?.length ? { implementations: result.implementationRecords } : {}),
    generatedAt: new Date().toISOString(),
  };
  return writeJson("lsp-ground-truth.json", groundTruth, options);
}

/**
 * Write the report-viewer data payload — the denormalized, reshaped subset of
 * the summary that the standalone report.html and the SPA report viewer both
 * consume. Written on every analyze so the server (and any external viewer) can
 * serve it directly, without re-denormalizing the summary per request.
 * Creates: <outputDir>/report-data.json
 */
export async function writeReportData(
  payload: unknown,
  options: OutputOptions,
): Promise<string> {
  return writeJson("report-data.json", payload, options);
}

/** Write an HTML report. Creates: <outputDir>/report.html */
export async function writeHtmlReport(html: string, options: OutputOptions): Promise<string> {
  const htmlPath = join(resolve(options.outputDir), "report.html");
  await mkdir(dirname(htmlPath), { recursive: true });
  await writeTextFile(htmlPath, html);
  return htmlPath;
}
