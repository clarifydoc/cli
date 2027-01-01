/**
 * Element registry codec — normalizes/denormalizes the on-disk JSON artifacts.
 *
 * The codebase is a property graph whose nodes (code elements and files) are
 * inlined into every edge. This codec lifts those nodes into two registries so a
 * node is spelled exactly once and references point at an index:
 *
 *   1. `elements` registry — symbol-level nodes (file + symbol + kind + line),
 *      keyed by a deterministic `file::symbol` id. Used by the symbol/graph
 *      structures: symbolLinks, complexity, classGraph, entityGraph, blastRadius,
 *      dataAccessGraph.
 *   2. `files` registry — the top-level `files[]` array IS the file registry; a
 *      file's `page_id` is its index in it. Every remaining section that used to
 *      repeat a raw project-relative path (componentGraph, linkGraph, routeMap,
 *      communities, godNodes, fileProjects/fileLayerMap keys, the analysis
 *      lists, …) stores that integer page_id instead. See `rewritePageRefs`.
 *
 * CORE PRINCIPLE: the codec lives strictly at the disk I/O boundary. Every
 * in-memory shape (`FileAnalysis` / `ProjectAnalysis`) that the extractors,
 * analyzer, and renderer operate on is unchanged. We `normalize…()` just before
 * serializing and `denormalize…()` just after parsing, so the rest of the
 * pipeline never sees the registry form.
 *
 * `denormalize…` is format-detecting on two axes: `isNormalized` (presence of
 * `schemaVersion`) gates the whole transform so pre-codec artifacts pass through
 * untouched, and the page layer is per-value shape-detecting (a `number` is a
 * page_id, a `string` is a legacy raw path) so artifacts written before page
 * encoding existed — or by a rolled-back writer — still load.
 */

import type {
  ApiRouteLink,
  UsageSite,
  ArchLayer,
  BlastRadiusInfo,
  BlastSymbolUsage,
  ClassGraphNode,
  ComponentLaunch,
  Confidence,
  DataAccessEdge,
  DataAccessEdgeCall,
  DataAccessNode,
  DataSourceInfo,
  DuplicateGroup,
  EntityGraphColumn,
  EntityGraphEdge,
  EntityGraphNode,
  EntityModelRef,
  EventInfo,
  FileAnalysis,
  InteractiveElementInfo,
  LayerViolation,
  LinkInfo,
  MigrationInfo,
  PatternInfo,
  ProjectAnalysis,
  RiskVerdict,
  RouteInfo,
  ScreenInfo,
  SecurityIssue,
  SubComponentInfo,
  Suggestion,
  SymbolDataAccess,
  DeadCodeReport,
  UnreachableFile,
  UnusedExport,
  SymbolLink,
  SymbolLinkRelation,
  SymbolLinkStrategy,
  TraceImpactInfo,
  ContextBurden,
  DataFlowPath,
  FileChurnInfo,
  FlowHop,
  HotspotInfo,
  ReachedEffect,
  RefactorPressureInfo,
  ResponsibilityProfile,
  SignatureModel,
  SignatureType,
  SymbolReachSummary,
  SymbolSignature,
  SystemCallUse,
  TypeReference,
  TypeUsageByFile,
  TypeUsageKind,
  TypeUsageSummary,
} from "../types/analysis.js";

/**
 * On-disk format version. Present only on normalized artifacts.
 *   1 — `elements` registry only (file references still raw path strings).
 *   2 — adds the `files[]` page_id layer (file references are integer page_ids).
 * Bumped for documentation/provenance; readers shape-detect rather than gate on
 * this value (see the page layer note in the file header).
 */
export const SCHEMA_VERSION = 2;

/** A deterministic, readable element id — `"<relPath>::<symbol>"`, or `"::<name>"` for externals. */
export type ElementId = string;

/**
 * One entry in the `elements` registry (an array; references are integer
 * indices into it). The `id` is a readable `file::symbol` label kept for
 * debugging and as the cross-view key. `file`/`symbol` are recovered from `id`
 * by `splitElementId` (split on the FIRST `::`, which is safe because relative
 * file paths never contain `::` while symbols may, e.g. Perl `A::B::c`).
 */
export interface ElementInfo {
  /** Readable `file::symbol` label; `::name` for externals. */
  id: ElementId;
  /** class | interface | method | function | field | enum | file | datastore | …
   *  Omitted when the contributing reference carries no kind (e.g. a symbolLink
   *  target only knows its declaration line). */
  kind?: string;
  /** Declaration line (1-based). Omitted for use-sites / synthetic nodes. */
  line?: number;
  endLine?: number;
  /** Heuristic interface-vs-class flag, carried for graph nodes that need it. */
  isInterface?: boolean;
  /** True when the element is referenced but never declared in the project. */
  isExternal?: boolean;
}

/** The metadata a caller contributes when interning an element (identity aside). */
export type ElementMeta = Omit<ElementInfo, "id">;

/**
 * A symbolLink in normalized form. References are integer indices into
 * `elements`. The target is a declaration (its line lives once in the registry);
 * the source is a use-site, so its (varying) call line stays inline as `fromLine`.
 * Per-edge properties (`callName`, `resolvedBy`, `confidence`) stay inline.
 */
export interface NormSymbolLink {
  /** Source use-site element index. */
  from: number;
  /** Call line of the source use-site (varies per link). */
  fromLine: number;
  /** Target declaration element index. */
  to: number;
  callName: string;
  resolvedBy?: "text" | "lsp";
  confidence?: Confidence;
  /** Which resolution strategy produced the link — see `SymbolLinkStrategy`. */
  strategy?: SymbolLinkStrategy;
  /** What kind of edge it is — see `SymbolLinkRelation`. */
  relation?: SymbolLinkRelation;
  /**
   * `SymbolLink.viaUsage`: each binding site as [file element index, line], followed by the `through` sites of a
   * drilled handler as more [file, line] pairs, nearest first.
   */
  viaUsage?: Array<[file: number, line: number, ...through: number[]]>;
  /** `SymbolLink.overloadsFit`. */
  overloadsFit?: number;
  /** `SymbolLink.callColumns`. */
  callColumns?: number[];
  /** `SymbolLink.viaMacro`. */
  viaMacro?: string;
  /** `SymbolLink.decorator`. */
  decorator?: string;
  /** `SymbolLink.jump`. */
  jump?: true;
  /** `SymbolLink.navigational`: a trace-only edge (interface fan-out, C++ header ↔ definition), no dependency. */
  navigational?: true;
  /** `SymbolLink.ownInstance`. */
  ownInstance?: true;
}

/** Normalized FileComplexityInfo — filePath → file element; each function → a function element. */
export interface NormComplexityFn {
  /** Function-declaration element index (carries line/endLine). */
  fn: number;
  complexity: number;
  /** Cognitive metrics — present only for rows written by extractor ≥ 1.49. */
  cognitive?: number;
  nestingDepth?: number;
  paramCount?: number;
}
/** Normalized FileComplexityInfo — the file is an element index, each function a `NormComplexityFn`; totals stay inline. */
export interface NormFileComplexity {
  /** File element index (kind "file"). */
  file: number;
  totalComplexity: number;
  maxComplexity: number;
  averageComplexity: number;
  totalCognitive?: number;
  maxCognitive?: number;
  maxNestingDepth?: number;
  functions: NormComplexityFn[];
}

