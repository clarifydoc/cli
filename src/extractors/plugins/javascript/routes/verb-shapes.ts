import type { Node, Tree } from "web-tree-sitter";
import { enclosingFunction, patternBindingNames } from "./path-helpers.js";
import { enclosingFunctionNode, paramNames } from "../../../shared/node-helpers.js";
import { requiredSource } from "../imports-exports.js";

/**
 * What decides whether `x.get("/p", ...)` registers a route or sends a request: the receiver and argument shapes, the file's
 * imports, and the registrations the route reader states. `verb-call.ts` is the one question asked of them; the route reader
 * (routes/express.ts) uses the pieces it needs to place a route.
 */

/**
 * Receivers whose `.get()/.post()/...` are NOT route definitions: HTTP clients
 * (jQuery/axios/fetch — these are *outbound* requests) and common getter
 * objects (`res.get('etag')`, `options.get('minSpotColor')`, `map.get(k)`).
 * Compared lowercased against the immediate object of the member expression.
 * Overlaps with the JS plugin's `apiCallRoots` by design — both describe
 * "this isn't an Express router" — but kept local to avoid a meta→plugin cycle.
 */
export const NON_ROUTER_RECEIVERS: ReadonlySet<string> = new Set([
  // jQuery / HTTP clients (outbound calls)
  "$", "jquery", "jq", "$http", "$ajax", "ajax",
  "axios", "fetch", "ky", "got", "superagent", "request", "http", "https",
  "xhr", "client", "apiclient", "httpclient", "fetchclient",
  // Browser globals & common config/collection/getter objects
  "window", "document", "navigator", "localstorage", "sessionstorage",
  "options", "opts", "config", "settings", "params", "searchparams",
  "headers", "cache", "store", "map", "req", "res", "response", "ctx", "context",
]);

/** A receiver named like an outbound client: a {@link NON_ROUTER_RECEIVERS} name or a `*client` one (`accountApiClient`), lowercased. */
export function isNonRouterReceiver(lowerName: string): boolean {
  return NON_ROUTER_RECEIVERS.has(lowerName) || /client$/.test(lowerName);
}

export const FUNCTION_NODE_TYPES: ReadonlySet<string> = new Set(["arrow_function", "function_expression", "function"]);

/** A receiver named like an HTTP client: `http`, `$http`, `httpClient`, `axios`, `$axios`, `api`, `apiService`, `requests`. */
export const HTTP_RECEIVER_RE = /^\$?(http|axios|ky|got|api|request|requests|needle)(client|service)?$/i;

/** Object names that denote a server router, not an HTTP client. */
export const SERVER_ROUTER_OBJECTS = new Set(["app", "router", "route", "server", "Router"]);

/** Package names that serve routes: a file importing one of them registers routes, a client wrapper of the project does not. */
const SERVER_FRAMEWORK = /(?:^|[/@-])(?:express|fastify|koa|hono|hapi|restify|polka|h3|elysia|connect|itty-router|nestjs|adonisjs|sails|feathers|nitro|micro)(?:$|[/.-])/;
interface ImportShape { projectNames: Set<string>; fnNames: Set<string>; valueNames: Set<string>; server: boolean }
const importShapes = new WeakMap<object, ImportShape>();

