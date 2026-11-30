import type { Node } from "web-tree-sitter";
import type { FileAnalysis, RouteFact, RouteInfo } from "../../../../types/analysis.js";
import type { ProjectContext } from "../../../../types/project.js";
import type { RouteResolver } from "../../../route-resolvers/base.js";
import { enclosingFunctionNode, literalString, paramNames, unwrapExpression } from "../../../shared/node-helpers.js";
import { joinRoutePrefix } from "../../shared/router-functions.js";
import { requiredSource } from "../imports-exports.js";
import { NOT_HELPERS } from "./path-helpers.js";

/**
 * An Express router another module owns, mounted by a function or by a call that yields it:
 *
 *     // log.js          const router = express.Router(); router.get("/entries", h); exports.init = () => router;
 *     // mount.js        function attachRouter(parent, path, child) { parent.use(path, child); }
 *     // api.js          attachRouter(router, "/log", clubRouter.init());     // GET /log/entries
 *     // index.js        const api = apiRouter.init(); app.use("/v1", api);  // and the routes api.js mounts under /v1
 *
 * The reader states three facts and no route: a function that mounts a router it is handed (`MOUNT_HELPER`: which
 * parameter is the router, the parent and the path), a function that returns a router its module makes
 * (`ROUTER_RETURNER`), and each call or `use` mount whose router argument is an imported binding, a `require`, a
 * call, or a variable holding a call (`MOUNT_SITE`, with the literal path and the prefix the parent router is
 * mounted at in the same file). This resolver (before the project mount pass) joins them: a router that resolves to
 * a file with API routes becomes a mount row on the caller's file that `resolveRouterMounts` prefixes. A call that
 * names no helper, a path that is not a literal, a callee that returns something else and a file with no route
 * state nothing, so those calls stay as they were. The mount row the reader left for a variable holding the call
 * (`app.use("/v1", api)`) goes once its router resolved.
 */

export const MOUNT_HELPER = "express-mount-helper";
export const ROUTER_RETURNER = "express-router-returner";
export const MOUNT_SITE = "express-mount-site";

export interface MountHelper {
  fn: string;
  /** The parameter the router comes in at, the parent router's (-1: not a parameter) and the path's (an index, or the literal). */
  router: number;
  parent: number;
  path: number | string;
}

/** A function returning a router its file makes (`local`: made inside the function, so only that function's routes are on it). */
export interface RouterReturner {
  fn: string;
  router: string;
  local: boolean;
}

/** The router an argument names: a binding, a `require`d module, or a call whose callee returns it. */
export type RouterExpr = { binding: string } | { module: string } | { call: string };

export interface MountSite {
  /** The helper as written; null for a `use` mount. */
  callee: string | null;
  /** The receiver of a `use` mount. */
  receiver?: string;
  args: Array<{ lit?: string; router?: RouterExpr; name?: string; at?: string[] }>;
}