/** Normalized ClassGraphNode — identity → element index; flags/counts stay inline. */
export interface NormClassGraphNode {
  /** Element index. A file-node has an empty-symbol element (`<path>::`). */
  el: number;
  /** The label, where it is not the id's symbol: a nested class's id is its owner path (`Left.Builder`), its name `Builder`. */
  name?: string;
  isEntity?: boolean;
  orm?: string | null;
  inboundCount: number;
  outboundCount: number;
}
/** Normalized ClassGraphEdge — endpoints are indices into `NormClassGraph.nodes`, counts stay inline. */
export interface NormClassGraphEdge {
  source: number;
  target: number;
  byKind: Partial<Record<string, number>>;
  total: number;
  category: "inheritance" | "data" | "function";
}
/** Normalized ClassGraph: nodes carry element indices, edges carry node indices. */
export interface NormClassGraph {
  nodes: NormClassGraphNode[];
  edges: NormClassGraphEdge[];
}

/** Normalized EntityModelRef — id → element index; isInterface/kinds/count stay inline. */
export interface NormEntityModelRef {
  ref: number;
  /** The label, where it is not the id's symbol (a nested class: the id is its owner path). */
  name?: string;
  isInterface: boolean;
  kinds: TypeUsageKind[];
  count: number;
}
/** Normalized EntityGraphNode — identity (id, kind, line) → element; everything else inline verbatim. */
export interface NormEntityGraphNode {
  /** The label, where it is not the id's symbol (a nested entity: the id is its owner path). */
  name?: string;
  /** The physical table (EntityGraphNode.table). */
  table?: string;
  ref: number;
  orm: string | null;
  /** EntityGraphNode.origin — present only on a schema an API contract declares. */
  origin?: "contract" | "deployed";
  columns: EntityGraphColumn[];
  referencingModels?: NormEntityModelRef[];
}
/** Normalized EntityGraphEdge — endpoints → element indices; props inline (tri-state preserved). */
export interface NormEntityGraphEdge {
  source: number;
  target: number;
  sourceCardinality: "one" | "many";
  targetCardinality: "one" | "many";
  fields: string[];
  foreignKey?: string | null;
  joinTable?: string | null;
  orm?: string | null;
  confidence?: Confidence;
  selfRef?: boolean;
}
/** Normalized EntityGraph: every node and edge endpoint is an element index. */
export interface NormEntityGraph {
  nodes: NormEntityGraphNode[];
  edges: NormEntityGraphEdge[];
}

// ── blastRadius ──
/** A caller use-site: file element index + the (varying) call line. */
export interface NormCaller {
  ref: number;
  line: number;
}
/** Normalized BlastSymbolUsage — the symbol name stays inline, each caller is a file element index plus its line. */
export interface NormBlastSymbolUsage {
  name: string;
  usedByCount: number;
  callers: NormCaller[];
}
/** A type use-site within a file; `file` is the parent's element so it's omitted here. */
export interface NormSite {
  symbol: string;
  line: number;
  kind: TypeUsageKind;
}
/** Normalized TypeUsageByFile — the file is an element index; its use-sites omit the file they are in. */
export interface NormTypeUsageByFile {
  file: number;
  count: number;
  byKind: Partial<Record<TypeUsageKind, number>>;
  sites: NormSite[];
}
/** Normalized TypeUsageSummary — the type is an element index; `usedByFiles` is derived on denormalize. */
export interface NormTypeUsageSummary {
  /** Type-declaration element index (carries definedAt line + isInterface). */
  type: number;
  usageByKind: Partial<Record<TypeUsageKind, number>>;
  totalUsages: number;
  // usedByFiles is DERIVED on denormalize (sorted unique usagesByFile paths minus the defining file).
  usagesByFile: NormTypeUsageByFile[];
  impactScore: number;
  level: "critical" | "high" | "medium" | "low";
  changeRisk: "safe" | "moderate" | "dangerous";
}
/**
 * Normalized BlastRadiusInfo — every file path is an element index; the
 * cross-tier and verdict sub-objects are carried verbatim (see their fields).
 */
export interface NormBlastRadiusInfo {
  /** Subject file element index. */
  file: number;
  directDependents: number;
  transitiveDependents: number;
  impactScore: number;
  centrality: number;
  level: "critical" | "high" | "medium" | "low";
  changeRisk: "safe" | "moderate" | "dangerous";
  maxDepth: number;
  affectedFiles: number[];
  transitiveFiles: number[];
  dependsOn: number[];
  exportedSymbols: NormBlastSymbolUsage[];
  typeUsages?: NormTypeUsageSummary[];
  /** Cross-tier reach — carried VERBATIM (paths stay strings): the lists are
   *  hard-capped, so interning would save nothing, and screens/routes are
   *  mostly non-path data (names, HTTP methods, route paths) anyway. */
  traceImpact?: TraceImpactInfo;
  /** Two-hop neighbourhood size — plain numbers, carried verbatim. */
  contextBurden?: ContextBurden;
  /** `"infra"` on a row of a file the analysis does not read as code. */
  kind?: "infra";
  /** Risk verdict — carried VERBATIM. `behaviourAtRisk` holds names, never
   *  paths, precisely so there is nothing here to intern. */
  verdict?: RiskVerdict;
  /** Tests reaching the file — the sample's `file` is an element index. */
  tests?: { reaching: number; sample: { file: number; symbol: string; depth: number }[] };
  /** Listed dependents no test reaches — a plain number. */
  untestedDependents?: number;
}

// ── dataAccessGraph ──
/** Element index + the node's (non-derivable) aggregate call-weight counts. */
export interface NormDataAccessNode {
  el: number;
  /** Queue nodes only: what the id cannot give back (the address with its `::`, the broker, an unresolved destination's reason and site). */
  name?: string;
  broker?: string;
  reason?: string;
  contract?: true;
  unimplemented?: true;
  contractFiles?: string[];
  filePath?: string;
  inboundCount: number;
  outboundCount: number;
}
/** Normalized DataAccessEdge — endpoints are indices into `NormDataAccessGraph.nodes`. */
export interface NormDataAccessEdge {
  source: number;
  target: number;
  /** Call sites — verbatim (name/line/entity); `total` is stored, NOT calls.length. */
  calls: DataAccessEdgeCall[];
  total: number;
}
/** Normalized DataAccessGraph: nodes carry element indices, edges carry node indices. */
export interface NormDataAccessGraph {
  nodes: NormDataAccessNode[];
  edges: NormDataAccessEdge[];
}

// ── page layer ──
/** A reference into the top-level `files[]` registry: `files[pageId]` is the path. */
export type PageId = number;
/** A file reference as `rewritePageRefs` leaves it: the page id, or the path where `files[]` does not list it (a data file a source includes). */
export type PageRef = PageId | string;

type ApiCallEntry = DataSourceInfo & { filePath: string };
type InteractiveEntry = InteractiveElementInfo & { filePath: string };
type EventEntry = EventInfo & { filePath: string };
type ComponentUsageEntry = SubComponentInfo & { filePath: string };
type SurprisingConnection = NonNullable<ProjectAnalysis["surprisingConnections"]>[number];