/** The names a file binds from modules of the project (relative or an `@/`, `~/`, `#` alias), and whether it imports a server framework. */
function importShape(root: Node): ImportShape {
  let found = importShapes.get(root.tree);
  if (found) return found;
  const projectNames = new Set<string>();
  /** Functions the file declares at its top level: a handler named by one is a handler, not a payload. */
  const fnNames = new Set<string>();
  /** Values (not functions) the file declares at its top level: a payload when handed on. */
  const valueNames = new Set<string>();
  let server = false;
  const hasRequire = root.text.includes("require(");
  const isProject = (src: string) => src.startsWith(".") || /^(?:@|~|#)\//.test(src);
  const names = (n: Node | null) => { for (const c of patternBindingNames(n)) projectNames.add(c); };
  for (const top of root.namedChildren) {
    const stmt = top.type === "export_statement" ? top.childForFieldName("declaration") ?? top : top;
    if (stmt.type === "function_declaration") { const n = stmt.childForFieldName("name")?.text; if (n) fnNames.add(n); continue; }
    if (stmt.type === "lexical_declaration" || stmt.type === "variable_declaration") {
      for (const d of stmt.namedChildren) {
        const v = d.type === "variable_declarator" ? d.childForFieldName("value") : null;
        const n = d.childForFieldName("name");
        if (v && n?.type === "identifier" && FUNCTION_NODE_TYPES.has(v.type)) fnNames.add(n.text);
        else for (const i of n?.type === "identifier" ? [n.text] : patternBindingNames(n)) valueNames.add(i);
      }
    }
    if (stmt.type === "import_statement") {
      const src = stmt.childForFieldName("source")?.text.slice(1, -1) ?? "";
      if (isProject(src)) names(stmt.namedChildren.find((c) => c.type === "import_clause") ?? null);
      else if (SERVER_FRAMEWORK.test(src)) server = true;
    } else if (hasRequire && stmt.text.includes("require(")) {
      for (const m of stmt.text.matchAll(/\brequire\(\s*['"]([^'"]*)['"]\s*\)/g)) if (SERVER_FRAMEWORK.test(m[1]!)) server = true;
      for (const d of stmt.type === "lexical_declaration" || stmt.type === "variable_declaration" ? stmt.namedChildren : []) {
        const value = d.type === "variable_declarator" ? d.childForFieldName("value") : null;
        const src = value ? requiredSource(value) : null;
        if (src && isProject(src)) names(d.childForFieldName("name"));
      }
    }
  }
  importShapes.set(root.tree, (found = { projectNames, fnNames, valueNames, server }));
  return found;
}

const boundNamesOf = new WeakMap<object, Map<number, Set<string>>>();

/** The parameters of a function and the names its declarations bind (a destructured `[form, setForm] = useState()` too), once per function. */
function boundNames(fn: Node): Set<string> {
  let perTree = boundNamesOf.get(fn.tree);
  if (!perTree) boundNamesOf.set(fn.tree, (perTree = new Map()));
  let names = perTree.get(fn.id);
  if (names) return names;
  names = new Set(paramNames(fn));
  for (const d of fn.descendantsOfType("variable_declarator")) {
    const target = d?.childForFieldName("name");
    if (target?.type === "identifier") names.add(target.text);
    else for (const i of patternBindingNames(target)) names.add(i);
  }
  perTree.set(fn.id, names);
  return names;
}

/**
 * A verb call on a receiver that reads as a client: `axios.create({…}).post(…)` (an HTTP client built in place), or a
 * project import in a file that imports no server framework — never a parameter of the function the call sits in.
 */
export function clientShapedReceiver(receiverNode: Node | null, at: Node): boolean {
  if (!receiverNode) return false;
  if (receiverNode.type === "call_expression") {
    const callee = receiverNode.childForFieldName("function");
    if (callee?.type !== "member_expression" || !/^(?:create|extend|instance)$/.test(callee.childForFieldName("property")?.text ?? "")) return false;
    const head = callee.childForFieldName("object");
    const name = head?.type === "identifier" ? head.text.toLowerCase() : "";
    return isNonRouterReceiver(name);
  }
  if (receiverNode.type !== "identifier") return false;
  const shape = importShape(at.tree.rootNode);
  if (shape.server || !shape.projectNames.has(receiverNode.text) || enclosingFunction(at)?.params.includes(receiverNode.text)) return false;
  // Client evidence: the last argument is a payload. A function, a function the file declares or imports, or a
  // `controller.method` is a handler, and `app.get("/clubs", list)` on an imported `app` stays a route.
  const args = at.childForFieldName("arguments")?.namedChildren.filter((a) => a.type !== "comment") ?? [];
  const last = args[args.length - 1];
  if (!last) return false;
  if (FUNCTION_NODE_TYPES.has(last.type)) return false;
  // A name bound to a value here (a parameter, a local or top-level variable) is a payload; any other name is a function declared or imported elsewhere.
  const payloadName = (name: string): boolean => {
    if (shape.fnNames.has(name) || shape.projectNames.has(name)) return false;
    // Every function the call sits in: its parameters and the names its declarations bind (a destructured `[form, setForm] = useState()` too).
    for (let encl = enclosingFunctionNode(at); encl; encl = enclosingFunctionNode(encl)) if (boundNames(encl).has(name)) return true;
    return shape.valueNames.has(name);
  };
  if (last.type === "identifier") return payloadName(last.text);
  if (last.type === "call_expression") {
    // A plain callee only: `Object.keys(x).map((k) => …)` is a payload built by a chain.
    if (last.childForFieldName("function")?.type !== "identifier") return true;
    return !(last.childForFieldName("arguments")?.namedChildren ?? []).some((a) => FUNCTION_NODE_TYPES.has(a.type) || (a.type === "identifier" && !payloadName(a.text)));
  }
  if (last.type === "member_expression") {
    const obj = last.childForFieldName("object");
    return !(obj?.type === "identifier" && last.childForFieldName("property")?.text !== "value");
  }
  return true;
}

/** `const x = Router()`, `express.Router()`, `new Router()`, `express()`, `new Hono()`, `new Koa()`, `fastify()`, `new Elysia()`, `require("fastify")()`. */
const SERVER_ROUTER_INIT_RE = /(?:^|[\s,;({])(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;\n]+)?=\s*(?:new\s+)?(?:(?:express|koa|Koa)\s*\.\s*)?(?:Router|express|Hono|Koa|fastify|Fastify|Elysia|require\s*\(\s*['"](?:fastify|express|koa)['"]\s*\))\s*(?:<[^>\n]*>)?\s*\(/g;

/** Client modules whose verb calls are always outbound, whatever callback follows the URL. */
const OUTBOUND_CLIENT_MODULES = new Set(["needle", "https", "superagent"]);

/**
 * Whether the receiver or the arguments show a router registration
 * (`app.get("/x", handler)`, `router.post(...)`): the receiver is a known router
 * object or named like one, or a handler function is passed as an argument.
 * `classifyVerbCall` (verb-call.ts) asks this beside the claimed routes and plugin instances.
 */
export function isServerRouteDef(fn: Node, callNode: Node, routers: Set<string>): boolean {
  if (fn.type !== "member_expression") return false;
  const objRoot = (fn.childForFieldName("object")?.text ?? "").split(/[.[]/)[0]!;
  if (SERVER_ROUTER_OBJECTS.has(objRoot) || routers.has(objRoot)) return true;
  // A receiver named like an Express router/route (`productRouter.post(...)`,
  // `userRoute.get(...)`, `apiRoutes.delete(...)`) is an inbound route
  // registration even when the handler is an imported identifier
  // (`router.post("/x", authSeller, addProduct)`) rather than an inline function
  // — the literal `router` name is too narrow for the common `<name>Router`
  // convention, so the whole route file was being mis-read as outbound calls.
  if (/route(r|s)?$/i.test(objRoot)) return true;
  // An outbound client module never registers a route: `needle.get(url, (err, res) => …)`,
  // Node's `https.get(url, (res) => …)` take a response callback.
  if (OUTBOUND_CLIENT_MODULES.has(objRoot)) return false;
  const args = callNode.childForFieldName("arguments");
  if (args) {
    for (const a of args.namedChildren) {
      if (FUNCTION_NODE_TYPES.has(a.type)) return true;
      // A wrapped handler: `asyncHandler(async (req, res) => …)`, `catchAsync(function (…) {…})`.
      if (a.type === "call_expression" && (a.childForFieldName("arguments")?.namedChildren ?? []).some((x) => FUNCTION_NODE_TYPES.has(x.type))) return true;
    }
  }
  return false;
}

/**
 * A route registered on the server instance a plugin function is handed:
 * Fastify's `async function clubRoutes(instance, opts) { instance.get('/clubs', listClubs) }`
 * (also `fastify: FastifyInstance`, `(app, options, done)`). The receiver is the
 * enclosing function's first parameter, typed as a Fastify instance — or, followed
 * by the plugin's options parameter, not named like a client and handed a
 * handler last (`apiClient.get('/x', options)` stays a request).
 */
export function isPluginInstanceCall(fn: Node, callNode: Node): boolean {
  if (fn.type !== "member_expression") return false;
  const recv = fn.childForFieldName("object");
  if (recv?.type !== "identifier") return false;
  let scope: Node | null = callNode.parent;
  while (scope && !FUNCTION_NODE_TYPES.has(scope.type) && scope.type !== "function_declaration" && scope.type !== "method_definition") scope = scope.parent;
  const params = scope?.childForFieldName("parameters")?.namedChildren.filter((p) => p.type !== "comment") ?? [];
  const nameOf = (p: Node | undefined): string => (p?.childForFieldName("pattern") ?? p)?.text ?? "";
  if (params.length < 1 || nameOf(params[0]) !== recv.text) return false;
  const type = params[0]!.childForFieldName("type")?.text ?? "";
  if (/\bFastify(?:Instance|PluginInstance)?\b/.test(type)) return true;
  // Untyped, the signature alone: an instance not named like a client, handed a handler last.
  if (!/^_?(?:opts|options)$/.test(nameOf(params[1])) || HTTP_RECEIVER_RE.test(recv.text) || /client$/i.test(recv.text)) return false;
  const args = callNode.childForFieldName("arguments")?.namedChildren.filter((a) => a.type !== "comment") ?? [];
  const last = args[args.length - 1];
  return args.length >= 2 && !!last && (last.type === "identifier" || last.type === "member_expression" || FUNCTION_NODE_TYPES.has(last.type));
}

const routerReceiversOf = new WeakMap<Tree, Set<string>>();

/** Receivers a file makes a server router or app (`const reports = Router()`, `const app = new Hono()`), once per tree. */
export function serverRouterReceivers(tree: Tree): Set<string> {
  let found = routerReceiversOf.get(tree);
  if (found) return found;
  found = new Set();
  const text = tree.rootNode.text;
  if (/Router|express|Hono|Koa|fastify|Elysia/.test(text)) for (const m of text.matchAll(SERVER_ROUTER_INIT_RE)) found.add(m[1]!);
  routerReceiversOf.set(tree, found);
  return found;
}

/** Per tree: how many kept routes stand on each registration call (by node id); a dropped route gives its count back. */
const registrations = new WeakMap<Tree, Map<number, number>>();

/** The counts of the registration calls the route reader keeps in this tree, created on first use. */
export function registrationsOf(tree: Tree): Map<number, number> {
  let table = registrations.get(tree);
  if (!table) registrations.set(tree, (table = new Map()));
  return table;
}

/** Whether the route reader has run over this tree (it states a table even when it kept no route). */
export function routeReaderRan(tree: Tree): boolean {
  return registrations.has(tree);
}

/** The route reader stated this call as a route registration it kept. */
export function isClaimedRoute(call: Node): boolean {
  return registrations.get(call.tree)?.has(call.id) ?? false;
}
