import { routeSymbolName } from "./route-symbol.js";
import type { EntryPointInfo,
  DataEffectKind,
  DataFlowPath,
  FileAnalysis,
  FlowHop,
  HandedNeed,
  ReachedEffect,
  RouteInfo,
  ScreenInfo,
  SymbolDataAccess,
  SymbolLink,
  SymbolReachSummary,
} from "../types/analysis.js";
import { buildSymbolAdjacency, edgeKey, fileOf, keyOf, nodeKey, stateNode, strongerFirst, usageGate } from "./symbol-graph.js";
import { besides, declaredName, type DeclarationNodes } from "./declaration-nodes.js";
import { handedCalls } from "./handed-calls.js";
import { byName, innermostAt, routeHandlerKey, routeOwnLinks, spansOf, uniqueSymbolByLeaf, type SymbolSpan, type RouteOwnLinks } from "./api-route-symbol-links.js";
import { byOrdinal } from "./ordinal.js";

/**
 * Transitive data-access propagation ("dataflow-lite").
 *
 * The engine already attributes each data-access effect (DB op, queue I/O,
 * outbound api-call) to the function that DIRECTLY performs it. This pass
 * answers the question direct attribution can't: which functions *transitively*
 * reach an effect through the call graph — so a controller that calls a
 * repository that writes the DB is shown to (transitively) touch the DB.
 *
 * It is call-graph reachability, NOT value/alias/branch-aware taint: it
 * propagates an effect along the graph as a per-function summary; it runs over the SAME symbol-link edges the
 * Call Traces / trace-impact passes walk (regular links + synthetic HTTP/MQ
 * links), reusing {@link buildSymbolAdjacency}.
 *
 * Honest limits: a conditionally-executed call is treated as always reachable
 * (over-approximates "reaches a DB write"); recursion/cycles collapse (all
 * members of a cycle share one reach set); it under-approximates where the call
 * graph is incomplete (unresolved dynamic dispatch). Transitive edges are marked
 * INFERRED; direct effects stay EXTRACTED. A caller that reaches an effect only
 * across a name-guess link (an AMBIGUOUS `unique-global*` / `route-scan` edge)
 * is AMBIGUOUS — a path is as sure as its weakest link, and one guessed edge
 * must not read like a chain of resolved calls.
 *
 * The walk is a reverse BFS per (effect, resource) from each direct DB, queue or api-call effect over the
 * symbol links.
 *
 * Type-parameter tables: a read whose table is a class type parameter (`DataSourceInfo.entityTypeParameter`) is
 * bound first. A call inside the class keeps the parameter; a link's in-memory `typeArgs` (from the receiver's
 * written type, a subclass's closed base or a route owner) moves it to the caller's parameter or ends it at the
 * first caller naming a type, seeding an ordinary effect at that distance. An unbound caller ends nothing.
 *
 * Handed functions: past a call of a parameter (`SymbolLink.handed`) the walk carries which function is still to be handed,
 * and only the callers that hand it over go on; one nothing is known of goes on as AMBIGUOUS.
 *
 * Declarations: the overloads of a name, and local functions of one name, are a node each (`declaration-nodes.ts`); a step
 * between two of them is no hop, and a row is the name's again.
 *
 * Usage gate: a walk back through a dispatch to a component's user (`SymbolLink.viaUsage`: an emit,
 * callback-prop call or dialog close, tagged with the parent's binding site) continues only into the files
 * binding it there. A file using the child (importing, rendering — a `dispatch:renders` `(reference)` link —,
 * calling through a template ref, binding any event) leads out through its own bindings only, none when it binds
 * that event nowhere. A tag spreading props or listeners into it (`dispatch:renders-open`) states no binding and
 * keeps every one; a subclass of the child, or a file with no sign of using it, leads out through every binding.
 * A handler drilled through a middle component carries the chain of binding sites (`UsageSite.through`), and the
 * walk follows it up file by file, so only the page that bound the handler is reached. The MCP trace walk,
 * `clarifydoc seq`, the screen-spec export and trace impact use the same gate forward. A page rendering a shared dialog never reaches another page's
 * handler through it: the dialog's own symbol still reaches every binding (blast radius and MCP walks are
 * context-insensitive), but its SCREEN's data flow lists only what its own code reaches. An effect reached only
 * through a bound emit or callback is `ReachedEffect.viaBinding`, sorted after the symbol's own effects so
 * `EFFECTS_CAP` never drops them, and left out of the screen's flows; each parent's screen keeps the effects its
 * binding brings in. A dispatch link is no dependency: the component graph (`enrichGraphFromSymbolLinks`) and
 * component launches leave `viaUsage` links out.
 *
 * Routes: a route's flows are its own symbol's reach; a route whose symbol links nowhere falls back to the
 * function around its line only when the route is declared ON it (`declaredOn` in
 * `api-route-symbol-links.ts`), never the function registering it. `RouteInfo.registrar` (the function whose
 * body declares a route operation) is part of `routeIdentityKey` and of the route's symbol (`routeSymbolName`:
 * `route:GET /items @registerClubs`); every core site naming a route's symbol goes through it, and `routeAnchor`
 * (the call-graph symbol of a routeMap row) takes `registrar` too, so a registrar's row anchors on its own
 * `@registrar` symbol only.
 *
 * Middleware reads: what a router's middleware reads at request time is the route's. A plugin lists the
 * functions its registration names (`RouteInfo.middlewareCalls`, the route's own group only), the linker
 * resolves them as it does a handler (a link from the route's symbol), and a flow leaving the route through one
 * carries `viaMiddleware`; what the handler reaches as well is the handler's. A middleware a function-mounted route inherits from its mount site is
 * `RouteInfo.inheritedMiddleware` (names with the file each mount is written in), resolved in THAT file and
 * re-anchored on the route's symbol. A name the file's import binds resolves through it
 * (`resolveMiddlewareName`), never by a leaf name across the project; a dependency's callable reads what it
 * reads whether or not its name says it checks the caller. A bootstrap's global guards (the
 * `nest-global-guards` fact) give every API route of the sub-project the guards as middleware and auth,
 * `inheritedMiddleware` naming the bootstrap file.
 */

/** Depth cap on transitive propagation (mirrors blast-radius's depth-8 idiom). */
const MAX_DEPTH = 8;
/** Functions still to be handed that one path carries; past it the path is a guess. */
const MAX_NEEDS = 4;
const NOTHING_NEEDED: { needs: readonly HandedNeed[]; unknown: boolean } = { needs: [], unknown: false };
/** Per-symbol stored-effects cap; `effectCounts` keeps the true totals. */
const EFFECTS_CAP = 32;
/** What a cap leaves out first. */
const guessLast = (a: { confidence?: string }, b: { confidence?: string }): number =>
  Number(a.confidence === "AMBIGUOUS") - Number(b.confidence === "AMBIGUOUS");

