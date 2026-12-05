import type { Node } from "web-tree-sitter";
import type { RouteInfo, RouteFact, CallInfo, ParamInfo, RouteParamInfo, RouteResponseInfo } from "../../../../types/analysis.js";
import { collectRouterCalls } from "./express-router-functions.js";
import { CONSTANT_REF, enclosingFunction, PATH_PARAM_ROUTE, readsAsExpress, relativeBindings, routerFactoryNames, type PathParamRoute } from "./path-helpers.js";
import { responsesOf } from "../responses.js";
import { enclosingFunctionNode, paramNames, stripQuotes } from "../../../shared/node-helpers.js";
import { applyRouteMeta, buildAuth, filterKind, pathParamNames, type GuardAttr } from "../../../shared/route-metadata.js";
import { HTTP_METHODS, collectCallNames } from "../../../routes/base.js";
import { scanRequestAccess } from "../request-access.js";
import { requiredSource } from "../imports-exports.js";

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
  "headers", "cache", "store", "map", "req", "res", "response", "ctx",
]);

/**
 * A real Express/router path starts with "/" (`/users/:id`) or is the "*"
 * catch-all. Config keys (`'minSpotColor'`) and CSS selectors (`'button'`)
 * don't — this rejects `.get()`-shaped calls that aren't routes.
 */
export function isRoutePath(path: string): boolean {
  return path === "*" || path.startsWith("/");
}

/**
 * A route path given as a constant — `router.get(ROUTES.CARS, h)`, `CARS_PATH`,
 * `ApiRoutes.club` — as a `${…}` hole the project pass fills from the module
 * stating it. Only a name that says it holds a path: `db.get(QUERY, params, cb)`
 * has the same shape.
 */
function constantRoutePath(arg: Node | null): string | null {
  if (!arg || (arg.type !== "member_expression" && arg.type !== "identifier")) return null;
  if (!CONSTANT_REF.test(arg.text)) return null;
  return arg.text.split(".").some((seg) => /(?:paths?|routes?|urls?|endpoints?)$/i.test(seg)) ? `\${${arg.text}}` : null;
}

