import { routeSymbolName } from "./route-symbol.js";
import { normalizeRoutePath } from "./route-linker.js";
import { isSpecJoin } from "../types/analysis.js";
import type { ApiRouteLink, Confidence, FileAnalysis, Language, RouteInfo, SymbolDataAccess, SymbolLink } from "../types/analysis.js";
import { queueHoleKey } from "./data-access-graph.js";
import { keyOf, weakest } from "./symbol-graph.js";
import { dedupExactSymbolLinks, dedupSymbolLinksAppend } from "./symbol-dedup.js";
import { factsFor } from "./plugin-facts.js";
import { handlerMatches, methodAtRoute } from "./route-handler-scope.js";
import { classHolder } from "./class-nesting.js";

/**
 * Synthesize cross-tier symbol links from the api↔route join, so the Call
 * Traces graph crosses the HTTP boundary.
 *
 * `linkApiCallsToRoutes` joins an outbound api-call to the backend route
 * serving it — but as DATA (`apiRouteLinks`), not as call-graph edges. The
 * trace view is built purely from `symbolLinks`, so a frontend click handler's
 * trace dead-ended at `fetch()` and the backend handler's trace started fresh:
 * the two halves of the button→API→DB chain never met, and the transitive
 * entity back-propagation could not reach any frontend symbol.
 *
 * This pass turns each EXTRACTED/INFERRED api↔route link into a symbol link:
 *
 *   <frontend fn containing the call>  --"GET /api/orders"-->  <route handler>
 *
 * AMBIGUOUS links are skipped — the target is one of several candidate routes,
 * and a wrong edge would propagate entities into traces that never touch them
 * (same no-guess rule the symbol linker follows). The exception is a variant
 * (`ApiRouteLink.variant`): a URL that is one of several values (`edit ? "/x/update" : "/x/add"`)
 * reaches each route it names for certain on one branch, so every variant keeps its edge, AMBIGUOUS.
 *
 * Symbol resolution is structural, not language-specific:
 *  - source: innermost function/method whose span contains the call line;
 *  - target: innermost span at the route line (annotation-routed frameworks
 *    place the route ON the handler method — ASP.NET, Spring, CodeIgniter,
 *    Flask); else the route's `handler` name looked up in the target file,
 *    then project-wide when globally unique (Express's
 *    `router.post('/login', loginUser)` where loginUser lives in a
 *    controllers file) and the linker did not find the route to run
 *    something else (`ranInstead`).
 */

export interface SymbolSpan {
  symbol: string;
  line: number;
  endLine: number;
}

/** Function + qualified-method spans of one file, for innermost-span lookup. */
export function spansOf(a: FileAnalysis): SymbolSpan[] {
  const spans: SymbolSpan[] = [];
  for (const fn of a.functions ?? []) {
    spans.push({ symbol: fn.name, line: fn.line, endLine: fn.endLine });
  }
  for (const cls of a.classes ?? []) {
    for (const m of cls.methods ?? []) {
      spans.push({ symbol: `${cls.name}.${m.name}`, line: m.line, endLine: m.endLine });
    }
  }
  return spans;
}

/**
 * The narrowest span containing `line`, or `null` when no span covers it.
 *
 * Nested functions and methods produce overlapping spans; the narrowest one
 * is the symbol the reader is actually looking at.
 *
 * @param spans - Spans of one file, from `spansOf`
 * @param line - 1-based source line
 */
export function innermostAt(spans: SymbolSpan[], line: number): SymbolSpan | null {
  let best: SymbolSpan | null = null;
  let bestSpan = Infinity;
  for (const s of spans) {
    if (line >= s.line && line <= s.endLine) {
      const width = s.endLine - s.line;
      if (width < bestSpan) {
        bestSpan = width;
        best = s;
      }
    }
  }
  return best;
}

/**
 * Whether the route at `line` is declared ON the function `span` encloses it
 * with (an annotation, a decorator — the handler names that function, or the
 * route sits on its first line) rather than registered inside its body
 * (`r.GET("/clubs", h.ListClubs)` in `main`, a closure the plugin could not
 * read): only then is that function the route's handler.
 */