/** An outbound api-call attributed to its containing symbol (see attributeApiCallsToSymbols). */
export interface SymbolApiCallAccess {
  file: string;
  symbol: string;
  /** The api target/URL the call reaches. */
  resource: string;
  /** The lines of the calls, which tell the declaration where the file has several of the name. */
  lines?: number[];
}

/**
 * Attribute each outbound `api-call` data source to the function/method that
 * contains it (innermost enclosing span), so outbound HTTP participates in the
 * reach propagation exactly as DB/queue effects do. Mirrors the symbol keying of
 * `attributeDataAccessToSymbols` (`Class.method` | `fn`). Top-level calls with
 * no enclosing symbol are dropped (no trace symbol to attach to); duplicate
 * (file, symbol, resource) rows are collapsed. No new parsing — the api-call
 * data sources are already extracted per file. `projectCalls` are the calls a
 * project pass added with no per-file row (client proxies, gRPC stubs,
 * generated clients); a row at a line that already has a per-file api-call is
 * skipped, so those keep the target they were extracted with.
 */
export function attributeApiCallsToSymbols(
  analyses: FileAnalysis[],
  projectCalls: ReadonlyArray<{ filePath?: string; line: number; target?: string | null }> = [],
): SymbolApiCallAccess[] {
  const out: SymbolApiCallAccess[] = [];
  const seen = new Map<string, number[]>();
  const perFileLines = new Set<string>();
  const spansByFile = new Map<string, ReturnType<typeof spansOf>>();
  const attribute = (file: string, spans: ReturnType<typeof spansOf>, line: number, target: string | null | undefined) => {
    const resource = (target ?? "").trim();
    if (!resource) return;
    const at = innermostAt(spans, line);
    if (!at) return; // module-level call — no trace symbol to attach to
    const key = `${file} ${at.symbol} ${resource}`;
    const known = seen.get(key);
    if (known) { known.push(line); return; }
    const lines = [line];
    seen.set(key, lines);
    out.push({ file, symbol: at.symbol, resource, lines });
  };
  // A per-file target with a hole the project pass filled (`${routes.preferences}` → `/api/groups/preferences`)
  // is reached as the filled URL, when one project call sits at that line.
  const projectAt = new Map<string, Array<string | null | undefined>>();
  for (const c of projectCalls) {
    if (!c.filePath) continue;
    const k = `${c.filePath}:${c.line}`;
    (projectAt.get(k) ?? projectAt.set(k, []).get(k)!).push(c.target);
  }
  for (const a of analyses) {
    const spans = spansOf(a);
    if (spans.length === 0) continue;
    spansByFile.set(a.filePath, spans);
    for (const ds of a.dataSources ?? []) {
      if (ds.kind !== "api-call") continue;
      const k = `${a.filePath}:${ds.line}`;
      perFileLines.add(k);
      const filled = ds.target?.includes("${") ? projectAt.get(k) : undefined;
      attribute(a.filePath, spans, ds.line, filled?.length === 1 && filled[0] ? filled[0] : ds.target);
    }
  }
  for (const c of projectCalls) {
    if (!c.filePath || perFileLines.has(`${c.filePath}:${c.line}`)) continue;
    const spans = spansByFile.get(c.filePath);
    if (spans) attribute(c.filePath, spans, c.line, c.target);
  }
  return out;
}

/**
 * Inputs to `computeSymbolReach`: the call graph and every directly attributed
 * effect that propagation starts from.
 */
export interface SymbolReachInput {
  symbolLinks: readonly SymbolLink[];
  /** The declarations of the names a file declares several times: the walk passes through one node for each of them. */
  declarations?: DeclarationNodes;
  /** DB + queue effects, direct-attributed (from attributeDataAccessToSymbols). */
  symbolDataAccess: SymbolDataAccess[];
  /** Outbound api-call effects, direct-attributed (from attributeApiCallsToSymbols). */
  apiCallAccess?: SymbolApiCallAccess[];
  /**
   * `${file}::${line}::${entity}` (lowercased; a write wins), else
   * `${file}::${line}`, → read/write for DB access sites the plugins could
   * classify (ORM verb) plus any `db-write` mutation line. Splits the coarse
   * `db` effect into `db-read`/`db-write`; a site absent from the map stays the
   * coarse `db` effect (honest "unclassified"). Built in the analyzer so core
   * never inspects method names.
   */
  dbAccessByLine?: Map<string, "read" | "write">;
  /**
   * Reads whose table is a type parameter of the performing method's class
   * (see `attributeGenericDataAccess`). Each is bound along the call chain
   * through the links' `typeArgs` and becomes an ordinary effect at the first
   * caller that closes the parameter over a concrete type.
   */
  genericDataAccess?: GenericDataAccess[];
  /**
   * What each route's own symbol links to (`routeOwnLinks`): past the cap of a route's list, what the route runs itself
   * stays before what its middleware reaches, which stands nearer and is the same on every route it guards.
   */
  routeLinks?: Pick<RouteOwnLinks, "linksFrom" | "middlewareOf">;
  /** A class's own type parameters, in order (`file`, class name). */
  typeParametersOf?: (file: string, className: string) => readonly string[] | undefined;
  /** The resource name a bound type argument reaches as (the ER node it matches). */
  canonicalEntity?: (raw: string) => string;
}

/** A database access whose entity is the `parameter`-th type parameter of the class declaring `symbol`. */
export interface GenericDataAccess {
  file: string;
  symbol: string;
  parameter: number;
  access?: "read" | "write";
  line?: number;
}

/**
 * Attribute each `database` row whose table is a class type parameter
 * (`DataSourceInfo.entityTypeParameter`) to its innermost method, with the
 * parameter's position in that method's class.
 */
export function attributeGenericDataAccess(analyses: FileAnalysis[]): GenericDataAccess[] {
  const out: GenericDataAccess[] = [];
  for (const a of analyses) {
    const rows = (a.dataSources ?? []).filter((ds) => ds.kind === "database" && ds.entityTypeParameter);
    if (rows.length === 0) continue;
    const spans = spansOf(a);
    for (const ds of rows) {
      const at = innermostAt(spans, ds.line);
      const dot = at ? at.symbol.lastIndexOf(".") : -1;
      if (!at || dot <= 0) continue;
      const cls = a.classes.find((c) => c.name === at.symbol.slice(0, dot));
      const parameter = cls?.typeParameters?.indexOf(ds.entityTypeParameter!) ?? -1;
      if (parameter < 0) continue;
      out.push({ file: a.filePath, symbol: at.symbol, parameter, line: ds.line, ...(ds.access ? { access: ds.access } : {}) });
    }
  }
  return out;
}

