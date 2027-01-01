import { setProjectTestDirectories } from "./test-file-detector.js";
import { readFile } from "fs/promises";
import { join, resolve, basename } from "path";
import type {
  ApiRouteLink,
  ApiRouteLinkStats,
  ProjectAnalysis,
  BlastRadiusInfo,
  BlastSymbolUsage,
  ClassGraph,
  ClassGraphEdge,
  ClassGraphNode,
  Confidence,
  FileComplexityInfo,
  LinkInfo,
  LinkProximity,
  LspStats,
  DeadCodeReport,
  FileChurnInfo,
  HotspotInfo,
  SymbolLink,
  TraceImpactInfo,
  TraceImpactRoute,
  TraceImpactScreen,
  TypeUsageByFile,
  TypeUsageSummary,
} from "../types/analysis.js";
import { denormalizeProject } from "./element-registry.js";
import { loadManifestRaw } from "./manifest.js";
import { parseJson } from "./cut-text.js";
import { ownValue } from "../extractors/shared/own-value.js";

/** A file on the wire: its index in `files`, or the path itself when it is not listed there. */
export type FileRef = number | string;

/** A symbol, call name or link reason on the wire: its index in `wireStrings`. */
export type WireString = number;

/** A `symbolLinks` row. The items from `meta` on are written only on a link that has them, or has a later one. */
export type PayloadSymbolLink = [
  sourceFile: FileRef,
  sourceSymbol: WireString,
  sourceLine: number,
  callName: WireString,
  targetFile: FileRef,
  targetSymbol: WireString,
  targetLine: number,
  /** Relation, strategy, resolver, confidence and `navigational` packed in one number (see the enum packing below). */
  meta?: number,
  /** `SymbolLink.viaUsage`, 0 for none: each binding site, then a drilled handler's `through` sites, as file and line in turn. */
  viaUsage?: 0 | Array<[file: FileRef, line: number, ...through: FileRef[]]>,
  /** 1-based index in `GATE_KINDS`, 0 for none. */
  gateKind?: number,
  /** The macro whose body makes the call (its line is the macro's use, which does not spell the callee). */
  viaMacro?: string,
];

/** A `linkGraph` row. */
export type PayloadLink = [source: FileRef, target: FileRef, proximity: LinkProximity, reason: WireString, calls: WireString[], confidence?: number];

/** A `complexity` row: a file's total, highest and average complexity, and each of its functions. */
export type PayloadComplexity = [
  file: FileRef,
  total: number,
  max: number,
  average: number,
  functions: Array<[name: WireString, complexity: number, line: number, endLine: number]>,
];

/** A `routeMap` row: what the Routes tab reads of a route. */
export interface PayloadRoute
  extends Partial<ParamFeeds>,
    Partial<Pick<ProjectAnalysis["routeMap"][number], "middleware" | "auth" | "versions" | "deprecatedVersions" | "params" | "requestSchema" | "webhook">> {
  path: string;
  httpMethod: string | null;
  kind: string;
  handler: string | null;
  line: number;
  filePath: string | null;
  projectId?: string;
  consumed?: true;
  internal?: true;
}

/** An `apiCalls` row: the call, and the route it reaches. */
export interface PayloadApiCall {
  name: string;
  target: string | null;
  filePath: string;
  line: number;
  origin?: { host: string; external: true; service?: string };
  route?: {
    method: string | null;
    path: string;
    file: string;
    line: number;
    confidence: Confidence;
    handler?: string;
    project?: string;
    via?: ApiRouteLink["matchedVia"];
  };
}

/** A `blastRadius` row: `BlastRadiusInfo` with its files as {@link FileRef}s. */
export type PayloadBlastRow = Omit<
  BlastRadiusInfo,
  "filePath" | "affectedFiles" | "transitiveFiles" | "dependsOn" | "exportedSymbols" | "typeUsages" | "tests" | "traceImpact"
> & {
  filePath: FileRef;
  affectedFiles: FileRef[];
  transitiveFiles: FileRef[];
  dependsOn: FileRef[];
  exportedSymbols: Array<Omit<BlastSymbolUsage, "callers"> & { callers: Array<{ file: FileRef; line: number }> }>;
  typeUsages?: Array<
    Omit<TypeUsageSummary, "usedByFiles" | "usagesByFile"> & {
      usedByFiles: FileRef[];
      usagesByFile: Array<Omit<TypeUsageByFile, "filePath"> & { filePath: FileRef }>;
    }
  >;
  tests?: { reaching: number; sample: Array<{ file: FileRef; symbol: string; depth: number }> };
  traceImpact?: Omit<TraceImpactInfo, "screens" | "routes"> & {
    screens: Array<Omit<TraceImpactScreen, "file"> & { file: FileRef }>;
    routes: Array<Omit<TraceImpactRoute, "file"> & { file: FileRef }>;
  };
};

