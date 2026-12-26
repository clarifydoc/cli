import { relationForStrategy, type FileAnalysis, type SymbolLink } from "../../types/analysis.js";
import { newDispatchRun, type DispatchResolver } from "./base.js";
import { allPluginMetas } from "../registry.js";
import { getProjectTestDirectories, isTestFile } from "../../core/test-file-detector.js";
import { linkProject } from "../../core/symbol-linker.js";
import { applyPatches } from "../../core/analysis-patches.js";
import type { MemberLookup } from "../../core/member-lookup.js";

/**
 * Run every plugin-contributed dispatch resolver (`meta.dispatchResolvers`)
 * over the project and return the synthetic caller→handler symbol links they
 * find. Each resolver only sees analyses for its own languages; core never
 * names a framework itself (mirrors `reconcileProjectEntities`). Resolvers run
 * in `priority` order so the emitted link order is stable regardless of which
 * plugin meta carries a resolver.
 *
 * `members` is the member lookup of the linker run that made the project's symbol links; without one (a caller that
 * ran no linker) the linker runs over `analyses` when a resolver first asks for it.
 */
export function resolveProjectDispatch(analyses: FileAnalysis[], members?: MemberLookup): SymbolLink[] {
  const resolvers: DispatchResolver[] = [];
  const seen = new Set<DispatchResolver>();
  for (const meta of allPluginMetas()) {
    for (const r of meta.dispatchResolvers ?? []) {
      if (seen.has(r)) continue;
      seen.add(r);
      resolvers.push(r);
    }
  }
  resolvers.sort((a, b) => a.priority - b.priority);

  const run = newDispatchRun(members ?? (() => {
    const sink: { lookup?: MemberLookup } = {};
    applyPatches(analyses, linkProject({ analyses, packageKeys: [], testDirectories: getProjectTestDirectories() }, sink).patches);
    return sink.lookup!;
  }));
  const out: SymbolLink[] = [];
  for (const r of resolvers) {
    const langs = new Set(r.languages);
    const subset = analyses.filter((a) => langs.has(a.language));
    if (subset.length === 0) continue;
    // Stamp provenance here rather than in each resolver. A resolver emits from
    // several places (the WebFlow one has four), so asking each to remember the
    // tag means ten chances to forget it and a silent `undefined` in the
    // artifact when someone adds an eleventh. The runner is the one place that
    // knows both the resolver and everything it produced.
    const strategy = `dispatch:${r.id}` as const;
    const relation = relationForStrategy(strategy);
    for (const link of r.resolve(subset, run)) {
      // A link may state its own relation (a `(reference)` edge a resolver draws is no call).
      out.push({ ...link, strategy, relation: link.relation ?? relation });
    }
  }
  return dropProductionToTestLinks(out, analyses);
}

/**
 * A synthetic link (dispatch, message queue) never leads from production code into a test or
 * story harness: a spec's `beforeEach` that subscribes to a channel, or a story that renders a
 * component with a stub handler, is no consumer of what production publishes or emits. A link
 * from a test file to a test file (or to production) stays. One place for every resolver, so a
 * new one cannot forget it.
 */
export function dropProductionToTestLinks(links: SymbolLink[], analyses: readonly FileAnalysis[]): SymbolLink[] {
  const languageOf = new Map<string, FileAnalysis["language"]>();
  for (const a of analyses) languageOf.set(a.filePath, a.language);
  const verdicts = new Map<string, boolean>();
  const testFile = (file: string): boolean => {
    let v = verdicts.get(file);
    if (v === undefined) verdicts.set(file, (v = isTestFile(file, languageOf.get(file))));
    return v;
  };
  return links.filter((l) => testFile(l.sourceFile) || !testFile(l.targetFile));
}

export type { DispatchResolver, DispatchRun } from "./base.js";
