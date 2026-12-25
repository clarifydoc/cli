import type {
  BlastRadiusInfo,
  FileAnalysis,
  FunctionInfo,
  RouteInfo,
  ScreenInfo,
  SymbolDataAccess,
  SymbolLink,
  TraceImpactInfo,
  TraceImpactRoute,
  TraceImpactScreen,
} from "../types/analysis.js";
import { byName, declaredOn, innermostAt, ranInstead, routeHandlerKey, routeOwnLinks, spansOf, uniqueSymbolByLeaf, type SymbolSpan } from "./api-route-symbol-links.js";
import { bfs, buildSymbolAdjacency, fileOf, keyOf, usageGate } from "./symbol-graph.js";
import { byOrdinal } from "./ordinal.js";
import { handlerMatches } from "./route-handler-scope.js";
import { routeSymbolName } from "./route-symbol.js";

/**
 * Cross-tier blast radius: project each file's reach through the symbol-link
 * graph onto the UI and data tiers.
 *
 * The file-level blast radius (blast-radius.ts) answers "which files import
 * me" — an import-graph question. This pass answers the two questions that
 * graph cannot see, using the same edges Call Traces walk (regular symbol
 * links PLUS the synthetic HTTP `apiSymbolLinks` and MQ `queueSymbolLinks`,
 * so impact crosses tier boundaries exactly where traces do):
 *
 *  - UPSTREAM: which screens and API routes transitively reach a symbol in
 *    this file — i.e. what user-visible behavior changes if the file changes.
 *    Computed by forward BFS from each screen file's symbols / each route's
 *    handler symbol, labeling every file the walk visits.
 *  - DOWNSTREAM: which ER entities and broker destinations this file's
 *    symbols ultimately touch. Computed by reverse BFS from the symbols that
 *    `attributeDataAccessToSymbols` tied to each entity/queue, labeling every
 *    file that can reach them.
 *
 * Granularity is per-file (matching BlastRadiusInfo): a screen "reaches" a
 * file when ANY symbol of the screen's file reaches ANY symbol of it. The
 * screens' walk passes the usage gate (`usageGate`): a page rendering a
 * shared dialog reaches only the handlers it binds there, so a change to one
 * page's handler names that page alone.
 * Navigational links (interface→implementation fan-out) are followed — a
 * screen calling an interface method genuinely depends on the implementation.
 *
 * A route starts at its own symbol (`routeSymbolName`: the links to its handler,
 * middleware and inline body) and at the innermost function around its line,
 * else at its handler by name: in the declaring file, else a project-wide
 * unique-or-nothing lookup, unless the linker found the route to run something
 * else (`ranInstead`). Routes whose handler cannot be resolved only label
 * their own declaring file — no guessing.
 *
 * A function that registers many routes links to what each of them runs, and
 * runs none of it itself: those links are not walked (`withoutRegistrations`),
 * so a route reaches its own handler and what the function sets up for all of
 * them (a `use(requireStaff)`, the store it opens), never a sibling's handler.
 * Only a route that runs such a function reaches all it links to: a contract's
 * operation joined to it, a handler that registers another route itself.
 * A route that links to nothing it runs keeps all the function links to: which
 * of it is the route's is not known.
 */

/** Per-list cap; the `*Count` fields on TraceImpactInfo carry the true totals. */
const LIST_CAP = 12;

/**
 * Inputs to `computeTraceImpact`: the symbol call graph plus the screens,
 * routes and data effects it is traced between.
 */
export interface TraceImpactInput {
  symbolLinks: SymbolLink[];
  screens: ScreenInfo[];
  routes: Array<RouteInfo & { filePath: string }>;
  symbolDataAccess: SymbolDataAccess[];
  analyses: FileAnalysis[];
}

/** Add `label` to the set kept for `file`, creating the set on first use. */
function addLabel<T>(map: Map<string, Set<T>>, file: string, label: T): void {
  let set = map.get(file);
  if (!set) map.set(file, (set = new Set()));
  set.add(label);
}

/** A route a function registers: its line, what it runs and the middleware it names, by symbol key. */
interface Registration {
  line: number;
  runs: ReadonlySet<string>;
  middleware: ReadonlySet<string>;
}

/**
 * What the routes of a registering function link to, so names of the function's own that it only hands on. A middleware
 * all of them name guards the router and is what the function sets up.
 */