interface Seed {
  key: string;
  kind: DataEffectKind;
  resource: string;
  originFile: string;
  originSymbol: string;
  /** Hops from the origin already walked (a bound generic access); 0 for a direct one. */
  dist?: number;
  /** For a bound generic access: the hops below `key` down to the performing method. */
  tail?: FlowHop[];
  /** A bound generic access: the effect is `ReachedEffect.typeArgument`. */
  bound?: true;
  /** A bound generic access that crossed a link resting on one of several tied overloads: its path is AMBIGUOUS. */
  guessed?: true;
}

/** `List<Club>?`, `League.Club[]` → `Club`; null when not a plain type name. */
function boundTypeName(arg: string): string | null {
  const bare = arg.replace(/<.*$/s, "").replace(/(?<![?\[\]\s])[?\[\]\s]+$/, "").split(/\.|::/).pop() ?? "";
  return /^[A-Z]\w*$/.test(bare) ? bare : null;
}

const symbolOf = (key: string): string => key.slice(key.indexOf("::") + 2);

/**
 * Compute, for every symbol, the set of data-access effects it reaches through
 * the call graph (directly at distance 0, transitively at distance ≥ 1).
 */
export function computeSymbolReach(input: SymbolReachInput): SymbolReachSummary[] {
  return computeSymbolReachWithWitness(input).reach;
}

/** Witness paths of a reach computation (see `computeSymbolReachWithWitness`). */
export interface ReachWitness {
  /**
   * The call path by which the symbol `key` reaches the effect (kind,
   * resource): `key` first, the performing function last, each hop but the
   * last with the line of the call that leads on. Null when it does not reach it.
   */
  pathOf(key: string, kind: DataEffectKind, resource: string): FlowHop[] | null;
}

/**
 * `computeSymbolReach`, keeping the walk's parent pointers so a reached effect
 * can name the functions it passes through — "reaches `audit_log` in 4 hops"
 * is checkable only when the 4 are named.
 */
