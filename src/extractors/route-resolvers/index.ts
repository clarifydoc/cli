import type { FileAnalysis, RouteInfo } from "../../types/analysis.js";
import type { ProjectContext } from "../../types/project.js";
import type { RouteResolver } from "./base.js";
import { allPluginMetas } from "../registry.js";

/**
 * Run every plugin-contributed route resolver (`meta.routeResolvers`) over the
 * project, in priority order, each on the analyses of its own languages. Runs
 * before router mounts are applied, so a resolver may emit `mount: true` rows
 * for the generic mount pass to compose. In-memory: per-file JSON on disk keeps
 * what the extractor saw, facts a resolver `consumes` included (they leave the summary once it has run). A resolver marked `afterMounts` runs in the second
 * phase, once mounts and base paths have composed the routes. Returns how many rows the resolvers created or
 * rewrote.
 */
export function reconcileProjectRoutes(
  analyses: FileAnalysis[],
  ctx: ProjectContext,
  registered: readonly RouteResolver[] = registeredRouteResolvers(),
  phase: "before-mounts" | "after-mounts" = "before-mounts",
): number {
  const resolvers = registered.filter((r) => !!r.afterMounts === (phase === "after-mounts"));
  if (resolvers.length === 0) return 0;
  resolvers.sort((a, b) => a.priority - b.priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  let touched = 0;
  for (const r of resolvers) {
    const langs = new Set(r.languages);
    const subset = analyses.filter((a) => langs.has(a.language));
    if (subset.length === 0) continue;
    const before = new Set<RouteInfo>(subset.flatMap((a) => a.routes));
    r.resolve(subset, ctx);
    for (const a of subset) {
      for (const route of a.routes) {
        if (before.has(route)) continue;
        route.resolvedBy ??= r.id;
        touched++;
      }
    }
    if (r.consumes?.length) dropConsumedFacts(subset, new Set(r.consumes));
  }
  return touched;
}

/** Remove the fact kinds a resolver declared (`RouteResolver.consumes`) from the analyses it just read. */
function dropConsumedFacts(analyses: FileAnalysis[], kinds: ReadonlySet<string>): void {
  for (const a of analyses) {
    if (!a.routeFacts?.some((f) => kinds.has(f.kind))) continue;
    const kept = a.routeFacts.filter((f) => !kinds.has(f.kind));
    if (kept.length > 0) a.routeFacts = kept;
    else delete a.routeFacts;
  }
}

/** Every plugin's `routeResolvers`, each once (family plugins share instances across metas). */
function registeredRouteResolvers(): RouteResolver[] {
  const out: RouteResolver[] = [];
  const seen = new Set<RouteResolver>();
  for (const meta of allPluginMetas()) {
    for (const r of meta.routeResolvers ?? []) {
      if (seen.has(r)) continue;
      seen.add(r);
      out.push(r);
    }
  }
  return out;
}

export type { RouteResolver } from "./base.js";