function namedForRoutes(registrations: readonly Registration[]): Set<string> {
  const named = new Set<string>();
  for (const r of registrations) for (const k of [...r.runs, ...r.middleware]) named.add(k);
  for (const k of registrations[0]?.middleware ?? []) {
    if (registrations.every((r) => r.middleware.has(k) && !r.runs.has(k))) named.delete(k);
  }
  return named;
}

/**
 * The links to walk from a route: `forward` without the ones by which a function that registers routes names what
 * those routes run.
 *
 * @param registered - Such a function's key → what the routes it registers link to
 * @param builders - Such a function's key → the functions that built the router it registers on (`routerBuilders`)
 */
function withoutRegistrations(
  forward: Map<string, string[]>,
  registered: ReadonlyMap<string, ReadonlySet<string>>,
  builders: ReadonlyMap<string, ReadonlySet<string>>,
): Map<string, string[]> {
  if (registered.size === 0) return forward;
  const walked = new Map(forward);
  for (const [registrar, targets] of registered) {
    const links = forward.get(registrar);
    if (links) walked.set(registrar, links.filter((t) => !targets.has(t) && (!registered.has(t) || builders.get(registrar)?.has(t))));
  }
  return walked;
}

/**
 * The functions that hand a registering function the router it registers on (`const server = openServer();
 * server.get("/clubs", …)`): what such a one sets up runs for the routes added to its router too, though it registers
 * a route itself. A function that is only called (`addClubRoutes(server)`) sets up its own routes.
 *
 * @param registrations - A registering function's key → the routes it registers
 */
function routerBuilders(
  registrations: ReadonlyMap<string, readonly Registration[]>,
  symbolLinks: readonly SymbolLink[],
  functionsAt: (key: string) => FunctionInfo[],
): Map<string, Set<string>> {
  const builders = new Map<string, Set<string>>();
  /** A registering function → the calls whose result it registers a route on, as `line call`. */
  const building = new Map<string, Set<string>>();
  for (const [registrar, routes] of registrations) {
    const lines = new Set(routes.map((r) => r.line));
    for (const fn of functionsAt(registrar)) {
      const results = (fn.valueFlow ?? []).filter((f) => f.kind === "result" && f.to.member === undefined);
      if (results.length === 0) continue;
      const routers = new Set<string>();
      for (const c of fn.calls) if (lines.has(c.line) && c.name.includes(".")) routers.add(c.name.slice(0, c.name.indexOf(".")));
      for (const f of results) {
        if (f.kind !== "result" || !routers.has(f.to.name)) continue;
        (building.get(registrar) ?? building.set(registrar, new Set()).get(registrar)!).add(`${f.line} ${f.call}`);
      }
    }
  }
  if (building.size === 0) return builders;
  for (const l of symbolLinks) {
    const source = keyOf(l.sourceFile, l.sourceSymbol);
    if (!building.get(source)?.has(`${l.sourceLine} ${l.callName}`)) continue;
    (builders.get(source) ?? builders.set(source, new Set()).get(source)!).add(keyOf(l.targetFile, l.targetSymbol));
  }
  return builders;
}

/**
 * For every file, find what a change in it reaches across tiers: the screens
 * and API routes whose handlers call into it (walking the symbol graph
 * backwards) and the entities it reaches forwards. Lists are capped at
 * `LIST_CAP`; the `*Count` fields keep the totals.
 *
 * @returns file path → its cross-tier impact; files reaching nothing are absent
 */
