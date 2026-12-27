import type { FileAnalysis, RouteFact, RouteInfo } from "../../../types/analysis.js";
import { buildAuth, type GuardAttr } from "../../shared/route-metadata.js";
import { ownValue } from "../../shared/own-value.js";

/**
 * Routes registered by a function on the router it is handed — Go's
 * `func Register(r *gin.RouterGroup)`, Ktor's `fun Route.userRoutes()` — and
 * the calls that hand it one.
 *
 * A plugin marks such routes `owner: "fn:<name>"` (their path is the part the
 * function knows) and each call handing a router on as a `router-call` fact
 * (`RouterCall`: the callee as written, the router's prefix there, whether
 * that prefix is relative to the caller's own router, its guards there). This
 * pass serves every function's routes at each prefix a call reaches it by,
 * composed through relaying functions, with the guards along the way. Which
 * function a callee names is the plugin's rule (`target`): a package for Go,
 * a name for Kotlin. A callee that could be two functions joins neither. A
 * function no call reaches keeps its paths, unless the plugin says its caller
 * would be visible here (`uncalledIsDead`): then nothing serves those routes,
 * they are dropped, and so is a function only such a function hands its router
 * to (a dead `registerOld(g)` mounts nothing at a guessed path).
 *
 * The `fn:` marker lives only during the pass: at its end every row it collected loses `owner` (served, kept
 * uncalled, or dropped-dead's neighbours), since the symbol linker reads `owner` as a class name.
 * Rows left as written because nothing placed them (a function no call reaches, or one past `maxPlacements`) say so when
 * a twin sits in another file: `prefixUnresolved: "mount:<function>"` keeps `GET /clubs` of two unmounted routers apart
 * (`atRoot`: a function handed the application states full paths, so its twin rows keep apart by `registrar` and stay linkable).
 * A call may know only the tail of its prefix (`RouterCall.unresolved`): the rows it places carry that mark too.
 * `skipPlain` leaves a function whose every call hands on the bare root as written; `served` tells the plugin which
 * calls reached a function this pass composed. A plugin that reads its calls itself (Rust's nests) hands them in
 * through `calls`; `maxPlacements`, `maxDepth` and `keepRootPlacement` bound and shape the fan-out of a function
 * served at several prefixes, in this one place.
 */

export const ROUTER_CALL = "router-call";

export interface RouterCall {
  callee: string;
  prefix: string;
  relative: boolean;
  guards: GuardAttr[];
  /**
   * The router handed on is a package-level variable another file sets
   * (Go `api.CreateSession(APIv1)`): the plugin's resolver puts that
   * variable's prefix and guards in front before this pass runs, and drops
   * the call when no one place sets it.
   */
  via?: string;
  /**
   * The prefix is only the known tail of a mount whose head is unknown (`cfg.base + "/clubs"`): every row placed by this
   * call keeps `prefix` as its tail and says so (`prefixUnresolved`, this text), so a later pass does not take it for a
   * complete path.
   */
  unresolved?: string;
  /**
   * Values this call gives the path constants of the function it hands the router to (a named constructor argument
   * `searchPath = "query"`): a row whose path segment is that constant (`RouterFunctionRules.pathConstants`) is served
   * with the value in place of the constant's default. They shape this function's rows only, never a function it relays to.
   */
  overrides?: Record<string, string>;
}

