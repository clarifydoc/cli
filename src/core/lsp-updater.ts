import { setProjectTestDirectories } from "./test-file-detector.js";
import { readFileSync } from "fs";
import { readFile, writeFile } from "fs/promises";
import { resolve, join } from "path";
import type {
  FileAnalysis,
  ProjectAnalysis,
  Language,
} from "../types/analysis.js";
import type { DiscoveredFile } from "./file-discovery.js";
import {
  writeLspEnhancement,
  writeLspGroundTruth,
  writeSummaryHead,
  type LspEnhancement,
  type OutputOptions,
} from "./output-writer.js";
import { loadReportSummary } from "./report-payload.js";
import { enrichGraphFromSymbolLinks, enrichLinkGraphFromComponentGraph } from "./graph-enrichment.js";
import { analyzeBlastRadius } from "./blast-radius.js";
import { denormalizeProject, denormalizeFileAnalysis } from "./element-registry.js";
import { loadManifestRaw } from "./manifest.js";
import { ensureLanguagesLoaded } from "../extractors/registry.js";
import { visibleName } from "./visible-text.js";
import { parseJson } from "./cut-text.js";

/** Inputs to `updateLsp`: the analysis to enhance and the LSP run settings. */
export interface UpdateLspOptions {
  /** Path to the existing analysis output directory (contains project-summary.json). */
  analysisDir: string;
  /**
   * Optional explicit project root. When omitted, falls back to
   * the `projectRoot` field inside the summary file.
   */
  projectRoot?: string;
  pretty?: boolean;
  verbose?: boolean;
  lspTimeout?: number;
  /**
   * Write the definition questions layer 2 would ask to this file and stop —
   * no server starts. An editor answers them with its own language servers.
   */
  emitQueries?: string;
  /** Answer from this file (`DefinitionAnswerFile`) instead of starting the Docker servers. */
  answers?: string;
  /** Take definitions from SCIP indexes (`index.scip`, one per indexer in a polyglot repository) instead of the Docker servers. */
  scip?: string | string[];
  /** Take definitions from an LSIF dump (`dump.lsif`) instead of the Docker servers. */
  lsif?: string;
}

/**
 * What an LSP update produced: the enhancement file written, the language
 * servers that answered, and how many links each query kind resolved.
 */
export interface UpdateLspResult {
  outputPath: string;
  /** Where the answers came from: `docker`, `editor`, … (`queries` for `emitQueries`). */
  source: string;
  /** Questions the source declined because its answers disagreed. */
  abstained?: number;
  /** Questions written (`emitQueries`). */
  queryCount?: number;
  serversUsed: string[];
  lspResolvedCount: number;
  referenceLinksCount: number;
  elapsedMs: number;
}

/**
 * Reads an existing analysis (from `analyze --no-lsp`), runs LSP enhancement
 * on top, and writes the result as a SEPARATE `lsp-enhancement.json` file.
 * The base `project-summary.json` is NOT modified — the HTML report merges
 * both files at render time.
 *
 * This lets the heavyweight Docker-based LSP step be run independently of
 * (and in parallel with) the fast text-based analysis step.
 */