/** The class graph with files as {@link FileRef}s and edge ends as indices into `nodes`. */
export interface PayloadClassGraph {
  nodes: Array<Omit<ClassGraphNode, "filePath"> & { filePath: FileRef }>;
  edges: Array<Omit<ClassGraphEdge, "source" | "target"> & { source: number | string; target: number | string }>;
}
/**
 * The curated, denormalized data object the report client (report.html) and the
 * SPA report viewer both consume. It is a reshaped SUBSET of ProjectAnalysis —
 * renamed/flattened fields, empty-array defaults — so both renderers see an
 * identical, stable shape regardless of how the on-disk summary is normalized.
 *
 * Every object it holds is described down to its fields: a check that compares
 * two payloads reads from these types which objects are records and which are
 * dictionaries. The packed rows (`symbolLinks`, `linkGraph`, `complexity`) are
 * tuples.
 */
export interface ReportPayload {
  /** The import edges the viewer judges cycles without (`ProjectAnalysis.loadSafeEdges`, `.lateReadEdges`): optional, absent when none. */
  loadSafeEdges?: Record<string, string[]>;
  lateReadEdges?: Record<string, string[]>;
  /** Edges only a type or a dynamic `import()` makes: not load cycles either. Absent when none. */
  typeOnlyEdges?: Record<string, string[]>;
  dynamicImportEdges?: Record<string, string[]>;
  communityNames?: ProjectAnalysis["communityNames"];
  projectName: string;
  projectRoot: string;
  analyzedAt: string;
  /** The stamp of the engine that made the analysis (`extractorStamp`: the version, then what ran otherwise than by default, `1.874.0+rust:linker`). */
  extractorVersion?: string;
  frameworks: Array<{ name: string; confidence: string }>;
  files: string[];
  interactiveElements: ProjectAnalysis["interactiveElements"];
  linkGraph: PayloadLink[];
  screens: ProjectAnalysis["screens"];
  componentUsage: Array<{ name: string; target: string | null; filePath: string; line: number }>;
  symbolLinks: PayloadSymbolLink[];
  componentLaunches: NonNullable<ProjectAnalysis["componentLaunches"]>;
  screenFlow?: ProjectAnalysis["screenFlow"];
  /** The ways into each sub-project that are not routes (what types a container: a CLI, a worker, an extension). */
  entryPoints?: Array<{ kind: string; name: string; filePath: string; projectId?: string }>;
  subProjects: ProjectAnalysis["subProjects"];
  fileProjects: Record<string, string>;
  routeMap: PayloadRoute[];
  apiCalls: PayloadApiCall[];
  /**
   * True when each linked `apiCalls` row carries its `route` (the linker's
   * answer). Absent on payloads from before rows carried it — the Routes tab
   * then falls back to comparing paths.
   */
  apiCallsLinked?: boolean;
  /**
   * Calls that reach no route (with why, and the route that does exist) and
   * routes no in-repo call reaches — the linker's `apiRouteLinkStats` lists,
   * plain paths, capped as the summary caps them. Absent on old artifacts.
   */
  routeGaps?: {
    misses: NonNullable<ApiRouteLinkStats["misses"]>;
    missedCount: number;
    uncalled: NonNullable<ApiRouteLinkStats["uncalled"]>;
    uncalledCount: number;
  };
  /** Request bodies that disagree with their route (`ProjectAnalysis.contractFindings`); plain paths. */
  contractFindings?: ProjectAnalysis["contractFindings"];
  /** Sub-project → sub-project runtime dependencies (`ProjectDependency[]`); small, plain paths. */
  projectDependencies: NonNullable<ProjectAnalysis["projectDependencies"]>;
  /** Wire form: `[fileRef, depRef[]][]` (decoded back to a Record client-side). */
  componentGraph: Array<[file: FileRef, dependencies: FileRef[]]>;
  fileLayerMap: Record<string, string>;
  generatedRoots: string[];
  unusedFiles: string[];
  /** Unreachable files + unused exports (plain paths; small, read by the Health tab). Null on old artifacts. */
  deadCode: DeadCodeReport | null;
  healthScore: NonNullable<ProjectAnalysis["healthScore"]> | null;
  patterns: NonNullable<ProjectAnalysis["patterns"]>;
  securityIssues: NonNullable<ProjectAnalysis["securityIssues"]>;
  complexity: PayloadComplexity[];
  suggestions: NonNullable<ProjectAnalysis["suggestions"]>;
  duplicates: NonNullable<ProjectAnalysis["duplicates"]>;
  layerViolations: NonNullable<ProjectAnalysis["layerViolations"]>;
  blastRadius: PayloadBlastRow[];
  fileChurn: Array<Omit<FileChurnInfo, "file"> & { file: FileRef }>;
  hotspots: Array<Omit<HotspotInfo, "file"> & { file: FileRef }>;
  /** Why there is no churn: git history was turned off, or skipped (a shallow clone, not a repository). */
  gitHistorySkipped?: string;
  godNodes: NonNullable<ProjectAnalysis["godNodes"]>;
  surprisingConnections: NonNullable<ProjectAnalysis["surprisingConnections"]>;
  suggestedQuestions: NonNullable<ProjectAnalysis["suggestedQuestions"]>;
  confidenceCounts: NonNullable<ProjectAnalysis["confidenceCounts"]> | null;
  communities: Record<string, string[]>;
  cohesion: Record<string, number>;
  skippedSensitive: string[];
  classGraph: PayloadClassGraph | null;
  dataAccessGraph: NonNullable<ProjectAnalysis["dataAccessGraph"]> | null;
  entityGraph: NonNullable<ProjectAnalysis["entityGraph"]> | null;
  symbolDataAccess: NonNullable<ProjectAnalysis["symbolDataAccess"]>;
  symbolReach: NonNullable<ProjectAnalysis["symbolReach"]>;
  /** Parameter and return types of traced functions (`SymbolSignature[]`), plain paths. Absent when none / on old artifacts. */
  symbolSignatures?: ProjectAnalysis["symbolSignatures"];
  /** The services of the operating system each function asks for, plain paths. Absent when none. */
  systemCalls?: ProjectAnalysis["systemCalls"];
  dataFlows: NonNullable<ProjectAnalysis["dataFlows"]>;
  migrations: NonNullable<ProjectAnalysis["migrations"]>;
  externalPackages: NonNullable<ProjectAnalysis["externalPackages"]>;
  deployment: NonNullable<ProjectAnalysis["deployment"]> | null;
  /** Shared string table for tuple-encoded fields (symbol names, call names,
   * link reasons) — see the wire-encoding note on buildReportPayload. */
  wireStrings?: string[];
  /** The DEFERRED_FIELDS list, carried in the data so a consumer that serves
   * the payload in slices slices on the producer's list instead of a
   * hand-synced copy. */
  deferredFields: string[];
}