export interface RouterFunctionRules {
  /** The unit a function name is unique in: Go's package directory, a Kotlin file. */
  unitOf(filePath: string): string;
  /** The `${unit}#${fn}` key a callee names from the caller, among the known router functions of that name. */
  target(callee: string, caller: FileAnalysis, keysNamed: (fn: string) => string[]): string | null;
  /**
   * The functions a list of guard texts names (`RouteInfo.middlewareCalls`), for the guards a mount adds to a route:
   * the symbol linker joins what they read to the route's flows. Absent: a mount's guards name no calls.
   */
  guardCalls?(guards: readonly string[]): string[];
  /**
   * True when a function that nothing in the scan calls (no router-call reaches it and no call anywhere names it)
   * cannot have a caller outside it either — Go's unexported function, or an exported one in a package the scan
   * imports. False keeps its routes: a library's exported register function is called from another repository.
   * Absent: every uncalled function keeps its routes.
   */
  uncalledIsDead?(unit: string, fn: string, analyses: readonly FileAnalysis[]): boolean;
  /**
   * True: a function every call of which hands on the application root (prefix "", no guards, not relative) is left
   * as written — composing would only respell its paths.
   */
  skipPlain?: boolean;
  /** Called once per call that reaches a function this pass serves (not a skipped one), with the file the call is in. */
  served?(call: RouteFact, caller: FileAnalysis): void;
  /**
   * Calls the plugin reads itself instead of stating a `router-call` fact (Rust's nests are read from one fact per file
   * and joined to their callee by module path): each is a `RouterCall` made by `owner` in `caller`, composed like a fact.
   */
  calls?(): Iterable<{ caller: FileAnalysis; owner?: string; call: RouterCall }>;
  /**
   * The most distinct prefixes one function is served under, and the longest chain of calls read. A function placed past
   * either leaves its routes as written, and one reached through a chain longer than `maxDepth` is taken as placed at
   * the root there. Absent: no limit (a cycle is cut at the function that closes it either way).
   */
  maxPlacements?: number;
  maxDepth?: number;
  /**
   * The path segments of a row that are a named constant, by position in the row's own path (`/clubs/search` with
   * `searchPath` at 1): where a call's `overrides` apply. Absent: no row has constants.
   */
  pathConstants?(file: FileAnalysis, row: RouteInfo): ReadonlyArray<{ name: string; index: number }> | undefined;
  /**
   * True when the function is handed the application itself, not a router that is mounted somewhere (Hono `registerClubRoutes(app)`): its
   * paths are written in full, so a function nothing places is at the root. Two such functions stating one method and path stay two rows
   * (`RouteInfo.registrar`) a call can link to, where an unplaced tail is only a tail (`prefixUnresolved`). Absent: every unplaced twin is a tail.
   */
  atRoot?(file: FileAnalysis, fn: string): boolean;
  /** True: a placement with no prefix at all (not even "/") and no guards leaves a row as written, as `skipPlain` does for a whole function; a nest at "/" respells the path. */
  keepRootPlacement?: true;
}

export const joinRoutePrefix = (prefix: string, path: string): string => "/" + (prefix + "/" + path).split("/").filter(Boolean).join("/");

interface Mount {
  prefix: string;
  guards: GuardAttr[];
  /** The file each guard is written in (parallel to `guards`): its callee names resolve there. */
  files: string[];
  /** The first mount on the chain that only knew the tail of its prefix: the rows say so. */
  unresolved?: string;
  /** The call's own `overrides`: those of the last call before the function, never inherited from further up the chain. */
  overrides?: Record<string, string>;
}

/** A row's path with the call's named values in place of the path constants they override. */
function overridden(r: RouteInfo, m: Mount, rules: RouterFunctionRules, file: FileAnalysis): string {
  if (!m.overrides || !rules.pathConstants) return r.path;
  const at = rules.pathConstants(file, r);
  if (!at?.length) return r.path;
  const segments = r.path.split("/").filter(Boolean);
  for (const { name, index } of at) if (ownValue(m.overrides, name) !== undefined && index < segments.length) segments[index] = ownValue(m.overrides, name)!.split("/").filter(Boolean).join("/");
  return segments.join("/");
}

/** A row of a router function nothing placed: left as written, so only the tail of a path nothing completes. */
interface Unplaced {
  file: FileAnalysis;
  row: RouteInfo;
  owner: string;
}

export function resolveRouterFunctions(analyses: FileAnalysis[], rules: RouterFunctionRules): void {
  const owners = new Map<string, FileAnalysis[]>();
  markUnplacedTwins(composeOwned(analyses, rules, owners), rules);
  // The marker lives only during the pass: no reader after it takes `fn:` for anything.
  for (const files of owners.values()) {
    for (const a of files) for (const r of a.routes) if (r.owner?.startsWith("fn:")) delete r.owner;
  }
}

/**
 * Two router functions nothing mounts, in two files, can state one method and path (`GET /players` in a scouting and an
 * academy router): as written each is only the tail of a path nothing completes, and `dedupeRoutes` would keep one row
 * for both. Those rows say so (`prefixUnresolved: "mount:<function>"`), which keeps them apart; a row that was placed, or
 * has no twin in another file, is left alone.
 */
function markUnplacedTwins(unplaced: readonly Unplaced[], rules: RouterFunctionRules): void {
  const groups = new Map<string, Unplaced[]>();
  for (const u of unplaced) {
    const key = `${u.file.projectId ?? ""} ${u.row.httpMethod ?? ""} ${u.row.path}`;
    (groups.get(key) ?? groups.set(key, []).get(key)!).push(u);
  }
  for (const rows of groups.values()) {
    if (new Set(rows.map((u) => u.file.filePath)).size < 2) continue;
    for (const { file, row, owner } of rows) {
      if (rules.atRoot?.(file, owner)) row.registrar ??= owner;
      else row.prefixUnresolved ??= `mount:${owner}`;
    }
  }
}

