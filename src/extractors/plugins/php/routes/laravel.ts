import type { Node } from "web-tree-sitter";
import type { RouteInfo, CallInfo, ParamInfo, RouteParamInfo } from "../../../../types/analysis.js";
import { extractCalls } from "../../../shared/call-graph.js";
import { applyRouteMeta, buildAuth, type GuardAttr } from "../../../shared/route-metadata.js";
import { bindPhpParams, extractPhpRequestAccess, laravelGuard, requestReceivers } from "../request-access.js";
import { joinRootedPath } from "../../../shared/route-paths.js";

/**
 * Laravel `Route::` facade routing (routes/web.php, routes/api.php).
 *
 * Laravel declares routes as facade calls instead of controller conventions:
 *
 *   Route::get('/users/{id}', [UserController::class, 'show']);
 *   Route::post('/users', 'UserController@store');
 *   Route::resource('photos', PhotoController::class);          // 7 CRUD routes
 *   Route::resources(['photos' => PhotoController::class]);     // the same, per entry
 *   Route::group(['prefix' => 'admin'], function () { ... });   // path prefix
 *   Route::prefix('api')->group(function () { ... });           // fluent prefix
 *   Route::middleware('auth')->get('/me', fn () => ...);        // fluent verb
 *
 * Without this extractor a Laravel backend contributes zero `api` routes, so
 * every frontend `axios.get('/api/users')` dead-ends and apiRouteLinks stays
 * empty — the same failure CodeIgniter had before its convention extractor.
 *
 * Handlers are emitted in the linker's resolved `Controller#action` form (the
 * `[Controller::class, 'action']` tuple and the legacy `Controller@action`
 * string both normalize to it); closure handlers stay null but contribute
 * their body's calls so traces can continue through helper functions.
 *
 * Middleware is read from every place Laravel lets it be declared — the
 * fluent chain below the verb (`Route::middleware('auth')->get(…)`), above it
 * (`Route::get(…)->middleware('can:view,order')`), and every enclosing group
 * (`Route::middleware([…])->group(…)`, `Route::group(['middleware' => …])`).
 * Group middleware is inherited; chain middleware is the route's own. The
 * auth-flavoured strings (`auth:sanctum`, `role:admin`, `can:…`, `guest`)
 * become `auth`; the rest (`throttle:60,1`, `web`) stay plain middleware.
 *
 * A controller handler's parameters live in another file, so `params` are
 * left for the project-level join (`core/request-schemas.ts`, via the PHP
 * plugin's `bindParam` + `requestAccess`). A closure handler's signature and
 * body ARE in hand, so its params are emitted here.
 */

const LARAVEL_VERBS: ReadonlySet<string> = new Set([
  "get", "post", "put", "patch", "delete", "options", "any",
]);

/**
 * `Route::resource` expansion — Laravel's fixed CRUD action table; `{}` is
 * the resource's own parameter (`{album}`), `update` answers PUT and PATCH.
 */
const RESOURCE_ACTIONS: ReadonlyArray<{ action: string; methods: readonly string[]; suffix: string }> = [
  { action: "index", methods: ["GET"], suffix: "" },
  { action: "create", methods: ["GET"], suffix: "/create" },
  { action: "store", methods: ["POST"], suffix: "" },
  { action: "show", methods: ["GET"], suffix: "/{}" },
  { action: "edit", methods: ["GET"], suffix: "/{}/edit" },
  { action: "update", methods: ["PUT", "PATCH"], suffix: "/{}" },
  { action: "destroy", methods: ["DELETE"], suffix: "/{}" },
];
/** `Route::apiResource` omits the HTML form endpoints, unless its own `only` names one. */
const API_RESOURCE_ACTIONS: ReadonlySet<string> = new Set(["index", "store", "show", "update", "destroy"]);
/** The calls that register one resource, and the ones that take a `name => controller` map of them. */
const RESOURCE_CALLS: ReadonlySet<string> = new Set(["resource", "apiResource"]);
const RESOURCE_MAP_CALLS: ReadonlySet<string> = new Set(["resources", "apiResources"]);

// ─── Argument helpers ───────────────────────────────────────────────────────

/** The `argument` children of a call's `arguments` node, unwrapped; of a named one (`options: [...]`) the value. */
function callArgs(call: Node): Node[] {
  const args = call.childForFieldName("arguments");
  if (!args) return [];
  const out: Node[] = [];
  for (const a of args.children) {
    if (a.type !== "argument") continue;
    const parts = a.children.filter((c) => c.type !== "comment");
    const inner = parts[1]?.type === ":" ? parts[2] : parts[0];
    if (inner) out.push(inner);
  }
  return out;
}