/**
 * Payload fields the SPA viewer loads LAZILY — one HTTP slice per field, fetched
 * only when the tab that renders it opens — instead of in the initial payload.
 * They are the largest arrays/graphs and each is confined to a single tab, so
 * deferring them shrinks the first report load from ~34MB to ~13MB (gzip 2.3MB
 * to 0.9MB) on big projects. The on-disk report-data.json stays whole; the split
 * happens at serve time. The list travels INSIDE the payload (`deferredFields`),
 * so the server slices on whatever the data declares (its local copy is only a
 * fallback for pre-existing report-data.json artifacts); the SPA's
 * DEFERRED_BY_VIEW maps views to these fields and gates on `deferredCounts`.
 */
export const DEFERRED_FIELDS = ["blastRadius", "complexity", "classGraph"] as const;

/**
 * Wire encoding for the payload's biggest arrays: file-path fields are emitted
 * as `files[]` INDICES instead of repeated path strings — a 5k-file corpus
 * carried 200k+ path copies in symbolLinks/linkGraph/blastRadius alone, most
 * of the payload's bytes and parse time. The viewer decodes them back to
 * strings in ONE pass right after load (the viewer's `report/decode.ts`),
 * so tab code keeps reading plain paths. A path that isn't a files[] member
 * stays a verbatim string, and the decoder passes strings through — old
 * artifacts and new viewers stay mutually compatible in both directions.
 * Encoding builds NEW row objects: the summary is written to disk after this
 * runs and must not see index-typed fields.
 */
function refEncoder(files: string[]): (p: string) => FileRef {
  const idx = new Map<string, number>();
  files.forEach((f, i) => idx.set(f, i));
  return (p) => idx.get(p) ?? p;
}

/**
 * Shared string table for the tuple-encoded fields: symbol names, call names
 * and link reasons repeat heavily (one caller emits many links; reasons come
 * from a tiny set), so each distinct string is stored once in
 * `payload.wireStrings` and referenced by index.
 */
function stringTable() {
  const table: string[] = [];
  const idx = new Map<string, number>();
  const sym = (v: string): WireString => {
    if (typeof v !== "string") return v;
    let i = idx.get(v);
    if (i === undefined) {
      idx.set(v, (i = table.length));
      table.push(v);
    }
    return i;
  };
  return { table, sym };
}

/**
 * Enum packing for the symbolLinks tuple's trailing meta slot.
 *
 *   meta = relation*100000 + strategy*1000 + resolvedBy*100 + confidence*10 + navigational
 *
 * Decimal digits rather than bit fields, and each field keeps the decade it
 * already had so an old decoder reading a new artifact still gets the three
 * original values right (it masks with %10 and ignores anything above). Riding
 * this int is what keeps the payload's largest field — tens of thousands of
 * rows — from growing a slot per new fact.
 *
 * `SYMBOL_LINK_STRATEGIES` is the ordered wire alphabet: **append only**.
 * Reordering it silently rewrites the provenance of every previously published
 * report, because position IS the encoding.
 *
 * The inverse lives in the viewer's `report/decode.ts`, in a separate package
 * that cannot import this one, and is tested against this encoder there.
 * Append, never reorder.
 */
const RESOLVED_ENUM: Record<string, number> = { text: 1, lsp: 2 };
const CONF_ENUM: Record<string, number> = { EXTRACTED: 1, INFERRED: 2, AMBIGUOUS: 3 };

/**
 * Wire alphabet for `SymbolLink.strategy`: a strategy encodes as its 1-based
 * index here. APPEND only — reordering or inserting would silently re-label
 * every link in already-written reports that the viewer decodes.
 */