export function computeTraceImpact(input: TraceImpactInput): Map<string, TraceImpactInfo> {
  const { symbolLinks, screens, routes, symbolDataAccess, analyses } = input;

  // ── Symbol-graph adjacency (forward + reverse) and per-file symbol sets ──
  const { forward, reverse, symbolsByFile } = buildSymbolAdjacency(symbolLinks);
  // A screen reaches what a shared child does only through the bindings the screen states (`SymbolLink.viaUsage`).
  const gate = usageGate(symbolLinks);

  // ── Screen groups: one label per screen FILE (web screens can repeat a file
  //    per route) — prefer the routed entry for name/route. ──
  const screenGroups: Array<{ file: string; name: string; route: string | null }> = [];
  const screenGroupByFile = new Map<string, number>();
  for (const s of screens) {
    const existing = screenGroupByFile.get(s.filePath);
    if (existing === undefined) {
      screenGroupByFile.set(s.filePath, screenGroups.length);
      screenGroups.push({ file: s.filePath, name: s.name, route: s.routePath });
    } else if (screenGroups[existing]!.route === null && s.routePath !== null) {
      screenGroups[existing] = { file: s.filePath, name: s.name, route: s.routePath };
    }
  }

  // ── Upstream: screens ──
  const screensByFile = new Map<string, Set<number>>();
  screenGroups.forEach((group, gi) => {
    // The screen trivially reaches its own file even when no symbol links exist.
    addLabel(screensByFile, group.file, gi);
    const roots = symbolsByFile.get(group.file);
    if (!roots) return;
    bfs(roots, forward, (k) => addLabel(screensByFile, fileOf(k), gi), gate);
  });

  // ── Upstream: API routes ──
  const spanCache = new Map<string, SymbolSpan[]>();
  const analysisOf = new Map<string, FileAnalysis>();
  for (const a of analyses) analysisOf.set(a.filePath, a);
  const spansFor = (filePath: string): SymbolSpan[] => {
    let spans = spanCache.get(filePath);
    if (!spans) {
      const a = analysisOf.get(filePath);
      spans = a ? spansOf(a) : [];
      spanCache.set(filePath, spans);
    }
    return spans;
  };
  // The handler another file declares (Express-style): the project's one function of the name.
  const globalLookup = uniqueSymbolByLeaf(analyses, (a) => spansFor(a.filePath));
  const instead = ranInstead(symbolLinks, analyses);

  const { linkedRoutes, linksFrom, middlewareOf } = routeOwnLinks(routes, symbolLinks);
  /** A function that registers routes → those routes. */
  const registrations = new Map<string, Registration[]>();
  const routesByFile = new Map<string, Set<number>>();
  const apiRoutes: Array<RouteInfo & { filePath: string }> = [];
  /** Where each route's walk starts; `whole` = the functions it runs, every link of which is its own, registration or not. */
  const routeStarts: Array<{ roots: string[]; whole: string[] }> = [];
  for (const route of routes) {
    if (route.kind !== "api") continue;
    const ri = apiRoutes.length;
    apiRoutes.push(route);
    // The route is trivially impacted by a change to its declaring file.
    addLabel(routesByFile, route.filePath, ri);

    const spans = spansFor(route.filePath);
    const own = keyOf(route.filePath, routeSymbolName(route));
    const around = innermostAt(spans, route.line);
    const roots = new Set<string>(forward.has(own) ? [own] : []);
    const links = linksFrom.get(own) ?? [];
    const whole = new Set<string>();
    const middleware = new Set<string>();
    for (const l of links) (middlewareOf.get(own)?.has(l.callName) ? middleware : whole).add(keyOf(l.targetFile, l.targetSymbol));
    const registration = { line: route.line, runs: new Set(whole), middleware };
    if (around) {
      const holder = keyOf(route.filePath, around.symbol);
      roots.add(holder);
      // `SquadController#show` names a method as `SquadController.show` does.
      // What it links to is all it runs: a function named like its handler (`register` around `auth.register`) only registers it.
      const elsewhere = linkedRoutes.has(own) && !whole.has(holder);
      const runs = elsewhere ? null : declaredOn(around, route.handler?.replace("#", "."), route.line) ? holder : routeHandlerKey(route, spans, globalLookup, analysisOf.get(route.filePath));
      if (runs) whole.add(runs);
      if (runs !== holder) {
        (registrations.get(holder) ?? registrations.set(holder, []).get(holder)!).push(registration);
        // Nothing it runs is linked, so any of what the function links to may be it.
        if (!linkedRoutes.has(own)) whole.add(holder);
      }
    } else if (route.handler) {
      // Null for an imported handler and for a namesake the route does not see: what the route links to is all there is.
      const local = handlerMatches(analysisOf.get(route.filePath), byName(spans, route.handler), route);
      const global = local?.length === 0 ? globalLookup(route.handler) : null;
      const named = (local ?? []).map((s) => keyOf(route.filePath, s.symbol));
      // The route runs another function than the one bearing the name: a route's symbol links to what it runs.
      const other = global ? instead(route, global) : null;
      if (global) named.push(other ? keyOf(other.file, other.symbol) : global);
      for (const k of named) {
        roots.add(k);
        whole.add(k);
      }
    }
    routeStarts.push({ roots: [...roots], whole: [...whole] });
  }
  const functionsAt = (key: string): FunctionInfo[] => {
    const a = analysisOf.get(fileOf(key));
    const symbol = key.slice(key.indexOf("::") + 2);
    return [
      ...(a?.functions ?? []).filter((f) => f.name === symbol),
      ...(a?.classes ?? []).flatMap((c) => c.methods.filter((m) => `${c.name}.${m.name}` === symbol)),
    ];
  };
  /** A function that registers routes → what it names for them alone. */
  const registered = new Map<string, Set<string>>();
  for (const [holder, own] of registrations) if (own.some((r) => r.runs.size + r.middleware.size > 0)) registered.set(holder, namedForRoutes(own));
  const walked = withoutRegistrations(forward, registered, routerBuilders(registrations, symbolLinks, functionsAt));
  // Routes sharing a root set (e.g. one handler serving several verbs) share one BFS.
  const routeBfsCache = new Map<string, string[]>(); // rootsKey → files reached
  apiRoutes.forEach((_route, ri) => {
    const { roots, whole } = routeStarts[ri]!;
    if (roots.length === 0) return;
    // Only a function that registers routes has links the walk leaves out.
    const kept = whole.filter((k) => registered.has(k)).sort();
    const cacheKey = [...kept, "", ...roots.slice().sort()].join("\u0000");
    let reached = routeBfsCache.get(cacheKey);
    if (!reached) {
      const files = new Set<string>();
      bfs([...roots, ...kept.flatMap((k) => [k, ...(forward.get(k) ?? [])])], walked, (k) => files.add(fileOf(k)));
      reached = [...files];
      routeBfsCache.set(cacheKey, reached);
    }
    for (const f of reached) addLabel(routesByFile, f, ri);
  });

  // ── Downstream: entities and queues ──
  // Group data-access rows into labeled seed sets, then reverse-BFS per label.
  const entitySeeds = new Map<string, Set<string>>(); // entity name → seed symbol keys
  const queueSeeds = new Map<string, Set<string>>(); // destination → seed symbol keys
  for (const row of symbolDataAccess) {
    const seedKey = keyOf(row.file, row.symbol);
    if (row.access === "queue-publish" || row.access === "queue-consume") {
      const dest = row.datastore ?? row.entity;
      if (!dest) continue;
      let set = queueSeeds.get(dest);
      if (!set) queueSeeds.set(dest, (set = new Set()));
      set.add(seedKey);
    } else if (row.entityMatched) {
      let set = entitySeeds.get(row.entity);
      if (!set) entitySeeds.set(row.entity, (set = new Set()));
      set.add(seedKey);
    }
  }
  const entitiesByFile = new Map<string, Set<string>>();
  for (const [entity, seeds] of entitySeeds) {
    // Seeds label their own files even when the symbols have no inbound links.
    for (const s of seeds) addLabel(entitiesByFile, fileOf(s), entity);
    bfs(seeds, reverse, (k) => addLabel(entitiesByFile, fileOf(k), entity));
  }
  const queuesByFile = new Map<string, Set<string>>();
  for (const [dest, seeds] of queueSeeds) {
    for (const s of seeds) addLabel(queuesByFile, fileOf(s), dest);
    bfs(seeds, reverse, (k) => addLabel(queuesByFile, fileOf(k), dest));
  }

  // ── Assemble per-file results ──
  const files = new Set<string>([
    ...screensByFile.keys(),
    ...routesByFile.keys(),
    ...entitiesByFile.keys(),
    ...queuesByFile.keys(),
  ]);
  const result = new Map<string, TraceImpactInfo>();
  for (const file of files) {
    const screenList: TraceImpactScreen[] = [...(screensByFile.get(file) ?? [])]
      .map((gi) => screenGroups[gi]!)
      .sort((a, b) => byOrdinal(a.name, b.name) || byOrdinal(a.file, b.file));
    const routeList: TraceImpactRoute[] = [...(routesByFile.get(file) ?? [])]
      .map((ri) => {
        const r = apiRoutes[ri]!;
        return { method: r.httpMethod, path: r.path, file: r.filePath, line: r.line };
      })
      .sort((a, b) => byOrdinal(a.path, b.path) || byOrdinal(a.method ?? "", b.method ?? ""));
    const entityList = [...(entitiesByFile.get(file) ?? [])].sort();
    const queueList = [...(queuesByFile.get(file) ?? [])].sort();
    result.set(file, {
      screens: screenList.slice(0, LIST_CAP),
      screenCount: screenList.length,
      routes: routeList.slice(0, LIST_CAP),
      routeCount: routeList.length,
      entities: entityList.slice(0, LIST_CAP),
      entityCount: entityList.length,
      queues: queueList.slice(0, LIST_CAP),
      queueCount: queueList.length,
    });
  }
  return result;
}