/** Page-id variants — each replaces a project-relative path with a {@link PageRef}. */
type NormLinkInfo = Omit<LinkInfo, "source" | "target"> & { source: PageRef; target: PageRef };
type NormSurprisingConnection = Omit<SurprisingConnection, "source" | "target"> & { source: PageRef; target: PageRef };
type NormRouteInfo = Omit<ProjectAnalysis["routeMap"][number], "filePath"> & { filePath: PageRef };
type NormApiRouteLink = Omit<ApiRouteLink, "source" | "target"> & { source: PageRef; target: PageRef };
type NormApiCall = Omit<ApiCallEntry, "filePath"> & { filePath: PageRef };
type NormInteractiveElement = Omit<InteractiveEntry, "filePath"> & { filePath: PageRef };
type NormEventEntry = Omit<EventEntry, "filePath"> & { filePath: PageRef };
type NormComponentUsage = Omit<ComponentUsageEntry, "filePath"> & { filePath: PageRef };
type NormScreenInfo = Omit<ScreenInfo, "filePath"> & { filePath: PageRef };
type NormComponentLaunch = Omit<ComponentLaunch, "sourceFile" | "targetFile"> & { sourceFile: PageRef; targetFile: PageRef };
type NormPatternInfo = Omit<PatternInfo, "filePath"> & { filePath: PageRef };
type NormSecurityIssue = Omit<SecurityIssue, "filePath"> & { filePath: PageRef };
type NormSuggestion = Omit<Suggestion, "filePath"> & { filePath?: PageRef };
type NormDuplicateGroup = Omit<DuplicateGroup, "occurrences"> & {
  occurrences: { filePath: PageRef; line: number; similarity: number }[];
};
type NormLayerViolation = Omit<LayerViolation, "sourceFile" | "targetFile"> & { sourceFile: PageRef; targetFile: PageRef };
type NormMigrationInfo = Omit<MigrationInfo, "filePath"> & { filePath: PageRef };
type NormSymbolDataAccess = Omit<SymbolDataAccess, "file"> & { file: PageRef };
type NormFileChurnInfo = Omit<FileChurnInfo, "file"> & { file: PageRef };
type NormHotspotInfo = Omit<HotspotInfo, "file"> & { file: PageRef };
type NormResponsibilityProfile = Omit<ResponsibilityProfile, "filePath"> & { filePath: PageRef };
type NormRefactorPressureInfo = Omit<RefactorPressureInfo, "filePath"> & { filePath: PageRef };
type NormReachedEffect = Omit<ReachedEffect, "originFile"> & { originFile: PageRef };
type NormSymbolReachSummary = Omit<SymbolReachSummary, "file" | "effects"> & { file: PageRef; effects: NormReachedEffect[] };
type NormSignatureModel = Omit<SignatureModel, "file"> & { file: PageRef };
type NormSignatureType = Omit<SignatureType, "models"> & { models?: NormSignatureModel[] };
type NormSystemCallUse = Omit<SystemCallUse, "file"> & { file: PageRef };
type NormSymbolSignature = Omit<SymbolSignature, "file" | "params" | "returns"> & {
  file: PageRef;
  params: NormSignatureType[];
  returns?: NormSignatureType;
};
type NormFlowHop = Omit<FlowHop, "file"> & { file: PageRef };
type NormDataFlowPath = Omit<DataFlowPath, "entryFile" | "via"> & { entryFile: PageRef; via?: NormFlowHop[] };
type NormDeadCodeReport = Omit<DeadCodeReport, "files" | "exports"> & {
  files: Array<Omit<UnreachableFile, "filePath"> & { filePath: PageRef }>;
  exports: Array<Omit<UnusedExport, "filePath"> & { filePath: PageRef }>;
};

/**
 * Elements-normalized but BEFORE the page-id layer (internal intermediate). The
 * symbol/graph structures already carry element indices; file references are
 * still raw path strings here. `rewritePageRefs` turns this into the final form.
 */
type ElementNormalizedProject = Omit<
  ProjectAnalysis,
  "symbolLinks" | "complexity" | "classGraph" | "entityGraph" | "blastRadius" | "dataAccessGraph"
> & {
  schemaVersion: number;
  elements: ElementInfo[];
  symbolLinks: NormSymbolLink[];
  complexity?: NormFileComplexity[];
  classGraph?: NormClassGraph;
  entityGraph?: NormEntityGraph;
  blastRadius?: NormBlastRadiusInfo[];
  dataAccessGraph?: NormDataAccessGraph;
};

/**
 * Final normalized aggregate artifact. Symbol/graph fields carry `elements`
 * indices; all remaining file references carry `files[]` page_ids. `fileProjects`
 * / `fileLayerMap` keep their `Record<string, …>` type — the keys are now
 * page_id strings (e.g. `"5"`) rather than paths, but the TypeScript shape is
 * identical, so no override is needed.
 */
export type NormalizedProjectAnalysis = Omit<
  ElementNormalizedProject,
  | "componentGraph" | "linkGraph" | "communities" | "godNodes" | "surprisingConnections"
  | "routeMap" | "apiCalls" | "apiRouteLinks" | "interactiveElements" | "events" | "componentUsage" | "screens"
  | "componentLaunches" | "patterns" | "securityIssues" | "suggestions" | "duplicates"
  | "layerViolations" | "migrations" | "symbolDataAccess" | "unusedFiles" | "deadCode"
  | "fileChurn" | "hotspots" | "responsibilityProfiles" | "refactorPressure" | "symbolReach" | "symbolSignatures" | "systemCalls" | "dataFlows"
> & {
  componentGraph: Record<string, PageRef[]>;
  linkGraph: NormLinkInfo[];
  communities?: Record<string, PageRef[]>;
  godNodes?: { file: PageRef; degree: number }[];
  surprisingConnections?: NormSurprisingConnection[];
  routeMap: NormRouteInfo[];
  apiCalls: NormApiCall[];
  apiRouteLinks?: NormApiRouteLink[];
  interactiveElements: NormInteractiveElement[];
  events: NormEventEntry[];
  componentUsage?: NormComponentUsage[];
  screens: NormScreenInfo[];
  componentLaunches?: NormComponentLaunch[];
  patterns?: NormPatternInfo[];
  securityIssues?: NormSecurityIssue[];
  suggestions?: NormSuggestion[];
  duplicates?: NormDuplicateGroup[];
  layerViolations?: NormLayerViolation[];
  migrations?: NormMigrationInfo[];
  symbolDataAccess?: NormSymbolDataAccess[];
  fileChurn?: NormFileChurnInfo[];
  hotspots?: NormHotspotInfo[];
  responsibilityProfiles?: NormResponsibilityProfile[];
  refactorPressure?: NormRefactorPressureInfo[];
  symbolReach?: NormSymbolReachSummary[];
  symbolSignatures?: NormSymbolSignature[];
  systemCalls?: NormSystemCallUse[];
  dataFlows?: NormDataFlowPath[];
  unusedFiles?: PageRef[];
  deadCode?: NormDeadCodeReport;
};

/** Normalized per-file artifact. See `NormalizedProjectAnalysis`. */
export type NormalizedFileAnalysis = FileAnalysis & {
  schemaVersion: number;
  elements?: ElementInfo[];
};

const META_FIELDS: (keyof ElementMeta)[] = ["kind", "line", "endLine", "isInterface", "isExternal"];

/** Build a readable element id from a file path + symbol. */
export function elementId(file: string, symbol: string): ElementId {
  return file ? `${file}::${symbol}` : `::${symbol}`;
}

/** Element id for an external (undeclared) type — no owning file. */
export function externalElementId(name: string): ElementId {
  return `::${name}`;
}

/**
 * Recover `[file, symbol]` from an element id by splitting on the FIRST `::`.
 * Safe even when the symbol itself contains `::` (Perl/C++), because relative
 * file paths never contain `::`. Inverse of `elementId`.
 */
export function splitElementId(id: ElementId): [file: string, symbol: string] {
  const idx = id.indexOf("::");
  if (idx === -1) return [id, ""];
  return [id.slice(0, idx), id.slice(idx + 2)];
}