export const SYMBOL_LINK_STRATEGIES: readonly string[] = [
  "direct", "inheritance", "interface-redirect", "injection", "deep-qualified",
  "factory-via", "class-name", "constructor", "import-file", "import-dir",
  "unique-global", "unique-global-blind", "type-argument",
  "route-component", "route-self", "route-scan", "spec-join", "interface-fanout",
  "reference", "api-route", "queue", "lsp-definition", "lsp-reference",
  // Every `dispatch:<id>` encodes as this one code (see strategyCode). It sat
  // implicitly at length+1 until the alphabet first grew past it; spelling it
  // out pins it at 24, so codes appended after it never move it.
  "dispatch",
  "di-binding",
  "route-override",
  "value-flow",
  "header-pair",
  "spec-join-loose",
  "dialog-result",
];

/** Wire alphabet for `SymbolLink.relation`, 1-based like the strategies. Append only. */
export const SYMBOL_LINK_RELATIONS: readonly string[] = [
  "calls", "instantiates", "implements", "http", "mq", "dispatch", "reference", "passes", "decorates",
];

/**
 * Wire code for a strategy, 1-based (0 means absent).
 *
 * Dispatch strategies are `dispatch:<resolverId>`, an open set a fixed alphabet
 * cannot hold — they all encode as the single `dispatch` code. The resolver id
 * is lost in the REPORT payload only; `project-summary.json` keeps the full
 * string, and that is the artifact `lsp:compare` and MCP read. The report needs
 * to colour a pill, not to attribute a conflict.
 */
const DISPATCH_CODE = SYMBOL_LINK_STRATEGIES.indexOf("dispatch") + 1;
/** 1-based wire code of a strategy (`dispatch:*` all map to `DISPATCH_CODE`); 0 when absent or unknown. */
function strategyCode(strategy: string | undefined): number {
  if (!strategy) return 0;
  if (strategy.startsWith("dispatch:")) return DISPATCH_CODE;
  const i = SYMBOL_LINK_STRATEGIES.indexOf(strategy);
  return i === -1 ? 0 : i + 1;
}

/**
 * The strategies the usage gate (`usageGate` in symbol-graph.ts) tells apart, which the `dispatch` strategy code cannot:
 * a tail slot of the row, 1-based. APPEND only; the viewer's `report/decode.ts` holds the same list.
 */
export const GATE_KINDS: readonly string[] = ["dispatch:template-ref", "dispatch:renders", "dispatch:renders-open"];

/**
 * symbolLinks wire row (the payload's biggest field — 58k rows on a 5k-file
 * corpus repeated ~90 chars of KEY NAMES per row as objects).
 */
function encodeSymbolLink(l: SymbolLink, ref: (p: string) => FileRef, sym: (v: string) => WireString): PayloadSymbolLink {
  const meta =
    (SYMBOL_LINK_RELATIONS.indexOf(l.relation ?? "") + 1) * 100000 +
    strategyCode(l.strategy) * 1000 +
    (ownValue(RESOLVED_ENUM, l.resolvedBy ?? "") ?? 0) * 100 +
    (ownValue(CONF_ENUM, l.confidence ?? "") ?? 0) * 10 +
    (l.navigational ? 1 : 0);
  const row: PayloadSymbolLink = [
    ref(l.sourceFile), sym(l.sourceSymbol), l.sourceLine, sym(l.callName),
    ref(l.targetFile), sym(l.targetSymbol), l.targetLine,
  ];
  // Rare tail slots, written only on a link that has them.
  const kind = GATE_KINDS.indexOf(l.strategy ?? "") + 1;
  if (meta !== 0 || l.viaUsage?.length || kind || l.viaMacro) row.push(meta);
  if (l.viaUsage?.length || kind || l.viaMacro) row.push(l.viaUsage?.length ? l.viaUsage.map((u): [FileRef, number, ...FileRef[]] => [ref(u.file), u.line, ...(u.through ?? []).flatMap((t): FileRef[] => [ref(t.file), t.line])]) : 0);
  if (kind || l.viaMacro) row.push(kind);
  if (l.viaMacro) row.push(l.viaMacro);
  return row;
}

/** linkGraph wire row. */
function encodeLink(l: LinkInfo, ref: (p: string) => FileRef, sym: (v: string) => WireString): PayloadLink {
  const conf = ownValue(CONF_ENUM, l.confidence ?? "") ?? 0;
  const row: PayloadLink = [
    ref(l.source), ref(l.target), l.proximity, sym(l.reason),
    (l.calls ?? []).map(sym),
  ];
  if (conf !== 0) row.push(conf);
  return row;
}

/** complexity wire row. */
function encodeComplexity(c: FileComplexityInfo, ref: (p: string) => FileRef, sym: (v: string) => WireString): PayloadComplexity {
  return [
    ref(c.filePath), c.totalComplexity, c.maxComplexity, c.averageComplexity,
    c.functions.map((f) => [sym(f.functionName), f.complexity, f.line, f.endLine]),
  ];
}

/**
 * Copy of one blast-radius row with every file path replaced through `ref`
 * (path → files[] index), including the nested callers and type usages.
 */