/** Every hole of a path names a value (`/${SEASON}/clubs`, `${ROUTES.CARS}`) — what the project pass can fill. */
const NAME_HOLES = /^(?:[^$]|\$(?!\{)|\$\{\s*[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*\s*\})*$/;

/** The immediate object a member expression is called on, lowercased (e.g. `$.get` → "$"). */
export function receiverName(memberExpr: Node): string | null {
  const object = memberExpr.childForFieldName("object");
  if (!object) return null;
  if (object.type === "identifier") return object.text.toLowerCase();
  // `req.app.get(...)` → use the nearest segment ("app"), which is a router.
  if (object.type === "member_expression") {
    return object.childForFieldName("property")?.text?.toLowerCase() ?? null;
  }
  return null;
}

const FUNCTION_NODE_TYPES: ReadonlySet<string> = new Set(["arrow_function", "function_expression", "function"]);

/**
 * A middleware name that guards access rather than parsing, logging or
 * validating. Matched against the readable text of the argument
 * (`requireAuth`, `auth.required`, `ensureLoggedIn()`, `checkJwt`).
 */
const AUTH_IDIOM = /auth|guard|protect|permission|permit|role|admin|jwt|session|login|verify|ensure|require|isLogged|allow/i;
/** A call whose string arguments name roles: `authorize('admin')`, `requireRole('editor')`, `permit('staff')`. */
const ROLE_CALLEE = /role|authorize|permit/i;

/** Collapse whitespace so a multi-line `passport.authenticate(...)` reads as one string. */
function collapse(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** String literal arguments of a call (`authorize('a', 'b')` → a, b); null when any argument is not a string. */
function stringArgs(call: Node): string[] | null {
  const args = call.childForFieldName("arguments");
  if (!args) return null;
  const out: string[] = [];
  for (const a of args.namedChildren) {
    if (a.type === "string" || a.type === "template_string") out.push(stripQuotes(a.text));
    else if (a.type === "object") continue; // `passport.authenticate('jwt', { session: false })`
    else return null;
  }
  return out;
}

/**
 * What one middleware argument says about access, or null when it is not an
 * auth idiom (`express.json()`, `validate(schema)`, `upload.single('f')`).
 * Exported for the router-level `use` pass.
 */
export function guardFromMiddleware(arg: Node): GuardAttr | null {
  const text = collapse(arg.text);
  if (arg.type === "call_expression") {
    const callee = arg.childForFieldName("function")?.text ?? "";
    const strings = stringArgs(arg);
    // `passport.authenticate('jwt', …)` / `authenticate('local')` — the mechanism.
    if (/(^|\.)authenticate$/.test(callee)) {
      return { text, schemes: strings?.length ? strings : [], policies: strings?.length ? [] : [callee] };
    }
    if (!AUTH_IDIOM.test(callee)) return null;
    if (ROLE_CALLEE.test(callee) && strings && strings.length > 0) return { text, roles: strings };
    return { text, policies: [callee] };
  }
  if (arg.type === "identifier" || arg.type === "member_expression") {
    return AUTH_IDIOM.test(text) ? { text, policies: [text] } : null;
  }
  return null;
}

/** multer: `upload.single('avatar')` / `upload.array('photos')` / `upload.fields([{ name: 'a' }])` → form fields. */
function formFieldsFromMiddleware(arg: Node): string[] {
  if (arg.type !== "call_expression") return [];
  const callee = arg.childForFieldName("function");
  if (callee?.type !== "member_expression") return [];
  const method = callee.childForFieldName("property")?.text;
  const args = arg.childForFieldName("arguments");
  if (!args) return [];
  if (method === "single" || method === "array") {
    const first = args.namedChildren[0];
    return first && first.type === "string" ? [stripQuotes(first.text)] : [];
  }
  if (method === "fields") {
    return [...arg.text.matchAll(/name\s*:\s*(['"`])([^'"`]+)\1/g)].map((m) => m[2]!);
  }
  return [];
}

/** The handler function's request-object parameter: the first parameter when it is a plain identifier. */
function requestParamName(fn: Node): string | null {
  const params = fn.childForFieldName("parameters");
  if (!params) {
    // `req => …` — a single bare identifier parameter.
    const single = fn.childForFieldName("parameter");
    return single?.type === "identifier" ? single.text : null;
  }
  const first = params.namedChildren[0];
  if (!first) return null;
  const ident = first.type === "identifier" ? first : first.childForFieldName("pattern");
  return ident?.type === "identifier" ? ident.text : null;
}

/** An inline handler's parameter names, as the response reader needs them (`(req, res)`, `(c)`). */
export function handlerParamNames(fn: Node): ParamInfo[] {
  const params = fn.childForFieldName("parameters");
  const single = fn.childForFieldName("parameter");
  const nodes = params ? params.namedChildren : single ? [single] : [];
  return nodes.map((p) => {
    const ident = p.type === "identifier" ? p : p.childForFieldName("pattern");
    return { name: ident?.type === "identifier" ? ident.text : "", type: null, defaultValue: null };
  });
}

const VALIDATOR_RE = /valid|zod|schema|celebrate/i;
const BODY_PARTS = new Set(["json", "form", "body"]);

/**
 * The schema a validating middleware checks the body against:
 * `validate(createUser)`, `validateBody(schema)`, Hono's
 * `zValidator("json", schema)`, `validateRequest({ body: schema })`,
 * celebrate's `celebrate({ [Segments.BODY]: schema })` and
 * express-joi-validation's `validator.body(schema)`.
 */
export function validatedBody(m: Node): string | null {
  // Fastify: the route options `{ schema: { body: CreateUser } }`.
  if (m.type === "object") {
    for (const pair of m.namedChildren) {
      if (pair.type !== "pair" || pair.childForFieldName("key")?.text !== "schema") continue;
      const schema = pair.childForFieldName("value");
      for (const inner of schema?.type === "object" ? schema.namedChildren : []) {
        const v = inner.type === "pair" && inner.childForFieldName("key")?.text === "body" ? inner.childForFieldName("value") : null;
        if (v?.type === "identifier") return v.text;
      }
    }
    return null;
  }
  if (m.type !== "call_expression") return null;
  const callee = m.childForFieldName("function")?.text ?? "";
  const args = m.childForFieldName("arguments")?.namedChildren ?? [];
  const [a, b] = args;
  // express-joi-validation: `validator.body(schema)`.
  if (/valid/i.test(callee) && callee.endsWith(".body") && a?.type === "identifier" && args.length === 1) return a.text;
  if (!VALIDATOR_RE.test(callee.split(".").pop() ?? "")) return null;
  if (a?.type === "identifier" && args.length === 1) return a.text;
  if (a?.type === "string" && BODY_PARTS.has(stripQuotes(a.text)) && b?.type === "identifier") return b.text;
  if (a?.type === "object") {
    for (const pair of a.namedChildren) {
      const key = pair.type === "pair" ? pair.childForFieldName("key")?.text : undefined;
      // `body:`, or celebrate's `[Segments.BODY]:`.
      if ((key === "body" || key === "[Segments.BODY]") && pair.childForFieldName("value")?.type === "identifier") return pair.childForFieldName("value")!.text;
    }
  }
  return null;
}

/** `schema.parse(req.body)` (or `safeParse`, `parseAsync`, joi's `validate`/`validateAsync`, `await c.req.json()`) in the handler: the body's schema. */
function parsedBody(fn: Node): string | null {
  return /\b([A-Za-z_$][\w$]*)\.(?:parse|safeParse|parseAsync|safeParseAsync|validate|validateAsync)\(\s*(?:await\s+)?(?:req|request|ctx\.request|c\.req)\.(?:body\b|json\(\s*\))/.exec(fn.text)?.[1] ?? null;
}

/**
 * Parameters of an inline handler: the path's tokens (`/:id` → route), then
 * whatever the body reads off the request object, then multer form fields.
 * All inferred — nothing in Express declares a binding.
 */
export function inlineHandlerParams(path: string, fn: Node, formFields: readonly string[]): RouteParamInfo[] {
  const params: RouteParamInfo[] = [];
  const seen = new Set<string>();
  const add = (p: RouteParamInfo): void => {
    const key = `${p.binding}:${p.name}`;
    if (seen.has(key)) return;
    seen.add(key);
    params.push({ ...p, inferred: true });
  };
  for (const name of pathParamNames(path)) add({ name, type: null, binding: "route" });
  const reqName = requestParamName(fn);
  if (reqName) for (const acc of scanRequestAccess(fn.text, reqName)) add(acc);
  for (const f of formFields) add({ name: f, type: null, binding: "form" });
  return params;
}

/** A call that is a guard, or whose callee is named for a filter (`passport.authenticate('jwt')`, `rateLimit()`): middleware, never a handler. */
function isFilterCall(call: Node): boolean {
  return !!guardFromMiddleware(call) || !!filterKind(collapse(call.childForFieldName("function")?.text ?? ""));
}

/**
 * A wrapper call's argument that is a handler, not another filter: a name, a function, or a call that is no guard or
 * filter itself (`scoped('read', getAgeGroups)`, `compose(rateLimit(), getClubs)`). `withMiddleware(validateBody(schema))`
 * holds only filter calls, so it stays middleware.
 */
function handsOnAHandler(call: Node): boolean {
  return (call.childForFieldName("arguments")?.namedChildren ?? []).some((a) => {
    if (a.type === "identifier" || a.type === "member_expression" || FUNCTION_NODE_TYPES.has(a.type)) return true;
    if (a.type !== "call_expression") return false;
    return !isFilterCall(a);
  });
}

/** A wrapper call whose arguments are filter calls and nothing a route could run (`withMiddleware(validateBody(schema))`): middleware, no handler. */
function wrapsOnlyFilterCalls(call: Node): boolean {
  return !handsOnAHandler(call) && (call.childForFieldName("arguments")?.namedChildren ?? []).some((a) => a.type === "call_expression");
}

/** Per-route facts the router-level `use` pass needs, kept off the public RouteInfo. */
interface ExpressRouteMeta {
  receiver: string | null;
  guards: GuardAttr[];
  params: RouteParamInfo[];
  /** Guards on the same-file mounts this route was composed through (`app.use("/admin", requireAdmin, admin)`). */
  mountGuards?: GuardAttr[];
  /**
   * A route only on a receiver the file shows is a router: its path is a constant
   * (`router.get(ROUTES.CARS, h)`) or its handler a call (`createUploadHandler(…)`),
   * both shapes a client request shares.
   */
  needsRouter?: true;
  /**
   * The receiver is a router: a parameter of the function the route sits in, typed as one (`router: Router`), or one a
   * project function hands this one (`heldFromImportedCall`, the delegate facts state which).
   */
  routerKnown?: true;
  /**
   * A literal-path route on a receiver that shows the shape of a client request: an HTTP client instance built in place
   * (`axios.create({…}).post("/clubs", body)`) or a binding imported from a project module in a file that imports no server
   * framework (`import api from "@/http"; api.post("/clubs", body)`). It stays only on a receiver proven a router.
   */
  clientShaped?: true;
  /** The path is a parameter of the function registering it (`mountProgress(app, routePath)`): its calls bind it. */
  pathParam?: { fn: string; index: number; routerIsParam: boolean };
  /** The registration call this route stands on, and the per-tree counts it is part of (`registrations`). */
  registration?: { calls: Map<number, number>; id: number };
}
const routeMeta = new WeakMap<RouteInfo, ExpressRouteMeta>();

/** Per tree: how many kept routes stand on each registration call (by node id); a dropped route gives its count back. */
const registrations = new WeakMap<object, Map<number, number>>();

/**
 * The call is a route registration this reader states (`app.get("/clubs", list)`, one link of a Hono chain): the data-source
 * reader states no API call there. Read after the route reader ran over the same tree.
 */
export function isRouteRegistration(call: Node): boolean {
  return registrations.get(call.tree)?.has(call.id) ?? false;
}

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
  const names = (n: Node | null) => { for (const c of n?.descendantsOfType(["identifier", "shorthand_property_identifier_pattern"]) ?? []) if (c) projectNames.add(c.text); };
  for (const top of root.namedChildren) {
    const stmt = top.type === "export_statement" ? top.childForFieldName("declaration") ?? top : top;
    if (stmt.type === "function_declaration") { const n = stmt.childForFieldName("name")?.text; if (n) fnNames.add(n); continue; }
    if (stmt.type === "lexical_declaration" || stmt.type === "variable_declaration") {
      for (const d of stmt.namedChildren) {
        const v = d.type === "variable_declarator" ? d.childForFieldName("value") : null;
        const n = d.childForFieldName("name");
        if (v && n?.type === "identifier" && FUNCTION_NODE_TYPES.has(v.type)) fnNames.add(n.text);
        else for (const i of n?.type === "identifier" ? [n] : n?.descendantsOfType(["identifier", "shorthand_property_identifier_pattern"]) ?? []) if (i) valueNames.add(i.text);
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
    else for (const i of target?.descendantsOfType(["identifier", "shorthand_property_identifier_pattern"]) ?? []) if (i) names.add(i.text);
  }
  perTree.set(fn.id, names);
  return names;
}

/**
 * A verb call on a receiver that reads as a client: `axios.create({…}).post(…)` (an HTTP client built in place), or a
 * project import in a file that imports no server framework — never a parameter of the function the call sits in.
 */
function clientShapedReceiver(receiverNode: Node | null, at: Node): boolean {
  if (!receiverNode) return false;
  if (receiverNode.type === "call_expression") {
    const callee = receiverNode.childForFieldName("function");
    if (callee?.type !== "member_expression" || !/^(?:create|extend|instance)$/.test(callee.childForFieldName("property")?.text ?? "")) return false;
    const head = callee.childForFieldName("object");
    const name = head?.type === "identifier" ? head.text.toLowerCase() : "";
    return NON_ROUTER_RECEIVERS.has(name) || /client$/.test(name);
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

/** A route another reader built (AdonisJS resources) takes part in the router-level guard pass like one read here. */
export function adoptExpressRoute(route: RouteInfo, receiver: string | null): void {
  routeMeta.set(route, { receiver, guards: [], params: [...pathParamNames(route.path)].map((name) => ({ name, type: null, binding: "route" as const, inferred: true })) });
}

/** Guards a group or route chain states (`.use(middleware.auth())`) on a route read here: the route's own, in source order. */
export function addExpressRouteGuards(route: RouteInfo, middleware: Node[]): void {
  const meta = routeMeta.get(route);
  for (const m of middleware) {
    route.middleware.push(collapse(m.text));
    const guard = guardFromMiddleware(m);
    if (guard && meta) meta.mountGuards = [...(meta.mountGuards ?? []), guard];
  }
}

/**
 * Express-style: app.get("/path", handler). Runs the per-node visitor over
 * the tree and then the router-level guard pass.
 */
export function extractExpressRoutes(root: Node, routes: RouteInfo[]): void {
  walkForRoutes(root, routes);
  applyRouterLevelGuards(root, routes);
}

const honoFiles = new WeakMap<object, boolean>();
/** The file imports Hono: `.route(path, app)` is then a mount, not a chained Express `router.route(path)`. */
function isHonoFile(node: Node): boolean {
  let known = honoFiles.get(node.tree);
  if (known === undefined) {
    known = /\bfrom\s+['"]hono(?:\/[^'"]*)?['"]|require\(\s*['"]hono['"]/.test(node.tree.rootNode.text);
    honoFiles.set(node.tree, known);
  }
  return known;
}

/**
 * The outermost call of a chain `call` sits in (`a.x().y().z()` → the `z()` call), and the name the chain is declared
 * into (`const api = …`), if any.
 */
function chainTop(call: Node): { top: Node; declared: Node | null } {
  let top = call;
  for (;;) {
    const member = top.parent;
    const outer = member?.parent;
    if (member?.type === "member_expression" && member.childForFieldName("object")?.id === top.id && outer?.type === "call_expression" && outer.childForFieldName("function")?.id === member.id) top = outer;
    else break;
  }
  const declared = top.parent?.type === "variable_declarator" && top.parent.childForFieldName("value")?.id === top.id ? top.parent.childForFieldName("name") : null;
  return { top, declared };
}

/**
 * The receiver a chained Hono registration stands on: the variable the whole chain is declared into
 * (`const clubs = new Hono().get(…).post(…)`), else the identifier it starts from (`app.basePath('/v1').get(…)`), else none —
 * and the `basePath` steps below this call that no declared instance carries (those reach `applyHonoBasePaths`).
 */
function honoChain(call: Node): { receiver: string | null; prefix: string } | null {
  const steps: string[] = [];
  let obj: Node | null = call.childForFieldName("function")?.childForFieldName("object") ?? null;
  while (obj?.type === "call_expression") {
    const f = obj.childForFieldName("function");
    if (f?.type !== "member_expression") return null;
    if (f.childForFieldName("property")?.text === "basePath") {
      const arg = obj.childForFieldName("arguments")?.namedChildren[0];
      if (arg?.type === "string") steps.unshift(stripQuotes(arg.text));
    }
    obj = f.childForFieldName("object");
  }
  if (!obj) return null;
  const { top, declared } = chainTop(call);
  if (declared?.type === "identifier") return { receiver: declared.text.toLowerCase(), prefix: "" };
  const prefix = steps.reduce((acc, step) => joinPrefix(acc, step), "");
  return { receiver: obj.type === "identifier" ? obj.text.toLowerCase() : null, prefix };
}

/**
 * A chained registration on a router built in one expression: `Router().use(clubs).use("/x", players)` (and
 * `express.Router()`). Returns the variable the whole chain is declared into, `null` when it is not (an exported or
 * returned chain), or `undefined` when the call is not on such a chain.
 *
 * A path-less `.use(name)` on a chain rooted in `Router()` / `express.Router()` —
 * `const api = Router().use(clubs).use(players); export default Router().use("/api", api)` — is a mount row (empty
 * path, receiver = the variable the chain is declared into, or none for a chain exported as the module's router). A
 * chain handed to another call is left alone, a name that is no router file adds nothing, a plain `router.use(name)`
 * stays unread. The same-file composer gives the rows the prefix of the local mount of that variable and the project
 * pass joins each named router file under it; surviving cross-file mount rows of a locally mounted receiver take that
 * receiver's prefix too (test: chained-router.test.ts; shared/router-mounts.ts).
 */
function routerChainReceiver(call: Node): string | null | undefined {
  let obj: Node | null = call.childForFieldName("function")?.childForFieldName("object") ?? null;
  let rooted = false;
  while (obj?.type === "call_expression") {
    const f = obj.childForFieldName("function");
    if (f?.type === "identifier" && f.text === "Router") { rooted = true; break; }
    if (f?.type !== "member_expression") return undefined;
    if (f.childForFieldName("property")?.text === "Router" && f.childForFieldName("object")?.type === "identifier") { rooted = true; break; }
    obj = f.childForFieldName("object");
  }
  if (!rooted) return undefined;
  const { top, declared } = chainTop(call);
  if (declared?.type === "identifier") return declared.text.toLowerCase();
  // The module's own router: `export default Router().use(clubs)` / `module.exports = Router().use(clubs)`. Anywhere else
  // (an argument, a return) the chain is somebody else's router, and says nothing about this file's.
  const owner = top.parent;
  const exported = owner?.type === "export_statement" || (owner?.type === "assignment_expression" && /^module\.exports$/.test(owner.childForFieldName("left")?.text ?? ""));
  return exported ? null : undefined;
}

function walkForRoutes(node: Node, routes: RouteInfo[]) {
  visitExpressRoute(node, routes);
  for (const child of node.children) {
    walkForRoutes(child, routes);
  }
}

/**
 * Inspect a single node for an Express-style route registration. Routes
 * pushed here carry no `auth`/`params` yet — `applyRouterLevelGuards` must
 * run once over the same tree afterwards to write them (it needs every
 * `router.use(guard)` in the file, which a per-node visit cannot see).
 */
export function visitExpressRoute(node: Node, routes: RouteInfo[]): void {
  if (node.type === "call_expression") {
    const fn = node.childForFieldName("function");
    if (fn?.type === "member_expression") {
      const prop = fn.childForFieldName("property");
      let method = prop?.text?.toLowerCase();
      let receiver = receiverName(fn);
      // Hono chains its registrations on one expression: `new Hono().basePath('/api').get('/x', h).route('/clubs', clubs)`.
      const chain = /^(?:call|new)_expression$/.test(fn.childForFieldName("object")?.type ?? "") && isHonoFile(node) ? honoChain(node) : null;
      if (chain) receiver = chain.receiver;
      // `const api = Router().use(clubs).use(players)`: the registrations stand on the declared variable.
      const routerChain = method === "use" && !chain ? routerChainReceiver(node) : undefined;
      if (routerChain) receiver = routerChain;
      // Hono mounts a sub-app with `app.route("/clubs", clubs)`, which Express spells `app.use`.
      if (method === "route" && isHonoFile(node)) method = "use";

      // Outbound HTTP clients are excluded both by the denylist and by a
      // `*Client` suffix (`accountApiClient`, `licenseApiClient`, …) that no
      // fixed list could enumerate — these carry a body/config arg, not a handler.
      const isClientReceiver = !!receiver && (NON_ROUTER_RECEIVERS.has(receiver) || /client$/.test(receiver));
      if (method && HTTP_METHODS.has(method) && !isClientReceiver) {
        const args = node.childForFieldName("arguments");
        if (args) {
          const firstArg = args.child(1); // skip '('
          // `app.get(routePath, h)` inside `function mountProgress(app, routePath)`: the path each call hands it.
          const helper = method !== "use" && firstArg?.type === "identifier" ? enclosingFunction(node) : null;
          const paramIndex = helper ? helper.params.indexOf(firstArg!.text) : -1;
          const receiverNode = fn.childForFieldName("object");
          const pathParam = helper && paramIndex >= 0
            ? { fn: helper.name, index: paramIndex, routerIsParam: receiverNode?.type === "identifier" && helper.params.includes(receiverNode.text) }
            : null;
          const constant = pathParam ? `\${${firstArg!.text}}` : method !== "use" ? constantRoutePath(firstArg) : null;
          // `Router().use(clubs)`: a router handed to a chain with no path, mounted where the chain is (the project pass
          // resolves the name to its file, and drops it when it names no router — a name that reads as a guard may be a controller, `authController`).
          const chainedRouter = routerChain !== undefined && args.namedChildren.length === 1 && firstArg?.type === "identifier";
          const paths = chainedRouter ? [""] : constant !== null ? [constant] :
            firstArg &&
            (firstArg.type === "string" || firstArg.type === "template_string") &&
            isRoutePath(stripQuotes(firstArg.text)) &&
            // A router mounts under a base constant (`${API_BASE}/clubs`); a hole that
            // computes a value (`${encodeURIComponent(club.slug)}`, `${ids[0]}`) is a
            // client building a request URL.
            !/\$\{[^}]*[(\[]/.test(firstArg.text)
              ? [stripQuotes(firstArg.text)]
              // `app.get(/^\/(clubs|leagues)\/([^/]+)$/, …)`: the paths the pattern describes.
              : firstArg?.type === "regex" && method !== "use" ? regexRoutePaths(firstArg.childForFieldName("pattern")?.text ?? "") : [];
          for (let path of paths) {
            if (chain?.prefix) path = joinPrefix(chain.prefix, path);
            // Everything after the path, with `[a, b]` middleware arrays flattened.
            const rest: Node[] = [];
            for (const arg of args.namedChildren.slice(chainedRouter ? 0 : 1)) {
              if (arg.type === "array") rest.push(...arg.namedChildren);
              else rest.push(arg);
            }
            // AdonisJS names a controller action as `[ClubsController, 'index']` or `'#controllers/clubs_controller.index'`.
            const controllerAction = adonisAction(args.namedChildren[args.namedChildren.length - 1]!);
            if (controllerAction) rest.length = Math.max(0, rest.length - (args.namedChildren[args.namedChildren.length - 1]!.type === "array" ? 2 : 1));
            // A handler wrapped in an error/async adapter — `asyncHandler(async (req, res) => …)`,
            // `wrap(getUsers)`, `catchAsync(ctrl.list)` — is the function it wraps.
            const wrapped = rest.length > 0 && !controllerAction ? unwrapHandler(rest[rest.length - 1]!) : null;
            if (wrapped) rest[rest.length - 1] = wrapped;
            // koa-router mounts a router by its middleware: `router.use("/clubs", clubs.routes())`.
            const routerMiddleware = method === "use" && rest.length > 0 ? routerOfMiddleware(rest[rest.length - 1]!) : null;
            if (routerMiddleware) rest[rest.length - 1] = routerMiddleware;
            // A router loaded where it is mounted: `app.use("/api", require("./routes/api"))`.
            const mountModule = method === "use" && rest.length > 0 ? requiredSource(rest[rest.length - 1]!) : null;
            const last = controllerAction ? undefined : rest[rest.length - 1];
            const lastArgIsFn = !!last && FUNCTION_NODE_TYPES.has(last.type);

            // The last argument is the handler: an inline function, or the
            // identifier of one declared elsewhere. Everything before it is
            // middleware — including the guards that used to be mistaken for
            // the handler (`router.get('/', requireAuth, async (req, res) => …)`).
            let handler: string | null = null;
            let middlewareNodes: Node[] = [];
            let factoryHandler = false;
            if (controllerAction) {
              handler = controllerAction;
              middlewareNodes = rest;
            } else if (lastArgIsFn) {
              middlewareNodes = rest.slice(0, -1);
            } else if (last && (last.type === "identifier" || last.type === "member_expression" || mountModule !== null)) {
              handler = last.text;
              middlewareNodes = rest.slice(0, -1);
            } else if (last?.type === "call_expression" && method !== "use") {
              // A handler a factory builds (`createUploadHandler({ dir })`): named by the factory. A client request's
              // payload has the same shape (`api.post("/clubs", toPayload(club))`), so only on a proven router.
              const callee = last.childForFieldName("function");
              // A guard or filter a factory makes (`passport.authenticate('jwt')`, `rateLimit()`) is middleware, no handler: by the factory's own name,
              // not its arguments (`scoped('read', validateKit)` is a route).
              if (callee && (callee.type === "identifier" || callee.type === "member_expression") && !isFilterCall(last) && !wrapsOnlyFilterCalls(last)) {
                handler = callee.text;
                middlewareNodes = rest.slice(0, -1);
                factoryHandler = true;
              }
            }

            // Middleware in source order; the auth idioms among them also
            // become guards for `auth`.
            const middlewareArgNodes = routeMiddlewareNodes(middlewareNodes);
            const middleware: string[] = [];
            const guards: GuardAttr[] = [];
            const formFields: string[] = [];
            for (const m of middlewareArgNodes) {
              if (m.type !== "identifier" && m.type !== "member_expression" && m.type !== "call_expression") continue;
              middleware.push(collapse(m.text));
              const guard = guardFromMiddleware(m);
              if (guard) guards.push(guard);
              formFields.push(...formFieldsFromMiddleware(m));
            }

            // Params only for an inline handler. An identifier handler is
            // declared elsewhere: the project-level join fills `params` from
            // that function's `requestAccess`, and only when none are set here.
            let calls: CallInfo[] = [];
            let params: RouteParamInfo[] = [];
            let responses: RouteResponseInfo[] | undefined;
            if (lastArgIsFn) {
              calls = collectCallNames(last!);
              params = inlineHandlerParams(path, last!, formFields);
              responses = responsesOf(handlerParamNames(last!), last!.childForFieldName("body"));
            }
            // The schema the body is validated with names its type (a zod schema, a DTO).
            const bodySchema = middlewareNodes.map(validatedBody).find(Boolean) ?? (lastArgIsFn ? parsedBody(last!) : null);
            if (bodySchema) {
              if (params.length === 0) params = [...pathParamNames(path)].map((name) => ({ name, type: null, binding: "route" as const, inferred: true }));
              params = [{ name: "body", type: bodySchema, binding: "body", inferred: true }, ...params.filter((p) => !(p.binding === "body" && p.name === "body"))];
            }

            // A real Express/router registration always supplies a handler — a
            // function (`app.get("/x", (req,res)=>…)`) or a middleware/handler
            // identifier (`app.get("/x", getUsers)`). An outbound HTTP-client
            // call (`apiClient.get("/x", { params })`) has only a URL + optional
            // config object and NO handler, so the receiver denylist can't keep
            // up with names like `accountApiClient`. Require a handler so those
            // stay api-calls instead of inflating the route map (and colliding
            // with the real backend route in the frontend→API join).
            if (handler !== null || lastArgIsFn) {
              const route: RouteInfo = {
                path,
                httpMethod: method === "use" ? null : method.toUpperCase(),
                kind: "api",
                handler,
                calls,
                middleware,
                line: node.startPosition.row + 1,
                ...(lastArgIsFn ? { handlerEndLine: last!.endPosition.row + 1 } : {}),
                ...(responses ? { responses } : {}),
              };
              const encl = enclosingFunction(node);
              if (encl) route.declaredIn = encl.name;
              if (method === "use") route.mount = true;
              // Registered on the router this function is handed (`function mountClubs(router) { router.get(…) }`):
              // its path is the part the function knows; the calls handing it a router state the rest (express-router-functions.ts).
              else if (receiverNode?.type === "identifier" && encl?.params.includes(receiverNode.text)) route.owner = `fn:${encl.name}`;
              const names = middlewareCalleeNames(middlewareArgNodes);
              if (names.length > 0) route.middlewareCalls = names;
              if (mountModule !== null) route.mountModule = mountModule;
              const needsRouter = constant !== null || factoryHandler;
              const clientShaped = !needsRouter && method !== "use" && !chain && routerChain === undefined && clientShapedReceiver(receiverNode, node);
              let registered = registrations.get(node.tree);
              if (!registered) registrations.set(node.tree, (registered = new Map()));
              registered.set(node.id, (registered.get(node.id) ?? 0) + 1);
              routeMeta.set(route, {
                registration: { calls: registered, id: node.id },
                receiver,
                guards,
                params,
                ...(needsRouter ? { needsRouter: true as const } : {}),
                ...(clientShaped ? { clientShaped: true as const } : {}),
                ...(pathParam ? { pathParam } : {}),
                ...(needsRouter && receiverNode?.type === "identifier" && (typedRouterParam(node, receiverNode.text) || heldFromImportedCall(node, receiverNode.text)) ? { routerKnown: true as const } : {}),
              });
              routes.push(route);
            }
          }
        }
      }
    }
  }
}

/**
 * `router.use(requireAuth)` / `app.use(passport.authenticate('jwt'))` with no
 * path guards every route registered on that receiver LATER in the file —
 * Express runs middleware in registration order. Collected from the file's
 * top-level statements, then written onto each route together with its own
 * guards and params. Non-auth `use` middleware says nothing about access, so
 * it is not a guard; the kinds that protect or shape a request (`rateLimit()`,
 * `cors()`, `csurf()`, a validator) are inherited as `filters` instead.
 */
export function applyRouterLevelGuards(root: Node, routes: RouteInfo[], sourceText?: string, facts?: RouteFact[]): void {
  dropUnprovenConstantRoutes(routes, sourceText ?? root.text);
  // A route whose path its function is handed: where it sits, for the pass binding each call's path.
  for (const r of routes) {
    const p = routeMeta.get(r)?.pathParam;
    if (p) facts?.push({ kind: PATH_PARAM_ROUTE, line: r.line, data: { fn: p.fn, index: p.index } satisfies PathParamRoute });
  }
  if (sourceText === undefined || sourceText.includes("prefix")) applyRouterPrefixes(root, routes);
  if (sourceText === undefined || sourceText.includes("basePath(")) applyHonoBasePaths(root, routes);
  composeLocalMounts(routes);
  if (facts && (sourceText === undefined || sourceText.includes("("))) collectRouterCalls(root, routes, sourceText ?? root.text, facts, (r) => routeMeta.get(r)?.guards ?? []);
  // A path holding names (`${ROUTES.CARS}`, `/${SEASON}/clubs`), with this file's prefixes composed: the template
  // the project pass fills from the modules stating them. A mount keeps its prefix as written.
  for (const r of routes) if (!r.mount && !r.pathTemplate && r.path.includes("${") && NAME_HOLES.test(r.path)) r.pathTemplate = r.path;
  /** `scope`: the plugin function a Fastify hook sits in — it guards the routes written inside it, nothing outside. */
  const routerGuards: Array<{ receiver: string; line: number; guard: GuardAttr; scope?: { from: number; to: number } }> = [];
  const routerFilters: Array<{ receiver: string; line: number; text: string }> = [];
  /** The functions every `receiver.use(…)` or `addHook(…)` names, guard or not: what they read at request time is each later route's. */
  const routerCalls: Array<{ receiver: string; line: number; names: string[]; scope?: { from: number; to: number } }> = [];
  /** Receivers this file registers routes on — an `app.use(router)` hands on a router, not middleware. */
  const routeReceivers = new Set(
    routes.map((r) => routeMeta.get(r)?.receiver).filter((r): r is string => !!r),
  );
  /** A router mounted with `.use(other.routes())` or `use(path, other)` inherits that parent's earlier `use` middleware. */
  const routerParent = new Map<string, string>();
  const mountArg = (arg: Node): boolean =>
    routerOfMiddleware(arg) !== null || (arg.type === "identifier" && routeReceivers.has(arg.text.toLowerCase()));
  const recordMountParent = (parentRecv: string, arg: Node): void => {
    const id = routerOfMiddleware(arg);
    if (id?.type === "identifier") routerParent.set(id.text.toLowerCase(), parentRecv);
    else if (arg.type === "identifier" && routeReceivers.has(arg.text.toLowerCase())) routerParent.set(arg.text.toLowerCase(), parentRecv);
  };
  const visitRouterUse = (call: Node): void => {
    const fn = call.childForFieldName("function");
    if (fn?.type !== "member_expression" || fn.childForFieldName("property")?.text !== "use") return;
    const receiver = receiverName(fn);
    if (!receiver || NON_ROUTER_RECEIVERS.has(receiver)) return;
    const args = call.childForFieldName("arguments")?.namedChildren ?? [];
    if (args.length === 0) return;
    const line = call.startPosition.row + 1;
    const pathFirst = args[0]!.type === "string" || args[0]!.type === "template_string";
    const middleware = (pathFirst ? args.slice(1) : args).flatMap(composedMiddleware).filter((n) => !mountArg(n));
    for (const arg of pathFirst ? args.slice(1) : args) recordMountParent(receiver, arg);
    const used = middlewareCalleeNames(middleware);
    if (used.length > 0) routerCalls.push({ receiver, line, names: used });
    for (const arg of middleware) {
      const guard = guardFromMiddleware(arg);
      if (guard) routerGuards.push({ receiver, line, guard });
      else if (filterKind(collapse(arg.text))) routerFilters.push({ receiver, line, text: collapse(arg.text) });
    }
  };
  const walkRouterUses = (node: Node): void => {
    if (node.type === "call_expression") visitRouterUse(node);
    if (node.type === "binary_expression" && node.childForFieldName("operator")?.text === "&&") {
      const right = node.childForFieldName("right");
      if (right?.type === "call_expression") visitRouterUse(right);
    }
    for (const child of node.namedChildren) walkRouterUses(child);
  };
  walkRouterUses(root);
  if (sourceText === undefined || sourceText.includes("addHook")) collectFastifyHooks(root, routerGuards, routerCalls);

  for (const route of routes) {
    const meta = routeMeta.get(route);
    if (!meta) continue;
    routeMeta.delete(route);
    const recvChain = new Set<string>();
    if (meta.receiver) {
      for (let r: string | undefined = meta.receiver; r; r = routerParent.get(r)) recvChain.add(r);
    }
    const inherited = routerGuards
      .filter((g) => recvChain.has(g.receiver) && g.line < route.line && (!g.scope || (route.line >= g.scope.from && route.line <= g.scope.to)))
      .map((g) => g.guard);
    // Middleware keeps source order (router-level first, then the route's own
    // arguments as written), so `applyRouteMeta` is used only for params; the
    // auth merge is the same `buildAuth` it would call.
    // The route's own middleware that is not a guard: a rate limiter, a validator…
    const guardTexts = new Set(meta.guards.map((g) => g.text));
    const ownFilters = route.middleware.filter((m) => !guardTexts.has(m));
    if (inherited.length > 0) route.middleware = [...inherited.map((g) => g.text), ...route.middleware];
    const auth = buildAuth([...(meta.mountGuards ?? []), ...inherited], meta.guards);
    if (auth) route.auth = auth;
    const inheritedFilters = routerFilters.filter((f) => recvChain.has(f.receiver) && f.line < route.line).map((f) => f.text);
    applyRouteMeta(route, { params: meta.params, inheritedFilters, filters: ownFilters });
    // Router-level middleware first (registration order), then the route's own: the functions the symbol linker resolves.
    if (!route.mount) {
      const calls = [
        ...new Set([
          ...routerCalls
            .filter(
              (c) =>
                recvChain.has(c.receiver) &&
                c.line < route.line &&
                (!c.scope || (route.line >= c.scope.from && route.line <= c.scope.to)),
            )
            .flatMap((c) => c.names),
          ...(route.middlewareCalls ?? []),
        ]),
      ];
      if (calls.length > 0) route.middlewareCalls = calls;
    }
  }
}

/** A parameter typed as a router (`function registerClubs(router: Router)`) is one, whoever hands it: read in the function the route sits in only. */
function typedRouterParam(at: Node, name: string): boolean {
  const params = enclosingFunctionNode(at)?.childForFieldName("parameters");
  return !!params && params.namedChildren.some((p) => p.childForFieldName("pattern")?.text === name && /^\??\s*:\s*(?:express\.)?I?Router$/.test(p.childForFieldName("type")?.text ?? ""));
}

/** Per tree: the relative bindings, whether the file reads as Express, and per function the variables it holds from an imported call and returns. */
interface HeldIndex { names: Set<string>; express: boolean; held: Map<number, Set<string>> }
const heldIndexes = new WeakMap<object, HeldIndex>();
/**
 * A receiver a project function hands over: held in a variable the function returns, from a call on a relatively
 * imported binding (`const router = kit.init("player"); router.post(…); return router`), or the parameter of a function
 * written in place as an argument of such a call (`kit.init("x", undefined, (r) => r.get(…))`), in a file that imports or requires `express`. Only the shape: the
 * delegate pass (express-mounted-routers.ts) states what the callee returns, and a route on a receiver it names no
 * router for keeps the path it was written with.
 */
function heldFromImportedCall(at: Node, name: string): boolean {
  const fn = enclosingFunctionNode(at);
  if (!fn) return false;
  let index = heldIndexes.get(at.tree);
  if (!index) {
    const root = at.tree.rootNode;
    const express = readsAsExpress(root);
    heldIndexes.set(at.tree, (index = { names: express ? relativeBindings(root).names : new Set(), express, held: new Map() }));
  }
  if (!index.express) return false;
  const { names } = index;
  const importedCall = (call: Node | null | undefined): boolean => {
    const callee = call?.type === "call_expression" ? call.childForFieldName("function") : null;
    const head = callee?.type === "identifier" ? callee : callee?.type === "member_expression" ? callee.childForFieldName("object") : null;
    return head?.type === "identifier" && names.has(head.text);
  };
  // `(r) => …` / `function (r) { … }` handed to a call: the receiver is its parameter.
  const args = fn.parent;
  if (FUNCTION_NODE_TYPES.has(fn.type) && args?.type === "arguments") {
    return paramNames(fn).includes(name) && importedCall(args.parent);
  }
  let held = index.held.get(fn.id);
  if (!held) {
    held = new Set();
    index.held.set(fn.id, held);
    const returned = new Set<string>();
    for (const r of fn.descendantsOfType("return_statement")) if (r && r.namedChildren[0]?.type === "identifier" && enclosingFunctionNode(r)?.id === fn.id) returned.add(r.namedChildren[0].text);
    if (returned.size > 0) {
      for (const d of fn.descendantsOfType("variable_declarator")) {
        const n = d?.childForFieldName("name")?.text;
        if (d && n && returned.has(n) && enclosingFunctionNode(d)?.id === fn.id && importedCall(d.childForFieldName("value"))) held.add(n);
      }
    }
  }
  return held.has(name);
}

/**
 * A route whose path is a constant (`router.get(ROUTES.CARS, h)`) or whose handler is a call has
 * the shape of a client request (`this.requests.put(routes.password, payload)`): it stays only on a receiver the file
 * shows is a router — one made by a router factory, or one registering a route by a literal path.
 */
function dropUnprovenConstantRoutes(routes: RouteInfo[], sourceText: string): void {
  if (!routes.some((r) => routeMeta.get(r)?.needsRouter || routeMeta.get(r)?.clientShaped)) return;
  const routers = routerFactoryNames(sourceText);
  for (const r of routes) {
    const meta = routeMeta.get(r);
    if (meta?.receiver && !meta.needsRouter && !meta.clientShaped) routers.add(meta.receiver);
  }
  const drop = (r: RouteInfo, meta: ExpressRouteMeta | undefined): false => {
    routeMeta.delete(r);
    const reg = meta?.registration;
    if (reg) {
      const left = (reg.calls.get(reg.id) ?? 1) - 1;
      if (left > 0) reg.calls.set(reg.id, left);
      else reg.calls.delete(reg.id);
    }
    return false;
  };
  const kept = routes.filter((r) => {
    const meta = routeMeta.get(r);
    if (meta?.clientShaped && !(meta.receiver && routers.has(meta.receiver))) return drop(r, meta);
    // A helper handed its router too (`function mountProgress(app, routePath)`) registers on whatever router its caller has.
    if (!meta?.needsRouter || meta.pathParam?.routerIsParam || meta.routerKnown || (meta.receiver && routers.has(meta.receiver))) return true;
    return drop(r, meta);
  });
  routes.splice(0, routes.length, ...kept);
}

/**
 * The functions a middleware argument names (`RouteInfo.middlewareCalls`): `loadClub`, `auth.requireSession`, or the
 * factory of `limit(10)` / `auth.session(db)` — the call the middleware is built by. Anything else (an inline function,
 * an object) names none; one no project function matches is simply never linked.
 */
export function middlewareCalleeNames(nodes: readonly Node[]): string[] {
  const names: string[] = [];
  for (const n of nodes) {
    const target = n.type === "call_expression" ? n.childForFieldName("function") : n;
    if (target && (target.type === "identifier" || target.type === "member_expression")) names.push(target.text.replace(/\s+/g, ""));
  }
  return names;
}

/**
 * What one `use(…)` argument stands for: koa-compose's `compose([authenticate, rateLimit])`
 * is its middleware, one by one; anything else is itself.
 *
 * Express states `router.use(fn)`, `app.use(path, mw, router)` mounts and each route's own middleware arguments (plus
 * what an earlier `router.use(…)` of its receiver names) as `RouteInfo.middlewareCalls`; a name the file imports is
 * resolved through that import (`resolveMiddlewareName`: `const { loadClub } = require("./auth")`, a namespace),
 * never a leaf-name guess. Koa shares the `use` pass: middleware on a receiver reaches routes on that receiver and on
 * routers mounted with `.routes()` deeper in the chain; a `new Koa()` bootstrap that calls `callback()` /
 * `mountRouters` records named `app.use` callables (not anonymous arrows) as a `koa-app-middleware` fact and the
 * resolver adds them as `inheritedMiddleware` on every API route of the sub-project (Express-only bootstraps emit no
 * fact).
 */
export function composedMiddleware(arg: Node): Node[] {
  if (arg.type !== "call_expression") return [arg];
  const callee = arg.childForFieldName("function")?.text ?? "";
  if (!/^(?:[\w$]+\.)?compose$/.test(callee)) return [arg];
  const args = arg.childForFieldName("arguments")?.namedChildren ?? [];
  return (args.length === 1 && args[0]!.type === "array" ? args[0]!.namedChildren : args).flatMap(composedMiddleware);
}

const FASTIFY_GUARD_HOOKS = new Set(["onRequest", "preParsing", "preValidation", "preHandler"]);

/** A Fastify shorthand route's options object: `{ preHandler: fn }` or `[fn, …]`. */
function fastifyRouteOptionHooks(obj: Node): Node[] {
  if (obj.type !== "object") return [];
  const out: Node[] = [];
  for (const pair of obj.namedChildren) {
    if (pair.type !== "pair") continue;
    const key = stripQuotes(pair.childForFieldName("key")?.text ?? "");
    if (!FASTIFY_GUARD_HOOKS.has(key)) continue;
    const v = pair.childForFieldName("value");
    for (const m of v?.type === "array" ? v.namedChildren : v ? [v] : []) {
      if (m.type === "identifier" || m.type === "member_expression" || m.type === "call_expression") out.push(m);
    }
  }
  return out;
}

/** Middleware nodes on a registration, with Fastify route option hooks flattened in. */
function routeMiddlewareNodes(nodes: readonly Node[]): Node[] {
  return nodes.flatMap((m) => (m.type === "object" ? fastifyRouteOptionHooks(m) : [m]));
}

/**
 * Fastify's `instance.addHook('preHandler', guard)` — in any plugin function, since that is
 * where Fastify code writes it — guards the routes registered on that instance after it, inside
 * the function it sits in. Only a hook named for checking the caller counts (`guardFromMiddleware`).
 *
 * Fastify: `instance.addHook('preHandler'|'onRequest'|'preValidation'|'preParsing', fn)` in a plugin function does
 * the same as Express `use` for routes registered inside it (scoped to the enclosing function);
 * `fastify.route({ preHandler: … })` / shorthand `{ preHandler }` name hook callables on the row; core's symbol
 * linker resolves them like Express middleware (`viaMiddleware`).
 */
function collectFastifyHooks(
  root: Node,
  routerGuards: Array<{ receiver: string; line: number; guard: GuardAttr; scope?: { from: number; to: number } }>,
  routerCalls: Array<{ receiver: string; line: number; names: string[]; scope?: { from: number; to: number } }>,
): void {
  const walk = (node: Node): void => {
    if (node.type === "call_expression") {
      const fn = node.childForFieldName("function");
      if (fn?.type === "member_expression" && fn.childForFieldName("property")?.text === "addHook") {
        const [name, hook] = node.childForFieldName("arguments")?.namedChildren ?? [];
        const receiver = receiverName(fn);
        if (receiver && name?.type === "string" && FASTIFY_GUARD_HOOKS.has(stripQuotes(name.text)) && hook) {
          let scope: Node | null = node.parent;
          while (scope && !/^(?:arrow_function|function_expression|function_declaration|function|method_definition|generator_function)$/.test(scope.type)) scope = scope.parent;
          const scopeRange = scope ? { from: scope.startPosition.row + 1, to: scope.endPosition.row + 1 } : undefined;
          const names = middlewareCalleeNames([hook]);
          if (names.length > 0) {
            routerCalls.push({
              receiver,
              line: node.startPosition.row + 1,
              names,
              ...(scopeRange ? { scope: scopeRange } : {}),
            });
          }
          const guard = guardFromMiddleware(hook);
          if (guard) {
            routerGuards.push({
              receiver,
              line: node.startPosition.row + 1,
              guard,
              ...(scopeRange ? { scope: scopeRange } : {}),
            });
          }
        }
      }
    }
    for (const child of node.namedChildren) walk(child);
  };
  walk(root);
}

/**
 * An AdonisJS controller action handed as a route's last argument — `[ClubsController, 'index']`
 * (v6, the controller a lazy import binds) or `'#controllers/clubs_controller.index'` /
 * `'ClubsController.index'` (a string naming the controller) — as `ClubsController.index`.
 */
function adonisAction(arg: Node): string | null {
  if (arg.type === "array") {
    const [controller, action] = arg.namedChildren;
    if (arg.namedChildren.length === 2 && controller && (controller.type === "identifier" || controller.type === "member_expression") && action?.type === "string") {
      return `${controller.text.split(".").pop()}.${stripQuotes(action.text)}`;
    }
    return null;
  }
  if (arg.type !== "string") return null;
  const m = /^(?:.*\/)?([A-Za-z0-9_]*[Cc]ontroller[A-Za-z0-9_]*)\.([A-Za-z_$][\w$]*)$/.exec(stripQuotes(arg.text));
  if (!m) return null;
  const cls = /^[A-Z]/.test(m[1]!) && !m[1]!.includes("_") ? m[1]! : m[1]!.split("_").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join("");
  return `${cls}.${m[2]}`;
}

/** `clubs.routes()` / `clubs.middleware()` — the router a koa-router mount hands on. */
function routerOfMiddleware(node: Node): Node | null {
  if (node.type !== "call_expression" || (node.childForFieldName("arguments")?.namedChildren.length ?? 0) > 0) return null;
  const callee = node.childForFieldName("function");
  if (callee?.type !== "member_expression") return null;
  const prop = callee.childForFieldName("property")?.text;
  const object = callee.childForFieldName("object");
  return (prop === "routes" || prop === "middleware") && object?.type === "identifier" ? object : null;
}

/**
 * A router declared with its own prefix — koa-router `new Router({ prefix: "/garages" })` or
 * `router.prefix("/garages")` — serves every route registered on it under that prefix.
 */
function applyRouterPrefixes(root: Node, routes: RouteInfo[]): void {
  const prefixes = new Map<string, string>();
  const walk = (node: Node): void => {
    if (node.type === "variable_declarator") {
      const name = node.childForFieldName("name");
      const value = node.childForFieldName("value");
      const ctor = value?.type === "new_expression" ? value.childForFieldName("constructor") : value?.type === "call_expression" ? value.childForFieldName("function") : null;
      const opts = value?.childForFieldName("arguments")?.namedChildren[0];
      if (name?.type === "identifier" && ctor && /Router$/.test(ctor.text) && opts?.type === "object") {
        for (const pair of opts.namedChildren) {
          const v = pair.type === "pair" && pair.childForFieldName("key")?.text === "prefix" ? pair.childForFieldName("value") : null;
          if (v?.type === "string" && isRoutePath(stripQuotes(v.text))) prefixes.set(name.text.toLowerCase(), stripQuotes(v.text));
        }
      }
    } else if (node.type === "call_expression") {
      const fn = node.childForFieldName("function");
      const arg = node.childForFieldName("arguments")?.namedChildren;
      if (fn?.type === "member_expression" && fn.childForFieldName("property")?.text === "prefix" && fn.childForFieldName("object")?.type === "identifier" &&
        arg?.length === 1 && arg[0]!.type === "string" && isRoutePath(stripQuotes(arg[0]!.text))) {
        prefixes.set(fn.childForFieldName("object")!.text.toLowerCase(), stripQuotes(arg[0]!.text));
      }
    }
    for (const child of node.namedChildren) walk(child);
  };
  walk(root);
  if (prefixes.size === 0) return;
  for (const r of routes) {
    const prefix = prefixes.get(routeMeta.get(r)?.receiver ?? "");
    if (prefix) r.path = joinPrefix(prefix, r.path);
  }
}

/** Names of the adapters a handler is commonly wrapped in: `asyncHandler`, `catchAsync`, `wrap`, `tryCatch`. */
const HANDLER_WRAPPER = /handler|wrap|async|catch|safe|try|controller|route/i;

/**
 * The function a wrapped handler stands for: the inline function of
 * `asyncHandler(async (req, res) => …)`, or the identifier of `wrap(getUsers)`
 * when the wrapper is named like one. A call that wraps nothing — a guard
 * factory such as `passport.authenticate('jwt')` — is returned as null.
 */
function unwrapHandler(node: Node): Node | null {
  if (node.type !== "call_expression") return null;
  const callee = node.childForFieldName("function");
  const name = callee?.type === "member_expression" ? callee.childForFieldName("property")?.text : callee?.text;
  const args = node.childForFieldName("arguments")?.namedChildren.filter((a) => a.type !== "comment") ?? [];
  if (args.length !== 1) return null;
  const inner = args[0]!;
  if (FUNCTION_NODE_TYPES.has(inner.type)) return inner;
  if ((inner.type === "identifier" || inner.type === "member_expression") && !!name && HANDLER_WRAPPER.test(name)) return inner;
  if (inner.type === "call_expression") return unwrapHandler(inner);
  return null;
}

/**
 * Routers mounted in the file that declares them: `const api = Router();
 * api.get("/users", …); app.use("/api", api)`. The project mount pass joins a
 * router across files only, so a same-file mount used to stay a method-less row
 * while its routes kept their unprefixed paths. Here each route declared on a
 * locally mounted receiver takes the mount's prefix (through any chain of
 * local mounts) and its guards, and the mount row goes.
 */
function composeLocalMounts(routes: RouteInfo[]): void {
  const receivers = new Set<string>();
  // A receiver is a local router when routes OR mounts are registered on it:
  // `apiRouter.use("/users", usersRouter)` makes `apiRouter` one even with no route of its own.
  for (const r of routes) {
    const recv = routeMeta.get(r)?.receiver;
    if (recv) receivers.add(recv);
  }
  const byTarget = new Map<string, RouteInfo[]>();
  for (const r of routes) {
    if (!r.mount || !r.handler || !/^[A-Za-z_$][\w$]*$/.test(r.handler)) continue;
    const target = r.handler.toLowerCase();
    if (!receivers.has(target) || target === routeMeta.get(r)?.receiver) continue;
    (byTarget.get(target) ?? byTarget.set(target, []).get(target)!).push(r);
  }
  if (byTarget.size === 0) return;

  interface Base { prefix: string; middleware: string[]; guards: GuardAttr[]; declaredIn?: string }
  const memo = new Map<string, Base[]>();
  const onStack = new Set<string>();
  const effective = (recv: string): Base[] => {
    const cached = memo.get(recv);
    if (cached) return cached;
    const incoming = byTarget.get(recv);
    if (!incoming || onStack.has(recv)) return [{ prefix: "", middleware: [], guards: [] }];
    onStack.add(recv);
    const out: Base[] = [];
    for (const m of incoming) {
      const meta = routeMeta.get(m);
      for (const base of effective(meta?.receiver ?? "")) {
        out.push({
          prefix: joinPrefix(base.prefix, m.path),
          middleware: [...base.middleware, ...m.middleware],
          guards: [...base.guards, ...(meta?.guards ?? [])],
          declaredIn: m.declaredIn ?? base.declaredIn,
        });
      }
    }
    onStack.delete(recv);
    memo.set(recv, out);
    return out;
  };

  const composed = new Set([...byTarget.values()].flat());
  const next: RouteInfo[] = [];
  for (const r of routes) {
    if (composed.has(r)) {
      routeMeta.delete(r);
      continue;
    }
    const meta = routeMeta.get(r);
    if (!meta?.receiver || !byTarget.has(meta.receiver)) {
      next.push(r);
      continue;
    }
    for (const base of effective(meta.receiver)) {
      const copy: RouteInfo = { ...r, path: joinPrefix(base.prefix, r.path), middleware: [...base.middleware, ...r.middleware] };
      if (base.declaredIn) copy.declaredIn = r.declaredIn ?? base.declaredIn;
      routeMeta.set(copy, { ...meta, mountGuards: [...base.guards, ...(meta.mountGuards ?? [])] });
      next.push(copy);
    }
    routeMeta.delete(r);
  }
  routes.splice(0, routes.length, ...next);
}

/**
 * Hono's `const app = new Hono().basePath("/api")` (and `const v1 = app.basePath("/v1")`):
 * every route and mount registered on that instance sits under the base.
 */
function applyHonoBasePaths(root: Node, routes: RouteInfo[]): void {
  const bases = new Map<string, { prefix: string; parent: string | null }>();
  const visit = (node: Node): void => {
    if (node.type === "variable_declarator") {
      const name = node.childForFieldName("name");
      const value = node.childForFieldName("value");
      const fn = value?.type === "call_expression" ? value.childForFieldName("function") : null;
      if (name?.type === "identifier" && value?.type === "call_expression" && fn?.type === "member_expression" && fn.childForFieldName("property")?.text !== "basePath") {
        // `const app = new Hono().basePath('/api').get(…)`: the instance is based, whatever follows the `basePath`.
        let base: Node | null = fn.childForFieldName("object");
        while (base?.type === "call_expression") {
          const f = base.childForFieldName("function");
          if (f?.type !== "member_expression") break;
          if (f.childForFieldName("property")?.text === "basePath") {
            const object = f.childForFieldName("object");
            const arg = base.childForFieldName("arguments")?.namedChildren[0];
            if (arg?.type === "string" && object?.type === "new_expression") bases.set(name.text.toLowerCase(), { prefix: stripQuotes(arg.text), parent: null });
            break;
          }
          base = f.childForFieldName("object");
        }
      }
      if (name?.type === "identifier" && fn?.type === "member_expression" && fn.childForFieldName("property")?.text === "basePath") {
        const object = fn.childForFieldName("object");
        const arg = value!.childForFieldName("arguments")?.namedChildren[0];
        const parent = object?.type === "identifier" ? object.text.toLowerCase() : null;
        if (arg?.type === "string" && (parent !== null || object?.type === "new_expression")) {
          bases.set(name.text.toLowerCase(), { prefix: stripQuotes(arg.text), parent });
        }
      }
    }
    for (const child of node.namedChildren) visit(child);
  };
  visit(root);
  if (bases.size === 0) return;
  const prefixOf = (recv: string, depth = 0): string => {
    const b = bases.get(recv);
    if (!b || depth > 6) return "";
    return joinPrefix(b.parent ? prefixOf(b.parent, depth + 1) : "", b.prefix);
  };
  for (const r of routes) {
    const recv = routeMeta.get(r)?.receiver;
    const prefix = recv ? prefixOf(recv) : "";
    if (prefix) r.path = joinPrefix(prefix, r.path);
  }
}

/** `"/api"` + `"/users"` → `"/api/users"`; `"/api"` + `"/"` → `"/api"`. */
export function joinPrefix(prefix: string, path: string): string {
  if (!prefix) return path;
  const head = prefix.replace(/(?<!\/)\/+$/, "");
  if (path === "/" || path === "") return head || "/";
  if (path === "*") return `${head}/*`;
  return `${head}/${path.replace(/^\/+/, "")}`;
}

/**
 * The route paths an anchored regex path describes, segment by segment: a literal stays, a
 * capture group (`([^/]+)`, `(\d+)`) is a parameter, a group of literal alternatives
 * (`(clubs|leagues)`) gives one path each, and whatever the reading cannot follow — an optional
 * group, a wildcard, a lookahead — ends the path in `*`. An unanchored pattern matches anywhere
 * and describes no path.
 */
export function regexRoutePaths(pattern: string): string[] {
  if (!pattern.startsWith("^\\/")) return [];
  const literal = /^(?:[\w~-]|\\[.-])+/;
  let paths = [""];
  let rest = pattern.slice(1);
  let open = false;
  let segments = 0;
  while (rest.startsWith("\\/") && rest[2] !== "?" && segments++ < 12) {
    rest = rest.slice(2);
    let segment: string[] | null = null;
    const lit = literal.exec(rest);
    const group = rest.startsWith("(") ? /^\(([^()]*)\)(?![?*+])/.exec(rest) : null;
    if (lit) {
      segment = [lit[0].replace(/\\/g, "")];
      rest = rest.slice(lit[0].length);
    } else if (group && !/\\\/|\$|^\?/.test(group[1]!)) {
      const alternatives = group[1]!.split("|");
      segment = alternatives.length > 1 && alternatives.every((a) => /^[\w-]+$/.test(a)) ? alternatives : [":param"];
      rest = rest.slice(group[0].length);
    }
    if (!segment) { open = true; break; }
    paths = paths.flatMap((p) => segment!.map((s) => `${p}/${s}`));
    if (paths.length > 8) return [];
  }
  // Exactly these paths only when the pattern ends here (`$`, `\/?$`); without the anchor anything may follow.
  if (!/^(?:\\\/\?)?\$$/.test(rest)) open = true;
  if (paths[0] === "") return [];
  return open ? paths.map((p) => `${p}/*`) : paths;
}