export function computeSymbolReachWithWitness(input: SymbolReachInput): { reach: SymbolReachSummary[]; witness: ReachWitness } {
  const { declarations } = input;
  const links = declarations ? declarations.split(input.symbolLinks, "AMBIGUOUS") : input.symbolLinks;
  const nodesAt = (file: string, symbol: string, line?: number): readonly string[] => declarations?.at(file, symbol, line) ?? [symbol];
  const { reverse, confidence: edgeConfidence, callLine } = buildSymbolAdjacency(links);
  const beside = declarations ? besides(reverse) : new Map<string, string[]>();
  // A walk back through a child's emit returns only to the usages that bind it (`UsageGate`): its nodes are
  // (symbol, state) pairs, `stateNode`, and a symbol is reached at the first of them.
  const gate = usageGate(links);
  // A function called through a parameter is run for the callers that hand it over (`SymbolLink.handed`): past such a call
  // the walk carries what is still to be handed, and each caller of the function that takes it answers.
  const held = handedCalls(links, declarations);
  // (kind, resource) → reached node → the node it was reached from.
  const parents = new Map<string, Map<string, string | null>>();
  // (kind, resource) → reached symbol → the node it was first reached as.
  const firstNodes = new Map<string, Map<string, string>>();
  // (kind, resource) → a bound generic access's root → the hops below it.
  const tails = new Map<string, Map<string, FlowHop[]>>();
  const witness: ReachWitness = {
    pathOf(key, kind, resource) {
      const parent = parents.get(`${kind} ${resource}`);
      const start = firstNodes.get(`${kind} ${resource}`)?.get(key) ?? key;
      if (!parent?.has(start)) return null;
      const hops: FlowHop[] = [];
      // The overloads of a name a path passes through are one hop, the last of them.
      const push = (hop: FlowHop): void => {
        const last = hops[hops.length - 1];
        if (last && last.file === hop.file && last.symbol === hop.symbol) hops.pop();
        hops.push(hop);
      };
      for (let node: string | null | undefined = start; node && hops.length <= MAX_DEPTH; node = parent.get(node)) {
        const cur = nodeKey(node);
        const nextNode = parent.get(node);
        const next = nextNode ? nodeKey(nextNode) : null;
        const hop: FlowHop = { file: fileOf(cur), symbol: declaredName(symbolOf(cur)) };
        const line = next ? callLine.get(edgeKey(cur, next)) : undefined;
        if (line !== undefined) hop.line = line;
        push(hop);
        const tail = next ? undefined : tails.get(`${kind} ${resource}`)?.get(cur);
        if (tail) {
          const below = callLine.get(edgeKey(cur, keyOf(tail[0]!.file, tail[0]!.symbol)));
          if (below !== undefined) hop.line = below;
          for (const h of tail) push({ ...h, symbol: declaredName(h.symbol) });
        }
      }
      return hops;
    },
  };
  // `reverse` walks callee → caller; the link it follows is caller → callee.
  const guessed = (callee: string, caller: string): boolean =>
    edgeConfidence.get(edgeKey(caller, callee)) === "AMBIGUOUS";
  /**
   * What is still to be handed once the walk steps from `callee` back to `caller`, and whether the step is a guess (`unknown`:
   * nothing says what the caller hands over). Null when the caller hands something else.
   */
  const needsBeyond = (callee: string, caller: string, needs: readonly HandedNeed[] = []): { needs: readonly HandedNeed[]; unknown: boolean } | null => {
    const own = held.needOf(caller, callee);
    if (needs.length === 0 && !own) return NOTHING_NEEDED;
    const left = new Set<HandedNeed>();
    let unknown = false;
    for (const need of needs) {
      if (held.ownerOf(need) !== callee) { left.add(need); continue; }
      const handing = held.handing(need, caller);
      if (handing === "other") return null;
      if (handing === undefined) unknown = true;
      else if (handing !== "hands") { left.add(handing); unknown ||= handing.unknown === true; }
    }
    if (own) left.add(own);
    if (left.size > MAX_NEEDS) return { needs: [], unknown: true };
    return { needs: [...left].sort((a, b) => a.id - b.id), unknown };
  };
  const dbAccessByLine = input.dbAccessByLine;

  // ── Seeds: every DIRECT effect, keyed to its containing symbol ──
  const seeds: Seed[] = [];
  for (const row of input.symbolDataAccess) {
    if (row.access === "queue-publish" || row.access === "queue-consume") {
      const resource = (row.datastore ?? row.entity ?? "").trim();
      if (resource) {
        const performers = new Set(row.sites.length > 0 ? row.sites.flatMap((s) => nodesAt(row.file, row.symbol, s.line)) : nodesAt(row.file, row.symbol, row.symbolLine));
        for (const symbol of performers) {
          seeds.push({ key: keyOf(row.file, symbol), kind: row.access, resource, originFile: row.file, originSymbol: row.symbol });
        }
      }
    } else {
      const resource = (row.entity ?? "").trim();
      if (resource) {
        // Split the coarse `db` effect by the read/write classification of each
        // call site (a symbol that both reads and writes an entity seeds both).
        const performers = new Map<string, Set<DataEffectKind>>();
        const performs = (line: number, kind: DataEffectKind): void => {
          for (const symbol of nodesAt(row.file, row.symbol, line)) (performers.get(symbol) ?? performers.set(symbol, new Set()).get(symbol)!).add(kind);
        };
        for (const site of row.sites) {
          const acc = site.access ?? dbAccessByLine?.get(`${row.file}::${site.line}::${resource.toLowerCase()}`) ?? dbAccessByLine?.get(`${row.file}::${site.line}`);
          performs(site.line, acc === "write" ? "db-write" : acc === "read" ? "db-read" : "db");
        }
        if (performers.size === 0) performs(row.symbolLine, "db");
        for (const [symbol, kinds] of performers) {
          for (const kind of kinds) seeds.push({ key: keyOf(row.file, symbol), kind, resource, originFile: row.file, originSymbol: row.symbol });
        }
      }
    }
  }
  for (const a of input.apiCallAccess ?? []) {
    const resource = (a.resource ?? "").trim();
    if (resource) {
      for (const symbol of new Set(a.lines?.flatMap((line) => nodesAt(a.file, a.symbol, line)) ?? nodesAt(a.file, a.symbol))) {
        seeds.push({ key: keyOf(a.file, symbol), kind: "api-call", resource, originFile: a.file, originSymbol: a.symbol });
      }
    }
  }
  if (input.genericDataAccess?.length) seeds.push(...bindGenericAccess({ ...input, symbolLinks: links }, nodesAt, reverse, beside, callLine, guessed));
  if (seeds.length === 0) return { reach: [], witness };

  // Group by (kind, resource) so one reverse-BFS covers every function that
  // reaches that effect — bounding the number of BFS runs to the count of
  // distinct data resources (the scaling guarantee).
  const groups = new Map<string, Seed[]>();
  for (const s of seeds) {
    const gk = `${s.kind} ${s.resource}`;
    let g = groups.get(gk);
    if (!g) groups.set(gk, (g = []));
    g.push(s);
  }

  const bySymbol = new Map<string, ReachedEffect[]>();
  const addEffect = (key: string, eff: ReachedEffect): void => {
    let arr = bySymbol.get(key);
    if (!arr) bySymbol.set(key, (arr = []));
    arr.push(eff);
  };

  for (const group of groups.values()) {
    const { kind, resource } = group[0]!;
    // Multi-source reverse-BFS: roots (direct performers) at distance 0; each
    // reached symbol records the effect at its shortest hop, attributed to the
    // nearest origin. The visited set terminates cycles. Two tiers: resolved
    // links first, so a caller reachable without a guess is recorded that way;
    // then the walk resumes from everything reached and may cross guessed
    // links, and whatever it adds is AMBIGUOUS.
    const visited = new Set<string>();
    const parent = new Map<string, string | null>();
    parents.set(`${kind} ${resource}`, parent);
    const first = new Map<string, string>();
    firstNodes.set(`${kind} ${resource}`, first);
    type Hop = { key: string; dist: number; oFile: string; oSym: string; guessed: boolean; state: string; needs?: readonly HandedNeed[]; bound?: true };
    const nodeOf = (key: string, state: string, needs: readonly HandedNeed[] = []): string =>
      needs.length === 0 ? stateNode(key, state) : stateNode(key, `${state}\u0002${needs.map((n) => n.id).join()}`);
    const reached: Hop[] = [];
    const reachedAt = new Map<string, number>();
    // Every node the walk took up, each of a symbol's states: the guessing tier resumes from all of them.
    const dequeued: Hop[] = [];
    /** Take up the callers of `cur` at a distance: at its own, the other declarations of its name only; else every caller. */
    const take = (cur: Hop, dist: number, into: Hop[], allowGuess: boolean): void => {
      for (const next of (dist === cur.dist ? beside : reverse).get(cur.key) ?? []) {
        const state = gate.active ? gate.reverse(cur.state, cur.key, next) : "";
        if (state === null) continue;
        const handed = held.active ? needsBeyond(cur.key, next, cur.needs) : NOTHING_NEEDED;
        if (handed === null) continue;
        const node = nodeOf(next, state, handed.needs);
        if (visited.has(node)) continue;
        const viaGuess = handed.unknown || guessed(cur.key, next);
        if (viaGuess && !allowGuess) continue;
        visited.add(node);
        parent.set(node, nodeOf(cur.key, cur.state, cur.needs));
        into.push({ key: next, dist, oFile: cur.oFile, oSym: cur.oSym, guessed: cur.guessed || viaGuess, state, ...(handed.needs.length > 0 ? { needs: handed.needs } : {}), ...(cur.bound ? { bound: true as const } : {}) });
      }
    };
    /** One tier, hop by hop, so that each node is taken up at its shortest distance. A root that starts further out (a
     *  bound generic access) joins at its own. */
    const walk = (from: readonly Hop[], further: ReadonlyArray<Hop & { tail?: FlowHop[] }>, allowGuess: boolean): void => {
      const levels: Hop[][] = Array.from({ length: MAX_DEPTH + 1 }, () => []);
      for (const hop of from) levels[hop.dist]!.push(hop);
      for (let dist = 0; dist < levels.length; dist++) {
        const level = levels[dist]!;
        for (const { tail, ...root } of further) {
          if (root.dist !== dist || visited.has(root.key)) continue;
          visited.add(root.key);
          parent.set(root.key, null);
          if (tail) {
            let t = tails.get(`${kind} ${resource}`);
            if (!t) tails.set(`${kind} ${resource}`, (t = new Map()));
            t.set(root.key, tail);
          }
          level.unshift(root);
        }
        // The other declarations of a name are as far out as it is: all of them, before anything takes one a hop further.
        if (declarations) for (const cur of level) take(cur, dist, level, allowGuess);
        for (const cur of level) {
          if (!allowGuess) dequeued.push(cur);
          const symbol = declarations ? declaredName(cur.key) : cur.key;
          if ((!allowGuess || cur.guessed) && !first.has(symbol)) {
            first.set(symbol, nodeOf(cur.key, cur.state, cur.needs));
            reachedAt.set(symbol, reached.length);
            reached.push(cur);
          } else if (!allowGuess && !cur.state && reached[reachedAt.get(symbol)!]!.state) {
            // Reached first by a parent's binding, and now by the symbol's own code: that one is its effect.
            first.set(symbol, nodeOf(cur.key, "", cur.needs));
            reached[reachedAt.get(symbol)!] = cur;
          }
          if (dist < MAX_DEPTH) take(cur, dist + 1, levels[dist + 1]!, allowGuess);
        }
      }
    };
    const roots: Hop[] = [];
    // A bound access whose path crossed a tied-overload link starts in the guessing tier, as every guessed path does.
    const further: Record<"sure" | "guessed", Array<Hop & { tail?: FlowHop[] }>> = { sure: [], guessed: [] };
    for (const s of group) {
      if (s.dist) {
        further[s.guessed ? "guessed" : "sure"].push({ key: s.key, dist: s.dist, oFile: s.originFile, oSym: s.originSymbol, guessed: !!s.guessed, state: "", ...(s.bound ? { bound: true as const } : {}), ...(s.tail ? { tail: s.tail } : {}) });
      } else if (!visited.has(s.key)) {
        visited.add(s.key);
        parent.set(s.key, null);
        roots.push({ key: s.key, dist: 0, oFile: s.originFile, oSym: s.originSymbol, guessed: false, state: "" });
      }
    }
    walk(roots, further.sure, false);
    walk(dequeued, further.guessed, true);
    for (const cur of reached) {
      addEffect(declarations ? declaredName(cur.key) : cur.key, {
        kind,
        resource,
        originFile: cur.oFile,
        originSymbol: cur.oSym,
        distance: cur.dist,
        confidence: cur.guessed ? "AMBIGUOUS" : cur.dist === 0 ? "EXTRACTED" : "INFERRED",
        ...(cur.state ? { viaBinding: true as const } : {}),
        ...(cur.bound ? { typeArgument: true as const } : {}),
      });
    }
  }

  // ── Assemble per-symbol summaries ──
  const out: SymbolReachSummary[] = [];
  for (const [key, effects] of bySymbol) {
    const nearest = (a: ReachedEffect, b: ReachedEffect): number =>
      Number(!!a.viaBinding) - Number(!!b.viaBinding) ||
      a.distance - b.distance ||
      byOrdinal(a.kind, b.kind) ||
      byOrdinal(a.resource, b.resource);
    effects.sort(nearest);
    let own: Set<string> | null = null;
    const middleware = effects.length > EFFECTS_CAP ? input.routeLinks?.middlewareOf.get(key) : undefined;
    if (middleware) {
      own = new Set(effects.filter((e) => e.distance === 0).map((e) => `${e.kind} ${e.resource}`));
      for (const l of input.routeLinks!.linksFrom.get(key) ?? []) {
        if (!middleware.has(l.callName)) for (const e of bySymbol.get(keyOf(l.targetFile, l.targetSymbol)) ?? []) own.add(`${e.kind} ${e.resource}`);
      }
    }
    const ofMiddleware = (e: ReachedEffect): number => Number(!!own && !own.has(`${e.kind} ${e.resource}`));
    const effectCounts: Partial<Record<DataEffectKind, number>> = {};
    for (const e of effects) effectCounts[e.kind] = (effectCounts[e.kind] ?? 0) + 1;
    out.push({
      file: fileOf(key),
      symbol: symbolOf(key),
      effects: effects.length > EFFECTS_CAP
        // A nearer guess never pushes out what is known, nor a middleware what the route itself runs.
        ? [...effects].sort((a, b) => Number(!!a.viaBinding) - Number(!!b.viaBinding) || guessLast(a, b) || ofMiddleware(a) - ofMiddleware(b)).slice(0, EFFECTS_CAP).sort(nearest)
        : effects,
      effectCounts,
      hasTransitive: effects.some((e) => e.distance >= 1),
    });
  }
  out.sort((a, b) => byOrdinal(a.file, b.file) || byOrdinal(a.symbol, b.symbol));
  return { reach: out, witness };
}

