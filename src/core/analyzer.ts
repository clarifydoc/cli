import { createHash } from "node:crypto";
import { open, readFile } from "fs/promises";
import { resolve as pathResolve, join, relative, sep, basename, extname } from "path";
import { existsSync, readFileSync, readdirSync, statSync } from "fs";
import { globUnignored as glob } from "./clarifydoc-ignore.js";
import { DEFAULT_IGNORE } from "./build-output.js";
import { normalizeRoutePath } from "./route-linker.js";
import { discoverFiles, type DiscoveryOptions, type DiscoveredFile } from "./file-discovery.js";
import { seedFromMainWorktree } from "./worktree-seed.js";
import { runFingerprints } from "./run-fingerprint.js";
import { featureStamp } from "./feature-flags.js";
import { engineCheck } from "./engine-switch.js";
import {
  extractorStamp,
  loadManifest,
  saveManifest,
  cleanupStaleArtifacts,
  classifyFile as classifyFileForCache,
  normalizeManifestKey,
  type Manifest,
  type RunOptions,
  type ManifestEntry,
} from "./manifest.js";
import {
  detectFrameworksAcrossRoots,
} from "./framework-detector.js";
import {
  collectExternalPackages,
  collectInstalledOwners,
  attachPackageUsage,
  deriveFrameworksFromPackages,
  markLocalPackages,
  mergeFrameworkDetections,
} from "./dependency-inventory.js";
import { detectSubProjects, assignProjectId } from "./project-detector.js";
import { DeployRejects } from "./deploy-rejects.js";
import { detectDeployment } from "./deployment.js";
import { readInfraReferences, withReferenceEdges } from "./infra-references.js";
import { procfileEntries, repoFiles } from "./dockerfiles.js";
import { detectGitopsReleases } from "./gitops-releases.js";
import { resolveViewBySuffix, pickByPathAffinity, extensionFamily, isFragmentExtension, escapeRegex } from "../extractors/plugins/shared/path-utils.js";
import { attachServerRedirects } from "./server-redirects.js";
import { buildScreenFlow } from "./screen-flow.js";
import { joinTestNavigations, pagePartsOf } from "./test-navigations.js";
import { linkRenderedViews } from "./rendered-views.js";
import { linkScreenCallers, linkScreenTransfers } from "./screen-callers.js";
import { linkOwnViewPosts } from "./own-view-posts.js";
import { resolveRouteNameRequests } from "./route-name-requests.js";
import { runProjectPasses } from "../extractors/project-passes.js";
import { resolveRouterMounts } from "../extractors/shared/router-mounts.js";
import { dropUncalledRegistrarRoutes } from "./route-liveness.js";
import { gitPathHistory } from "./doc-history.js";
import {
  writeProjectSummary,
  writeReportData,
  writeLspGroundTruth,
  writeImpactDiff,
  writeSummaryHead,
  ensureSelfIgnored,
  beginOutputRun,
  fileAnalysisPath,
  outputBatches,
  writeOutputFilesSync,
  type OutputFile,
  type OutputOptions,
  type OutputWriteResult,
  type OutputWriteTask,
} from "./output-writer.js";
import { acquireAnalysisLock, readLockOwner, AnalysisLockedError } from "./analysis-lock.js";
import { buildReportPayload, loadReportSummary } from "./report-payload.js";
import { analyzeFileOutcome, importRewriteStamp, type FileTask, type FileResult, type SkippedFile } from "./file-analyzer.js";
import { AnalysisWorkerPool, boundHeapGrowth, type FailedFile } from "./worker-pool.js";
import { byOrdinal } from "./ordinal.js";
import { clearTsconfigAliasCache, loadTsconfigAliases } from "../extractors/shared/tsconfig-aliases.js";
import { shareDirectoryEntries } from "../extractors/shared/dir-listings.js";
import { clearWorkspacePackageCache, namesWorkspacePackage, workspacePackageNames } from "../extractors/shared/workspace-packages.js";
import { buildFilePathMap, buildLinkGraph, isExternalPackage, resolveTarget } from "../extractors/shared/link-scoring.js";
import {
  STRIP_SOURCE_EXTENSION_RE,
  EXTERNAL_NAMESPACE_ROOT_RE,
  isStandardImport,
  ACTIVATION_FILE_LANGUAGES,
  ensureLanguagesLoaded,
  pluginScopeOf,
  classifyKnownPackage,
  importPackageScopeOf,
  pluginFor,
  manifestFor,
  PARTIAL_PREFIX_BY_LANGUAGE,
  importsNameDirectories,
  isApiContractLanguage,
  EXTENSION_TO_LANGUAGE,
} from "../extractors/registry.js";
import { libraryImportTest } from "./definition-pick.js";
import { linkProject } from "./symbol-linker.js";
import type { LinkerAnswers, LinkerInput } from "./linker-boundary.js";
import { recorded } from "./linker-recording.js";
import { declaredPackageImports, outsidePackageImports, packageNamesOf } from "./outside-packages.js";
import { collectForeignBindingRules, foreignBindingLinks, withForeignBindingLinks } from "./foreign-bindings.js";
import { namespacedPartPlaces } from "./class-namespaces.js";
import { applyPatches } from "./analysis-patches.js";
import { enrichGraphFromInheritance } from "./inheritance-edges.js";
import { declarationNodes } from "./declaration-nodes.js";
import { addTransitiveThrows, joinMemberEffects } from "./member-effects.js";
import { joinAttributeWrites } from "./attribute-writes.js";
import { applyHttpClientBases } from "./http-client-bases.js";
import { aggregateComplexity } from "./complexity-analyzer.js";
import { detectPatterns, type FileStructure } from "./pattern-detector.js";
import { buildSiblingGraph, sameFileLinksByFile, type SiblingGraph } from "./sibling-graph.js";
import { crossFileCallers, describeSeams, seamsOf } from "./seams.js";
import { buildResponsibilityProfiles } from "./responsibility-profile.js";
import { computeRefactorPressure, resolveRefactorPressureConfig } from "./refactor-pressure.js";
import { loadProjectConfig, matchesAnyGlob, resolveArchitectureOverrides } from "./project-config.js";
import { applySecurityRules } from "./security-rules.js";
import { externalServices } from "./external-services.js";
import { runtimeGraph, typeOnlyEdges } from "./import-kinds.js";
import { rankDataFlows } from "./flow-criticality.js";
import { insideRoot } from "./inside-root.js";
import { checkDocReferences, docReferences, resolveDocLinks, type DocReference } from "./doc-drift.js";
import { scanHistorySecrets } from "./history-secrets.js";
import { findBlockingInAsync, findQueriesInLoops } from "./query-in-loop.js";
import { openLoopShapeCache } from "./loop-shape-cache.js";
import { loopShapesOfFiles } from "./loop-shape-batch.js";
import { consumerEntryPoints } from "./consumer-entries.js";
import { collectProjectCommands, collectTestDirectories, collectTestSetupRuns } from "./project-commands.js";
import { nameCommunities } from "./community-names.js";
import { buildTestCoverage, COVERAGE_CANDIDATES, isSqliteFile, parallelCoverageFiles, parseCoverage, readCoverageDb, routeTestCoverage, type CoverageReportInput } from "./test-coverage.js";
import { diskFileExists, joinConfigFiles } from "./config-files.js";
import { inProjectTestDirectory, isTestFile, setProjectTestDirectories } from "./test-file-detector.js";
import { addEmbeddedFileEdges } from "./embedded-file-edges.js";
import { composeScreenNavigation } from "./screen-navigation.js";
import { checkContracts } from "./contract-check.js";
import { joinEnvVars } from "./env-vars.js";
import { joinConfigKeys, readConfigKeys } from "./config-keys.js";
import { crossFileTaint } from "./cross-file-taint.js";
import { ciRunEntries, detectCiDeploys } from "./ci-pipelines.js";
import { loadCodeOwners } from "./code-owners.js";
import { isGeneratedFile } from "./generated-file-detector.js";
import { TOOL_VERSION } from "./version.js";
import { SCHEMA_VERSION } from "./element-registry.js";
import { detectDuplicates } from "./duplication-detector.js";
import { classifyFileLayers, detectLayerViolations, detectRuleViolations, layerDisagreements, layerEvidence, ruleVerdicts, type LayerTier } from "./layer-analyzer.js";
import { analyzeBlastRadius } from "./blast-radius.js";
import { attachTraceImpact } from "./trace-impact.js";
import { attachRiskVerdicts } from "./risk-verdict.js";
import { computeImpactDiff } from "./impact-diff.js";
import { collectGitHistory, computeHotspots, type GitHistoryResult } from "./git-history.js";
import { analyzeUnusedCode, analyzeReachability, dropVendoredFacts } from "./dead-code.js";
import { dropUnseenNoiseCalls } from "./noise-calls.js";
import { dropYieldedClasses } from "./yielded-classes.js";
import { computeHealthScore, failingImportCycles } from "./health-scorer.js";
import { generateSuggestions } from "./suggestions-engine.js";
import { detectCommunities, groupCommunities } from "./community-detector.js";
import { findGodNodes, findSurprisingConnections, suggestQuestions } from "./topology-analyzer.js";
import { dedupSymbolLinks, dedupSymbolLinksAppend, dropNameCollisionReferences } from "./symbol-dedup.js";
import { isDockerAvailable } from "../lsp/docker-runner.js";
import { getConfigsForLanguages } from "../lsp/lsp-configs.js";
import { computeParamOrigins } from "./param-origins.js";
import { computeParamColumns, fillParamColumnEntities } from "./param-columns.js";
import { joinInheritedAndHttpLinks, routeOwnLinks, synthesizeApiRouteSymbolLinks, synthesizeQueueSymbolLinks } from "./api-route-symbol-links.js";
import { aggregateTypeBlast, buildClassGraph } from "./data-model-blast.js";
import { buildDataAccessGraph, attributeDataAccessToSymbols, entityMatcher } from "./data-access-graph.js";
import {
  attributeApiCallsToSymbols,
  computeDataFlows,
  computeSymbolReachWithWitness,
  attributeGenericDataAccess,
} from "./data-flow-reach.js";
import { buildSymbolSignatures } from "./symbol-signatures.js";
import { vendoredMinoritySet } from "./security-scanner.js";
import { buildEntityGraph, reconcileEntityInheritance, propagateStiRelations, linkEntityModels, synthesizeReferencedTableEntities, synthesizeDeployedTableEntities } from "./entity-graph.js";
import { reconcileProjectEntities } from "../extractors/entities/index.js";
import { detectMigrations } from "./migration-detector.js";
import { registrarValues } from "./registrar-values.js";
import { linkApiCallsToRoutesDetailed, dedupeRoutes, isJoinableRoute, isRootCatchAll, pairContractTwins, pairRegisteredValues, implementedContracts } from "./route-linker.js";
import { buildProjectDependencies, projectServesClosure } from "./project-dependencies.js";
import { readProjectConfig, readProjectProxies, readRouteBases } from "./config-values.js";
import { applyRouteBases, dropUnchangedLocalPaths, stateLocalPaths } from "./route-bases.js";
import { buildServiceAddresses } from "./service-addresses.js";
import { resolveCallOrigins } from "./call-origins.js";
import { clientProxyCalls, dropProxiedDatabaseRows, markConsumedContracts, proxiedOnlyTypes } from "./client-proxies.js";
import { grpcClientCalls } from "./grpc-clients.js";
import { specClientCalls, specClients } from "./spec-client-calls.js";
import { attachHandlerParams, attachRequestSchemas, attachResponseSchemas } from "./request-schemas.js";
import { attachWebhookRoutes } from "./webhook-routes.js";
import { dropProductionToTestLinks, resolveProjectDispatch } from "../extractors/dispatch/index.js";
import { applyAutoImports } from "../extractors/imports-exports/auto-imports.js";
import { applyModuleSearchPaths } from "./module-search-paths.js";
import { includesOf, loadCompilationDatabase, macrosOf, macrosStamp, placeIncludes } from "./compilation-database.js";
import { reconcileProjectRoutes } from "../extractors/route-resolvers/index.js";
import { resolveProjectApiCalls } from "../extractors/data-sources/index.js";
import { buildClassIndex } from "./class-index.js";
import type { OutsideImports } from "./written-supertypes.js";
import { expandRequestFactories, finalizeApiTargets, resolveSymbolicTargets } from "./api-targets.js";
import { expandTypedMemberHoles } from "./typed-member-holes.js";
import { expandChannelFactories } from "./channel-factories.js";
import { expandEntityParameters } from "./entity-parameters.js";
import { bindMixinSelfAccess, captureMixinReceivers } from "./mixin-self.js";
import { joinMqttTopicFilters, resolveMqttTopicHoles, scopeChannelTopics } from "./channel-topics.js";
import { resolveQueueEnvTargets } from "./queue-env-targets.js";
import type { ProjectContext } from "../types/project.js";
import { buildComponentLaunches, buildFormLaunches, markStartupScreens } from "./component-launches.js";
import { buildImportIndex, starReexportTargets, importResolveContext, resolveImportSource, resolveDataSourceStringConstants, type ImportIndex } from "./import-index.js";
import { buildModuleValueLookup, resolveBindingConditions, resolveRouteTemplates, resolveTargetRefs } from "./module-values.js";
import { buildImportDirectoryResolver, packageRootsOf } from "./import-directories.js";
import { applyAttributeRequests } from "./attribute-requests.js";
import { demoteProjectCallDataSources } from "./project-call-data-sources.js";
import { denormalizeFileAnalysis, denormalizeProject } from "./element-registry.js";
import { qualifyNestedSymbols, type RowLines } from "./owner-paths.js";
import { attachTestReach, collectMockedModules, collectTestFunctions, collectTestSuites, collectTestTargets } from "./test-functions.js";
import { confirmInheritedTestMarks } from "./test-inheritance.js";
import {
  UNUSED_IMPORTS_LIMIT,
  type FileAnalysis,
  type Language,
  type ProjectAnalysis,
  type ScreenInfo,
  type ScreenComponentInfo,
  type ScreenComponentCategory,
  type ComplexityInfo,
  type SecurityIssue,
  type TemplateComponentNode,
  type EntityGraph,
  type DataAccessGraph,
  type CoChangePair,
  type FileChurnInfo,
  type HotspotInfo,
  type SymbolReachSummary,
  type DataFlowPath,
  type ProxyRule,
} from "../types/analysis.js";
import type { ImportResolveContext, ReachabilityHooks, ReachabilityModel } from "../types/language-plugin.js";

/**
 * Everything `analyzeProject` needs to run one analysis.
 *
 * `projectRoot` is scanned, `outputDir` receives the per-file JSON and the
 * summaries. `include`/`exclude` are globs relative to the root; `maxFiles`
 * caps discovery for quick looks at huge repos. `lsp` turns on the layer-2
 * Docker enhancement, bounded by `lspTimeout` seconds.
 */
export interface AnalyzeOptions {
  projectRoot: string;
  outputDir: string;
  /** Machine-readable progress (`analyze --progress json`): stages, file counts, the end. Replaces the status line. */
  onProgress?: (event: AnalyzeProgressEvent) => void;
  /**
   * Stops the run at the next stage or file boundary: `analyze` rejects with
   * the signal's reason. Nothing half-written survives as current — the
   * manifest is written last, so the next incremental run re-checks.
   */
  signal?: AbortSignal;
  include?: string[];
  exclude?: string[];
  maxFiles?: number;
  pretty?: boolean;
  verbose?: boolean;
  dryRun?: boolean;
  lsp?: boolean;
  lspTimeout?: number;
  /**
   * When true, files whose mtime + SHA-256 match the on-disk manifest are not
   * re-parsed — their cached FileAnalysis JSON is loaded from disk and reused.
   * Post-analysis (linkGraph, symbolLinks, etc.) always runs on the full set.
   */
  incremental?: boolean;
  /**
   * Collect git churn + hotspots (default true). Silently skipped on non-repos
   * and shallow clones; set false to keep outputs history-free (fixtures).
   */
  gitHistory?: boolean;
  /** Other tools' SARIF files whose findings join the map (each gets the routes that reach it). */
  importSarif?: string[];
  /**
   * API specs outside the analyzed root (an OpenAPI document the backend
   * publishes) whose operations the code's calls are checked against — a
   * frontend-only repository joined to the API it calls. Read as files of the
   * analysis under `@spec/`; `.clarifydoc/config.json` `specs` adds more.
   */
  specs?: string[];
  /**
   * Test coverage reports (lcov, Cobertura, JaCoCo, Clover, Go coverprofile,
   * coverage.py JSON and its `.coverage` data file) to join to the map. Without any, the usual report paths at the root and
   * each sub-project root are tried (`coverage/lcov.info`, `coverage.xml`, …).
   */
  coverage?: string[];
  /** Read every commit's added lines for credentials (cloud keys, tokens, private keys) — opt-in: it walks all of history. */
  historySecrets?: boolean;
  /**
   * Ask OSV (api.osv.dev) about the installed packages' known vulnerabilities
   * (`ExternalPackage.advisories`). The one network call an analysis makes —
   * off unless asked.
   */
  osv?: boolean;
  /** The `fetch` the OSV check uses; a seam for tests, never set from the command line. */
  osvFetch?: typeof fetch;
  /**
   * Write machine-independent artifacts: a sentinel `analyzedAt` and a
   * cwd-relative `projectRoot`. For committed fixtures only.
   *
   * Without it every regeneration rewrites the timestamp and the absolute root
   * in every summary and payload, so a fixture diff can never be read as an
   * extraction diff and two developers' regenerations never agree — which is
   * also what makes a "regenerate and the diff must be empty" CI gate
   * impossible. The repository's committed fixtures still carry the path of
   * the Windows machine they were last generated on.
   */
  stableOutput?: boolean;
}

/** Fixed timestamp written in place of the real one under `stableOutput`. */
export const STABLE_TIMESTAMP = "1970-01-01T00:00:00.000Z";

/**
 * What `analyzeProject` reports back to the CLI once the output is on disk.
 *
 * The counts are for the one-line summary the CLI prints; the per-file
 * detail lives in `outputDir`. `changedFiles`/`removedFiles` are only filled
 * by incremental runs that found a previous manifest to compare against.
 */
export interface AnalyzeResult {
  fileCount: number;
  files: string[];
  outputDir: string;
  interactiveElementCount: number;
  routeCount: number;
  linkCount: number;
  screenCount: number;
  symbolLinkCount: number;
  /** Code files no plugin reads, by extension (`ProjectAnalysis.unreadCode`). */
  unreadCode?: UnreadCode[];
  healthGrade?: string;
  patternCount?: number;
  securityIssueCount?: number;
  suggestionCount?: number;
  /** Files whose content changed vs. the previous manifest (incremental runs
   *  against a prior manifest only). */
  changedFiles?: string[];
  /** Files present in the previous manifest but gone now (same condition). */
  removedFiles?: string[];
  /**
   * Nothing changed since the last incremental run — no file, option, config
   * or git state — so the previous artifacts stand and nothing was rebuilt.
   */
  upToDate?: boolean;
  /** Only documentation changed: doc drift was redone on the previous analysis, nothing else. */
  docsOnly?: boolean;
}

/** Project root as a posix path relative to the working directory, for stable fixtures. */
function stableRoot(projectRoot: string): string {
  const rel = relative(process.cwd(), projectRoot).split(sep).join("/");
  return rel === "" ? "." : rel;
}

// ─── Concurrency pool ────────────────────────────────────────────────────

/**
 * Run async tasks with a bounded concurrency limit.
 * Returns results in original item order.
 */
async function runWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
  onComplete?: (index: number) => void,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < items.length) {
      const i = nextIndex++;
      results[i] = await fn(items[i]!, i);
      onComplete?.(i);
    }
  }

  const workers = Array.from(
    { length: Math.min(concurrency, items.length) },
    () => worker(),
  );
  await Promise.all(workers);
  return results;
}

/**
 * Read a previously-written FileAnalysis JSON from disk and rebuild a FileResult
 * matching what `analyzeFile` would produce. Returns null when the cache file is
 * missing/corrupted so the caller can fall back to a fresh parse.
 *
 * The raw source is re-read only for frontend route files — they're a small
 * subset and the source is needed downstream for screen building.
 */
async function loadCachedFileResult(
  file: DiscoveredFile,
  outputDir: string,
): Promise<FileResult | null> {
  const cachedPath = pathResolve(outputDir, `${file.relativePath}.json`);
  let analysis: FileAnalysis;
  try {
    const raw = await readFile(cachedPath, "utf-8");
    // denormalizeFileAnalysis no-ops on old-format (pre-registry) artifacts.
    analysis = denormalizeFileAnalysis(JSON.parse(raw));
  } catch {
    return null;
  }
  if (!analysis || !analysis.filePath) return null;

  // Pull per-file complexity/security out of the cached analysis so the
  // project-level aggregators see the same data they would from a fresh parse.
  const complexities = analysis.complexities ?? [];
  const securityIssues = analysis.securityIssues ?? [];

  // Keep the raw source for files that can back a screen: route-config files
  // (caption/nav) AND the UI component files routes resolve to (Vue/JSX/TSX, or
  // anything with template components / interactive elements). buildScreen
  // re-parses the .vue template from this to recover its nesting + v-for.
  const hasFrontendRoute = (analysis.routes ?? []).some((r) => r.kind === "frontend");
  const isUiSource =
    hasFrontendRoute ||
    /\.(vue|svelte|astro|jsx|tsx)$/.test(analysis.filePath) ||
    (analysis.subComponents?.length ?? 0) > 0 ||
    (analysis.interactiveElements?.length ?? 0) > 0;
  let rawSource: string | null = null;
  if (isUiSource) {
    try {
      rawSource = await readFile(file.absolutePath, "utf-8");
    } catch {
      rawSource = null;
    }
  }

  return { analysis, rawSource, complexities, securityIssues };
}

/**
 * The result of a run that found nothing changed: the previous artifacts
 * stand, and only the latest impact is rewritten — to say the last run
 * changed nothing.
 */
async function upToDateResult(outputDir: string, outputOpts: OutputOptions): Promise<AnalyzeResult> {
  const summary = await loadReportSummary(outputDir);
  await writeImpactDiff(computeImpactDiff(summary, [], { removedFiles: [], baseLabel: "previous analysis run" }), outputOpts);
  // Rewrite the head too: an analysis dir written by an older build predates
  // the file, and a moved LSP delta moves the counts summarize() would read.
  await writeSummaryHead(summary, outputOpts);
  return { ...resultOf(summary, outputDir), upToDate: true };
}

/**
 * A run in which only documentation changed — the code fingerprint equals the
 * last run's, the full one does not, no analyzed file changed. Every fact
 * stands but doc drift, the one pass that reads Markdown, so that is redone on
 * the previous analysis, and the summary, payload, impact and manifest are
 * rewritten at the new revision. Git-history facts (churn, co-change) carry
 * over from the last full run.
 */
async function docsOnlyResult(args: {
  projectRoot: string;
  outputDir: string;
  outputOpts: OutputOptions;
  files: readonly DiscoveredFile[];
  manifest: Manifest;
  fingerprints: { full: string; code: string };
  sourceRevision: Promise<ProjectAnalysis["sourceRevision"] | null> | null;
  gitHistory: boolean;
  stableOutput: boolean;
  enginesAgree: () => void;
}): Promise<AnalyzeResult> {
  const prev = denormalizeProject(JSON.parse(await readFile(join(args.outputDir, "project-summary.json"), "utf-8")));
  // Doc drift checks class members by name; the cached per-file JSON has them.
  const analyses = (await Promise.all(args.files.map(async (f) => {
    try {
      return denormalizeFileAnalysis(JSON.parse(await readFile(pathResolve(args.outputDir, `${f.relativePath}.json`), "utf-8")));
    } catch {
      return null;
    }
  }))).filter((a): a is FileAnalysis => !!a?.classes);
  const docDrift = await computeDocDrift(args.projectRoot, analyses, prev.routeMap ?? [], args.gitHistory, args.outputDir).catch(() => undefined);
  const sourceRevision = args.sourceRevision ? await args.sourceRevision : null;
  const summary: ProjectAnalysis = {
    ...prev,
    analyzedAt: args.stableOutput ? STABLE_TIMESTAMP : new Date().toISOString(),
    ...(sourceRevision ? { sourceRevision } : {}),
  };
  if (docDrift) summary.docDrift = docDrift;
  else delete summary.docDrift;
  await writeProjectSummary(summary, args.outputOpts);
  await writeReportData(buildReportPayload(summary), args.outputOpts);
  await writeImpactDiff(computeImpactDiff(summary, [], { removedFiles: [], baseLabel: "previous analysis run" }), args.outputOpts);
  args.enginesAgree();
  await saveManifest(args.outputDir, {
    ...args.manifest,
    ...(sourceRevision ? { revision: { commit: sourceRevision.commit, branch: sourceRevision.branch } } : {}),
    fingerprint: args.fingerprints.full,
    codeFingerprint: args.fingerprints.code,
  });
  // The manifest must be written first: loadReportSummary's age guard reads it
  // when it decides which of the LSP delta's links survive the re-analysis.
  // Same in-memory-first rule as the main path: re-read the summary only when
  // a delta file exists.
  await writeSummaryHead(
    existsSync(join(args.outputDir, "lsp-enhancement.json")) ? await loadReportSummary(args.outputDir) : summary,
    args.outputOpts,
  );
  return { ...resultOf(summary, args.outputDir), docsOnly: true };
}

/** The switches of this run a background refresh repeats: globs and flags only — no path, token or environment value. */
function runOptionsOf(options: AnalyzeOptions, projectRoot: string): RunOptions {
  /** A `--spec` / `--coverage` file as a path under the root; one outside it is dropped, never recorded absolute. */
  const inTree = (given: readonly string[] | undefined): string[] => {
    const out: string[] = [];
    for (const g of given ?? []) {
      const rel = relative(pathResolve(projectRoot), pathResolve(g)).split(sep).join("/");
      if (rel && !rel.startsWith("..") && !/^[a-zA-Z]:/.test(rel) && !rel.startsWith("/") && !rel.startsWith("-") && !out.includes(rel)) out.push(rel);
    }
    return out;
  };
  const specs = inTree(options.specs);
  const coverage = inTree(options.coverage);
  return {
    ...(specs.length ? { spec: specs } : {}),
    ...(coverage.length ? { coverage } : {}),
    ...(options.include?.length ? { include: [...options.include] } : {}),
    ...(options.exclude?.length ? { exclude: [...options.exclude] } : {}),
    ...(options.maxFiles ? { maxFiles: options.maxFiles } : {}),
    lsp: options.lsp !== false,
    features: featureStamp().split(",").filter(Boolean).map((f) => (f.startsWith("-") ? `no-${f.slice(1)}` : f)),
    gitHistory: options.gitHistory !== false,
  };
}

/** The result counts of a summary already on disk. */
function resultOf(summary: ProjectAnalysis, outputDir: string): AnalyzeResult {
  return {
    fileCount: summary.files.length,
    files: [...summary.files],
    outputDir,
    interactiveElementCount: summary.interactiveElements?.length ?? 0,
    routeCount: summary.routeMap?.filter((r) => !r.consumed).length ?? 0,
    linkCount: summary.linkGraph?.length ?? 0,
    screenCount: summary.screens?.length ?? 0,
    symbolLinkCount: summary.symbolLinks?.length ?? 0,
    ...(summary.unreadCode ? { unreadCode: summary.unreadCode } : {}),
    ...(summary.healthScore?.grade ? { healthGrade: summary.healthScore.grade } : {}),
    patternCount: summary.patterns?.length ?? 0,
    securityIssueCount: summary.securityIssues?.length ?? 0,
    suggestionCount: summary.suggestions?.length ?? 0,
    changedFiles: [],
    removedFiles: [],
  };
}

// ─── Progress reporter ──────────────────────────────────────────────────

/**
 * Reports progress to the CLI. In non-verbose mode, shows a single updating
 * status line. In verbose mode, writes each step on its own line.
 */
/**
 * A machine-readable progress event (`analyze --progress json`, one JSON
 * object per line on stderr): the pipeline stage entered, files analyzed so
 * far, and the end of the run. Stage ids are stable; `label` is the human
 * line, free to change.
 */
export type AnalyzeProgressEvent =
  | { event: "stage"; stage: AnalyzeStage; label: string; at: string; filesTotal?: number }
  | { event: "files"; done: number; total: number }
  /** A sub-step inside the current stage ("Finding unreachable code"). */
  | { event: "step"; stage: AnalyzeStage | null; label: string }
  | { event: "done"; ms: number; files: number; upToDate?: boolean };

/** The stages a run passes through, in order; a run need not visit every one. */
export type AnalyzeStage = "discover" | "detect" | "analyze" | "link" | "lsp" | "advanced" | "packages" | "write";

const STAGE_OF: Array<[RegExp, AnalyzeStage]> = [
  [/^Discovering files/, "discover"],
  [/^Detecting (?:sub-projects|frameworks)/, "detect"],
  [/^Analyzing \d+ files/, "analyze"],
  [/^Building dependency graph/, "link"],
  [/^Running LSP enhancement/, "lsp"],
  [/^Analyzing complexity and patterns/, "advanced"],
  [/^Checking packages against OSV/, "packages"],
  [/^Writing project summary/, "write"],
];

/** Per-file events at most this often: a large repository would print one line per file otherwise. */
const FILE_EVENT_MS = 200;

class ProgressReporter {
  private verbose: boolean;
  private active = false;
  private lastLine = "";
  private stage: { name: string; start: number } | null = null;
  private readonly times: Array<{ stage: string; ms: number }> = [];
  private lastStage: AnalyzeStage | null = null;
  private lastFileEvent = 0;

  constructor(
    verbose: boolean,
    /** Throws when the run must not go on: it was cancelled, or two implementations of a unit have differed. */
    private readonly checkpoint: () => void,
    private readonly onEvent?: (e: AnalyzeProgressEvent) => void,
  ) {
    this.verbose = verbose;
  }

  /** The stage event for a step line, once per stage (detect is announced by two lines). */
  private emitStage(message: string): void {
    if (!this.onEvent) return;
    const stage = STAGE_OF.find(([re]) => re.test(message))?.[1];
    if (!stage || stage === this.lastStage) return;
    this.lastStage = stage;
    const total = /^Analyzing (\d+) files/.exec(message);
    this.onEvent({ event: "stage", stage, label: message.replace(/\.{3}$/, ""), at: new Date().toISOString(), ...(total ? { filesTotal: Number(total[1]) } : {}) });
  }

  /** A file finished: an event when the last one is old enough, and always for the final file. */
  fileDone(done: number, total: number): void {
    this.checkpoint();
    if (!this.onEvent) return;
    const now = Date.now();
    if (done < total && now - this.lastFileEvent < FILE_EVENT_MS) return;
    this.lastFileEvent = now;
    this.onEvent({ event: "files", done, total });
  }

  /** Machine progress replaces the human status line. */
  private get quiet(): boolean {
    return !!this.onEvent && !this.verbose;
  }

  /** A stage boundary: the stage that was running gets its time. Per-file ticks are not stages. */
  private mark(message: string): void {
    const name = message.replace(/\.{3}$/, "").replace(/^Analyzing \d+ files$/, "Analyzing files").trim();
    if (this.stage?.name === name) return;
    this.close();
    this.stage = { name, start: Date.now() };
  }

  private close(): void {
    if (this.stage) this.times.push({ stage: this.stage.name, ms: Date.now() - this.stage.start });
    this.stage = null;
  }

  /** The stages so far with their times (closes the running one). */
  timings(): Array<{ stage: string; ms: number }> {
    this.close();
    return [...this.times];
  }

  /** Show a top-level pipeline step (e.g. "Discovering files"). */
  step(message: string): void {
    this.checkpoint();
    this.mark(message);
    this.emitStage(message);
    if (this.verbose) {
      console.log(visibleText(message));
    } else if (!this.quiet) {
      this.writeStatus(message);
    }
  }