/**
 * The floors a file's cross-tier reach imposes on its classification, with the
 * two counts they were derived from.
 *
 * Split out from `escalateForTraceImpact` so the risk-verdict classifier
 * (`risk-verdict.ts`) can ask whether an escalation fired — and name it in
 * `reasons[]` — without keeping a second copy of these thresholds. A file
 * shown as `dangerous` purely because of this rule was previously
 * unexplainable: nothing recorded that the rule had fired.
 */
export interface TraceEscalation {
  /** Risk floor, or null when the reach warrants none. */
  risk: "dangerous" | "moderate" | null;
  /** Impact-level floor, or null. */
  level: "high" | "medium" | null;
  /** Screens + API routes that reach this file. */
  upstream: number;
  /** Entities + queues this file reaches. */
  downstream: number;
}

/** Pure: what the reach demands, before any comparison with what the file already has. */
export function traceEscalationFor(t: TraceImpactInfo): TraceEscalation {
  const upstream = t.screenCount + t.routeCount;
  const downstream = t.entityCount + t.queueCount;

  let risk: TraceEscalation["risk"] = null;
  if (upstream >= 8 && downstream >= 3) risk = "dangerous";
  else if (upstream >= 3 || (upstream >= 1 && downstream >= 1)) risk = "moderate";

  let level: TraceEscalation["level"] = null;
  if (upstream >= 5 && downstream >= 3) level = "high";
  else if (upstream >= 1 && downstream >= 1) level = "medium";

  return { risk, level, upstream, downstream };
}