export async function updateLsp(options: UpdateLspOptions): Promise<UpdateLspResult> {
  const startTime = Date.now();
  const dir = resolve(options.analysisDir);
  const verbose = !!options.verbose;

  // 1. Load the base summary and per-file analyses
  const summaryPath = join(dir, "project-summary.json");
  // denormalizeProject no-ops on old-format artifacts; reconstructs symbolLinks/etc. on new ones.
  const summary = denormalizeProject(parseJson(await readFile(summaryPath, "utf-8")));
  setProjectTestDirectories(summary.testDirectories ?? []);

  const projectRoot = options.projectRoot ?? summary.projectRoot;
  if (!projectRoot) {
    throw new Error(`Cannot determine projectRoot — summary missing projectRoot field and none provided.`);
  }

  const perFileAnalyses: FileAnalysis[] = [];
  for (const relPath of summary.files ?? []) {
    const fileJsonPath = join(dir, `${relPath}.json`);
    try {
      const raw = await readFile(fileJsonPath, "utf-8");
      // denormalizeFileAnalysis no-ops today (Phase 0 identity); future-proofs Phase 4.
      perFileAnalyses.push(denormalizeFileAnalysis(parseJson(raw)));
    } catch (err) {
      if (verbose) {
        console.warn(`  Skipping ${visibleName(relPath)}: ${visibleName((err as Error).message)}`);
      }
    }
  }

  // The passes below ask the plugin of each file's language, and no file was read here that would have loaded it.
  await ensureLanguagesLoaded(new Set(perFileAnalyses.map((a) => a.language)));

  // 2. Reconstruct DiscoveredFile[] from analyses
  const discoveredFiles: DiscoveredFile[] = perFileAnalyses.map((a) => ({
    absolutePath: join(projectRoot, a.filePath),
    relativePath: a.filePath,
    language: a.language as Language,
  }));

  // 3. Run LSP enhancement
  const { enhanceWithLsp, planDefinitionQueries } = await import("../lsp/lsp-enhancer.js");
  const existingLinks = summary.symbolLinks ?? [];
  if (options.emitQueries) {
    const queries = await planDefinitionQueries(projectRoot, perFileAnalyses, existingLinks);
    const outputPath = resolve(options.emitQueries);
    await writeFile(outputPath, JSON.stringify({ projectRoot, queries }, null, options.pretty ? 2 : undefined));
    return { outputPath, source: "queries", serversUsed: [], lspResolvedCount: 0, referenceLinksCount: 0, elapsedMs: Date.now() - startTime, queryCount: queries.length };
  }
  let answers: (import("../lsp/lsp-enhancer.js").DefinitionSource & { abstained(): number }) | undefined;
  if (options.answers || options.scip || options.lsif) {
    const { answersDefinitionSource, readDefinitionAnswers } = await import("../lsp/answers-source.js");
    // The lines where the analysis declares something: what a disagreeing answer is narrowed to.
    const declared = new Set<string>();
    for (const fa of perFileAnalyses) {
      for (const fn of fa.functions) declared.add(`${fa.filePath}:${fn.line}`);
      for (const cls of fa.classes) {
        declared.add(`${fa.filePath}:${cls.line}`);
        for (const m of cls.methods) declared.add(`${fa.filePath}:${m.line}`);
      }
    }
    let file: import("../lsp/answers-source.js").DefinitionAnswerFile;
    // A dump/index that counts UTF-8 bytes or code points and embeds no text: its lines come from the project's own files.
    const lines = new Map<string, string[] | null>();
    const lineText = (rel: string, line0: number) => {
      if (!lines.has(rel)) {
        try {
          lines.set(rel, readFileSync(join(projectRoot, rel), "utf8").split(/\r?\n/));
        } catch {
          lines.set(rel, null);
        }
      }
      return lines.get(rel)?.[line0];
    };
    if (options.scip) {
      const { scipFileAnswers } = await import("../lsp/scip.js");
      const queries = await planDefinitionQueries(projectRoot, perFileAnalyses, existingLinks);
      const scipFiles = [options.scip].flat().map((f) => resolve(f));
      const scip = scipFileAnswers(scipFiles, queries, new Set(perFileAnalyses.map((a) => a.filePath)), lineText);
      file = scip;
      if (verbose) console.log(`  SCIP: ${scipFiles.length} index(es), ${scip.documents} documents, ${file.answers.length}/${queries.length} questions answered`);
    } else if (options.lsif) {
      const { decodeLsif, lsifAnswers } = await import("../lsp/lsif.js");
      const dump = decodeLsif(await readFile(resolve(options.lsif), "utf8"));
      const queries = await planDefinitionQueries(projectRoot, perFileAnalyses, existingLinks);
      file = lsifAnswers(dump, queries, new Set(perFileAnalyses.map((a) => a.filePath)), lineText);
      if (verbose) console.log(`  LSIF: ${dump.documents.size} documents, ${file.answers.length}/${queries.length} questions answered`);
    } else file = await readDefinitionAnswers(resolve(options.answers!));
    answers = answersDefinitionSource(file, (f, line) => declared.has(`${f}:${line}`));
  }
  const lspResult = await enhanceWithLsp({
    projectRoot,
    analyses: perFileAnalyses,
    existingLinks,
    files: discoveredFiles,
    verbose,
    timeout: options.lspTimeout,
    ...(answers ? { source: answers } : {}),
  });

  // 4. Re-derive LSP-dependent fields
  const componentGraph: Record<string, string[]> = {};
  for (const [src, targets] of Object.entries(summary.componentGraph ?? {})) {
    componentGraph[src] = [...targets];
  }
  enrichGraphFromSymbolLinks(componentGraph, lspResult.enhancedLinks);

  const linkGraph = (summary.linkGraph ?? []).map((l) => ({ ...l }));
  enrichLinkGraphFromComponentGraph(linkGraph, componentGraph);

  const lineCounts = new Map<string, number>();
  for (const a of perFileAnalyses) if (a.lineCount !== undefined) lineCounts.set(a.filePath, a.lineCount);
  const blastRadius = analyzeBlastRadius(
    componentGraph,
    lspResult.enhancedLinks,
    perFileAnalyses.length,
    { lineCounts, codeFiles: new Set(perFileAnalyses.map((a) => a.filePath)) },
  );

  // 5. Write the enhancement delta as its own file
  const enhancement: LspEnhancement = {
    symbolLinks: lspResult.enhancedLinks,
    componentGraph,
    linkGraph,
    blastRadius,
    lspStats: {
      source: lspResult.source,
      serversUsed: lspResult.serversUsed,
      lspResolvedCount: lspResult.lspResolvedCount,
      referenceLinksCount: lspResult.referenceLinksCount,
      enhancementTimeMs: lspResult.timeMs,
    },
    enhancedAt: new Date().toISOString(),
  };
  // What a later re-analysis may keep: the added links, keyed by the hashes of
  // the files they join (only with a manifest — an incremental run's).
  const manifest = await loadManifestRaw(dir);
  if (manifest) {
    const links = lspResult.enhancedLinks.filter((l) => l.resolvedBy === "lsp");
    const files: Record<string, string> = {};
    for (const l of links) {
      for (const f of [l.sourceFile, l.targetFile]) {
        const sha = manifest.entries[f]?.sha256;
        if (sha) files[f] = sha;
      }
    }
    enhancement.added = { links, files };
  }

  const outputOpts: OutputOptions = { outputDir: dir, pretty: options.pretty };
  const outputPath = await writeLspEnhancement(enhancement, outputOpts);
  // The head must postdate the delta: this run's delta is fresh (its
  // enhancedAt is now), so the merge applies it wholesale — derive the head
  // from the merged view, the only one the extension would compute.
  await writeSummaryHead(await loadReportSummary(dir), outputOpts);

  // 6. Export the raw query/answer log alongside the merged enhancement, so
  // the text linker can be optimized against it. Only the Docker servers'
  // log: another source's answers are budgeted and editor-dependent, and must
  // not overwrite a complete capture.
  if (lspResult.serversUsed.length > 0 && lspResult.source === "docker") {
    await writeLspGroundTruth(projectRoot, lspResult, outputOpts);
  }

  return {
    outputPath,
    source: lspResult.source,
    ...(answers ? { abstained: answers.abstained() } : {}),
    serversUsed: lspResult.serversUsed,
    lspResolvedCount: lspResult.lspResolvedCount,
    referenceLinksCount: lspResult.referenceLinksCount,
    elapsedMs: Date.now() - startTime,
  };
}
