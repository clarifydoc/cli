import type { SymbolLink } from "../types/analysis.js";
import { ownValue } from "../extractors/shared/own-value.js";

/**
 * Edges of the import graph that carry no runtime dependency: every import
 * stating them is type-only (`import type { X }`), and no call goes along
 * them. A cycle through such an edge is no cycle at runtime — nothing
 * initializes in the wrong order, nothing can deadlock on module load — so
 * cycles are judged on the graph without them, and the type-only ones are
 * shown apart.
 */
export function typeOnlyEdges(fromImports: Readonly<Record<string, readonly string[]>>, links: readonly SymbolLink[]): Record<string, string[]> {
  const called = new Set<string>();
  for (const l of links) {
    if (l.navigational || l.relation === "reference" || l.sourceSymbol.startsWith("(")) continue;
    if (l.sourceFile !== l.targetFile) called.add(`${l.sourceFile}\u0000${l.targetFile}`);
  }
  const out: Record<string, string[]> = {};
  for (const [from, tos] of Object.entries(fromImports)) {
    const kept = tos.filter((to) => !called.has(`${from}\u0000${to}`));
    if (kept.length) out[from] = [...kept].sort();
  }
  return out;
}

type EdgeMap = Readonly<Record<string, readonly string[]>>;

/**
 * The import graph a cycle is judged on: without its type-only edges and
 * without the edges only a dynamic `import()` states — a module loaded on
 * demand is not loaded with its importer, so nothing in such a cycle
 * initializes in the wrong order (`ProjectAnalysis.dynamicImportEdges`) — and
 * without the edges a guard or a function scope makes load-safe (`ImportInfo.loadSafe`,
 * `ProjectAnalysis.loadSafeEdges`): such an import cannot fail the importer's load, and
 * the failure of the module it names is caught or happens later.
 */
export function runtimeGraph(graph: EdgeMap, typeOnly: EdgeMap | undefined, dynamic?: EdgeMap, loadSafe?: EdgeMap): Record<string, string[]> {
  const drops = [typeOnly, dynamic, loadSafe].filter((d): d is EdgeMap => !!d && Object.keys(d).length > 0);
  if (drops.length === 0) return graph as Record<string, string[]>;
  const out: Record<string, string[]> = {};
  for (const [from, tos] of Object.entries(graph)) {
    const drop = drops.flatMap((d) => ownValue(d, from) ?? []);
    out[from] = drop.length ? tos.filter((t) => !drop.includes(t)) : [...tos];
  }
  return out;
}

/**
 * The cycles of `cycles` (strongly connected groups of `graph`) that can fail while their modules load: every group
 * with at least one edge between its members that reads a name at load (an edge outside `ProjectAnalysis.lateReadEdges`).
 * A group whose edges all read their names only inside function bodies is static-only: it is no critical cycle. The group is judged whole, not by the graph without the
 * safe edges: `A` reading `B` only in a function while `B` extends a class of `A` still fails when `B` loads first.
 */
export function loadFailingCycles(cycles: readonly string[][], graph: EdgeMap, lateReads: EdgeMap | undefined): string[][] {
  if (!lateReads || Object.keys(lateReads).length === 0) return cycles as string[][];
  return cycles.filter((group) => !isLateReadGroup(group, graph, lateReads));
}

/** Whether every edge between the members of `group` is one no import reads a name through at load. */
export function isLateReadGroup(group: readonly string[], graph: EdgeMap, lateReads: EdgeMap): boolean {
  const members = new Set(group);
  for (const from of group) {
    const safe = ownValue(lateReads, from);
    for (const to of ownValue(graph, from) ?? []) {
      if (members.has(to) && !safe?.includes(to)) return false;
    }
  }
  return true;
}
