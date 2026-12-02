import type { Node } from "web-tree-sitter";
import type { FileAnalysis, RouteFact, RouteInfo } from "../../../../types/analysis.js";
import type { ProjectContext } from "../../../../types/project.js";
import type { RouteResolver } from "../../../route-resolvers/base.js";
import { HTTP_VERBS_LOWER } from "../../../shared/http-verbs.js";
import { enclosingFunctionNode, literalString, paramNames, unwrapExpression } from "../../../shared/node-helpers.js";
import { ROUTER_CALL, joinRoutePrefix, type RouterCall } from "../../shared/router-functions.js";
import { requiredSource } from "../imports-exports.js";
import { escapeRegex } from "../../shared/path-utils.js";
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
 * state nothing, so those calls stay as they were. Two more cases: a file that returns routers from several functions is
 * mounted per function (`mountScope`: the routes that function declared), and a function that returns what another
 * module's returner returns (`init` → `component.init("kind")`, `RouterDelegate`) is a returner too, its mount row at
 * no path reaching the factory's file. The mount row the reader left for a variable holding the call
 * (`app.use("/v1", api)`) goes once its router resolved.
 */

const MOUNT_HELPER = "express-mount-helper";
const ROUTER_RETURNER = "express-router-returner";
const MOUNT_SITE = "express-mount-site";

interface MountHelper {
  fn: string;
  /** The parameter the router comes in at, the parent router's (-1: not a parameter) and the path's (an index, or the literal). */
  router: number;
  parent: number;
  path: number | string;
}

/** A function returning a router its file makes (`local`: made inside the function, so only that function's routes are on it). */
interface RouterReturner {
  fn: string;
  router: string;
  local: boolean;
  /** A function that returns what another function of the same file returns: that function, which declared the routes. */
  via?: string;
}

/** A function that returns what an imported function returns (`return component.init("kind")`): its router is that module's. */
interface RouterDelegate {
  fn: string;
  call: string;
  /** The callee is a function this file declares (`return initCategory("action")`), not an import. */
  sameFile?: true;
  /** The names written as arguments of the call (`init("kind", undefined, registerExtra)`), by position: the functions a factory may hand its router to. */
  callbacks?: Array<{ index: number; name: string }>;
  /** The functions written in place as arguments of the call (`(r) => { r.get(…) }`), by position and the lines of the calls made on their own parameter. */
  inline?: Array<{ index: number; lines: number[] }>;
}

/** A function that hands the router it makes to a function it is given (`extra?.(router)`): which parameter runs on it. */
interface RouterCallback {
  fn: string;
  param: number;
}

/** The router an argument names: a binding, a `require`d module, or a call whose callee returns it. */
type RouterExpr = { binding: string } | { module: string } | { call: string };

interface MountSite {
  /** The helper as written; null for a `use` mount. */
  callee: string | null;
  /** The receiver of a `use` mount. */
  receiver?: string;
  /** `at`: the literal prefixes the argument's variable is mounted at in the file; `opaque`: it is mounted at a prefix that is no literal; `dyn`: the argument is a path that is no literal. */
  args: Array<{ lit?: string; router?: RouterExpr; name?: string; at?: string[]; opaque?: true; dyn?: true }>;
}