export function declaredOn(span: SymbolSpan, handler: string | null | undefined, line: number): boolean {
  return handler ? span.symbol.split(".").pop() === handler.split(".").pop() : line === span.line;
}

/**
 * The project's one function bearing a leaf name, as a symbol key — for a handler declared in another file than its
 * route. Unique-or-nothing: a name several functions bear answers null. The index is built on first use.
 */
export function uniqueSymbolByLeaf(analyses: readonly FileAnalysis[], spansFor: (a: FileAnalysis) => SymbolSpan[]): (leaf: string) => string | null {
  let index: Map<string, string[]> | null = null;
  return (leaf) => {
    if (!index) {
      index = new Map();
      for (const a of analyses) {
        for (const s of spansFor(a)) {
          const l = s.symbol.split(".").pop()!;
          (index.get(l) ?? index.set(l, []).get(l)!).push(keyOf(a.filePath, s.symbol));
        }
      }
    }
    const all = index.get(leaf) ?? [];
    return all.length === 1 ? all[0]! : null;
  };
}

/** The links that leave route symbols (`route:<METHOD> <path>`), by the route's symbol key: what its code calls or renders, no reference, no navigation. */
function linksOfRoutes(symbolLinks: readonly SymbolLink[]): Map<string, SymbolLink[]> {
  const out = new Map<string, SymbolLink[]>();
  for (const l of symbolLinks) {
    if (!l.sourceSymbol.startsWith("route:") || l.relation === "reference" || l.navigational) continue;
    const from = keyOf(l.sourceFile, l.sourceSymbol);
    (out.get(from) ?? out.set(from, []).get(from)!).push(l);
  }
  return out;
}

/** The middleware a route names: its own (`RouteInfo.middlewareCalls`) and what its router mounts (`inheritedMiddleware`). */
export function middlewareNames(route: RouteInfo): string[] {
  return [...(route.middlewareCalls ?? []), ...(route.inheritedMiddleware ?? []).flatMap((m) => m.calls)];
}

/** Where a route leads when it does not run the function bearing its handler's name: a route's own symbol. */
export interface RouteAnchor {
  file: string;
  symbol: string;
  line: number;
  /** The confidence of the join that led to another route's symbol. */
  confidence?: Confidence;
}

/**
 * Whether a route runs something else than `key`, the project's one function of its handler's name: the linker followed the
 * name from the route's file (`route:<METHOD> <path>` links on) and did not land on it. Answers the route symbol to start at
 * instead: the route's own, or, where a contract row joined the spelling a code route registers (`repo.ShowClub`, no
 * function's name), that code route's, which links on to the function.
 *
 * Null, the name stands, where the links say nothing else: there are none, they lead to the route's middleware, to a file
 * whose function is not named (`<component>`, `<setup>`), or to a value of that name (`export const listClubs =
 * clubs.listClubs.bind(clubs)`), whose function nobody states. A value is an answer when the route's file declares it no earlier than
 * the route (`export const { GET } = handlers` in a file whose place is the route; a registration comes after the value it
 * names) or it bears another name (an import's alias).
 *
 * A guess on the bare name that lands on `key` agrees with it. `sure` refuses it, for a link that claims more than the guess: a
 * name taken from a package is no function of the project. A receiver's method (`intake.Handle`) has no import to follow, so
 * there a guess is all the linker can offer. The indexes are built on first use.
 */