  /** Update the current status line (non-verbose only). */
  status(message: string): void {
    this.checkpoint();
    if (!/^Analyzing \[/.test(message)) {
      this.mark(message);
      this.onEvent?.({ event: "step", stage: this.lastStage, label: message.replace(/\.{3}$/, "") });
    }
    if (!this.verbose && !this.quiet) this.writeStatus(message);
  }

  /** Log a detail line (only shown in verbose mode). */
  detail(message: string): void {
    if (this.verbose) console.log(visibleName(message));
  }

  /** A line the user should see however the run is shown: to stderr, unless progress is machine-read. */
  warn(message: string): void {
    if (this.quiet) return;
    this.clear();
    console.warn(visibleText(message));
  }

  /** Print a final line that stays visible. */
  finalize(message: string): void {
    this.clear();
    console.log(visibleText(message));
  }

  /** Clear the in-place status line (non-verbose only). */
  clear(): void {
    if (!this.verbose && this.active) {
      process.stdout.write("\r" + " ".repeat(this.lastLine.length) + "\r");
      this.active = false;
      this.lastLine = "";
    }
  }

  private writeStatus(message: string): void {
    const line = shortened(visibleName(message), 79, 76, "...");
    const padding = Math.max(0, this.lastLine.length - line.length);
    process.stdout.write("\r" + line + " ".repeat(padding));
    this.active = true;
    this.lastLine = line;
  }
}

// ─── Main pipeline ───────────────────────────────────────────────────────

/** A file's reading for its stamp, with `t` added when a manifest declared its folder test code (it reads no routes or taint). */
function withTestReading(reading: string | undefined, inTestDirectory: boolean): string | undefined {
  return inTestDirectory ? (reading ? `${reading}+t` : "t") : reading;
}

/**
 * The stamp a cached analysis was made with: the import-rewrite configuration, plus the project-dependent reading the
 * file got (`readingVariant`) — a project whose file mix flips changes how its headers are read without a byte of
 * theirs changing, and the cache must notice.
 */
function withReading(stamp: string | undefined, reading: string | undefined): string | undefined {
  if (!reading) return stamp;
  return stamp ? `${stamp}:${reading}` : `r:${reading}`;
}

/**
 * Main analysis pipeline:
 * 1. Discover files
 * 2. Detect frameworks
 * 3. Parse each file and run extractors (parallel)
 * 4. Post-analysis: build symbol links
 * 5. Write project summary
 */
export async function analyze(options: AnalyzeOptions): Promise<AnalyzeResult> {
  // A dry run only lists files, so it neither locks nor writes.
  if (options.dryRun) return analyzeProject(options);

  // One writer per analysis directory. Now that the analysis lives in the
  // project by default, a CLI run, the VS Code extension and an MCP server's
  // cold start can all target the same directory at once.
  const lock = await acquireAnalysisLock(options.outputDir, "analyze");
  if (!lock) {
    throw new AnalysisLockedError(options.outputDir, await readLockOwner(options.outputDir));
  }
  try {
    await ensureSelfIgnored(options.outputDir, options.projectRoot);
    const started = Date.now();
    // What a killed run left half-written (the whole tree only after a run that never finished).
    const endOutputRun = await beginOutputRun(options.outputDir, started).catch(() => async () => {});
    const result = await analyzeProject(options);
    options.onProgress?.({ event: "done", ms: Date.now() - started, files: result.fileCount, ...(result.upToDate ? { upToDate: true } : {}) });
    await endOutputRun();
    return result;
  } finally {
    await lock.release();
  }
}

/**
 * The whole pipeline, in order: discover files → detect sub-projects, load the
 * plugins they need, detect frameworks, inventory packages and deployment →
 * analyze every file (worker threads above the size threshold, cached JSON
 * under `--incremental`) → post-analysis (graphs, route and symbol linking,
 * origins, schemas) → optional LSP enhancement → advanced analysis (quality,
 * topology, blast radius, dead code, health) → write per-file JSON, the
 * summary, the viewer payload and the manifest.
 *
 * Called through the exported wrapper that holds the analysis lock; see the
 * `Step` comments inside for where each pass lives.
 *
 * @returns The counts the CLI prints and the lists of changed/removed files
 */
async function analyzeProject(options: AnalyzeOptions): Promise<AnalyzeResult> {
  // Every walk of this run reads a directory once: the listings are shared until it ends.
  const endSharing = shareDirectoryEntries();
  // Held to the run's end, not the pool's: the passes after it fill this heap.
  const liftHeapBound = boundHeapGrowth();
  try {
    const enginesAgree = engineCheck();
    const result = await runPipeline(options, enginesAgree);
    enginesAgree();
    return result;
  } finally {
    endSharing();
    liftHeapBound();
  }
}

async function runPipeline(options: AnalyzeOptions, enginesAgree: () => void): Promise<AnalyzeResult> {
  const { projectRoot, outputDir, verbose, dryRun } = options;
  const checkpoint = () => {
    options.signal?.throwIfAborted();
    enginesAgree();
  };
  const progress = new ProgressReporter(!!verbose, checkpoint, options.onProgress);
  // A run that ends before the manifests are read (a dry run) leaves none of an earlier run's folders behind.
  setProjectTestDirectories([]);

  // Step 1: Discover files
  progress.step("Discovering files...");
  const discoveryOpts: DiscoveryOptions = {
    include: options.include,
    exclude: options.exclude,
    maxFiles: options.maxFiles,
  };
  const discovery = await discoverFiles(projectRoot, discoveryOpts);
  const files = discovery.files;
  // API specs from outside the tree: analyzed beside the code, under a path of their own.
  const externalSpecs = resolveExternalSpecs(projectRoot, options.specs ?? []);
  for (const spec of externalSpecs) files.push(spec);
  if (externalSpecs.length) progress.detail(`  External specs: ${externalSpecs.map((s) => s.absolutePath).join(", ")}`);
  const skippedSensitive = discovery.skippedSensitive;
  const skippedSymlinks = discovery.skippedSymlinks;
  const unreadCode = summarizeUnreadCode(discovery.unreadCode);

  progress.detail(`Found ${files.length} source files`);
  if (skippedSensitive.length > 0) {
    progress.detail(`Skipped ${skippedSensitive.length} sensitive file(s)`);
  }
  if (skippedSymlinks.length > 0) {
    progress.detail(`Skipped ${skippedSymlinks.length} symlink(s) that leave the project root, point at nothing or link a script`);
  }

  if (dryRun) {
    return {
      fileCount: files.length,
      files: files.map((f) => f.relativePath),
      outputDir,
      interactiveElementCount: 0,
      routeCount: 0,
      linkCount: 0,
      screenCount: 0,
      symbolLinkCount: 0,
    };
  }

  // Step 2: Detect sub-projects (monorepo packages, multi-language repos) FIRST,
  // so framework detection can scan each sub-project's own (often nested) manifests.
  progress.step("Detecting sub-projects...");
  const subProjects = await detectSubProjects(projectRoot);
  // Folders a manifest says are test code (a harness crate), before any path is classified.
  const testDirectories = collectTestDirectories(projectRoot, subProjects);
  setProjectTestDirectories(testDirectories);
  // The build's own statement of each translation unit's include directories and macros, when it wrote one.
  const compilationDb = await loadCompilationDatabase(projectRoot, subProjects, files.map((f) => f.relativePath));
  // Coverage reports: named, or found where test runners write them. Part of the run fingerprint.
  const coverageFiles = findCoverageReports(projectRoot, subProjects.map((sp) => sp.root), options.coverage ?? []);

  // Step 2a: Lazily load the language plugins this project actually needs —
  // the languages of the discovered files, plus ecosystems whose build
  // manifests exist at the analyzed root or a sub-project root (go.mod →
  // go, pom.xml → java, …) so their `knownPackages` classify the dependency
  // inventory even with no source files of that language. Framework
  // detection needs no plugin bodies (rules are static-tier), but Step 2c
  // and everything after assume the plugins are loaded.
  const activationLangs = new Set(files.map((f) => f.language));
  for (const rel of ["", ...subProjects.map((sp) => sp.root)]) {
    for (const [name, langs] of ACTIVATION_FILE_LANGUAGES) {
      if (existsSync(join(projectRoot, ...(rel ? [rel] : []), name))) {
        for (const lang of langs) activationLangs.add(lang);
      }
    }
  }
  await ensureLanguagesLoaded(activationLangs);
  // The plugins this analysis consults where a pass reads every plugin's data (package tables): the
  // ones it loaded, never what an earlier analysis in the same process loaded besides.
  let pluginScope = pluginScopeOf(activationLangs);

  // Step 2b: Detect frameworks at the root AND inside each sub-project root.
  progress.step("Detecting frameworks...");
  const { merged: ruleFrameworks, byRoot: frameworksByRoot } = await detectFrameworksAcrossRoots(
    projectRoot,
    subProjects.map((sp) => sp.root),
  );
  for (const sp of subProjects) {
    const fws = frameworksByRoot.get(sp.root);
    if (fws && fws.length > 0) sp.frameworks = fws;
  }

  // Step 2c: Build the full external-dependency inventory across every manifest
  // ecosystem, then fold the frameworks it recognises into the rule-based set
  // (rule-based wins on id collisions; the inventory adds the long tail). This
  // happens before per-file analysis so derived ids (e.g. nextjs/nuxt) reach the
  // route detectors via `frameworkIds`; per-package usage is attached afterward.
  const externalPackages = await collectExternalPackages(
    projectRoot,
    subProjects.map((sp) => sp.root),
    pluginScope,
  );
  // A declared package that is a sub-project of this repository is no
  // third-party dependency: marked `local`, and an edge between the two.
  const localPackageEdges = markLocalPackages(externalPackages, subProjects, (path) => assignProjectId(path, subProjects));
  // A dependency on a sibling's own coordinates (a Maven module's groupId:artifactId) declares the reference too.
  for (const e of localPackageEdges) {
    const sp = subProjects.find((p) => p.id === e.from);
    if (sp && e.from !== e.to && !sp.references?.some((r) => r.project === e.to)) (sp.references ??= []).push({ project: e.to, file: e.file });
  }
  // What the package managers installed (Composer's vendor/ autoload map): makes
  // their import→package mapping reliable; empty when nothing is installed.
  const installedOwners = await collectInstalledOwners(
    projectRoot,
    subProjects.map((sp) => sp.root),
  );
  const frameworks = mergeFrameworkDetections(
    ruleFrameworks,
    deriveFrameworksFromPackages(externalPackages, pluginScope),
  );
  const frameworkIds = frameworks.map((f) => f.id);

  progress.detail(
    frameworks.length > 0
      ? `Detected: ${frameworks.map((f) => f.name).join(", ")}`
      : "No frameworks detected",
  );

  const fileProjects: Record<string, string> = {};
  for (const f of files) {
    fileProjects[f.relativePath] = assignProjectId(f.relativePath, subProjects);
  }
  // What each sub-project holds, by extension: a language whose files share an extension with another's
  // (`manifest.readingVariant`) reads them by their project's mix. Counted here, once, so every worker is told.
  const projectMix = new Map<string, Record<string, number>>();
  for (const f of files) {
    const id = fileProjects[f.relativePath] ?? "root";
    const dot = f.relativePath.lastIndexOf(".");
    if (dot < 0 || f.relativePath.lastIndexOf("/") > dot) continue;
    const ext = f.relativePath.slice(dot).toLowerCase();
    const mix = projectMix.get(id) ?? {};
    mix[ext] = (mix[ext] ?? 0) + 1;
    projectMix.set(id, mix);
  }
  const readingOf = (file: { relativePath: string; language: Language }, projectId: string): string | undefined =>
    manifestFor(file.language)?.readingVariant?.(file.relativePath, projectMix.get(projectId) ?? {});
  const realProjectCount = subProjects.filter((p) => p.id !== "root").length;
  progress.detail(
    realProjectCount > 0
      ? `Detected ${realProjectCount} sub-project${realProjectCount === 1 ? "" : "s"}`
      : "No sub-projects detected (single project)",
  );

  // Step 2d: Deployment topology from compose manifests — which units actually
  // deploy, their infrastructure, and env-evidenced service→service edges.
  // Feeds the report's Context/Deployment (C1/C2) architecture levels.
  // (Read after the files are analyzed: code may declare infrastructure too — an AWS CDK stack.)
  // What the repository's CI pipelines deploy, and when.
  // CI pipelines' deploy steps, and the releases a GitOps controller syncs from the repository.
  const ciDeploys = [
    ...(await detectCiDeploys(projectRoot, subProjects).catch(() => [])),
    ...(await detectGitopsReleases(projectRoot, subProjects).catch(() => [])),
  ];

  // Step 3: Analyze each file (parallel with concurrency limit).
  // When `incremental` is on, classify each file against the manifest first;
  // unchanged files skip parsing and reuse their on-disk FileAnalysis JSON.
  progress.step(`Analyzing ${files.length} files...`);
  const outputOpts: OutputOptions = { outputDir, pretty: options.pretty };
  // Config reads are memoized per process: a long-lived one (an MCP server, watch mode) re-reads them each run.
  clearTsconfigAliasCache();
  clearWorkspacePackageCache();
  const tsconfigAliases = loadTsconfigAliases(projectRoot);
  if (tsconfigAliases.size > 0 && verbose) {
    progress.detail(`  tsconfig aliases: ${[...tsconfigAliases.keys()].join(", ")}`);
  }
  let completedCount = 0;

  // Git churn is pure subprocess I/O — kick it off now so it overlaps the
  // CPU-bound per-file analysis, and await it at summary-assembly time.
  const gitHistoryPromise =
    options.gitHistory === false
      ? null
      : collectGitHistory(projectRoot, files.map((f) => f.relativePath)).catch(
          (e): GitHistoryResult => ({ skipped: (e as Error).message }),
        );

  // The commit the source is at — provenance, and what freshness compares HEAD to.
  const revisionPromise = options.gitHistory === false ? null : readSourceRevision(projectRoot).catch(() => null);

  progress.status("Checking what changed since the last run...");
  // A fresh git worktree starts from the main checkout's analysis.
  if (options.incremental && !dryRun) {
    const seed = await seedFromMainWorktree(projectRoot, outputDir).catch(() => null);
    if (seed) progress.detail(`  Seeded ${seed.files} cached file(s) from the main worktree's analysis (${seed.from})`);
  }
  const prevManifest = options.incremental ? await loadManifest(outputDir) : null;
  // Every run that writes leaves a manifest behind, so the first `--incremental` run after a plain
  // one reuses what it wrote instead of reading every file again; only `--incremental` reads one.
  const keepsManifest = options.incremental === true || !dryRun;
  // What the run is made from besides the files; OSV answers change on their own, so never "up to date" with it.
  // Other files a reading opened (`FileResult.reads`): hashed once per run, however many files read them.
  const readHashes = new Map<string, Promise<string | null>>();
  const hashOf = (abs: string): Promise<string | null> => {
    let hash = readHashes.get(abs);
    if (!hash) {
      hash = readFile(abs).then((bytes) => createHash("sha256").update(bytes).digest("hex"), () => null);
      readHashes.set(abs, hash);
    }
    return hash;
  };
  /** `reads` as the manifest keeps them: project-relative POSIX path → SHA-256, files outside the project left out. */
  const hashReads = async (reads: readonly string[]): Promise<Record<string, string> | undefined> => {
    const out: Record<string, string> = {};
    for (const abs of reads) {
      const rel = relative(projectRoot, abs).split(sep).join("/");
      if (!rel || rel.startsWith("../") || rel === ".." || !insideRoot(projectRoot, rel)) continue;
      const hash = await hashOf(abs);
      if (hash) out[rel] = hash;
    }
    return Object.keys(out).length > 0 ? out : undefined;
  };
  /** Whether every file a cached analysis read still has the bytes it had. */
  const readsUnchanged = async (reads: Record<string, string> | undefined): Promise<boolean> => {
    if (!reads) return true;
    for (const [rel, hash] of Object.entries(reads)) {
      const abs = insideRoot(projectRoot, rel);
      if (!abs || (await hashOf(abs)) !== hash) return false;
    }
    return true;
  };
  const fingerprints = keepsManifest && !dryRun && !options.osv
    ? await runFingerprints(projectRoot, {
        options: {
          extractor: extractorStamp(),
          include: options.include ?? [],
          exclude: options.exclude ?? [],
          maxFiles: options.maxFiles ?? null,
          lsp: options.lsp === true,
          gitHistory: options.gitHistory !== false,
          stableOutput: options.stableOutput === true,
          importSarif: (options.importSarif ?? []).map((f) => pathResolve(f)),
          historySecrets: options.historySecrets === true,
          testDirectories,
          // A file added or removed — even one a plugin skips, which has no manifest entry.
          files: files.map((f) => normalizeManifestKey(f.relativePath)).sort(),
        },
        extraFiles: [...(options.importSarif ?? []).map((f) => pathResolve(f)), ...externalSpecs.map((s) => s.absolutePath), ...coverageFiles, join(projectRoot, ".clarifydoc", "config.json")],
      }).catch(() => null)
    : null;
  const fingerprint = fingerprints?.full ?? null;
  const sameRun = !!fingerprints && prevManifest?.fingerprint === fingerprints.full;
  const sameCode = !!fingerprints && prevManifest?.codeFingerprint === fingerprints.code;
  if (prevManifest && (sameRun || sameCode) && existsSync(join(outputDir, "project-summary.json"))) {
    // Every file the last run kept is unchanged (the fingerprint covers the file list and git's view of the rest).
    const kept = files.filter((f) => normalizeManifestKey(f.relativePath) in prevManifest.entries);
    const states = await Promise.all(kept.map((f) => classifyFileForCache(f.absolutePath, prevManifest.entries[normalizeManifestKey(f.relativePath)]).then((c) => c.state).catch(() => "changed")));
    const readsSame = async () => (await Promise.all(kept.map((f) => readsUnchanged(prevManifest.entries[normalizeManifestKey(f.relativePath)]?.reads)))).every(Boolean);
    if (kept.length === Object.keys(prevManifest.entries).length && states.every((st) => st === "unchanged") && (await readsSame())) {
      if (sameRun) {
        progress.detail("  Up to date: no file, option, config or git state changed since the last run");
        return upToDateResult(outputDir, outputOpts);
      }
      progress.detail("  Only documentation changed: re-checking doc drift on the last analysis");
      return docsOnlyResult({
        projectRoot,
        outputDir,
        outputOpts,
        files: kept,
        manifest: prevManifest,
        fingerprints: fingerprints!,
        sourceRevision: revisionPromise,
        gitHistory: options.gitHistory !== false,
        stableOutput: options.stableOutput === true,
        enginesAgree,
      });
    }
  }
  const newManifestEntries: Record<string, ManifestEntry> = {};
  const newSkipped: Record<string, ManifestEntry> = {};
  /** Generated files left unread for their size, with what their heads import (dead-code analysis follows it). */
  const skippedGenerated: Array<{ filePath: string; projectId: string; language: Language; imports: string[] }> = [];
  let unchangedCount = 0;
  let reparsedCount = 0;
  // Files whose CONTENT changed since the previous manifest (changed + new).
  // Only meaningful against a prior manifest — feeds impact-latest.json.
  const changedSinceLastRun: string[] = [];

  // Per-file analysis is CPU-bound (tree-sitter + extractors), so spread it
  // across worker threads when the project is big enough to amortize worker
  // startup. Falls back to in-process analysis when workers are unavailable
  // (e.g. running from source, CLARIFYDOC_WORKERS=0, or tiny projects).
  const poolSize = AnalysisWorkerPool.defaultSize(files.length);
  const pool = poolSize > 0
    ? AnalysisWorkerPool.create<FileTask | OutputWriteTask, FileResult | SkippedFile | OutputWriteResult>(
        poolSize,
        async (task) => ("write" in task ? writeOutputFilesSync(task.write) : analyzeFileOutcome(task)),
      )
    : null;
  const runTask = (task: FileTask): Promise<FileResult | SkippedFile | FailedFile | null> =>
    pool ? (pool.run(task) as Promise<FileResult | SkippedFile | FailedFile | null>) : analyzeFileOutcome(task);
  // Files a worker died on (out of memory, past the per-file deadline): left
  // out of the analysis, never retried in-process, and said so in the summary.
  const failedFiles: { path: string; reason: string }[] = [];
  // With a pool, keep a couple of extra slots so the main thread can overlap
  // manifest classification / cache reads while every worker stays busy.
  const fileConcurrency = pool ? poolSize + 2 : 8;
  // A pool's workers do not write as they go: a file being created holds up
  // the reads beside it, and creating files does not scale with threads. Each
  // file's JSON comes back with its result and is held here until the sources
  // are read (or this much is held); then a few workers write it in batches
  // while the passes below run. `CLARIFYDOC_HELD_OUTPUT_MB` sets how much is held (default 256).
  const heldMb = Number(process.env.CLARIFYDOC_HELD_OUTPUT_MB);
  const HELD_OUTPUT_BYTES = (Number.isFinite(heldMb) && heldMb >= 0 && process.env.CLARIFYDOC_HELD_OUTPUT_MB !== "" ? heldMb : 256) * 1024 * 1024;
  const OUTPUT_WRITERS = 4;
  let heldOutput: OutputFile[] = [];
  let heldBytes = 0;
  const outputWrites: Promise<OutputWriteResult["unwritten"]>[] = [];
  type OutputPool = NonNullable<typeof pool>;
  const writeBatch = async (workers: OutputPool, batch: OutputFile[]): Promise<OutputWriteResult["unwritten"]> => {
    const outcome = await workers.run(
      { file: { relativePath: `the analysis of ${batch.length} files` }, write: batch },
      batch.map((f) => f.data.buffer as ArrayBuffer),
    );
    if (outcome && "unwritten" in outcome) return outcome.unwritten;
    const error = outcome && "failed" in outcome ? outcome.failed : "no answer from the worker writing it";
    return batch.map((f) => ({ key: f.key, error }));
  };
  const writeHeldOutput = (workers: OutputPool): void => {
    for (const batch of outputBatches(heldOutput, OUTPUT_WRITERS)) outputWrites.push(writeBatch(workers, batch));
    heldOutput = [];
    heldBytes = 0;
  };

  // File-based routes are read relative to the file's own sub-project, under
  // that sub-project's frameworks (see FileTask.routeScope).
  const subProjectById = new Map(subProjects.map((sp) => [sp.id, sp]));
  const routeScopeOf = (relativePath: string, projectId: string): FileTask["routeScope"] => {
    const sp = subProjectById.get(projectId);
    if (!sp?.root) return undefined;
    const root = sp.root.replace(/\\/g, "/").replace(/(?<!\/)\/+$/, "");
    const rel = relativePath.replace(/\\/g, "/");
    if (!rel.startsWith(root + "/")) return undefined;
    const own = sp.frameworks?.map((f) => f.id);
    return { relativePath: rel.slice(root.length + 1), frameworkIds: own?.length ? own : frameworkIds };
  };

  progress.status("Reading cached results and analyzing changed files...");
  let results: (FileResult | null)[];
  try {
    results = await runWithConcurrency(
      files,
      fileConcurrency,
      async (file, _i) => {
        progress.detail(`  Analyzing: ${file.relativePath}`);
        progress.status(`Analyzing [${completedCount}/${files.length}] ${file.relativePath}`);
        const projectId = fileProjects[file.relativePath] ?? "root";
        const manifestKey = normalizeManifestKey(file.relativePath);

        // The import-rewrite configuration the cached analysis was made with.
        const units = compilationDb.get(file.relativePath);
        const buildMacros = macrosOf(units);
        const macroStamp = macrosStamp(units);
        const includeRel = includesOf(units);
        const includeDirs = includeRel?.flatMap((rel) => {
          const abs = insideRoot(projectRoot, rel);
          return abs ? [abs] : [];
        });
        const buildStamp = [macroStamp, includeRel && includeRel.length > 0 ? JSON.stringify(includeRel) : undefined].filter((s) => s).join("\n");
        const reading = readingOf(file, projectId);
        const rewriteStamp = keepsManifest ? importRewriteStamp(file, projectRoot, tsconfigAliases) : undefined;
        const resolver = keepsManifest
          ? withReading(buildStamp ? `${rewriteStamp ?? ""}|${createHash("sha256").update(buildStamp).digest("hex").slice(0, 12)}` : rewriteStamp, withTestReading(reading, inProjectTestDirectory(file.relativePath)))
          : undefined;
        const stamped = (entry: { mtime: number; sha256: string }): ManifestEntry => (resolver ? { ...entry, resolver } : entry);

        // A file its plugin refused last time, with the same bytes and import configuration: refused again, unread.
        const refused = options.incremental ? prevManifest?.skipped?.[manifestKey] : undefined;
        if (refused) {
          const classification = await classifyFileForCache(file.absolutePath, refused);
          if (classification.state === "unchanged" && refused.resolver === resolver) {
            newSkipped[manifestKey] = refused.mtime === classification.mtime ? refused : stamped({ mtime: classification.mtime, sha256: classification.sha256, ...(refused.generated ? { generated: refused.generated } : {}) });
            if (refused.generated) skippedGenerated.push({ filePath: file.relativePath, projectId, language: refused.generated.language as Language, imports: refused.generated.imports });
            return null;
          }
        }
        if (options.incremental && prevManifest) {
          const prev = prevManifest.entries[manifestKey];
          const classification = await classifyFileForCache(file.absolutePath, prev);
          newManifestEntries[manifestKey] = stamped({ mtime: classification.mtime, sha256: classification.sha256 });
          if (classification.state !== "unchanged") changedSinceLastRun.push(manifestKey);
          if (classification.state === "unchanged" && prev?.resolver === resolver && (await readsUnchanged(prev.reads))) {
            const cached = await loadCachedFileResult(file, outputDir);
            if (cached) {
              unchangedCount++;
              if (prev.reads) newManifestEntries[manifestKey] = { ...newManifestEntries[manifestKey]!, reads: prev.reads };
              return cached;
            }
            // Cache file missing — fall through to fresh parse.
          }
        }

        const outcome = await runTask({
          file, frameworkIds, projectId, outputOpts, verbose: !!verbose,
          projectRoot, tsconfigAliases, routeScope: routeScopeOf(file.relativePath, projectId),
          ...(buildMacros ? { buildMacros } : {}),
          ...(includeDirs && includeDirs.length > 0 ? { includeDirs } : {}),
          ...(keepsManifest ? { reportSkips: true as const } : {}),
          ...(reading ? { reading } : {}),
          ...(testDirectories.length > 0 ? { testDirectories } : {}),
          ...(pool ? { deferWrite: true as const } : {}),
        });
        if (outcome && "failed" in outcome) {
          failedFiles.push({ path: file.relativePath, reason: outcome.failed });
          delete newManifestEntries[manifestKey];
          return null;
        }
        if (outcome && "skipped" in outcome) {
          const entry = newManifestEntries[manifestKey] ?? stamped(await classifyFileForCache(file.absolutePath, undefined).then((c) => ({ mtime: c.mtime, sha256: c.sha256 })));
          newSkipped[manifestKey] = outcome.generated ? { ...entry, generated: outcome.generated } : entry;
          if (outcome.generated) skippedGenerated.push({ filePath: file.relativePath, projectId, ...outcome.generated });
        }
        const result = outcome && "skipped" in outcome ? null : outcome;
        if (result === null) {
          // Skipped (preprocess {skip}: generated API docs, foreign-format
          // xml…) — no output JSON was written, so a manifest entry would make
          // the NEXT incremental run "reuse" whatever stale JSON an older,
          // pre-skip run left at that path and resurrect the skipped file.
          delete newManifestEntries[manifestKey];
          return result;
        }
        if (result.json) {
          const json = result.json;
          delete result.json;
          heldOutput.push({ key: manifestKey, path: fileAnalysisPath(result.analysis.filePath, outputOpts), data: json });
          heldBytes += json.byteLength;
          if (pool && heldBytes >= HELD_OUTPUT_BYTES) writeHeldOutput(pool);
        }
        if (keepsManifest && !prevManifest) {
          // No manifest to compare with (a first incremental run, or a plain one): compute hash for manifest seed.
          const classification = await classifyFileForCache(file.absolutePath, undefined);
          newManifestEntries[manifestKey] = stamped({ mtime: classification.mtime, sha256: classification.sha256 });
        } else if (options.incremental && prevManifest && !newManifestEntries[manifestKey]) {
          const classification = await classifyFileForCache(file.absolutePath, undefined);
          newManifestEntries[manifestKey] = stamped({ mtime: classification.mtime, sha256: classification.sha256 });
        }
        const reads = result.reads ? await hashReads(result.reads) : undefined;
        delete result.reads;
        if (newManifestEntries[manifestKey]) {
          const { reads: _stale, ...entry } = newManifestEntries[manifestKey]!;
          newManifestEntries[manifestKey] = reads ? { ...entry, reads } : entry;
        }
        reparsedCount++;
        return result;
      },
      () => {
        completedCount++;
        progress.fileDone(completedCount, files.length);
      },
    );
  } catch (err) {
    await pool?.destroy();
    throw err;
  }
  // The sources are read: the workers write the files' JSON while the passes
  // below run. Each ends itself when it has nothing left to write: linking
  // blocks this thread, and a worker that waited for it would hold its memory
  // until linking ends.
  if (pool) {
    // Writing the held output needs a few workers, not the whole pool's heaps and grammars.
    pool.shrinkTo(OUTPUT_WRITERS);
    writeHeldOutput(pool);
    pool.finish();
  }
  const outputWritten = Promise.all(outputWrites)
    .then((parts) => parts.flat())
    .finally(() => pool?.destroy());
  // Awaited where the summary is written; a pass that throws before then must not leave it unhandled.
  outputWritten.catch(() => undefined);

  if (options.incremental) {
    progress.detail(`  Incremental: ${unchangedCount} unchanged, ${reparsedCount} reparsed`);
  }
  failedFiles.sort((x, y) => byOrdinal(x.path, y.path));
  if (failedFiles.length > 0) {
    progress.detail(`Skipped ${failedFiles.length} file(s) their analysis worker died on: ${failedFiles.map((f) => f.path).join(", ")}`);
  }

  // Collect successful results
  const allAnalyses: FileAnalysis[] = [];
  // Raw text by path. An incremental run reuses cached analyses of files it
  // never read; a pass that needs one (the .dpr naming the main form, a page's
  // <title>) reads it from disk, exactly as a full run would have.
  const rawSources = new SourceTexts(projectRoot);
  const perFileComplexity: { filePath: string; complexities: ComplexityInfo[] }[] = [];
  const allSecurityIssues: SecurityIssue[] = [];

  for (const result of results) {
    if (!result) continue;
    allAnalyses.push(result.analysis);
    if (result.rawSource) {
      rawSources.set(result.analysis.filePath, result.rawSource);
    }
    // Prefer per-file fields stored on the analysis (works for both fresh and
    // cached paths); fall back to the FileResult fields for the fresh path.
    const complexities = result.analysis.complexities ?? result.complexities;
    if (complexities.length > 0) {
      perFileComplexity.push({ filePath: result.analysis.filePath, complexities });
    }
    const securityIssues = result.analysis.securityIssues ?? result.securityIssues;
    if (securityIssues.length > 0) {
      allSecurityIssues.push(...securityIssues);
    }
  }
  // Sources the passes below read and per-file analysis did not hand over: in parallel, while linking runs.
  const prefetched = rawSources.prefetch(allAnalyses.map((a) => a.filePath)).catch(() => undefined);

  // Drop skipped files from `fileProjects`. A plugin that claims a broad
  // extension (openapi → .yaml/.json, springxml → .xml) discovers every such
  // file but `preprocess` skips the non-matching ones (package.json, tsconfig,
  // k8s manifests, foreign-format xml), which produce no analysis. They were
  // assigned a project id at discovery; prune them so `fileProjects` reflects
  // the analyzed surface rather than raw discovery.
  {
    const analyzedPaths = new Set(allAnalyses.map((a) => a.filePath));
    for (const key of Object.keys(fileProjects)) {
      if (!analyzedPaths.has(key)) delete fileProjects[key];
    }
  }

  progress.status("Resolving routes and imports across files...");
  // A file a plugin handed to another language's reader (a WSDL saved as `.xml`, a `.h` in Objective-C) carries a
  // language discovery did not load here, when a worker or the cache read it; every pass below may ask its plugin.
  await ensureLanguagesLoaded(new Set(allAnalyses.map((a) => a.language)));

  // Plugin project passes (routes generated from a page folder, a component's external template): they add
  // routes and screen facts in memory, so they run BEFORE linkProject, which anchors every route.
  // Links the linker cannot see (C++ header ↔ definition) go on `pendingLinks` — never rewrite per-file JSON.
  const projectPassResult = await runProjectPasses(allAnalyses, { projectRoot, subProjectRoots: subProjects.map((sp) => sp.root) });
  for (const { label, count } of projectPassResult.results) {
    if (count > 0 && verbose) progress.detail(`  ${label}: ${count}`);
  }

  // A team's own wrappers, declared in .clarifydoc/config.json: their call
  // sites become api-calls, routes and database accesses before anything links them.
  const extractPatterns = loadProjectConfig(projectRoot).config.extract;
  if (extractPatterns) {
    const got = await applyExtractPatterns(allAnalyses, projectRoot, extractPatterns);
    progress.detail(`  Config patterns: ${got.httpCalls} HTTP call(s), ${got.routes} route(s), ${got.db} database access(es)`);
  }

  // Vendored libraries copied into the tree (`public/js/plugins/ckeditor`,
  // `third_party/`) are not this project's screens, endpoints or tables: their
  // sample pages, requests and queries leave the chain before anything joins
  // them. Project-level + in-memory; the per-file JSON keeps what the file says.
  const vendoredPaths = dropVendoredFacts(allAnalyses);
  if (vendoredPaths.size > 0 && verbose) progress.detail(`  vendored files (no screens, calls or data): ${vendoredPaths.size}`);

  dropYieldedClasses(allAnalyses);

  // Bare calls named like stdlib noise stay only where the project declares a function of the name.
  dropUnseenNoiseCalls(allAnalyses);

  // Step 4: Post-analysis

  pluginScope = pluginScopeOf([...pluginScope, ...allAnalyses.map((a) => a.language)]);

  // One project-wide import index, shared across the router mount resolver and
  // every serial builder that resolves cross-file references (screens, type
  // blast, class graph). Building it once avoids re-iterating all imports.
  // Names a framework puts in scope without an import line, as the imports they stand for.
  const autoImportCount = applyAutoImports(allAnalyses);
  if (autoImportCount > 0 && verbose) progress.detail(`  auto-imported names: ${autoImportCount}`);
  // A bare import two files answer to, settled by the project's build files (search paths, named unit files).
  const searchPathCount = await applyModuleSearchPaths(allAnalyses, projectRoot, subProjects);
  // An include the compiler resolves by its `-I` directories, which the suffix fallback cannot tell apart.
  const includeCount = compilationDb.size > 0 ? placeIncludes(allAnalyses, compilationDb, new Set(allAnalyses.map((a) => a.filePath))) : 0;
  if (includeCount > 0 && verbose) progress.detail(`  includes placed by the compilation database: ${includeCount}`);
  if (searchPathCount > 0 && verbose) progress.detail(`  imports placed by build search paths: ${searchPathCount}`);

  // Out-of-line definitions written through a namespace their file never opens join their class.
  applyPatches(allAnalyses, namespacedPartPlaces(allAnalyses));
  const importIndex = buildImportIndex(allAnalyses, subProjects);
  const starReexports = starReexportTargets(allAnalyses, importIndex);
  const knownFiles = new Set(allAnalyses.map((a) => a.filePath));
  const analysisByPath = new Map(allAnalyses.map((a) => [a.filePath, a]));
  const subProjectRoots = new Map(subProjects.map((p) => [p.id, p.root.replace(/\\/g, "/").replace(/(?<!\/)\/+$/, "")]));
  const workspacePackage = (source: string): boolean => namesWorkspacePackage(projectRoot, source);
  const packageNames = packageNamesOf(externalPackages, workspacePackageNames(projectRoot));
  const thirdPartyImport = declaredPackageImports(packageNames.declared);
  const otherPackage = outsidePackageImports(packageNames);
  const outsideImports: OutsideImports = {
    libraryImport: libraryImportTest(allAnalyses, (f) => analysisByPath.get(f), buildFilePathMap(allAnalyses), packageRootsOf(subProjects), otherPackage),
    thirdParty: otherPackage,
  };
  const classIndex = buildClassIndex(allAnalyses, importIndex, outsideImports);
  // The directory each package import names (Go: by its go.mod module path).
  const importDirectory = buildImportDirectoryResolver(allAnalyses, subProjects);
  const moduleValue = buildModuleValueLookup(allAnalyses, importIndex, classIndex, importDirectory);
  let ownImportCtx: ImportResolveContext | undefined;
  const projectContext: ProjectContext = {
    importIndex,
    classes: classIndex,
    resolveModule: (fromFile, specifier) => resolveImportSource(fromFile, specifier, knownFiles),
    resolveImport: (fromFile, source, specifier) => {
      const own = manifestFor(analysisByPath.get(fromFile)?.language as Language)?.resolveImport;
      if (!own) return resolveImportSource(fromFile, source, knownFiles, specifier);
      return own(fromFile, source, specifier, (ownImportCtx ??= importResolveContext(allAnalyses, knownFiles, subProjects)));
    },
    fileOf: (path) => analysisByPath.get(path),
    projectRootOf: (id) => subProjectRoots.get(id) ?? null,
    moduleValue,
  };
  // Requests through a URL in a markup attribute a page script reads (`data-update-url`).
  const attributeRequests = applyAttributeRequests(allAnalyses);
  if (attributeRequests.kept + attributeRequests.dropped > 0 && verbose) progress.detail(`  attribute URL requests: ${attributeRequests.kept} kept, ${attributeRequests.dropped} no script reads`);
  // A channel or target named by another module's constant (`Topic: kafka.Topic`).
  const valueRefCount = resolveTargetRefs(allAnalyses, moduleValue);
  if (valueRefCount > 0 && verbose) progress.detail(`  targets named by another module's value: ${valueRefCount}`);
  // A registration's profile naming a constant (`@Profile(Profiles.PROD)`).
  const profileCount = resolveBindingConditions(allAnalyses, moduleValue);
  if (profileCount > 0 && verbose) progress.detail(`  profiles named by a constant: ${profileCount}`);
  // A route path naming another module's constant (`@GetMapping(ApiPaths.CLUB)`).
  const routeTemplateCount = resolveRouteTemplates(allAnalyses, moduleValue);
  if (routeTemplateCount > 0 && verbose) progress.detail(`  route paths named by another module's value: ${routeTemplateCount}`);

  // Plugin route passes that need other files: an inherited controller route
  // template, a urlconf include, a router registration whose handler class
  // lives elsewhere. Before mounts, so a resolver may emit mounts to compose.
  const resolvedRouteCount = reconcileProjectRoutes(allAnalyses, projectContext);
  // A table named by an environment variable no deployment descriptor settled (`DataSourceInfo.envRef`)
  // names no table: no row, rather than an access to nothing in particular.
  for (const a of allAnalyses) if (a.dataSources.some((ds) => ds.envRef)) a.dataSources = a.dataSources.filter((ds) => !ds.envRef);
  if (resolvedRouteCount > 0 && verbose) {
    progress.detail(`  routes resolved across files: ${resolvedRouteCount}`);
  }

  // Router mounts: `app.use("/api/auth", authRoutes)` (Express) or
  // `include_router(auth.router, prefix="/users")` (FastAPI) sits in a different
  // file from the endpoints and prefixes their bare router-level paths. Resolve
  // the mount identifier through the import index and apply the prefix so routes
  // carry the path a caller requests and the screen→API join can match them.
  // Runs BEFORE the symbol linker: its `route:<METHOD> <path>` anchors are what
  // the route map, data-flow reach and the Routes tab look a route up by, so
  // they must carry the composed path, not the router-local one. Project-level
  // + in-memory (mirrors reconcileProjectEntities); no per-file JSON change.
  stateLocalPaths(allAnalyses);
  const mountedRouteCount = resolveRouterMounts(allAnalyses, importIndex);
  if (mountedRouteCount > 0 && verbose) {
    progress.detail(`  mounted routes prefixed: ${mountedRouteCount}`);
  }
  // The base a project's configuration serves every route under (a servlet
  // context path): outermost, so after mounts compose; before the anchors.
  const basedRouteCount = applyRouteBases(allAnalyses, await readRouteBases(projectRoot, subProjects));
  if (basedRouteCount > 0) progress.detail(`  Routes under a configured base path: ${basedRouteCount}`);
  dropUnchangedLocalPaths(allAnalyses);
  // Resolvers that match the path a caller requests, now that mounts and bases have composed it.
  reconcileProjectRoutes(allAnalyses, projectContext, undefined, "after-mounts");

  progress.step("Building dependency graph...");
  // Edges only `import type` states, refined once the call links are known (import-kinds.ts).
  const typeOnlyImports: Record<string, string[]> = {};
  // Edges only a dynamic `import()` states: loaded on demand, so no cycle they close is a load-order cycle.
  const dynamicImportEdges: Record<string, string[]> = {};
  // Edges every import of which is load-safe (`ImportInfo.loadSafe`), and edges no import reads a name through at load.
  const loadSafeEdges: Record<string, string[]> = {};
  const lateReadEdges: Record<string, string[]> = {};
  const componentGraph = buildComponentGraph(allAnalyses, typeOnlyImports, dynamicImportEdges, importDirectory, workspacePackage, subProjects, pluginScope, thirdPartyImport, loadSafeEdges, lateReadEdges);
  progress.status("Building link graph...");
  const linkGraph = buildLinkGraph(allAnalyses);
  progress.status("Resolving cross-file symbols...");
  // `docker info` against a stopped daemon takes seconds: ask while the linker works, read the answer at the LSP step.
  const dockerProbe = options.lsp !== false && getConfigsForLanguages(new Set(allAnalyses.map((a) => a.language))).length > 0 ? isDockerAvailable() : undefined;
  const linkerAnswers: LinkerAnswers = {};
  const linkerInput: LinkerInput = { analyses: allAnalyses, subProjects, testDirectories, wants: { attributeWrites: true, libraryTypes: true }, packages: packageNames };
  const { links: linkedRows, needs: handedNeeds, patches, attributeWrites: attributeWriteSites = [], libraryTypes } = recorded(linkerInput, (watch) => linkProject(linkerInput, linkerAnswers, watch));
  applyPatches(allAnalyses, patches);
  let symbolLinks = dedupSymbolLinks(linkedRows);
  if (projectPassResult.pendingLinks.length > 0) {
    symbolLinks = dedupSymbolLinksAppend(symbolLinks, projectPassResult.pendingLinks);
    if (verbose) progress.detail(`  Project-pass links: ${projectPassResult.pendingLinks.length}`);
  }

  // Routes declared or mounted in a named function nothing in the scan calls
  // (no link, no call name, not an entry). Plugins may keep a library export
  // or an app factory another process invokes. Dropped `route:` links go too.
  const liveness = dropUncalledRegistrarRoutes(allAnalyses, symbolLinks);
  symbolLinks = liveness.symbolLinks;
  if (liveness.dropped > 0 && verbose) progress.detail(`  routes in uncalled functions dropped: ${liveness.dropped}`);

  // Resolve dispatch indirection (mediator / command-bus) the generic linker
  // can't see: a controller's `Send(new XQuery())` has no call edge to the
  // handler's Handle method. Language plugins contribute these links; core stays
  // framework-agnostic. Added before LSP + graph enrichment so they flow into
  // the component/link graphs and any LSP pass treats them as existing links.
  const dispatchLinks = resolveProjectDispatch(allAnalyses, linkerAnswers.lookup);
  linkerAnswers.lookup = undefined;
  if (dispatchLinks.length > 0) {
    symbolLinks = dedupSymbolLinksAppend(symbolLinks, dispatchLinks);
    progress.detail(`  Dispatch links: ${dispatchLinks.length}`);
  }
  // Calls through a generated language bridge (flutter_rust_bridge, wasm-bindgen) to the function it binds.
  const bridgeLinks = foreignBindingLinks(allAnalyses, collectForeignBindingRules(projectRoot, subProjects, allAnalyses));
  if (bridgeLinks.length > 0) {
    symbolLinks = withForeignBindingLinks(symbolLinks, bridgeLinks);
    progress.detail(`  Calls through generated bindings: ${bridgeLinks.length}`);
  }

  // Step 4b: LSP enhancement (optional)
  let lspStats: import("../types/analysis.js").LspStats | undefined;
  if (options.lsp !== false) {
    try {
      const { enhanceWithLsp } = await import("../lsp/lsp-enhancer.js");
      progress.step("Running LSP enhancement...");
      const lspResult = await enhanceWithLsp({
        projectRoot,
        analyses: allAnalyses,
        existingLinks: symbolLinks,
        files,
        verbose: !!verbose,
        timeout: options.lspTimeout,
        dockerProbe,
      });
      symbolLinks = dedupSymbolLinks(lspResult.enhancedLinks);
      lspStats = {
        serversUsed: lspResult.serversUsed,
        lspResolvedCount: lspResult.lspResolvedCount,
        referenceLinksCount: lspResult.referenceLinksCount,
        enhancementTimeMs: lspResult.timeMs,
      };
      if (lspResult.serversUsed.length > 0) {
        progress.detail(`  LSP enhancement: +${lspResult.lspResolvedCount} definitions, +${lspResult.referenceLinksCount} references (${lspResult.timeMs}ms)`);
        // Export the raw query/answer log so the text linker can be optimized
        // against what LSP resolved.
        const groundTruthPath = await writeLspGroundTruth(projectRoot, lspResult, outputOpts);
        progress.detail(`  LSP ground truth: ${groundTruthPath}`);
      }
    } catch (err) {
      progress.detail(`LSP enhancement skipped: ${(err as Error).message}`);
    }
  }
  progress.status("Enriching graphs, reading deployment and the route map...");
  // Drop same-name definition-collision "references" (e.g. three microservices
  // each defining `InternalsController.Ping` get cross-linked by LSP/text
  // reference resolution into a false clique → bogus circular dependency). Must
  // run before graph enrichment so the false edges never reach the graph.
  symbolLinks = dropNameCollisionReferences(symbolLinks, allAnalyses);

  // What each file imports, before call edges join the graph: the screen flow's "uses" —
  // a child's emit linked to its parent's handler is no use of the parent.
  const importsOnly: Record<string, string[]> = Object.fromEntries(Object.entries(componentGraph).map(([f, deps]) => [f, [...deps]]));
  // Enrich component graph with edges from symbol links
  // This catches cross-file dependencies that import resolution missed
  // (e.g. Java package imports, Python absolute imports, C# usings)
  enrichGraphFromSymbolLinks(componentGraph, symbolLinks);
  // …and from extends/implements that no import names (same namespace/package),
  // so an interface's dependents include its implementations.
  enrichGraphFromInheritance(componentGraph, allAnalyses, classIndex);
  // …and from the files a source embeds at compile time (`include_str!`).
  await addEmbeddedFileEdges(componentGraph, allAnalyses, diskFileExists(projectRoot));

  // Enrich link graph from component graph edges that buildLinkGraph missed
  // (e.g. Go package imports resolved via directory matching)
  enrichLinkGraphFromComponentGraph(linkGraph, componentGraph);

  // Dynamic-import "opens component" edges (dialogs, lazy components) derived
  // from the finalized symbol links.
  // Delphi navigates by constructing a form class rather than importing it, so
  // those edges come from the form registry instead of the link table.
  const componentLaunches = [
    ...buildComponentLaunches(symbolLinks),
    ...buildFormLaunches(allAnalyses, symbolLinks),
  ];

  // Step 2d (after the files): deployment topology from compose, Kubernetes, Terraform and Dockerfiles,
  // plus the infrastructure code declares (FileAnalysis.deployedResources — CDK stacks).
  const rejects = dryRun ? undefined : await DeployRejects.open(pathResolve(projectRoot), outputDir, options.incremental === true);
  const deployment = await detectDeployment(projectRoot, {
    rejects,
    subProjects,
    fileProjects,
    resources: allAnalyses.filter((a) => a.deployedResources?.length).map((a) => ({ file: a.filePath, resources: a.deployedResources! })),
  });
  await rejects?.save();
  if (deployment) {
    progress.detail(
      `Deployment: ${deployment.services.length} service${deployment.services.length === 1 ? "" : "s"}, ` +
        `${deployment.edges.length} edges (${deployment.composeFiles.length} manifest${deployment.composeFiles.length === 1 ? "" : "s"})`,
    );
  }

  // The files a Dockerfile or compose file names: never in `componentGraph` (every cycle, community and god-node
  // reader would take them for imports); blast radius and `impact` read them beside it (`withReferenceEdges`).
  const fileReferences = await readInfraReferences(projectRoot, allAnalyses, vendoredPaths);

  // Collapse the same endpoint declared twice (Rails: `routes.rb` expansion +
  // controller-action convention) into one richest entry, so the route map and
  // the cross-tier linker don't double-count or pick a code-less handler.
  const languageByPath = new Map(allAnalyses.map((a) => [a.filePath, a.language]));
  // An API interface the project only reaches through a client proxy declares the remote
  // service's endpoints, not routes served here: its calls stay the remote's to join.
  const proxiedOnly = proxiedOnlyTypes(allAnalyses);
  if (proxiedOnly.size > 0) {
    for (const a of allAnalyses) {
      if (isApiContractLanguage(a.language)) continue;
      a.routes = a.routes.filter((r) => !(r.contract && proxiedOnly.has(r.contract.type)));
    }
  }
  const allRoutes = dedupeRoutes(
    allAnalyses.flatMap((a) =>
      a.routes.map((r) => ({ ...r, filePath: a.filePath, projectId: a.projectId ?? "root" })),
    ),
    (r) => isApiContractLanguage(languageByPath.get(r.filePath) ?? ""),
  );
  const allEvents = allAnalyses.flatMap((a) =>
    a.events.map((ev) => ({ ...ev, filePath: a.filePath })),
  );
  const allComponentUsage = allAnalyses.flatMap((a) =>
    a.subComponents.map((c) => ({ ...c, filePath: a.filePath })),
  );
  // Aggregate outbound API calls (kind=api-call data sources)
  const allApiCalls = allAnalyses.flatMap((a) =>
    a.dataSources
      .filter((ds) => ds.kind === "api-call")
      .map((ds) => ({ ...ds, filePath: a.filePath })),
  );
  // A page link to a path the app's own client router serves (`<a href="/clubs/{{id}}">`
  // in a single-page app) is navigation, not a request — unless a server route serves it too.
  {
    const frontendPaths = new Set(allRoutes.filter((r) => r.kind === "frontend").map((r) => `${r.projectId ?? ""}\0${normalizeRoutePath(r.path)}`));
    const servedPaths = new Set(allRoutes.filter((r) => r.kind === "api" && (r.httpMethod ?? "GET") === "GET").map((r) => normalizeRoutePath(r.path)));
    if (frontendPaths.size > 0) {
      const project = (f: string) => analysisByPath.get(f)?.projectId ?? "root";
      let w = 0;
      for (const c of allApiCalls) {
        const link = c.target !== null && c.name === `GET ${c.target}`;
        const path = link ? normalizeRoutePath(c.target!) : "";
        if (link && frontendPaths.has(`${project(c.filePath)}\0${path}`) && !servedPaths.has(path)) continue;
        allApiCalls[w++] = c;
      }
      allApiCalls.length = w;
    }
  }
  progress.status("Resolving API call targets and origins...");
  // Calls through REST client proxies (`personRepository.getPerson(…)` on a
  // JAX-RS proxy a Spring bean builds): outbound calls named by the interface
  // operation they invoke, which the linker joins to the route declaring it.
  // The classes and modules generated from the repository's own OpenAPI documents into a folder the tree lacks.
  const generatedClients = specClients(allAnalyses, (f, n) => importIndex.localFor(f, n), (f, n) => importIndex.sourceFor(f, n));
  const proxyCalls = clientProxyCalls(allAnalyses, (f, n) => importIndex.localFor(f, n), generatedClients);
  allApiCalls.push(...proxyCalls);
  dropProxiedDatabaseRows(allAnalyses, proxyCalls);
  if (proxyCalls.length > 0) progress.detail(`  Calls through client proxies: ${proxyCalls.length}`);
  // Calls through gRPC stubs (`client.GetOrder(ctx, req)` on a `pb.NewOrderServiceClient(conn)`): the rpc they invoke.
  const grpcCalls = grpcClientCalls(allAnalyses, allRoutes);
  allApiCalls.push(...grpcCalls);
  // A stub call a plugin also read as a database row (a receiver named `client`) is the rpc only.
  dropProxiedDatabaseRows(allAnalyses, grpcCalls);
  if (grpcCalls.length > 0) progress.detail(`  Calls through gRPC stubs: ${grpcCalls.length}`);
  // Static calls on a generated service class of the repository's own OpenAPI document (`PlayerService.listPlayers(…)`,
  // the class git-ignored), and a generated module's functions through a namespace import: the spec's operations.
  const specClientRows = specClientCalls(allAnalyses, generatedClients);
  allApiCalls.push(...specClientRows);
  dropProxiedDatabaseRows(allAnalyses, specClientRows);
  if (specClientRows.length > 0) progress.detail(`  Calls on generated service classes: ${specClientRows.length}`);
  // Plugin project passes over the api-call targets — URL-builder helper calls
  // (`axios.get(requestUri('teamtalk','v4'))` → `/api/v4/institution/{}/teamtalk`)
  // so frontend calls funneled through a project URL helper carry a concrete
  // path the cross-tier linker can join. Project-level + in-memory (operates on
  // the aggregated copies; no per-file JSON change), mirroring resolveRouterMounts.
  const resolvedUrlCount = resolveProjectApiCalls(allApiCalls, allAnalyses, projectContext);
  // A request factory's URL is named at each call site
  // (`createFetchHandler('system.status', '/system/status')`).
  // A wrapper of a wrapper (`_post(url)` → `_fetch("POST", url)` → `fetch(url)`) is a factory once
  // the inner one's rows land in it: expand until a round adds nothing.
  let factoryCalls = 0;
  const factoryCovered = new Set<(typeof allApiCalls)[number]>();
  for (let round = 0, added = -1; round < 4 && added !== 0; round++) {
    added = expandRequestFactories(allApiCalls, allAnalyses, importIndex, projectContext.classes, importDirectory, factoryCovered);
    factoryCalls += added;
  }
  if (factoryCalls > 0 && verbose) progress.detail(`  request-factory calls: ${factoryCalls}`);
  // `${this.baseUrl}` / `${environment.apiUrl}`: values a class or a module states.
  resolveSymbolicTargets(allApiCalls, allAnalyses, projectContext);
  // `${item.entityType}` with `item: Favorite` and `entityType: 'clubs' | 'players'`: one URL per value.
  expandTypedMemberHoles(allApiCalls, allAnalyses, projectContext);
  // What no pass resolved is made explicit: a leading runtime base
  // (`${this.baseUrl}series/1`) is split off into `baseExpr`, so the linker
  // treats it as an unknown prefix instead of a path segment.
  finalizeApiTargets(allApiCalls);
  // A test request that names its route by URL helper (`get club_url`) takes the path of the route of that name.
  resolveRouteNameRequests(allApiCalls, allRoutes, (f) => analysisByPath.get(f)?.projectId);
  // A call through a client instance requests the client's base + its path.
  applyHttpClientBases(allApiCalls, allAnalyses, importIndex);
  // Where each call goes: its base followed through the client it is made
  // with, configuration and deployment env, to the service answering that
  // host — so the join below stays inside that service's routes.
  const serviceConfigValues = await readProjectConfig(projectRoot, subProjects);
  const serviceAddresses = buildServiceAddresses(deployment, serviceConfigValues);
  // Dev proxies and gateway routes: stated in code (vite.config.ts) or in
  // configuration files (proxy.conf.json, YARP, Ocelot).
  // The same rule in two files (`proxy.conf.json` and `src/proxy.conf.json`) is one rule.
  const proxyRules: Array<ProxyRule & { project: string }> = [
    ...allAnalyses.flatMap((a) => (a.proxyRules ?? []).map((r) => ({ ...r, project: a.projectId }))),
    ...[...(await readProjectProxies(projectRoot, subProjects))].flatMap(([project, rules]) => rules.map((r) => ({ ...r, project }))),
  ].filter((r, i, all) =>
    all.findIndex((o) => o.project === r.project && o.pathPrefix === r.pathPrefix && o.target === r.target && o.rewriteTo === r.rewriteTo) === i);
  const originCount = resolveCallOrigins({
    calls: allApiCalls,
    analyses: allAnalyses,
    importIndex,
    deployment,
    config: serviceConfigValues,
    addresses: serviceAddresses,
    proxyRules,
  });
  if (originCount > 0) progress.detail(`  Call origins resolved: ${originCount}`);
  const thirdParty = externalServices(allApiCalls);
  progress.status("Building screens and navigation...");
  // MCP tools, editor and CLI commands: entry points that are not routes.
  // How each sub-project is built, tested and started, as its own files say.
  const projectCommands = collectProjectCommands(projectRoot, subProjects);
  // Files the test framework runs while it sets a test run up (migrations, start-up hooks).
  const testSetupRuns = collectTestSetupRuns(projectRoot, subProjects, allAnalyses);
  const mockedModules = collectMockedModules(allAnalyses);
  const allEntryPoints = allAnalyses.flatMap((a) => (a.entryPoints ?? []).map((e) => ({ ...e, filePath: a.filePath, ...(a.projectId ? { projectId: a.projectId } : {}) })));
  if (allEntryPoints.length > 0) progress.detail(`  Entry points: ${allEntryPoints.length} (${[...new Set(allEntryPoints.map((e) => e.kind))].join(", ")})`);
  if (thirdParty.length > 0) progress.detail(`  External services: ${thirdParty.map((s) => `${s.name} (${s.calls})`).join(", ")}`);
  if (resolvedUrlCount > 0 && verbose) {
    progress.detail(`  URL-builder calls resolved: ${resolvedUrlCount}`);
  }
  // Build screens: DFM screens + web screens from routes + routeless UI
  // component files (so their component tree shows in the "Components" group).
  // A screen navigates where the components of other files it builds navigate.
  const composedNavigation = composeScreenNavigation(allAnalyses, componentGraph);
  if (composedNavigation > 0) progress.detail(`  Screen navigation through built components: ${composedNavigation}`);
  const dfmScreens = allAnalyses.flatMap((a) => a.screens ?? []);
  const webScreens = buildScreensFromRoutes(allAnalyses, rawSources, importIndex);
  const screenedFiles = new Set(webScreens.map((s) => s.filePath));
  const componentScreens = buildScreensFromComponents(allAnalyses, rawSources, screenedFiles, importIndex);
  const allScreens = [...dfmScreens, ...webScreens, ...componentScreens].filter((sc) => !vendoredPaths.has(sc.filePath));
  addViewCodeNavigation(allScreens, allAnalyses, rawSources);
  resolveLinkHelpers(allScreens, allAnalyses, rawSources, importIndex);
  canonicalNavigationTargets(allScreens, allRoutes, (f) => analysisByPath.get(f)?.projectId);
  // The Delphi project file names the main form outright — mark it, and the
  // other forms the app creates at startup, so the screen graph has a root.
  markStartupScreens(allAnalyses, allScreens, rawSources);
  // Server-rendered pages: the template a route's handler renders by name is the page it serves.
  const renderedViews = linkRenderedViews(allRoutes, allAnalyses, allScreens, symbolLinks, (f) => rawSources.get(f));
  if (renderedViews > 0) progress.detail(`  Routes rendering a template: ${renderedViews}`);
  // The code that starts a screen: the callers of the function it is declared as.
  const calledScreens = linkScreenCallers(allScreens, symbolLinks);
  if (calledScreens > 0) progress.detail(`  Screens with callers: ${calledScreens}`);
  // A jump (`SymbolLink.jump`, CICS `XCTL`) from the file that starts a screen to one that starts another.
  if (calledScreens > 0) linkScreenTransfers(allScreens, symbolLinks);
  // A POST form with no action posts to the page's own URL: the route rendering the page.
  allApiCalls.push(...linkOwnViewPosts(allScreens, allAnalyses));
  // Copied after the own-page posts are stated on their elements, so the navigation map sees them.
  // A test (or a component story, which the plugins' test patterns name) renders a
  // component with stubs: its buttons are no click of the app.
  const allInteractiveElements = allAnalyses.flatMap((a) =>
    a.interactiveElements.length && isTestFile(a.filePath, a.language) ? [] : a.interactiveElements.map((el) => ({ ...el, filePath: a.filePath })),
  );
  // Where a server route sends the browser on to, and the navigation map that follows it.
  const serverRedirects = attachServerRedirects(allRoutes, allAnalyses, symbolLinks, (f) => rawSources.get(f));
  if (serverRedirects > 0) progress.detail(`  Routes redirecting: ${serverRedirects}`);
  // What a screen file uses is what its markup renders (`<MainLayout>`, `<app-sidebar>`), not every
  // value it imports from a component's file (`import { BreadcrumbsContext } from "./MainLayout"`);
  // the modules it imports that are no screen stay (a hook, column definitions rendering row actions).
  const screenFiles = new Set(allScreens.map((sc) => sc.filePath));
  // A component found by name, not import (Blazor's `<HeaderBar />` in the namespace): the one UI
  // file of that name — the renderer's sub-project first, then any but tests.
  const uiByStem = new Map<string, string[]>();
  for (const f of screenFiles) {
    const stem = f.slice(f.lastIndexOf("/") + 1).replace(/\..*$/, "");
    (uiByStem.get(stem) ?? uiByStem.set(stem, []).get(stem)!).push(f);
  }
  // Which sub-projects each one uses — imports and the calls joined to them (a Razor app reaching its
  // component library by namespace): a component found by name lives in one of them.
  const projectImports = new Map<string, Set<string>>();
  for (const [f, deps] of Object.entries(componentGraph)) {
    const from = analysisByPath.get(f)?.projectId ?? "root";
    for (const d of deps) {
      const to = analysisByPath.get(d)?.projectId ?? "root";
      if (to !== from) (projectImports.get(from) ?? projectImports.set(from, new Set()).get(from)!).add(to);
    }
  }
  // Tags a plugin says its components are used by (Angular selectors): tag → the one file declaring it.
  const tagged = new Map<string, string[]>();
  for (const a of allAnalyses) {
    const tags = pluginFor(a.language as Language)?.componentTags?.(a) ?? [];
    for (const t of tags) {
      const k = t.toLowerCase().replace(/-/g, "");
      (tagged.get(k) ?? tagged.set(k, []).get(k)!).push(a.filePath);
    }
  }
  const taggedFile = (name: string, from: FileAnalysis): string | null => {
    const files = (tagged.get(name.toLowerCase().replace(/-/g, "")) ?? []).filter((f) => {
      const p = analysisByPath.get(f)?.projectId ?? "root";
      return p === (from.projectId ?? "root") || !!projectImports.get(from.projectId ?? "root")?.has(p);
    });
    return files.length === 1 ? files[0]! : null;
  };
  // A template include by path (`{{template "user/auth/signin_inner"}}`): the UI file at that path suffix.
  const includedFile = (spec: string | null | undefined, from: FileAnalysis): string | null => {
    if (!spec || !spec.includes("/") || spec.startsWith(".")) return null;
    const tail = "/" + spec.replace(/^\/+/, "").replace(/\.[\w.]+$/, "");
    const hits = [...screenFiles].filter((f) => ("/" + f.replace(/\.[\w.]+$/, "")).endsWith(tail) && f !== from.filePath);
    const same = hits.filter((f) => analysisByPath.get(f)?.projectId === from.projectId);
    const pick = same.length > 0 ? same : hits;
    return pick.length === 1 ? pick[0]! : null;
  };
  const screenNamed = (name: string, from: FileAnalysis): string | null => {
    // A name the file imports comes from where the import says (a package's `<Button>`), never a namesake.
    if (from.imports.some((i) => i.specifiers.includes(name) || Object.keys(i.aliases ?? {}).includes(name))) return null;
    const project = from.projectId ?? "root";
    const reach = projectImports.get(project);
    const files = (uiByStem.get(name) ?? []).filter((f) => {
      if (f === from.filePath || isTestFile(f, analysisByPath.get(f)?.language ?? from.language)) return false;
      const p = analysisByPath.get(f)?.projectId ?? "root";
      return p === project || !!reach?.has(p);
    });
    const same = files.filter((f) => (analysisByPath.get(f)?.projectId ?? "root") === project);
    const pick = same.length > 0 ? same : files;
    return pick.length === 1 ? pick[0]! : null;
  };
  const usesGraph: Record<string, string[]> = {};
  for (const a of allAnalyses) {
    const imported = importsOnly[a.filePath] ?? [];
    if (imported.length === 0 && (!screenFiles.has(a.filePath) || (a.subComponents.length === 0 && !a.templateTree?.length))) continue;
    if (!screenFiles.has(a.filePath)) {
      usesGraph[a.filePath] = imported;
      continue;
    }
    const rendered = new Set<string>();
    // What the markup renders: its sub-components, and the components of its template tree
    // (an Angular component's external template, read into the tree after per-file analysis).
    const treeNames: Array<{ name: string; importSource?: string | null }> = [];
    const walkTree = (nodes: TemplateComponentNode[] | undefined) => { for (const n of nodes ?? []) { if (!n.element) treeNames.push({ name: n.name }); walkTree(n.children); } };
    walkTree(a.templateTree);
    for (const sub of [...a.subComponents, ...treeNames]) {
      const pascal = sub.name.replace(/(?:^|-)([a-z])/g, (_, c: string) => c.toUpperCase());
      const target = importIndex.localFor(a.filePath, sub.name) ?? importIndex.localFor(a.filePath, pascal) ?? taggedFile(sub.name, a)
        ?? includedFile(sub.importSource, a) ?? screenNamed(pascal, a) ?? (pascal !== sub.name ? screenNamed(sub.name, a) : null);
      if (target) rendered.add(target);
    }
    usesGraph[a.filePath] = [...new Set([...imported.filter((d) => rendered.has(d) || !screenFiles.has(d)), ...rendered])];
  }
  const routerOutlets = new Set(allAnalyses.filter((a) => {
      const outlet = manifestFor(a.language as Language)?.routerOutlet;
      if (!outlet || !screenFiles.has(a.filePath)) return false;
      // An Angular component's outlet is in its external template.
      const template = a.angularTemplateUrl ? posixJoin(a.filePath.slice(0, a.filePath.lastIndexOf("/") + 1), a.angularTemplateUrl) : null;
      return outlet.test(rawSources.get(a.filePath) ?? "") || (!!template && outlet.test(rawSources.get(template) ?? ""));
    }).map((a) => a.filePath));
  const screenFlow = buildScreenFlow({
    screens: allScreens,
    routes: allRoutes,
    launches: componentLaunches,
    elements: allInteractiveElements,
    componentGraph: usesGraph,
    outlets: routerOutlets,
    projectOf: (f) => analysisByPath.get(f)?.projectId,
    // Two apps' pages are no link targets of each other: only sub-projects one imports from the other share pages.
    related: (a, b) => a === b || !!projectImports.get(a ?? "root")?.has(b ?? "root") || !!projectImports.get(b ?? "root")?.has(a ?? "root"),
  });

  progress.status("Linking API calls to routes...");
  // Cross-tier join: match each outbound api-call to the inbound route serving
  // it (by HTTP method + normalized path). Connects the two halves of the
  // screen→API→DB chain that the extractors produce independently.
  // An API description's row (OpenAPI, …) yields to the code row implementing
  // it — the handler, which is what leads on to the data.
  const isContractRoute = (r: { filePath: string }) =>
    isApiContractLanguage(analysisByPath.get(r.filePath)?.language ?? "");
  const contractTwins = pairContractTwins(allRoutes, symbolLinks, isContractRoute);
  for (const [contract, code] of contractTwins) contract.implementedBy = { filePath: code.filePath, line: code.line };
  // A registrar serving one route per name its calls hand it: the call, or the contract row, that names one reaches only its own.
  const handedValues = registrarValues(allRoutes, symbolLinks, analysisByPath);
  const inferredTwins = pairRegisteredValues(allRoutes, symbolLinks, isContractRoute, contractTwins, handedValues);
  for (const [contract, code] of inferredTwins) {
    contract.implementedBy = { filePath: code.filePath, line: code.line, confidence: "INFERRED" };
    contractTwins.set(contract, code);
  }
  const implementedContractRows = implementedContracts(allRoutes, symbolLinks, isContractRoute, (f) => analysisByPath.get(f)?.projectId);
  // A contract document the project only calls through a client proxy (a bundled WSDL behind
  // `getPort`) keeps its rows for those calls to join, marked as no route it serves.
  const consumedContracts = markConsumedContracts(allRoutes, proxiedOnly, isContractRoute,
    (r) => contractTwins.has(r) || implementedContractRows.has(r));
  if (consumedContracts > 0) progress.detail(`  Consumed contract operations: ${consumedContracts}`);
  const { links: apiRouteLinks, stats: apiRouteLinkStats } = linkApiCallsToRoutesDetailed(allApiCalls, allRoutes, {
    isContract: isContractRoute,
    factoryCovered,
    projectOf: (f) => analysisByPath.get(f)?.projectId,
    servedBy: projectServesClosure(componentGraph, (f) => analysisByPath.get(f)?.projectId),
    contractTwins,
    inferredTwins: new Set(inferredTwins.keys()),
    registrarValues: handedValues,
    // A vendored copy of a contract (a client's own `.proto`) yields to the copy its service implements.
    implementedContracts: implementedContractRows,
  });
  if (apiRouteLinks.length > 0) {
    progress.detail(`  API↔route links: ${apiRouteLinks.length}`);
  }

  progress.status("Attaching request schemas and parameter origins...");
  // Request schema per endpoint: the body parameter's class, flattened through
  // its bases and mapped to JSON by the route's language plugin. In-memory on
  // the aggregated rows (like the mounts/URL-builder passes); a consumer that
  // calls endpoints rather than reads about them needs it next to the route.
  const handlerParamCount = attachHandlerParams(allRoutes, allAnalyses);
  const schemaCount = attachRequestSchemas(allRoutes, allAnalyses);
  const responseSchemaCount = attachResponseSchemas(allRoutes, allAnalyses);
  // Routes that receive a third-party webhook, and whether they check its signature.
  const webhookRoutes = attachWebhookRoutes(allRoutes, allAnalyses);
  if (webhookRoutes.webhooks > 0) progress.detail(`  Webhook routes: ${webhookRoutes.webhooks}`);
  if (responseSchemaCount > 0) progress.detail(`  Response schemas: ${responseSchemaCount} route(s)`);
  if ((handlerParamCount > 0 || schemaCount > 0) && verbose) {
    progress.detail(`  route params from handlers: ${handlerParamCount}, request schemas: ${schemaCount}`);
  }

  // Turn the api↔route join into call-graph edges (frontend caller → route
  // handler) so Call Traces cross the HTTP boundary — without these, a click
  // handler's trace stops at fetch() and the backend trace starts fresh, and
  // the trace view's transitive entity propagation can never reach a screen.
  // Appended after enrichGraphFromSymbolLinks ran, so the component dependency
  // graph is untouched; blast radius (below) does include them — a handler's
  // blast genuinely covers the screens that call it.
  const apiSymbolLinks = synthesizeApiRouteSymbolLinks(apiRouteLinks, allAnalyses, symbolLinks);
  // The receiver class a call into a mixin ran on, for its own-receiver accesses — before `viaType` is dropped below.
  const mixinReceivers = allAnalyses.some((a) => a.dataSources?.some((d) => d.mixinSelf)) ? captureMixinReceivers(symbolLinks) : null;
  symbolLinks = joinInheritedAndHttpLinks(symbolLinks, apiSymbolLinks, allAnalyses);
  if (apiSymbolLinks.length > 0) progress.detail(`  API→handler trace links: ${apiSymbolLinks.length}`);

  // A "database" data source recognised by method name whose call the linker
  // resolves into the project's own code (an API client, a service, an
  // in-memory store) is not database access — the function it calls is.
  // Before the data-access graph, per-symbol attribution and responsibility
  // profiles read the data sources.
  // Which value feeds each slot of an API call's URL: a screen's route parameter, a literal, through the calls between.
  const paramOrigins = computeParamOrigins({ analyses: allAnalyses, symbolLinks, apiRouteLinks, routes: allRoutes, screens: allScreens, componentGraph });
  if (paramOrigins.length > 0) progress.detail(`  Parameter origins: ${paramOrigins.length} (${paramOrigins.filter((p) => p.origin.kind === "route-param").length} from a route parameter)`);

  const projectCallSources = demoteProjectCallDataSources(allAnalyses, symbolLinks);
  if (projectCallSources > 0) {
    progress.detail(`  Data sources that are calls into project code: ${projectCallSources}`);
  }
  // Step 4c: Advanced analysis
  progress.step("Analyzing complexity and patterns...");

  // Generated/vendored trees (barrel detection + conventional dirs like
  // jOOQ `…/generated/`, `vendor/`, `public/js/plugins/`) plus minified or
  // bundled artifacts are code the team doesn't author — findings inside them
  // (god objects in codegen output, duplicate helpers in a vendored library,
  // security issues in a webpack bundle) are noise, so they're dropped at
  // aggregation and the tabs and health score agree. Detected BEFORE the
  // finding detectors so their output can be filtered.
  //
  // Each language's reachability model (package.json entries, module
  // resolution) is loaded here because the barrel detection needs it: a
  // package's PUBLIC barrel (`main: "dist/index.js"` → src/index.ts) is
  // authored API, not codegen output. The dead-code pass below reuses it.
  const reachabilityModels = new Map<Language, ReachabilityModel>();
  {
    const loaded = new Map<ReachabilityHooks, ReachabilityModel>();
    // Unreadable files are still files: an import of one resolves to it.
    const analyzedFiles = new Set([...allAnalyses.map((a) => a.filePath), ...skippedSensitive, ...skippedSymlinks, ...failedFiles.map((f) => f.path), ...skippedGenerated.map((g) => g.filePath)]);
    // One context for every model: plugins share per-analysis work through it
    // (the configuration-file listing).
    const loadContext = { projectRoot, roots: subProjects.map((sp) => sp.root), files: analyzedFiles };
    for (const lang of [...new Set(allAnalyses.map((a) => a.language))].sort()) {
      const hooks = pluginFor(lang)?.reachability;
      if (!hooks) continue;
      let model = loaded.get(hooks);
      if (!model) {
        model = await hooks.load(loadContext);
        loaded.set(hooks, model);
      }
      reachabilityModels.set(lang, model);
    }
  }
  const publicEntries = new Set(
    [...new Set(reachabilityModels.values())].flatMap((m) => m.manifestEntries.map((e) => e.file)),
  );
  const { generatedRoots, unusedFiles } = analyzeUnusedCode(allAnalyses, componentGraph, publicEntries);
  {
    // Generated and vendored folders that still hold analyzed files: entries `.clarifydocignore` could take.
    const suggested = ignoreSuggestionLines(ignoreSuggestions(allAnalyses.map((a) => a.filePath), generatedRoots));
    for (const line of suggested) progress.detail(`  ${line}`);
  }
  if (unusedFiles.length > 0) {
    progress.detail(`  Unused (generated): ${unusedFiles.length} file(s) under ${generatedRoots.join(", ")}`);
  }
  // The repository's own `.clarifydoc/config.json` (optional, never fatal):
  // architecture layers, exempt trees, generated globs, scoring thresholds.
  const projectConfig = loadProjectConfig(projectRoot);
  // Kept as well as printed: verbose-only warnings are invisible to anyone
  // analyzing from an editor or through MCP, which is most users of the config.
  const configWarnings: string[] = [...projectConfig.warnings];
  for (const w of projectConfig.warnings) progress.detail(`  Config: ${w}`);
  // Rule ids on every finding of ours, and the team's rule settings applied — to copies, so the
  // cached per-file results stay what the source says.
  {
    const ruled = applySecurityRules(allSecurityIssues, projectConfig.config.security);
    allSecurityIssues.splice(0, allSecurityIssues.length, ...ruled.issues);
    if (ruled.dropped > 0) progress.detail(`  Security rules: ${ruled.dropped} finding(s) of rules the config turns off`);
  }
  const architecture = resolveArchitectureOverrides(projectConfig.config);
  if (projectConfig.path && verbose) {
    progress.detail(
      `  Config: ${architecture.layers.length} layer rule(s), ${architecture.exempt.length} exempt, ${architecture.generated.length} generated pattern(s)`,
    );
  }
  const isConfiguredGenerated = (f: string): boolean => matchesAnyGlob(f, architecture.generated);
  // Language-idiomatic codegen that names FILES rather than folders
  // (`Form1.Designer.cs`, `user.pb.go`) or says so in its header (`// Code
  // generated … DO NOT EDIT.`) — invisible to the directory-based detection,
  // so its size and repetition counted against the team.
  const pluginGenerated = new Set(
    allAnalyses.filter((a) => a.generated || isGeneratedFile(a.filePath, a.language)).map((a) => a.filePath),
  );
  if (pluginGenerated.size > 0) {
    progress.detail(`  Generated (by convention): ${pluginGenerated.size} file(s) excluded from quality signals`);
  }

  const minifiedFiles = new Set(allAnalyses.filter((a) => a.minified).map((a) => a.filePath));
  const vendoredFiles = vendoredMinoritySet(allAnalyses);
  const isUnauthored = (f: string): boolean => {
    if (minifiedFiles.has(f) || vendoredFiles.has(f)) return true;
    if (isConfiguredGenerated(f) || pluginGenerated.has(f)) return true;
    if (generatedRoots.length === 0) return false;
    const p = f.replace(/\\/g, "/");
    return generatedRoots.some((r) => p === r || p.startsWith(r + "/"));
  };
  // Environment variables: where the code reads each one, and which deployed services set it.
  const envVars = joinEnvVars(allAnalyses, deployment, (f) => !isUnauthored(f) && !isTestFile(f));
  // Configuration keys the project's config files set, with the code that reads each.
  const configKeys = joinConfigKeys(allAnalyses, allAnalyses.some((a) => a.configKeyReads?.length || a.dataSources.some((d) => d.configRead)) ? await readConfigKeys(projectRoot, subProjects) : [], (f) => !isUnauthored(f), (f, l) => isTestFile(f, l));

  // Field assignments and thrown exception types, resolved to the classes they name.
  // A test file by its language's own rule too (Go `_test.go`), never only the generic folder names.
  const effectLanguages = new Map(allAnalyses.map((a) => [a.filePath, a.language as Language]));
  // The declaration line of rows that name a class or function by label alone, for `qualifyNestedSymbols` (one run's table).
  const rowLines: RowLines = new WeakMap();
  const effectFiles = (f: string): boolean => !isUnauthored(f) && !isTestFile(f, effectLanguages.get(f));
  const memberEffects = joinMemberEffects(allAnalyses, effectFiles, rowLines);
  const declarations = declarationNodes(allAnalyses);
  if (memberEffects.thrownTypes.length > 0) {
    // The functions a transitive throw may be listed on: those of the files the direct rows come from, as they name them.
    const effectFunctions = new Set<string>();
    for (const a of allAnalyses) {
      if (!effectFiles(a.filePath)) continue;
      for (const fn of a.functions) effectFunctions.add(`${a.filePath}\0${fn.name}`);
      for (const cls of a.classes) for (const m of cls.methods) effectFunctions.add(`${a.filePath}\0${cls.name}.${m.name}`);
    }
    memberEffects.thrownTypes = addTransitiveThrows(memberEffects.thrownTypes, symbolLinks, (file, symbol) => effectFunctions.has(`${file}\0${symbol}`), declarations, handedNeeds);
  }

  // Non-code files the code opens by a literal path.
  const configFiles = await joinConfigFiles(allAnalyses, subProjects, (f) => !isUnauthored(f), (f, l) => isTestFile(f, l), diskFileExists(projectRoot));

  // The per-file scanner already skips minified sources; this catches issues
  // cached by older extractor versions and everything under generatedRoots.
  const keptSecurityIssues = allSecurityIssues.filter((i) => !isUnauthored(i.filePath));
  if (keptSecurityIssues.length < allSecurityIssues.length) {
    progress.detail(`  Security: ${allSecurityIssues.length - keptSecurityIssues.length} issue(s) in generated/vendored files dropped`);
    allSecurityIssues.length = 0;
    allSecurityIssues.push(...keptSecurityIssues);
  }

  const complexity = aggregateComplexity(perFileComplexity);

  // Git history → per-file churn + churn×complexity hotspots. Skips (non-repo,
  // shallow clone, git missing) are silent unless verbose — never an error. A
  // partial clone has a history the user would miss, so that one is said.
  let fileChurn: FileChurnInfo[] | undefined;
  let hotspots: HotspotInfo[] | undefined;
  let coChange: CoChangePair[] | undefined;
  const codeOwners = loadCodeOwners(projectRoot) ?? undefined;
  let gitSignal: "applied" | "disabled" | "skipped" = gitHistoryPromise ? "skipped" : "disabled";
  let gitSkipReason: string | undefined;
  if (gitHistoryPromise) {
    const gh = await gitHistoryPromise;
    if ("churn" in gh && gh.churn.length > 0) {
      fileChurn = gh.churn;
      hotspots = computeHotspots(gh.churn, complexity);
      if (gh.coChange.length > 0) {
        // Coupling the imports do not show is the part worth reading.
        coChange = gh.coChange.map((p) => {
          const joined = (componentGraph[p.a] ?? []).includes(p.b) || (componentGraph[p.b] ?? []).includes(p.a);
          return joined ? p : { ...p, hidden: true };
        });
      }
      gitSignal = "applied";
      progress.detail(
        `  Git history: ${gh.churn.length} file(s) across ${gh.commitCount} commit(s), ${hotspots.length} hotspot(s)`,
      );
    } else if ("skipped" in gh) {
      gitSkipReason = gh.skipped;
      if (gh.partialClone) progress.warn(`  Git history (file changes, hotspots) left out. ${gh.skipped}`);
      else if (verbose) progress.detail(`  Git history skipped: ${gh.skipped}`);
    }
  }

  // A grammar that fails to load degrades every file of its language at once,
  // so this count is reported whenever it is non-zero rather than under verbose.
  const parseFallbacks = allAnalyses.filter((a) => a.extraction?.fallback);
  if (parseFallbacks.length > 0) {
    const byLanguage = new Map<string, number>();
    for (const a of parseFallbacks) byLanguage.set(a.language, (byLanguage.get(a.language) ?? 0) + 1);
    const summary = [...byLanguage].map(([lang, n]) => `${lang} ${n}`).join(", ");
    progress.detail(`  Parse fallbacks: ${parseFallbacks.length} file(s) fell back to regex (${summary})`);
  }

  // Which concerns each file mixes (database, http, queue, auth, …) — from
  // classified imports plus data sources/routes/screens. Generated and vendored
  // code is excluded like every other quality signal.
  const responsibilityProfiles = buildResponsibilityProfiles(allAnalyses, pluginScope).filter((r) => !isUnauthored(r.filePath));
  if (responsibilityProfiles.length > 0) {
    const mixed = responsibilityProfiles.filter((r) => r.concernCount >= 3).length;
    progress.detail(`  Responsibilities: ${responsibilityProfiles.length} file(s) touch a boundary, ${mixed} mix 3+ concerns`);
  }
  progress.status("Detecting duplicates and layer violations...");
  const duplicates = detectDuplicates(allAnalyses).filter(
    (d) => !d.occurrences.every((o) => isUnauthored(o.filePath)),
  );
  const fileLayerReasons: Record<string, string> = {};
  const analysisOf = new Map(allAnalyses.map((a) => [a.filePath, a]));
  const fileLayerTiers: Record<string, LayerTier> = {};
  // Routes whose registration a resolver kept in another file (a urlconf, a routes file): that file is the app's routing.
  const routesRegisteredIn = new Map<string, number>();
  for (const a of allAnalyses)
    for (const r of a.routes) if (r.registeredAt && r.registeredAt.file !== a.filePath) routesRegisteredIn.set(r.registeredAt.file, (routesRegisteredIn.get(r.registeredAt.file) ?? 0) + 1);
  const fileLayerMap = classifyFileLayers(
    allAnalyses.map((a) => ({ path: a.filePath, language: a.language })),
    architecture,
    (f) => layerEvidence(analysisOf.get(f), routesRegisteredIn.get(f) ?? 0),
    fileLayerReasons,
    fileLayerTiers,
  );
  const layerSplit = layerDisagreements(allAnalyses, fileLayerMap, fileLayerTiers, isUnauthored, (f) => routesRegisteredIn.get(f) ?? 0);
  // Pages browser tests open by address, joined to the screen at that path.
  const isTestCode = (f: string) => fileLayerMap[f] === "test" || isTestFile(f, analysisOf.get(f)?.language);
  const testNavigations = joinTestNavigations({
    analyses: allAnalyses,
    screens: allScreens,
    projectOf: (f) => analysisOf.get(f)?.projectId,
    isTest: isTestCode,
    outlets: routerOutlets,
  });
  // What each page they open is made of, and the app start it runs.
  const pageParts = testNavigations.length
    ? pagePartsOf({
      rows: testNavigations,
      uses: usesGraph,
      imports: importsOnly,
      lazy: dynamicImportEdges,
      screens: allScreens,
      routeFiles: new Set(allRoutes.filter((r) => r.kind === "frontend").map((r) => r.filePath)),
      mounts: allAnalyses.filter((a) => a.appMount && !isTestCode(a.filePath)).map((a) => a.filePath),
      routedMounts: allAnalyses.filter((a) => a.appMount?.routed && !isTestCode(a.filePath)).map((a) => a.filePath),
      projectOf: (f) => analysisOf.get(f)?.projectId,
      isTest: isTestCode,
    })
    : {};
  if (testNavigations.length) progress.detail(`  Browser test navigations: ${testNavigations.length}, ${testNavigations.filter((n) => n.screens).length} to a screen`);
  if (layerSplit.conflicts.length) progress.detail(`  Layers: ${layerSplit.conflicts.length} file(s) placed by path in a layer their content contradicts`);
  // Runtime import graph for `noCycles` (and later health/pressure): a cycle only
  // `import type` or `import()` closes is not a runtime init hazard.
  const typeOnly = typeOnlyEdges(typeOnlyImports, symbolLinks);
  const layerViolations = [
    ...detectLayerViolations(allAnalyses, componentGraph, fileLayerMap, layerSplit.alternates),
    // The team's own rules (`.clarifydoc/config.json` `rules`), beside the built-in order.
    ...detectRuleViolations(
      allAnalyses,
      componentGraph,
      fileLayerMap,
      architecture.rules,
      runtimeGraph(componentGraph, typeOnly, dynamicImportEdges, loadSafeEdges),
    ),
  ].filter(
    (v) => !isUnauthored(v.sourceFile) && !isUnauthored(v.targetFile),
  );
  // Every team rule's verdict: one that names no file cannot fail, which must not read as one that holds.
  const ruleVerdictList = ruleVerdicts(allAnalyses.map((a) => a.filePath), architecture.rules, layerViolations);
  for (const v of ruleVerdictList) {
    if (v.verdict !== "vacuous") continue;
    const w = `rule "${v.name}" is vacuous: its ${v.unmatched!.map((u) => `"${u}"`).join(" and ")} match${v.unmatched!.length === 1 ? "es" : ""} no analyzed file, so it cannot be broken`;
    configWarnings.push(w);
    progress.warn(`  Rules: ${w}`);
  }

  // Which links come from tests or generated code. The link stands — the test
  // does request that route — but "which screen calls this endpoint" is about
  // production callers, so consumers count these apart. Same definitions the
  // quality signals use.
  apiRouteLinkStats.byRole = { production: 0, test: 0, generated: 0 };
  for (const link of apiRouteLinks) {
    if (isUnauthored(link.source)) link.sourceRole = "generated";
    else if (fileLayerMap[link.source] === "test") link.sourceRole = "test";
    apiRouteLinkStats.byRole[link.sourceRole ?? "production"]++;
  }
  // The other half of "which screen calls this endpoint": calls that reach no
  // route (kept by the linker) and routes no call reaches. A route counts as
  // uncalled only in a sub-project some production caller in the repository
  // does call — a service only external clients use would list every route —
  // and never a root catch-all no call can name (`isRootCatchAll`: `*`, `/{proxy+}`).
  if (apiRouteLinkStats.misses) {
    apiRouteLinkStats.misses = apiRouteLinkStats.misses.filter((m) => !isUnauthored(m.file));
    if (apiRouteLinkStats.misses.length === 0) delete apiRouteLinkStats.misses;
  }
  {
    const calledProjects = new Set<string>();
    const reached = new Set<string>();
    for (const link of apiRouteLinks) {
      reached.add(`${link.target}\u0000${link.targetLine}`);
      if ((link.sourceRole ?? "production") === "production" && link.targetProject !== undefined) calledProjects.add(link.targetProject);
    }
    const uncalled = allRoutes.filter((r) =>
      r.kind === "api" && !r.consumed && isJoinableRoute(r) && !isRootCatchAll(r) && !isContractRoute(r) && !isUnauthored(r.filePath) &&
      // A webhook receiver is called by its sender, never by the repository.
      !r.webhook && !r.internal && calledProjects.has(r.projectId ?? "") && !reached.has(`${r.filePath}\u0000${r.line}`));
    if (uncalled.length > 0) {
      apiRouteLinkStats.uncalledCount = uncalled.length;
      apiRouteLinkStats.uncalled = uncalled.slice(0, 200).map((r) => ({ file: r.filePath, line: r.line, method: r.httpMethod ?? null, path: r.path }));
    }
  }

  // Request contracts: the body each certain call sends against the body its
  // route declares (production callers only — a test may send anything).
  const contractFindings = checkContracts(
    apiRouteLinks.filter((l) => (l.sourceRole ?? "production") === "production"),
    allApiCalls,
    allRoutes,
  );
  if (contractFindings.length > 0) progress.detail(`  request contracts: ${contractFindings.length} finding(s)`);

  // Intra-file call structure: the edges exist in symbolLinks but nothing read
  // them, so "20 functions" was all the god-object check ever knew.
  const sameFileLinks = sameFileLinksByFile(symbolLinks);
  const boundariesByFile = new Map(responsibilityProfiles.map((r) => [r.filePath, r.boundaries.length]));
  const fileStructure = new Map<string, FileStructure>();
  const siblingGraphs = new Map<string, SiblingGraph>();
  for (const a of allAnalyses) {
    const graph = buildSiblingGraph(a, sameFileLinks.get(a.filePath) ?? []);
    if (!graph) continue;
    siblingGraphs.set(a.filePath, graph);
    fileStructure.set(a.filePath, {
      componentSizes: graph.components.map((c) => c.length),
      participation: graph.participation,
      boundaries: boundariesByFile.get(a.filePath) ?? 0,
    });
  }

  const patterns = detectPatterns(allAnalyses, frameworks, fileStructure).filter(
    (p) => !isUnauthored(p.filePath) && fileLayerMap[p.filePath] !== "test",
  );
  // The seam sketch of each god file that holds separable work: the groups its
  // call graph forms, and what moving each out would cost.
  {
    const callers = crossFileCallers(symbolLinks);
    const analysisOf = new Map(allAnalyses.map((a) => [a.filePath, a]));
    const profileOf = new Map(responsibilityProfiles.map((r) => [r.filePath, r]));
    let sketched = 0;
    for (const p of patterns) {
      // Only a file graded as holding separable work: a cohesive one has no seam, an unclear one no trustworthy groups.
      if (p.kind !== "god-object" || p.confidence !== "high") continue;
      const graph = siblingGraphs.get(p.filePath);
      const a = analysisOf.get(p.filePath);
      if (!graph || !a) continue;
      const seams = seamsOf(a, graph, callers, profileOf.get(p.filePath));
      if (seams.length < 2) continue;
      p.seams = seams;
      p.detail += ` Seams: ${describeSeams(seams)}.`;
      sketched++;
    }
    if (sketched) progress.detail(`  Seam sketches: ${sketched} god file(s)`);
  }
  progress.status("Detecting communities...");
  const fileList = allAnalyses.map((a) => a.filePath);
  const { communities, cohesion } = detectCommunities(linkGraph, fileList);

  progress.status("Computing topology insights...");
  const godNodes = findGodNodes(componentGraph, fileList, 10);
  const surprisingConnections = findSurprisingConnections(linkGraph, communities, componentGraph, 5);
  const suggestedQuestions = suggestQuestions(linkGraph, communities, cohesion, componentGraph, fileList, 7);

  progress.status("Computing blast radius and health score...");
  const lineCounts = new Map<string, number>();
  for (const a of allAnalyses) if (a.lineCount !== undefined) lineCounts.set(a.filePath, a.lineCount);
  const blastRadius = analyzeBlastRadius(withReferenceEdges(componentGraph, fileReferences), symbolLinks, allAnalyses.length, { lineCounts, codeFiles: knownFiles });

  progress.status("Building entity and data-access graphs...");
  // Per-class type-usage blast — attach to the BlastRadiusInfo for the file
  // that defines each class. Empty entries are dropped to keep the JSON lean.
  const typeBlastMap = aggregateTypeBlast(allAnalyses, importIndex, libraryTypes);
  for (const info of blastRadius) {
    const summaries = typeBlastMap.get(info.filePath);
    if (summaries && summaries.length > 0) {
      info.typeUsages = summaries;
    }
  }

  // Entity/data-access aggregation only produces output when the project has
  // ORM entities or DB calls. On pure-frontend codebases these markers are
  // absent, so skip ~6 full passes + a 50-iteration inheritance fixpoint — the
  // builders would only return empty graphs anyway, so output is identical.
  // `.some()` short-circuits, so this is near-free on projects that do have them.
  const hasEntities = allAnalyses.some((a) =>
    a.classes?.some((c) => {
      return hasMarker(c, "entity") || hasMarker(c, "table") || hasMarker(c, "enum");
    }),
  );
  // Resolve cross-file inheritance (custom base classes, STI chains) so models
  // that subclass a project base in another file are recognized as entities.
  if (hasEntities) reconcileEntityInheritance(allAnalyses);
  // Language-specific cross-file entity reconciliation (e.g. Rails joining
  // `db/schema.rb` columns onto its models). Each plugin's entity extractor
  // contributes its own pass; core stays language-agnostic. Not gated: a pass
  // may name the entity of an access whose entity class the project does not
  // declare (a repository typed by an entity from a dependency).
  reconcileProjectEntities(allAnalyses);
  // An attribute assignment no setter serves is a write of the column the entity pass just joined onto the class.
  const attributeWrites = joinAttributeWrites(attributeWriteSites, allAnalyses, (f) => !isUnauthored(f) && !isTestFile(f, effectLanguages.get(f)), rowLines);
  if (attributeWrites.length > 0) {
    const have = new Set(memberEffects.fieldWrites.map((w) => `${w.file}\0${w.function}\0${w.line}\0${w.member}`));
    for (const w of attributeWrites) if (!have.has(`${w.file}\0${w.function}\0${w.line}\0${w.member}`)) memberEffects.fieldWrites.push(w);
    memberEffects.fieldWrites.sort((x, y) => (x.file < y.file ? -1 : x.file > y.file ? 1 : x.line - y.line || (x.function < y.function ? -1 : x.function > y.function ? 1 : 0)));
  }
  // Which route parameters a data statement filters on, through the calls between — after the
  // entity passes, which add statements the framework runs for an action (a route-model binding).
  const paramColumns = computeParamColumns({ analyses: allAnalyses, symbolLinks, routes: allRoutes });
  if (paramColumns.length > 0) progress.detail(`  Route parameters filtering data: ${paramColumns.length}`);
  fillParamColumnEntities(paramColumns, allAnalyses);
  // Single-table-inheritance subclasses share their base's associations, not
  // just its columns — re-home the base's relations onto each subclass so STI
  // children aren't disconnected islands in the Data Model view. Runs last so
  // it also propagates any relations the plugin passes above derived.
  if (hasEntities) propagateStiRelations(allAnalyses);

  // Class-level dependency graph for the Architecture tab's Data Models view.
  // AFTER the reconciliation above: that pass collapses the duplicate entities a
  // cross-file merge resolves (the same Delphi table modelled by a dataset on
  // every form), and a graph built before it would keep one node per file.
  const classGraph = buildClassGraph(allAnalyses, importIndex, buildClassIndex(allAnalyses, importIndex, outsideImports), libraryTypes);

  // Resolve macro-valued raw-SQL tables (`CUE_TABLE` → "cues") through the
  // project-wide constant map BEFORE any data-access aggregation, so the
  // datastore/entity nodes carry physical table names and merge with accesses
  // that spell the table literally.
  resolveDataSourceStringConstants(allAnalyses);

  // A wrapper publishing on the channel its caller names: a row at each call site handing it a literal.
  const channelRows = expandChannelFactories(allAnalyses, symbolLinks);
  if (channelRows > 0) progress.detail(`  Channel wrapper call sites: ${channelRows}`);
  // A helper querying the model its caller hands it: a row at each call site handing it an entity class.
  const boundModelRows = expandEntityParameters(allAnalyses, symbolLinks);
  if (boundModelRows > 0 && verbose) progress.detail(`  Models handed to query helpers: ${boundModelRows} row(s)`);
  // A mixin's access on its own receiver: a row at each call site whose receiver is an entity class.
  const mixinRows = mixinReceivers ? bindMixinSelfAccess(allAnalyses, symbolLinks, mixinReceivers) : 0;
  if (mixinRows > 0 && verbose) progress.detail(`  Mixin accesses bound to their receiver: ${mixinRows} row(s)`);
  // An event sent within a topic meets only the handlers of channels joined on that topic.
  const topicRows = scopeChannelTopics(allAnalyses);
  if (topicRows > 0 && verbose) progress.detail(`  Channel events kept apart by topic: ${topicRows} row(s)`);
  // An MQTT topic that still holds `${…}` holes takes values the file's constants name.
  const mqttHoleRows = resolveMqttTopicHoles(allAnalyses, moduleValue);
  if (mqttHoleRows > 0 && verbose) progress.detail(`  MQTT topic holes filled: ${mqttHoleRows} row(s)`);
  // An MQTT publish meets the wildcard filters (`league/+/score`) that cover its topic.
  const filterRows = joinMqttTopicFilters(allAnalyses);
  if (filterRows > 0 && verbose) progress.detail(`  MQTT publishes joined to topic filters: ${filterRows} row(s)`);

  // A publish on `process.env.JOBS_URL` meets the queue the deployment gives that variable.
  const envQueueRows = resolveQueueEnvTargets(allAnalyses, deployment);
  if (envQueueRows > 0 && verbose) progress.detail(`  Queue rows named by an env var: ${envQueueRows} row(s)`);

  const hasDbAccess = allAnalyses.some((a) =>
    a.dataSources?.some((ds) => ds.kind === "database"),
  );
  const hasQueueAccess = allAnalyses.some((a) =>
    a.dataSources?.some((ds) => ds.kind === "queue-publish" || ds.kind === "queue-consume"),
  );

  // File→datastore graph for the Architecture tab's Data Access view.
  const dataAccessGraph: DataAccessGraph = hasDbAccess || hasQueueAccess
    ? buildDataAccessGraph(allAnalyses)
    : { nodes: [], edges: [] };

  // Entity-relationship graph for the "Data Model" (ER diagram) view.
  const entityGraph: EntityGraph = hasEntities
    ? buildEntityGraph(allAnalyses)
    : { nodes: [], edges: [] };
  // Cross-link: attach to each entity the data/view models that reference it in
  // type position, derived from the already-resolved ClassGraph edges. (The
  // ClassGraph nodes are themselves tagged isEntity/orm inside buildClassGraph.)
  if (hasEntities) linkEntityModels(entityGraph, classGraph);
  // Add ER nodes for tables that are queried but never modeled as an ORM entity
  // (CodeIgniter/knex/raw-SQL — the table is a bare string in `$this->db->get('x')`).
  // Deduped against the real entities above, so ORM projects are unchanged; this
  // populates the Data Model tab and lets the DB accesses below match (green).
  // A table the deployment declares (a CloudFormation / Serverless DynamoDB resource) is a node too, before the
  // referenced-table pass so the name the code uses finds it covered.
  if (deployment?.services.some((sv) => sv.tables?.length)) synthesizeDeployedTableEntities(deployment, entityGraph);
  if (hasDbAccess) synthesizeReferencedTableEntities(allAnalyses, entityGraph);

  progress.status("Tracing data access and queues...");
  // Bridge Call Traces ↔ Data Model: attribute each DB access to its containing
  // function and match the touched entity to an ER node. Drives the entity
  // badges on traces and the "Accessed by" list on entities. Only DB/queue
  // calls produce entries, so skipping when none is output-identical.
  const symbolDataAccess = hasDbAccess || hasQueueAccess
    ? attributeDataAccessToSymbols(allAnalyses, entityGraph)
    : [];
  // A function that takes messages off a queue is run by the broker: an entry point of its own.
  const consumers = consumerEntryPoints(symbolDataAccess, allAnalyses, allEntryPoints);
  if (consumers.length > 0) {
    allEntryPoints.push(...consumers);
    progress.detail(`  Message consumers: ${consumers.length}`);
  }

  // Broker hop for Call Traces: a publish and a consume naming the same
  // destination become a publisher→consumer edge, so a trace follows the
  // message across the queue the way apiSymbolLinks follow HTTP.
  // Database work once per loop pass, and blocking calls inside async functions.
  {
    // Migrations and seeds run once, by a tool: a query per row there is no N+1.
    const runOnce = /(?:^|\/)(?:migrations?|migrate|alembic|seeds?|seeders|fixtures)\//i;
    const skip = (f: string) => isUnauthored(f) || fileLayerMap[f] === "test" || runOnce.test(f);
    // An incremental run keeps each file's loops by content hash: building every graph again is most of this pass.
    const shapes = !dryRun ? await openLoopShapeCache(outputDir, newManifestEntries, projectRoot, options.incremental === true) : null;
    const shapesOf = shapes ? shapes.get : (wanted: readonly string[]) => loopShapesOfFiles(projectRoot, wanted);
    const loops = await findQueriesInLoops({ projectRoot, dataAccess: symbolDataAccess, symbolLinks, skip, entityGraph, shapesOf }).catch(() => []);
    await shapes?.save().catch(() => undefined);
    const blocking = findBlockingInAsync(allAnalyses, skip);
    patterns.push(...loops, ...blocking);
    if (loops.length || blocking.length) progress.detail(`  Performance patterns: ${loops.length} query-in-loop, ${blocking.length} blocking-in-async`);
  }
  const queueSymbolLinks = dropProductionToTestLinks(synthesizeQueueSymbolLinks(symbolDataAccess), allAnalyses);
  if (queueSymbolLinks.length > 0) {
    symbolLinks = dedupSymbolLinksAppend(symbolLinks, queueSymbolLinks);
    progress.detail(`  MQ publish→consume trace links: ${queueSymbolLinks.length}`);
  }
  // What goes into and comes out of each traced function, for the trace diagram.
  const symbolSignatures = buildSymbolSignatures(allAnalyses, symbolLinks, symbolDataAccess, classGraph, importIndex, rowLines);

  // Project level: which sub-project calls or messages which, made of the
  // HTTP and broker links above, with the deployment edge that agrees.
  const projectDependencies = buildProjectDependencies({
    apiRouteLinks,
    symbolLinks,
    projectOf: (f) => analysisByPath.get(f)?.projectId,
    deployment,
    packageEdges: localPackageEdges,
    declared: subProjects.flatMap((p) => (p.references ?? []).map((r) => ({ from: p.id, to: r.project, file: r.file }))),
  });
  if (projectDependencies.length > 0) {
    progress.detail(`  Project dependencies (HTTP/bus): ${projectDependencies.length}`);
  }

  progress.status("Computing trace impact, tests and coverage...");
  // Cross-tier blast: project each file's symbol-graph reach onto the UI and
  // data tiers — which screens/API routes transitively reach it, and which
  // entities/queues it ultimately touches. Runs AFTER the HTTP + MQ synthetic
  // links above so impact crosses tier boundaries the same way traces do.
  const traceImpactCount = attachTraceImpact(blastRadius, {
    symbolLinks,
    screens: allScreens,
    routes: allRoutes,
    symbolDataAccess,
    analyses: allAnalyses,
  });
  if (traceImpactCount > 0) {
    progress.detail(`  Cross-tier blast: ${traceImpactCount} file(s) with screen/route/entity reach`);
  }

  // Interpret the blast counts: what KIND of file each one is, how bad a
  // change is for that kind, and which rules said so. Runs after the two
  // passes above because it reads `typeUsages` and `traceImpact`, and it is
  // additive — `changeRisk` and `level` are left exactly as they are.
  // Test coverage, from the reports a test run wrote.
  const testCoverage = await readTestCoverage(coverageFiles, allAnalyses, projectRoot);
  // The test functions the extractors marked, by file: what impact credits as test code and names a runner's filter by.
  confirmInheritedTestMarks(allAnalyses, classGraph);
  const testFunctions = collectTestFunctions(allAnalyses);
  const testSuites = collectTestSuites(allAnalyses);
  const testTargets = collectTestTargets(allAnalyses);
  if (testCoverage) {
    // How much of what each route runs the tests ran (its handler and three calls deep).
    const perRoute = routeTestCoverage(allRoutes, symbolLinks, testCoverage);
    for (const r of allRoutes) {
      const c = perRoute.get(`${r.filePath}\u0000${(r.httpMethod ?? "USE").toUpperCase()} ${r.path}`);
      if (c) r.testCoverage = c;
    }
    const untestedRoutes = [...perRoute.values()].filter((c) => c.covered === 0).length;
    if (untestedRoutes) progress.detail(`  Routes no test runs: ${untestedRoutes}`);
    const pct = testCoverage.total ? Math.round((testCoverage.covered / testCoverage.total) * 100) : 0;
    const perTest = testCoverage.sources.reduce((n, s) => n + (s.tests ?? 0), 0);
    progress.detail(`  Test coverage: ${testCoverage.total ? `${pct}% of ${testCoverage.total} lines` : "no counted lines"} in ${testCoverage.files.length} file(s) from ${testCoverage.sources.map((s) => `${s.file} (${s.format}${s.stale ? ", older than the sources" : ""}${s.tests ? `, ${s.tests} tests by name` : ""}${s.unread ? `, not read: ${s.unread}` : ""})`).join(", ")}${perTest ? "" : " — aggregate-only, no per-test contexts"}`);
  }
  // Tests reaching each file, and the dependents no test reaches (one walker for the run).
  const testReachStart = performance.now();
  const testReachRows = attachTestReach(blastRadius, { symbolLinks, fileLayerMap, testFunctions, fileProjects, routeMap: allRoutes, mockedModules, classGraph }, allAnalyses, true);
  if (testReachRows > 0) progress.detail(`  Tests reaching files: ${testReachRows} of ${blastRadius.length} file(s) (${Math.round(performance.now() - testReachStart)} ms)`);
  const verdictCount = attachRiskVerdicts(blastRadius, {
    analyses: allAnalyses,
    responsibilityProfiles,
    fileLayerMap,
    patterns,
    entityGraph,
    ...(testCoverage ? { testCoverage: new Map(testCoverage.files.map((f) => [f.file, { total: f.total, covered: f.covered }])) } : {}),
    // Fixes weighed by age: what broke lately says more than what broke years ago.
    ...(fileChurn?.some((c) => c.fixes) ? { history: new Map(fileChurn.map((c) => [c.file, { commits: c.commits, fixes: c.fixScore ?? c.fixes ?? 0 }])) } : {}),
  });
  if (verdictCount > 0) {
    progress.detail(`  Risk verdicts: ${verdictCount} of ${blastRadius.length} file(s) classified`);
  }

  progress.status("Computing data flows, migrations and findings...");
  // Transitive data-access reach ("dataflow-lite"): propagate each DIRECT data
  // effect (DB / queue / outbound api-call) to every function that reaches it
  // through the call graph, so a controller that calls a repository that writes
  // the DB is shown to (transitively) touch it. Reuses the same symbol-link
  // edges (regular + synthetic HTTP/MQ) as the trace-impact pass above, so it
  // must run after them. Gated on data access or outbound calls of a service — a pure frontend has no sink to
  // reach. `dataFlows` is the source→sink view (which handlers reach which
  // effects).
  let symbolReach: SymbolReachSummary[] = [];
  let dataFlows: DataFlowPath[] = [];
  // A service that only calls other services still has flows: route → the request it makes.
  const servesAndCalls = allApiCalls.length > 0 && allRoutes.some((r) => r.kind === "api");
  if (hasDbAccess || hasQueueAccess || servesAndCalls) {
    // Per-site DB read/write classification: the plugin-set `access` on database
    // data sources (ORM verb) unioned with `db-write` mutation lines. Core only
    // unions line numbers — the verb knowledge stays in the plugins.
    const dbAccessByLine = new Map<string, "read" | "write">();
    for (const a of allAnalyses) {
      for (const ds of a.dataSources ?? []) {
        if (ds.kind !== "database" || !ds.access) continue;
        // Per table first: one line may write a table and read another (`INSERT INTO a … SELECT … FROM b`);
        // a line that reads and writes one table (`X.objects.filter(…).delete()`) writes it.
        const entityKey = ds.entity ? `${a.filePath}::${ds.line}::${ds.entity.toLowerCase()}` : null;
        if (entityKey && dbAccessByLine.get(entityKey) !== "write") dbAccessByLine.set(entityKey, ds.access);
        dbAccessByLine.set(`${a.filePath}::${ds.line}`, ds.access);
      }
      for (const m of a.dataMutations ?? []) {
        if (m.kind === "db-write") dbAccessByLine.set(`${a.filePath}::${m.line}`, "write");
      }
    }
    const genericDataAccess = attributeGenericDataAccess(allAnalyses);
    const classAt = genericDataAccess.length > 0 ? new Map(allAnalyses.flatMap((a) => a.classes.map((c) => [`${a.filePath}\0${c.name}`, c] as const))) : null;
    const matchEntity = genericDataAccess.length > 0 ? entityMatcher(entityGraph) : null;
    // An abstract method's fan-out to its overrides is navigation here: what reaches the base method runs ONE
    // of them, which only the caller's own class decides (a route's own override, a single-override redirect)
    // — following every override would hand each subclass's route its siblings' tables.
    const abstractMethods = new Set<string>();
    for (const a of allAnalyses) {
      for (const c of a.classes) {
        if (c.kind !== "interface") for (const m of c.methods) if (m.abstract) abstractMethods.add(`${a.filePath}::${c.name}.${m.name}`);
      }
    }
    const reachLinks = abstractMethods.size === 0 ? symbolLinks
      : symbolLinks.filter((l) => !(l.strategy === "interface-fanout" && abstractMethods.has(`${l.sourceFile}::${l.sourceSymbol}`)));
    const reached = computeSymbolReachWithWitness({
      symbolLinks: reachLinks,
      symbolDataAccess,
      declarations,
      needs: handedNeeds,
      routeLinks: routeOwnLinks(allRoutes, reachLinks),
      apiCallAccess: attributeApiCallsToSymbols(allAnalyses, allApiCalls),
      dbAccessByLine,
      ...(genericDataAccess.length > 0 ? {
        genericDataAccess,
        typeParametersOf: (file: string, cls: string) => classAt!.get(`${file}\0${cls}`)?.typeParameters,
        canonicalEntity: (raw: string) => matchEntity!(raw) ?? raw,
      } : {}),
    });
    symbolReach = reached.reach;
    dataFlows = computeDataFlows(symbolReach, allRoutes, allAnalyses, allScreens, reached.witness, allEntryPoints, reachLinks);
    if (symbolReach.length > 0) {
      progress.detail(
        `  Data-flow reach: ${symbolReach.length} symbol(s), ${dataFlows.length} route/screen→data flow(s)`,
      );
    }
  }

  // The generic bindings and who hands a function over were for the reach alone (`SymbolLink.typeArgs`, `handed`).
  for (const l of symbolLinks) { delete l.typeArgs; delete l.handed; delete l.alsoAt; delete l.chosen; }

  // ORM/DB migrations across known ecosystems (path-convention based).
  const migrations = detectMigrations(allAnalyses.map((a) => a.filePath));
  if (migrations.length > 0) {
    progress.detail(`  Migrations: ${migrations.length} across ${new Set(migrations.map((mig) => mig.ecosystem)).size} ecosystem(s)`);
  }

  // Composite refactor pressure — one ranked answer to "where first?", built
  // from the signals above. Thresholds can be tuned per repository in
  // `.clarifydoc/config.json`; bad values are reported and defaults kept.
  const pressureConfig = resolveRefactorPressureConfig(projectConfig.config.refactorPressure, (w) => {
    configWarnings.push(w);
    progress.detail(`  Config: ${w}`);
  });
  // Import cycles, computed once for refactor pressure, the health grade and
  // the suggestions: the runtime graph (a cycle only `import type` closes is
  // none) over authored, non-test files. `typeOnly` was built above for `noCycles`.
  const isCycleCandidate = (f: string): boolean => !isUnauthored(f) && fileLayerMap[f] !== "test";
  const cycleGraph: Record<string, string[]> = {};
  for (const [src, targets] of Object.entries(componentGraph)) {
    if (isCycleCandidate(src)) cycleGraph[src] = targets.filter(isCycleCandidate);
  }
  const importCycles = failingImportCycles(cycleGraph, { typeOnlyEdges: typeOnly, dynamicImportEdges, loadSafeEdges, lateReadEdges });
  const refactorPressure = computeRefactorPressure({
    analyses: allAnalyses,
    complexity,
    blastRadius,
    componentGraph,
    cycles: importCycles,
    layerViolations,
    responsibilityProfiles,
    fileChurn,
    // `fileLayerMap` is the single language-aware answer to "is this a test":
    // calling isTestFile without the language here silently scored Go, Python
    // and Ruby test files as production code.
    exclude: (f) => isUnauthored(f) || fileLayerMap[f] === "test",
    config: pressureConfig,
  });
  if (refactorPressure.length > 0) {
    const pressing = refactorPressure.filter((p) => p.band === "strong" || p.band === "urgent").length;
    progress.detail(`  Refactor pressure: ${refactorPressure.length} file(s) scored, ${pressing} strong/urgent`);
  }

  // Other tools' findings, on the files this analysis read.
  const importedFindings: NonNullable<ProjectAnalysis["importedFindings"]> = [];
  for (const source of options.importSarif ?? []) {
    try {
      const got = importSarif(await readFile(source, "utf-8"), projectRoot, new Set(allAnalyses.map((a) => a.filePath)));
      allSecurityIssues.push(...got.issues);
      for (const t of got.tools) importedFindings.push({ source: basename(source), ...t });
      progress.detail(`  Imported SARIF ${basename(source)}: ${got.tools.map((t) => `${t.tool} ${t.matched}/${t.results}`).join(", ")}`);
    } catch (e) {
      progress.detail(`  Could not import ${source}: ${(e as Error).message}`);
    }
  }

  // Which API routes reach each input-sink finding: "SQL injection at
  // repo.ts:42" becomes "reachable from POST /search". Before suggestions,
  // which rank by it.
  // Request input a handler passes into a function another file declares, followed to its sink there.
  const crossTaint = crossFileTaint(allAnalyses, symbolLinks).filter((i) => !isUnauthored(i.filePath));
  if (crossTaint.length > 0) {
    // It says more than the regex finding of the same kind on the same line, which it replaces.
    const covered = new Set(crossTaint.map((t) => `${t.filePath}\u0000${t.line}\u0000${t.category}`));
    const kept = allSecurityIssues.filter((i) => !covered.has(`${i.filePath}\u0000${i.line}\u0000${i.category}`));
    allSecurityIssues.splice(0, allSecurityIssues.length, ...kept, ...crossTaint);
    progress.detail(`  Request input followed into other files: ${crossTaint.length}`);
  }
  const findingsWithEntries = attachFindingEntries(allSecurityIssues, allAnalyses, symbolLinks);
  // Who pays for each performance pattern: the routes and commands that reach it.
  const perfWithEntries = attachPatternEntries(patterns, allAnalyses, symbolLinks, allEntryPoints);
  if (perfWithEntries > 0) progress.detail(`  Performance patterns reached from an entry point: ${perfWithEntries}`);
  // Widest reach first: what more routes and screens run is fixed before what few do (blast radius's trace impact is attached above).
  rankPerformanceByReach(patterns, blastRadius);
  // Routes that waive authentication and write stored data.
  const anonymousWrites = anonymousWriteFindings(allRoutes, dataFlows).filter((i) => !isUnauthored(i.filePath));
  if (anonymousWrites.length > 0) {
    allSecurityIssues.push(...anonymousWrites);
    progress.detail(`  Anonymous routes that write data: ${anonymousWrites.length}`);
  }
  // Webhook receivers that never check the sender's signature.
  const unverifiedWebhooks = webhookRoutes.findings.filter((i) => !isUnauthored(i.filePath));
  if (unverifiedWebhooks.length > 0) {
    allSecurityIssues.push(...unverifiedWebhooks);
    progress.detail(`  Webhook routes that never verify: ${unverifiedWebhooks.length}`);
  }
  // Safe methods that change state.
  const safeWrites = safeMethodWriteFindings(allRoutes, dataFlows).filter((i) => !isUnauthored(i.filePath));
  if (safeWrites.length > 0) {
    allSecurityIssues.push(...safeWrites);
    progress.detail(`  GET/HEAD routes that write data: ${safeWrites.length}`);
  }
  // A write route without the rate limit or CSRF check its siblings carry.
  const filterGaps = filterGapFindings(allRoutes).filter((i) => !isUnauthored(i.filePath));
  if (filterGaps.length > 0) {
    allSecurityIssues.push(...filterGaps);
    progress.detail(`  Write routes missing their siblings' rate limit or CSRF check: ${filterGaps.length}`);
  }
  if (findingsWithEntries > 0) progress.detail(`  Security findings reachable from a route: ${findingsWithEntries}`);
  // The route-level findings above are ours too: the same rule ids and settings (idempotent over the rest).
  allSecurityIssues.splice(0, allSecurityIssues.length, ...applySecurityRules(allSecurityIssues, projectConfig.config.security).issues);
  // Which data flows matter most: scored and sorted, most critical first.
  if (dataFlows.length > 0) {
    const pressingFlows = rankDataFlows(dataFlows, { routes: allRoutes, securityIssues: allSecurityIssues });
    progress.detail(`  Data-flow criticality: ${pressingFlows} of ${dataFlows.length} flow(s) high or critical`);
  }

  const healthScore = computeHealthScore({
    analyses: allAnalyses,
    componentGraph,
    typeOnlyEdges: typeOnly,
    dynamicImportEdges,
    loadSafeEdges,
    lateReadEdges,
    cycles: importCycles,
    patterns,
    // The grade is about this analysis: another tool's findings stay out of it.
    securityIssues: allSecurityIssues.filter((i) => !i.tool),
    duplicates,
    complexity,
    layerViolations,
    // Exclude generated barrel trees (kubb, …) and the repository's own
    // `generated` globs so the grade reflects authored code.
    generatedRoots,
    isGenerated: isUnauthored,
    isTest: (f) => fileLayerMap[f] === "test",
  });
  // Dead code: authored files no entry point reaches, and exports nothing
  // imports. Only languages whose plugin declares a reachability model are
  // judged; the plugin reads its toolchain's entry points (package.json, …).
  progress.status("Finding unreachable code...");
  // Credentials history holds, opted into: the whole log, read once.
  const historySecrets = options.historySecrets ? await scanHistorySecrets(projectRoot).catch(() => undefined) : undefined;
  if (historySecrets) progress.detail(`  History secrets: ${historySecrets.findings.length} credential(s) in ${historySecrets.commits} commit(s), ${historySecrets.findings.filter((f) => !f.inTree).length} no longer in the tree`);
  if (historySecrets?.incomplete) progress.warn(`  History secrets: only the newest ${historySecrets.commits} commit(s) were read. ${historySecrets.incomplete}`);
  // What the project's Markdown names that the tree no longer bears out.
  const docDrift = await computeDocDrift(projectRoot, allAnalyses, allRoutes, options.gitHistory !== false, dryRun ? undefined : outputDir).catch(() => undefined);
  if (docDrift?.findings.length) progress.detail(`  Doc drift: ${docDrift.findings.length} reference(s) in ${new Set(docDrift.findings.map((f) => f.doc)).size} doc(s) the tree does not bear out`);
  await prefetched;
  const deployRepo = repoFiles(projectRoot);
  const deployEntries = [
    ...(deployment?.services ?? []).flatMap((s) => (s.entryFile ? [{ filePath: s.entryFile, reason: `deployment service ${s.name}` }] : [])),
    ...procfileEntries(["", ...subProjects.map((sp) => sp.root)], deployRepo),
  ];
  const deadCode = analyzeReachability({
    deployEntries,
    passiveEntries: await ciRunEntries(projectRoot, deployRepo),
    analyses: allAnalyses,
    componentGraph,
    symbolLinks,
    models: reachabilityModels,
    // Manifest-detected frameworks plus those a file's imports reveal (`use
    // Catalyst` with no cpanfile): conventions gate on either.
    frameworks: new Set([...frameworkIds, ...allAnalyses.flatMap((a) => a.frameworks ?? [])]),
    projectRoots: new Map(subProjects.map((sp) => [sp.id, sp.root])),
    isTest: isTestFile,
    isUnauthored,
    opaqueFiles: [...skippedSensitive, ...skippedSymlinks, ...failedFiles.map((f) => f.path)],
    skippedGenerated,
    readSource: (f) => {
      const raw = rawSources.get(f);
      if (raw !== undefined) return raw;
      try {
        return readFileSync(join(projectRoot, f), "utf-8");
      } catch {
        return undefined;
      }
    },
  });
  // Import bindings nothing in their own file mentions, as the plugins reported them.
  if (deadCode) {
    const rows = allAnalyses
      .filter((a) => !isUnauthored(a.filePath) && !isTestFile(a.filePath, a.language))
      .flatMap((a) => a.imports.filter((i) => i.unused?.length).map((i) => ({ filePath: a.filePath, line: i.line, source: i.source, names: i.unused! })))
      .sort((x, y) => (x.filePath < y.filePath ? -1 : x.filePath > y.filePath ? 1 : x.line - y.line));
    if (rows.length) {
      deadCode.unusedImports = rows.slice(0, UNUSED_IMPORTS_LIMIT);
      deadCode.unusedImportCount = rows.length;
      progress.detail(`  Unused imports: ${rows.length} in ${new Set(rows.map((r) => r.filePath)).size} file(s)`);
    }
  }
  if (deadCode && (deadCode.files.length > 0 || deadCode.exports.length > 0)) {
    progress.detail(
      `  Dead code: ${deadCode.files.length} unreachable file(s), ${deadCode.exports.length} unused export(s) of ${deadCode.judgedFiles} judged file(s)`,
    );
  }

  progress.status("Generating suggestions...");
  const suggestions = generateSuggestions({
    typeOnlyEdges: typeOnly,
    dynamicImportEdges,
    loadSafeEdges,
    lateReadEdges,
    cycles: importCycles,
    layerConflicts: layerSplit.conflicts,
    analyses: allAnalyses,
    healthScore,
    patterns,
    securityIssues: allSecurityIssues,
    duplicates,
    complexity,
    layerViolations,
    blastRadius,
    componentGraph,
    unusedFiles,
    deadCode,
    refactorPressure,
  });

  progress.detail(`  Health: ${healthScore.grade} (${healthScore.score}/100)`);
  progress.detail(`  Patterns: ${patterns.length}, Security: ${allSecurityIssues.length}, Duplicates: ${duplicates.length}`);
  progress.detail(`  Suggestions: ${suggestions.length}`);

  // Aggregate confidence counts across symbolLinks — quick quality snapshot for the report.
  const confidenceCounts = { extracted: 0, inferred: 0, ambiguous: 0 };
  for (const link of symbolLinks) {
    if (link.confidence === "EXTRACTED") confidenceCounts.extracted++;
    else if (link.confidence === "INFERRED") confidenceCounts.inferred++;
    else if (link.confidence === "AMBIGUOUS") confidenceCounts.ambiguous++;
  }

  // Cross-reference the dependency inventory against the imports we extracted,
  // marking each package used/unused (where the ecosystem mapping is reliable).
  attachPackageUsage(externalPackages, allAnalyses, { installedOwners });
  if (options.osv) {
    progress.step("Checking packages against OSV...");
    const osv = await attachOsvAdvisories(externalPackages, options.osvFetch ? { fetch: options.osvFetch } : {});
    progress.detail(osv.error
      ? `  OSV: not reached (${osv.error}); packages left unchecked`
      : `  OSV: ${osv.asked} package version(s) checked, ${osv.vulnerable} with known advisories`);
    const judgedAdvisories = attachVulnerableReach(externalPackages, allAnalyses, symbolLinks, allRoutes, allEntryPoints);
    if (judgedAdvisories > 0) {
      const reached = externalPackages.flatMap((p) => p.advisories ?? []).filter((a) => a.reach?.status === "reachable").length;
      progress.detail(`  OSV: ${judgedAdvisories} advisory(ies) name vulnerable functions, ${reached} reached by a route or entry point`);
    }
  }

  // Step 5: Write project summary
  const sourceRevision = revisionPromise ? await revisionPromise : null;
  const summary: ProjectAnalysis = {
    projectRoot: options.stableOutput ? stableRoot(projectRoot) : projectRoot,
    detectedFrameworks: frameworks,
    externalPackages: externalPackages.length > 0 ? externalPackages : undefined,
    subProjects,
    fileProjects,
    files: allAnalyses.map((a) => a.filePath),
    componentGraph,
    ...(Object.keys(typeOnly).length ? { typeOnlyEdges: typeOnly } : {}),
    ...(Object.keys(starReexports).length ? { starReexports } : {}),
    ...(Object.keys(dynamicImportEdges).length ? { dynamicImportEdges } : {}),
    ...(Object.keys(loadSafeEdges).length ? { loadSafeEdges } : {}),
    ...(Object.keys(lateReadEdges).length ? { lateReadEdges } : {}),
    linkGraph,
    interactiveElements: allInteractiveElements,
    componentUsage: allComponentUsage,
    events: allEvents,
    routeMap: allRoutes,
    apiCalls: allApiCalls,
    ...(thirdParty.length ? { externalServices: thirdParty } : {}),
    ...(allEntryPoints.length ? { entryPoints: allEntryPoints } : {}),
    ...(projectCommands.length ? { projectCommands } : {}),
    ...(testSetupRuns.length ? { testSetupRuns } : {}),
    ...(testNavigations.length ? { testNavigations } : {}),
    ...(Object.keys(pageParts).length ? { pageParts } : {}),
    ...(Object.keys(mockedModules).length ? { mockedModules } : {}),
    screens: allScreens,
    symbolLinks,
    componentLaunches: componentLaunches.length ? componentLaunches : undefined,
    ...(screenFlow ? { screenFlow } : {}),
    lspStats,
    ...(testDirectories.length > 0 ? { testDirectories } : {}),
    analyzedAt: options.stableOutput ? STABLE_TIMESTAMP : new Date().toISOString(),
    ...(sourceRevision ? { sourceRevision } : {}),
    ...(importedFindings.length ? { importedFindings } : {}),
    coverage: assessCoverage({
      analyses: allAnalyses,
      resolveModule: projectContext.resolveModule,
      packages: externalPackages,
      subProjects,
      routeMap: allRoutes,
      screens: allScreens,
      fileProjects,
    }),
    complexity,
    patterns,
    securityIssues: allSecurityIssues,
    duplicates,
    layerViolations,
    ...(ruleVerdictList.length ? { ruleVerdicts: ruleVerdictList } : {}),
    blastRadius,
    healthScore,
    suggestions,
    fileChurn,
    ...(coChange ? { coChange } : {}),
    ...(codeOwners ? { codeOwners } : {}),
    hotspots,
    provenance: {
      extractorVersion: extractorStamp(),
      schemaVersion: SCHEMA_VERSION,
      toolVersion: TOOL_VERSION,
      incremental: options.incremental === true,
      ...(options.incremental ? { reusedFiles: unchangedCount } : {}),
      config: { present: projectConfig.path !== null, warnings: configWarnings },
      signals: {
        lsp: lspStats ? "applied" : "absent",
        gitHistory: gitSignal,
        ...(gitSkipReason ? { gitSkipReason } : {}),
      },
      extractorWarningFiles: allAnalyses.filter((a) => (a.extractorWarnings?.length ?? 0) > 0).length,
      ...(options.stableOutput ? {} : { stageTimings: progress.timings() }),
      ...(parseFallbacks.length > 0
        ? {
            parseFallbacks: Object.fromEntries(
              [...parseFallbacks.reduce((m, a) => m.set(a.language, (m.get(a.language) ?? 0) + 1), new Map<string, number>())].sort(),
            ),
          }
        : {}),
    },
    responsibilityProfiles: responsibilityProfiles.length > 0 ? responsibilityProfiles : undefined,
    refactorPressure: refactorPressure.length > 0 ? refactorPressure : undefined,
    fileLayerMap,
    fileLayerReasons,
    ...(Object.keys(layerSplit.alternates).length ? { fileLayerAlternates: layerSplit.alternates } : {}),
    ...(layerSplit.conflicts.length ? { fileLayerConflicts: layerSplit.conflicts } : {}),
    confidenceCounts,
    unreadCode: unreadCode.length > 0 ? unreadCode : undefined,
    skippedSensitive: skippedSensitive.length > 0 ? skippedSensitive : undefined,
    skippedSymlinks: skippedSymlinks.length > 0 ? skippedSymlinks : undefined,
    failedFiles: failedFiles.length > 0 ? failedFiles : undefined,
    communities: Object.keys(communities).length > 0 ? communities : undefined,
    ...(Object.keys(communities).length > 0
      ? {
          communityNames: nameCommunities(communities, {
            fileProjects,
            projects: subProjects,
            routes: allRoutes,
            access: symbolDataAccess,
            groups: groupCommunities(linkGraph, communities),
            links: linkGraph,
            anchors: new Set([...allRoutes.map((r) => r.filePath ?? ""), ...allScreens.map((x) => x.filePath)].filter(Boolean)),
          }),
        }
      : {}),
    cohesion: Object.keys(cohesion).length > 0 ? cohesion : undefined,
    godNodes: godNodes.length > 0 ? godNodes : undefined,
    surprisingConnections: surprisingConnections.length > 0 ? surprisingConnections : undefined,
    suggestedQuestions: suggestedQuestions.length > 0 ? suggestedQuestions : undefined,
    classGraph: classGraph.nodes.length > 0 ? classGraph : undefined,
    dataAccessGraph: dataAccessGraph.nodes.length > 0 ? dataAccessGraph : undefined,
    entityGraph: entityGraph.nodes.length > 0 ? entityGraph : undefined,
    symbolDataAccess: symbolDataAccess.length > 0 ? symbolDataAccess : undefined,
    symbolReach: symbolReach.length > 0 ? symbolReach : undefined,
    symbolSignatures: symbolSignatures.length > 0 ? symbolSignatures : undefined,
    dataFlows: dataFlows.length > 0 ? dataFlows : undefined,
    migrations: migrations.length > 0 ? migrations : undefined,
    apiRouteLinks: apiRouteLinks.length > 0 ? apiRouteLinks : undefined,
    paramOrigins: paramOrigins.length > 0 ? paramOrigins : undefined,
    paramColumns: paramColumns.length > 0 ? paramColumns : undefined,
    apiRouteLinkStats: apiRouteLinkStats.calls > 0 ? apiRouteLinkStats : undefined,
    ...(contractFindings.length > 0 ? { contractFindings } : {}),
    projectDependencies: projectDependencies.length > 0 ? projectDependencies : undefined,
    serviceAddresses: serviceAddresses.length > 0 ? serviceAddresses : undefined,
    proxyRules: proxyRules.length > 0 ? proxyRules : undefined,
    generatedRoots: generatedRoots.length > 0 ? generatedRoots : undefined,
    unusedFiles: unusedFiles.length > 0 ? unusedFiles : undefined,
    deadCode,
    ...(testCoverage ? { testCoverage } : {}),
    ...(Object.keys(testFunctions).length ? { testFunctions } : {}),
    ...(Object.keys(testSuites).length ? { testSuites } : {}),
    ...(testTargets.length ? { testTargets } : {}),
    ...(docDrift ? { docDrift } : {}),
    ...(historySecrets ? { historySecrets } : {}),
    deployment,
    ...(Object.keys(fileReferences).length ? { fileReferences } : {}),
    ...(envVars.length > 0 ? { envVars } : {}),
    ...(configKeys.length > 0 ? { configKeys } : {}),
    ...(memberEffects.fieldWrites.length > 0 ? { fieldWrites: memberEffects.fieldWrites } : {}),
    ...(memberEffects.fieldReads.length > 0 ? { fieldReads: memberEffects.fieldReads } : {}),
    ...(memberEffects.thrownTypes.length > 0 ? { thrownTypes: memberEffects.thrownTypes } : {}),
    ...(configFiles.length > 0 ? { configFiles } : {}),
    ...(ciDeploys.length > 0 ? { ciDeploys } : {}),
  };

  progress.step("Writing project summary...");
  // A file whose JSON could not be written stays out of the manifest, so the next run analyzes it again.
  for (const { key, error } of await outputWritten) {
    console.error(`  Error writing the analysis of ${visibleName(key)}: ${visibleText(String(error))}`);
    delete newManifestEntries[key];
  }
  // Last: every pass above matched a symbol to its declaration by name. From here a nested or function-local
  // declaration is spelled by its owner path (`Left.Builder.build`), which is what the output and the report hold.
  qualifyNestedSymbols(summary, allAnalyses, rowLines);
  // Build the report payload from the in-memory (denormalized) summary BEFORE
  // writeProjectSummary, which normalizes for on-disk storage. Written so the
  // report viewer (SPA / server) can fetch it directly.
  const reportPayload = buildReportPayload(summary);
  await writeProjectSummary(summary, outputOpts);
  await writeReportData(reportPayload, outputOpts);

  // Diff-scoped impact: against a PRIOR manifest the changed set is exact, so
  // project it onto the cross-tier blast data and persist it — the application
  // server serves this on watch re-runs and the viewer's Overview renders it.
  // First incremental runs (no prior manifest) have no diff to speak of.
  let removedSinceLastRun: string[] | undefined;
  if (options.incremental && prevManifest) {
    removedSinceLastRun = Object.keys(prevManifest.entries).filter(
      (k) => !(k in newManifestEntries),
    );
    const impact = computeImpactDiff(summary, changedSinceLastRun, {
      removedFiles: removedSinceLastRun,
      baseLabel: "previous analysis run",
    });
    await writeImpactDiff(impact, outputOpts);
    if (impact.changedFiles.length > 0) {
      progress.detail(
        `  Impact: ${impact.changedFiles.length} changed → ${impact.screenCount} screen(s), ${impact.routeCount} route(s), ${impact.entityCount} entit(ies)`,
      );
    }
  }

  // Save the manifest only after the rest of the pipeline succeeds so a crash
  // mid-run leaves the previous manifest intact.
  if (keepsManifest) {
    const manifest: Manifest = {
      version: 1,
      extractorVersion: extractorStamp(),
      entries: newManifestEntries,
      ...(Object.keys(newSkipped).length ? { skipped: newSkipped } : {}),
      ...(sourceRevision ? { revision: { commit: sourceRevision.commit, branch: sourceRevision.branch } } : {}),
      ...(fingerprint ? { fingerprint } : {}),
      ...(fingerprints ? { codeFingerprint: fingerprints.code } : {}),
      runOptions: runOptionsOf(options, projectRoot),
    };
    enginesAgree();
    await saveManifest(outputDir, manifest);
    // Remove per-file JSON for sources that disappeared since the last run so
    // the cache, the file browser, and the file count stay in sync.
    if (prevManifest) {
      const removed = await cleanupStaleArtifacts(
        outputDir,
        Object.keys(prevManifest.entries),
        new Set(Object.keys(newManifestEntries)),
      );
      if (removed > 0) progress.detail(`  Incremental: removed ${removed} stale artifact(s)`);
    }
  }

  // The extension's headline view. With no separately written LSP delta the
  // in-memory summary is what the extension would read, so use it — the merged
  // copy is worth re-reading project-summary.json from disk for only when a
  // delta exists (on a 65 MB summary that re-read was ~400 ms and ~400 MB of
  // heap at the end of every run). With a delta, go through loadReportSummary
  // — the same merge the extension applies (a fresh delta replaces the links
  // layer wholesale, a stale one carries only the links whose files still hash
  // the same, guarded by the manifest written above) — so the head always
  // equals what the extension's summarize() would compute from these artifacts.
  await writeSummaryHead(
    existsSync(join(outputDir, "lsp-enhancement.json")) ? await loadReportSummary(outputDir) : summary,
    outputOpts,
  );

  if (verbose) {
    const t = progress.timings().filter((x) => x.ms >= 1);
    if (t.length) progress.detail(`  Timings: ${t.map((x) => `${x.stage} ${x.ms}ms`).join(" · ")}`);
  }
  progress.clear();

  return {
    fileCount: allAnalyses.length,
    files: allAnalyses.map((a) => a.filePath),
    outputDir,
    interactiveElementCount: allInteractiveElements.length,
    // Routes the project serves: a consumed contract operation is served elsewhere.
    routeCount: allRoutes.filter((r) => !r.consumed).length,
    linkCount: linkGraph.length,
    screenCount: allScreens.length,
    symbolLinkCount: symbolLinks.length,
    ...(unreadCode.length > 0 ? { unreadCode } : {}),
    healthGrade: healthScore.grade,
    patternCount: patterns.length,
    securityIssueCount: allSecurityIssues.length,
    suggestionCount: suggestions.length,
    changedFiles: prevManifest ? changedSinceLastRun.sort() : undefined,
    removedFiles: removedSinceLastRun,
  };
}

// ─── Build screens from frontend routes ──────────────────────────────────

const WEB_ELEMENT_CATEGORY: Record<string, ScreenComponentCategory> = {
  button: "action",
  input: "input",
  form: "container",
  link: "navigation",
  select: "input",
  textarea: "input",
  custom: "custom",
};

/** Extract page title from JSX/Vue source via <h1> tag */
function extractPageTitle(source: string): string | null {
  // JSX: <h1>Login</h1> or <h1>Users</h1>
  const jsxMatch = source.match(/<h1[^>]*>([^<{]+)<\/h1>/);
  if (jsxMatch) return jsxMatch[1].trim();
  // Vue: <h1>{{ title }}</h1> — shows the binding name
  const vueMatch = source.match(/<h1[^>]*>\{\{\s*(\w+)\s*\}\}<\/h1>/);
  if (vueMatch) return `{{ ${vueMatch[1]} }}`;
  // Plain HTML page: fall back to the document <title>.
  const titleMatch = source.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (titleMatch) {
    const title = titleMatch[1].trim().replace(/\s+/g, " ");
    // A template's placeholder (`{{TITLE}}`, `<%= title %>`, `%PAGE_TITLE%`) is filled at build or serve time: no caption.
    return title && !TITLE_PLACEHOLDER_RE.test(title) ? title : null;
  }
  return null;
}

/** A `<title>` that is only a template placeholder. */
const TITLE_PLACEHOLDER_RE = /^(?:\{\{[^{}]*\}\}|\{%[^%]*%\}|<%=?[^%]*%>|%[A-Za-z_][\w.]*%|\$\{[^}]*\}|\[\[[^\]]*\]\]|__[A-Z][A-Z0-9_]*__)$/;