/**
 * Accumulates the element registry (an array) while normalizing. `intern`
 * returns the integer index for an element, deduping by `(id, line)`: every
 * reference to the same declaration collapses onto one entry. A use-site that
 * knows no line and a declaration that does intern as separate entries (cheap;
 * keeps the transform trivially reversible). Newly-known metadata for an
 * existing `(id, line)` is merged in.
 */
class RegistryBuilder {
  readonly elements: ElementInfo[] = [];
  private readonly byKey = new Map<string, number>();

  intern(file: string, symbol: string, meta: ElementMeta = {}): number {
    const id = elementId(file, symbol);
    const key = `${id} ${meta.line ?? ""}`;
    const hit = this.byKey.get(key);
    if (hit !== undefined) {
      fillMissing(this.elements[hit], meta);
      return hit;
    }
    const idx = this.elements.length;
    this.elements.push({ id, ...meta });
    this.byKey.set(key, idx);
    return idx;
  }

  /**
   * Sort the registry deterministically (by id, then line) for stable diffs and
   * return the sorted array plus an old-index → new-index remap to apply to all
   * references.
   */
  finalize(): { elements: ElementInfo[]; remap: number[] } {
    const order = this.elements.map((_, i) => i).sort((a, b) => {
      const ea = this.elements[a];
      const eb = this.elements[b];
      if (ea.id !== eb.id) return ea.id < eb.id ? -1 : 1;
      return (ea.line ?? -1) - (eb.line ?? -1);
    });
    const remap = new Array<number>(this.elements.length);
    const elements = order.map((oldIdx, newIdx) => {
      remap[oldIdx] = newIdx;
      return this.elements[oldIdx];
    });
    return { elements, remap };
  }
}

/** Copy fields from `meta` that are absent on `target` (last-writer fills gaps). */
function fillMissing(target: ElementInfo, meta: ElementMeta): void {
  for (const f of META_FIELDS) {
    if (target[f] === undefined && meta[f] !== undefined) {
      (target as unknown as Record<string, unknown>)[f] = meta[f];
    }
  }
}

/**
 * True when a parsed artifact is in the normalized (registry) format. Drives the
 * format-detection guard in `denormalize…`: artifacts written before this codec
 * existed carry no `schemaVersion` and must pass through untouched.
 */
export function isNormalized(obj: unknown): boolean {
  return (
    !!obj &&
    typeof obj === "object" &&
    typeof (obj as { schemaVersion?: unknown }).schemaVersion === "number"
  );
}

// ─── Aggregate codec ───────────────────────────────────────────────────────

/** Intern a file-as-node / file reference: empty symbol, `kind:"file"`, id `<path>::`. */
function internFile(reg: RegistryBuilder, filePath: string): number {
  return reg.intern(filePath, "", { kind: "file" });
}
/** Reconstruct a plain file path from a file element (id `<path>::`). */
function fileOf(elements: ElementInfo[], idx: number): string {
  return splitElementId(elements[idx]?.id ?? "")[0];
}

/**
 * Intern a dataAccessGraph node. File nodes share the canonical file element;
 * datastore/entity nodes keep their synthetic id verbatim as the symbol (so the
 * id is NEVER routed through the file-path split), discriminated by `kind`.
 */
function internDataAccessNode(reg: RegistryBuilder, node: DataAccessNode): number {
  if (node.kind === "file") return internFile(reg, node.filePath);
  return reg.intern("", node.id, { kind: node.kind });
}
/** Recover a dataAccess node's original synthetic id string from its element. */
function dataAccessIdOf(elements: ElementInfo[], idx: number): string {
  const el = elements[idx];
  const [file, symbol] = splitElementId(el?.id ?? "");
  return el?.kind === "file" ? `file::${file}` : symbol;
}
/** Intern a dataAccess endpoint by its raw id string (fallback when not found among nodes). */
function internDataAccessIdString(reg: RegistryBuilder, id: string): number {
  if (id.startsWith("file::")) return internFile(reg, id.slice("file::".length));
  if (id.startsWith("db::")) return reg.intern("", id, { kind: "datastore" });
  if (id.startsWith("entity::")) return reg.intern("", id, { kind: "entity" });
  return reg.intern("", id);
}

// ─── Page registry (files[] index) ─────────────────────────────────────────
//
// Only fields holding a CANONICAL project-relative path (a `files[]` member) are
// rewritten. Import specifiers ("../services/auth"), datastore targets, route
// paths, `navigatesTo`, free-text questions, the absolute `projectRoot`,
// sub-project roots, `generatedRoots`, and `skippedSensitive` (skipped → not in
// files[]) are NOT page references and stay verbatim.

function buildPageIndex(files: string[]): Map<string, PageId> {
  const m = new Map<string, PageId>();
  files.forEach((f, i) => m.set(f, i));
  return m;
}

/** Encode a path value → its page_id; a path absent from files[] is kept verbatim. */
function toPage(idx: Map<string, PageId>, path: unknown): PageId | unknown {
  if (typeof path !== "string") return path;
  const p = idx.get(path);
  return p === undefined ? path : p;
}
/** Decode a page_id → its path; a legacy raw-path string passes through unchanged. */
function fromPage(files: string[], ref: unknown): string | unknown {
  return typeof ref === "number" ? files[ref] ?? "" : ref;
}
/** Encode an object KEY (paths → decimal page_id strings; non-paths kept). */
function keyToPage(idx: Map<string, PageId>, key: string): string {
  const p = idx.get(key);
  return p === undefined ? key : String(p);
}
/** Decode an object KEY (decimal page_id string → path; raw paths are never bare integers). */
function keyFromPage(files: string[], key: string): string {
  if (/^\d+$/.test(key)) {
    const i = Number(key);
    if (i < files.length) return files[i];
  }
  return key;
}

/** `{ [key]: value }` when the value is defined, `{}` otherwise — for optional fields in codec copies. */
function optional<K extends string, V>(key: K, value: V | undefined): Partial<Record<K, V>> {
  return value === undefined ? {} : ({ [key]: value } as Record<K, V>);
}

/**
 * Rewrite every page reference in an aggregate artifact, parameterized by the
 * per-value transform `ref` and per-key transform `key`. Used in BOTH directions
 * (encode passes path→id fns, decode passes id→path fns) so the two stay in
 * lockstep on exactly which locations are page references. Returns a fresh object
 * with fresh objects/arrays for every rewritten field — the input (and any shape
 * it shares with the caller's in-memory `ProjectAnalysis`) is never mutated.
 */
/** A signature type's `models[].file` page references, rewritten by `ref`. */
function modelRefs(t: Record<string, unknown>, ref: (v: unknown) => unknown): Record<string, unknown> {
  if (!Array.isArray(t.models)) return t;
  return { ...t, models: (t.models as Record<string, unknown>[]).map((m) => ({ ...m, file: ref(m.file) })) };
}