function composeOwned(analyses: FileAnalysis[], rules: RouterFunctionRules, owners: Map<string, FileAnalysis[]>): Unplaced[] {
  /** The rows of functions no call placed (or placed too widely): the twins among them are marked. */
  const left: Unplaced[] = [];
  const byName = new Map<string, Set<string>>();
  // A method (`Handler.Register`) answers to its own name too: a call on a value names only that.
  const add = (fn: string, key: string) => {
    for (const name of new Set([fn, fn.slice(fn.lastIndexOf(".") + 1)])) (byName.get(name) ?? byName.set(name, new Set()).get(name)!).add(key);
  };
  for (const a of analyses) {
    for (const r of a.routes) {
      if (!r.owner?.startsWith("fn:")) continue;
      const fn = r.owner.slice(3);
      const key = `${rules.unitOf(a.filePath)}#${fn}`;
      const files = owners.get(key) ?? owners.set(key, []).get(key)!;
      if (!files.includes(a)) files.push(a);
      add(fn, key);
    }
  }
  if (owners.size === 0) return left;
  const leafOf = (fn: string) => fn.slice(fn.lastIndexOf(".") + 1);
  // The bare names any call in the scan names (`registerOld`, `users.Register` → `Register`, `h.Mount` → `Mount`).
  let called: Set<string> | null = null;
  const isCalled = (fn: string): boolean => {
    if (!called) {
      called = new Set<string>();
      for (const a of analyses) {
        for (const f of [...a.functions, ...a.classes.flatMap((c) => c.methods ?? [])]) {
          for (const c of f.calls ?? []) called.add(leafOf(c.name));
        }
      }
    }
    return called.has(leafOf(fn));
  };
  // A function that only hands its own router on is a router function too.
  for (const a of analyses) {
    for (const f of a.routeFacts ?? []) {
      if (f.kind === ROUTER_CALL && f.owner && (f.data as RouterCall).relative) add(f.owner, `${rules.unitOf(a.filePath)}#${f.owner}`);
    }
  }
  const keysNamed = (fn: string) => [...(byName.get(fn) ?? [])];

  const incoming = new Map<string, Array<{ from: string | null; file: string; prefix: string; guards: GuardAttr[]; unresolved?: string; overrides?: Record<string, string>; fact: RouteFact; caller: FileAnalysis }>>();
  const addCall = (a: FileAnalysis, f: RouteFact): void => {
    const call = f.data as RouterCall;
    const target = rules.target(call.callee, a, keysNamed);
    if (!target) return;
    const from = call.relative && f.owner ? `${rules.unitOf(a.filePath)}#${f.owner}` : null;
    (incoming.get(target) ?? incoming.set(target, []).get(target)!).push({ from, file: a.filePath, prefix: call.prefix, guards: call.guards, ...(call.unresolved !== undefined ? { unresolved: call.unresolved } : {}), ...(call.overrides ? { overrides: call.overrides } : {}), fact: f, caller: a });
  };
  for (const a of analyses) {
    for (const f of a.routeFacts ?? []) if (f.kind === ROUTER_CALL) addCall(a, f);
  }
  for (const c of rules.calls?.() ?? []) addCall(c.caller, { kind: ROUTER_CALL, line: 0, ...(c.owner ? { owner: c.owner } : {}), data: c.call });
  // Functions left as written: every call hands on the root.
  const plain = new Set<string>();
  if (rules.skipPlain) {
    for (const [key, edges] of incoming) {
      if (edges.every((e) => e.from === null && e.prefix === "" && e.guards.length === 0 && e.unresolved === undefined)) plain.add(key);
    }
    for (const key of plain) incoming.delete(key);
  }
  for (const edges of incoming.values()) for (const e of edges) rules.served?.(e.fact, e.caller);
  /** Rows left as written by a function nothing mounts (a function every call hands on the root is placed there, not unmounted). */
  const leave = (files: readonly FileAnalysis[], owner: string): void => {
    for (const file of files) for (const row of file.routes) if (row.owner === owner) left.push({ file, row, owner: owner.slice(3) });
  };
  if (incoming.size === 0 && !rules.uncalledIsDead) {
    for (const [key, files] of owners) if (!plain.has(key)) leave(files, `fn:${key.slice(key.indexOf("#") + 1)}`);
    return left;
  }

  const deadMemo = new Map<string, boolean>();
  /** No call reaches the function, nothing names it, and the plugin sees every place that could. */
  const isDead = (key: string): boolean => {
    if (incoming.has(key) || plain.has(key) || !rules.uncalledIsDead) return false;
    const known = deadMemo.get(key);
    if (known !== undefined) return known;
    const fn = key.slice(key.indexOf("#") + 1);
    const dead = !isCalled(fn) && rules.uncalledIsDead(key.slice(0, key.indexOf("#")), fn, analyses);
    deadMemo.set(key, dead);
    return dead;
  };

  const memo = new Map<string, Mount[]>();
  const onStack = new Set<string>();
  const root = (): Mount[] => [{ prefix: "", guards: [], files: [] }];
  /** Functions whose placements passed `maxPlacements`: their routes stay as written. */
  const unplaced = new Set<string>();
  const mounts = (key: string, depth = 0): Mount[] => {
    const cached = memo.get(key);
    if (cached) return cached;
    const edges = incoming.get(key);
    if (!edges || onStack.has(key) || (rules.maxDepth !== undefined && depth > rules.maxDepth)) return root();
    onStack.add(key);
    const out: Mount[] = [];
    for (const e of edges) {
      if (e.from && isDead(e.from)) continue;
      for (const b of e.from ? mounts(e.from, depth + 1) : root()) {
        const unresolved = b.unresolved ?? e.unresolved;
        out.push({
          prefix: rules.keepRootPlacement && b.prefix === "" && e.prefix === "" ? "" : joinRoutePrefix(b.prefix, e.prefix),
          guards: [...b.guards, ...e.guards],
          files: [...b.files, ...e.guards.map(() => e.file)],
          ...(unresolved !== undefined ? { unresolved } : {}),
          ...(e.overrides ? { overrides: e.overrides } : {}),
        });
      }
    }
    onStack.delete(key);
    const seen = new Set<string>();
    const uniq = out.filter((m) => {
      const id = `${m.prefix}|${m.unresolved ?? ""}|${m.overrides ? JSON.stringify(m.overrides) : ""}`;
      return seen.has(id) ? false : (seen.add(id), true);
    });
    if (rules.maxPlacements !== undefined && new Set(uniq.map((m) => m.prefix)).size > rules.maxPlacements) {
      unplaced.add(key);
      memo.set(key, root());
      return memo.get(key)!;
    }
    memo.set(key, uniq);
    return uniq;
  };

  for (const [key, files] of owners) {
    const owner = `fn:${key.slice(key.indexOf("#") + 1)}`;
    if (!incoming.has(key)) {
      if (isDead(key)) for (const a of files) a.routes = a.routes.filter((r) => r.owner !== owner);
      else if (!plain.has(key)) leave(files, owner);
      continue;
    }
    const at = mounts(key);
    const asWritten = unplaced.has(key);
    if (asWritten) leave(files, owner);
    for (const a of files) {
      a.routes = a.routes.flatMap((r): RouteInfo[] => {
        if (r.owner !== owner || asWritten) return [r];
        return at.map((m) => (rules.keepRootPlacement && m.prefix === "" && m.guards.length === 0 && m.unresolved === undefined ? r : withMount(r, m, rules, a)));
      });
    }
  }
  return left;
}