/**
 * Bind each generic access (a read of `TModel` in `Repository<TModel>.All`)
 * along the reverse call graph: a call inside the class keeps the parameter, a
 * link whose `typeArgs` close it moves it to the caller's own parameter or —
 * once it names a type — ends the walk with an ordinary seed at that caller,
 * carrying the hops walked. A caller that states no binding ends nothing: the
 * table is never guessed. Guessed (AMBIGUOUS) links are not crossed, except one
 * resting only on a tie between overloads of the same method: it is crossed and
 * the seed's path is AMBIGUOUS.
 */
function bindGenericAccess(
  input: SymbolReachInput,
  nodesAt: (file: string, symbol: string, line?: number) => readonly string[],
  reverse: ReadonlyMap<string, string[]>,
  beside: ReadonlyMap<string, string[]>,
  callLine: ReadonlyMap<string, number>,
  guessed: (callee: string, caller: string) => boolean,
): Seed[] {
  const bindings = new Map<string, Array<Array<string | null>>>();
  // An edge whose every guess is a tie between overloads of one method (`SymbolLink.overloadsFit`): the receiver's
  // type arguments, not the overload, say which table the call reaches, so the binding crosses it, as AMBIGUOUS.
  const tied = new Set<string>();
  const otherGuess = new Set<string>();
  for (const l of input.symbolLinks) {
    if (l.confidence !== "AMBIGUOUS") continue;
    const ek = edgeKey(keyOf(l.sourceFile, l.sourceSymbol), keyOf(l.targetFile, l.targetSymbol));
    (l.overloadsFit && l.overloadsFit > 1 ? tied : otherGuess).add(ek);
  }
  for (const l of input.symbolLinks) {
    if (!l.typeArgs) continue;
    const ek = edgeKey(keyOf(l.sourceFile, l.sourceSymbol), keyOf(l.targetFile, l.targetSymbol));
    let list = bindings.get(ek);
    if (!list) bindings.set(ek, (list = []));
    list.push(l.typeArgs);
  }
  const classOf = (key: string): string | null => {
    const sym = symbolOf(key);
    const dot = sym.lastIndexOf(".");
    return dot > 0 ? sym.slice(0, dot) : null;
  };
  const best = new Map<string, Seed>();
  for (const g of input.genericDataAccess ?? []) {
    const kind: DataEffectKind = g.access === "write" ? "db-write" : g.access === "read" ? "db-read" : "db";
    type State = { key: string; param: number; dist: number; prev: State | null; tie: boolean };
    let level: State[] = nodesAt(g.file, g.symbol, g.line).map((symbol) => ({ key: keyOf(g.file, symbol), param: g.parameter, dist: 0, prev: null, tie: false }));
    const seen = new Set<string>(level.map((start) => `${start.key}\0${start.param}\0false`));
    const take = (cur: State, dist: number, into: State[]): void => {
      const curClass = classOf(cur.key);
      for (const caller of (dist === cur.dist ? beside : reverse).get(cur.key) ?? []) {
        const viaGuess = guessed(cur.key, caller);
        const ek = edgeKey(caller, cur.key);
        if (viaGuess && (!tied.has(ek) || otherGuess.has(ek))) continue;
        const tie = cur.tie || viaGuess;
        const callerClass = classOf(caller);
        const bound = bindings.get(edgeKey(caller, cur.key));
        const outcomes: Array<{ param: number } | { type: string }> = [];
        if (bound) {
          const params = callerClass ? input.typeParametersOf?.(fileOf(caller), callerClass) ?? [] : [];
          for (const args of bound) {
            const arg = args[cur.param];
            if (!arg) continue;
            const own = params.indexOf(arg);
            if (own >= 0) outcomes.push({ param: own });
            else {
              const type = boundTypeName(arg);
              if (type) outcomes.push({ type });
            }
          }
        } else if (callerClass && callerClass === curClass && fileOf(caller) === fileOf(cur.key)) {
          outcomes.push({ param: cur.param });
        }
        for (const o of outcomes) {
          if ("param" in o) {
            const sk = `${caller}\0${o.param}\0${tie}`;
            if (seen.has(sk)) continue;
            seen.add(sk);
            into.push({ key: caller, param: o.param, dist, prev: cur, tie });
            continue;
          }
          const resource = input.canonicalEntity?.(o.type) ?? o.type;
          const id = `${caller}\0${kind}\0${resource}`;
          const held = best.get(id);
          // A path resolved link by link beats a tied-overload one at any distance; otherwise the shorter wins.
          if (held && (!!held.guessed === tie ? (held.dist ?? 0) <= dist : !held.guessed)) continue;
          const tail: FlowHop[] = [];
          for (let h: State | null = cur; h; h = h.prev) {
            const hop: FlowHop = { file: fileOf(h.key), symbol: symbolOf(h.key) };
            const line = h.prev ? callLine.get(edgeKey(h.key, h.prev.key)) : undefined;
            if (line !== undefined) hop.line = line;
            tail.push(hop);
          }
          best.set(id, { key: caller, kind, resource, originFile: g.file, originSymbol: g.symbol, dist: Math.max(1, dist), tail, bound: true, ...(tie ? { guessed: true as const } : {}) });
        }
      }
    };
    // Level by level, the other declarations of a name first, as the walk of `computeSymbolReachWithWitness` takes them.
    for (let dist = 0; level.length > 0; dist++) {
      for (const cur of level) take(cur, dist, level);
      const next: State[] = [];
      if (dist < MAX_DEPTH) for (const cur of level) take(cur, dist + 1, next);
      level = next;
    }
  }
  return [...best.values()];
}