export function ranInstead(
  symbolLinks: readonly SymbolLink[],
  analyses: readonly FileAnalysis[],
): (route: RouteInfo & { filePath: string }, key: string, sure?: boolean) => RouteAnchor | null {
  let linksOf: Map<string, SymbolLink[]> | null = null;
  /** The route's links without those to its middleware. */
  const own = (route: RouteInfo & { filePath: string }): SymbolLink[] => {
    const links = (linksOf ??= linksOfRoutes(symbolLinks)).get(keyOf(route.filePath, routeSymbolName(route))) ?? [];
    const middleware = links.length === 0 ? [] : middlewareNames(route);
    return links.filter((l) => l.callName === route.handler || !middleware.includes(l.callName));
  };
  let analysisOf: Map<string, FileAnalysis> | null = null;
  const analysis = (file: string): FileAnalysis | undefined => (analysisOf ??= new Map(analyses.map((a) => [a.filePath, a]))).get(file);
  const declared = new Map<string, Set<string>>();
  const declares = (l: SymbolLink): boolean => {
    let names = declared.get(l.targetFile);
    if (!names) {
      const a = analysis(l.targetFile);
      declared.set(l.targetFile, (names = new Set(a ? [...spansOf(a).map((s) => s.symbol), ...(a.classes ?? []).map((c) => c.name)] : [])));
    }
    return names.has(l.targetSymbol) && !l.targetSymbol.startsWith("<");
  };
  const lands = (l: SymbolLink, key: string): boolean => keyOf(l.targetFile, l.targetSymbol) === key;
  const leafOf = (symbol: string): string => symbol.split(".").pop()!;

  return (route, key, sure = false) => {
    const self: RouteAnchor = { file: route.filePath, symbol: routeSymbolName(route), line: route.line };
    const guessable = !sure || !!route.handler?.includes(".");
    let found: RouteAnchor | null = null;
    for (const l of own(route)) {
      if (lands(l, key)) {
        if (guessable || l.confidence !== "AMBIGUOUS") return null;
        found ??= self;
      } else if (declares(l)) {
        found ??= self;
      } else if (isSpecJoin(l.strategy)) {
        const code = (analysis(l.targetFile)?.routes ?? []).filter((r) => r.kind === "api" && r.handler === l.targetSymbol && r.line === l.targetLine);
        const row = code.length === 1 ? { ...code[0]!, filePath: l.targetFile } : null;
        const on = row ? own(row).filter(declares) : [];
        if (on.some((o) => lands(o, key))) return null;
        if (row && on.length > 0) found ??= { file: l.targetFile, symbol: routeSymbolName(row), line: row.line, confidence: l.confidence };
      } else if (!l.targetSymbol.startsWith("<")) {
        const bound = l.targetFile === route.filePath && route.line <= l.targetLine;
        if (bound || leafOf(l.targetSymbol) !== leafOf(key.slice(key.indexOf("::") + 2))) found ??= self;
      }
    }
    return found;
  };
}

/** Spans in `spans` matching a bare handler name (`login` or `Auth.login`). */
export function byName(spans: SymbolSpan[], name: string): SymbolSpan[] {
  return spans.filter((s) => s.symbol === name || s.symbol.endsWith(`.${name}`));
}

/**
 * The function a handler NAME stands for, when the route or entry point does not sit on it: the one match of the name
 * in the declaring file, else the project's one function of that leaf name — a method when the handler names a
 * receiver (`h.List` is no free `List`). Several matches in the file answer null, never the project's guess.
 */
export function handlerKeyByName(
  file: string,
  spans: SymbolSpan[],
  handler: string,
  globalLookup: (leaf: string) => string | null,
): string | null {
  const local = byName(spans, handler);
  if (local.length >= 1) return local.length === 1 ? keyOf(file, local[0]!.symbol) : null;
  const global = globalLookup(handler.split(".").pop()!);
  return global && (!handler.includes(".") || global.split("::")[1]?.includes(".")) ? global : null;
}

/** What the API routes' own symbols (`routeSymbolName`) link to, each map keyed by the route's symbol key. */
export interface RouteOwnLinks {
  /** The routes that link to something they run: the handler the linker resolved, the calls of an inline body. */
  linkedRoutes: Set<string>;
  /** Every link that leaves a route. */
  linksFrom: Map<string, SymbolLink[]>;
  /** The middleware a route names (`middlewareNames`): a link to one says nothing about the route's handler. */
  middlewareOf: Map<string, Set<string>>;
}

/** The links that leave route symbols, told apart by whether they lead to what the route runs or to its middleware. */
export function routeOwnLinks(routes: ReadonlyArray<RouteInfo & { filePath: string }>, symbolLinks: readonly SymbolLink[]): RouteOwnLinks {
  const middlewareOf = new Map<string, Set<string>>();
  for (const r of routes) {
    const names = middlewareNames(r).filter((n) => n !== r.handler);
    if (r.kind === "api" && names.length) middlewareOf.set(keyOf(r.filePath, routeSymbolName(r)), new Set(names));
  }
  const linksFrom = linksOfRoutes(symbolLinks);
  const linkedRoutes = new Set<string>();
  for (const [k, links] of linksFrom) if (links.some((l) => !middlewareOf.get(k)?.has(l.callName))) linkedRoutes.add(k);
  return { linkedRoutes, linksFrom, middlewareOf };
}