/**
 * Raise a blast entry's classification when its cross-tier reach warrants it —
 * a file reached by many screens, or sitting on a UI→data path, cannot be
 * "safe"/"low" no matter how few files import it. Escalation only: the floors
 * above never lower an entry, and the import-graph score itself stays
 * untouched.
 */
export function escalateForTraceImpact(info: BlastRadiusInfo): void {
  const t = info.traceImpact;
  if (!t) return;
  const e = traceEscalationFor(t);

  if (e.risk === "dangerous") info.changeRisk = "dangerous";
  else if (e.risk === "moderate" && info.changeRisk === "safe") info.changeRisk = "moderate";

  if (e.level === "high") {
    if (info.level === "low" || info.level === "medium") info.level = "high";
  } else if (e.level === "medium" && info.level === "low") {
    info.level = "medium";
  }
}

/**
 * Compute cross-tier impact and attach it to the existing blast entries.
 * Files with cross-tier reach but no import-graph presence (e.g. joined only
 * through synthetic HTTP/MQ edges) get a zero-scored entry appended so the
 * Blast Radius view still lists them. Returns the number of files annotated.
 */
export function attachTraceImpact(blastRadius: BlastRadiusInfo[], input: TraceImpactInput): number {
  const impacts = computeTraceImpact(input);
  if (impacts.size === 0) return 0;

  const seen = new Set<string>();
  for (const info of blastRadius) {
    const impact = impacts.get(info.filePath);
    if (!impact) continue;
    seen.add(info.filePath);
    info.traceImpact = impact;
    escalateForTraceImpact(info);
  }
  for (const [file, impact] of impacts) {
    if (seen.has(file)) continue;
    const info: BlastRadiusInfo = {
      filePath: file,
      directDependents: 0,
      transitiveDependents: 0,
      impactScore: 0,
      centrality: 0,
      level: "low",
      affectedFiles: [],
      transitiveFiles: [],
      dependsOn: [],
      exportedSymbols: [],
      changeRisk: "safe",
      maxDepth: 0,
      traceImpact: impact,
    };
    escalateForTraceImpact(info);
    blastRadius.push(info);
  }
  return impacts.size;
}
