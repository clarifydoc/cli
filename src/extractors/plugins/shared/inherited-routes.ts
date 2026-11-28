import type { Node } from "web-tree-sitter";
import type { FileAnalysis, Language, RouteFact, RouteInfo } from "../../../types/analysis.js";
import type { ClassRef, ProjectContext } from "../../../types/project.js";
import type { RouteResolver } from "../../route-resolvers/base.js";
import { guardMiddlewareCalls, withInheritedGuards, type GuardAttr } from "../../shared/route-metadata.js";
import { joinRootedPath } from "../../shared/route-paths.js";
import { extendsChain, innermostClassAt } from "./class-guards.js";

/**
 * Handlers a controller inherits from a base class — NestJS (`@Get` on a
 * `BaseClubController`, `@Controller("clubs")` on the subclass), Spring
 * (`@GetMapping` on an abstract base, `@RequestMapping("/clubs")` on the
 * subclass) and ASP.NET (`[HttpGet]` on `RestController<T>`, `[Route]` on the
 * subclass). Read per file, the base's handlers are prefix-less rows (`/list`)
 * no call can match, and the subclass serves them at its own prefix
 * (`/clubs/list`). NestJS and Spring record each class that holds routes or is
 * a controller deriving from something (`inherited-routes`): whether it is a
 * controller, whether it mounts its own rows, its prefix, and each route's tail
 * under that prefix. ASP.NET keeps `cs:controller` facts and its own row
 * builder; both call `copyInheritedControllerRoutes`. This walk follows the
 * `extends` chain through the class index and copies each base row under every
 * controller subclass, in the base's file (that is where the handler code is);
 * a base that mounts nothing of its own keeps no row. A base the index cannot
 * resolve adds nothing.
 */
const INHERITED_ROUTES = "inherited-routes";

/** One route of a class: the part of its path after the class prefix, null when the tail is no literal. */
interface InheritedRouteTail {
  line: number;
  httpMethod: string | null;
  handler: string | null;
  tail: string | null;
}

interface InheritedRoutesFact {
  /** The class mounts its routes itself (`@Controller`, `@RestController`, a class-level `@RequestMapping`). */
  controller: boolean;
  abstract: boolean;
  /**
   * The class's own rows are served — a controller, or rows that are not a
   * prefix-less reading (Spring's `RouterFunctions`, a Nest class decorator
   * that may be a controller this reader cannot name).
   */
  mountsOwnRows: boolean;
  /** The class's own path prefix as written (`clubs`, `/clubs`); empty when none. */
  prefix: string;
  /** The prefix is a constant another module states: its value is read back from the class's own rows. */
  prefixIsRef?: boolean;
  guards: GuardAttr[];
  versions: string[];
  routes: InheritedRouteTail[];
}

/** One class declaration of a file, as a plugin reads it. */
export interface InheritedRouteClass {
  node: Node;
  name: string;
  controller: boolean;
  abstract: boolean;
  mountsOwnRows: boolean;
  prefix: string;
  prefixIsRef?: boolean;
  guards: GuardAttr[];
  versions: string[];
  /** It names a superclass. */
  derived: boolean;
}

/** The literal tail of a route whose class prefix is a constant: its template is `${Key}` + exactly its path. */
function tailAfterConstant(r: RouteInfo): string | null {
  const m = /^\/?\$\{[^}]*\}([^$]*)$/.exec(r.pathTemplate ?? "");
  if (!m) return null;
  const norm = (p: string) => joinRootedPath([p], { collapse: false });
  return norm(m[1]!) === norm(r.path) ? r.path : null;
}

/** What `path` adds to `prefix`, or null when `path` does not start with it. */
function tailUnder(prefix: string, path: string): string | null {
  const root = joinRootedPath([prefix], { collapse: false });
  if (root === "/") return path;
  if (path === root) return "";
  return path.startsWith(root + "/") ? path.slice(root.length) : null;
}

/**
 * The facts for one file. A route belongs to the innermost class whose lines hold it. A class gets a fact when
 * it holds routes, or is a derived controller (it may serve a base's routes without having any of its own).
 */
export function collectInheritedRouteFacts(classes: readonly InheritedRouteClass[], routes: readonly RouteInfo[], facts: RouteFact[]): void {
  const ownerAt = innermostClassAt(classes);
  const own = new Map<InheritedRouteClass, InheritedRouteTail[]>();
  for (const r of routes) {
    if (r.kind !== "api" || r.mount) continue;
    const owner = ownerAt(r.line);
    if (!owner) continue;
    const list = own.get(owner) ?? [];
    list.push({
      line: r.line,
      httpMethod: r.httpMethod ?? null,
      handler: r.handler ?? null,
      // A row whose path names a constant (beyond the class's own prefix constant) carries no tail a copy could rebuild.
      tail: owner.prefixIsRef ? tailAfterConstant(r) : r.pathTemplate ? null : tailUnder(owner.prefix, r.path),
    });
    own.set(owner, list);
  }
  for (const c of classes) {
    const rows = own.get(c) ?? [];
    if (rows.length === 0 && !(c.controller && c.derived)) continue;
    const data: InheritedRoutesFact = {
      controller: c.controller,
      abstract: c.abstract,
      mountsOwnRows: c.mountsOwnRows,
      prefix: c.prefix,
      ...(c.prefixIsRef ? { prefixIsRef: true } : {}),
      guards: c.guards,
      versions: c.versions,
      routes: rows,
    };
    facts.push({ kind: INHERITED_ROUTES, line: c.node.startPosition.row + 1, owner: c.name, data });
  }
}