/**
 * The symbol key of the function a route runs, read from the route and its file alone: the function the route is
 * declared ON (`innermostAt` + `declaredOn` — never the one that only registers it, a `main` calling
 * `r.GET("/clubs", h.List)`), else the handler name in the declaring file, else the project's one function of that
 * leaf name (`handlerKeyByName` where a function around it only registers it). A route carrying its own inline body's
 * calls and no handler runs that body, so no function. Shared by the data-flow pass and the vulnerable-reach pass, which
 * must agree on which function a route runs.
 *
 * @param route - A route row with its declaring file
 * @param spans - Spans of the route's file, from `spansOf`
 * @param globalLookup - `uniqueSymbolByLeaf` over the project
 * @param analysis - The route's file: a handler name it only nests out of the route's sight names no function here
 */
export function routeHandlerKey(
  route: { filePath: string; line: number; handler?: string | null; calls?: readonly unknown[] },
  spans: SymbolSpan[],
  globalLookup: (leaf: string) => string | null,
  analysis: FileAnalysis | undefined,
): string | null {
  if (!route.handler && (route.calls?.length ?? 0) > 0) return null;
  const at = innermostAt(spans, route.line);
  if (at) {
    if (declaredOn(at, route.handler, route.line)) return keyOf(route.filePath, at.symbol);
    if (!route.handler) return null;
    const own = handlerMatches(analysis, spans, route);
    return own && handlerKeyByName(route.filePath, own, route.handler, globalLookup);
  }
  if (!route.handler) return null;
  const local = handlerMatches(analysis, byName(spans, route.handler), route);
  if (!local) return null;
  return local.length >= 1 ? keyOf(route.filePath, local[0]!.symbol) : globalLookup(route.handler);
}

/**
 * Turn every unambiguous api↔route link into a `SymbolLink` from the function
 * making the call to the handler serving the route (see the module comment).
 *
 * @param links - The `apiRouteLinks` produced by the route linker
 * @param analyses - Every file analysis, used to locate the symbols on both ends
 * @returns New symbol links, one per resolvable link; never mutates `links`
 */