const ROUTER_DELEGATE = "express-router-delegate";
const ROUTER_CALLBACK = "express-router-callback";
const CALLBACK_CAP = 4;
/** The facts only this pass reads: dropped from the summary once it ran. */
const TRANSIENT = new Set([MOUNT_SITE, ROUTER_DELEGATE, ROUTER_CALLBACK]);
const SITE_CAP = 120;
// A fact needs a `.use` call, a quoted `express` (a helper call's file) or a `Router` (a factory call).
const GATE = /['"]express['"]|Router|\.\s*use\b/;
const ROUTER_FACTORY_CALL = /(?:^|\.)Router$/;

/**
 * The relative modules' local names (`names`): `import x`, `import * as x`, `import { a as x }`, `const x = require("./m")`,
 * `const { x } = require("./m")`. `modules` is the part that names a whole module (a default or namespace import, a
 * required one), the receiver of `modules.mountClubs(r)`; a named import is a function or value, never a receiver.
 */
export function relativeBindings(root: Node): { names: Set<string>; modules: Set<string> } {
  const names = new Set<string>();
  const modules = new Set<string>();
  const patternNames = (p: Node | null) => {
    for (const c of p?.descendantsOfType(["identifier", "shorthand_property_identifier_pattern"]) ?? []) if (c) names.add(c.text);
  };
  for (const stmt of root.namedChildren) {
    if (stmt.type === "import_statement") {
      const src = stmt.childForFieldName("source")?.text.slice(1, -1);
      if (!src?.startsWith(".")) continue;
      const clause = stmt.namedChildren.find((c) => c.type === "import_clause") ?? null;
      patternNames(clause);
      for (const c of clause?.namedChildren ?? []) {
        if (c.type === "identifier") modules.add(c.text);
        else if (c.type === "namespace_import") for (const i of c.descendantsOfType("identifier")) if (i) modules.add(i.text);
      }
    } else if (stmt.type === "lexical_declaration" || stmt.type === "variable_declaration") {
      for (const d of stmt.namedChildren) {
        const value = d.type === "variable_declarator" ? d.childForFieldName("value") : null;
        const src = value ? requiredSource(value) : null;
        if (!src?.startsWith(".")) continue;
        const name = d.childForFieldName("name");
        patternNames(name);
        if (name?.type === "identifier") modules.add(name.text);
      }
    }
  }
  return { names, modules };
}

/** Functions the file declares: `function f`, `const f = () => …`, `const f = function …`. */
function declaredFunctions(root: Node, declarators: Array<Node | null>): Set<string> {
  const out = new Set<string>();
  for (const n of root.descendantsOfType(["function_declaration", "generator_function_declaration"])) {
    const name = n?.childForFieldName("name")?.text;
    if (name) out.add(name);
  }
  for (const d of declarators) {
    const v = d?.childForFieldName("value");
    if (d && (v?.type === "arrow_function" || v?.type === "function_expression" || v?.type === "function")) out.add(d.childForFieldName("name")?.text ?? "");
  }
  return out;
}

/** The file reads as Express: it loads `express` or makes a `Router()`. */
const EXPRESS_FILE = /['"]express['"]|\bRouter\s*\(/;
/** A call that is a hook or a decorator-like API, never a function handed a router. */
const NOT_MOUNT_CALLEE = /^use[A-Z]/;

/** `const x = <call>` anywhere in the file, when exactly one such declaration names x. */
function callInits(declarators: Array<Node | null>): Map<string, Node | null> {
  const out = new Map<string, Node | null>();
  for (const d of declarators) {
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

/** The name a function is known by: its own, the variable, the `exports.x = ` / `module.exports.x = ` property or the object key holding it. */
function fnNameOf(fn: Node): string | undefined {
  const own = fn.childForFieldName("name")?.text;
  if (own) return own;
  const p = fn.parent;
  if (p?.type === "variable_declarator") return p.childForFieldName("name")?.text;
  if (p?.type === "pair") return p.childForFieldName("key")?.text.replace(/^['"]|['"]$/g, "");
  if (p?.type === "assignment_expression") {
    const left = p.childForFieldName("left");
    return left?.type === "member_expression" ? left.childForFieldName("property")?.text : left?.type === "identifier" ? left.text : undefined;
  }
  return undefined;
}

/** A path argument that is a computed value, not a literal: `${base}/clubs`, `base + "/clubs"`, a path-named variable. */
const dynamicPath = (n: Node | undefined): boolean =>
  !!n && (n.type === "template_string" || n.type === "binary_expression" || (n.type === "identifier" && /path|prefix|base|route|mount/i.test(n.text)));

const nameOf = (n: Node | null | undefined): string | undefined => (n?.type === "identifier" ? n.text : undefined);

/** A callee text split at its first dot: `ns.init` → head `ns`, member `init`; `init` → head `init`, no member. */
function splitCallee(text: string): { head: string; member?: string } {
  const dot = text.indexOf(".");
  return dot < 0 ? { head: text } : { head: text.slice(0, dot), member: text.slice(dot + 1) };
}

const argsOf = (call: Node): Node[] => call.childForFieldName("arguments")?.namedChildren ?? [];

/**
 * The functions written in place among a call's arguments, with the lines of the calls each makes on its own first
 * parameter (a call on another router, or inside a function nested in it, is not the callback's). A line two such
 * functions share is left out: which of them registered there is not told by a line.
 */
function inlineCallbacks(args: Node[]): Array<{ index: number; lines: number[] }> {
  const out: Array<{ index: number; lines: Set<number> }> = [];
  const seen = new Map<number, number>();
  args.forEach((a, index) => {
    if (!/^(?:arrow_function|function_expression|function)$/.test(a.type)) return;
    const param = paramNames(a)[0];
    if (!param) return;
    const lines = new Set<number>();
    for (const call of a.descendantsOfType("call_expression")) {
      const fn = call?.childForFieldName("function");
      const object = fn?.type === "member_expression" ? fn.childForFieldName("object") : null;
      if (call && object?.type === "identifier" && object.text === param && enclosingFunctionNode(call)?.id === a.id) lines.add(call.startPosition.row + 1);
    }
    for (const l of lines) seen.set(l, (seen.get(l) ?? 0) + 1);
    out.push({ index, lines });
  });
  return out.map(({ index, lines }) => ({ index, lines: [...lines].filter((l) => seen.get(l) === 1) })).filter((o) => o.lines.length > 0);
}

/**
 * Functions that return what an imported function returns: the wrapper spelling `init` → `component.init("kind")` (the
 * function and the callee share a name and it takes no parameter), or, in a file that reads as
 * Express, a call held in a variable the file registers routes on and returns. A function of the same file that returns what such a wrapper returns
 * (`return initKind("match")`) is stated beside it.
 */
function collectDelegates(root: Node, facts: RouteFact[], imported: Set<string>, inits: Map<string, Node | null>, declared: Set<string>, express: boolean): void {
  // A variable this file registers routes on (`router.post(…)`) is a router, whoever made it; read only in an Express file.
  const routedOn = new Set<string>();
  if (express) {
    for (const call of root.descendantsOfType("call_expression")) {
      const fn = call?.childForFieldName("function");
      const object = fn?.type === "member_expression" ? fn.childForFieldName("object") : null;
      if (object?.type === "identifier" && HTTP_VERBS_LOWER.has(fn?.childForFieldName("property")?.text ?? "")) routedOn.add(object.text);
    }
  }
  const found: Array<{ d: RouterDelegate; line: number }> = [];
  const sameFile: Array<{ d: RouterDelegate; line: number }> = [];
  const emit = (fnNode: Node, value: Node | null | undefined, at: Node) => {
    const call = value?.type === "call_expression" ? value : value?.type === "identifier" ? inits.get(value.text) ?? null : null;
    const c = call ? callee(call) : null;
    const name = fnNameOf(fnNode);
    if (!c || !name || ROUTER_FACTORY_CALL.test(c)) return;
    const { head, member } = splitCallee(c);
    const line = at.startPosition.row + 1;
    if (member === undefined && express && declared.has(c) && c !== name) sameFile.push({ d: { fn: name, call: c, sameFile: true }, line });
    else if (imported.has(head) && ((member ?? head) === name && paramNames(fnNode).length === 0 || (value?.type === "identifier" && routedOn.has(value.text) && express))) {
      const args = argsOf(call!);
      // A name, a member of an imported module (`drills.registerDrills`), or a function written in place.
      const callbacks = args.flatMap((a, index) => {
        if (a.type === "identifier") return [{ index, name: a.text }];
        const object = a.type === "member_expression" ? a.childForFieldName("object") : null;
        return object?.type === "identifier" && a.childForFieldName("property")?.type === "property_identifier" ? [{ index, name: a.text }] : [];
      }).slice(0, CALLBACK_CAP);
      const inline = inlineCallbacks(args).slice(0, CALLBACK_CAP);
      found.push({ d: { fn: name, call: c, ...(callbacks.length > 0 ? { callbacks } : {}), ...(inline.length > 0 ? { inline } : {}) }, line });
    }
  };
  for (const ret of root.descendantsOfType("return_statement")) {
    const fnNode = ret ? enclosingFunctionNode(ret) : null;
    if (ret && fnNode) emit(fnNode, ret.namedChildren[0], ret);
  }
  for (const fnNode of root.descendantsOfType("arrow_function")) {
    const body = fnNode?.childForFieldName("body");
    if (fnNode && body && body.type !== "statement_block") emit(fnNode, body, fnNode);
  }
  // A same-file chain counts only when the function it calls is a wrapper this file states.
  const wrappers = new Set(found.map(({ d }) => d.fn));
  for (const { d, line } of found) facts.push({ kind: ROUTER_DELEGATE, line, data: d });
  for (const { d, line } of sameFile) if (wrappers.has(d.call)) facts.push({ kind: ROUTER_DELEGATE, line, data: d });
}

/** Facts for the mount helpers, the router returners and the sites handing a router to a helper or a `use` mount. */
export function collectMountedRouters(root: Node, sourceText: string, facts: RouteFact[]): void {
  if (!sourceText.includes("(")) return;
  const gated = GATE.test(sourceText);
  const { names: imported, modules } = relativeBindings(root);
  // Outside an Express file a delegate is the wrapper form: a call on an imported binding.
  const delegates = imported.size > 0 && (gated || new RegExp(`(?<![\\w$.])(?:${[...imported].map(escapeRegex).join("|")})\\s*[.(]`).test(sourceText));
  if (!delegates && !gated) return;
  const declarators = root.descendantsOfType("variable_declarator");
  const inits = callInits(declarators);
  const declared = gated ? declaredFunctions(root, declarators) : new Set<string>();
  if (delegates) collectDelegates(root, facts, imported, inits, declared, gated);
  if (!gated) return;
  const calls = root.descendantsOfType("call_expression");
  const express = EXPRESS_FILE.test(sourceText);
  // The prefixes a router variable is mounted at in this file: `app.use("/api", router)`.
  const mountedAt = new Map<string, string[]>();
  const opaque = new Set<string>();
  for (const call of calls) {
    const fn = call?.childForFieldName("function");
    if (!call || fn?.type !== "member_expression" || fn.childForFieldName("property")?.text !== "use") continue;
    const args = argsOf(call);
    const lit = args.length === 2 ? literalString(args[0]) : null;
    const target = nameOf(args[1]);
    if (!target || args.length !== 2) continue;
    if (lit !== null) (mountedAt.get(target) ?? mountedAt.set(target, []).get(target)!).push(lit);
    else if (dynamicPath(args[0])) opaque.add(target);
  }
  // A call yields a project router only through a binding imported from the project (`express.static()` yields none).
  const fromImport = (c: string) => imported.has(splitCallee(c).head);
  const routerExpr = (a: Node): RouterExpr | null => {
    const mod = requiredSource(a);
    if (mod) return { module: mod };
    if (a.type === "identifier") {
      const init = inits.get(a.text);
      const c = init && !ROUTER_FACTORY_CALL.test(init.childForFieldName("function")?.text ?? "") ? callee(init) : null;
      if (c) return fromImport(c) ? { call: c } : null;
      // A router is a value named like one: a constant (`SESSION_ONLY`) or a class (`Trigger`) is none.
      return imported.has(a.text) && /^[a-z_$]/.test(a.text) ? { binding: a.text } : null;
    }
    if (a.type === "call_expression") {
      const c = callee(a);
      return c && fromImport(c) ? { call: c } : null;
    }
    return null;
  };
  let sites = 0;
  for (const call of calls) {
    if (!call) continue;
    // `(parent.use as UseFn)(path, child)`: a cast spelling of the same call.
    const fn = unwrapExpression(call.childForFieldName("function"));
    if (!fn) continue;
    const isUse = fn.type === "member_expression" && fn.childForFieldName("property")?.text === "use";
    const args = argsOf(call);
    // A function that mounts a router it is handed: `parent.use(path, child)`.
    if (isUse && args.length === 2) {
      const enclosing = enclosingFunctionNode(call);
      const fnName = enclosing ? fnNameOf(enclosing) : undefined;
      if (fnName && enclosing) {
        const params = paramNames(enclosing);
        const router = params.indexOf(nameOf(args[1]) ?? "\0");
        const lit = literalString(args[0]);
        const pathParam = params.indexOf(nameOf(args[0]) ?? "\0");
        if (router >= 0 && (lit !== null || pathParam >= 0)) {
          const parent = params.indexOf(nameOf(fn.childForFieldName("object")) ?? "\0");
          facts.push({ kind: MOUNT_HELPER, line: call.startPosition.row + 1, data: { fn: fnName, router, parent, path: lit ?? pathParam } satisfies MountHelper });
          continue;
        }
      }
    }
    if (sites >= SITE_CAP) continue;
    const leaf = fn.type === "identifier" ? fn.text : fn.type === "member_expression" ? fn.childForFieldName("property")?.text : undefined;
    if (!leaf || (!isUse && NOT_HELPERS.has(leaf))) continue;
    if (fn.type === "member_expression" && fn.childForFieldName("object")?.type !== "identifier") continue;
    // A call handed a router can only be a mount helper when it is one: a function this file declares or imports by name,
    // or a member of a module it imports whole, in a file that reads as Express (never a hook, `db.insert(players)`).
    if (!isUse) {
      const head = fn.type === "member_expression" ? nameOf(fn.childForFieldName("object")) : undefined;
      const named = fn.type === "identifier" ? (declared.has(fn.text) || imported.has(fn.text)) : !!head && modules.has(head);
      if (!express || !named || NOT_MOUNT_CALLEE.test(leaf)) continue;
    }
    const described = args.map((a) => {
      const lit = literalString(a);
      const router = lit === null ? routerExpr(a) : null;
      const name = nameOf(a);
      return {
        ...(lit !== null ? { lit } : {}),
        ...(lit === null && dynamicPath(a) ? { dyn: true as const } : {}),
        ...(router ? { router } : {}),
        ...(name ? { name, ...(mountedAt.has(name) ? { at: mountedAt.get(name)! } : {}), ...(opaque.has(name) ? { opaque: true as const } : {}) } : {}),
      };
    });
    const hasRouter = described.some((d) => d.router);
    if (!hasRouter) continue;
    if (isUse) {
      // A plain mount names its router by binding or `require` already; only a call (or a variable holding one) is new.
      // A Koa `use("/clubs", clubs.routes())` is a mount the reader composed with its router's own prefix.
      const call2 = described[1]?.router && "call" in described[1].router ? described[1].router.call : "";
      if (args.length !== 2 || (described[0]!.lit === undefined && !described[0]!.dyn) || !call2 || /\.(?:routes|middleware)$/.test(call2)) continue;
      facts.push({ kind: MOUNT_SITE, line: call.startPosition.row + 1, data: { callee: null, receiver: nameOf(fn.childForFieldName("object")), args: described } satisfies MountSite });
    } else {
      // A literal that is no path (`scoped("read", handler)`, `fail(res, "no such club")`) says the call is not a mount.
      if (described.some((d) => d.lit !== undefined) && !described.some((d) => d.lit?.startsWith("/"))) continue;
      // A router handed by call result needs a literal path beside it; a binding or `require` is the helper's business.
      const onlyCalls = described.every((d) => !d.router || "call" in d.router);
      if (onlyCalls && !described.some((d) => d.lit !== undefined)) continue;
      facts.push({ kind: MOUNT_SITE, line: call.startPosition.row + 1, data: { callee: fn.text, args: described } satisfies MountSite });
    }
    sites++;
  }
  // A function that returns a router its file makes: `const router = express.Router(); … return router;`.
  const routers = new Map<string, { local: boolean }>();
  for (const d of declarators) {
    const name = d?.childForFieldName("name");
    const value = d?.childForFieldName("value");
    const c = value?.type === "call_expression" ? value.childForFieldName("function")?.text : undefined;
    if (name?.type === "identifier" && c && ROUTER_FACTORY_CALL.test(c)) routers.set(name.text, { local: enclosingFunctionNode(d) !== null });
  }
  if (routers.size === 0) return;
  // A function that hands the router it makes to one of its parameters: `extra?.(router)`.
  const handed = new Set<string>();
  for (const call of calls) {
    const fn = call?.childForFieldName("function");
    const encl = call && fn?.type === "identifier" ? enclosingFunctionNode(call) : null;
    const name = encl ? fnNameOf(encl) : undefined;
    const param = encl && fn ? paramNames(encl).indexOf(fn.text) : -1;
    if (!call || !name || param < 0 || handed.has(`${name}#${param}`)) continue;
    if (!argsOf(call).some((a) => a.type === "identifier" && routers.get(a.text)?.local)) continue;
    handed.add(`${name}#${param}`);
    facts.push({ kind: ROUTER_CALLBACK, line: call.startPosition.row + 1, data: { fn: name, param } satisfies RouterCallback });
  }
  const emit = (fnNode: Node, at: Node, router: string) => {
    const name = fnNameOf(fnNode);
    if (name) facts.push({ kind: ROUTER_RETURNER, line: at.startPosition.row + 1, data: { fn: name, router, local: routers.get(router)!.local } satisfies RouterReturner });
  };
  for (const ret of root.descendantsOfType("return_statement")) {
    const value = ret?.namedChildren[0];
    const fnNode = ret ? enclosingFunctionNode(ret) : null;
    if (!ret || !fnNode || value?.type !== "identifier" || !routers.has(value.text)) continue;
    emit(fnNode, ret, value.text);
  }
  // `exports.init = () => router`, `{ init: () => router }` and `const init = () => router` read as an arrow's expression body.
  for (const fnNode of root.descendantsOfType("arrow_function")) {
    const body = fnNode?.childForFieldName("body");
    if (!fnNode || body?.type !== "identifier" || !routers.has(body.text)) continue;
    emit(fnNode, fnNode, body.text);
  }
}

/** The name a local binding was imported as in the file the module declares it (`import { init as clubInit }` → `init`). */
function declaredName(a: FileAnalysis, local: string): string {
  for (const imp of a.imports ?? []) {
    const declared = imp.aliases?.[local];
    if (declared) return declared;
  }
  return local;
}

/** What the resolver's joins read: the project, the facts every file states and the files that carry API routes. */
interface MountState {
  ctx: ProjectContext;
  helpers: Map<string, MountHelper[]>;
  returners: Map<string, RouterReturner>;
  routersOf: Map<string, Set<string>>;
  /** Per file, the functions that make their own router (`RouterReturner.local`). */
  localFns: Map<string, Set<string>>;
  byFile: Map<string, FileAnalysis>;
  /** Per file, the API routes that are no mount (read once: a mount row added later is no such route). */
  plainRoutes: Map<string, RouteInfo[]>;
  /**
   * The files with API routes. A file that only mounts (`app.use` of a router) is a router for the mount pass: its
   * mounts count as routes, so a chain of mounts resolves from its leaves up.
   */
  withRoutes: Set<string>;
  /** The parameters a factory hands its router to, by `file#fn` (`RouterCallback`). */
  callbackParams: Map<string, Set<number>>;
  /** The leaf names of the functions some call hands a router to (`registerClubs(r)`): their routes keep their own reading. */
  called: Set<string>;
  /** Per file, the functions whose routes a wrapper took as a callback and that keep their own rows too. */
  callbackFns: Map<string, Set<string>>;
  /** Per file, the routes a function registered on a router it is handed, by function (read once). */
  ownedRoutes: Map<string, Map<string, RouteInfo[]>>;
}

/** The file the head of a router expression is bound to, whether or not it turns out to be a router. */
function headFile(expr: RouterExpr, caller: FileAnalysis, ctx: ProjectContext): string | null {
  if ("module" in expr) return ctx.importIndex.fileForSource?.(caller.filePath, expr.module) ?? null;
  if ("binding" in expr) return ctx.importIndex.localFor(caller.filePath, expr.binding);
  return ctx.importIndex.localFor(caller.filePath, splitCallee(expr.call).head);
}

function plainRoutesOf(st: MountState, file: string): RouteInfo[] {
  let routes = st.plainRoutes.get(file);
  if (!routes) st.plainRoutes.set(file, (routes = st.byFile.get(file)!.routes.filter((r) => r.kind === "api" && !r.mount)));
  return routes;
}

/** The file a router expression names, when it names exactly one that declares API routes. */
function routerFile(expr: RouterExpr, caller: FileAnalysis, st: MountState): { file: string; row: Pick<RouteInfo, "handler" | "mountModule" | "mountScope"> } | null {
  const file = headFile(expr, caller, st.ctx);
  if (!file || !st.withRoutes.has(file)) return null;
  if ("module" in expr) return { file, row: { handler: expr.module, mountModule: expr.module } };
  if ("binding" in expr) return { file, row: { handler: expr.binding } };
  const { head, member } = splitCallee(expr.call);
  // The function as its module declares it: a namespace's member, or the name an import was aliased from.
  const fn = member ?? declaredName(caller, expr.call);
  if (file === caller.filePath) return null;
  // Only a function the module declares as returning its router hands it on (a module may export several routers).
  const returner = st.returners.get(`${file}#${fn}`);
  if (!returner) return null;
  // A function that returns what another function of its file returns: the routes are that function's.
  if (returner.via !== undefined) {
    return plainRoutesOf(st, file).every((r) => r.declaredIn === returner.via) ? { file, row: { handler: head, mountScope: returner.via } } : null;
  }
  // The mount pass prefixes a file's routes. Two routers returned from one file, or a router made inside the function
  // beside routes outside it, say which routes the call means only when every route was declared by a function that
  // makes its own router: the mount then reaches the routes of the function it called (`mountScope`).
  const local = st.localFns.get(file);
  const apiRoutes = plainRoutesOf(st, file);
  const handedOn = st.callbackFns.get(file);
  if ((st.routersOf.get(file)?.size ?? 0) > 1 || (returner.local && (apiRoutes.some((r) => r.declaredIn !== fn) || (local?.size ?? 0) > 1))) {
    // A function a wrapper took as a callback keeps its own rows beside the copies the wrapper declares.
    if (!returner.local || !local || (local.size < 2 && !handedOn) || !apiRoutes.every((r) => r.declaredIn !== undefined && (local.has(r.declaredIn) || handedOn?.has(r.declaredIn)))) return null;
    return { file, row: { handler: head, mountScope: fn } };
  }
  return { file, row: { handler: head } };
}

interface Added {
  row: RouteInfo;
  target: string;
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
    const localFns = new Map<string, Set<string>>();
    // Each file's mount sites, in file order: the joins below revisit them every round.
    const delegates: Array<{ a: FileAnalysis; fn: string; call: string; line: number; sameFile?: true; callbacks?: RouterDelegate["callbacks"]; inline?: RouterDelegate["inline"] }> = [];
    const callbackParams = new Map<string, Set<number>>();
    const called = new Set<string>();
    const siteFiles: Array<{ a: FileAnalysis; sites: Array<{ line: number; site: MountSite }> }> = [];
    for (const a of analyses) {
      const sites: Array<{ line: number; site: MountSite }> = [];
      for (const f of a.routeFacts ?? []) {
        if (f.kind === MOUNT_HELPER) {
          const h = f.data as MountHelper;
          (helpers.get(`${a.filePath}#${h.fn}`) ?? helpers.set(`${a.filePath}#${h.fn}`, []).get(`${a.filePath}#${h.fn}`)!).push(h);
        } else if (f.kind === ROUTER_RETURNER) {
          const r = f.data as RouterReturner;
          returners.set(`${a.filePath}#${r.fn}`, r);
          (routersOf.get(a.filePath) ?? routersOf.set(a.filePath, new Set()).get(a.filePath)!).add(r.router);
          if (r.local) (localFns.get(a.filePath) ?? localFns.set(a.filePath, new Set()).get(a.filePath)!).add(r.fn);
        } else if (f.kind === ROUTER_DELEGATE) delegates.push({ a, ...(f.data as RouterDelegate), line: f.line });
        else if (f.kind === ROUTER_CALLBACK) {
          const c = f.data as RouterCallback;
          (callbackParams.get(`${a.filePath}#${c.fn}`) ?? callbackParams.set(`${a.filePath}#${c.fn}`, new Set()).get(`${a.filePath}#${c.fn}`)!).add(c.param);
        } else if (f.kind === ROUTER_CALL) called.add((f.data as RouterCall).callee.replace(/^.*\./, ""));
        else if (f.kind === MOUNT_SITE) sites.push({ line: f.line, site: f.data as MountSite });
      }
      if (sites.length > 0) siteFiles.push({ a, sites });
    }
    if (siteFiles.length === 0) return;
    const st: MountState = {
      ctx, helpers, returners, routersOf, localFns,
      byFile: new Map(analyses.map((a) => [a.filePath, a])),
      plainRoutes: new Map(),
      callbackParams, called, callbackFns: new Map(), ownedRoutes: new Map(),
      withRoutes: new Set(analyses.filter((a) => a.routes.some((r) => r.kind === "api")).map((a) => a.filePath)),
    };
    const done = new Set<MountSite>();
    const addedBy = new Map<string, Added[]>();
    joinDelegates(delegates, st, addedBy);
    // A router whose own mount could not be resolved (a prefix that is no literal, a callee that returns no router the
    // file shows) has an unknown prefix: what its file mounted would carry only the inner part of the path, so those
    // rows go, and so do the rows of the files they reached.
    let blocked = new Set<string>();
    let settled = false;
    for (let round = 0; !settled && round < 4; round++) {
      // The files the unresolved sites name, as this round saw them: right when no site resolved in it (nothing moved).
      blocked = new Set<string>();
      let progress = false;
      for (const { a, sites } of siteFiles) {
        const added: RouteInfo[] = [];
        const resolvedUseLines = new Set<number>();
        for (const { line, site } of sites) {
          if (done.has(site)) continue;
          const out = rowsOf(site, line, a, st);
          if (out && "blocked" in out) {
            if (out.blocked) blocked.add(out.blocked);
            continue;
          }
          if (!out) continue;
          done.add(site);
          added.push(...out.rows);
          (addedBy.get(a.filePath) ?? addedBy.set(a.filePath, []).get(a.filePath)!).push(...out.rows.map((row) => ({ row, target: out.target })));
          if (site.callee === null) resolvedUseLines.add(line);
        }
        if (added.length === 0) continue;
        progress = true;
        st.withRoutes.add(a.filePath);
        // The `use` mount the reader kept for a variable holding the call named no router file.
        a.routes = [...a.routes.filter((r) => !(r.mount && !r.mountModule && resolvedUseLines.has(r.line))), ...added];
      }
      settled = !progress;
    }
    if (!settled) {
      // The rounds ran out while rows were still being added: read the unresolved sites against the final state.
      blocked = new Set<string>();
      for (const { a, sites } of siteFiles) {
        for (const { line, site } of sites) {
          if (done.has(site)) continue;
          const out = rowsOf(site, line, a, st);
          if (out && "blocked" in out && out.blocked) blocked.add(out.blocked);
        }
      }
    }
    // The facts served their pass: no later reader needs them, so the summary does not carry them.
    for (const a of analyses) if (a.routeFacts?.some((f) => TRANSIENT.has(f.kind))) a.routeFacts = a.routeFacts.filter((f) => !TRANSIENT.has(f.kind));
    const queue = [...blocked];
    const seen = new Set(queue);
    while (queue.length > 0) {
      const file = queue.pop()!;
      const mine = addedBy.get(file);
      if (!mine) continue;
      const gone = new Set(mine.map((m) => m.row));
      st.byFile.get(file)!.routes = st.byFile.get(file)!.routes.filter((r) => !gone.has(r));
      for (const m of mine) if (!seen.has(m.target)) (seen.add(m.target), queue.push(m.target));
    }
  },
};

/**
 * A function that returns what another module's returner returns is a returner of that module's router: the call is
 * stated once as a mount row at no path on the function's own file, which the mount pass prefixes like any other.
 * Chains settle in rounds. The rows go with the file when its own mount cannot be resolved.
 */
function joinDelegates(delegates: Array<{ a: FileAnalysis; fn: string; call: string; line: number; sameFile?: true; callbacks?: RouterDelegate["callbacks"]; inline?: RouterDelegate["inline"] }>, st: MountState, addedBy: Map<string, Added[]>): void {
  const done = new Set<number>();
  const drop = new Map<FileAnalysis, Set<RouteInfo>>();
  for (let round = 0; round < 4; round++) {
    let progress = false;
    delegates.forEach((d, i) => {
      if (done.has(i) || st.returners.has(`${d.a.filePath}#${d.fn}`)) return;
      if (d.sameFile) {
        // `return initCategory("action")`: this function is a returner once the function it calls is one.
        if (!st.returners.has(`${d.a.filePath}#${d.call}`)) return;
        done.add(i);
        progress = true;
        st.returners.set(`${d.a.filePath}#${d.fn}`, { fn: d.fn, router: `delegate:${d.call}`, local: false, via: d.call });
        return;
      }
      const target = routerFile({ call: d.call }, d.a, st);
      if (!target) return;
      done.add(i);
      progress = true;
      // The wrapper is a function of its file that makes its router (the factory's), so a mount names it by `mountScope`.
      st.returners.set(`${d.a.filePath}#${d.fn}`, { fn: d.fn, router: `delegate:${d.call}`, local: true });
      (st.localFns.get(d.a.filePath) ?? st.localFns.set(d.a.filePath, new Set()).get(d.a.filePath)!).add(d.fn);
      const row: RouteInfo = { path: "", httpMethod: null, kind: "api", calls: [], middleware: [], line: d.line, mount: true, declaredIn: d.fn, ...target.row };
      d.a.routes.push(row);
      st.withRoutes.add(d.a.filePath);
      (addedBy.get(d.a.filePath) ?? addedBy.set(d.a.filePath, []).get(d.a.filePath)!).push({ row, target: target.file });
      if (d.callbacks || d.inline) addCallbackRoutes(d, d.callbacks ?? [], d.inline ?? [], target.file, st, addedBy, drop);
    });
    if (!progress) break;
  }
  for (const [a, rows] of drop) a.routes = a.routes.filter((r) => !rows.has(r));
}

/** The routes `fn` registered on a router it is handed, in `file` (the index is read once per file). */
function ownedBy(st: MountState, a: FileAnalysis, fn: string): RouteInfo[] {
  let index = st.ownedRoutes.get(a.filePath);
  if (!index) {
    st.ownedRoutes.set(a.filePath, (index = new Map()));
    for (const r of a.routes) if (r.kind === "api" && !r.mount && r.owner?.startsWith("fn:")) (index.get(r.owner.slice(3)) ?? index.set(r.owner.slice(3), []).get(r.owner.slice(3))!).push(r);
  }
  return index.get(fn) ?? [];
}

/**
 * A wrapper that hands a function to a factory which runs that parameter on its router (`kit.init("x", undefined,
 * registerBench)`, `extra?.(router)`): the function's routes are the wrapper's too, so they take its mounts. A function
 * of the wrapper's own file is copied as the wrapper's routes (`declaredIn` the wrapper) and its own rows go unless a
 * call hands it another router; one from another module gets a scoped mount row from the wrapper's file.
 */
function addCallbackRoutes(
  d: { a: FileAnalysis; fn: string; call: string; line: number },
  callbacks: NonNullable<RouterDelegate["callbacks"]>,
  inline: NonNullable<RouterDelegate["inline"]>,
  factoryFile: string,
  st: MountState,
  addedBy: Map<string, Added[]>,
  drop: Map<FileAnalysis, Set<RouteInfo>>,
): void {
  const { member } = splitCallee(d.call);
  const params = st.callbackParams.get(`${factoryFile}#${member ?? declaredName(d.a, d.call)}`);
  if (!params) return;
  // A function written in place the factory runs on its router: its routes (the reader gave them no function) are the wrapper's.
  for (const { index, lines } of inline) {
    if (!params.has(index)) continue;
    const at = new Set(lines);
    for (const r of d.a.routes) if (r.kind === "api" && !r.mount && r.declaredIn === undefined && at.has(r.line)) r.declaredIn = d.fn;
    st.plainRoutes.delete(d.a.filePath);
  }
  for (const { index, name } of callbacks) {
    if (!params.has(index)) continue;
    const own = ownedBy(st, d.a, name);
    if (own.length > 0) {
      d.a.routes.push(...own.map(({ owner: _owner, ...r }) => ({ ...r, declaredIn: d.fn })));
      st.plainRoutes.delete(d.a.filePath);
      if (st.called.has(name)) (st.callbackFns.get(d.a.filePath) ?? st.callbackFns.set(d.a.filePath, new Set()).get(d.a.filePath)!).add(name);
      else {
        const rows = drop.get(d.a) ?? drop.set(d.a, new Set()).get(d.a)!;
        for (const r of own) rows.add(r);
      }
      continue;
    }
    const { head, member } = splitCallee(name);
    const file = st.ctx.importIndex.localFor(d.a.filePath, head);
    const declared = member ?? declaredName(d.a, name);
    const target = file && file !== d.a.filePath ? st.byFile.get(file) : undefined;
    if (!target || ownedBy(st, target, declared).length === 0) continue;
    const row: RouteInfo = { path: "", httpMethod: null, kind: "api", calls: [], middleware: [], line: d.line, mount: true, declaredIn: d.fn, handler: head, mountScope: declared };
    d.a.routes.push(row);
    (addedBy.get(d.a.filePath) ?? addedBy.set(d.a.filePath, []).get(d.a.filePath)!).push({ row, target: file! });
  }
}

type SiteResult = { rows: RouteInfo[]; target: string } | { blocked: string | null } | null;

/** The mount rows one site states; `blocked` (with the file its router names) when it is a mount that cannot be resolved; null when it is none of ours. */
function rowsOf(site: MountSite, line: number, a: FileAnalysis, st: MountState): SiteResult {
  let routerAt: number;
  let path: string | undefined;
  let parent: MountSite["args"][number] | undefined;
  if (site.callee === null) {
    routerAt = 1;
    path = site.args[0]?.lit;
  } else {
    const { head, member } = splitCallee(site.callee);
    const name = member ?? declaredName(a, site.callee);
    const file = member === undefined ? (st.helpers.has(`${a.filePath}#${name}`) ? a.filePath : st.ctx.importIndex.localFor(a.filePath, site.callee)) : st.ctx.importIndex.localFor(a.filePath, head);
    const found = file ? st.helpers.get(`${file}#${name}`) : undefined;
    // A name two declarations share joins nothing.
    if (!found || found.length !== 1) return null;
    const h = found[0]!;
    routerAt = h.router;
    path = typeof h.path === "string" ? h.path : site.args[h.path]?.lit;
    parent = h.parent >= 0 ? site.args[h.parent] : undefined;
  }
  const router = site.args[routerAt]?.router;
  if (!router) return null;
  const blocked = (): SiteResult => ({ blocked: headFile(router, a, st.ctx) });
  // The parent router is mounted at a prefix that is no literal: its own prefix is unknown, so nothing is stated.
  if (path === undefined || parent?.opaque) return blocked();
  const target = routerFile(router, a, st);
  if (!target || target.file === a.filePath) return blocked();
  const prefixes = [...new Set(parent?.at ?? [""])];
  return { rows: prefixes.map((p) => ({ path: p === "" ? path : joinRoutePrefix(p, path), httpMethod: null, kind: "api" as const, calls: [], middleware: [], line, mount: true, ...target.row })), target: target.file };
}