interface Entry {
  analysis: FileAnalysis;
  ref: ClassRef;
  fact: InheritedRoutesFact;
}

/**
 * Hooks for `copyInheritedControllerRoutes`: the chain/copy/drop loop is shared;
 * each plugin supplies how a copied row is built and which handlers a subclass
 * redeclares.
 */
export interface InheritCopyHooks<TEntry extends { ref: ClassRef; analysis: FileAnalysis }, TAction> {
  /** Actions declared on this base to copy. Empty: skip the base. */
  actions: (e: TEntry) => readonly TAction[];
  /** True: this subclass receives copies (a concrete controller). */
  mounts: (e: TEntry) => boolean;
  /**
   * Handler names this subclass (and the chain up to the base) redeclares.
   * Those actions are not copied. `chain` is `[sub, …ancestors)` excluding the base.
   */
  redeclared: (sub: TEntry, chain: ClassRef[]) => Iterable<string | null>;
  /** Handler of this action, matched against `redeclared`. */
  handler: (action: TAction) => string | null;
  /**
   * The source row for this action. `nth` counts prior actions with the same
   * `actionKey` on this base (two `@Get` on one line).
   */
  sourceOf: (base: TEntry, action: TAction, nth: number) => RouteInfo | undefined;
  /** Identity of an action for `nth` (default: the handler name). */
  actionKey?: (action: TAction) => string;
  /** The copied row, or null to skip (unresolved prefix, no literal tail). */
  rowFor: (source: RouteInfo, action: TAction, sub: TEntry) => RouteInfo | null;
  /** Drop this base's own rows (`copied`: at least one subclass received a row). */
  dropOwn: (base: TEntry, copied: boolean) => boolean;
  /** Rows to drop when `dropOwn` is true. Default: each action's `sourceOf` row. */
  dropRows?: (base: TEntry) => Iterable<RouteInfo>;
}

/**
 * Copy a base class's route rows under every concrete subclass that mounts them.
 *
 * Walk: descendants → extends chain (sub first, base excluded) → skip
 * redeclared handlers → `rowFor` → drop the base's own rows when `dropOwn`
 * says so. Copies live in the base's file (where the handler code is).
 */
export function copyInheritedControllerRoutes<TEntry extends { ref: ClassRef; analysis: FileAnalysis }, TAction>(
  ctx: ProjectContext,
  entries: Map<ClassRef, TEntry>,
  hooks: InheritCopyHooks<TEntry, TAction>,
): void {
  if (entries.size === 0) return;

  /** The `extends` chain from `sub` up to `base` (sub first, base excluded), or null when it does not reach it. */
  const chainTo = (sub: ClassRef, base: ClassRef): ClassRef[] | null => {
    const up = extendsChain(ctx, sub);
    const at = up.indexOf(base);
    return at < 0 ? null : [sub, ...up.slice(0, at)];
  };
  const keyOf = (action: TAction): string => hooks.actionKey?.(action) ?? hooks.handler(action) ?? "";
  const eachSource = (base: TEntry, actions: readonly TAction[], fn: (source: RouteInfo) => void): void => {
    const seen = new Map<string, number>();
    for (const action of actions) {
      const key = keyOf(action);
      const nth = seen.get(key) ?? 0;
      seen.set(key, nth + 1);
      const source = hooks.sourceOf(base, action, nth);
      if (source) fn(source);
    }
  };

  const added: Array<[FileAnalysis, RouteInfo]> = [];
  const dropped = new Set<RouteInfo>();
  for (const base of entries.values()) {
    const actions = hooks.actions(base);
    if (actions.length === 0) continue;
    const subs = ctx.classes.descendants(base.ref).map((r) => entries.get(r)).filter((e): e is TEntry => !!e && hooks.mounts(e));
    let copied = false;
    for (const sub of subs) {
      const chain = chainTo(sub.ref, base.ref);
      if (!chain) continue;
      const redeclared = new Set<string>();
      for (const h of hooks.redeclared(sub, chain)) if (h) redeclared.add(h);
      const seen = new Map<string, number>();
      for (const action of actions) {
        const handler = hooks.handler(action);
        if (handler && redeclared.has(handler)) continue;
        const key = keyOf(action);
        const nth = seen.get(key) ?? 0;
        seen.set(key, nth + 1);
        const source = hooks.sourceOf(base, action, nth);
        if (!source) continue;
        const row = hooks.rowFor(source, action, sub);
        if (!row) continue;
        added.push([base.analysis, row]);
        copied = true;
      }
    }
    if (!hooks.dropOwn(base, copied)) continue;
    if (hooks.dropRows) {
      for (const r of hooks.dropRows(base)) dropped.add(r);
    } else {
      eachSource(base, actions, (r) => dropped.add(r));
    }
  }
  const touched = new Set<FileAnalysis>(added.map(([a]) => a));
  for (const e of entries.values()) if (e.analysis.routes.some((r) => dropped.has(r))) touched.add(e.analysis);
  for (const a of touched) a.routes = [...a.routes.filter((r) => !dropped.has(r)), ...added.filter(([b]) => b === a).map(([, r]) => r)];
}

