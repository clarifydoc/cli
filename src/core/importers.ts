import { referenceEdges } from "./infra-references.js";
import type { ProjectAnalysis } from "../types/analysis.js";

/** Importee → the files importing it: `componentGraph` turned around, for walks over the code's own structure (re-exports, component lifting). */
export function importersOf(componentGraph: ProjectAnalysis["componentGraph"] | undefined): Map<string, string[]> {
  const importers = new Map<string, string[]>();
  for (const [from, tos] of Object.entries(componentGraph ?? {})) for (const to of tos) (importers.get(to) ?? importers.set(to, []).get(to)!).push(from);
  return importers;
}

/**
 * Dependency → the files that depend on it, for every walk that asks "what depends on this file": the importers, and
 * the Dockerfile or compose file that names it (`fileReferences`, never stored as imports). One accessor, so a run of
 * `impact` charges the same dependents wherever it walks.
 */
export function dependentsOf(summary: Pick<ProjectAnalysis, "componentGraph" | "fileReferences">): Map<string, string[]> {
  const dependents = importersOf(summary.componentGraph);
  for (const [from, tos] of Object.entries(referenceEdges(summary.fileReferences))) for (const to of tos) (dependents.get(to) ?? dependents.set(to, []).get(to)!).push(from);
  return dependents;
}
