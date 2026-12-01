/**
 * Which sub-project depends on which at runtime — the project-level view of the
 * cross-tier joins.
 *
 * Two kinds of edge, each made of links the pipeline already proved:
 *   - `http`: an api-call joined to the route that serves it (`apiRouteLinks`)
 *     where the call and the route sit in different sub-projects — a frontend
 *     and its backend, or one service and another;
 *   - `bus`: a publish matched to its consumer across a broker (the `mq`
 *     symbol links), between files of different sub-projects.
 *
 * A compose/k8s edge that says the same thing (`ORDERS_URL` on the caller's
 * service) is attached as `deployment`; one no code link backs is kept with
 * `links: 0`, because "deployment says A calls B and no call was found" is
 * exactly the gap worth seeing. Import coupling is not here — that is the
 * component graph — so an `http` or `bus` edge means requests or messages
 * cross it. The one build-time edge is `package`: a manifest of one
 * sub-project declaring the package another sub-project is (an npm workspace
 * member, a Cargo path crate), stated by the manifest, with no links.
 *
 * Callers in tests are left out: a spec requesting another project's route is
 * not a dependency of the deployed system. Generated callers (an SDK in the
 * frontend) stay — they are how the frontend makes the request. An AMBIGUOUS
 * link is left out too: the linker named the first of several routes, which may
 * sit in another project — the same rule that keeps it out of the trace edges,
 * so this graph and Call Traces never disagree about an edge.
 */

import type { LocalPackageEdge } from "./dependency-inventory.js";
import type {
  ApiRouteLink,
  Confidence,
  DeploymentModel,
  ProjectDependency,
  SymbolLink,
} from "../types/analysis.js";
import { isSpecJoin } from "../types/analysis.js";
import { byOrdinal } from "./ordinal.js";
import { routeSymbolPath } from "./route-symbol.js";

/** Endpoints listed per edge, most-linked first; `endpointCount` keeps the total. */
export const PROJECT_DEPENDENCY_ENDPOINT_CAP = 25;

interface Acc {
  dep: ProjectDependency;
  byEndpoint: Map<string, number>;
}

/**
 * Aggregate cross-sub-project edges — the Architecture Containers view.
 *
 * An `http` edge is built from every non-test, non-AMBIGUOUS api↔route link
 * whose two ends live in different sub-projects, a `bus` edge from every
 * queue (`mq`) symbol link between projects; each edge counts its links by confidence and lists its most-linked
 * endpoints (capped at `PROJECT_DEPENDENCY_ENDPOINT_CAP`). When the
 * deployment model declares the same edge, it is recorded as agreeing.
 *
 * @returns Edges sorted by source, target and kind
 */