function withMount(r: RouteInfo, m: Mount, rules: RouterFunctionRules, file: FileAnalysis): RouteInfo {
  const row: RouteInfo = { ...r, path: joinRoutePrefix(m.prefix, overridden(r, m, rules, file)) };
  if (m.unresolved !== undefined) row.prefixUnresolved ??= m.unresolved;
  if (m.guards.length === 0) return row;
  row.middleware = [...m.guards.map((g) => g.text), ...r.middleware];
  // What the mount's guards name is resolved where the mount is written, not in the route's own file.
  const named: Array<{ file: string; calls: string[] }> = [];
  for (const file of new Set(m.files)) {
    const calls = rules.guardCalls?.(m.guards.filter((_, i) => m.files[i] === file).map((g) => g.text)) ?? [];
    if (calls.length > 0) named.push({ file, calls });
  }
  if (named.length > 0) row.inheritedMiddleware = [...named, ...(r.inheritedMiddleware ?? [])];
  const authGuards = m.guards.filter((g) => (g.policies?.length ?? 0) + (g.roles?.length ?? 0) + (g.schemes?.length ?? 0) > 0);
  const inherited = buildAuth(authGuards, []);
  if (inherited) {
    const own = r.auth;
    const uniq = (xs: string[]) => [...new Set(xs)];
    row.auth = own
      ? { ...own, policies: uniq([...inherited.policies, ...own.policies]), roles: uniq([...inherited.roles, ...own.roles]), schemes: uniq([...inherited.schemes, ...own.schemes]) }
      : inherited;
  }
  return row;
}
