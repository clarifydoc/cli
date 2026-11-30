import { referenceEdges } from "./infra-references.js";
import type { ProjectAnalysis } from "../types/analysis.js";

/** Importee → the files importing it: `componentGraph` turned around, for walks from a file to its dependents. */
export function importersOf(componentGraph: ProjectAnalysis["componentGraph"] | undefined, fileReferences?: ProjectAnalysis["fileReferences"]): Map<string, string[]> {
  const importers = new Map<string, string[]>();
  for (const [from, tos] of Object.entries(componentGraph ?? {})) for (const to of tos) (importers.get(to) ?? importers.set(to, []).get(to)!).push(from);
  // A Dockerfile or compose file depends on the files it names: they are walked like importers, not stored as imports.
  for (const [from, tos] of Object.entries(referenceEdges(fileReferences))) for (const to of tos) (importers.get(to) ?? importers.set(to, []).get(to)!).push(from);
  return importers;
}