export function buildProjectDependencies(input: {
  apiRouteLinks: readonly ApiRouteLink[];
  symbolLinks: readonly SymbolLink[];
  /** File → sub-project, for the files at either end of a broker link. */
  projectOf: (file: string) => string | undefined;
  deployment?: DeploymentModel;
  /** Manifests declaring another sub-project's own package (`markLocalPackages`). */
  packageEdges?: readonly LocalPackageEdge[];
  /** Build files declaring a dependency on a sibling sub-project (`SubProject.references`). */
  declared?: ReadonlyArray<{ from: string; to: string; file: string }>;
}): ProjectDependency[] {
  const edges = new Map<string, Acc>();
  const edge = (from: string, to: string, kind: ProjectDependency["kind"]): Acc => {
    const key = `${kind} ${from} ${to}`;
    let acc = edges.get(key);
    if (!acc) {
      acc = { dep: { from, to, kind, links: 0, confidence: {}, endpoints: [], endpointCount: 0 }, byEndpoint: new Map() };
      edges.set(key, acc);
    }
    return acc;
  };
  const count = (acc: Acc, endpoint: string, confidence: Confidence | undefined) => {
    acc.dep.links++;
    const c = confidence ?? "INFERRED";
    acc.dep.confidence[c] = (acc.dep.confidence[c] ?? 0) + 1;
    acc.byEndpoint.set(endpoint, (acc.byEndpoint.get(endpoint) ?? 0) + 1);
  };

  // A contract row (a `.proto` rpc, a spec operation) is served where the spec
  // join found its implementation: that sub-project is the one called.
  const implementedIn = new Map<string, string | null>();
  for (const l of input.symbolLinks) {
    if (!isSpecJoin(l.strategy) || !l.sourceSymbol.startsWith("route:")) continue;
    // Keyed on `route:<METHOD> <path>` (a registrar's ` @name` cut off): the call side names no registrar.
    const key = `${l.sourceFile}\0route:${routeSymbolPath(l.sourceSymbol.slice("route:".length))}`;
    const project = input.projectOf(l.targetFile) ?? null;
    implementedIn.set(key, implementedIn.has(key) && implementedIn.get(key) !== project ? null : project);
  }

  for (const l of input.apiRouteLinks) {
    if (l.sourceRole === "test" || l.confidence === "AMBIGUOUS") continue;
    const from = l.sourceProject;
    const to = (l.target && l.method ? implementedIn.get(`${l.target}\0route:${l.method} ${l.routePath}`) : null) ?? l.targetProject;
    if (from === undefined || to === undefined || from === to) continue;
    count(edge(from, to, "http"), l.method ? `${l.method} ${l.routePath}` : l.routePath, l.confidence);
  }

  for (const l of input.symbolLinks) {
    if (l.relation !== "mq" || l.confidence === "AMBIGUOUS") continue;
    const from = input.projectOf(l.sourceFile);
    const to = input.projectOf(l.targetFile);
    if (from === undefined || to === undefined || from === to) continue;
    count(edge(from, to, "bus"), l.callName.replace(/^MQ /, ""), l.confidence);
  }

  // Deployment evidence: a service-level http edge between two services whose
  // code was matched to a sub-project each.
  const dep = input.deployment;
  if (dep) {
    const serviceProject = new Map<string, { project: string; file: string }>();
    for (const s of dep.services) if (s.project) serviceProject.set(s.name, { project: s.project, file: s.composeFile });
    for (const e of dep.edges) {
      if (e.kind !== "http") continue;
      const from = serviceProject.get(e.from);
      const to = serviceProject.get(e.to);
      if (!from || !to || from.project === to.project) continue;
      const acc = edge(from.project, to.project, "http");
      // The first stating edge is kept; several env vars naming one pair add nothing.
      acc.dep.deployment ??= e.via ? { via: e.via, file: from.file } : { file: from.file };
    }
  }

  // Manifest evidence: a declared dependency on another sub-project's own
  // package. A build-time fact, so no links; the packages are its endpoints.
  for (const p of input.packageEdges ?? []) {
    if (p.from === p.to) continue;
    const acc = edge(p.from, p.to, "package");
    acc.dep.manifest ??= { file: p.file, package: p.package };
    acc.byEndpoint.set(p.package, 0);
  }

  // Declared references (a build file's `<ProjectReference>`, `project(':x')`):
  // evidence on an edge the links or a package already draw between the two,
  // else an edge of their own — never a second row for the same pair.
  for (const d of input.declared ?? []) {
    if (d.from === d.to) continue;
    const existing = [...edges.values()].filter((a) => a.dep.from === d.from && a.dep.to === d.to);
    if (existing.length === 0) edge(d.from, d.to, "declared").dep.declared = { file: d.file };
    else for (const a of existing) a.dep.declared ??= { file: d.file };
  }

  const out: ProjectDependency[] = [];
  for (const { dep, byEndpoint } of edges.values()) {
    const ranked = [...byEndpoint].sort((a, b) => b[1] - a[1] || byOrdinal(a[0], b[0]));
    dep.endpointCount = ranked.length;
    dep.endpoints = ranked.slice(0, PROJECT_DEPENDENCY_ENDPOINT_CAP).map(([name, links]) => ({ name, links }));
    out.push(dep);
  }
  return out.sort((a, b) => byOrdinal(a.from, b.from) || byOrdinal(a.to, b.to) || byOrdinal(a.kind, b.kind));
}

/**
 * What a deployed project serves: its own routes and those of every project
 * it imports, transitively. A .NET host (`Shop.Server`, matched to the compose
 * service or owning the launchSettings URL) commonly serves controllers that
 * live in a referenced class library (`Shop.Api`); a call naming the host must
 * still reach them. Built from the component graph's cross-project edges, so
 * it follows what the code imports, never what merely sits nearby.
 */
export function projectServesClosure(
  componentGraph: Readonly<Record<string, readonly string[]>>,
  projectOf: (file: string) => string | undefined,
): (project: string) => ReadonlySet<string> {
  const refs = new Map<string, Set<string>>();
  for (const [file, deps] of Object.entries(componentGraph)) {
    const from = projectOf(file);
    if (from === undefined) continue;
    for (const dep of deps) {
      const to = projectOf(dep);
      if (to === undefined || to === from) continue;
      (refs.get(from) ?? refs.set(from, new Set()).get(from)!).add(to);
    }
  }
  const memo = new Map<string, ReadonlySet<string>>();
  return (project) => {
    const hit = memo.get(project);
    if (hit) return hit;
    const seen = new Set<string>([project]);
    const queue = [project];
    let qi = 0;
    while (qi < queue.length) {
      for (const next of refs.get(queue[qi++]!) ?? []) {
        if (seen.has(next)) continue;
        seen.add(next);
        queue.push(next);
      }
    }
    memo.set(project, seen);
    return seen;
  };
}