/** Extract navigation targets from source (navigate(), router.push(), Link, href) */
/**
 * Source with its comments blanked (`//` outside strings and URLs, block, markup and Razor
 * comments), line breaks kept: a link commented out leads nowhere. An opener glued to the text
 * before it inside a quoted string or a line comment (`accept="image/*"`, `// see src/*`) is that text;
 * glued to a word, a closed string or another comment (`return/* … *\/`) it is a comment.
 */
function withoutComments(source: string): string {
  const blank = (m: string) => m.replace(/[^\n]/g, " ");
  const parts: string[] = [];
  let from = 0;
  // What holds the text at `read`: an open quote, or a line comment (closed by its line's end); kept so that a line of many openers is read once.
  let quote = "";
  let read = 0;
  const heldAt = (at: number): boolean => {
    for (; read < at; read++) {
      const c = source[read]!;
      if (c === "\n") quote = "";
      else if (quote) {
        if (c === "\\") read++;
        else if (c === quote) quote = "";
      } else if (c === "/" && source[read + 1] === "/" && !/[:\w/]/.test(source[read - 1] ?? "")) quote = "\n";
      else if (c === '"' || c === "`" || (c === "'" && !/\w/.test(source[read - 1] ?? ""))) quote = c;
    }
    return quote !== "";
  };
  const closers: Record<string, RegExp> = { "/*": /\*\//g, "@*": /\*@/g, "<!--": /--!?>/g };
  const opener = /\/\*|<!--|@\*/g;
  for (let m = opener.exec(source); m; m = opener.exec(source)) {
    if (m[0] === "/*" && /[\w"'`*./-]/.test(source[m.index - 1] ?? "") && heldAt(m.index)) continue;
    const closer = closers[m[0]];
    if (!closer) continue;
    closer.lastIndex = opener.lastIndex;
    if (!closer.test(source)) {
      delete closers[m[0]];
      continue;
    }
    parts.push(source.slice(from, m.index), blank(source.slice(m.index, closer.lastIndex)));
    from = opener.lastIndex = closer.lastIndex;
    // A quote inside the comment opens nothing.
    heldAt(m.index);
    read = from;
  }
  return [...parts, source.slice(from)].join("")
    .replace(/(^|[^:"'`\\\w/])\/\/[^\n]*/gm, (m, lead: string) => lead + blank(m.slice(lead.length)));
}

/**
 * A base-URL expression a link starts with, before its app path — `{{AppSubUrl}}/user/login`,
 * `${window.App.urlBase}/trophy/…`, `${baseUrl}/x`, JSP's `${pageContext.request.contextPath}/x`:
 * the app is served under it, so the path after it is the link.
 */
const BASE_URL_PREFIX = /(?:\{\{-?\s*[\w.$]*\b(?:AppSubUrl|SubUrl|AppUrl|BaseUrl|BaseURL|baseUrl|base_url|urlBase|urlpath|url_path|basePath|base_path|rootUrl|root_url|contextPath|context_path)\b\s*-?\}\}|\$\{\s*[\w.$]*\b(?:urlBase|baseUrl|basePath|base_path|BASE_URL|BASE_PATH|contextPath|rootPath)\b\s*\}|<%=\s*request\.getContextPath\(\)\s*%>|\$\{\s*pageContext\.request\.contextPath\s*\})(?=\/)/g;

function extractNavigationTargets(raw: string, fromBase = false): string[] {
  // An output tag inside a link's value (`href="/clubs/<%= club.id %>"`) is a parameter like `${club.id}`.
  const source = withoutComments(raw)
    .replace(BASE_URL_PREFIX, "")
    .replace(/\bhref\s*=\s*"[^"\n]*<%[=-][^"\n]*"/g, (attr) => attr.replace(/<%[=-]\s*([^%]*?)\s*%>/g, (_m, e: string) => "${" + e.replace(/[^\w.]+/g, "_") + "}"));
  const targets = new Set<string>();
  // Hash routes (AngularJS, hash-mode routers): `href="#/devices"`, `ng-href="#!/log"`, `$location.path('/devices')`.
  for (const m of source.matchAll(/\b(?:ng-)?href\s*=\s*["']#!?(\/(?:\{\{[^}]*\}\}|[^"'\s])*)|\$location\.(?:path|url)\(\s*['"`](\/[^'"`]*)['"`]/g)) targets.add((m[1] ?? m[2])!);
  // AngularJS markup with an empty hash prefix links `href="#Garage"` to the route `/Garage`
  // (only there: elsewhere `#garage` is an anchor on the page).
  if (/\sng-(?:app|view|show|if|click|class|href|repeat|controller)\b/.test(source)) {
    for (const m of source.matchAll(/\bhref\s*=\s*["']#!?([A-Za-z][\w-]*(?:\/[\w{}:-]+)*)["']/g)) targets.add(`/${m[1]!}`);
  }
  // ui-router by state name: `ui-sref="garage"`, `$state.go('garage')`.
  for (const m of source.matchAll(/\bui-sref\s*=\s*["']([\w.-]+)|\$state\.go\(\s*['"]([\w.-]+)['"]/g)) targets.add(`route:${m[1] ?? m[2]}`);
  // A route by name through a URL helper: `url('albums.show', { id })`, Ziggy's `route('clubs.index')` —
  // `route:<name>`, which only a route of that name resolves.
  for (const m of source.matchAll(/\b(?:url|route)\(\s*['"]([A-Za-z][\w.:-]*)['"]/g)) targets.add(`route:${m[1]!}`);
  // Phoenix verified routes: `<.link navigate={~p"/clubs/#{club}"}>`, `href={~p"/login"}`, `push_navigate(socket, to: ~p"/clubs")`.
  for (const m of source.matchAll(/\b(?:href|navigate|patch)\s*=\s*\{\s*~p"(\/[^"]*)"|\b(?:push_navigate|push_patch|redirect)\([^)]*?\bto:\s*~p"(\/[^"]*)"/g)) targets.add((m[1] ?? m[2])!);
  // SvelteKit's `goto('/albums')`.
  for (const m of source.matchAll(/\bgoto\(\s*['"`](\/(?!\/)[^'"`]*)['"`]/g)) targets.add(m[1]!);
  // A navigation manager's `NavigateTo("/orders")` (Blazor), and — where links are relative to the
  // document's base `/` — `NavigateTo("orders")`, `<a href="cart">`, `<a href="">` (home).
  // MAUI Shell's `GoToAsync("Basket")` / `GoToAsync("//Main/Catalog")` (an absolute Shell route) the same way.
  for (const m of source.matchAll(/\b(?:NavigateTo|GoTo)(?:Async)?\(\s*\$?["'`]([^"'`]*)["'`]/g)) {
    const v = m[1]!;
    if (v.startsWith("/") && !v.startsWith("//")) targets.add(v);
    else if (fromBase && !/^[a-z][\w+.-]*:|^[#@~{]/i.test(v)) targets.add("/" + v.replace(/^\/+/, "").split(/[?#]/)[0]!);
  }
  if (fromBase) {
    for (const m of source.matchAll(/<a\b[^>]*?\shref\s*=\s*"([^"]*)"/g)) {
      const v = m[1]!.trim();
      if (v.startsWith("/") || /^[a-z][\w+.-]*:|^[#@~{]/i.test(v)) continue;
      targets.add("/" + v.split(/[?#]/)[0]!);
    }
  }
  const patterns = [
    /navigate\(\s*['"`]([^'"`\s]+)['"`]/g,
    /router\.(?:push|replace)\(\s*['"`]([^'"`\s]+)['"`]/g,
    // A history object's push (`history.push("/")`, `this.props.history.replace(…)`).
    /\bhistory\.(?:push|replace)\(\s*['"`]([^'"`\s]+)['"`]/g,
    // A link element's `to`, as a string or a template in braces (`to={`/clubs/${id}`}`); its wrappers too (`NavLink`, `LinkContainer`).
    /<(?:Link|NavLink|LinkContainer)\s+[^>]*?\bto\s*=\s*\{?\s*['"`]([^'"`]+)['"`]/g,
    // Vue's link element: `<RouterLink to="/loans">`, `:to="'/loans'"`, `:to="`/clubs/${id}`"`.
    /<(?:RouterLink|router-link|NuxtLink|nuxt-link)\b[^>]*?\s:?to\s*=\s*["']\s*['`]?(\/[^"'`]*)/g,
    // Any component taking a router `to` (Vuetify `<v-list-item to="/labels">`, `<v-btn :to="'/x'">`, `<q-item to>`).
    /<[a-z][\w.:-]*-[\w.:-]*\b[^>]*?\s:?to\s*=\s*["']\s*['`]?(\/(?!\/)[^"'`\s]*)/g,
    // A menu item's target in script (`{ label: "Loans", to: "/loans" }`).
    /\bto\s*:\s*['"`](\/[^'"`\s]*)['"`]/g,
    // Programmatic page navigation in vanilla JS: `location.href = "x.html"`.
    /location(?:\.href)?\s*=\s*['"`]([^'"`]+)['"`]/g,
    // Next's `redirect('/clubs')` / `permanentRedirect(…)` (a bare call: `res.redirect` answers a request, it is no page leaving),
    // `location.assign/replace('/x')`, `history.pushState(state, '', '/x')` (replaceState only rewrites the current page's URL: no navigation), and Ionic's `navCtrl.navigateForward/Back/Root('/x')` (a path array too).
    /(?<![.\w$])(?:permanentRedirect|redirect)\(\s*['"`]([^'"`\s]+)['"`]/g,
    /\blocation\.(?:assign|replace)\(\s*['"`]([^'"`\s]+)['"`]/g,
    /\bhistory\.pushState\(\s*(?:\{[^}]*\}|[^,()]*),\s*(?:['"`][^'"`]*['"`]|null|undefined),\s*['"`]([^'"`\s]+)['"`]/g,
    /\.navigate(?:Forward|Back|Root)\(\s*\[?\s*['"`]([^'"`\s]+)['"`]/g,
    // A page opened in another tab: `window.open('/cases/' + id, '_blank')` (a download's `/api/…` names no screen).
    /\bwindow\.open\(\s*['"`](\/(?!\/)[^'"`\s?#]*)/g,
    // An anchor to an app path — `<a href="/login">`, `:href="`/cases/${id}`"`. One naming no screen
    // (a download, an API URL) resolves to nothing; `//host` and `#` are no app paths.
    /<(?:\.[A-Za-z][\w.:-]*|(?!link\b|base\b)[A-Za-z][\w.:-]*)\b[^>]*?\s:?href\s*=\s*[{"']\s*['`]?(\/(?!\/)(?:\$\{[^}]*\}|[^"'`#\s}])*)/g,
  ];
  for (const re of patterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(source)) !== null) {
      let path = m[1];
      if (!path || !path.startsWith("/")) continue;
      // `"/cases/" + id`: the literal is the path up to a parameter.
      if (path.endsWith("/") && path.length > 1 && /^\s*(?:\+|\.concat\()\s*[\w$@(]/.test(source.slice(m.index + m[0].length))) path += "{}";
      targets.add(path);
    }
  }
  // A route location object: `:to="{ name: 'clubs' }"`, `to: { path: '/clubs' }`, `router.push({ name: 'club', params })`.
  // A name reads `route:<name>`, which the routes' names resolve (canonicalNavigationTargets).
  for (const m of source.matchAll(/(?:\bto\s*(?::|=\s*["'])|\brouter\.(?:push|replace)\()\s*\{(?:[^{}]|\{[^{}]*\})*?\b(name|path)\s*:\s*['"`]([^'"`]+)['"`]/g)) {
    if (m[1] === "name") targets.add(`route:${m[2]!}`);
    else if (m[2]!.startsWith("/")) targets.add(m[2]!);
  }
  // Angular: `routerLink="/clubs/{{club.id}}"`, `navigateByUrl('/home')`.
  for (const m of source.matchAll(/\brouterLink\s*=\s*"(\/[^"]*)"|\bnavigateByUrl\(\s*['"`](\/[^'"`]*)['"`]/g)) targets.add((m[1] ?? m[2])!);
  // A path given as segments (`navigate(['/clubs', id, 'view'])`, `[routerLink]="['/clubs', id]"`; Angular's
  // `router.navigate(['clubs', id])` without `relativeTo` is from the root too): literal segments kept, the rest `{}`.
  for (const m of source.matchAll(/(?:\brouter\.navigate\(\s*\[\s*|\[routerLink\]\s*=\s*"\[\s*)(['"`])([\w/:.-]+)\1([^\]]*)\]/g)) {
    const rest = m[3]!.split(",").slice(1).map((seg) => {
      const lit = /^\s*(['"`])([^'"`$]*)\1\s*$/.exec(seg);
      return lit ? lit[2]!.replace(/^\/+|(?<!\/)\/+$/g, "") : "{}";
    });
    targets.add(["/" + m[2]!.replace(/^\/+|(?<!\/)\/+$/g, ""), ...rest.filter(Boolean)].join("/").replace(/\/{2,}/g, "/"));
  }
  for (const m of source.matchAll(/\bnavigate\(\s*\[\s*(['"`])(\/[^'"`]*)\1([^\]]*)\]/g)) {
    const rest = m[3]!.split(",").slice(1).map((seg) => {
      const lit = /^\s*(['"`])([^'"`$]*)\1\s*$/.exec(seg);
      return lit ? lit[2]!.replace(/^\/+|(?<!\/)\/+$/g, "") : "{}";
    });
    targets.add(["/" + m[2]!.replace(/^\/+|(?<!\/)\/+$/g, ""), ...rest.filter(Boolean)].join("/").replace(/\/{2,}/g, "/"));
  }
  // A screen named rather than routed (`navigation.navigate("Profile")`,
  // `navigation.push("Details", …)`, Compose's `navController.navigate("home")`):
  // the name, matched only against screens a navigator declares under it.
  for (const m of source.matchAll(/\bnav(?:igation|Controller)\??\.(?:navigate|push|replace|reset)\(\s*['"`]([A-Za-z][\w-]*)['"`]/g)) targets.add(m[1]!);
  // Plain-HTML page navigation: `<a href="other.html">`. Restricted to local
  // `.html`/`.htm` targets (no scheme, anchor, or mailto) so it adds nothing on
  // framework SPAs (which route by path, not by .html files).
  const anchorRe = /<a\b[^>]*\bhref\s*=\s*['"`]([^'"`#][^'"`]*?\.html?)(?:[?#][^'"`]*)?['"`]/gi;
  let am: RegExpExecArray | null;
  while ((am = anchorRe.exec(source)) !== null) {
    const href = am[1];
    if (/^(https?:|\/\/|mailto:|tel:|javascript:)/i.test(href)) continue;
    targets.add(href);
  }
  // A path built in a variable first and then navigated to — `let url = origin + '/cases/' + id;
  // window.open(url)`, `router.push(target)`: the app paths the variable's assignments spell. Only a
  // variable that reaches a navigation call counts, so a URL built for a request stays out.
  // A link bound to a variable (`:to="loginRoute"`, `to={target}`, `[routerLink]="home"`) reads the same way.
  const sinks = new Set<string>();
  for (const m of source.matchAll(/(?:\brouter\.(?:push|replace)\(|\bwindow\.open\(|\blocation\.(?:assign|replace)\(|\blocation(?:\.href)?\s*=(?!=))\s*([A-Za-z_$][\w$]*)\s*[,);\n]/g)) sinks.add(m[1]!);
  for (const m of source.matchAll(/\s(?::to|:href|\[routerLink\]|to|href)\s*=\s*(?:"\s*|\{\s*)([A-Za-z_$][\w$]*)\s*["}]/g)) sinks.add(m[1]!);
  for (const name of sinks) {
    if (/^(?:true|false|null|undefined|this)$/.test(name)) continue;
    for (const assign of source.matchAll(new RegExp(String.raw`(?:^|[^\w$.])${escapeRegex(name)}\s*(?:=(?!=)|\+=)\s*([^;]{1,300})`, "g"))) {
      // The definition up to its statement's end (`computed(() => ({ name: 'login' }))` may span lines).
      const rhs = assign[1]!.split(/\n\s*\n|\n\s*(?:const|let|var|function|export)\b/)[0]!;
      for (const lit of rhs.matchAll(/['"`](\/(?!\/)[^'"`\s?#]*)['"`]/g)) {
        let path = lit[1]!;
        if (path.endsWith("/") && path.length > 1 && /^\s*\+\s*[\w$@(]/.test(rhs.slice(lit.index! + lit[0].length))) path += "{}";
        targets.add(path);
      }
      for (const named of rhs.matchAll(/\bname\s*:\s*['"`]([^'"`]+)['"`]/g)) targets.add(`route:${named[1]!}`);
    }
  }
  // A link bound to a property of the items it is rendered for — `<router-link :to="link.ref">` over
  // `{ text: "Roles", ref: "administration/roles" }`, `to={item.url}`, `router.push(item.path)`: the
  // values the file's objects give that property (a bare `administration/roles` is from the app's root).
  const props = new Set<string>();
  for (const m of source.matchAll(/(?:\s(?::?(?:to|href)|\[routerLink\])\s*=\s*["{]\s*|\b(?:router|history)\.(?:push|replace)\(\s*|\bnavigate\(\s*|\bgoto\(\s*|\bwindow\.open\(\s*)[A-Za-z_$][\w$]*\.([A-Za-z_$][\w$]*)\s*["}),]/g)) props.add(m[1]!);
  for (const prop of props) {
    for (const m of source.matchAll(new RegExp(String.raw`["']?\b${prop}["']?\s*:\s*['"\`]([^'"\`\s]+)['"\`]`, "g"))) {
      const v = m[1]!;
      if (v.startsWith("/") && !v.startsWith("//")) targets.add(v.split(/[?#]/)[0]!);
      else if (/^[A-Za-z][\w-]*(?:\/[\w:.{}$-]+)*$/.test(v) && v.includes("/")) targets.add("/" + v);
    }
  }
  // `/cases/${id}`, `/cases/{{case.id}}`, `/cases/#{case.id}` compare as `/cases/{}`.
  return [...new Set([...targets].map((t) => t.replace(/\$\{[^}]*\}|\{\{[^}]*\}\}|#\{[^}]*\}/g, "{}")))];
}

/**
 * A screen is its markup and the code behind it: where its code-behind class (a class of the
 * screen's name in another file of its sub-project, `CatalogView.xaml.cs`), the files it names as
 * its code (`codeFiles`) and the view model it binds against (`viewModel`, `CatalogViewModel`)
 * navigate — `GoToAsync("Basket")` in the view model — the screen navigates.
 */
/** `dir/` + a relative path, `./` and `../` resolved. */
function posixJoin(dir: string, rel: string): string {
  const out: string[] = [];
  for (const seg of (dir + rel).split("/")) {
    if (seg === "..") out.pop();
    else if (seg !== "." && seg !== "") out.push(seg);
  }
  return out.join("/");
}

function addViewCodeNavigation(screens: ScreenInfo[], analyses: FileAnalysis[], rawSources: Map<string, string>): void {
  const byPath = new Map(analyses.map((a) => [a.filePath, a]));
  const classFiles = new Map<string, FileAnalysis[]>();
  for (const a of analyses) for (const c of a.classes) (classFiles.get(c.name) ?? classFiles.set(c.name, []).get(c.name)!).push(a);
  const targetsCache = new Map<string, string[]>();
  const targetsOf = (a: FileAnalysis): string[] => {
    let t = targetsCache.get(a.filePath);
    if (!t) targetsCache.set(a.filePath, (t = extractNavigationTargets(rawSources.get(a.filePath) ?? "", manifestFor(a.language as Language)?.linksFromBase === true)));
    return t;
  };
  for (const sc of screens) {
    const own = byPath.get(sc.filePath);
    if (!own) continue;
    const classIn = (name: string | undefined): FileAnalysis[] => {
      if (!name) return [];
      const files = (classFiles.get(name) ?? []).filter((a) => a.filePath !== sc.filePath && a.projectId === own.projectId && !isTestFile(a.filePath, a.language));
      return files.length === 1 ? files : [];
    };
    // An Angular component's external template (`templateUrl: './club.component.html'`) is its markup.
    const template = own.angularTemplateUrl ? byPath.get(posixJoin(own.filePath.slice(0, own.filePath.lastIndexOf("/") + 1), own.angularTemplateUrl)) : undefined;
    // The screen's own file too: a plugin authors some screens (a HEEx template, a LiveView module) without reading its links.
    const files = [own, ...classIn(sc.name), ...classIn(sc.viewModel), ...(sc.codeFiles ?? []).map((f) => byPath.get(f)).filter((a): a is FileAnalysis => !!a)];
    const add = new Set(sc.navigatesTo);
    for (const a of files) for (const t of targetsOf(a)) add.add(t);
    // The template is read with its component: `[routerLink]="item.link"` there, `link: '/clubs'` in the class.
    if (template) {
      const text = `${rawSources.get(own.filePath) ?? ""}\n${rawSources.get(template.filePath) ?? ""}`;
      for (const t of extractNavigationTargets(text, manifestFor(own.language as Language)?.linksFromBase === true)) add.add(t);
    }
    sc.navigatesTo = [...add];
  }
}

/**
 * A link or navigation call handed a function's result: `href="@ItemHelper.Url(Item)"`, `NavigateTo(Club.Url(id))`,
 * `navigate(paths.app.club.getHref(id))`, or a nav item's `to: paths.app.clubs.getHref()` its link binds. Group 1 is
 * the owner chain (`paths.app.club`), group 2 the function.
 */
const LINK_HELPER_CALL = /(?:\s:?href\s*=\s*["{]\s*@?|\bgoto\(\s*|\bNavigateTo(?:Async)?\(\s*|\b(?:router|history)\.(?:push|replace)\(\s*|\bnavigate\(\s*|\bto\s*=\s*\{\s*|[{,\s](?:to|href|link)\s*:\s*)(?:((?:[A-Za-z_$][\w$]*\.)*[A-Za-z_$][\w$]*)\.)?([A-Za-z_$][\w$]*)\s*\(/;

/**
 * A link whose target is what a project function returns — `href="@ItemHelper.Url(Item)"` (Razor),
 * `href={clubUrl(club)}` (JSX), `NavigateTo(LogIn.Url(Nav))` — leads where that function's body
 * spells: its app-path literals (`$"item/{item.Id}"` → `/item/{}` where links are relative to the
 * base). The function is `Class.method` of the one class of that name, or a bare function the
 * file imports (else the one of that name in its sub-project).
 */
function resolveLinkHelpers(screens: ScreenInfo[], analyses: FileAnalysis[], rawSources: Map<string, string>, importIndex: ImportIndex): void {
  const byPath = new Map(analyses.map((a) => [a.filePath, a]));
  const classes = new Map<string, Array<{ file: string; methods: FunctionInfo[] }>>();
  const functions = new Map<string, Array<{ file: string; fn: FunctionInfo }>>();
  for (const a of analyses) {
    for (const c of a.classes) (classes.get(c.name) ?? classes.set(c.name, []).get(c.name)!).push({ file: a.filePath, methods: c.methods });
    for (const f of a.functions) (functions.get(f.name) ?? functions.set(f.name, []).get(f.name)!).push({ file: a.filePath, fn: f });
  }
  const LINK_CALL = new RegExp(LINK_HELPER_CALL.source, "g");
  const cache = new Map<string, string[]>();
  const pathsOf = (file: string, fn: FunctionInfo, fromBase: boolean): string[] => {
    const key = `${file}:${fn.line}:${fromBase}`;
    const hit = cache.get(key);
    if (hit) return hit;
    // The URL the function builds, as the url-builder pass read it (`/clubs/{id}?tab={}` → `/clubs/{id}`):
    // a template literal's holes are parameters there, not text to cut at.
    const built = [fn.urlTemplate, ...(fn.urlTemplateAlternatives ?? [])]
      .map((t) => t?.split(/[?#]/)[0]!.trim())
      .filter((t): t is string => !!t && t.startsWith("/") && !t.startsWith("//"));
    if (built.length > 0) {
      cache.set(key, built);
      return built;
    }
    const body = (rawSources.get(file) ?? "").split("\n").slice(fn.line - 1, fn.endLine).join("\n");
    const out: string[] = [];
    for (const m of body.matchAll(/\$?@?["'`]([^"'`\n]*)["'`]/g)) {
      const v = m[1]!.split(/[?#]/)[0]!.trim();
      if (v.startsWith("/") && !v.startsWith("//")) out.push(v);
      else if (fromBase && /^[a-z][\w-]*(?:\/[^\s"'`]*)?$/i.test(v) && v.includes("/")) out.push("/" + v);
    }
    cache.set(key, out);
    return out;
  };
  for (const sc of screens) {
    const a = byPath.get(sc.filePath);
    const raw = rawSources.get(sc.filePath);
    const source = raw ? withoutComments(raw) : undefined;
    if (!a || !source || !LINK_CALL.test(source)) continue;
    LINK_CALL.lastIndex = 0;
    const fromBase = manifestFor(a.language as Language)?.linksFromBase === true;
    const add = new Set(sc.navigatesTo);
    for (const m of source.matchAll(LINK_CALL)) {
      const [, chain, name] = m;
      let found: { file: string; fn: FunctionInfo } | null = null;
      const segments = chain?.split(".") ?? [];
      if (chain && !segments.every((seg) => /^[A-Z]/.test(seg))) {
        // `paths.app.club.getHref(id)`: the member function of the object its head names, recorded under its
        // qualified name in the file that head is imported from — else in this file, else in the sub-project.
        const head = segments[0]!;
        const objectFile = importIndex.localFor(sc.filePath, head);
        const cands = (functions.get(`${chain}.${name}`) ?? []).filter((f) =>
          objectFile ? f.file === objectFile : f.file === sc.filePath || byPath.get(f.file)?.projectId === a.projectId,
        );
        const own = cands.filter((f) => f.file === sc.filePath);
        if (own.length === 1) found = own[0]!;
        else if (cands.length === 1) found = cands[0]!;
      } else if (chain) {
        const owner = segments[segments.length - 1]!;
        const cls = classes.get(owner) ?? [];
        const fn = cls.length === 1 ? cls[0]!.methods.find((x) => x.name === name) : undefined;
        if (fn) found = { file: cls[0]!.file, fn };
        // A component's own static helper (`LogIn.Url(Nav)` in `LogIn.razor`'s `@code`), or a function of an
        // object the file imports (`Route.albums()` from `routes.ts`): that file's function of the name.
        else {
          const objectFile = importIndex.localFor(sc.filePath, owner);
          // An object literal's members are recorded under their qualified name (`Route.albums`).
          const qualified = (functions.get(`${owner}.${name}`) ?? []).filter((f) => !objectFile || f.file === objectFile);
          const inFile = qualified.length > 0 ? qualified : (functions.get(name!) ?? []).filter((f) => f.file === objectFile || f.file.slice(f.file.lastIndexOf("/") + 1).replace(/\..*$/, "") === owner);
          if (inFile.length === 1) found = inFile[0]!;
        }
      } else {
        const imported = importIndex.localFor(sc.filePath, name!);
        const cands = (functions.get(name!) ?? []).filter((f) => (imported ? f.file === imported : byPath.get(f.file)?.projectId === a.projectId));
        if (cands.length === 1) found = cands[0]!;
      }
      if (found) for (const p of pathsOf(found.file, found.fn, fromBase)) add.add(p);
    }
    sc.navigatesTo = [...add];
  }
}

/**
 * A navigation target written as a path (`/clubs/{}/view`) names the screen
 * whose route that is however the router spells it (`clubs/:id/view`): each
 * target is rewritten to the one screen route path it matches, segment for
 * segment with every parameter alike, so the screen graph can follow it.
 * A path no screen is mounted at takes the client route's own spelling.
 */
export function canonicalNavigationTargets(
  screens: ScreenInfo[],
  routes: ReadonlyArray<{ path: string; name?: string; derivedName?: string; projectId?: string; kind: string }>,
  projectOf: (file: string) => string | undefined,
): void {
  // Paths a screen can be at are the client router's; names are any route's (a Laravel or Django page by name).
  const routePaths = routes.filter((r) => r.kind === "frontend").map((r) => r.path);
  // A target named rather than spelled (`route:clubs`): the path of the route by that name,
  // the screen's own sub-project's first; a name two routes answer to stays as written.
  const named = new Map<string, Array<{ path: string; projectId?: string }>>();
  for (const r of routes) if (r.name) (named.get(r.name) ?? named.set(r.name, []).get(r.name)!).push(r);
  // The name a framework derives for a route nothing names, read after every stated one.
  const derivedNamed = new Map<string, Array<{ path: string; projectId?: string }>>();
  for (const r of routes) if (r.derivedName && !r.name) (derivedNamed.get(r.derivedName) ?? derivedNamed.set(r.derivedName, []).get(r.derivedName)!).push(r);
  const pathOfName = (name: string, project: string | undefined): string | null => {
    // The caller's own sub-project first (a stated name, then the derived one), only then another's.
    const stated = named.get(name) ?? [];
    const derived = derivedNamed.get(name) ?? [];
    const inOwn = (rs: typeof stated) => rs.filter((r) => (r.projectId ?? "root") === (project ?? "root"));
    const own = inOwn(stated).length > 0 ? inOwn(stated) : inOwn(derived);
    const paths = new Set((own.length > 0 ? own : stated.length > 0 ? stated : derived).map((r) => r.path));
    return paths.size === 1 ? [...paths][0]! : null;
  };
  const key = (p: string) =>
    ("/" + p.split(/[?#]/)[0]!)
      .replace(/\/{2,}/g, "/")
      .replace(/\/$/, "")
      .split("/")
      .map((seg) => (/^(?::\w+\??|\{[^}]*\}|\[[^\]]*\]|\$\w+)$/.test(seg) ? "{}" : seg))
      .join("/");
  const byKey = new Map<string, Set<string>>();
  for (const sc of screens) {
    if (!sc.routePath) continue;
    const k = key(sc.routePath);
    (byKey.get(k) ?? byKey.set(k, new Set()).get(k)!).add(sc.routePath);
  }
  const byRoute = new Map<string, Set<string>>();
  for (const p of routePaths) {
    const k = key(p);
    if (!byKey.has(k)) (byRoute.get(k) ?? byRoute.set(k, new Set()).get(k)!).add(p);
  }
  for (const sc of screens) {
    if (sc.navigatesTo.length === 0) continue;
    const out = new Set<string>();
    for (const raw of sc.navigatesTo) {
      const t = raw.startsWith("route:") ? pathOfName(raw.slice(6), projectOf(sc.filePath)) ?? raw : raw;
      const hits = t.startsWith("/") ? byKey.get(key(t)) ?? byRoute.get(key(t)) : undefined;
      const target = hits?.size === 1 ? [...hits][0]! : t;
      if (target !== sc.routePath) out.add(target);
    }
    sc.navigatesTo = [...out];
  }
}

/**
 * Build ScreenInfo[] from files that define frontend routes.
 * Assembles subComponents + interactiveElements into a screen tree.
 */
function buildScreensFromRoutes(
  allAnalyses: FileAnalysis[],
  rawSources: Map<string, string>,
  importIndex: ImportIndex = buildImportIndex(allAnalyses),
): ScreenInfo[] {
  const byPath = new Map(allAnalyses.map((a) => [a.filePath, a]));
  const knownFiles = new Set(byPath.keys());

  // A page imported through a barrel (`export { default as GaragePage } from './GaragePage'`) is the
  // file that declares it: follow the re-exports of `name` until a file stating it itself.
  const throughBarrels = (file: string, name: string, depth = 0): string => {
    const barrel = byPath.get(file);
    if (!barrel || depth > 4) return file;
    const stated = barrel.exports.find((e) => e.name === name && e.source);
    const sources = stated ? [stated] : barrel.exports.filter((e) => e.name === "*" && e.source);
    const targets = new Set<string>();
    for (const e of sources) {
      const next = resolveImportSource(file, e.source!, knownFiles);
      if (!next) continue;
      const inner = stated?.sourceName ?? name;
      // `export *` forwards only a module that defines the name.
      if (!stated && !byPath.get(next)?.exports.some((x) => x.name === inner)) continue;
      targets.add(throughBarrels(next, inner === "default" ? name : inner, depth + 1));
    }
    return targets.size === 1 ? [...targets][0]! : file;
  };

  // Follow a route's `component` to the concrete project file it renders.
  // Relative/absolute specifiers (lazy `import("./pak.vue")` paths) resolve
  // against the route-config file; a bare identifier (statically-imported
  // component) is looked up through that file's own imports.
  const resolveComponentFile = (configFile: string, route: RouteInfo): string | null => {
    const spec = route.componentPath;
    if (!spec) return null;
    if (spec.startsWith(".") || spec.startsWith("/")) {
      const direct = resolveImportSource(configFile, spec, knownFiles);
      if (direct) return direct;
      // Server-rendered view path (`view="/account/details"` in a Web Flow /
      // MVC config): resolve by path suffix, tie-broken toward the config
      // file's own webapp.
      if (spec.startsWith("/")) return resolveViewBySuffix(spec, knownFiles, configFile);
      return null;
    }
    const viaImport = importIndex.localFor(configFile, spec);
    if (viaImport) return throughBarrels(viaImport, spec);
    // A view class whose screen is its markup (`CatalogView` → `CatalogView.xaml`, its code-behind a
    // `.xaml.cs`): the one file of the sub-project with a screen of that name.
    // A module the router names (`ClubWeb.Live.Clubs`, or the alias-less `Live.Clubs`) is the screen of that module name.
    if (/^[A-Za-z_$][\w$.]*$/.test(spec)) {
      const project = byPath.get(configFile)?.projectId;
      const screened = allAnalyses.filter((a) => a.projectId === project && a.screens.some((s) => s.name === spec));
      if (screened.length === 1) return screened[0]!.filePath;
      if (spec.includes(".") && screened.length === 0) {
        const tail = allAnalyses.filter((a) => a.projectId === project && a.screens.some((s) => s.name.endsWith("." + spec)));
        if (tail.length === 1) return tail[0]!.filePath;
      }
    }
    // A module path the alias pass made project-relative (`@/views/Home.vue` → `frontend/src/views/Home.vue`).
    if (spec.includes("/")) return resolveImportSource(configFile, spec, knownFiles);
    if (!/^[A-Za-z_$][\w$]*$/.test(spec)) return null;
    const dirOf = (f: string) => (f.includes("/") ? f.slice(0, f.lastIndexOf("/")) : "");
    const declares = (a: FileAnalysis) => a.functions.some((f) => f.name === spec) || a.classes.some((c) => c.name === spec);
    // A package-path import (`com.acme.ui.HomeScreen`, JVM style): the file at that path,
    // else the one file of that package declaring the name.
    const imp = byPath.get(configFile)?.imports.find((i) => i.specifiers.includes(spec));
    if (imp && /^[\w.]+\.[\w]+$/.test(imp.source)) {
      const tail = "/" + imp.source.replace(/\./g, "/");
      const atPath = [...knownFiles].filter((f) => ("/" + f.slice(0, f.lastIndexOf("."))).endsWith(tail));
      if (atPath.length === 1) return atPath[0]!;
      const pkg = tail.slice(0, tail.lastIndexOf("/"));
      const inPkg = allAnalyses.filter((a) => ("/" + dirOf(a.filePath)).endsWith(pkg) && declares(a));
      if (inPkg.length === 1) return inPkg[0]!.filePath;
      return null;
    }
    // Unimported: the same package or directory — one other file there declaring the name.
    const sameDir = allAnalyses.filter((a) => a.filePath !== configFile && dirOf(a.filePath) === dirOf(configFile) && declares(a));
    if (sameDir.length === 1) return sameDir[0]!.filePath;
    if (sameDir.length > 1) return null;
    // A language whose files share their module's types (Swift): the one type of
    // that name in the config file's sub-project.
    const project = byPath.get(configFile)?.projectId;
    const typed = allAnalyses.filter((a) => a.filePath !== configFile && a.projectId === project && a.classes.some((c) => c.name === spec));
    return typed.length === 1 ? typed[0]!.filePath : null;
  };

  // A page component reached by several routes (e.g. "/pak" and
  // "/pak/:id/date/:date") is one screen, keyed by its file.
  const byComponent = new Map<string, { analysis: FileAnalysis; routes: RouteInfo[] }>();
  // Route-config files whose routes resolve to no project file: the routes are
  // declared inline in a page (React-style), so the file itself is the screen.
  const inline: Array<{ analysis: FileAnalysis; route: RouteInfo }> = [];

  for (const analysis of allAnalyses) {
    // A redirect renders no page: it neither leads to a screen nor makes its file one.
    const frontendRoutes = analysis.routes.filter((r) => r.kind === "frontend" && r.redirectTo === undefined);
    if (frontendRoutes.length === 0) continue;

    let resolvedAny = false;
    const unresolved: RouteInfo[] = [];
    for (const route of frontendRoutes) {
      const targetFile = resolveComponentFile(analysis.filePath, route);
      // A screen class declared in the route's own file (an Activity, a UIViewController — shared/screen-classes.ts)
      // is that file's page: the file is the screen, as a navigation row from elsewhere would make it.
      const own = !targetFile && !route.navigation && !!route.componentPath && analysis.classes.some((c) => c.name === route.componentPath);
      const target =
        own ? analysis : targetFile && targetFile !== analysis.filePath ? byPath.get(targetFile) : null;
      if (!target) {
        unresolved.push(route);
        continue;
      }
      const entry = byComponent.get(target.filePath) ?? { analysis: target, routes: [] };
      entry.routes.push(route);
      byComponent.set(target.filePath, entry);
      resolvedAny = true;
    }
    // A config file whose routes all point at absolute VIEW paths is pure
    // wiring (a Web Flow XML, an MVC route table) — when none of its views
    // resolved, an inline screen of the config file itself is an empty shell,
    // not a page. Inline screens remain for route-in-page files (React) and
    // pages that route themselves (HTML, Blazor `@page`).
    // Navigation a view declares (a SwiftUI link) makes no page of the declaring file.
    const wiringOnly = frontendRoutes.every((r) => r.componentPath?.startsWith("/") || r.navigation);
    if (!resolvedAny && !wiringOnly) {
      inline.push({ analysis, route: frontendRoutes[0] });
    } else if (unresolved.length > 0 && !wiringOnly && (analysis.templateTree?.length ?? 0) > 0) {
      // Some routes lead to their own page files, the rest render here: a
      // file that renders UI itself (`<Route path="/" element={<h1>Welcome</h1>} />`
      // in an App component) is the screen for the routes that go nowhere
      // else. A route config that renders nothing (a Vue router file) is not.
      inline.push({ analysis, route: unresolved[0]! });
    }
  }

  const screens: ScreenInfo[] = [];

  // A page routing itself (an HTML file at its own path) that a route table also routes
  // (`$routeProvider.when('/garage', { templateUrl: 'garage.html' })`) is one screen: the table's
  // route and its own path both lead to it.
  for (let i = inline.length - 1; i >= 0; i--) {
    const entry = byComponent.get(inline[i]!.analysis.filePath);
    if (!entry) continue;
    entry.routes.push(inline[i]!.route);
    inline.splice(i, 1);
  }

  // A file several screen classes live in (three view controllers in one Swift file): one screen per class.
  const pages: Array<{ analysis: FileAnalysis; routes: RouteInfo[] }> = [];
  for (const entry of byComponent.values()) {
    // A function component counts as well: two pages of one `.tsx` file are two screens.
    const declared = (n: string | null | undefined): n is string =>
      !!n && (entry.analysis.classes.some((c) => c.name === n) || (/^[A-Z]/.test(n) && entry.analysis.functions.some((f) => f.name === n)));
    const names = [...new Set(entry.routes.map((r) => r.componentPath).filter(declared))];
    if (names.length < 2) {
      pages.push(entry);
      continue;
    }
    for (const name of names) pages.push({ analysis: entry.analysis, routes: entry.routes.filter((r) => r.componentPath === name) });
  }

  for (const { analysis, routes } of pages) {
    // Canonical path = the shortest (least-parameterised) route to the page.
    const primary = routes.slice().sort((a, b) => a.path.length - b.path.length)[0]!;
    // The target's plugin may already have authored the screen (JSP views,
    // Qt Designer forms): give it the route instead of synthesizing a second
    // screen for the same file. The mutation flows into the plugin-screens
    // pass, which collects these same ScreenInfo objects.
    // Every other path the page answers at (`/auth` beside `/`), so a link to it finds the page.
    const others = [...new Set(routes.map((r) => r.path))].filter((p) => p !== primary.path);
    if (analysis.screens.length > 0) {
      for (const s of analysis.screens) {
        // The app opens on this view (a Flutter `home:`): named by the route's widget.
        if (!s.startup && !isTestFile(analysis.filePath, analysis.language) && routes.some((r) => r.startup && r.componentPath === s.name)) s.startup = "main";
        if (!s.routePath) s.routePath = primary.path;
        if (others.length > 0 && s.routePath === primary.path) s.otherRoutes = others;
      }
      continue;
    }
    const screenName = primary.handler ?? screenNameFromFile(analysis);
    const built = buildScreen(analysis, screenName, primary.path, rawSources);
    if (others.length > 0) built.otherRoutes = others;
    withRouteKind(built, routes, analysis);
    screens.push(withRenderMode(built, primary));
  }

  for (const { analysis, route } of inline) {
    // Routes declared inline in the page file: name the screen after the file
    // (unchanged from the original behaviour for React-style/single-file pages).
    screens.push(withRenderMode(buildScreen(analysis, screenNameFromFile(analysis), route.path, rawSources), route));
  }

  // A view that declares where it navigates (`navigation` routes) opens those screens — in a file of several
  // screen classes, the screen whose class holds the navigating line.
  const screensOf = new Map<string, ScreenInfo[]>();
  for (const sc of screens) (screensOf.get(sc.filePath) ?? screensOf.set(sc.filePath, []).get(sc.filePath)!).push(sc);
  for (const analysis of allAnalyses) {
    const here = screensOf.get(analysis.filePath);
    if (!here) continue;
    for (const r of analysis.routes) {
      if (r.kind !== "frontend" || !r.navigation) continue;
      const holder = here.length > 1 ? analysis.classes.find((c) => r.line >= c.line && r.line <= (c.endLine ?? c.line) && here.some((h) => h.name === c.name)) : undefined;
      const from = holder ? here.find((h) => h.name === holder.name)! : here[0]!;
      if (r.path !== from.routePath && !from.navigatesTo.includes(r.path)) from.navigatesTo.push(r.path);
    }
  }

  return screens;
}

/**
 * Build screens for reusable UI component files (EmploymentOverview.vue, …) that
 * aren't reached by any route, so the Screens & UI tab can show their component
 * tree too — not just routed pages. Each becomes a routeless screen (so it lands
 * in the "Components" group). Only files that actually yield a component tree are
 * kept; logic-only modules and components with no template/sub-components are
 * skipped. `alreadyScreened` excludes files already covered by route screens.
 */
function buildScreensFromComponents(
  allAnalyses: FileAnalysis[],
  rawSources: Map<string, string>,
  alreadyScreened: Set<string>,
  importIndex?: ImportIndex,
): ScreenInfo[] {
  const screens: ScreenInfo[] = [];
  const candidates = allAnalyses.filter((analysis) => {
    if (alreadyScreened.has(analysis.filePath)) return false;
    // A test renders a component; it is not one. Stories and fixtures are
    // caught by the same per-language test patterns.
    if (isTestFile(analysis.filePath, analysis.language)) return false;
    // Frontend SFC/JSX files, OR any file that yielded a component tree (e.g. an
    // Angular `.ts` component with an inline `@Component` template).
    const hasTree = (analysis.templateTree?.length ?? 0) > 0;
    // An Angular component with an external template is UI even when its tree is empty (a shell of links and an outlet).
    return hasTree || !!analysis.angularTemplateUrl || /\.(vue|svelte|astro|jsx|tsx|razor)$/.test(analysis.filePath);
  });
  const parts = importIndex ? routerlessParts(allAnalyses, candidates, importIndex) : new Set<string>();
  for (const analysis of candidates) {
    if (parts.has(analysis.filePath)) continue;
    const screen = buildScreen(
      analysis,
      screenNameFromFile(analysis),
      "",
      rawSources,
      /* isComponent */ true,
    );
    // Skip files that produced nothing to show (no template nesting, no
    // sub-components, no interactive elements, no links) — they'd render an empty tree.
    // A footer of plain links has no tree but leads somewhere (itself, or through a link helper): it stays.
    if (screen.components.length === 0 && screen.navigatesTo.length === 0 && !LINK_HELPER_CALL.test(rawSources.get(analysis.filePath) ?? "")) continue;
    screens.push(screen);
  }
  return screens;
}

/**
 * In a sub-project with no frontend route, every component file used to be a screen: a legend, an
 * overlay, a node renderer each its own. There the screens are what the app shows on its own. A
 * component that another component of the project imports is a part of that one, and a file that
 * exports nothing but imports project components (the entry mounting the root) hands its screen
 * to them. What such an entry mounts, or what nothing imports, stays.
 */
function routerlessParts(allAnalyses: FileAnalysis[], candidates: FileAnalysis[], importIndex: ImportIndex): Set<string> {
  // Routed: a frontend route declared in the language of the project's components (a page of its own,
  // `site/index.html` beside a webview, routes only itself).
  const componentLanguages = new Set(candidates.map((a) => `${a.projectId ?? "root"}\0${a.language}`));
  const routed = new Set(
    allAnalyses
      .filter((a) => componentLanguages.has(`${a.projectId ?? "root"}\0${a.language}`) && (a.routes ?? []).some((r) => r.kind === "frontend"))
      .map((a) => a.projectId ?? "root"),
  );
  const byPath = new Map(candidates.map((a) => [a.filePath, a]));
  const parts = new Set<string>();
  const renderedByEntry = new Set<string>();
  const entries: FileAnalysis[] = [];
  for (const a of candidates) {
    if (routed.has(a.projectId ?? "root")) continue;
    // What it renders or hands on (a node type registered by name, `nodeTypes = { file: FileNode }`):
    // the project components it imports.
    const rendered = new Set<string>();
    for (const name of a.imports.flatMap((i) => (i.isType ? [] : i.specifiers))) {
      const target = importIndex.localFor(a.filePath, name);
      const t = target ? byPath.get(target) : undefined;
      if (t && t.filePath !== a.filePath && (t.projectId ?? "root") === (a.projectId ?? "root")) rendered.add(t.filePath);
    }
    if (a.exports.length === 0) {
      if (rendered.size > 0) entries.push(a);
      for (const f of rendered) renderedByEntry.add(f);
    } else {
      for (const f of rendered) parts.add(f);
    }
  }
  for (const f of renderedByEntry) parts.delete(f);
  for (const e of entries) parts.add(e.filePath);
  return parts;
}

/** Screen name fallback when a route carries no usable handler: prefer a named
 *  function/class export, then an exported function, then the file's base name. */
function screenNameFromFile(analysis: FileAnalysis): string {
  const fileBaseName = analysis.filePath.replace(/^.*[\\/]/, "").replace(/\.\w+$/, "");
  // A single-file component IS its file: `UserCard.vue` is `UserCard`.
  if (/\.(vue|svelte|astro|razor)$/.test(analysis.filePath)) return fileBaseName;
  const namedExport = analysis.exports.find(
    (e) => e.name !== "default" && (e.kind === "function" || e.kind === "class"),
  );
  // A JSX module is named after its component, not its first export: one that
  // exports a helper (`getHubBorderWidth`) before its component (`FileNode`)
  // used to be named after the helper. Components are capitalized.
  if (/\.[jt]sx$/.test(analysis.filePath)) {
    const component =
      analysis.exports.find((e) => e.name !== "default" && (e.kind === "function" || e.kind === "class") && /^[A-Z]/.test(e.name))?.name ??
      analysis.functions.find((f) => f.isExported && /^[A-Z]/.test(f.name))?.name ??
      analysis.classes.find((c) => c.isExported && c.kind !== "interface" && /^[A-Z]/.test(c.name))?.name;
    if (component) return component;
  }
  const defaultFn = analysis.functions.find((f) => f.isExported && f.name !== "default");
  return namedExport?.name ?? defaultFn?.name ?? fileBaseName;
}

/**
 * The screen's `formType` ("VuePage", "ReactComponent", …): a framework label
 * (by file extension, then framework hints) suffixed with Page/Component.
 */
function screenFormType(analysis: FileAnalysis, isComponent: boolean): string {
  const path = analysis.filePath;
  const fw = analysis.frameworks;
  const label = /\.html?$/.test(path)
    ? "Html"
    : path.endsWith(".razor")
    ? "Blazor"
    : path.endsWith(".vue")
    ? "Vue"
    : path.endsWith(".astro")
    ? "Astro"
    : path.endsWith(".svelte")
      ? "Svelte"
      : fw.includes("angular")
        ? "Angular"
        : fw.includes("svelte")
          ? "Svelte"
          : fw.includes("vue") || fw.includes("vue-router")
            ? "Vue"
            : manifestFor(analysis.language as Language)?.screenFormLabel ?? "React";
  return `${label}${isComponent ? "Component" : "Page"}`;
}

/**
 * Assemble a ScreenInfo from the page component's own analysis — its
 * sub-components (UserTable, dtpButtonDropdown, …) and interactive elements
 * become the component tree, and its source supplies the caption and
 * navigation targets. `routePath` and `name` come from the route that renders
 * the page, which may live in a separate route-config file.
 */
/** A screen states the render mode of the route that serves it, where the framework's own settings state one. */
function withRenderMode(screen: ScreenInfo, route: RouteInfo): ScreenInfo {
  if (route.renderMode) screen.renderMode = route.renderMode;
  return screen;
}

/**
 * What the platform makes of the screen its routes lead to: an Android activity is an `AndroidActivity`
 * (`RouteInfo.screenKind`), not a React page; and the screen an app opens on (`RouteInfo.startup`) is its
 * `main` start-up screen — unless the route is a test's.
 */
function withRouteKind(screen: ScreenInfo, routes: RouteInfo[], analysis: FileAnalysis): void {
  const kind = routes.find((r) => r.screenKind)?.screenKind;
  if (kind) screen.formType = kind;
  if (routes.some((r) => r.startup) && !isTestFile(analysis.filePath, analysis.language)) screen.startup = "main";
}

function buildScreen(
  analysis: FileAnalysis,
  screenName: string,
  routePath: string,
  rawSources: Map<string, string>,
  isComponent = false,
): ScreenInfo {
  const rawSource = rawSources.get(analysis.filePath) ?? "";
  const formType = screenFormType(analysis, isComponent);
  const caption = extractPageTitle(rawSource);

  const components: ScreenComponentInfo[] = [];

  // Track which interactiveElements belong to subComponents
  const usedInteractiveIndices = new Set<number>();

  // Reproduce the template's real nesting (with looped nodes marked) from the
  // framework-neutral tree built during per-file analysis (Vue SFC, React JSX,
  // Svelte, Angular). Files with no such tree fall back to the flat
  // sub-component list below.
  const templateTree = analysis.templateTree ?? [];
  if (templateTree.length > 0) {
    components.push(...treeToComponents(templateTree, analysis, usedInteractiveIndices));
  } else {
    // Flat fallback: one entry per distinct sub-component.
    for (const sub of analysis.subComponents) {
      // Attach the custom-element bindings (@event / v-model) on THIS
      // component's tag, matched by the tag's opening line — both extractors
      // record an element at the line where its tag opens. Matching by
      // prop/event NAME instead made every component with a `v-model` prop
      // absorb every `v-model` in the file.
      const compEvents: string[] = [];
      analysis.interactiveElements.forEach((el, idx) => {
        if (el.element === "custom" && el.line === sub.line) {
          compEvents.push(el.event + (el.handler ? ` → ${el.handler}` : ""));
          usedInteractiveIndices.add(idx);
        }
      });

      components.push({
        name: sub.name,
        componentType: sub.importSource ?? sub.name,
        category: "custom",
        caption: null,
        position: null,
        align: null,
        visible: true,
        children: [],
        events: compEvents,
        dataBindings: cleanBindings(sub.props, compEvents, false),
        line: sub.line,
      });
    }
  }

  // Add HTML interactive elements (buttons, inputs, forms, links)
  const elementCounts: Record<string, number> = {};
  analysis.interactiveElements.forEach((el, idx) => {
    if (usedInteractiveIndices.has(idx)) return;

    const count = (elementCounts[el.element] = (elementCounts[el.element] ?? 0) + 1);
    const name = el.handler ?? `${el.element}-${count}`;

    components.push({
      name,
      componentType: el.element,
      category: WEB_ELEMENT_CATEGORY[el.element] ?? "display",
      caption: el.caption ?? null,
      position: null,
      align: null,
      visible: true,
      children: [],
      events: [el.event + (el.handler ? ` → ${el.handler}` : "")],
      // What a form, submit button or link sends: `POST /cart/checkout`.
      dataBindings: el.request ? [`${el.request.method} ${el.request.target}`] : [],
      line: el.line,
    });
  });

  return {
    name: screenName,
    formType,
    caption,
    dimensions: null,
    components,
    filePath: analysis.filePath,
    routePath,
    // What the source navigates to, and the client routes its links name (`routerLink`).
    navigatesTo: [...new Set([
      // An Angular component's links are in its external template as well as its class.
      ...extractNavigationTargets(
        analysis.angularTemplateUrl
          ? `${rawSource}\n${rawSources.get(posixJoin(analysis.filePath.slice(0, analysis.filePath.lastIndexOf("/") + 1), analysis.angularTemplateUrl)) ?? ""}`
          : rawSource,
        manifestFor(analysis.language as Language)?.linksFromBase === true,
      ),
      ...analysis.interactiveElements.flatMap((el) => (el.element === "link" && el.request?.method === "GET" && el.request.target.startsWith("/") ? [el.request.target] : [])),
    ])],
  };
}

/**
 * Drop data-bindings that are already represented elsewhere on the node, so the
 * tree reads cleanly:
 *   - `on*` / `@*` props (events, shown as event pills).
 *   - `key` when the node is in a `v-for` — it's loop bookkeeping next to the
 *     loop badge.
 *   - any prop that mirrors an `@event` (e.g. `click` ↔ `@click`, `v-model`) —
 *     the attribute parser surfaces these as both a prop and an event.
 */
function cleanBindings(props: string[], events: string[], repeated: boolean): string[] {
  const eventNames = new Set(
    events.map((e) => e.split(" ")[0]!.replace(/^@/, "").toLowerCase()),
  );
  return props.filter((p) => {
    if (p.startsWith("on") || p.startsWith("@")) return false;
    if (repeated && p.toLowerCase() === "key") return false;
    if (eventNames.has(p.toLowerCase())) return false;
    return true;
  });
}

/**
 * Convert a frontend template component tree into ScreenComponentInfo nodes,
 * preserving nesting and the `repeated` (loop) flag. Each node's event /
 * binding entries are matched by tag line, and `componentType` resolves to the
 * component's import source when one exists. Framework-neutral: the tree is
 * produced per-frontend (Vue SFC, React JSX, Svelte, Angular) and consumed here
 * uniformly.
 */
function treeToComponents(
  nodes: TemplateComponentNode[],
  analysis: FileAnalysis,
  usedInteractiveIndices: Set<number>,
): ScreenComponentInfo[] {
  return nodes.map((n) => {
    // Match this node's bindings by line. A component matches "custom"
    // interactive elements; an HTML control matches its own element kind.
    const events: string[] = [];
    let firstHandler: string | null = null;
    analysis.interactiveElements.forEach((el, idx) => {
      if (el.line !== n.line) return;
      const matches = n.element ? el.element === n.element : el.element === "custom";
      if (!matches) return;
      events.push(el.event + (el.handler ? ` → ${el.handler}` : ""));
      if (!firstHandler && el.handler) firstHandler = el.handler;
      usedInteractiveIndices.add(idx);
    });

    const importSource = n.element
      ? null
      : analysis.imports.find((imp) => imp.specifiers.includes(n.name))?.source ?? null;

    return {
      // For an HTML control, label it by its handler when there is one (e.g.
      // "datepickerDec") so the tree reads usefully, falling back to the tag.
      name: n.element ? (firstHandler ?? n.name) : n.name,
      componentType: n.element ?? importSource ?? n.name,
      category: n.element ? WEB_ELEMENT_CATEGORY[n.element] ?? "display" : "custom",
      caption: null,
      position: null,
      align: null,
      visible: true,
      repeated: n.repeated,
      children: treeToComponents(n.children, analysis, usedInteractiveIndices),
      events,
      dataBindings: cleanBindings(n.props, events, n.repeated),
      line: n.line,
    };
  });
}

/** Build a graph of file -> files it imports */
/**
 * A barrel's `export { x } from "./y"` depends on `./y` as an import would:
 * one import per forwarded module the file does not import as well.
 */
function reexportImports(a: FileAnalysis): ImportInfo[] {
  const bySource = new Map<string, ImportInfo>();
  for (const e of a.exports) {
    if (!e.source || a.imports.some((i) => i.source === e.source)) continue;
    const imp = bySource.get(e.source) ?? { source: e.source, specifiers: [], isDefault: false, isNamespace: false, isType: false, line: e.line };
    if (e.name === "*") imp.isNamespace = true;
    else imp.specifiers.push(e.sourceName ?? e.name);
    bySource.set(e.source, imp);
  }
  return [...bySource.values()];
}

export function buildComponentGraph(
  analyses: FileAnalysis[],
  /** Filled with each file's edges that only type-only imports state (`import type`): no runtime dependency. */
  typeOnlyOut?: Record<string, string[]>,
  /** Filled with each file's edges that only dynamic imports state (`import("./x")`): loaded on demand. */
  dynamicOut?: Record<string, string[]>,
  /** The package-import resolver the project shares (built from `analyses` alone when absent). */
  importDirectory?: (source: string, fromFile: string) => string | null,
  /**
   * A script-family import names a package of this repository by its manifest name
   * (`@league/kit`, `@league/kit/standings`) and was left as written: a
   * subpath naming nothing, a name two copies declare, an installed version
   * pinned instead. No file is guessed from its last segment or its names.
   */
  namesRepoPackage?: (source: string) => boolean,
  /** The repository's sub-projects: a language's own import resolver finds a package by its manifest name. */
  subProjects?: readonly SubProject[],
  /** The analysis's plugins (`pluginScopeOf`): only their package tables say an import is a third party's. */
  packageScope?: ReadonlySet<Language>,
  /** Whether an import names a third-party package a manifest of the repository declares (`declaredPackageImports`). */
  declaredPackage?: (source: string, language: Language) => boolean,
  /** Filled with each file's edges every import of which is load-safe (`ImportInfo.loadSafe`): the importer cannot fail loading through them. */
  loadSafeOut?: Record<string, string[]>,
  /** Filled with each file's edges no import of which reads a name at load (`ImportInfo.lateReads` or `loadSafe`). */
  lateReadOut?: Record<string, string[]>,
): Record<string, string[]> {
  const graph: Record<string, string[]> = {};

  // Export names / basenames map to EVERY declaring file — a repo of many
  // sibling projects repeats names freely (every Delphi project exports a
  // TForm1, every second one ships a Unit1.pas). A single-winner map made the
  // edge target an insertion-order accident; the candidate closest to the
  // importing file wins instead (same policy as link-scoring's tryMatch).
  const exportToFiles = new Map<string, string[]>();
  const push = (map: Map<string, string[]>, key: string, file: string) => {
    const list = map.get(key);
    if (list) {
      if (!list.includes(file)) list.push(file);
    } else map.set(key, [file]);
  };
  const projectOf = new Map<string, string>();
  for (const a of analyses) {
    if (a.projectId) projectOf.set(a.filePath, a.projectId);
    for (const exp of a.exports) {
      push(exportToFiles, exp.name, a.filePath);
    }
  }
  // Cross-family edges are never real (a PHP route file cannot import a
  // Kotlin service; pit-stop's web.php grew 50+ phantom edges into
  // dsps-server). Unknown families (html, xml, …) stay eligible — an .html
  // page genuinely script-links .js files.
  const familyCompatible = (from: string, to: string): boolean => {
    const f1 = extensionFamily(from);
    const f2 = extensionFamily(to);
    return !f1 || !f2 || f1 === f2;
  };
  // Same-project candidates beat everything in a multi-project solution;
  // affinity only breaks ties within the chosen scope.
  const pickScoped = (candidates: string[], fromFile: string): string | null => {
    let others = candidates.filter((c) => c !== fromFile);
    if (others.length === 0) return null;
    // Same language family only (a Pascal `uses` never targets a .js file).
    const family = extensionFamily(fromFile);
    if (family) {
      // A fragment the family's includes name (`#include "standings.def"`) is of the includer's family.
      others = others.filter((c) => extensionFamily(c) === family || isFragmentExtension(family, c.slice(c.lastIndexOf("."))));
      if (others.length === 0) return null;
    }
    const srcProject = projectOf.get(fromFile);
    const sameProject = srcProject !== undefined
      ? others.filter((c) => projectOf.get(c) === srcProject)
      : [];
    return pickByPathAffinity(sameProject.length > 0 ? sameProject : others, (c) => c, fromFile);
  };

  // Where classes are looked up by namespace (`classNamesByEvidence`), a `use` of `League\Club\Squad` names the file
  // declaring `Squad` in exactly that namespace: a namesake of another namespace is no candidate.
  const byNamespace = (from: FileAnalysis, imp: { source: string; isType?: boolean }, candidates: string[]): string[] => {
    const sep = manifestFor(from.language)?.classNamesByEvidence?.separator;
    if (!sep || !imp.isType || !imp.source.includes(sep)) return candidates;
    const wanted = imp.source.replace(/^\\/, "").toLowerCase();
    return candidates.filter((c) => {
      const other = byPath.get(c);
      if (!other || other.language !== from.language) return true;
      return other.classes.some((cl) => {
        const ns = cl.namespace ?? other.declaredNamespace;
        return `${ns ? ns + sep : ""}${cl.name}`.toLowerCase() === wanted;
      });
    });
  };

  // File base names (without extension, LOWERCASED — Pascal and friends match
  // units case-insensitively) → declaring files.
  const baseNameToFiles = new Map<string, string[]>();
  // File names WITH their extension (lowercased) → declaring files, for an
  // import that names a file (`#include "parser.h"`, `source lib/common.sh`).
  const fileNameToFiles = new Map<string, string[]>();
  // Build a map of stripped paths to file paths for relative import resolution (O(1) lookup)
  const strippedPathToFile = new Map<string, string>();
  // Directory path → the files directly in it, and a directory's own name →
  // every directory path so named: for languages whose imports name a
  // package directory (`importsNameDirectories` — Go, Rust, Ruby).
  const dirPathToFiles = new Map<string, string[]>();
  for (const a of analyses) {
    const baseName = a.filePath.replace(/^.*[\\/]/, "").replace(/\.\w+$/, "").toLowerCase();
    push(baseNameToFiles, baseName, a.filePath);
    push(fileNameToFiles, a.filePath.replace(/^.*[\\/]/, "").toLowerCase(), a.filePath);
    const stripped = a.filePath
      .replace(STRIP_SOURCE_EXTENSION_RE, "")
      .replace(/\/index$/, "");
    strippedPathToFile.set(stripped, a.filePath);
    // A partial is also imported by its plain name: `_buttons.scss` by
    // `@use "buttons"`, `theme/_index.scss` by `@use "theme"`.
    const partial = PARTIAL_PREFIX_BY_LANGUAGE.get(a.language);
    if (partial) {
      const slash = stripped.lastIndexOf("/");
      const name = stripped.slice(slash + 1);
      if (name.startsWith(partial)) {
        const dir = stripped.slice(0, Math.max(0, slash));
        const plain = name === `${partial}index` ? dir : stripped.slice(0, slash + 1) + name.slice(partial.length);
        if (plain && !strippedPathToFile.has(plain)) strippedPathToFile.set(plain, a.filePath);
      }
    }

    const slash = a.filePath.lastIndexOf("/");
    const dir = slash >= 0 ? a.filePath.slice(0, slash) : "";
    push(dirPathToFiles, dir, a.filePath);
  }

  // The ONE project directory a package import names (import-directories.ts).
  const resolveImportDirectory = importDirectory ?? buildImportDirectoryResolver(analyses);
  // Names each file declares, for narrowing a package import to the files
  // whose names the importer uses.
  const declaredCache = new Map<string, Set<string>>();
  const byPath = new Map(analyses.map((a) => [a.filePath, a]));
  const declaredIn = (file: string): Set<string> => {
    let names = declaredCache.get(file);
    if (!names) {
      const f = byPath.get(file);
      names = new Set<string>();
      for (const e of f?.exports ?? []) names.add(e.name);
      for (const fn of f?.functions ?? []) names.add(fn.name);
      for (const c of f?.classes ?? []) names.add(c.name);
      declaredCache.set(file, names);
    }
    return names;
  };

  // Web Component (custom element) tag → defining file(s). Usages appear in
  // markup as `<kebab-tag>` with no import, so they can't resolve by path like
  // ordinary sub-components — they resolve by tag. Keyed by a normalized form
  // (non-alphanumerics stripped, lowercased) so a `user-card` registration
  // matches a `<user-card>` / `UserCard` usage regardless of casing/separators.
  const normTag = (s: string) => s.replace(/[^a-z0-9]/gi, "").toLowerCase();
  const customElToFiles = new Map<string, string[]>();
  for (const a of analyses) {
    for (const ce of a.customElements ?? []) push(customElToFiles, normTag(ce.tag), a.filePath);
  }
  // The tags a language's own components are used by when no import names them (Blazor's `<ClubCard />`, Angular's selectors).
  const pluginTagFiles = new Map<string, string[]>();
  for (const a of analyses) {
    for (const t of pluginFor(a.language as Language)?.componentTags?.(a) ?? []) push(pluginTagFiles, normTag(t), a.filePath);
  }

  // The scans below depend only on the candidate string, and the same
  // candidate recurs across files (e.g. many files import "./types"), so
  // memoize per candidate. `undefined` (no match) is cached too.
  // A relative import names exactly one place, resolved as the symbol
  // linker resolves it (`../lib/util` from `apps/a/src/main.ts` is
  // `apps/a/lib/util.ts` — a path-suffix scan used to take the first file
  // anywhere ending `lib/util`, often another app's).
  const filePathMap = buildFilePathMap(analyses);
  const knownFiles = new Set(byPath.keys());
  let ownResolveCtx: ImportResolveContext | undefined;
  // Where a language searches load paths too (Sass): the one same-family file
  // whose extension-less path ends with what the import names.
  const loadPathCache = new Map<string, string | undefined>();
  const onLoadPath = (source: string, fromFile: string): string | undefined => {
    if (source.startsWith("../")) return undefined;
    const suffix = source.replace(/^\.\//, "").replace(STRIP_SOURCE_EXTENSION_RE, "");
    const family = extensionFamily(fromFile);
    const key = `${family}\0${suffix}`;
    if (loadPathCache.has(key)) return loadPathCache.get(key);
    const hits = new Set<string>();
    for (const [stripped, file] of strippedPathToFile) {
      if ((stripped === suffix || stripped.endsWith(`/${suffix}`)) && extensionFamily(file) === family) hits.add(file);
    }
    const hit = hits.size === 1 ? [...hits][0] : undefined;
    loadPathCache.set(key, hit);
    return hit;
  };
  const subComponentScanCache = new Map<string, string | undefined>();
  const scanForSubComponent = (candidate: string): string | undefined => {
    if (subComponentScanCache.has(candidate)) return subComponentScanCache.get(candidate);
    let match: string | undefined;
    for (const [stripped, filePath] of strippedPathToFile) {
      if (stripped.endsWith(candidate)) {
        match = filePath;
        break;
      }
    }
    subComponentScanCache.set(candidate, match);
    return match;
  };

  for (const a of analyses) {
    const refSet = new Set<string>();
    /** Targets some non-type import reaches; an edge outside it is type-only. */
    const valueRefs = new Set<string>();
    /** Targets something other than a dynamic `import()` reaches; an edge outside it is dynamic-only. */
    const staticRefs = new Set<string>();
    /** Targets something that can fail at load reaches: an import not stated load-safe, a rendered component. */
    const loadRefs = new Set<string>();
    /** Targets some import reads a name through while the importer loads (not `lateReads`, not `loadSafe`). */
    const readRefs = new Set<string>();
    /** A target the file depends on at run time in every sense: a rendered component, a custom element. */
    const runtimeRef = (target: string): void => {
      refSet.add(target);
      valueRefs.add(target);
      staticRefs.add(target);
      loadRefs.add(target);
      readRefs.add(target);
    };

    // Symbols this file actually uses — type-position references plus called
    // names. Gates the bare-namespace fallback (step 3) so a leftover
    // `using TicketRights.Shared.ErrorOr;` that references nothing in that
    // namespace doesn't fabricate a dependency edge to every file in it
    // (which made ErrorOr.cs look like a 259-dependent "critical" hub when
    // ~92% of those files never touch it).
    const usedNames = new Set<string>();
    for (const tr of a.typeReferences ?? []) {
      if (tr.typeName) usedNames.add(tr.typeName);
    }
    const addCallLeaves = (calls?: { name: string }[]): void => {
      for (const c of calls ?? []) {
        const leaf = c.name.split(".").pop();
        if (leaf) usedNames.add(leaf);
      }
    };
    for (const fn of a.functions ?? []) addCallLeaves(fn.calls);
    for (const cls of a.classes ?? []) {
      for (const m of cls.methods ?? []) addCallLeaves(m.calls);
    }
    const fileScope = importPackageScopeOf(a.language, packageScope);
    const dirImports = importsNameDirectories(a.language);
    const usedLeaves = dirImports ? new Set([...usedNames].map((n) => n.slice(n.lastIndexOf(".") + 1))) : usedNames;

    for (const imp of [...a.imports, ...reexportImports(a)]) {
      // A type-only import (`import type`) is no runtime dependency: its edge is noted as such.
      const addRef = (target: string) => {
        refSet.add(target);
        if (!imp.isType) valueRefs.add(target);
        if (!imp.dynamic) staticRefs.add(target);
        if (!imp.loadSafe) loadRefs.add(target);
        if (!imp.loadSafe && !imp.lateReads) readRefs.add(target);
      };
      // 0. A script it RUNS, named relative to where it runs (`spawn("node", ["tools/import.js"])`,
      // `subprocess.run(["bash", "tools/x.sh"])`): the path under the nearest directory, from the
      // importer's own up to the root, that holds it — any language, the path names the file exactly.
      if (imp.executes && !imp.source.startsWith(".") && !imp.source.startsWith("/")) {
        let dir = a.filePath.includes("/") ? a.filePath.slice(0, a.filePath.lastIndexOf("/")) : "";
        let hit: string | undefined;
        for (;;) {
          const cand = dir ? `${dir}/${imp.source}` : imp.source;
          if (byPath.has(cand)) {
            hit = cand;
            break;
          }
          if (!dir) break;
          dir = dir.includes("/") ? dir.slice(0, dir.lastIndexOf("/")) : "";
        }
        if (hit) {
          if (hit !== a.filePath) addRef(hit);
          continue;
        }
      }
      // 1. Resolve relative imports (JS/TS/Vue) via pre-built path map.
      // Strip a trailing source extension so extension-bearing specifiers — as
      // dynamic imports tend to be (`import("./main.vue")`) — match the
      // extension-stripped keys in strippedPathToFile.
      if (imp.source.startsWith(".")) {
        // A module named in the specifier (`from . import fixtures, standings as st`,
        // `from .league import table`) is that module's file, as the import index resolves it.
        if (imp.specifiers.length > 0) {
          const modules = new Set<string>();
          for (const local of imp.specifiers) {
            const hit = resolveImportSource(a.filePath, imp.source, knownFiles, ownValue(imp.aliases, local) ?? local);
            if (hit && hit !== a.filePath) modules.add(hit);
          }
          for (const m of modules) addRef(m);
          if (modules.size > 0) continue;
        }
        const match = resolveTarget(imp.source, a.filePath, filePathMap) ?? (pluginFor(a.language as Language)?.importLoadPaths ? onLoadPath(imp.source, a.filePath) : undefined);
        // Another family's file only when the import names it, extension and
        // all: a component's `import "./app.scss"` is that stylesheet.
        const named = match !== undefined && imp.source.toLowerCase().endsWith(match.slice(match.lastIndexOf(".")).toLowerCase());
        if (match && match !== a.filePath && (familyCompatible(a.filePath, match) || named)) addRef(match);
        continue;
      }

      // 1b. A project path, as workspace-package and tsconfig-alias imports are
      // rewritten (`packages/ui/src/index`): exactly that file. The name
      // heuristics below would also match its last segment — `index` — against
      // every other `index.ts` in the repository.
      if (!STRIP_SOURCE_EXTENSION_RE.test(imp.source)) {
        const exact = strippedPathToFile.get(imp.source.replace(/\/index$/, ""));
        if (exact) {
          if (exact !== a.filePath) addRef(exact);
          continue;
        }
      }

      // A non-relative specifier that resolves to a known external package
      // (npm package, framework namespace root) never references local files —
      // skip all the name-collision heuristics below. e.g. `import … from "axios"`
      // must not match a local `axios/` directory, an `axios.ts` file, or any
      // local export whose name happens to collide with an imported specifier.
      // The dependency-inventory catalog counts too: `@prisma/client` is a
      // known package, so its last segment must never basename-match a local
      // `client.ts` (checked as the full source and as the package root, so
      // subpath imports like `@scope/pkg/sub` still hit).
      const parts = imp.source.split("/");
      const packageRoot =
        imp.source.startsWith("@") && parts.length >= 2 ? `${parts[0]}/${parts[1]}` : parts[0]!;
      const isExternal =
        EXTERNAL_NAMESPACE_ROOT_RE.test(imp.source) ||
        isExternalPackage(imp.source) ||
        isStandardImport(a.filePath, imp.source, (p) => byPath.has(p)) ||
        classifyKnownPackage(imp.source, fileScope) !== undefined ||
        classifyKnownPackage(packageRoot, fileScope) !== undefined ||
        declaredPackage?.(imp.source, a.language as Language) === true;
      if (isExternal) continue;
      // A package of the repository its rewrite (step 1b) did not reach: which
      // file it means is unknown, and a namesake elsewhere is a decoy.
      if (extensionFamily(a.filePath) === "script" && namesRepoPackage?.(imp.source)) continue;

      // 1c. A language that resolves its own import paths (`resolveImport`: a Rust
      // `crate::garage::tools`, a Ruby `require "league"` on the load path) names
      // the file: the name heuristics below took `tools.rs` beside `main.rs`, or
      // the `league/` directory over `league.rb`.
      const ownResolver = manifestFor(a.language)?.resolveImport;
      if (ownResolver) {
        ownResolveCtx ??= importResolveContext(analyses, knownFiles, subProjects);
        const targets = new Set<string>();
        for (const spec of imp.specifiers.length > 0 ? imp.specifiers : [undefined]) {
          const hit = ownResolver(a.filePath, imp.source, spec && (ownValue(imp.aliases, spec) ?? spec), ownResolveCtx);
          if (hit && hit !== a.filePath) targets.add(hit);
        }
        if (targets.size > 0) {
          for (const t of targets) addRef(t);
          continue;
        }
      }
      // Such a resolver's miss on a module path (`from cloudvendor.docs.models import Report`,
      // `use serde::Serialize`) means the module is not the project's: no name it binds and no
      // leaf of its path is matched below — the guesses gave it the project's own `league/models.py`.
      // A bare name (`import helpers`) may still be a module on a search path the resolver
      // does not know.
      const guessNames = !ownResolver || !/[.:/\\]/.test(imp.source);

      // 2. Resolve non-relative imports via specifier names → exported names
      // Works for Java (import com.example.api.service.UserService → specifier "UserService")
      // Works for Python (from app.services import UserService → specifier "UserService")
      // Works for C# (using MyApp.Services → specifier matching)
      // An include's header stem is guessed as an exported name too (`Club.h` → the `Club` it declares).
      for (const local of guessNames ? (imp.includeStem ? [...imp.specifiers, imp.includeStem] : imp.specifiers) : []) {
        // An aliased import names the module's own export.
        const spec = ownValue(imp.aliases, local) ?? local;
        if (!spec) continue;
        // A NAMESPACE import's specifier is a module/unit name, not a symbol
        // binding — matching it against exported SYMBOL names is a category
        // error unless the file actually uses a symbol so named (same gate as
        // step 3). Without it, every `uses X` in a Delphi repo grew an edge to
        // whichever type-library unit exports a symbol coincidentally named X
        // (Word_97.pas exports thousands — it collected 68 false dependents).
        if (imp.isNamespace && !usedNames.has(spec)) continue;
        const candidates = exportToFiles.get(spec);
        if (candidates) {
          // Self is dropped BEFORE the pick (an import never targets its own
          // file) so a same-named import from elsewhere can still resolve.
          const target = pickScoped(byNamespace(a, imp, candidates), a.filePath);
          if (target) addRef(target);
        }
      }

      // 2b. An import that names a FILE, extension and all (`#include
      // "parser.h"`, `source lib/common.sh`, `. ./helpers.ps1`): the file of
      // exactly that name. Step 3 splits on dots, so its "last segment" is the
      // extension (`h`, `sh`), which names no file — every such include was
      // edgeless. An exact file name is required: `java.sql` names no file.
      // A path with directories (`#include "league/base.h"`) names the file
      // whose path ends with ALL of it, never another `base.h`: with none in
      // the tree the include is external, and nothing below may guess.
      const includePath = imp.source.replace(/\\/g, "/");
      const fileName = includePath.split("/").pop() ?? "";
      if (STRIP_SOURCE_EXTENSION_RE.test(fileName) || isFragmentExtension(manifestFor(a.language)?.family ?? extensionFamily(a.filePath), fileName.slice(fileName.lastIndexOf(".")))) {
        const named = fileNameToFiles.get(fileName.toLowerCase());
        const qualified = includePath.includes("/") && !includePath.startsWith("/");
        const suffix = "/" + includePath.toLowerCase();
        const candidates = qualified ? named?.filter((f) => ("/" + f.toLowerCase()).endsWith(suffix)) : named;
        const target = candidates && candidates.length > 0 ? pickScoped(candidates, a.filePath) : null;
        if (target) {
          addRef(target);
          continue;
        }
        if (qualified) continue;
      }

      // 3. A package import (Go, Rust, Ruby): the files of the one directory
      // it names that declare a name this file uses — all of them when none
      // does (a side-effect `import _ "pkg"`). Tests never belong to the
      // package an import loads.
      if (dirImports) {
        const dir = resolveImportDirectory(imp.source, a.filePath);
        const files = dir
          ? dirPathToFiles.get(dir)!.filter((f) => f !== a.filePath && familyCompatible(a.filePath, f) && !isTestFile(f, byPath.get(f)!.language))
          : [];
        if (files.length > 0) {
          const used = files.filter((f) => [...declaredIn(f)].some((n) => usedLeaves.has(n)));
          for (const target of used.length > 0 ? used : files) addRef(target);
          continue;
        }
      }

      // 4. Resolve by matching the last segment of the import source to a file name
      // e.g. "com.example.api.service.UserService" → "UserService" → UserService.java
      const lastSegment = guessNames ? imp.source.split(/[./\\]/).filter(Boolean).pop() : undefined;
      if (lastSegment) {
        const candidates = baseNameToFiles.get(lastSegment.toLowerCase());
        const target = candidates ? pickScoped(byNamespace(a, imp, candidates), a.filePath) : null;
        if (target) {
          // A bare namespace import (`using X.Y.Z;`, no named binding) only
          // implies a dependency when the file actually uses a symbol named like
          // the matched file. A named import (specifiers) is a direct reference,
          // so keep it unconditionally.
          if (imp.specifiers.length > 0 || imp.includeStem !== undefined || usedNames.has(lastSegment)) {
            addRef(target);
          }
        }
      }

    }

    // Also track sub-component references via pre-built path map
    for (const comp of a.subComponents) {
      if (comp.importSource) {
        const candidate = comp.importSource.replace(/^\.\//, "");
        const match = scanForSubComponent(candidate);
        if (match && match !== a.filePath && familyCompatible(a.filePath, match)) {
          runtimeRef(match); // a rendered component is a runtime dependency
        }
      }
    }

    // Web Component usages: a `<kebab-tag>` in this file's markup resolves to
    // the file that registered the tag (customElements.define / @customElement),
    // by tag rather than import path. Names come from flat sub-components and the
    // nested template tree (custom tags with no import land in both).
    if (customElToFiles.size > 0 || pluginTagFiles.size > 0) {
      const usedNames = new Set<string>();
      for (const comp of a.subComponents) usedNames.add(comp.name);
      const collectTreeNames = (node: import("../types/analysis.js").TemplateComponentNode): void => {
        if (!node.element) usedNames.add(node.name); // skip promoted interactive elements
        for (const child of node.children) collectTreeNames(child);
      };
      for (const node of a.templateTree ?? []) collectTreeNames(node);
      for (const name of usedNames) {
        // A tag a plugin names is a use only when ONE file of the importer's family answers to it.
        const declared = (pluginTagFiles.get(normTag(name)) ?? []).filter((f) => f !== a.filePath && familyCompatible(a.filePath, f));
        if (declared.length === 1 && !customElToFiles.has(normTag(name))) {
          runtimeRef(declared[0]!);
          continue;
        }
        const files = customElToFiles.get(normTag(name));
        if (!files) continue;
        const target = pickByPathAffinity(files.filter((f) => f !== a.filePath), (c) => c, a.filePath);
        if (target) runtimeRef(target);
      }
    }

    if (refSet.size > 0) {
      graph[a.filePath] = [...refSet];
      const typeOnly = [...refSet].filter((t) => !valueRefs.has(t));
      if (typeOnly.length && typeOnlyOut) typeOnlyOut[a.filePath] = typeOnly;
      const dynamicOnly = [...refSet].filter((t) => !staticRefs.has(t) && valueRefs.has(t));
      if (dynamicOnly.length && dynamicOut) dynamicOut[a.filePath] = dynamicOnly.sort();
      // Both sets hold every target unless an import of the file says `loadSafe` or `lateReads`: only then is there a rest.
      if (loadSafeOut && loadRefs.size < refSet.size) {
        const safeOnly = [...refSet].filter((t) => staticRefs.has(t) && valueRefs.has(t) && !loadRefs.has(t));
        if (safeOnly.length) loadSafeOut[a.filePath] = safeOnly.sort();
      }
      if (lateReadOut && readRefs.size < refSet.size) {
        const lateOnly = [...refSet].filter((t) => staticRefs.has(t) && valueRefs.has(t) && !readRefs.has(t));
        if (lateOnly.length) lateReadOut[a.filePath] = lateOnly.sort();
      }
    }
  }

  return graph;
}

/**
 * Enrich the component graph with edges from symbolLinks.
 * SymbolLinks represent resolved cross-file call traces — if file A calls
 * a function defined in file B, that's a dependency edge even if the import
 * resolution missed it.
 */
export function enrichGraphFromSymbolLinks(
  graph: Record<string, string[]>,
  symbolLinks: import("../types/analysis.js").SymbolLink[],
): void {
  // Pre-build edge sets for O(1) duplicate checks
  const edgeSets = new Map<string, Set<string>>();
  for (const [src, targets] of Object.entries(graph)) {
    edgeSets.set(src, new Set(targets));
  }

  for (const link of symbolLinks) {
    if (link.sourceFile === link.targetFile) continue;
    // Navigational fan-out (interface→impl) is not a real dependency — skip it
    // so it doesn't fabricate cycles across every implementor of an interface.
    if (link.navigational) continue;
    // Nor is a dispatch back to the user that bound it (`viaUsage`: a child's emit reaching the handler
    // its parent bound on its tag): the parent depends on the child, which it imports, not the reverse —
    // a shared dialog would otherwise close a cycle with, and count as a dependent of, every page using it.
    if (link.viaUsage?.length) continue;

    let edgeSet = edgeSets.get(link.sourceFile);
    if (!edgeSet) {
      edgeSet = new Set();
      edgeSets.set(link.sourceFile, edgeSet);
      graph[link.sourceFile] = [];
    }
    if (!edgeSet.has(link.targetFile)) {
      edgeSet.add(link.targetFile);
      graph[link.sourceFile].push(link.targetFile);
    }
  }
}

/**
 * Enrich the link graph with edges from the component graph.
 * For languages where buildLinkGraph can't resolve import sources (e.g. Go package imports),
 * the component graph may have edges that the link graph doesn't.
 */
export function enrichLinkGraphFromComponentGraph(
  linkGraph: import("../types/analysis.js").LinkInfo[],
  componentGraph: Record<string, string[]>,
): void {
  const existingEdges = new Set<string>();
  for (const link of linkGraph) {
    existingEdges.add(`${link.source}\u2192${link.target}`);
  }

  for (const [source, targets] of Object.entries(componentGraph)) {
    for (const target of targets) {
      const key = `${source}\u2192${target}`;
      if (!existingEdges.has(key)) {
        existingEdges.add(key);
        linkGraph.push({
          source,
          target,
          proximity: 3 as import("../types/analysis.js").LinkProximity,
          reason: "import dependency",
          calls: [],
        });
      }
    }
  }
}

import type { FunctionInfo, ImportInfo, RouteInfo, SubProject, UnreadCode } from "../types/analysis.js";
import { summarizeUnreadCode } from "./unread-code.js";
import { ignoreSuggestionLines, ignoreSuggestions } from "./ignore-suggestions.js";
import { anonymousWriteFindings, attachFindingEntries, attachPatternEntries, filterGapFindings, rankPerformanceByReach, safeMethodWriteFindings } from "./finding-entries.js";
import { attachOsvAdvisories } from "./osv.js";
import { attachVulnerableReach } from "./vuln-reach.js";
import { readSourceRevision } from "./source-revision.js";
import { importSarif } from "./sarif-import.js";
import { assessCoverage } from "./coverage.js";
import { applyExtractPatterns } from "./config-patterns.js";
import { hasMarker } from "./markers.js";
import { shortened } from "./cut-text.js";
import { visibleName, visibleText } from "./visible-text.js";
import { ownValue } from "../extractors/shared/own-value.js";

/**
 * The source texts of the analyzed files: what per-file analysis read, else
 * — for a file whose analysis came from the incremental cache — the file on
 * disk, read once on first use.
 */
class SourceTexts extends Map<string, string> {
  constructor(private readonly root: string) {
    super();
  }

  /**
   * Read `files` that no analysis handed over, in parallel batches, ahead of the passes that ask
   * one at a time (reachability reads nearly every source): the same texts, without a synchronous
   * read per file on the critical path. A file a pass asks for first is read by `get` as before.
   */
  async prefetch(files: readonly string[]): Promise<void> {
    const todo = files.filter((f) => !super.has(f));
    for (let i = 0; i < todo.length; i += 64) {
      await Promise.all(todo.slice(i, i + 64).map(async (f) => {
        const text = await readFile(join(this.root, f), "utf-8").catch(() => undefined);
        if (text !== undefined && !super.has(f)) super.set(f, text);
      }));
    }
  }

  override get(file: string): string | undefined {
    const known = super.get(file);
    if (known !== undefined) return known;
    try {
      const text = readFileSync(join(this.root, file), "utf-8");
      super.set(file, text);
      return text;
    } catch {
      return undefined;
    }
  }
}

/**
 * The API specs to read from outside the tree: the `specs` option's paths and
 * the project config's (relative to the project root), each existing file once,
 * with the language its extension's plugin owns. Their analysis path is
 * `@spec/<name>` — outside every folder of the project, and stable across machines.
 */
function resolveExternalSpecs(projectRoot: string, given: readonly string[]): Array<{ absolutePath: string; relativePath: string; language: Language }> {
  const fromConfig = loadProjectConfig(projectRoot).config.specs ?? [];
  const seen = new Set<string>();
  const out: Array<{ absolutePath: string; relativePath: string; language: Language }> = [];
  for (const p of [...given.map((g) => pathResolve(g)), ...fromConfig.map((c) => pathResolve(projectRoot, c))]) {
    if (seen.has(p) || !existsSync(p)) continue;
    seen.add(p);
    const language = EXTENSION_TO_LANGUAGE[extname(p).toLowerCase()];
    if (!language) continue;
    let name = basename(p);
    for (let n = 2; out.some((o) => o.relativePath === `@spec/${name}`); n++) name = `${n}-${basename(p)}`;
    out.push({ absolutePath: p, relativePath: `@spec/${name}`, language });
  }
  return out;
}

/** Coverage reports to read: the named ones, else those found at the usual paths under the root and each sub-project. */
function findCoverageReports(projectRoot: string, projectRoots: readonly string[], given: readonly string[]): string[] {
  if (given.length) return [...new Set(given.map((g) => pathResolve(g)))].filter((p) => existsSync(p));
  const out: string[] = [];
  for (const root of new Set(["", ...projectRoots])) {
    for (const c of COVERAGE_CANDIDATES) {
      const p = join(projectRoot, root, c);
      if (existsSync(p) && !out.includes(p)) out.push(p);
    }
    // `coverage run -p` leaves one data file per process beside (or instead of) the combined `.coverage`.
    let entries: string[] = [];
    try {
      entries = readdirSync(join(projectRoot, root));
    } catch {
      /* no such folder */
    }
    for (const p of parallelCoverageFiles(join(projectRoot, root), entries)) if (!out.includes(p)) out.push(p);
  }
  return out;
}

/** Parse each report and join it to the analyzed files; a report older than a source it covers is stale. */
async function readTestCoverage(files: readonly string[], analyses: readonly FileAnalysis[], projectRoot: string): Promise<ProjectAnalysis["testCoverage"]> {
  const reports: CoverageReportInput[] = [];
  for (const file of files) {
    let head: Uint8Array;
    let written: number;
    try {
      const handle = await open(file, "r");
      try {
        ({ buffer: head } = await handle.read(new Uint8Array(16), 0, 16, 0));
      } finally {
        await handle.close();
      }
      written = statSync(file).mtimeMs;
    } catch {
      continue;
    }
    const name = relative(projectRoot, file).split(sep).join("/") || basename(file);
    const stale = (matched: string[]) => matched.some((f) => {
      try {
        return statSync(join(projectRoot, f)).mtimeMs > written;
      } catch {
        return false;
      }
    });
    // coverage.py's data file is SQLite: per-test reach, read through node:sqlite when this Node has it.
    if (isSqliteFile(head)) {
      const db = await readCoverageDb(file);
      reports.push("unread" in db ? { file: name, format: "coveragepy-db", hits: new Map(), unread: db.unread, stale } : { file: name, ...db, stale });
      continue;
    }
    let text: string;
    try {
      text = await readFile(file, "utf-8");
    } catch {
      continue;
    }
    const parsed = parseCoverage(text);
    if (!parsed) continue;
    reports.push({ file: name, ...parsed, stale });
  }
  return reports.length ? buildTestCoverage(reports, analyses, projectRoot) : undefined;
}

/**
 * Read the project's Markdown and check what it names against the tree, the
 * route map and the classes (doc-drift.ts). Changelogs are left out: they
 * record what used to be. History guards each missing path when git is on.
 */
async function computeDocDrift(
  projectRoot: string,
  analyses: readonly FileAnalysis[],
  routes: ReadonlyArray<{ kind?: string; httpMethod?: string | null; path: string; filePath?: string }>,
  useGit: boolean,
  outputDir?: string,
): Promise<ProjectAnalysis["docDrift"]> {
  const docs = (await glob("**/*.{md,markdown}", { cwd: projectRoot, ignore: DEFAULT_IGNORE, caseSensitiveMatch: false }))
    .filter((d) => !/(?:^|\/)(?:CHANGELOG|CHANGES|HISTORY|RELEASES?|NEWS)[^/]*$/i.test(d))
    .sort()
    .slice(0, 400);
  if (docs.length === 0) return undefined;
  const refs: DocReference[] = [];
  for (const doc of docs) {
    try {
      const text = await readFile(join(projectRoot, doc), "utf-8");
      if (text.length <= 2_000_000) refs.push(...docReferences(doc.split(sep).join("/"), text));
    } catch {
      /* unreadable: nothing to check */
    }
  }
  if (refs.length === 0) return { docs: docs.length, references: 0, findings: [] };
  const api = routes.filter((r) => r.kind === "api" && r.httpMethod);
  const classMembers = new Map<string, Set<string> | null>();
  for (const a of analyses) {
    for (const c of a.classes) {
      const names = [...(c.methods ?? []).map((m) => m.name.split(".").pop()!), ...(c.properties ?? []).map((p) => p.name)];
      const prev = classMembers.get(c.name);
      // A class whose members the analysis did not read is not judged.
      if (names.length === 0) classMembers.set(c.name, prev ?? null);
      else classMembers.set(c.name, new Set([...(prev ?? []), ...names]));
    }
  }
  const history = useGit ? gitPathHistory(projectRoot, outputDir) : undefined;
  const findings = checkDocReferences(refs, {
    // A path that leaves the root (a backslash climb, a drive or UNC path) is not ours to judge.
    exists: (p) => {
      const abs = insideRoot(projectRoot, p);
      return abs === null || existsSync(abs);
    },
    topLevel: new Set(readdirSync(projectRoot)),
    routes: new Set(api.map((r) => `${r.httpMethod!.toUpperCase()} ${normalizeRoutePath(r.path)}`)),
    routeHeads: new Set(api.map((r) => r.path.split("/").filter(Boolean)[0]?.toLowerCase()).filter((h): h is string => !!h)),
    normalize: normalizeRoutePath,
    classMembers,
    ...(history ? { history } : {}),
  });
  history?.save();
  // The references the tree bears out, as edges from the document to the file it names.
  const routeFiles = new Map<string, string | null>();
  for (const r of api) {
    if (!r.filePath) continue;
    const key = `${r.httpMethod!.toUpperCase()} ${normalizeRoutePath(r.path)}`;
    const prev = routeFiles.get(key);
    routeFiles.set(key, prev === undefined || prev === r.filePath ? r.filePath : null);
  }
  const classFiles = new Map<string, string | null>();
  for (const a of analyses) {
    for (const c of a.classes) {
      const prev = classFiles.get(c.name);
      classFiles.set(c.name, prev === undefined || prev === a.filePath ? a.filePath : null);
    }
  }
  const analyzed = new Set(analyses.map((a) => a.filePath));
  const links = resolveDocLinks(refs, {
    isAnalyzed: (p) => analyzed.has(p),
    routeFile: (key) => routeFiles.get(key) ?? undefined,
    normalize: normalizeRoutePath,
    classFile: (name) => classFiles.get(name) ?? undefined,
  });
  return { docs: docs.length, references: refs.length, findings: findings.slice(0, 500), ...(links.length ? { links } : {}) };
}