/**
 * `overrideKeepsRoute`: a redeclared handler with no route annotation of its own still serves the inherited
 * route (Spring reads the mapping off the overridden method); without it (NestJS reads decorator metadata off
 * the first method on the prototype chain) a redeclaring subclass mounts nothing for that handler.
 */
export function inheritedControllerRoutes(id: string, languages: readonly Language[], opts: { overrideKeepsRoute: boolean }): RouteResolver {
  return {
    id,
    languages,
    priority: 24,
    resolve(analyses: FileAnalysis[], ctx: ProjectContext): void {
      const entries = new Map<ClassRef, Entry>();
      for (const analysis of analyses) {
        for (const f of analysis.routeFacts ?? []) {
          if (f.kind !== INHERITED_ROUTES || !f.owner) continue;
          const ref = ctx.classes.classesIn(analysis.filePath).find((c) => c.cls.name === f.owner);
          if (ref) entries.set(ref, { analysis, ref, fact: f.data as InheritedRoutesFact });
        }
      }
      if (entries.size === 0) return;

      /** The rows of `analysis` a tail was read from. */
      const rowsOf = (analysis: FileAnalysis, t: InheritedRouteTail): RouteInfo[] =>
        analysis.routes.filter((r) => r.kind === "api" && !r.mount && r.line === t.line && (r.httpMethod ?? null) === t.httpMethod && (r.handler ?? null) === t.handler);

      /** The prefix a controller mounts at: as written, or read back from its own resolved rows when it names a constant. */
      const prefixOf = (e: Entry): string | null => {
        if (!e.fact.prefixIsRef) return e.fact.prefix;
        for (const t of e.fact.routes) {
          if (t.tail === null) continue;
          const row = rowsOf(e.analysis, t)[0];
          if (!row || row.pathUnresolved || row.prefixUnresolved) continue;
          const tail = joinRootedPath([t.tail], { collapse: false });
          if (tail === "/") return row.path;
          if (row.path.endsWith(tail)) return row.path.slice(0, row.path.length - tail.length) || "/";
        }
        return null;
      };

      copyInheritedControllerRoutes(ctx, entries, {
        actions: (e) => e.fact.routes,
        mounts: (e) => e.fact.controller && !e.fact.abstract,
        redeclared: (_sub, chain) => {
          const names: string[] = [];
          for (const link of chain) {
            if (opts.overrideKeepsRoute) {
              for (const t of entries.get(link)?.fact.routes ?? []) if (t.handler) names.push(t.handler);
            } else {
              for (const m of link.cls.methods) names.push(m.name);
            }
          }
          return names;
        },
        handler: (t) => t.handler,
        actionKey: (t) => `${t.line}\0${t.httpMethod}\0${t.handler}`,
        sourceOf: (base, t, nth) => rowsOf(base.analysis, t)[nth],
        rowFor: (source, t, sub) => {
          if (t.tail === null) return null;
          const prefix = prefixOf(sub);
          if (prefix === null) return null;
          let row: RouteInfo = { ...source, path: joinRootedPath([prefix, t.tail], { collapse: false }) };
          delete row.pathTemplate;
          delete row.prefixUnresolved;
          if (sub.fact.versions.length > 0) row.versions = [...sub.fact.versions];
          if (sub.fact.guards.length > 0) {
            row = withInheritedGuards(row, sub.fact.guards);
            const calls = guardMiddlewareCalls(sub.fact.guards);
            if (calls.length > 0) {
              const entry = { file: sub.analysis.filePath, calls };
              row = { ...row, inheritedMiddleware: [...(row.inheritedMiddleware ?? []), entry] };
            }
          }
          return row;
        },
        // A base that is no controller mounts nothing of its own: its rows were the prefix-less reading.
        dropOwn: (base, copied) => !base.fact.controller && (copied || base.fact.abstract || !base.fact.mountsOwnRows),
        dropRows: (base) => base.fact.routes.flatMap((t) => rowsOf(base.analysis, t)),
      });
    },
  };
}
