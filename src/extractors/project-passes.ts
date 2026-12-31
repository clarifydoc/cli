import type { ComponentLaunch, FileAnalysis, SymbolLink } from "../types/analysis.js";
import type { ProjectPass, ProjectPassContext } from "../types/language-plugin.js";
import { allPluginMetas } from "./registry.js";

/** What `runProjectPasses` hands the analyzer after every plugin pass. */
export interface ProjectPassResult {
  /** Each pass's label and count (what `--verbose` prints). */
  results: Array<{ label: string; count: number }>;
  /** Symbol links to append after the linker (header ↔ definition, …). */
  pendingLinks: SymbolLink[];
  /** Screens that open others, beside those the links between files say. */
  launches: ComponentLaunch[];
}

/**
 * Run every plugin's `projectPasses` once (a family's metas share one array),
 * in registry order and each plugin's own order, after per-file analysis and
 * before the import index and the linker. Core names no framework; each pass
 * decides what it reads and adds.
 *
 * A pass is async, reads what it needs from disk and adds to the analyses in memory. When it
 * wants a symbol link the linker cannot see (C++ header ↔ definition), it pushes onto
 * `ctx.pendingLinks`. The count is what `analyze --verbose` prints under the pass's `label`.
 */
export async function runProjectPasses(analyses: FileAnalysis[], base: Omit<ProjectPassContext, "pendingLinks" | "launches">): Promise<ProjectPassResult> {
  const pendingLinks: SymbolLink[] = [];
  const launches: ComponentLaunch[] = [];
  const ctx: ProjectPassContext = { ...base, pendingLinks, launches };
  const seen = new Set<ProjectPass>();
  const results: Array<{ label: string; count: number }> = [];
  for (const meta of allPluginMetas()) {
    for (const pass of meta.projectPasses ?? []) {
      if (seen.has(pass)) continue;
      seen.add(pass);
      results.push({ label: pass.label, count: await pass.run(analyses, ctx) });
    }
  }
  return { results, pendingLinks, launches };
}