function encodeBlastRow(b: any, ref: (p: string) => FileRef): PayloadBlastRow {
  const out: any = {
    ...b,
    filePath: ref(b.filePath),
    affectedFiles: b.affectedFiles.map(ref),
    transitiveFiles: b.transitiveFiles.map(ref),
    dependsOn: b.dependsOn.map(ref),
    exportedSymbols: b.exportedSymbols.map((es: any) => ({
      ...es,
      callers: es.callers.map((c: any) => ({ ...c, file: ref(c.file) })),
    })),
  };
  if (b.typeUsages) {
    out.typeUsages = b.typeUsages.map((tu: any) => ({
      ...tu,
      usedByFiles: tu.usedByFiles.map(ref),
      usagesByFile: tu.usagesByFile.map((uf: any) => ({ ...uf, filePath: ref(uf.filePath) })),
    }));
  }
  if (b.tests) out.tests = { ...b.tests, sample: b.tests.sample.map((t: any) => ({ ...t, file: ref(t.file) })) };
  if (b.traceImpact) {
    out.traceImpact = {
      ...b.traceImpact,
      screens: b.traceImpact.screens.map((sc: any) => ({ ...sc, file: ref(sc.file) })),
      routes: b.traceImpact.routes.map((rt: any) => ({ ...rt, file: ref(rt.file) })),
    };
  }
  return out;
}

/** classGraph edges name nodes by id string — encode them as node INDICES. */
function encodeClassGraph(cg: ClassGraph | null, ref: (p: string) => FileRef): PayloadClassGraph | null {
  if (!cg) return null;
  const nodeIdx = new Map<string, number>();
  cg.nodes.forEach((n, i) => nodeIdx.set(n.id, i));
  return {
    nodes: cg.nodes.map((n) => ({ ...n, filePath: ref(n.filePath) })),
    edges: cg.edges.map((e) => ({
      ...e,
      source: nodeIdx.get(e.source) ?? e.source,
      target: nodeIdx.get(e.target) ?? e.target,
    })),
  };
}

/**
 * Reshape a (denormalized) ProjectAnalysis into the report payload. Pure — takes
 * an in-memory summary, does no I/O — so the analyze pipeline can build it from
 * its live summary and the report/server paths can build it from a disk-loaded
 * one. Field names here are the contract shared with the report client and the
 * SPA viewer; changing one means updating both consumers. The BIG arrays carry
 * files[]-index refs on the wire (see refEncoder above) — the viewer's
 * decodePayload restores strings before any tab sees them.
 */