/**
 * Total emitted source→sink rows cap (a convenience view; symbolReach holds
 * the full data). Past it every entry keeps its closest effects, the same
 * number each ({@link capFlows}) — never the first entries' rows and nothing for the rest.
 */
const FLOWS_CAP = 22_000;

/**
 * Derive source→sink rows: each API route's handler symbol, resolved to a
 * reach summary, yields one row per reached effect. The payoff query — e.g.
 * filter on `effect === "db-write"` for "handlers that reach a DB write".
 * Deduped by (entry, effect, resource) keeping the shortest distance.
 *
 * Route-handler resolution takes the route's own synthetic `route:<METHOD>
 * <path>` symbol when the reach summary has one; a route symbol that links
 * somewhere but reaches nothing reaches nothing. Otherwise it mirrors
 * trace-impact / synthesizeApiRouteSymbolLinks: innermost span at the route
 * line when the route is declared on it (never the function registering it),
 * else the handler name in the declaring file, else a project-wide
 * unique-or-nothing name lookup.
 */
/** How an entry point reads in a data flow's label. */
const ENTRY_LABEL: Record<EntryPointInfo["kind"], string> = {
  "mcp-tool": "MCP tool",
  "editor-command": "command",
  "lm-tool": "LM tool",
  "cli-command": "CLI",
  "scheduled-job": "scheduled job",
  "message-consumer": "consumer of",
};