function rewritePageRefs<T extends object>(
  src: T,
  ref: (v: unknown) => unknown,
  key: (k: string) => string,
): T {
  const o = { ...src } as Record<string, unknown>;

  const arr = (name: string, fn: (e: Record<string, unknown>) => Record<string, unknown>): void => {
    const v = o[name];
    if (Array.isArray(v)) o[name] = v.map(fn);
  };
  // Remap a `Record<path, …>` map's keys; optionally transform its values too.
  const remapKeys = (m: Record<string, unknown>, val?: (v: unknown) => unknown): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(m)) out[key(k)] = val ? val(v) : v;
    return out;
  };
  // Remap an array's `.filePath` (when present), leaving every other field intact.
  const filePathArr = (name: string): void =>
    arr(name, (e) => (e.filePath === undefined ? e : { ...e, filePath: ref(e.filePath) }));

  if (o.fileProjects) o.fileProjects = remapKeys(o.fileProjects as Record<string, unknown>);
  if (o.fileLayerMap) o.fileLayerMap = remapKeys(o.fileLayerMap as Record<string, unknown>);
  if (o.componentGraph) {
    o.componentGraph = remapKeys(o.componentGraph as Record<string, unknown>, (deps) =>
      (deps as unknown[]).map(ref),
    );
  }
  if (o.communities) {
    // Keys are community ids (NOT paths) → keep; values are member paths.
    const c: Record<string, unknown> = {};
    for (const [k, members] of Object.entries(o.communities as Record<string, unknown[]>)) {
      c[k] = members.map(ref);
    }
    o.communities = c;
  }

  arr("linkGraph", (l) => ({ ...l, source: ref(l.source), target: ref(l.target) }));
  arr("apiRouteLinks", (l) => ({ ...l, source: ref(l.source), target: ref(l.target) }));
  arr("surprisingConnections", (s) => ({ ...s, source: ref(s.source), target: ref(s.target) }));
  arr("godNodes", (n) => ({ ...n, file: ref(n.file) }));
  arr("symbolDataAccess", (s) => ({ ...s, file: ref(s.file) }));
  arr("systemCalls", (s) => ({ ...s, file: ref(s.file) }));
  arr("symbolSignatures", (s) => ({
    ...s,
    params: Array.isArray(s.params) ? (s.params as Record<string, unknown>[]).map((t) => modelRefs(t, ref)) : s.params,
    ...optional("returns", s.returns ? modelRefs(s.returns as Record<string, unknown>, ref) : undefined),
    file: ref(s.file),
  }));
  arr("symbolReach", (s) => ({
    ...s,
    file: ref(s.file),
    effects: Array.isArray(s.effects)
      ? (s.effects as Record<string, unknown>[]).map((e) => ({ ...e, originFile: ref(e.originFile) }))
      : s.effects,
  }));
  arr("dataFlows", (f) => ({
    ...f,
    entryFile: ref(f.entryFile),
    ...optional("via", Array.isArray(f.via)
      ? (f.via as Record<string, unknown>[]).map((h) => ({ ...h, file: ref(h.file) }))
      : undefined),
  }));
  arr("fileChurn", (c) => ({ ...c, file: ref(c.file) }));
  arr("hotspots", (h) => ({ ...h, file: ref(h.file) }));
  arr("componentLaunches", (c) => ({ ...c, sourceFile: ref(c.sourceFile), targetFile: ref(c.targetFile) }));
  arr("layerViolations", (v) => ({ ...v, sourceFile: ref(v.sourceFile), targetFile: ref(v.targetFile) }));
  arr("duplicates", (d) => ({
    ...d,
    occurrences: (d.occurrences as Record<string, unknown>[]).map((occ) => ({ ...occ, filePath: ref(occ.filePath) })),
  }));
  for (const name of [
    "routeMap", "apiCalls", "interactiveElements", "events", "componentUsage",
    "screens", "patterns", "securityIssues", "suggestions", "migrations",
    "responsibilityProfiles", "refactorPressure",
  ]) {
    filePathArr(name);
  }
  if (Array.isArray(o.unusedFiles)) o.unusedFiles = o.unusedFiles.map(ref);
  if (o.deadCode && typeof o.deadCode === "object") {
    const d = o.deadCode as Record<string, unknown>;
    const rows = (v: unknown): unknown =>
      Array.isArray(v) ? (v as Record<string, unknown>[]).map((e) => ({ ...e, filePath: ref(e.filePath) })) : v;
    o.deadCode = { ...d, files: rows(d.files), exports: rows(d.exports) };
  }

  return o as T;
}

/**
 * Convert an in-memory `ProjectAnalysis` to its on-disk normalized form.
 * Two passes: intern every endpoint into the shared registry, then `finalize()`
 * (sort + remap), then build each structure with remapped integer indices.
 * Finally `rewritePageRefs` replaces the remaining raw file paths with page_ids.
 */