const SITE_CAP = 120;
const GATE = /express|[Rr]outer|\.use\(/;
const ROUTER_FACTORY_CALL = /(?:^|\.)Router$/;

/** The relative modules' local names: `import x`, `import * as x`, `import { a as x }`, `const x = require("./m")`, `const { x } = require("./m")`. */
function relativeBindings(root: Node): Set<string> {
  const names = new Set<string>();
  const patternNames = (p: Node | null) => {
    for (const c of p?.descendantsOfType(["identifier", "shorthand_property_identifier_pattern"]) ?? []) if (c) names.add(c.text);
  };
  for (const stmt of root.namedChildren) {
    if (stmt.type === "import_statement") {
      const src = stmt.childForFieldName("source")?.text.slice(1, -1);
      if (!src?.startsWith(".")) continue;
      patternNames(stmt.namedChildren.find((c) => c.type === "import_clause") ?? null);
    } else if (stmt.type === "lexical_declaration" || stmt.type === "variable_declaration") {
      for (const d of stmt.namedChildren) {
        const value = d.type === "variable_declarator" ? d.childForFieldName("value") : null;
        const src = value ? requiredSource(value) : null;
        if (src?.startsWith(".")) patternNames(d.childForFieldName("name"));
      }
    }
  }
  return names;
}

/** `const x = <call>` anywhere in the file, when exactly one such declaration names x. */
function callInits(root: Node): Map<string, Node | null> {
  const out = new Map<string, Node | null>();
  for (const d of root.descendantsOfType("variable_declarator")) {
    const name = d?.childForFieldName("name");
    if (!d || name?.type !== "identifier") continue;
    const value = d.childForFieldName("value");
    out.set(name.text, out.has(name.text) ? null : value?.type === "call_expression" && !requiredSource(value) ? value : null);
  }
  return out;
}

/** The callee text of a call that can yield a router: `ns.init()`, `init()`, `ns.routes()`. */
function callee(call: Node): string | null {
  const fn = call.childForFieldName("function");
  if (fn?.type === "identifier") return fn.text;
  if (fn?.type === "member_expression" && fn.childForFieldName("object")?.type === "identifier") return fn.text;
  return null;
}

const nameOf = (n: Node | null | undefined): string | undefined => (n?.type === "identifier" ? n.text : undefined);

/** Facts for the mount helpers, the router returners and the sites handing a router to a helper or a `use` mount. */
export function collectMountedRouters(root: Node, sourceText: string, facts: RouteFact[]): void {
  if (!GATE.test(sourceText) || !sourceText.includes("(")) return;
  const imported = relativeBindings(root);
  const inits = callInits(root);
  // The prefixes a router variable is mounted at in this file: `app.use("/api", router)`.
  const mountedAt = new Map<string, string[]>();
  for (const call of root.descendantsOfType("call_expression")) {
    const fn = call?.childForFieldName("function");
    if (!call || fn?.type !== "member_expression" || fn.childForFieldName("property")?.text !== "use") continue;
    const args = call.childForFieldName("arguments")?.namedChildren ?? [];
    const lit = args.length === 2 ? literalString(args[0]) : null;
    const target = nameOf(args[1]);
    if (lit !== null && target) (mountedAt.get(target) ?? mountedAt.set(target, []).get(target)!).push(lit);
  }
  const routerExpr = (a: Node): RouterExpr | null => {
    const mod = requiredSource(a);
    if (mod) return { module: mod };
    if (a.type === "identifier") {
      const init = inits.get(a.text);
      const c = init && !ROUTER_FACTORY_CALL.test(init.childForFieldName("function")?.text ?? "") ? callee(init) : null;
      if (c) return { call: c };
      return imported.has(a.text) ? { binding: a.text } : null;
    }
    if (a.type === "call_expression") {
      const c = callee(a);
      return c ? { call: c } : null;
    }
    return null;
  };
  let sites = 0;
  for (const call of root.descendantsOfType("call_expression")) {
    if (!call) continue;
    // `(parent.use as UseFn)(path, child)`: a cast spelling of the same call.
    const fn = unwrapExpression(call.childForFieldName("function"));
    const args = call.childForFieldName("arguments")?.namedChildren ?? [];
    const enclosing = enclosingFunctionNode(call);
    const fnName = enclosing
      ? (enclosing.childForFieldName("name")?.text ?? (enclosing.parent?.type === "variable_declarator" ? enclosing.parent.childForFieldName("name")?.text : undefined))
      : undefined;
    const params = enclosing ? paramNames(enclosing) : [];
    // A function that mounts a router it is handed: `parent.use(path, child)`.
    if (fn?.type === "member_expression" && fn.childForFieldName("property")?.text === "use" && args.length === 2 && fnName && enclosing) {
      const router = params.indexOf(nameOf(args[1]) ?? "\0");
      const lit = literalString(args[0]);
      const pathParam = params.indexOf(nameOf(args[0]) ?? "\0");
      if (router >= 0 && (lit !== null || pathParam >= 0)) {
        const parent = params.indexOf(nameOf(fn.childForFieldName("object")) ?? "\0");
        facts.push({ kind: MOUNT_HELPER, line: call.startPosition.row + 1, data: { fn: fnName, router, parent, path: lit ?? pathParam } satisfies MountHelper });
        continue;
      }
    }
    if (sites >= SITE_CAP || !fn) continue;
    const isUse = fn.type === "member_expression" && fn.childForFieldName("property")?.text === "use";
    const leaf = fn.type === "identifier" ? fn.text : fn.type === "member_expression" ? fn.childForFieldName("property")?.text : undefined;
    if (!leaf || (!isUse && NOT_HELPERS.has(leaf))) continue;
    if (fn.type === "member_expression" && fn.childForFieldName("object")?.type !== "identifier") continue;
    const described = args.map((a) => {
      const lit = literalString(a);
      const router = lit === null ? routerExpr(a) : null;
      const name = nameOf(a);
      return { ...(lit !== null ? { lit } : {}), ...(router ? { router } : {}), ...(name ? { name, ...(mountedAt.has(name) ? { at: mountedAt.get(name)! } : {}) } : {}) };
    });
    const hasRouter = described.some((d) => d.router);
    if (!hasRouter) continue;
    if (isUse) {
      // A plain mount names its router by binding or `require` already; only a call (or a variable holding one) is new.
      if (args.length !== 2 || described[0]!.lit === undefined || !(described[1]!.router && "call" in described[1]!.router)) continue;
      facts.push({ kind: MOUNT_SITE, line: call.startPosition.row + 1, data: { callee: null, receiver: nameOf(fn.childForFieldName("object")), args: described } satisfies MountSite });
    } else {
      // A router handed by call result needs a literal path beside it; a binding or `require` is the helper's business.
      const onlyCalls = described.every((d) => !d.router || "call" in d.router);
      if (onlyCalls && !described.some((d) => d.lit !== undefined)) continue;
      facts.push({ kind: MOUNT_SITE, line: call.startPosition.row + 1, data: { callee: fn.text, args: described } satisfies MountSite });
    }
    sites++;
  }
  // A function that returns a router its file makes: `const router = express.Router(); … return router;`.
  const routers = new Map<string, { local: boolean }>();
  for (const d of root.descendantsOfType("variable_declarator")) {
    const name = d?.childForFieldName("name");
    const value = d?.childForFieldName("value");
    const c = value?.type === "call_expression" ? value.childForFieldName("function")?.text : undefined;
    if (name?.type === "identifier" && c && ROUTER_FACTORY_CALL.test(c)) routers.set(name.text, { local: enclosingFunctionNode(d) !== null });
  }
  if (routers.size === 0) return;
  for (const ret of root.descendantsOfType("return_statement")) {
    const value = ret?.namedChildren[0];
    const fnNode = ret ? enclosingFunctionNode(ret) : null;
    if (!fnNode || value?.type !== "identifier" || !routers.has(value.text)) continue;
    const name = fnNode.childForFieldName("name")?.text ?? (fnNode.parent?.type === "variable_declarator" ? fnNode.parent.childForFieldName("name")?.text : undefined);
    if (name) facts.push({ kind: ROUTER_RETURNER, line: ret!.startPosition.row + 1, data: { fn: name, router: value.text, local: routers.get(value.text)!.local } satisfies RouterReturner });
  }
  // `exports.init = () => router` and `const init = () => router` read as an arrow's expression body.
  for (const fnNode of root.descendantsOfType("arrow_function")) {
    const body = fnNode?.childForFieldName("body");
    if (!fnNode || body?.type !== "identifier" || !routers.has(body.text)) continue;
    const name = fnNode.parent?.type === "variable_declarator" ? fnNode.parent.childForFieldName("name")?.text : undefined;
    if (name) facts.push({ kind: ROUTER_RETURNER, line: fnNode.startPosition.row + 1, data: { fn: name, router: body.text, local: routers.get(body.text)!.local } satisfies RouterReturner });
  }
}

/** The file a router expression names, when it names exactly one that declares API routes. */
function routerFile(expr: RouterExpr, caller: FileAnalysis, ctx: ProjectContext, returners: Map<string, RouterReturner>, routersOf: Map<string, Set<string>>, analyses: Map<string, FileAnalysis>, withRoutes: Set<string>): { file: string; row: Pick<RouteInfo, "handler" | "mountModule"> } | null {
  if ("module" in expr) {
    const file = ctx.importIndex.fileForSource?.(caller.filePath, expr.module) ?? null;
    return file && withRoutes.has(file) ? { file, row: { handler: expr.module, mountModule: expr.module } } : null;
  }
  if ("binding" in expr) {
    const file = ctx.importIndex.localFor(caller.filePath, expr.binding);
    return file && withRoutes.has(file) ? { file, row: { handler: expr.binding } } : null;
  }
  const dot = expr.call.indexOf(".");
  const head = dot < 0 ? expr.call : expr.call.slice(0, dot);
  const fn = dot < 0 ? expr.call : expr.call.slice(dot + 1);
  const file = ctx.importIndex.localFor(caller.filePath, head);
  if (!file || file === caller.filePath || !withRoutes.has(file)) return null;
  // `ns.routes()` hands the router the binding is; any other call must be a function the module declares as returning its router.
  if (fn !== "routes") {
    const returner = returners.get(`${file}#${fn}`);
    if (!returner) return null;
    // Two routers returned from one file, or a router made inside the function beside routes outside it: the mount
    // pass prefixes a whole file, so it cannot say which routes the call means.
    if ((routersOf.get(file)?.size ?? 0) > 1) return null;
    if (returner.local && analyses.get(file)!.routes.some((r) => r.kind === "api" && !r.mount && r.declaredIn !== fn)) return null;
  }
  return { file, row: { handler: head } };
}

/** Prefixes the routers a function or a call hands on with the path the helper or the `use` mount gives them. */
export const expressMountedRoutersResolver: RouteResolver = {
  id: "express-mounted-routers",
  languages: ["typescript", "javascript"],
  priority: 44,
  resolve(analyses: FileAnalysis[], ctx: ProjectContext): void {
    const helpers = new Map<string, MountHelper[]>();
    const returners = new Map<string, RouterReturner>();
    const routersOf = new Map<string, Set<string>>();
    let sites = 0;
    for (const a of analyses) {
      for (const f of a.routeFacts ?? []) {
        if (f.kind === MOUNT_HELPER) {
          const h = f.data as MountHelper;
          (helpers.get(`${a.filePath}#${h.fn}`) ?? helpers.set(`${a.filePath}#${h.fn}`, []).get(`${a.filePath}#${h.fn}`)!).push(h);
        } else if (f.kind === ROUTER_RETURNER) {
          const r = f.data as RouterReturner;
          returners.set(`${a.filePath}#${r.fn}`, r);
          (routersOf.get(a.filePath) ?? routersOf.set(a.filePath, new Set()).get(a.filePath)!).add(r.router);
        }
        else if (f.kind === MOUNT_SITE) sites++;
      }
    }
    if (sites === 0) return;
    const withRoutes = new Set(analyses.filter((a) => a.routes.some((r) => r.kind === "api")).map((a) => a.filePath));
    // A file that only mounts (`app.use` of a router) is a router for the mount pass: its mounts count as routes, so
    // a chain of mounts resolves from its leaves up.
    const byFile = new Map(analyses.map((a) => [a.filePath, a]));
    const done = new Set<MountSite>();
    for (let progress = true, round = 0; progress && round < 4; round++) {
      progress = false;
      for (const a of analyses) {
        const added: RouteInfo[] = [];
        const resolvedUseLines = new Set<number>();
        for (const f of a.routeFacts ?? []) {
          if (f.kind !== MOUNT_SITE || done.has(f.data as MountSite)) continue;
          const site = f.data as MountSite;
          const rows = rowsOf(site, f.line, a, ctx, helpers, returners, routersOf, byFile, withRoutes);
          if (!rows) continue;
          done.add(site);
          added.push(...rows);
          if (site.callee === null) resolvedUseLines.add(f.line);
        }
        if (added.length === 0) continue;
        progress = true;
        withRoutes.add(a.filePath);
        // The `use` mount the reader kept for a variable holding the call named no router file.
        a.routes = [...a.routes.filter((r) => !(r.mount && !r.mountModule && resolvedUseLines.has(r.line))), ...added];
      }
    }
  },
};

/** The mount rows one site states, or null when its helper, path or router does not resolve. */
function rowsOf(site: MountSite, line: number, a: FileAnalysis, ctx: ProjectContext, helpers: Map<string, MountHelper[]>, returners: Map<string, RouterReturner>, routersOf: Map<string, Set<string>>, analyses: Map<string, FileAnalysis>, withRoutes: Set<string>): RouteInfo[] | null {
  let routerAt: number;
  let path: string | undefined;
  let parentPrefixes: string[] = [""];
  if (site.callee === null) {
    routerAt = 1;
    path = site.args[0]?.lit;
  } else {
    const dot = site.callee.indexOf(".");
    const name = dot < 0 ? site.callee : site.callee.slice(dot + 1);
    const file = dot < 0 ? (helpers.has(`${a.filePath}#${name}`) ? a.filePath : ctx.importIndex.localFor(a.filePath, name)) : ctx.importIndex.localFor(a.filePath, site.callee.slice(0, dot));
    const found = file ? helpers.get(`${file}#${name}`) : undefined;
    // A name two declarations share joins nothing.
    if (!found || found.length !== 1) return null;
    const h = found[0]!;
    routerAt = h.router;
    path = typeof h.path === "string" ? h.path : site.args[h.path]?.lit;
    parentPrefixes = h.parent >= 0 ? site.args[h.parent]?.at ?? [""] : [""];
  }
  const router = site.args[routerAt]?.router;
  if (path === undefined || !router) return null;
  const target = routerFile(router, a, ctx, returners, routersOf, analyses, withRoutes);
  if (!target || target.file === a.filePath) return null;
  return [...new Set(parentPrefixes)].map((parent) => ({ path: parent === "" ? path : joinRoutePrefix(parent, path), httpMethod: null, kind: "api" as const, calls: [], middleware: [], line, mount: true, ...target.row }));
}