export function computeDataFlows(
  reach: SymbolReachSummary[],
  routes: Array<RouteInfo & { filePath: string }>,
  analyses: FileAnalysis[],
  screens: readonly Pick<ScreenInfo, "name" | "filePath" | "routePath" | "renderedBy" | "codeFiles">[] = [],
  witness?: ReachWitness,
  /** MCP tools, editor and CLI commands (`ProjectAnalysis.entryPoints`): entries when they name their handler. */
  entryPoints: ReadonlyArray<EntryPointInfo & { filePath: string }> = [],
  /** The symbol links: a route whose own symbol links somewhere runs what those links reach, nothing else. */
  symbolLinks: readonly SymbolLink[] = [],
): DataFlowPath[] {
  // The hop list when it says more than the entry itself (distance ≥ 1).
  const viaOf = (key: string, e: ReachedEffect): { via?: FlowHop[] } => {
    if (!witness || e.distance === 0) return {};
    const via = witness.pathOf(key, e.kind, e.resource);
    return via && via.length > 1 ? { via } : {};
  };
  const reachByKey = new Map<string, SymbolReachSummary>();
  for (const r of reach) reachByKey.set(keyOf(r.file, r.symbol), r);
  if (reachByKey.size === 0) return [];

  const analysisOf = new Map<string, FileAnalysis>();
  for (const a of analyses) analysisOf.set(a.filePath, a);
  const spanCache = new Map<string, SymbolSpan[]>();
  const spansFor = (filePath: string): SymbolSpan[] => {
    let spans = spanCache.get(filePath);
    if (!spans) {
      const a = analysisOf.get(filePath);
      spans = a ? spansOf(a) : [];
      spanCache.set(filePath, spans);
    }
    return spans;
  };
  // Project-wide handler-name index (unique-or-nothing), built lazily.
  const globalLookup = uniqueSymbolByLeaf(analyses, (a) => spansFor(a.filePath));

  const { linkedRoutes, linksFrom, middlewareOf } = routeOwnLinks(routes, symbolLinks);

  /**
   * What a route's handler runs, or its middleware, read from the functions it links to and not from its own reach:
   * the route's capped list holds one at the other's cost. An effect counts where the route's
   * own walk took it too (a handler may be handed what it calls). The nearest first.
   */
  const linkedRows = (routeKey: string, ofMiddleware: boolean): Array<{ k: string; e: ReachedEffect; from: SymbolLink; ofMiddleware: boolean }> => {
    const rows: Array<{ k: string; e: ReachedEffect; from: SymbolLink; ofMiddleware: boolean }> = [];
    for (const from of linksFrom.get(routeKey) ?? []) {
      if (!!middlewareOf.get(routeKey)?.has(from.callName) !== ofMiddleware) continue;
      const k = keyOf(from.targetFile, from.targetSymbol);
      for (const e of reachByKey.get(k)?.effects ?? []) {
        if (e.viaBinding || e.distance >= MAX_DEPTH || !witness?.pathOf(routeKey, e.kind, e.resource)) continue;
        const confidence = from.confidence === "AMBIGUOUS" || e.confidence === "AMBIGUOUS" ? "AMBIGUOUS" : "INFERRED";
        rows.push({ k, e: { ...e, distance: e.distance + 1, confidence }, from, ofMiddleware });
      }
    }
    return rows.sort((a, b) => a.e.distance - b.e.distance);
  };

  const seen = new Set<string>();
  const out: DataFlowPath[] = [];
  for (const route of routes) {
    if (route.kind !== "api") continue;
    const spans = spansFor(route.filePath);

    // The route's own synthetic symbol first. `symbol-linker` mints
    // `route:<METHOD> <path>` for every route and links it to whatever the
    // route dispatches to, so this key exists whether or not the handler has a
    // name — and it is the route, rather than something the route is merely
    // near. Without it, a framework that takes an inline handler
    // (`router.get("/articles", auth.optional, async (req, res) => …)`, the
    // ordinary Express style) resolved to nothing at all: there is no function
    // span at the route's line and `handler` holds the middleware's name, so
    // both fallbacks below miss. That showed up as
    // `clarifydoc_data_flows` returning "no data flows" on a repository whose
    // reach summary already carried the effects, one lookup away.
    let key: string | null = null;
    const synthetic = keyOf(route.filePath, routeSymbolName(route));
    // The functions this route's middleware resolved to: a flow whose witness leaves the route through one
    // is reached by the middleware, not the handler.
    const mwTargets = new Set<string>();
    for (const l of linksFrom.get(synthetic) ?? []) if (middlewareOf.get(synthetic)?.has(l.callName)) mwTargets.add(keyOf(l.targetFile, l.targetSymbol));
    // Its symbol links only to middleware: the handler is judged as if the route had no links, and what the
    // middleware reaches is added to it below.
    const mwOnly = mwTargets.size > 0 && !linkedRoutes.has(synthetic);
    if (reachByKey.has(synthetic) && (!mwOnly || reachByKey.get(synthetic)!.effects.some((e) => e.distance === 0))) {
      key = synthetic;
    } else if (linkedRoutes.has(synthetic)) {
      // The route's symbol links to what it runs — its resolved handler, its
      // inline body's calls — and none of that reaches data: neither does the
      // route. The function around its line registers it (a `main` that also
      // runs migrations and crons) and is no part of a request.
      key = null;
    } else {
      key = routeHandlerKey(route, spans, globalLookup, analysisOf.get(route.filePath));
    }
    const r = key ? reachByKey.get(key) : undefined;
    const mwReach = mwOnly && key !== synthetic ? reachByKey.get(synthetic) : undefined;
    if (!r && !mwReach) continue;

    const entryLabel = `${route.httpMethod ?? ""} ${route.path}`.trim();
    const isViaMiddleware = (k: string, e: ReachedEffect): boolean => {
      const hop = viaOf(k, e).via?.[1];
      return !!hop && mwTargets.has(keyOf(hop.file, hop.symbol));
    };
    // The handler's reach first, then what its middleware reaches (only a middleware-only symbol is read for it).
    const rows: Array<{ k: string; e: ReachedEffect; from?: SymbolLink; ofMiddleware?: boolean }> = [];
    if (r && key) {
      if (key === synthetic && mwTargets.size > 0 && witness) {
        for (const e of r.effects) if (!isViaMiddleware(key, e)) rows.push({ k: key, e });
        rows.push(...linkedRows(synthetic, false));
      }
      for (const e of r.effects) rows.push({ k: key, e });
      if (key === synthetic && mwTargets.size > 0 && witness) rows.push(...linkedRows(synthetic, true));
      // What the middleware is known to reach stands before a guess at the handler's.
      if (rows.length > r.effects.length) rows.sort((a, b) => guessLast(a.e, b.e));
    }
    for (const e of mwReach?.effects ?? []) if (isViaMiddleware(synthetic, e)) rows.push({ k: synthetic, e });
    for (const { k, e, from, ofMiddleware } of rows) {
      const dk = `${route.filePath}\u0000${entryLabel}\u0000${route.registrar ?? ""}\u0000${e.kind}\u0000${e.resource}`;
      if (seen.has(dk)) continue;
      seen.add(dk);
      out.push({
        entryKind: "route",
        entryLabel,
        entryFile: route.filePath,
        effect: e.kind,
        resource: e.resource,
        distance: e.distance,
        confidence: e.confidence,
        ...(from ? { via: [{ file: from.sourceFile, symbol: from.sourceSymbol, line: from.sourceLine }, ...(witness!.pathOf(k, e.kind, e.resource) ?? [])] } : viaOf(k, e)),
        ...(ofMiddleware || (!from && mwTargets.size > 0 && isViaMiddleware(k, e)) ? { viaMiddleware: true } : {}),
      });
    }
  }

  // Screens: the mission question — which screen ends up touching which
  // table. A screen is its page file; it reaches whatever any of that file's
  // functions reach (its JSX children are calls, and the cross-tier HTTP links
  // carry the reach on into the backend), at the shortest distance. A
  // file's `(reference)` pseudo-symbol is left out: importing a module runs
  // none of its effects. A page with no functions (a JSP, a template) reaches
  // through its `<component>` pseudo-symbol, which its tags' events anchor on;
  // the frontend route the screen is (a Web Flow flow, whose actions run on its
  // own synthetic symbol) reaches what the page does.
  // A route a registrar function declares carries ` @<registrar>` in its symbol (`routeSymbolName`): a page
  // rendered by it names file + line, and the key is the row's own.
  const routeKeysAt = new Map<string, string[]>();
  for (const r of routes) {
    if (r.kind !== "api" || !r.registrar) continue;
    const at = keyOf(r.filePath, String(r.line));
    let keys = routeKeysAt.get(at);
    if (!keys) routeKeysAt.set(at, (keys = []));
    keys.push(keyOf(r.filePath, routeSymbolName(r)));
  }
  const frontendKeys = new Map<string, string[]>();
  for (const r of routes) {
    if (r.kind !== "frontend") continue;
    const k = keyOf(r.filePath, routeSymbolName(r));
    if (reachByKey.has(k)) (frontendKeys.get(r.path) ?? frontendKeys.set(r.path, []).get(r.path)!).push(k);
  }
  for (const screen of screens) {
    const keys = [
      ...[...spansFor(screen.filePath).map((s) => s.symbol), "<component>"].map((symbol) => keyOf(screen.filePath, symbol)),
      // Its code-behind (a Delphi form's unit): every function there is the form's.
      ...(screen.codeFiles ?? []).filter((f) => f !== screen.filePath).flatMap((f) => spansFor(f).map((s) => keyOf(f, s.symbol))),
      ...(screen.routePath ? (frontendKeys.get(screen.routePath) ?? []) : []),
      // A server-rendered template shows what the routes rendering it load.
      ...(screen.renderedBy ?? []).flatMap((r) => [keyOf(r.filePath, `route:${r.method ?? "USE"} ${r.path}`), ...(routeKeysAt.get(keyOf(r.filePath, String(r.line))) ?? [])]),
    ];
    const best = new Map<string, { e: ReachedEffect; key: string }>();
    for (const spanKey of keys) {
      const r = reachByKey.get(spanKey);
      for (const e of r?.effects ?? []) {
        // A shared child's screen lists what its own code reaches, not each parent's handler behind its emits.
        if (e.viaBinding) continue;
        const ek = `${e.kind} ${e.resource}`;
        const prev = best.get(ek)?.e;
        // The surest path first, then the shortest.
        const order = prev ? strongerFirst(e.confidence, prev.confidence) || e.distance - prev.distance : -1;
        if (order < 0) best.set(ek, { e, key: spanKey });
      }
    }
    if (best.size === 0) continue;
    const entryLabel = screen.routePath ? `${screen.name} ${screen.routePath}` : screen.name;
    for (const { e, key } of best.values()) {
      const dk = `${screen.filePath} screen ${entryLabel} ${e.kind} ${e.resource}`;
      if (seen.has(dk)) continue;
      seen.add(dk);
      out.push({
        entryKind: "screen",
        entryLabel,
        entryFile: screen.filePath,
        effect: e.kind,
        resource: e.resource,
        distance: e.distance,
        confidence: e.confidence,
        ...viaOf(key, e),
      });
    }
  }
  // Commands and tools: what an agent's tool call or a CLI subcommand ends up writing. Only a
  // registration that names its handler: an inline one's calls belong to the function around it.
  for (const ep of entryPoints) {
    if (!ep.handler) continue;
    const local = byName(spansFor(ep.filePath), ep.handler);
    const key = local.length >= 1 ? keyOf(ep.filePath, local[0]!.symbol) : globalLookup(ep.handler);
    const r = key ? reachByKey.get(key) : undefined;
    if (!key || !r) continue;
    const entryLabel = `${ENTRY_LABEL[ep.kind]} ${ep.name}`;
    for (const e of r.effects) {
      const dk = `${ep.filePath} command ${entryLabel} ${e.kind} ${e.resource}`;
      if (seen.has(dk)) continue;
      seen.add(dk);
      out.push({ entryKind: "command", entryLabel, entryFile: ep.filePath, effect: e.kind, resource: e.resource, distance: e.distance, confidence: e.confidence, ...viaOf(key, e) });
    }
  }
  return sortFlows(capFlows(out));
}