export function synthesizeApiRouteSymbolLinks(
  links: ApiRouteLink[],
  analyses: FileAnalysis[],
  /**
   * The symbol links so far: a handler another file declares yields to what the route's own link found (`ranInstead`), and a
   * service-tied contract row (gRPC) goes on to the handler its spec join found.
   */
  symbolLinks: readonly SymbolLink[] = [],
): SymbolLink[] {
  if (links.length === 0) return [];

  const spanCache = new Map<string, SymbolSpan[]>();
  const fileOf = new Map<string, FileAnalysis>();
  for (const a of analyses) fileOf.set(a.filePath, a);
  const spansFor = (filePath: string): SymbolSpan[] => {
    let spans = spanCache.get(filePath);
    if (!spans) {
      const a = fileOf.get(filePath);
      spans = a ? spansOf(a) : [];
      spanCache.set(filePath, spans);
    }
    return spans;
  };

  // Project-wide handler-name index, built lazily — only Express-style repos
  // (handler defined in another file) ever need it.
  let globalByName: Map<string, Array<{ file: string; span: SymbolSpan }>> | null = null;
  const globalLookup = (name: string) => {
    if (!globalByName) {
      globalByName = new Map();
      for (const a of analyses) {
        for (const s of spansFor(a.filePath)) {
          const leaf = s.symbol.split(".").pop()!;
          let arr = globalByName.get(leaf);
          if (!arr) globalByName.set(leaf, (arr = []));
          arr.push({ file: a.filePath, span: s });
        }
      }
    }
    const candidates = globalByName.get(name) ?? [];
    // Unique-or-nothing: a name defined in several files is not guessable.
    return candidates.length === 1 ? candidates[0]! : null;
  };

  const instead = ranInstead(symbolLinks, analyses);

  let specJoins: Map<string, SymbolLink> | null = null;
  const specJoinOf = (file: string, routeSymbol: string): SymbolLink | undefined => {
    if (!specJoins) {
      specJoins = new Map();
      for (const l of symbolLinks) if (isSpecJoin(l.strategy)) specJoins.set(`${l.sourceFile}\0${l.sourceSymbol}`, l);
    }
    return specJoins.get(`${file}\0${routeSymbol}`);
  };

  // A base-class method's request resolved for one subclass is that
  // subclass's inherited member making it: `TrainingPlanAPI.createOne` in the
  // subclass's file, not the `BaseCRUDAPI.createOne` every subclass shares —
  // else a click on any subclass would reach every subclass's route.
  let classes: Map<string, FileAnalysis[]> | null = null;
  const classesNamed = (name: string): FileAnalysis[] => {
    if (!classes) {
      classes = new Map();
      for (const a of analyses) for (const c of a.classes ?? []) (classes.get(c.name) ?? classes.set(c.name, []).get(c.name)!).push(a);
    }
    return classes.get(name) ?? [];
  };
  const subclassMember = (link: ApiRouteLink & { viaSubclass?: string }, baseSymbol: string): { file: string; symbol: string; line: number } | null => {
    if (!link.viaSubclass) return null;
    const project = fileOf.get(link.source)?.projectId;
    const files = classesNamed(link.viaSubclass).filter((a) => a.projectId === project);
    if (files.length !== 1) return null;
    const cls = files[0]!.classes.find((c) => c.name === link.viaSubclass)!;
    // The subclass's own override when it has one (it calls `super.<name>`): the trace starts there.
    const name = baseSymbol.split(".").pop()!;
    const own = cls.methods.find((m) => m.name === name);
    return { file: files[0]!.filePath, symbol: `${link.viaSubclass}.${name}`, line: own?.line ?? cls.line };
  };

  // Whether every class of the name in the source's project is one a function declares (a test callback's own):
  // no caller outside that function reaches its inherited members.
  const onlyFunctionOwn = (link: ApiRouteLink & { viaSubclass?: string }): boolean => {
    if (!link.viaSubclass) return false;
    const project = fileOf.get(link.source)?.projectId;
    let seen = false;
    for (const a of classesNamed(link.viaSubclass)) {
      if (a.projectId !== project) continue;
      for (const c of a.classes) {
        if (c.name !== link.viaSubclass) continue;
        if (!classHolder(a, c)) return false;
        seen = true;
      }
    }
    return seen;
  };

  const out: SymbolLink[] = [];
  // One trace edge per subclass a fanned-out base request was resolved for.
  // A subclass the hop cannot pin to one class starts on the base method every subclass shares, where its callers
  // link (two files declare a class of its name). One whose name is only test callbacks' own classes would make the
  // base reach the route for them alone: where another subclass of the link pins, that hop is left out.
  const hops = links.flatMap((l): Array<ApiRouteLink & { viaSubclass?: string }> => {
    if (!l.viaSubclasses?.length) return [l];
    const all = l.viaSubclasses.map((v) => ({ ...l, viaSubclass: v }));
    if (all.length === 1) return all;
    const src = innermostAt(spansFor(l.source), l.sourceLine);
    const pinned = src ? all.filter((h) => subclassMember(h, src.symbol)) : [];
    return pinned.length > 0 ? all.filter((h) => pinned.includes(h) || !onlyFunctionOwn(h)) : all;
  });
  for (const link of hops) {
    if (link.confidence === "AMBIGUOUS" && !link.variant) continue;

    let src = innermostAt(spansFor(link.source), link.sourceLine);
    if (!src) continue; // top-level call (module scope) — no trace symbol to anchor
    let sourceFile = link.source;
    let sourceLine = link.sourceLine;
    const member = subclassMember(link, src.symbol);
    if (member) {
      sourceFile = member.file;
      sourceLine = member.line;
      src = { symbol: member.symbol, line: member.line, endLine: member.line };
    }

    // Target: enclosing span at the route line, else handler-name resolution.
    let targetFile = link.target;
    let confidence = link.confidence;
    let tgt = innermostAt(spansFor(link.target), link.targetLine);
    // The route the link landed on: by line, path and method (a CRUD set anchored on
    // its class's line shares one path), else by line and path, else the one route at
    // that line serving the call's method (the link's path can be the one the
    // call reached it by — a version alias, a forwarded prefix).
    const routeRow = () => {
      const atLine = (fileOf.get(link.target)?.routes ?? []).filter((r) => r.kind === "api" && r.line === link.targetLine);
      // The link states the path with `{param}` holes where the row has `:param` (or a framework's own): the same route.
      let want: string | undefined;
      const onPath = atLine.filter((r) => r.path === link.routePath || normalizeRoutePath(r.path) === (want ??= normalizeRoutePath(link.routePath)));
      const byPath = onPath.find((r) => link.method && r.httpMethod === link.method) ?? onPath.find((r) => r.httpMethod === null) ?? onPath[0];
      if (byPath) return byPath;
      const byMethod = atLine.filter((r) => !link.method || r.httpMethod === link.method);
      return byMethod.length === 1 ? byMethod[0] : undefined;
    };
    // The enclosing span is the handler for an annotated method (`@GetMapping`
    // on `getUser`); for a route REGISTERED inside a function — Go's
    // `func RegisterTaskRoutes(api) { Register(api, op, tasksRead) }`, an
    // Express `setupRoutes(app)` — it is the registrar, which never calls the
    // handler. The route's own `route:<METHOD> <path>` symbol links to what it
    // runs, so anchor there.
    // A route with no handler that carries its own body's calls (an inline
    // closure), or sits below the first line of the function around it, is
    // that route symbol too.
    if (tgt && (!declaredOn(tgt, link.handler, link.targetLine) || (!link.handler && (routeRow()?.calls?.length ?? 0) > 0))) {
      const route = routeRow();
      if (route) tgt = { symbol: routeSymbolName(route), line: route.line, endLine: route.line };
    }
    // A service-tied contract's rpc is served by the class tied to its service — the one its spec join found —
    // never by a function that merely bears the rpc's name; without a join the trace ends on the route's symbol.
    const tied = factsFor(fileOf.get(link.target)?.language as Language)?.handlerByServiceTie;
    if (!tgt && tied) {
      const route = routeRow();
      const join = route && specJoinOf(link.target, routeSymbolName(route));
      if (join) {
        tgt = { symbol: join.targetSymbol, line: join.targetLine, endLine: join.targetLine };
        targetFile = join.targetFile;
      }
    }
    if (!tgt && link.handler && !tied) {
      const local = handlerMatches(fileOf.get(link.target), byName(spansFor(link.target), link.handler), { handler: link.handler, line: link.targetLine });
      // null: imported, or a namesake the route does not see. The route's own symbol links to what it runs.
      if (local === null) {
        const route = routeRow();
        if (route) tgt = { symbol: routeSymbolName(route), line: route.line, endLine: route.line };
      } else if (local.length >= 1) {
        tgt = local[0]!; // same-file: first match (duplicates within a file are rare)
      } else {
        // A name another file declares. Where the linker found the route to run something else, a route's symbol leads there.
        const global = globalLookup(link.handler);
        const route = global && routeRow();
        const other = global && route ? instead({ ...route, filePath: link.target }, keyOf(global.file, global.span.symbol), true) : null;
        if (other) {
          tgt = { symbol: other.symbol, line: other.line, endLine: other.line };
          targetFile = other.file;
          if (other.confidence) confidence = weakest(confidence, other.confidence);
        } else if (global) {
          tgt = global.span;
          targetFile = global.file;
        }
      }
    }
    if (!tgt) {
      // An inline handler (`router.get("/profiles/:u", auth.optional, async (req, res) => …)`,
      // the ordinary Express style) has no named span at the route line, and
      // `handler` holds the middleware's name. The route's own synthetic
      // symbol is still there: `symbol-linker` mints `route:<METHOD> <path>`
      // for every route and links it to whatever the route runs — the same
      // anchor `computeDataFlows` uses. Without it the trace, and every
      // screen's reach, stopped at the HTTP boundary of such backends.
      const route = routeRow();
      if (route) tgt = { symbol: routeSymbolName(route), line: route.line, endLine: route.line };
    }
    if (!tgt) continue;
    // The one overload the route is written on answers the request, none of its siblings.
    const served = targetFile === link.target ? fileOf.get(targetFile) : undefined;
    const on = served && methodAtRoute(served, tgt.symbol.slice(tgt.symbol.lastIndexOf(".") + 1), link.targetLine);
    const chosen = !!on?.declared && on.overloaded && on.fn.line === tgt.line;
    // A self-edge (route handler calling its own endpoint) adds no trace value.
    if (sourceFile === targetFile && src.symbol === tgt.symbol) continue;

    out.push({
      sourceFile,
      sourceSymbol: src.symbol,
      sourceLine,
      callName: `${link.method ?? "HTTP"} ${link.routePath}`,
      targetFile,
      targetSymbol: tgt.symbol,
      targetLine: tgt.line,
      confidence,
      strategy: "api-route",
      relation: "http",
      ...(chosen ? { chosen: true as const } : {}),
    });
  }
  return out;
}

