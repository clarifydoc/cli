import { cp, mkdir, mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { analyzeFile } from "./file-analyzer.js";
import { loadReportSummary } from "./report-payload.js";
import type { FileAnalysis, Language, ProjectAnalysis, SymbolLink } from "../types/analysis.js";

/**
 * Vitest helpers that build a small project from inline files and read the analysis back. Not imported by the
 * product. Two shapes:
 *
 *  - `scanFiles` runs the whole pipeline (`analyze`) and returns the denormalized summary; the caller calls `done()`.
 *    `scanLinks` is the short form for a test that asks only for the symbol links of one strategy.
 *  - `analyzeEach` runs only the per-file stage (`analyzeFile`) and returns each file's `FileAnalysis`, for tests that
 *    feed the linkers by hand; its temp folders are gone when it returns.
 *
 * A fixture folder copied into a scan goes through `copyFixture`, which dereferences symlinks (a linked fixture folder
 * copied as a link would be analyzed as empty).
 */

export interface ScanOptions {
  /** Directory name of the project under the temp folder (default `repo`). */
  rootName?: string;
  /** Passed to `analyze` (default false). */
  stableOutput?: boolean;
  /** A fixture folder copied into the project root before the inline files are written. */
  copyFrom?: string;
}

export interface Scan {
  summary: ProjectAnalysis;
  /** The temp folder holding the project (`root`) and its output (`out`). */
  dir: string;
  root: string;
  out: string;
  /** Removes the temp folder. */
  done: () => Promise<void>;
}

/** Copies a fixture folder with its symlinks followed. */
export async function copyFixture(from: string, to: string): Promise<void> {
  await cp(from, to, { recursive: true, dereference: true });
}

/** Writes `files` (project-relative posix path → text) under `root`. */
async function writeFiles(root: string, files: Record<string, string>): Promise<void> {
  await mkdir(root, { recursive: true });
  for (const [rel, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, rel)), { recursive: true });
    await writeFile(join(root, rel), text);
  }
}

/** Analyzes `files` with the whole pipeline (no LSP, no git history) and returns the summary. */
export async function scanFiles(files: Record<string, string>, options: ScanOptions = {}): Promise<Scan> {
  const dir = await mkdtemp(join(tmpdir(), "clarifydoc-scan-"));
  const root = join(dir, options.rootName ?? "repo");
  const out = join(dir, "out");
  try {
    if (options.copyFrom) await copyFixture(options.copyFrom, root);
    await writeFiles(root, files);
    await analyze({ projectRoot: root, outputDir: out, lsp: false, gitHistory: false, ...(options.stableOutput ? { stableOutput: true } : {}) });
    return { summary: await loadReportSummary(out), dir, root, out, done: () => rm(dir, { recursive: true, force: true }) };
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
}

/** The symbol links of one strategy (`dispatch:<resolver id>`) that the whole pipeline finds in `files`. */
export async function scanLinks(files: Record<string, string>, strategy: SymbolLink["strategy"]): Promise<SymbolLink[]> {
  const scan = await scanFiles(files);
  await scan.done();
  return (scan.summary.symbolLinks ?? []).filter((link) => link.strategy === strategy);
}

export interface AnalyzeEachOptions {
  /** One language for every file, or a choice per project-relative path (default `typescript`). */
  language?: Language | ((rel: string) => Language);
  /** The `projectId` of a file (default `root`). */
  projectOf?: (rel: string) => string;
}

/** Runs the per-file stage over `files`, in key order, and returns the analyses. */
export async function analyzeEach(files: Record<string, string>, options: AnalyzeEachOptions = {}): Promise<FileAnalysis[]> {
  const root = await mkdtemp(join(tmpdir(), "clarifydoc-each-"));
  const out = await mkdtemp(join(tmpdir(), "clarifydoc-each-out-"));
  try {
    await writeFiles(root, files);
    const languageOf = typeof options.language === "function" ? options.language : () => options.language ?? "typescript";
    const analyses: FileAnalysis[] = [];
    for (const rel of Object.keys(files)) {
      const result = await analyzeFile({
        file: { absolutePath: join(root, rel), relativePath: rel, language: languageOf(rel) },
        frameworkIds: [],
        projectId: options.projectOf ? options.projectOf(rel) : "root",
        outputOpts: { outputDir: out, pretty: false },
        verbose: false,
        projectRoot: root,
        tsconfigAliases: new Map(),
      } as never);
      analyses.push(result!.analysis);
    }
    return analyses;
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(out, { recursive: true, force: true });
  }
}