/**
 * At most {@link FLOWS_CAP} rows of a whole project. What a middleware reads is the same on every route it guards and
 * a guess may be wrong, so neither takes the room of what an entry surely reads itself. In turn, each as far as there is
 * room: the nearest row of every entry with all that is surely more than a read (a GET that writes, through its middleware
 * too), what the entries surely read themselves, the rows of the ones that surely do nothing themselves, all others.
 */
function capFlows(flows: DataFlowPath[]): DataFlowPath[] {
  if (flows.length <= FLOWS_CAP) return flows;
  const sure = (f: DataFlowPath): boolean => f.confidence !== "AMBIGUOUS";
  const own = (f: DataFlowPath): boolean => !f.viaMiddleware && sure(f);
  const moreThanRead = (f: DataFlowPath): boolean => f.effect !== "db-read" && f.effect !== "db" && sure(f);
  const nearest = new Map<string, DataFlowPath>();
  const surely = new Set<string>();
  for (const f of flows) {
    const k = entryKey(f);
    const first = nearest.get(k);
    if (!first || (guessLast(f, first) || f.distance - first.distance) < 0) nearest.set(k, f);
    if (own(f)) surely.add(k);
  }
  const turns: DataFlowPath[][] = [[], [], [], []];
  for (const f of flows) {
    const k = entryKey(f);
    turns[nearest.get(k) === f || moreThanRead(f) ? 0 : own(f) ? 1 : !surely.has(k) ? 2 : 3]!.push(f);
  }
  const kept: DataFlowPath[] = [];
  for (const rows of turns) kept.push(...fairCap(rows, FLOWS_CAP - kept.length));
  return kept;
}

/** The entry point a row belongs to. */
const entryKey = (f: DataFlowPath): string => `${f.entryKind}\u0000${f.entryFile}\u0000${f.entryLabel}`;

/** At most `cap` rows: each entry's closest effects, guesses last, as many per entry as fit for all. */
export function fairCap(flows: DataFlowPath[], cap: number): DataFlowPath[] {
  if (flows.length <= cap) return flows;
  const byEntry = new Map<string, DataFlowPath[]>();
  for (const f of flows) {
    const k = entryKey(f);
    (byEntry.get(k) ?? byEntry.set(k, []).get(k)!).push(f);
  }
  const groups = [...byEntry.values()];
  for (const g of groups) g.sort((a, b) => guessLast(a, b) || a.distance - b.distance);
  // The largest per-entry quota whose total fits.
  let lo = 0;
  let hi = Math.max(...groups.map((g) => g.length));
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (groups.reduce((n, g) => n + Math.min(g.length, mid), 0) <= cap) lo = mid;
    else hi = mid - 1;
  }
  return groups.flatMap((g) => g.slice(0, lo));
}

/** Sort flows in place by entry label, effect and resource, for stable output. */
function sortFlows(flows: DataFlowPath[]): DataFlowPath[] {
  return flows.sort(
    (a, b) =>
      byOrdinal(a.entryLabel, b.entryLabel) ||
      byOrdinal(a.effect, b.effect) ||
      byOrdinal(a.resource, b.resource),
  );
}