/** Receiver heads naming the instance itself, across languages. */
export const SELF_CALL = /^(?:this|self|super|\$this|Self|base|MyBase|Me)(?:\(\))?(?:\.|->|::)/;

/** Longest run of self-calls followed inside a base class to its per-subclass request. */
const MAX_INHERITED_DEPTH = 4;

/**
 * Calls that landed on an inherited method (`SymbolLink.viaType`) move onto
 * the receiver class's own member when the HTTP pass gave that member an edge
 * of its own (a base request resolved per subclass, above): the click on a
 * meal plan reaches the meal-plan route, not every CRUD route. A base method
 * that reaches such a request only through its own `this.list()` gets a copy
 * on the subclass (`UsersService.listAll` → `UsersService.list` → route),
 * made only where it leads to one; a method the subclass overrides is where
 * its self-call dispatches. Then the in-memory `viaType` fields are dropped
 * from every link. Mutates `links`; returns the copied edges.
 */
export function moveInheritedCallsToSubclasses(
  links: SymbolLink[],
  httpLinks: readonly SymbolLink[],
  analyses: readonly FileAnalysis[] = [],
): SymbolLink[] {
  const members = new Map<string, number>();
  for (const h of httpLinks) members.set(`${h.sourceFile}::${h.sourceSymbol}`, h.sourceLine);
  const added: SymbolLink[] = [];
  if (members.size > 0 && links.some((l) => l.viaType)) {
    const outgoing = new Map<string, SymbolLink[]>();
    for (const l of links) {
      if (l.relation === "reference") continue;
      const k = `${l.sourceFile}::${l.sourceSymbol}`;
      (outgoing.get(k) ?? outgoing.set(k, []).get(k)!).push(l);
    }
    const fileOf = new Map(analyses.map((a) => [a.filePath, a]));
    const classIn = (file: string, name: string) => fileOf.get(file)?.classes.find((c) => c.name === name);
    // `reaches`: the member makes the subclass's own request, or a copy leading to one.
    type Member = { symbol: string; line: number; reaches: boolean };
    const memo = new Map<string, Member | null>();
    const onSubclass = (cls: string, clsFile: string, baseFile: string, baseSymbol: string, depth: number): Member | null => {
      const method = baseSymbol.slice(baseSymbol.lastIndexOf(".") + 1);
      const symbol = `${cls}.${method}`;
      const own = members.get(`${clsFile}::${symbol}`);
      if (own !== undefined) return { symbol, line: own, reaches: true };
      const decl = classIn(clsFile, cls);
      const override = decl?.methods.find((m) => m.name === method);
      if (override) return depth > 0 ? { symbol, line: override.line, reaches: false } : null;
      const key = `${clsFile}::${symbol}`;
      if (memo.has(key)) return memo.get(key)!;
      memo.set(key, null);
      if (depth >= MAX_INHERITED_DEPTH || !baseSymbol.includes(".")) return null;
      const outs = outgoing.get(`${baseFile}::${baseSymbol}`) ?? [];
      const via = outs.map((o) => (SELF_CALL.test(o.callName) && o.targetSymbol.includes(".") ? onSubclass(cls, clsFile, o.targetFile, o.targetSymbol, depth + 1) : null));
      if (!via.some((v) => v?.reaches)) return null;
      const line = decl?.line ?? 1;
      outs.forEach((o, i) => {
        const v = via[i];
        added.push({ ...o, sourceFile: clsFile, sourceSymbol: symbol, sourceLine: line, ...(v ? { targetFile: clsFile, targetSymbol: v.symbol, targetLine: v.line } : {}) });
      });
      const hit = { symbol, line, reaches: true };
      memo.set(key, hit);
      return hit;
    };
    for (const l of links) {
      if (!l.viaType || !l.viaTypeFile) continue;
      const hit = onSubclass(l.viaType, l.viaTypeFile, l.targetFile, l.targetSymbol, 0);
      if (!hit?.reaches) continue;
      l.targetFile = l.viaTypeFile;
      l.targetSymbol = hit.symbol;
      l.targetLine = hit.line;
    }
  }
  for (const l of [...links, ...added]) {
    delete l.viaType;
    delete l.viaTypeFile;
  }
  return added;
}