export function buildReportPayload(summary: ProjectAnalysis): ReportPayload {
  const s = summary as any;
  const projectName = basename(summary.projectRoot || "project");
  const ref = refEncoder(summary.files ?? []);
  const { table: wireStrings, sym } = stringTable();
  const feeds = paramFeedsByRoute(s.paramOrigins);
  return {
    projectName,
    // Absolute root the analysis ran against — used client-side to build
    // "open in editor" (vscode://file/...) links from the relative file paths
    // stored on every symbol link. Overridable in the UI so a report opened on
    // another machine can point at that machine's checkout.
    projectRoot: (summary.projectRoot ?? "").replace(/\\/g, "/"),
    analyzedAt: summary.analyzedAt,
    ...(summary.provenance?.extractorVersion ? { extractorVersion: summary.provenance.extractorVersion } : {}),
    frameworks: summary.detectedFrameworks.map((f) => ({ name: f.name, confidence: f.confidence })),
    files: summary.files,
    interactiveElements: s.interactiveElements ?? [],
    linkGraph: (summary.linkGraph ?? []).map((l) => encodeLink(l, ref, sym)),
    screens: s.screens ?? [],
    componentUsage: (s.componentUsage ?? []).map((c: any) => ({
      name: c.name,
      target: c.importSource ?? null,
      filePath: c.filePath,
      line: c.line,
    })),
    symbolLinks: (summary.symbolLinks ?? []).map((l) => encodeSymbolLink(l, ref, sym)),
    componentLaunches: s.componentLaunches ?? [],
    ...(s.screenFlow ? { screenFlow: s.screenFlow } : {}),
    ...(s.entryPoints ? { entryPoints: s.entryPoints.map((e: any) => ({ kind: e.kind, name: e.name, filePath: e.filePath, ...(e.projectId ? { projectId: e.projectId } : {}) })) } : {}),
    subProjects: s.subProjects ?? [{ id: "root", name: "(root)", root: "", kind: "root", markers: [] }],
    fileProjects: s.fileProjects ?? {},
    routeMap: summary.routeMap.map((r: any) => {
      const row: PayloadRoute = {
        path: r.path,
        httpMethod: r.httpMethod,
        kind: r.kind,
        handler: r.handler,
        line: r.line,
        filePath: r.filePath ?? null,
      };
      // The attribute layer (guards, API versions, parameter bindings) is
      // optional on the route and stays optional on the wire — rows without
      // it keep their old shape byte-for-byte.
      if (r.projectId) row.projectId = r.projectId;
      if (r.middleware?.length) row.middleware = r.middleware;
      if (r.auth) row.auth = r.auth;
      if (r.versions) row.versions = r.versions;
      if (r.deprecatedVersions) row.deprecatedVersions = r.deprecatedVersions;
      if (r.params) row.params = r.params;
      if (r.requestSchema) row.requestSchema = r.requestSchema;
      if (r.webhook) row.webhook = r.webhook;
      if (r.consumed) row.consumed = true;
      if (r.internal) row.internal = true;
      const fed = feeds.get(`${r.filePath}:${r.line}`);
      if (fed) Object.assign(row, fed);
      return row;
    }),
    /** Outbound HTTP calls — surfaced alongside routes in the Routes tab, each with the route it reaches. */
    apiCalls: withRoutes(summary),
    apiCallsLinked: true,
    ...(s.apiRouteLinkStats ? { routeGaps: routeGapsOf(s.apiRouteLinkStats) } : {}),
    ...(s.contractFindings?.length ? { contractFindings: s.contractFindings } : {}),
    projectDependencies: s.projectDependencies ?? [],
    componentGraph: Object.entries(summary.componentGraph ?? {}).map(([f, deps]) => [
      ref(f),
      deps.map(ref),
    ]),
    fileLayerMap: summary.fileLayerMap ?? {},
    generatedRoots: summary.generatedRoots ?? [],
    unusedFiles: summary.unusedFiles ?? [],
    deadCode: summary.deadCode ?? null,
    ...(summary.communityNames ? { communityNames: summary.communityNames } : {}),
    // The viewer counts cycles as the health score does: without these.
    ...(summary.typeOnlyEdges ? { typeOnlyEdges: summary.typeOnlyEdges } : {}),
    ...(summary.dynamicImportEdges ? { dynamicImportEdges: summary.dynamicImportEdges } : {}),
    ...(summary.loadSafeEdges ? { loadSafeEdges: summary.loadSafeEdges } : {}),
    ...(summary.lateReadEdges ? { lateReadEdges: summary.lateReadEdges } : {}),
    healthScore: summary.healthScore ?? null,
    patterns: summary.patterns ?? [],
    securityIssues: summary.securityIssues ?? [],
    complexity: (summary.complexity ?? []).map((c) => encodeComplexity(c, ref, sym)),
    suggestions: summary.suggestions ?? [],
    duplicates: summary.duplicates ?? [],
    layerViolations: summary.layerViolations ?? [],
    blastRadius: (summary.blastRadius ?? []).map((b) => encodeBlastRow(b, ref)),
    fileChurn: (summary.fileChurn ?? []).map((c) => ({ ...c, file: ref(c.file) })),
    hotspots: (summary.hotspots ?? []).map((h) => ({ ...h, file: ref(h.file) })),
    ...(summary.provenance?.signals?.gitHistory === "disabled"
      ? { gitHistorySkipped: "git history was turned off for this analysis" }
      : summary.provenance?.signals?.gitHistory === "skipped"
        ? { gitHistorySkipped: summary.provenance.signals.gitSkipReason ?? "git history was not available" }
        : {}),
    godNodes: summary.godNodes ?? [],
    surprisingConnections: summary.surprisingConnections ?? [],
    suggestedQuestions: summary.suggestedQuestions ?? [],
    confidenceCounts: summary.confidenceCounts ?? null,
    communities: summary.communities ?? {},
    cohesion: summary.cohesion ?? {},
    skippedSensitive: summary.skippedSensitive ?? [],
    classGraph: encodeClassGraph(summary.classGraph ?? null, ref),
    dataAccessGraph: summary.dataAccessGraph ?? null,
    entityGraph: s.entityGraph ?? null,
    symbolDataAccess: s.symbolDataAccess ?? [],
    // Transitive data-access reach + source→sink flows (dataflow-lite). Stored
    // verbatim like symbolDataAccess; the viewer consumes them in a follow-up.
    symbolReach: s.symbolReach ?? [],
    // Parameter and return types of traced functions (the Traces diagram's in/out boxes); plain paths.
    ...(s.symbolSignatures?.length ? { symbolSignatures: s.symbolSignatures } : {}),
    ...(s.systemCalls?.length ? { systemCalls: s.systemCalls } : {}),
    dataFlows: s.dataFlows ?? [],
    migrations: s.migrations ?? [],
    externalPackages: s.externalPackages ?? [],
    deployment: s.deployment ?? null,
    // Placed last: the object literal evaluates top-to-bottom, so every sym()
    // call above has already populated the table by the time this reads it.
    wireStrings,
    deferredFields: [...DEFERRED_FIELDS],
  };
}

/**
 * The api-call rows with the route each one reaches, as the linker decided it.
 * A link names its call by file + line (+ the URL that matched, for a call
 * whose builder has alternatives), so that is the join. Plain paths: the rows
 * are few next to symbolLinks and the Routes tab reads them as they are.
 */