function stringValue(node: Node | undefined): string | null {
  if (!node) return null;
  if (node.type === "string" || node.type === "encapsed_string") {
    return node.text.replace(/^['"]|['"]$/g, "");
  }
  return null;
}

/** Every string element of an inline `['get', 'post']` array. */
function arrayStrings(node: Node | undefined): string[] {
  if (!node || node.type !== "array_creation_expression") return [];
  const out: string[] = [];
  for (const el of node.children) {
    if (el.type !== "array_element_initializer") continue;
    const s = el.children.find((c) => c.type === "string" || c.type === "encapsed_string");
    const v = stringValue(s);
    if (v) out.push(v);
  }
  return out;
}

interface ArrayEntry { key: Node | null; value: Node | null }

/** The elements of an array literal, a list's with no key; a spread (`...$more`) as `spreadEntries` reads it. */
function arrayEntries(node: Node | undefined): ArrayEntry[] {
  if (node?.type !== "array_creation_expression") return [];
  return node.namedChildren
    .filter((el) => el.type === "array_element_initializer")
    .flatMap((el) => {
      const parts = el.namedChildren.filter((c) => c.type !== "comment");
      if (parts.length === 1 && parts[0]!.type === "variadic_unpacking") return spreadEntries(parts[0]!);
      return [parts.length > 1 ? { key: parts[0]!, value: parts[1]! } : { key: null, value: parts[0] ?? null }];
    });
}

/** What a spread adds: the elements of a literal (`...['show', 'edit']`), else one entry with neither key nor value. */
function spreadEntries(spread: Node): ArrayEntry[] {
  const inner = spread.namedChildren.find((c) => c.type !== "comment");
  return inner?.type === "array_creation_expression" ? arrayEntries(inner) : [{ key: null, value: null }];
}

/** A string that says what it is worth: a literal, not one that fills in a variable (`"{$club}.index"`). */
function fixedString(node: Node | null | undefined): string | null {
  const text = stringValue(node ?? undefined);
  return node?.type === "encapsed_string" && text?.includes("$") ? null : text;
}

/** `'prefix' => 'admin'` value from a group-options array, null if absent. */
function arrayKeyValue(node: Node | undefined, key: string): string | null {
  return arrayKeyValues(node, key)[0] ?? null;
}

/**
 * Every string under a group-options key: `'middleware' => 'auth'` → [auth],
 * `'middleware' => ['auth', 'role:admin']` → both. Empty when absent.
 */
function arrayKeyValues(node: Node | undefined, key: string): string[] {
  if (!node || node.type !== "array_creation_expression") return [];
  for (const el of node.children) {
    if (el.type !== "array_element_initializer") continue;
    const parts = el.children.filter((c) => c.type !== "=>" && c.type !== ",");
    if (parts.length < 2 || stringValue(parts[0]) !== key) continue;
    const value = parts[1]!;
    const s = stringValue(value);
    if (s !== null) return [s];
    return arrayStrings(value);
  }
  return [];
}

/** String arguments of a `->middleware('a')` / `->middleware(['a', 'b'])` / `->middleware('a', 'b')` call. */
function middlewareArgs(call: Node): string[] {
  const out: string[] = [];
  for (const arg of callArgs(call)) {
    const s = stringValue(arg);
    if (s !== null) out.push(s);
    else out.push(...arrayStrings(arg));
  }
  return out;
}

// ─── Handler resolution ─────────────────────────────────────────────────────

interface Handler {
  name: string | null;
  calls: CallInfo[];
  /** The controller class as the route writes it (`Account\\ShowController`, `ShowController::class`). */
  controller?: { written: string; classConstant: boolean };
}

/** `ShowController::class` as written, for the route's qualified controller. */
function classConstantController(node: Node): { controller: { written: string; classConstant: true } } | Record<string, never> {
  const written = node.child(0)?.text;
  return written ? { controller: { written, classConstant: true } } : {};
}

const USE_MAPS = new WeakMap<object, Map<string, string>>();

/** The file's `use A\B\ShowController;` / `use A\B\Other as Alias;` imports: alias → qualified name. */
function fileUses(node: Node): Map<string, string> {
  const cached = USE_MAPS.get(node.tree);
  if (cached) return cached;
  const out = new Map<string, string>();
  for (const decl of node.tree.rootNode.descendantsOfType("namespace_use_clause")) {
    if (!decl) continue;
    const name = decl.namedChildren.find((c) => c.type === "qualified_name" || c.type === "name")?.text;
    if (!name) continue;
    const alias = decl.childForFieldName("alias")?.text ?? decl.namedChildren.filter((c) => c.type === "name").pop()?.text;
    out.set(alias && alias !== name ? alias : name.split("\\").pop()!, name.replace(/^\\/, ""));
  }
  USE_MAPS.set(node.tree, out);
  return out;
}

/**
 * The controller's fully qualified class: `X::class` through the file's `use`
 * imports, a `uses` string under the enclosing groups' `namespace`. Null when
 * neither says.
 */
function qualifiedController(call: Node, h: Handler, namespace: string | null): string | null {
  if (!h.controller) return null;
  // `'League\\Http\\…'` in a single-quoted string is one backslash per separator.
  const written = h.controller.written.replace(/\\\\/g, "\\");
  const { classConstant } = h.controller;
  if (written.startsWith("\\")) return written.slice(1);
  if (classConstant || !namespace) {
    const [head, ...rest] = written.split("\\");
    const used = fileUses(call).get(head!);
    if (used) return [used, ...rest].join("\\");
    return written.includes("\\") && classConstant ? written : null;
  }
  return `${namespace}\\${written}`;
}

/** Bare class name from `UserController::class` / `Some\Ns\UserController::class`. */
function classConstantName(node: Node): string | null {
  if (node.type !== "class_constant_access_expression") return null;
  const first = node.child(0);
  if (!first) return null;
  return first.text.split("\\").pop() ?? null;
}

/**
 * Resolve a route's handler argument:
 *   `[UserController::class, 'show']` → `UserController#show`
 *   `'UserController@show'`           → `UserController#show`
 *   closure / arrow fn                → null handler + the body's calls
 */
function resolveHandler(node: Node | undefined): Handler {
  if (!node) return { name: null, calls: [] };

  // Invokable controller: `Route::post('me', LoginController::class)` runs
  // its `__invoke`.
  if (node.type === "class_constant_access_expression") {
    const cls = classConstantName(node);
    return { name: cls ? `${cls}#__invoke` : null, calls: [], ...classConstantController(node) };
  }

  if (node.type === "array_creation_expression") {
    // Options array: `['uses' => 'AccountController@accounts', 'as' => 'accounts']`.
    const uses = arrayKeyValue(node, "uses");
    if (uses) {
      const m = uses.match(/^([\w\\]+)[@]([\w]+)$/) ?? uses.match(/^([\w\\]+)::([\w]+)$/);
      return { name: m ? `${m[1]!.split("\\").pop()}#${m[2]}` : uses.split("\\").pop()!, calls: [], ...(m ? { controller: { written: m[1]!, classConstant: false } } : {}) };
    }
    let cls: string | null = null;
    let clsNode: Node | null = null;
    let method: string | null = null;
    for (const el of node.children) {
      if (el.type !== "array_element_initializer") continue;
      for (const c of el.children) {
        if (c.type === "class_constant_access_expression" && !cls) {
          cls = classConstantName(c);
          clsNode = c;
        }
        if (c.type === "string" || c.type === "encapsed_string") method ??= stringValue(c);
      }
    }
    if (cls) return { name: method ? `${cls}#${method}` : cls, calls: [], ...(clsNode ? classConstantController(clsNode) : {}) };
    return { name: null, calls: [] };
  }

  const str = stringValue(node);
  if (str) {
    // Legacy `Controller@action` / `Controller::action` string handlers.
    const m = str.match(/^([\w\\]+)[@]([\w]+)$/) ?? str.match(/^([\w\\]+)::([\w]+)$/);
    if (m) return { name: `${m[1]!.split("\\").pop()}#${m[2]}`, calls: [], controller: { written: m[1]!, classConstant: false } };
    return { name: str, calls: [] };
  }

  if (node.type === "anonymous_function" || node.type === "anonymous_function_creation_expression" || node.type === "arrow_function") {
    const body = node.childForFieldName("body") ?? node.children.find((c) => c.type === "compound_statement");
    return { name: null, calls: body ? extractCalls(body, "php") : [] };
  }

  return { name: null, calls: [] };
}

// ─── Group-prefix composition ───────────────────────────────────────────────

/** First string argument of a call named `prefix` anywhere in a fluent chain. */
function chainPrefix(call: Node): string | null {
  let cur: Node | null = call;
  while (cur) {
    if (cur.type === "member_call_expression" || cur.type === "scoped_call_expression") {
      if (cur.childForFieldName("name")?.text === "prefix") {
        return stringValue(callArgs(cur)[0]);
      }
      cur = cur.type === "member_call_expression" ? cur.childForFieldName("object") : null;
    } else {
      break;
    }
  }
  return null;
}

/**
 * Every `->middleware(…)` in the fluent chain BELOW a call, root-first:
 * `Route::middleware('a')->prefix('x')->middleware('b')->get(…)` → [a, b].
 * The chain root `Route::middleware(…)` is a scoped call and counts too.
 */
function chainMiddleware(call: Node): string[] {
  const found: string[][] = [];
  let cur: Node | null = call.childForFieldName("object");
  while (cur) {
    if (cur.type === "member_call_expression" || cur.type === "scoped_call_expression") {
      if (cur.childForFieldName("name")?.text === "middleware") found.unshift(middlewareArgs(cur));
      cur = cur.type === "member_call_expression" ? cur.childForFieldName("object") : null;
    } else {
      break;
    }
  }
  return found.flat();
}

/**
 * Every `->middleware(…)` chained ABOVE a call, up to the statement:
 * `Route::get(…)->name('x')->middleware('can:view,order')`. The verb call is
 * the `object` of the next member call, which is the `object` of the next…
 */
function trailingChainMiddleware(call: Node): string[] {
  const out: string[] = [];
  let cur: Node | null = call;
  while (cur.parent && cur.parent.type === "member_call_expression" && cur.parent.childForFieldName("object")?.id === cur.id) {
    cur = cur.parent;
    if (cur.childForFieldName("name")?.text === "middleware") out.push(...middlewareArgs(cur));
  }
  return out;
}

interface GroupScope {
  /** Path prefixes of the enclosing groups, outermost first. */
  prefixes: string[];
  /** Middleware of the enclosing groups, outermost first. */
  middleware: string[];
  /** Route-name prefixes of the enclosing groups (`'as' => 'clubs.'`, `->name('clubs.')`), outermost first. */
  names: string[];
  /** The controller namespace the groups state (`'namespace' => 'League\\Http\\Controllers'`), nested ones appended. */
  namespace: string | null;
  /** The controller `Route::controller(X::class)->group(…)` gives the bare action names inside, innermost group's. */
  controller: { cls: string; written: string; classConstant: boolean } | null;
}

/**
 * Compose the path prefix and middleware from every enclosing `Route::group` /
 * `Route::prefix(..)->group(..)` / `Route::middleware(..)->group(..)` closure,
 * outermost first. Climbs from the route call through each wrapping closure to
 * the group call that received it.
 */
function groupScopeOf(routeCall: Node): GroupScope {
  const prefixes: string[] = [];
  const middleware: string[] = [];
  const names: string[] = [];
  const namespaces: string[] = [];
  let controller: GroupScope["controller"] = null;
  let cur: Node | null = routeCall.parent;
  while (cur) {
    if (cur.type === "anonymous_function" || cur.type === "anonymous_function_creation_expression" || cur.type === "arrow_function") {
      // The closure is an argument of some call — find that call.
      let up: Node | null = cur.parent;
      while (up && up.type !== "member_call_expression" && up.type !== "scoped_call_expression" && up.type !== "function_call_expression") {
        up = up.parent;
      }
      if (up && (up.type === "member_call_expression" || up.type === "scoped_call_expression")) {
        const callName = up.childForFieldName("name")?.text;
        if (callName === "group") {
          const options = callArgs(up).find((a) => a.type === "array_creation_expression");
          const p = arrayKeyValue(options, "prefix") ?? chainPrefix(up);
          if (p) prefixes.unshift(p);
          const n = arrayKeyValue(options, "as") ?? chainValue(up, "name") ?? chainValue(up, "as");
          if (n) names.unshift(n);
          const ns = arrayKeyValue(options, "namespace") ?? chainValue(up, "namespace");
          if (ns) namespaces.unshift(ns);
          controller ??= chainController(up);
          // `['middleware' => …]` options and the `Route::middleware(…)->…->group(…)` chain both apply.
          middleware.unshift(...arrayKeyValues(options, "middleware"), ...chainMiddleware(up));
        }
        cur = up; // continue climbing from the group call itself
        continue;
      }
    }
    cur = cur.parent;
  }
  // A nested namespace is relative to its group's, unless rooted (`\\X`) or already under it.
  let namespace: string | null = null;
  for (const raw of namespaces) {
    const ns = raw.replace(/\\\\/g, "\\");
    const clean = ns.replace(/^\\/, "").replace(/\\$/, "");
    namespace = !namespace || ns.startsWith("\\") || clean.startsWith(namespace) ? clean : `${namespace}\\${clean}`;
  }
  return { prefixes, middleware, names, namespace, controller };
}

/** The `X::class` (or `'X'`) a `Route::controller(…)` in the chain below a group call names. */
function chainController(call: Node): GroupScope["controller"] {
  let cur: Node | null = call.type === "member_call_expression" ? call.childForFieldName("object") : null;
  while (cur && (cur.type === "member_call_expression" || cur.type === "scoped_call_expression")) {
    if (cur.childForFieldName("name")?.text === "controller") {
      const arg = callArgs(cur)[0];
      if (arg?.type === "class_constant_access_expression") {
        const written = classConstantController(arg).controller?.written;
        const cls = classConstantName(arg);
        return cls && written ? { cls, written, classConstant: true } : null;
      }
      const str = arg ? stringValue(arg) : null;
      return str ? { cls: str.split("\\").pop()!, written: str, classConstant: false } : null;
    }
    cur = cur.type === "member_call_expression" ? cur.childForFieldName("object") : null;
  }
  return null;
}

/** The nearest call of one of these names in the chain BELOW a call (`Route::name('clubs.')->prefix(…)->group(…)`). */
function chainLink(call: Node, ...methods: string[]): Node | null {
  let cur: Node | null = call.type === "member_call_expression" ? call.childForFieldName("object") : null;
  while (cur && (cur.type === "member_call_expression" || cur.type === "scoped_call_expression")) {
    if (methods.includes(cur.childForFieldName("name")?.text ?? "")) return cur;
    cur = cur.type === "member_call_expression" ? cur.childForFieldName("object") : null;
  }
  return null;
}

/** The string argument of a `->name('x')`-style call in the chain below a call. */
function chainValue(call: Node, method: string): string | null {
  const link = chainLink(call, method);
  return link ? stringValue(callArgs(link)[0]) : null;
}

/** The name a route call is given: a trailing `->name('x')`, or `'as' => 'x'` in its action array. */
function ownRouteName(call: Node, action: Node | undefined): string | null {
  let cur: Node = call;
  while (cur.parent && cur.parent.type === "member_call_expression" && cur.parent.childForFieldName("object")?.id === cur.id) {
    cur = cur.parent;
    if (cur.childForFieldName("name")?.text === "name") return stringValue(callArgs(cur)[0]);
  }
  return arrayKeyValue(action, "as");
}

// ─── Route metadata: middleware, auth, closure params ───────────────────────

/**
 * Write middleware + auth onto a route. Every string goes to `middleware`
 * (inherited group ones first); only the auth-flavoured ones contribute to
 * `auth`, so a route guarded by nothing but `throttle:60,1` carries no
 * `auth` at all rather than an empty one.
 */
function applyMiddleware(route: RouteInfo, inherited: readonly string[], own: readonly string[]): void {
  if (inherited.length === 0 && own.length === 0) return;
  route.middleware = [...route.middleware, ...inherited, ...own];
  const guards = (list: readonly string[]): GuardAttr[] =>
    list.map(laravelGuard).filter((g): g is GuardAttr => g !== null);
  const auth = buildAuth(guards(inherited), guards(own));
  if (auth) route.auth = auth;
}

/** Closure handler parameters: `function (Request $request, $id) { … }` — signature + what the body reads. */
function closureParams(node: Node | undefined, path: string): RouteParamInfo[] {
  if (!node) return [];
  if (node.type !== "anonymous_function" && node.type !== "anonymous_function_creation_expression" && node.type !== "arrow_function") return [];
  const formal = node.childForFieldName("parameters") ?? node.children.find((c) => c.type === "formal_parameters");
  const params: ParamInfo[] = [];
  for (const p of formal?.children ?? []) {
    if (p.type !== "simple_parameter" && p.type !== "variadic_parameter") continue;
    const varNode = p.children.find((c) => c.type === "variable_name");
    const name = varNode?.text.replace(/^\$/, "");
    if (!name) continue;
    const typeNode = p.children.find((c) => /_type$/.test(c.type));
    const type = typeNode ? typeNode.text.replace(/^\?/, "").replace(/^\\/, "").replace(/.*\\/, "") : null;
    params.push({ name, type, defaultValue: null });
  }
  const out = bindPhpParams(params, path);
  const body = node.childForFieldName("body") ?? node.children.find((c) => c.type === "compound_statement");
  if (body) {
    const seen = new Set(out.map((p) => `${p.binding}:${p.name}`));
    for (const acc of extractPhpRequestAccess(body.text, requestReceivers(params))) {
      if (seen.has(`${acc.binding}:${acc.name}`)) continue;
      seen.add(`${acc.binding}:${acc.name}`);
      out.push({ ...acc, inferred: true });
    }
  }
  return out;
}

const joinPath = (prefixes: string[], path: string): string => joinRootedPath([...prefixes, path], { collapse: false });

// ─── Route emission ─────────────────────────────────────────────────────────

/**
 * A resource name as the path Laravel serves it under, and the parameter it
 * names a member by: `photos` → `photos` + `{photo}`; nested `albums.songs` →
 * `albums/{album}/songs` + `{song}`; `playlist-folders` → `{playlist_folder}`.
 * `parameters` are the names the registration gives itself (`['photos' => 'picture']`).
 */
function resourcePathOf(base: string, parameters: ReadonlyMap<string, string>): { path: string; param: string } {
  const segments = base.split(".");
  const paramOf = (seg: string): string => {
    const own = seg.split("/").pop()!;
    return (parameters.get(own) ?? singular(own)).replace(/-/g, "_");
  };
  const path = segments.map((seg, i) => (i < segments.length - 1 ? `${seg}/{${paramOf(seg)}}` : seg)).join("/");
  return { path, param: paramOf(segments[segments.length - 1]!) };
}

/** English singular of a plain resource name (`categories` → `category`, `matches` → `match`, `statuses` → `status`). */
function singular(word: string): string {
  if (/[^aeiou]ies$/.test(word)) return word.slice(0, -3) + "y";
  if (/(?:ss|sh|ch|x|z|us)es$/.test(word)) return word.slice(0, -2);
  if (/[^s]s$/.test(word)) return word.slice(0, -1);
  return word;
}

/** What a resource registration says about itself, in its options array or chained onto it. */
interface ResourceOptions {
  /** The actions it registers, null = the call's own default. */
  only: ReadonlySet<string> | null;
  except: ReadonlySet<string>;
  /** `names('squad')`: what its route names start with instead of the resource's name; null = not readable. */
  nameBase: string | null | undefined;
  /** `names(['index' => 'squad.list'])`: one action's whole name; null = not readable. */
  names: Map<string, string | null>;
  /** `'as' => 'admin'`, `Route::as('admin')->resource(…)`: goes before every name not given whole; null = not readable. */
  as: string | null | undefined;
  parameters: Map<string, string>;
}

/**
 * The action names a filter is given: `'show', 'edit'`, `['show', 'edit']` or
 * `'show'`, a spread literal (`...['show', 'edit']`) as its elements. `complete`
 * is false when one of them is not a literal (`$hidden`, `...$hidden`), so the
 * filter names more than these.
 */
function filterNames(args: ReadonlyArray<Node | null>): { names: Set<string>; complete: boolean } {
  const values = args[0]?.type === "array_creation_expression" ? arrayEntries(args[0]).map((e) => e.value) : args.flatMap((a) => (a?.type === "variadic_unpacking" ? spreadEntries(a).map((e) => e.value) : [a]));
  const names = values.map(fixedString);
  return { names: new Set(names.filter((n): n is string => n !== null)), complete: names.every((n) => n !== null) };
}

/** A `'key' => 'text'` array as pairs, a value that is no literal as null. */
function stringPairs(node: Node | null | undefined): Map<string, string | null> {
  const out = new Map<string, string | null>();
  for (const { key, value } of arrayEntries(node ?? undefined)) {
    const k = fixedString(key);
    if (k !== null) out.set(k, fixedString(value));
  }
  return out;
}

/**
 * The options of a resource registration, read as Laravel applies them: first
 * the array (`['only' => ['index'], 'names' => 'squad']`), then each call
 * chained onto it, a later one replacing what the earlier said. A filter none
 * of which is readable takes nothing away; of one readable in part the names it
 * has count.
 */
function resourceOptions(call: Node, options: Node | undefined): ResourceOptions {
  const out: ResourceOptions = { only: null, except: new Set(), nameBase: undefined, names: new Map(), as: undefined, parameters: new Map() };
  const parameter = (from: string | null, to: string | null | undefined): void => {
    if (from !== null && to) out.parameters.set(from, to);
  };
  const apply = (option: string | undefined, args: ReadonlyArray<Node | null>): void => {
    const first = args[0];
    if (option === "only") {
      const { names, complete } = filterNames(args);
      out.only = complete || names.size > 0 ? names : null;
    } else if (option === "except") {
      out.except = filterNames(args).names;
    } else if (option === "names") {
      const isMap = first?.type === "array_creation_expression";
      // A map with an entry that is not readable (`...$names`) may rename any action it does not list.
      out.nameBase = isMap && arrayEntries(first).every((e) => fixedString(e.key) !== null) ? undefined : fixedString(first);
      out.names = isMap ? stringPairs(first) : new Map();
    } else if (option === "as") {
      out.as = first?.type === "null" ? undefined : fixedString(first);
    } else if (option === "parameters") {
      out.parameters = new Map();
      for (const [from, to] of stringPairs(first)) parameter(from, to);
    }
  };
  for (const { key, value } of arrayEntries(options)) apply(fixedString(key) ?? undefined, [value]);
  const before = chainLink(call, "as", "name");
  if (before) apply("as", callArgs(before));
  let cur: Node = call;
  while (cur.parent && cur.parent.type === "member_call_expression" && cur.parent.childForFieldName("object")?.id === cur.id) {
    cur = cur.parent;
    const method = cur.childForFieldName("name")?.text;
    const args = callArgs(cur);
    if (method === "name") {
      const action = fixedString(args[0]);
      if (action !== null) out.names.set(action, fixedString(args[1]));
    } else if (method === "parameter") {
      parameter(fixedString(args[0]), fixedString(args[1]));
    } else {
      apply(method, args);
    }
  }
  return out;
}

/** Chain root is the `Route` facade (`Route::middleware('a')->get(...)`). */
function chainRootIsRoute(call: Node): boolean {
  let cur: Node | null = call;
  while (cur && cur.type === "member_call_expression") {
    cur = cur.childForFieldName("object");
  }
  return cur?.type === "scoped_call_expression" && isRouteFacade(cur.childForFieldName("scope")?.text);
}

/**
 * The names the `Route` facade goes by in the file being read: `Route`, the
 * fully qualified `\Illuminate\Support\Facades\Route` and an alias a
 * `use Illuminate\Support\Facades\Route as Router;` gives it. Set by
 * `extractLaravelRoutes` for the one synchronous walk of a file.
 */
let facadeAliases: ReadonlySet<string> = new Set();
const FACADE_USE = /\buse\s+\\?Illuminate\\Support\\Facades\\Route(?:\s+as\s+(\w+))?\s*;/g;
/** `use Illuminate\Support\Facades;` (or `… as F;`): the namespace is imported, so `Facades\Route::get` names the facade. */
const FACADE_NAMESPACE_USE = /\buse\s+\\?Illuminate\\Support\\Facades(?:\s+as\s+(\w+))?\s*;/g;
let facadeNamespaces: ReadonlySet<string> = new Set();
const FACADE_FQN = /^\\?Illuminate\\Support\\Facades\\Route$/;

function isRouteFacade(scope: string | undefined): boolean {
  if (scope === "Route") return true;
  if (scope === undefined) return false;
  if (facadeAliases.has(scope) || FACADE_FQN.test(scope)) return true;
  const at = scope.lastIndexOf("\\");
  return at > 0 && scope.slice(at + 1) === "Route" && facadeNamespaces.has(scope.slice(0, at).replace(/^\\/, ""));
}

/** One pass of a `foreach` over a literal array: the loop variables and what they hold. */
type LoopBinding = Map<string, { text: string | null; node: Node | null }>;

/**
 * The passes of the `foreach` a route call sits in when it walks an array
 * literal the file assigns (`$endpoints = ['ping' => PingController::class, …]`,
 * reached directly or through a closure's `use`): one binding per entry, the
 * key variable to the entry's key, the value variable to its value. Null when
 * the call is in no such loop.
 */
function literalLoop(call: Node): LoopBinding[] | null {
  let loop: Node | null = call.parent;
  while (loop && loop.type !== "foreach_statement") loop = loop.parent;
  if (!loop) return null;
  const iterated = loop.namedChildren[0];
  const binding = loop.namedChildren[1];
  if (iterated?.type !== "variable_name" || !binding) return null;
  const keyVar = binding.type === "pair" ? binding.namedChildren[0]?.text : null;
  const valueVar = binding.type === "pair" ? binding.namedChildren[1]?.text : binding.type === "variable_name" ? binding.text : null;
  const literals = call.tree.rootNode.descendantsOfType("assignment_expression").filter(
    (a): a is Node => !!a && a.childForFieldName("left")?.text === iterated.text && a.childForFieldName("right")?.type === "array_creation_expression",
  );
  if (literals.length !== 1) return null;
  const out: LoopBinding[] = [];
  for (const el of literals[0]!.childForFieldName("right")!.namedChildren) {
    if (el.type !== "array_element_initializer") continue;
    const parts = el.namedChildren;
    const key = parts.length === 2 ? parts[0]! : null;
    const value = parts.length === 2 ? parts[1]! : parts[0] ?? null;
    const b: LoopBinding = new Map();
    if (keyVar) b.set(keyVar, { text: key ? stringValue(key) : null, node: key });
    if (valueVar) b.set(valueVar, { text: value ? stringValue(value) : null, node: value });
    out.push(b);
  }
  return out;
}

/** A route path with the loop's variables (`"{$endpoint}.view"`, `"$endpoint"`) filled in; null when one has no string value. */
function boundString(node: Node | undefined, bound: LoopBinding | undefined): string | null {
  const text = stringValue(node);
  if (text === null || !bound || node?.type !== "encapsed_string") return text;
  let missing = false;
  const out = text.replace(/\{(\$\w+)\}|(\$\w+)/g, (m, braced: string | undefined, bare: string | undefined) => {
    const v = bound.get((braced ?? bare)!);
    if (!v) return m;
    if (v.text === null) missing = true;
    return v.text ?? "";
  });
  return missing ? null : out;
}

function emitVerbRoute(
  call: Node,
  verb: string,
  rawArgs: Node[],
  routes: RouteInfo[],
  basePrefix: string,
  bound?: LoopBinding,
): void {
  // A loop variable handed as the handler (`$controller`) is the entry's value.
  const args = bound ? rawArgs.map((a) => (a.type === "variable_name" && bound.get(a.text)?.node) || a) : rawArgs;
  const stringValue = (node: Node | undefined): string | null => boundString(node, bound);
  const line = call.startPosition.row + 1;
  const scope = groupScopeOf(call);
  // `Route::prefix('v2')->get('/cars', …)`: a prefix chained on the route itself, inside the groups' own.
  const chained = chainPrefix(call);
  const prefixes = [...(basePrefix ? [basePrefix] : []), ...scope.prefixes, ...(chained ? [chained] : [])];
  const own = [...chainMiddleware(call), ...trailingChainMiddleware(call)];
  const named = (own: string | null): { name?: string } => (own ? { name: scope.names.join("") + own } : {});
  const ownerOf = (h: Handler): { owner?: string } => {
    const q = qualifiedController(call, h, scope.namespace);
    return q ? { owner: q } : {};
  };
  const emit = (r: RouteInfo, handlerArg?: Node): void => {
    // `use …\Admin\OrderController as AdminOrders; [AdminOrders::class, 'index']`: the handler is the
    // class's own method (`OrderController#index`), the alias only the file's local name for it.
    const sep = r.handler?.lastIndexOf("#") ?? -1;
    const leaf = r.owner?.split("\\").pop();
    if (sep > 0 && leaf && /^\w+$/.test(r.handler!.slice(0, sep))) r.handler = `${leaf}${r.handler!.slice(sep)}`;
    applyMiddleware(r, scope.middleware, own);
    applyRouteMeta(r, { params: closureParams(handlerArg, r.path) });
    routes.push(r);
  };

  if (verb === "match") {
    // Route::match(['get','post'], '/multi', handler)
    const verbs = arrayStrings(args[0]).map((v) => v.toUpperCase());
    // `''` is the group prefix itself.
    const path = stringValue(args[1]);
    if (path === null) return;
    const h = resolveHandler(args[2]);
    const name = named(ownRouteName(call, args[2]));
    for (const m of verbs) {
      emit({ path: joinPath(prefixes, path), httpMethod: m, kind: "api", handler: h.name, calls: h.calls, middleware: [], line, ...name, ...ownerOf(h) }, args[2]);
    }
    return;
  }

  if (verb === "view") {
    // Route::view('/welcome', 'shop.catalog') — a GET that renders a named
    // Blade view. Emitted as a FRONTEND route whose componentPath is the
    // dotted view name as a /-path, so the screen builder's suffix resolver
    // anchors it to resources/views/shop/catalog.blade.php.
    const path = stringValue(args[0]);
    if (path === null) return;
    const view = stringValue(args[1]);
    emit({
      path: joinPath(prefixes, path),
      httpMethod: "GET",
      kind: "frontend",
      handler: view,
      componentPath: view ? "/" + view.replace(/\./g, "/") : null,
      calls: [],
      middleware: [],
      line,
      ...named(ownRouteName(call, undefined)),
    });
    return;
  }

  const emitResource = (base: string | null, ctlArg: Node | undefined, options: Node | undefined, line: number): void => {
    if (!base) return;
    const cls = ctlArg ? (classConstantName(ctlArg) ?? stringValue(ctlArg)?.split("\\").pop() ?? null) : null;
    const resourceOwner = ctlArg
      ? ownerOf(ctlArg.type === "class_constant_access_expression"
        ? { name: null, calls: [], ...classConstantController(ctlArg) }
        : { name: null, calls: [], ...(stringValue(ctlArg) ? { controller: { written: stringValue(ctlArg)!, classConstant: false } } : {}) })
      : {};
    const { only, except, nameBase, names, as, parameters } = resourceOptions(call, options);
    const actions = only ?? (verb.startsWith("api") ? API_RESOURCE_ACTIONS : null);
    const { path: resourcePath, param } = resourcePathOf(base, parameters);
    // `admin/kits` is the resource `kits` under a prefix, which its route names leave out.
    const own = nameBase === undefined ? base.split("/").pop()! : nameBase;
    const madeName = (action: string): string | null =>
      own === null || as === null ? null : `${as === undefined ? "" : `${as}.`}${own}.${action}`.replace(/^\.+/, "");
    for (const a of RESOURCE_ACTIONS) {
      if ((actions && !actions.has(a.action)) || except.has(a.action)) continue;
      const name = names.has(a.action) ? names.get(a.action)! : madeName(a.action);
      for (const method of a.methods) {
        emit({
          path: joinPath(prefixes, resourcePath) + a.suffix.replace("{}", `{${param}}`),
          httpMethod: method,
          kind: "api",
          handler: cls ? `${cls}#${a.action}` : a.action,
          calls: [],
          middleware: [],
          line,
          ...named(name),
          ...resourceOwner,
        });
      }
    }
  };
  if (RESOURCE_CALLS.has(verb)) {
    emitResource(stringValue(args[0]), args[1], args[2], line);
    return;
  }
  if (RESOURCE_MAP_CALLS.has(verb)) {
    // Route::resources(['clubs' => ClubController::class], ['only' => ['index']])
    for (const { key, value } of arrayEntries(args[0])) emitResource(fixedString(key), value ?? undefined, args[1], (key ?? call).startPosition.row + 1);
    return;
  }

  // Plain verb: Route::get('/x', handler) — `any` dispatches all verbs (null).
  const path = stringValue(args[0]);
  if (path === null) return;
  let h = resolveHandler(args[1]);
  // Inside `Route::controller(X::class)->group(…)` a bare action name is that controller's method.
  const bare = args[1] ? stringValue(args[1]) : null;
  if (bare && /^\w+$/.test(bare) && scope.controller) {
    h = { name: `${scope.controller.cls}#${bare}`, calls: [], controller: { written: scope.controller.written, classConstant: scope.controller.classConstant } };
  }
  emit({
    path: joinPath(prefixes, path),
    httpMethod: verb === "any" ? null : verb.toUpperCase(),
    kind: "api",
    handler: h.name,
    calls: h.calls,
    middleware: [],
    line,
    ...named(ownRouteName(call, args[1])),
    ...ownerOf(h),
  }, args[1]);
}

const ROUTE_CALL_NAMES: ReadonlySet<string> = new Set([
  ...LARAVEL_VERBS, "match", "view", ...RESOURCE_CALLS, ...RESOURCE_MAP_CALLS,
]);

/** Per-node visitor — Laravel `Route::` declarations (facade + fluent chains). */
export function visitLaravelRoute(node: Node, routes: RouteInfo[], basePrefix = ""): void {
  // Route::get(...) / Route::resource(...) — direct facade call.
  if (node.type === "scoped_call_expression") {
    if (!isRouteFacade(node.childForFieldName("scope")?.text)) return;
    const verb = node.childForFieldName("name")?.text ?? "";
    if (!ROUTE_CALL_NAMES.has(verb)) return;
    emitLooped(node, verb, routes, basePrefix);
    return;
  }

  // Route::middleware('auth')->get(...) — fluent chain ending in a verb.
  if (node.type === "member_call_expression") {
    const verb = node.childForFieldName("name")?.text ?? "";
    if (!ROUTE_CALL_NAMES.has(verb)) return;
    if (!chainRootIsRoute(node)) return;
    emitLooped(node, verb, routes, basePrefix);
  }
}

/** A route call, once per entry of the literal array a `foreach` around it walks. */
function emitLooped(node: Node, verb: string, routes: RouteInfo[], basePrefix: string): void {
  const passes = literalLoop(node);
  // Only a call that uses a loop variable differs from pass to pass.
  const uses = (b: LoopBinding) => [...b.keys()].some((v) => new RegExp(`\\${v}\\b`).test(node.text));
  if (!passes || passes.length === 0 || !uses(passes[0]!)) {
    emitVerbRoute(node, verb, callArgs(node), routes, basePrefix);
    return;
  }
  for (const bound of passes) emitVerbRoute(node, verb, callArgs(node), routes, basePrefix, bound);
}

/**
 * Full-tree walk (used by the PHP route extractor's entry point).
 * `basePrefix` carries Laravel's routes/api.php convention: the framework
 * mounts that file under `/api` (RouteServiceProvider), so the prefix never
 * appears in the file itself.
 */
export function extractLaravelRoutes(root: Node, routes: RouteInfo[], basePrefix = ""): void {
  const aliases = new Set<string>();
  for (const m of root.text.matchAll(FACADE_USE)) if (m[1]) aliases.add(m[1]);
  facadeAliases = aliases;
  facadeNamespaces = new Set([...root.text.matchAll(FACADE_NAMESPACE_USE)].map((m) => m[1] ?? "Facades"));
  try {
    walkRoutes(root, routes, basePrefix);
  } finally {
    facadeAliases = new Set();
    facadeNamespaces = new Set();
  }
}

function walkRoutes(root: Node, routes: RouteInfo[], basePrefix: string): void {
  const walk = (n: Node): void => {
    visitLaravelRoute(n, routes, basePrefix);
    for (const c of n.children) walk(c);
  };
  walk(root);
}