/**
 * The finished call links joined with the HTTP-pass links and the inherited-call copies, each link listed once.
 * Moving an inherited call retargets it and drops `viaType`, which can make two links alike that the dedupe key
 * had kept apart (one call reached on two subclasses, neither with a request of its own): the whole list is
 * then cleared of exact copies only (same line, call name and target line: two calls on two lines stay two);
 * otherwise only what is appended is deduped.
 */
export function joinInheritedAndHttpLinks(links: SymbolLink[], httpLinks: readonly SymbolLink[], analyses: readonly FileAnalysis[]): SymbolLink[] {
  const hadViaType = links.some((l) => l.viaType);
  const inherited = moveInheritedCallsToSubclasses(links, httpLinks, analyses);
  if (hadViaType) return dedupExactSymbolLinks([...links, ...inherited, ...httpLinks]);
  return httpLinks.length > 0 ? dedupSymbolLinksAppend(links, [...inherited, ...httpLinks]) : links;
}

/**
 * Synthesize publisher→consumer symbol links across a message broker, from the
 * queue attributions `attributeDataAccessToSymbols` produced: a publish and a
 * consume naming the SAME destination (exchange/queue/topic label) form a flow
 * edge, so a trace follows the message — click → API → handler → publish →
 * consumer → DB write. Labels that resolve only at runtime differ textually
 * and produce no edge (correct: no evidence they meet).
 */