function withRoutes(summary: ProjectAnalysis): PayloadApiCall[] {
  const byLine = new Map<string, ApiRouteLink[]>();
  for (const l of summary.apiRouteLinks ?? []) {
    const key = `${l.source}\u0000${l.sourceLine}`;
    (byLine.get(key) ?? byLine.set(key, []).get(key)!).push(l);
  }
  return (summary.apiCalls ?? []).map((c) => {
    const row: PayloadApiCall = { name: c.name, target: c.target, filePath: c.filePath, line: c.line };
    // Only what the Routes tab reads of an external origin: the host, and the service it belongs to.
    if (c.origin?.external && c.origin.host) row.origin = { host: c.origin.host, external: true, ...(c.origin.service ? { service: c.origin.service } : {}) };
    const here = byLine.get(`${c.filePath}\u0000${c.line}`) ?? [];
    const urls = [c.target, ...(c.targetAlternatives ?? [])];
    const link = here.find((l) => urls.includes(l.url)) ?? (here.length === 1 ? here[0] : undefined);
    if (link) {
      const route: NonNullable<PayloadApiCall["route"]> = {
        method: link.method,
        path: link.routePath,
        file: link.target,
        line: link.targetLine,
        confidence: link.confidence,
      };
      if (link.handler) route.handler = link.handler;
      if (link.targetProject) route.project = link.targetProject;
      if (link.matchedVia) route.via = link.matchedVia;
      row.route = route;
    }
    return row;
  });
}

/**
 * Load a project summary from an analysis directory and merge any separately
 * written LSP enhancement delta onto it. Returns the fully denormalized,
 * LSP-merged ProjectAnalysis — the same object the report renderer used to
 * assemble inline. Shared by the standalone HTML report and the server's
 * report-data endpoint so both render identical data.
 */
export async function loadReportSummary(dir: string): Promise<ProjectAnalysis> {
  const abs = resolve(dir);
  const raw = await readFile(join(abs, "project-summary.json"), "utf-8");
  // denormalizeProject no-ops on old-format (pre-registry) artifacts.
  const summary = denormalizeProject(parseJson(raw));
  // The folders a manifest made test code, for every `isTestFile` over this summary; a summary without the field
  // clears what an earlier load in this process set.
  setProjectTestDirectories(summary.testDirectories ?? []);

  // If an LSP enhancement delta was written separately (by `lsp-update`),
  // merge its fields onto the base summary before rendering.
  try {
    const lspRaw = await readFile(join(abs, "lsp-enhancement.json"), "utf-8");
    const lsp = parseJson(lspRaw) as {
      symbolLinks?: unknown[];
      componentGraph?: Record<string, string[]>;
      linkGraph?: unknown[];
      blastRadius?: unknown[];
      lspStats?: unknown;
      enhancedAt?: string;
      added?: { links: ProjectAnalysis["symbolLinks"]; files: Record<string, string> };
    };

    // Age guard. `analyze` neither refreshes nor removes the delta, so a plain
    // re-run leaves an older `lsp-enhancement.json` beside a newer summary —
    // and merging it by mere presence silently replaced the fresh symbolLinks,
    // componentGraph, linkGraph and blastRadius with graphs describing code
    // that has since changed. `analyze --html` renders through this function,
    // so the stale graph even reached the report.html that run had just
    // written. Report the delta instead of applying it; `lsp-update` restores it.
    const enhancedAt = Date.parse(lsp.enhancedAt ?? "");
    const analyzedAt = Date.parse(summary.analyzedAt ?? "");
    if (Number.isFinite(enhancedAt) && Number.isFinite(analyzedAt) && enhancedAt < analyzedAt) {
      // What survives the re-analysis: the links layer 2 added between files
      // whose contents still hash the same. The graphs derived from them are
      // left to the next `lsp-update`; the links themselves are what callers,
      // traces and the editor read.
      let carried = 0;
      const manifest = lsp.added ? await loadManifestRaw(abs) : null;
      if (lsp.added && manifest) {
        const same = (f: string) => !!lsp.added!.files[f] && manifest.entries[f]?.sha256 === lsp.added!.files[f];
        const key = (l: ProjectAnalysis["symbolLinks"][number]) => `${l.sourceFile}\0${l.sourceLine}\0${l.callName}\0${l.targetFile}\0${l.targetSymbol}`;
        const have = new Set(summary.symbolLinks.map(key));
        for (const l of lsp.added.links) {
          // One malformed record is skipped; it never costs the others.
          if (!l || typeof l !== "object" || !same(l.sourceFile) || !same(l.targetFile) || have.has(key(l))) continue;
          summary.symbolLinks.push(l);
          have.add(key(l));
          carried++;
        }
      }
      summary.lspStats = {
        ...((lsp.lspStats as ProjectAnalysis["lspStats"]) ?? {
          serversUsed: [],
          lspResolvedCount: 0,
          referenceLinksCount: 0,
          enhancementTimeMs: 0,
        }),
        enhancedAt: lsp.enhancedAt,
        stale: true,
        ...(carried ? { carried } : {}),
      };
      return summary;
    }

    if (lsp.symbolLinks) summary.symbolLinks = lsp.symbolLinks as ProjectAnalysis["symbolLinks"];
    if (lsp.componentGraph) summary.componentGraph = lsp.componentGraph;
    if (lsp.linkGraph) summary.linkGraph = lsp.linkGraph as ProjectAnalysis["linkGraph"];
    if (lsp.blastRadius) {
      // LSP enhancement replaces blastRadius wholesale, but it doesn't know
      // about the fields only the base run computes: type usages, cross-tier
      // reach (traceImpact), tests and untested dependents. Carry them over
      // from the base row of the same filePath so the Data Models view and
      // cross-tier reach don't go blank whenever an LSP run is present.
      // contextBurden is carried over only when the LSP row lacks it (an
      // enhancement written before the field existed): a fresh LSP run
      // recomputes it over the enriched graph, which is the better number.
      const baseBlast = (summary.blastRadius ?? []) as BlastRadiusInfo[];
      const baseByFile = new Map(baseBlast.map((b) => [b.filePath, b]));
      const lspBlast = (lsp.blastRadius as (BlastRadiusInfo | null)[]).filter(
        (b): b is BlastRadiusInfo => !!b && typeof b === "object" && typeof b.filePath === "string",
      );
      const lspFiles = new Set<string>();
      for (const info of lspBlast) {
        lspFiles.add(info.filePath);
        const base = baseByFile.get(info.filePath);
        if (!base) continue;
        if (base.typeUsages && base.typeUsages.length > 0) info.typeUsages = base.typeUsages;
        if (base.traceImpact) info.traceImpact = base.traceImpact;
        // An LSP delta written before `kind` existed: the base run knows which rows are infra; the delta's rating and verdict give way.
        if (base.kind === "infra" && !info.kind) { info.kind = "infra"; info.changeRisk = "safe"; info.level = "low"; delete info.verdict; }
        if (base.contextBurden && !info.contextBurden) info.contextBurden = base.contextBurden;
        if (base.tests) info.tests = base.tests;
        if (base.untestedDependents !== undefined) info.untestedDependents = base.untestedDependents;
      }
      // Synthetic zero-scored entries (cross-tier reach without import-graph
      // presence) exist only in the base blast — carry them over too.
      for (const info of baseBlast) {
        if (info.traceImpact && !lspFiles.has(info.filePath)) lspBlast.push(info);
      }
      summary.blastRadius = lspBlast;
    }
    if (lsp.lspStats) {
      summary.lspStats = { ...(lsp.lspStats as LspStats), ...(lsp.enhancedAt ? { enhancedAt: lsp.enhancedAt } : {}) };
    }
  } catch {
    // No lsp-enhancement.json — base summary stands alone.
  }

  return summary;
}