export function normalizeProject(p: ProjectAnalysis): NormalizedProjectAnalysis {
  const reg = new RegistryBuilder();

  // ── intern pass ──
  const slRaw = (p.symbolLinks ?? []).map((l) => ({
    l,
    // Target is a declaration → its line lives once in the registry. Source is a
    // use-site → interned for identity only; its (varying) call line stays inline.
    to: reg.intern(l.targetFile, l.targetSymbol, { line: l.targetLine }),
    from: reg.intern(l.sourceFile, l.sourceSymbol),
    usage: l.viaUsage?.map((u) => [internFile(reg, u.file), u.line, ...(u.through ?? []).flatMap((t) => [internFile(reg, t.file), t.line])] as [number, number, ...number[]]),
  }));

  const cxRaw = p.complexity?.map((fe) => ({
    fe,
    file: internFile(reg, fe.filePath),
    fns: fe.functions.map((fn) => ({
      fn,
      idx: reg.intern(fe.filePath, fn.functionName, {
        kind: "function",
        line: fn.line,
        endLine: fn.endLine,
      }),
    })),
  }));

  const cgRaw = p.classGraph
    ? {
        nodes: p.classGraph.nodes.map((node) => ({ node, el: internClassNode(reg, node) })),
        edges: p.classGraph.edges,
      }
    : undefined;

  const egRaw = p.entityGraph
    ? (() => {
        const nodeIdx = new Map<string, number>();
        const nodes = p.entityGraph.nodes.map((node) => {
          const [file, name] = splitElementId(node.id);
          const idx = reg.intern(file, name, { kind: node.kind, line: node.line });
          nodeIdx.set(node.id, idx);
          const rms = node.referencingModels?.map((rm) => {
            const [rf, rn] = splitElementId(rm.id);
            return { rm, idx: reg.intern(rf, rn) };
          });
          return { node, idx, rms };
        });
        const edges = p.entityGraph.edges.map((e) => {
          const src = nodeIdx.get(e.source);
          const tgt = nodeIdx.get(e.target);
          const [sf, ss] = splitElementId(e.source);
          const [tf, ts] = splitElementId(e.target);
          return {
            e,
            source: src ?? reg.intern(sf, ss),
            target: tgt ?? reg.intern(tf, ts),
          };
        });
        return { nodes, edges };
      })()
    : undefined;

  const brRaw = p.blastRadius?.map((b) => ({
    b,
    file: internFile(reg, b.filePath),
    affectedFiles: b.affectedFiles.map((f) => internFile(reg, f)),
    transitiveFiles: b.transitiveFiles.map((f) => internFile(reg, f)),
    dependsOn: b.dependsOn.map((f) => internFile(reg, f)),
    exportedSymbols: b.exportedSymbols.map((es) => ({
      es,
      callers: es.callers.map((c) => ({ c, ref: internFile(reg, c.file) })),
    })),
    tests: b.tests?.sample.map((t) => ({ t, file: internFile(reg, t.file) })),
    typeUsages: b.typeUsages?.map((tu) => ({
      tu,
      // Type declaration: defined in this blast entry's filePath; line + isInterface live in the registry.
      type: reg.intern(b.filePath, tu.typeName, { line: tu.definedAt.line, isInterface: tu.definedAt.isInterface }),
      usagesByFile: tu.usagesByFile.map((uf) => ({ uf, file: internFile(reg, uf.filePath) })),
    })),
  }));

  const daRaw = p.dataAccessGraph
    ? (() => {
        const nodeIdx = new Map<string, number>();
        const nodes = p.dataAccessGraph.nodes.map((node) => {
          const idx = internDataAccessNode(reg, node);
          nodeIdx.set(node.id, idx);
          return { node, idx };
        });
        const edges = p.dataAccessGraph.edges.map((e) => ({
          e,
          source: nodeIdx.get(e.source) ?? internDataAccessIdString(reg, e.source),
          target: nodeIdx.get(e.target) ?? internDataAccessIdString(reg, e.target),
        }));
        return { nodes, edges };
      })()
    : undefined;

  const { elements, remap } = reg.finalize();

  // ── build pass ──
  const symbolLinks: NormSymbolLink[] = slRaw.map(({ l, from, to, usage }) => {
    const out: NormSymbolLink = {
      from: remap[from],
      fromLine: l.sourceLine,
      to: remap[to],
      callName: l.callName,
    };
    if (l.resolvedBy !== undefined) out.resolvedBy = l.resolvedBy;
    if (l.confidence !== undefined) out.confidence = l.confidence;
    if (l.strategy !== undefined) out.strategy = l.strategy;
    if (l.relation !== undefined) out.relation = l.relation;
    if (l.overloadsFit !== undefined) out.overloadsFit = l.overloadsFit;
    if (l.callColumns !== undefined) out.callColumns = l.callColumns;
    if (l.viaMacro !== undefined) out.viaMacro = l.viaMacro;
    if (l.decorator !== undefined) out.decorator = l.decorator;
    if (l.jump) out.jump = true;
    if (l.navigational) out.navigational = true;
    if (l.ownInstance) out.ownInstance = true;
    if (usage) out.viaUsage = usage.map((u) => u.map((v, i) => (i % 2 === 0 ? remap[v]! : v)) as [number, number, ...number[]]);
    return out;
  });

  // Drop the fields we replace with id-based variants from the carry-through spread.
  const {
    symbolLinks: _sl,
    complexity: _c,
    classGraph: _cg,
    entityGraph: _eg,
    blastRadius: _br,
    dataAccessGraph: _da,
    ...restP
  } = p;
  const out: ElementNormalizedProject = { ...restP, schemaVersion: SCHEMA_VERSION, elements, symbolLinks };

  if (cxRaw) {
    out.complexity = cxRaw.map(({ fe, file, fns }) => ({
      file: remap[file],
      totalComplexity: fe.totalComplexity,
      maxComplexity: fe.maxComplexity,
      averageComplexity: fe.averageComplexity,
      // Optional cognitive fields are carried only when present so artifacts
      // written before they existed round-trip unchanged.
      ...optional("totalCognitive", fe.totalCognitive),
      ...optional("maxCognitive", fe.maxCognitive),
      ...optional("maxNestingDepth", fe.maxNestingDepth),
      functions: fns.map(({ fn, idx }) => ({
        fn: remap[idx],
        complexity: fn.complexity,
        ...optional("cognitive", fn.cognitive),
        ...optional("nestingDepth", fn.nestingDepth),
        ...optional("paramCount", fn.paramCount),
      })),
    }));
  }

  if (cgRaw) {
    const elOf = new Map<string, number>(); // node.id → remapped element index
    const nodes: NormClassGraphNode[] = cgRaw.nodes.map(({ node, el }) => {
      elOf.set(node.id, remap[el]);
      const nn: NormClassGraphNode = {
        el: remap[el],
        inboundCount: node.inboundCount,
        outboundCount: node.outboundCount,
      };
      if (node.isEntity !== undefined) nn.isEntity = node.isEntity;
      if ("orm" in node) nn.orm = node.orm;
      if (!node.isFile && node.name !== splitElementId(node.id)[1]) nn.name = node.name;
      return nn;
    });
    const edges: NormClassGraphEdge[] = cgRaw.edges.map((e) => ({
      source: elOf.get(e.source)!,
      target: elOf.get(e.target)!,
      byKind: e.byKind,
      total: e.total,
      category: e.category,
    }));
    out.classGraph = { nodes, edges };
  }

  if (egRaw) {
    out.entityGraph = {
      nodes: egRaw.nodes.map(({ node, idx, rms }) => {
        const nn: NormEntityGraphNode = { ref: remap[idx], ...(node.name !== splitElementId(node.id)[1] ? { name: node.name } : {}), orm: node.orm, columns: node.columns, ...(node.table ? { table: node.table } : {}), ...(node.origin ? { origin: node.origin } : {}) };
        if (node.referencingModels !== undefined) {
          nn.referencingModels = rms!.map(({ rm, idx: rIdx }) => ({
            ref: remap[rIdx],
            ...(rm.name !== splitElementId(rm.id)[1] ? { name: rm.name } : {}),
            isInterface: rm.isInterface,
            kinds: rm.kinds,
            count: rm.count,
          }));
        }
        return nn;
      }),
      edges: egRaw.edges.map(({ e, source, target }) => {
        const ne: NormEntityGraphEdge = {
          source: remap[source],
          target: remap[target],
          sourceCardinality: e.sourceCardinality,
          targetCardinality: e.targetCardinality,
          fields: e.fields,
        };
        if ("foreignKey" in e) ne.foreignKey = e.foreignKey;
        if ("joinTable" in e) ne.joinTable = e.joinTable;
        if ("orm" in e) ne.orm = e.orm;
        if (e.confidence !== undefined) ne.confidence = e.confidence;
        if (e.selfRef !== undefined) ne.selfRef = e.selfRef;
        return ne;
      }),
    };
  }

  if (brRaw) {
    out.blastRadius = brRaw.map((r) => {
      const nb: NormBlastRadiusInfo = {
        file: remap[r.file],
        directDependents: r.b.directDependents,
        transitiveDependents: r.b.transitiveDependents,
        impactScore: r.b.impactScore,
        centrality: r.b.centrality,
        level: r.b.level,
        changeRisk: r.b.changeRisk,
        maxDepth: r.b.maxDepth,
        affectedFiles: r.affectedFiles.map((i) => remap[i]),
        transitiveFiles: r.transitiveFiles.map((i) => remap[i]),
        dependsOn: r.dependsOn.map((i) => remap[i]),
        exportedSymbols: r.exportedSymbols.map(({ es, callers }) => ({
          name: es.name,
          usedByCount: es.usedByCount,
          callers: callers.map(({ c, ref }) => ({ ref: remap[ref], line: c.line })),
        })),
      };
      if (r.b.traceImpact) nb.traceImpact = r.b.traceImpact;
      if (r.b.contextBurden) nb.contextBurden = r.b.contextBurden;
      if (r.b.kind) nb.kind = r.b.kind;
      if (r.b.verdict) nb.verdict = r.b.verdict;
      if (r.b.tests && r.tests) nb.tests = { reaching: r.b.tests.reaching, sample: r.tests.map(({ t, file }) => ({ file: remap[file], symbol: t.symbol, depth: t.depth })) };
      if (r.b.untestedDependents !== undefined) nb.untestedDependents = r.b.untestedDependents;
      if (r.typeUsages) {
        nb.typeUsages = r.typeUsages.map(({ tu, type, usagesByFile }) => ({
          type: remap[type],
          usageByKind: tu.usageByKind,
          totalUsages: tu.totalUsages,
          usagesByFile: usagesByFile.map(({ uf, file }) => ({
            file: remap[file],
            count: uf.count,
            byKind: uf.byKind,
            sites: uf.sites,
          })),
          impactScore: tu.impactScore,
          level: tu.level,
          changeRisk: tu.changeRisk,
        }));
      }
      return nb;
    });
  }

  if (daRaw) {
    out.dataAccessGraph = {
      nodes: daRaw.nodes.map(({ node, idx }) => ({
        el: remap[idx],
        ...(node.kind === "queue" ? { name: node.name, ...(node.broker ? { broker: node.broker } : {}), ...(node.reason ? { reason: node.reason } : {}), ...(node.contract ? { contract: true } : {}), ...(node.unimplemented ? { unimplemented: true } : {}), ...(node.contractFiles?.length ? { contractFiles: node.contractFiles } : {}), ...(node.filePath ? { filePath: node.filePath } : {}) } : {}),
        inboundCount: node.inboundCount,
        outboundCount: node.outboundCount,
      })),
      edges: daRaw.edges.map(({ e, source, target }) => ({
        source: remap[source],
        target: remap[target],
        calls: e.calls,
        total: e.total,
      })),
    };
  }

  // ── page-id pass ── replace remaining raw file paths with files[] indices.
  const pageIndex = buildPageIndex(out.files ?? []);
  return rewritePageRefs(
    out,
    (v) => toPage(pageIndex, v),
    (k) => keyToPage(pageIndex, k),
  ) as unknown as NormalizedProjectAnalysis;
}