export function synthesizeQueueSymbolLinks(rows: SymbolDataAccess[]): SymbolLink[] {
  // A destination is its broker + address: `matches` on Kafka is not `matches` on RabbitMQ.
  const destKey = (r: SymbolDataAccess): string => `${r.broker ?? "?"}::${queueHoleKey(r.datastore ?? "")}`;
  const consumersByDest = new Map<string, SymbolDataAccess[]>();
  for (const r of rows) {
    if (r.access !== "queue-consume" || !r.datastore) continue;
    const key = destKey(r);
    let arr = consumersByDest.get(key);
    if (!arr) consumersByDest.set(key, (arr = []));
    arr.push(r);
  }
  if (consumersByDest.size === 0) return [];

  const out: SymbolLink[] = [];
  for (const pub of rows) {
    if (pub.access !== "queue-publish" || !pub.datastore) continue;
    for (const con of consumersByDest.get(destKey(pub)) ?? []) {
      if (pub.file === con.file && pub.symbol === con.symbol) continue;
      out.push({
        sourceFile: pub.file,
        sourceSymbol: pub.symbol,
        sourceLine: pub.sites[0]?.line ?? pub.symbolLine,
        ...(pub.sites.length > 1 ? { alsoAt: pub.sites.slice(1).map(({ line }) => ({ line, confidence: "INFERRED" as const })) } : {}),
        callName: `MQ ${pub.datastore}`,
        targetFile: con.file,
        targetSymbol: con.symbol,
        targetLine: con.symbolLine,
        confidence: "INFERRED",
        strategy: "queue",
        relation: "mq",
      });
    }
  }
  return out;
}