/**
 * Convenience: load a summary from disk and build its report payload in one
 * step. This is what the server's report-data endpoint calls.
 */
export async function loadReportPayload(dir: string): Promise<ReportPayload> {
  return buildReportPayload(await loadReportSummary(dir));
}

/** The viewer's route-gap lists from the linker's stats (see `ReportPayload.routeGaps`). */
function routeGapsOf(stats: any): NonNullable<ReportPayload["routeGaps"]> {
  const refused = stats.refused ?? {};
  return {
    misses: stats.misses ?? [],
    missedCount: (stats.unmatched ?? 0) + (refused.methodMismatch ?? 0) + (refused.originMismatch ?? 0) + (refused.ambiguousSuffix ?? 0),
    uncalled: stats.uncalled ?? [],
    uncalledCount: stats.uncalledCount ?? (stats.uncalled?.length ?? 0),
  };
}

/** A route row's client-side parameter sources (`paramOrigins`), as the Routes tab shows them. */
interface ParamFeeds {
  /** Each traced value: the route parameter, where it starts (a screen's route or query value, a literal) and the functions it passes. */
  paramFeeds?: Array<{ param: string; kind: string; name?: string; value?: string; screen?: string; routePath?: string; inRoutePath?: boolean; file: string; line: number; via?: string[] }>;
  /** Per route parameter: callers that hand the value on through code the analysis does not follow. */
  paramUntraced?: Record<string, number>;
}

const PARAM_FEEDS_CAP = 20;

function paramFeedsByRoute(rows: readonly any[] | undefined): Map<string, ParamFeeds> {
  const out = new Map<string, ParamFeeds>();
  for (const row of rows ?? []) {
    if (!row.route) continue;
    const key = `${row.route.file}:${row.route.line}`;
    const feeds = out.get(key) ?? out.set(key, {}).get(key)!;
    const o = row.origin;
    if (o.kind === "unknown") {
      (feeds.paramUntraced ??= {})[row.route.param] = (ownValue(feeds.paramUntraced, row.route.param) ?? 0) + 1;
      continue;
    }
    const list = (feeds.paramFeeds ??= []);
    if (list.length >= PARAM_FEEDS_CAP || list.some((f) => f.param === row.route.param && f.kind === o.kind && f.file === o.file && f.line === o.line && (f.name ?? f.value) === (o.name ?? o.value))) continue;
    const via = (row.hops ?? []).map((h: any) => h.symbol);
    list.push({
      param: row.route.param,
      kind: o.kind,
      ...(o.name !== undefined ? { name: o.name } : {}),
      ...(o.value !== undefined ? { value: o.value } : {}),
      ...(o.screen ? { screen: o.screen } : {}),
      ...(o.routePath ? { routePath: o.routePath } : {}),
      ...(o.inRoutePath !== undefined ? { inRoutePath: o.inRoutePath } : {}),
      file: o.file,
      line: o.line,
      ...(via.length ? { via } : {}),
    });
  }
  return out;
}