/** Intern a classGraph node, returning the (pre-remap) element index. */
function internClassNode(reg: RegistryBuilder, node: ClassGraphNode): number {
  if (node.isFile) return internFile(reg, node.filePath);
  const [file, symbol] = splitElementId(node.id);
  const meta: ElementMeta = {};
  if (node.isInterface) meta.isInterface = true;
  if (node.isExternal) meta.isExternal = true;
  return reg.intern(file, symbol, meta);
}

/**
 * Convert a parsed project artifact back to the in-memory `ProjectAnalysis`.
 * No-op for old-format artifacts (no `schemaVersion`).
 */
export function denormalizeProject(obj: unknown): ProjectAnalysis {
  if (!isNormalized(obj)) return obj as ProjectAnalysis;
  const n = obj as NormalizedProjectAnalysis;
  const elements = n.elements ?? [];

  const symbolLinks: SymbolLink[] = (n.symbolLinks ?? []).map((nl) => {
    const [sourceFile, sourceSymbol] = splitElementId(elements[nl.from]?.id ?? "");
    const [targetFile, targetSymbol] = splitElementId(elements[nl.to]?.id ?? "");
    const out: SymbolLink = {
      sourceFile,
      sourceSymbol,
      sourceLine: nl.fromLine,
      callName: nl.callName,
      targetFile,
      targetSymbol,
      targetLine: elements[nl.to]?.line ?? 0,
    };
    if (nl.resolvedBy !== undefined) out.resolvedBy = nl.resolvedBy;
    if (nl.confidence !== undefined) out.confidence = nl.confidence;
    if (nl.strategy !== undefined) out.strategy = nl.strategy;
    if (nl.relation !== undefined) out.relation = nl.relation;
    if (nl.overloadsFit !== undefined) out.overloadsFit = nl.overloadsFit;
    if (nl.callColumns !== undefined) out.callColumns = nl.callColumns;
    if (nl.viaMacro !== undefined) out.viaMacro = nl.viaMacro;
    if (nl.decorator !== undefined) out.decorator = nl.decorator;
    if (nl.jump) out.jump = true;
    if (nl.navigational) out.navigational = true;
    if (nl.ownInstance) out.ownInstance = true;
    if (nl.viaUsage) out.viaUsage = nl.viaUsage.map((u) => usageSiteOf(u, (i) => fileOf(elements, i)));
    return out;
  });

  const { schemaVersion: _sv, elements: _el, ...rest } = n;
  const result = { ...(rest as unknown as ProjectAnalysis), symbolLinks };

  if (n.complexity) {
    result.complexity = n.complexity.map((fe) => ({
      filePath: fileOf(elements, fe.file),
      totalComplexity: fe.totalComplexity,
      maxComplexity: fe.maxComplexity,
      averageComplexity: fe.averageComplexity,
      ...optional("totalCognitive", fe.totalCognitive),
      ...optional("maxCognitive", fe.maxCognitive),
      ...optional("maxNestingDepth", fe.maxNestingDepth),
      functions: fe.functions.map((nf) => {
        const el = elements[nf.fn];
        const [, functionName] = splitElementId(el?.id ?? "");
        return {
          functionName,
          complexity: nf.complexity,
          line: el?.line ?? 0,
          endLine: el?.endLine ?? 0,
          ...optional("cognitive", nf.cognitive),
          ...optional("nestingDepth", nf.nestingDepth),
          ...optional("paramCount", nf.paramCount),
        };
      }),
    }));
  }

  if (n.classGraph) {
    const idOf = (idx: number): string => {
      const el = elements[idx];
      const [file] = splitElementId(el?.id ?? "");
      // File nodes are reconstructed to their `file::<path>` form; class/external
      // nodes keep their stored id verbatim. Discriminate by the stored kind.
      return el?.kind === "file" ? `file::${file}` : (el?.id ?? "");
    };
    result.classGraph = {
      nodes: n.classGraph.nodes.map((nn): ClassGraphNode => {
        const el = elements[nn.el];
        const [file, symbol] = splitElementId(el?.id ?? "");
        const isFile = el?.kind === "file";
        const node: ClassGraphNode = {
          id: isFile ? `file::${file}` : el?.id ?? "",
          name: isFile ? basename(file) : nn.name ?? symbol,
          filePath: file,
          isInterface: el?.isInterface ?? false,
          isExternal: el?.isExternal ?? false,
          isFile,
          inboundCount: nn.inboundCount,
          outboundCount: nn.outboundCount,
        };
        if (nn.isEntity !== undefined) node.isEntity = nn.isEntity;
        if ("orm" in nn) node.orm = nn.orm;
        return node;
      }),
      edges: n.classGraph.edges.map((e) => ({
        source: idOf(e.source),
        target: idOf(e.target),
        byKind: e.byKind,
        total: e.total,
        category: e.category,
      })),
    };
  }

  if (n.entityGraph) {
    result.entityGraph = {
      nodes: n.entityGraph.nodes.map((nn): EntityGraphNode => {
        const el = elements[nn.ref];
        const [filePath, name] = splitElementId(el?.id ?? "");
        const node: EntityGraphNode = {
          id: el?.id ?? "",
          name: nn.name ?? name,
          orm: nn.orm,
          kind: (el?.kind as EntityGraphNode["kind"]) ?? "entity",
          filePath,
          columns: nn.columns,
          line: el?.line ?? 0,
        };
        if (nn.table !== undefined) node.table = nn.table;
        if (nn.origin !== undefined) node.origin = nn.origin;
        if (nn.referencingModels !== undefined) {
          node.referencingModels = nn.referencingModels.map((r): EntityModelRef => {
            const rel = elements[r.ref];
            const [rf, rn] = splitElementId(rel?.id ?? "");
            return { id: rel?.id ?? "", name: r.name ?? rn, filePath: rf, isInterface: r.isInterface, kinds: r.kinds, count: r.count };
          });
        }
        return node;
      }),
      edges: n.entityGraph.edges.map((ne): EntityGraphEdge => {
        const edge: EntityGraphEdge = {
          source: elements[ne.source]?.id ?? "",
          target: elements[ne.target]?.id ?? "",
          sourceCardinality: ne.sourceCardinality,
          targetCardinality: ne.targetCardinality,
          fields: ne.fields,
        };
        if ("foreignKey" in ne) edge.foreignKey = ne.foreignKey;
        if ("joinTable" in ne) edge.joinTable = ne.joinTable;
        if ("orm" in ne) edge.orm = ne.orm;
        if (ne.confidence !== undefined) edge.confidence = ne.confidence;
        if (ne.selfRef !== undefined) edge.selfRef = ne.selfRef;
        return edge;
      }),
    };
  }

  if (n.blastRadius) {
    result.blastRadius = n.blastRadius.map((nb): BlastRadiusInfo => {
      const filePath = fileOf(elements, nb.file);
      const info: BlastRadiusInfo = {
        filePath,
        directDependents: nb.directDependents,
        transitiveDependents: nb.transitiveDependents,
        impactScore: nb.impactScore,
        centrality: nb.centrality,
        level: nb.level,
        affectedFiles: nb.affectedFiles.map((i) => fileOf(elements, i)),
        transitiveFiles: nb.transitiveFiles.map((i) => fileOf(elements, i)),
        dependsOn: nb.dependsOn.map((i) => fileOf(elements, i)),
        exportedSymbols: nb.exportedSymbols.map((es): BlastSymbolUsage => ({
          name: es.name,
          usedByCount: es.usedByCount,
          callers: es.callers.map((c) => ({ file: fileOf(elements, c.ref), line: c.line })),
        })),
        changeRisk: nb.changeRisk,
        maxDepth: nb.maxDepth,
      };
      if (nb.traceImpact) info.traceImpact = nb.traceImpact;
      if (nb.contextBurden) info.contextBurden = nb.contextBurden;
      if (nb.kind) info.kind = nb.kind;
      if (nb.verdict) info.verdict = nb.verdict;
      if (nb.tests) info.tests = { reaching: nb.tests.reaching, sample: nb.tests.sample.map((t) => ({ file: fileOf(elements, t.file), symbol: t.symbol, depth: t.depth })) };
      if (nb.untestedDependents !== undefined) info.untestedDependents = nb.untestedDependents;
      if (nb.typeUsages) {
        info.typeUsages = nb.typeUsages.map((ntu): TypeUsageSummary => {
          const tEl = elements[ntu.type];
          const [, typeName] = splitElementId(tEl?.id ?? "");
          const usagesByFile = ntu.usagesByFile.map((uf): TypeUsageByFile => ({
            filePath: fileOf(elements, uf.file),
            count: uf.count,
            byKind: uf.byKind,
            sites: uf.sites,
          }));
          // usedByFiles = sorted unique usage filePaths, excluding the type's defining file.
          const usedByFiles = Array.from(new Set(usagesByFile.map((u) => u.filePath)))
            .filter((f) => f !== filePath)
            .sort();
          return {
            typeName,
            definedAt: { line: tEl?.line ?? 0, isInterface: tEl?.isInterface ?? false },
            usageByKind: ntu.usageByKind,
            totalUsages: ntu.totalUsages,
            usedByFiles,
            usagesByFile,
            impactScore: ntu.impactScore,
            level: ntu.level,
            changeRisk: ntu.changeRisk,
          };
        });
      }
      return info;
    });
  }

  if (n.dataAccessGraph) {
    result.dataAccessGraph = {
      nodes: n.dataAccessGraph.nodes.map((nn): DataAccessNode => {
        const el = elements[nn.el];
        const [file, symbol] = splitElementId(el?.id ?? "");
        if (el?.kind === "file") {
          return {
            id: `file::${file}`,
            name: basename(file),
            kind: "file",
            filePath: file,
            inboundCount: nn.inboundCount,
            outboundCount: nn.outboundCount,
          };
        }
        const id = symbol;
        const kind = (el?.kind as DataAccessNode["kind"]) ?? "datastore";
        // entity id = `entity::<target>::<entity>` where the bare entity name is the
        // last segment and `<target>` may itself contain `::` (e.g. `DBIx::Class`),
        // so take everything after the LAST `::`. datastore id = `db::<target>`
        // where the name IS the full target (which may contain `::`) → after first `::`.
        const name = kind === "entity"
          ? id.slice(id.lastIndexOf("::") + 2)
          : id.slice(id.indexOf("::") + 2);
        if (kind === "queue" && nn.name !== undefined) {
          return {
            id,
            name: nn.name,
            kind,
            filePath: nn.filePath ?? "",
            ...(nn.broker ? { broker: nn.broker } : {}),
            ...(nn.reason ? { reason: nn.reason } : {}),
            ...(nn.contract ? { contract: true as const } : {}),
            ...(nn.unimplemented ? { unimplemented: true as const } : {}),
            ...(nn.contractFiles?.length ? { contractFiles: nn.contractFiles } : {}),
            inboundCount: nn.inboundCount,
            outboundCount: nn.outboundCount,
          };
        }
        return { id, name, kind, filePath: "", inboundCount: nn.inboundCount, outboundCount: nn.outboundCount };
      }),
      edges: n.dataAccessGraph.edges.map((ne): DataAccessEdge => ({
        source: dataAccessIdOf(elements, ne.source),
        target: dataAccessIdOf(elements, ne.target),
        calls: ne.calls,
        total: ne.total,
      })),
    };
  }

  // ── page-id pass ── recover raw file paths from files[] indices. Shape-detecting
  // (number → page_id, string → legacy raw path), so pre-page artifacts also load.
  const files = result.files ?? [];
  return rewritePageRefs(
    result,
    (v) => fromPage(files, v),
    (k) => keyFromPage(files, k),
  );
}

/** Basename of a relative path (posix-style separators in these artifacts). */
function basename(p: string): string {
  const i = p.lastIndexOf("/");
  return i === -1 ? p : p.slice(i + 1);
}

// ─── Per-file codec ──────────────────────────────────────────────────────--
//
// INTENTIONALLY an identity no-op. Per-file FileAnalysis artifacts are tiny
// (median ~2.8 KB) so within-file dedup doesn't amortize an `elements` registry:
// measured across 232 fixtures it was net *larger* (+2.4%). The aggregate
// project-summary.json is where the repetition (and the ~20% win) lives. These
// codec hooks stay wired into the write/read paths (output-writer, analyzer
// cache, lsp-updater) so per-file normalization can be added later without
// touching callers — but it is deliberately not done. If revisited, bump
// EXTRACTOR_VERSION (manifest.ts) so the incremental cache discards old-format
// per-file JSON, and validate before normalizing (the validator expects the
// in-memory shape).

/** Pass-through: per-file artifacts are not normalized (see note above). */
export function normalizeFileAnalysis(f: FileAnalysis): FileAnalysis | NormalizedFileAnalysis {
  return f;
}

/**
 * Convert a parsed per-file artifact back to the in-memory `FileAnalysis`.
 * Identity today (per-file is never normalized); format-detecting so it stays
 * correct if per-file normalization is ever introduced.
 */
export function denormalizeFileAnalysis(obj: unknown): FileAnalysis {
  if (!isNormalized(obj)) return obj as FileAnalysis;
  return obj as FileAnalysis;
}

/** A `[file, line, file₂, line₂, …]` binding site (the compact summary, the report payload) as a `UsageSite`. */
export function usageSiteOf(u: readonly number[] | readonly unknown[], file: (ref: never) => string): UsageSite {
  const site: UsageSite = { file: file(u[0] as never), line: u[1] as number };
  if (u.length > 2) {
    site.through = [];
    for (let i = 2; i + 1 < u.length; i += 2) site.through.push({ file: file(u[i] as never), line: u[i + 1] as number });
  }
  return site;
}
