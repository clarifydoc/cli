import { azureFunctionPath } from "../shared/azure-functions.js";
import type { Node } from "web-tree-sitter";
import type { CallInfo, RouteFact, RouteInfo, RouteParamBinding, RouteParamInfo } from "../../../types/analysis.js";
import { stripQuotes } from "../../shared/node-helpers.js";
import { pythonStringTemplate } from "./module-values.js";
import { namesCallerCheck } from "../shared/guard-words.js";
import { applyRouteMeta, boundParam, inferredParam, type GuardAttr } from "../../shared/route-metadata.js";
import { HTTP_METHODS } from "../../routes/base.js";
import type { RouteExtractor } from "../../routes/base.js";
import { scanRequestAccess } from "./request-access.js";
import { splitGeneric, unwrapNullable } from "./request-schema.js";
import { DJANGO_GATE, collectDjangoFacts, collectDjangoTextFacts } from "./django/facts.js";
import { thriftHandlerFacts } from "../shared/thrift-handlers.js";
import { grpcRegisterFacts } from "../shared/grpc-register.js";
import { PY_GRAPHQL_GATE, extractPythonGraphqlRoutes } from "./graphql.js";
import { PY_ROUTER_CLASS, PY_ROUTER_CTOR, PY_VIEW_CLASS, type PyRouterClassFact, type PyRouterCtorFact, type PyViewClassFact } from "./fastapi-guards.js";

/**
 * Python: `@app.get("/path")` (FastAPI, Flask ≥2), `@bp.route("/path", methods=[…])`
 * (Flask), plus the attribute layer each declares — router-level and
 * per-route `dependencies=[Depends(…)]`, Flask/Django guard decorators, and
 * the parameter bindings FastAPI reads off the handler signature.
 */
export function extractPythonRoutes(root: Node, routes: RouteInfo[], facts?: RouteFact[]): void {
  const consts = collectModuleStrings(root);
  const routers = collectRouterDecls(root, consts);
  const receiverLines = new Map<string, number[]>();
  const owners = new Map<RouteInfo, string>();
  walkForPythonRoutes(root, routes, routers, receiverLines, owners);
  const localIncludes: LocalInclude[] = [];
  walkForRouterMounts(root, routes, routers, consts, receiverLines, localIncludes);
  walkForRegistrationCalls(root, root, routes, routers, consts, receiverLines, owners);
  applyLocalIncludes(routes, routers, owners, localIncludes);
  if (facts) collectGuardFacts(root, routers, receiverLines, facts);
}

/** Module-level `NAME = "literal"` — what a `prefix=prefix` keyword names. */
function collectModuleStrings(root: Node): Map<string, string> {
  const out = new Map<string, string>();
  for (const stmt of root.namedChildren) {
    if (stmt.type !== "expression_statement") continue;
    const assignment = stmt.namedChild(0);
    if (assignment?.type !== "assignment") continue;
    const left = assignment.childForFieldName("left");
    const right = assignment.childForFieldName("right");
    if (left?.type === "identifier" && right?.type === "string") out.set(left.text, stripQuotes(right.text));
  }
  return out;
}

/** A keyword argument's string value: a literal, or a module constant it names. Undefined when absent, null when unknowable. */
function stringKeyword(args: Node, name: string, consts: ReadonlyMap<string, string>): string | null | undefined {
  const value = keywordArg(args, name);
  if (!value) return undefined;
  if (value.type === "string") return stringValue(value.text, consts);
  if (value.type === "identifier" && consts.has(value.text)) return consts.get(value.text)!;
  return null;
}

/**
 * A string literal's value: `"/clubs"`, `r"/clubs"`, and an f-string over module
 * constants (`f"{base_prefix}/kits"`); null when an interpolation is not one.
 */
function stringValue(text: string, consts: ReadonlyMap<string, string>): string | null {
  const prefix = /^[rRbBuUfF]{0,2}/.exec(text)![0];
  const body = stripQuotes(text.slice(prefix.length));
  if (!/f/i.test(prefix)) return body;
  let unknown = false;
  const out = body.replace(/\{([^{}]*)\}/g, (_, name: string) => {
    const v = consts.get(name.trim());
    if (v === undefined) unknown = true;
    return v ?? "";
  });
  return unknown ? null : out;
}

/**
 * Router mounts: FastAPI `router.include_router(auth.router, prefix="/users")`,
 * Flask `app.register_blueprint(bp, url_prefix="/admin")`.
 *
 * The prefix lives here, in the wiring file, while the endpoints it applies to
 * are decorated in the module being mounted — so on its own that module's
 * routes look prefix-less and several routers' `@router.get("")` all collapse
 * to the same empty path. Emitted as `mount: true` rows (`handler` = the module
 * identifier to resolve through the import index), which `resolveRouterMounts`
 * composes across files.
 *
 * The mount's path is the RECEIVING router's own prefix joined with the include
 * prefix: `router = APIRouter(prefix="/api")` then `router.include_router(app.router)`
 * mounts `app` at `/api`, prefix or not — a real app lost `/api` on every route
 * when only a literal `prefix=` produced a mount. An empty mount still
 * composes (`api.py` → `tactic/__init__.py` → `tactic_crud_routes.py`). A
 * prefix this file cannot know (`prefix=settings.api_prefix`) mounts at what
 * is known and says so (`prefixUnresolved`). The receiving router's
 * `dependencies` guard everything mounted under it.
 */
function walkForRouterMounts(
  node: Node,
  routes: RouteInfo[],
  routers: ReadonlyMap<string, RouterDecl>,
  consts: ReadonlyMap<string, string>,
  receiverLines: Map<string, number[]>,
  localIncludes: LocalInclude[],
): void {
  if (node.type === "call") {
    const fn = node.childForFieldName("function");
    const leaf = fn?.type === "attribute" ? fn.childForFieldName("attribute")?.text : null;
    // Starlette/FastAPI `app.mount("/api", sub_app)`: a sub-application under a prefix (not `StaticFiles(…)`, not an adapter).
    const mountArgs = leaf === "mount" ? node.childForFieldName("arguments") : null;
    const mountPositional = mountArgs ? mountArgs.namedChildren.filter((c) => c.type !== "keyword_argument" && c.type !== "comment") : [];
    const mountPath = mountPositional[0]?.type === "string" ? stringValue(mountPositional[0].text, consts) : null;
    if (leaf === "mount" && mountPath?.startsWith("/") && mountPositional[1] && (mountPositional[1].type === "identifier" || mountPositional[1].type === "attribute") && /\b(?:fastapi|starlette)\b/i.test(sourceOf(node))) {
      const receiverNode = fn!.childForFieldName("object");
      const receiver = receiverNode?.type === "identifier" ? routers.get(receiverNode.text) : undefined;
      const handler = rootIdentifier(mountPositional[1]);
      if (handler) {
        const mount: RouteInfo = {
          path: joinPrefix(receiver?.prefix ?? "", mountPath),
          httpMethod: null,
          kind: "api",
          handler,
          calls: [],
          middleware: [],
          line: node.startPosition.row + 1,
          mount: true,
        };
        const declaredIn = enclosingFunctionName(node);
        if (declaredIn) mount.declaredIn = declaredIn;
        if (receiverNode?.type === "identifier") pushLine(receiverLines, receiverNode.text, mount.line);
        routes.push(mount);
      }
    }
    if (leaf === "include_router" || leaf === "register_blueprint") {
      const args = node.childForFieldName("arguments");
      const router = args ? firstPositionalArg(args) : null;
      // `auth.router` → "auth", the name the import index can resolve.
      const handler = router ? rootIdentifier(router) : null;
      const receiverNode = fn!.childForFieldName("object");
      const receiver = receiverNode?.type === "identifier" ? routers.get(receiverNode.text) : undefined;
      const prefix = args ? stringKeyword(args, leaf === "include_router" ? "prefix" : "url_prefix", consts) : undefined;
      // `app.include_router(clubs, prefix=…)` of a router this file declares: its owned routes take the prefix here, no mount.
      const receiverName = receiverNode?.type === "identifier" ? receiverNode.text : null;
      if (leaf === "include_router" && router?.type === "identifier" && routers.has(router.text) && receiverName && receiverName !== router.text) {
        const includeDeps = args ? keywordArg(args, "dependencies") : null;
        localIncludes.push({
          child: router.text,
          receiver: receiverName,
          prefix: joinPrefix(receiver?.prefix ?? "", prefix ?? ""),
          unresolved: prefix === null ? `mount:${collapse(keywordArg(args!, "prefix")!.text)}` : undefined,
          guards: includeDeps ? guardsFromDependencies(includeDeps) : [],
          declaredIn: enclosingFunctionName(node) ?? undefined,
        });
        pushLine(receiverLines, receiverName, node.startPosition.row + 1);
      } else if (handler) {
        const mount: RouteInfo = {
          path: joinPrefix(receiver?.prefix ?? "", prefix ?? ""),
          httpMethod: null,
          kind: "api",
          handler,
          calls: [],
          middleware: [],
          line: node.startPosition.row + 1,
          mount: true,
        };
        const declaredIn = enclosingFunctionName(node);
        if (declaredIn) mount.declaredIn = declaredIn;
        if (prefix === null) mount.prefixUnresolved = `mount:${collapse(keywordArg(args!, leaf === "include_router" ? "prefix" : "url_prefix")!.text)}`;
        // `include_router(x, dependencies=[…])` guards what it includes, as the receiver's own do.
        const includeDeps = leaf === "include_router" && args ? keywordArg(args, "dependencies") : null;
        const guards = [...(receiver?.guards ?? []), ...(includeDeps ? guardsFromDependencies(includeDeps) : [])];
        if (guards.length) applyRouteMeta(mount, { guards });
        if (receiverNode?.type === "identifier") pushLine(receiverLines, receiverNode.text, mount.line);
        routes.push(mount);
      }
    }
  }
  for (const child of node.children) walkForRouterMounts(child, routes, routers, consts, receiverLines, localIncludes);
}

/** An `include_router` of a router declared in the same file, the prefix as the receiving router's own joined with the include's. */
interface LocalInclude {
  child: string;
  receiver: string;
  prefix: string;
  unresolved?: string;
  guards: GuardAttr[];
  declaredIn?: string;
}

/**
 * Applies same-file includes: a router variable owns the routes decorated on it, so each
 * `include_router(clubs, prefix=…)` prefixes `clubs`' routes only (one copy per include;
 * through a receiver that is itself included, the receiver's prefixes first). The include
 * is wiring and adds no row.
 */
function applyLocalIncludes(routes: RouteInfo[], routers: ReadonlyMap<string, RouterDecl>, owners: ReadonlyMap<RouteInfo, string>, includes: LocalInclude[]): void {
  if (includes.length === 0) return;
  interface Placement { prefix: string; guards: GuardAttr[]; unresolved?: string; declaredIn?: string }
  const memo = new Map<string, Placement[]>();
  const stack = new Set<string>();
  const placements = (name: string): Placement[] => {
    const cached = memo.get(name);
    if (cached) return cached;
    const incoming = includes.filter((i) => i.child === name);
    if (incoming.length === 0 || stack.has(name)) return [{ prefix: "", guards: [] }];
    stack.add(name);
    const out: Placement[] = [];
    for (const inc of incoming) {
      const receiverGuards = routers.get(inc.receiver)?.guards ?? [];
      for (const base of placements(inc.receiver)) {
        out.push({ prefix: joinPrefix(base.prefix, inc.prefix), guards: [...base.guards, ...receiverGuards, ...inc.guards], unresolved: inc.unresolved ?? base.unresolved, declaredIn: inc.declaredIn ?? base.declaredIn });
      }
    }
    stack.delete(name);
    memo.set(name, out);
    return out;
  };
  const next: RouteInfo[] = [];
  for (const r of routes) {
    const owner = owners.get(r);
    const where = owner && includes.some((i) => i.child === owner) ? placements(owner) : null;
    if (!where) {
      next.push(r);
      continue;
    }
    for (const p of where) {
      const copy: RouteInfo = { ...r, path: joinPrefix(p.prefix, r.path) };
      if (p.declaredIn) copy.declaredIn = r.declaredIn ?? p.declaredIn;
      if (r.pathTemplate) copy.pathTemplate = joinPrefix(p.prefix, r.pathTemplate);
      if (p.unresolved) copy.prefixUnresolved = p.unresolved;
      if (p.guards.length > 0) {
        const stub = applyRouteMeta({ ...copy, middleware: [] }, { guards: p.guards });
        copy.middleware = [...stub.middleware, ...r.middleware];
        if (stub.auth) {
          const uniq = (xs: string[]) => [...new Set(xs)];
          copy.auth = r.auth
            ? { ...r.auth, policies: uniq([...stub.auth.policies, ...r.auth.policies]), roles: uniq([...stub.auth.roles, ...r.auth.roles]), schemes: uniq([...stub.auth.schemes, ...r.auth.schemes]) }
            : { ...stub.auth, inherited: true };
        }
      }
      next.push(copy);
    }
  }
  routes.splice(0, routes.length, ...next);
}

const sourceTexts = new WeakMap<object, string>();
/** The whole file's text, read once per tree. */
function sourceOf(node: Node): string {
  let text = sourceTexts.get(node.tree);
  if (text === undefined) sourceTexts.set(node.tree, (text = node.tree.rootNode.text));
  return text;
}

function pushLine(lines: Map<string, number[]>, key: string, line: number): void {
  const list = lines.get(key) ?? lines.set(key, []).get(key)!;
  if (!list.includes(line)) list.push(line);
}

/** First non-keyword argument inside an `argument_list`. */
function firstPositionalArg(args: Node): Node | null {
  for (const child of args.namedChildren) {
    if (child.type !== "keyword_argument" && child.type !== "comment") return child;
  }
  return null;
}

/** The `value` node of `name=…` in an argument list, or null. */
function keywordArg(args: Node, name: string): Node | null {
  for (const child of args.namedChildren) {
    if (child.type !== "keyword_argument") continue;
    if (child.childForFieldName("name")?.text !== name) continue;
    return child.childForFieldName("value");
  }
  return null;
}

/** Value of `name="literal"` in an argument list, or null if absent/non-literal. */
function literalKeywordArg(args: Node, name: string): string | null {
  const value = keywordArg(args, name);
  return value?.type === "string" ? stripQuotes(value.text) : null;
}

/** Root identifier of an attribute chain: `auth.router` → "auth"; `x` → "x". */
function rootIdentifier(node: Node): string | null {
  let current: Node | null = node;
  while (current && current.type === "attribute") current = current.childForFieldName("object");
  return current?.type === "identifier" ? current.text : null;
}

/** Leaf name of a decorator's callee: `@auth.login_required` → login_required, `@jwt_required()` → jwt_required. */
function decoratorName(dec: Node): string | null {
  let target = dec.namedChild(0);
  if (target?.type === "call") target = target.childForFieldName("function");
  if (target?.type === "attribute") return target.childForFieldName("attribute")?.text ?? null;
  return target?.type === "identifier" ? target.text : null;
}

/**
 * String literals in an argument list or a list/tuple value, one level deep:
 * `roles_required("admin", "editor")` → both; `methods=["GET", "POST"]` → both.
 */
function stringArgs(node: Node | null): string[] {
  const out: string[] = [];
  if (!node) return out;
  if (node.type === "string") return [stripQuotes(node.text)];
  for (const child of node.namedChildren) {
    if (child.type === "string") out.push(stripQuotes(child.text));
    else if (child.type === "list" || child.type === "tuple") {
      for (const item of child.namedChildren) if (item.type === "string") out.push(stripQuotes(item.text));
    }
  }
  return out;
}

/** Identifiers in a list/tuple argument: `permission_classes([IsAuthenticated, IsAdmin])`. */
function identifierArgs(args: Node | null): string[] {
  const out: string[] = [];
  for (const child of args?.namedChildren ?? []) {
    const items = child.type === "list" || child.type === "tuple" ? child.namedChildren : [child];
    for (const item of items) if (item.type === "identifier" || item.type === "attribute") out.push(item.text);
  }
  return out;
}

const collapse = (text: string) => text.replace(/\s+/g, " ").trim();

// ─── Router declarations: `router = APIRouter(prefix=…, dependencies=[…])` ──

interface RouterDecl {
  /** `APIRouter(prefix="/items")` / `Blueprint(…, url_prefix="/items")`. */
  prefix: string;
  /** `APIRouter(dependencies=[Depends(x)])` — every route on the router inherits them. */
  guards: GuardAttr[];
  /** The callables of those dependencies (`dependencyCallNames`), resolved in this file. */
  dependencyCalls: string[];
  /** The prefix `url_for` names its routes under: a Flask `Blueprint("clubs", …)`'s name, "" for an app. */
  endpointPrefix: string;
  /** An Azure Functions app or blueprint (`func.FunctionApp()`, `func.Blueprint()`): routes by `route=`, named by the function. */
  azure?: true;
  /** A project router class building it (`MemberRouter(prefix=…)`), as written: what it adds is resolved across files. */
  ctor?: string;
}

const ROUTER_CTORS = new Set(["APIRouter", "Blueprint", "FastAPI", "Flask", "FunctionApp", "DFApp"]);
/** Azure Functions' app and blueprint constructors, as the `azure.functions` module is usually imported. */
const AZURE_APP_CTOR = /^(?:(?:func|azure\.functions|df|durable_functions)\.)?(?:FunctionApp|DFApp)$|^(?:func|azure\.functions|df|durable_functions)\.Blueprint$/;
/** A project's own router class (`UserAPIRouter(APIRouter)`, `AdminRouter`) takes a prefix the same way. */
const ROUTER_CLASS_NAME = /Router$/;

/**
 * Module-level `name = APIRouter(...)` / `Blueprint(...)` assignments, keyed by
 * the variable a decorator will name as its receiver. Same file only: a router
 * imported from elsewhere carries its prefix through `include_router`, not here.
 */
function collectRouterDecls(root: Node, consts: ReadonlyMap<string, string>): Map<string, RouterDecl> {
  const decls = new Map<string, RouterDecl>();
  for (const stmt of root.namedChildren) {
    if (stmt.type !== "expression_statement") continue;
    const assignment = stmt.namedChild(0);
    if (assignment?.type !== "assignment") continue;
    const left = assignment.childForFieldName("left");
    const right = assignment.childForFieldName("right");
    if (left?.type !== "identifier" || right?.type !== "call") continue;
    const ctor = right.childForFieldName("function");
    const ctorName = ctor?.type === "attribute" ? ctor.childForFieldName("attribute")?.text : ctor?.text;
    if (!ctorName || (!ROUTER_CTORS.has(ctorName) && !ROUTER_CLASS_NAME.test(ctorName))) continue;
    const args = right.childForFieldName("arguments");
    const prefix = args ? (stringKeyword(args, "prefix", consts) ?? stringKeyword(args, "url_prefix", consts) ?? "") : "";
    const deps = args ? keywordArg(args, "dependencies") : null;
    // `Blueprint("clubs", __name__)`: its routes are `clubs.<function>` to `url_for`.
    const first = ctorName === "Blueprint" && args ? args.namedChildren.find((a) => a.type !== "keyword_argument" && a.type !== "comment") : undefined;
    const blueprint = first?.type === "string" ? first.text.replace(/^[a-z]*["']|["']$/gi, "") : null;
    decls.set(left.text, {
      prefix,
      guards: deps ? guardsFromDependencies(deps) : [],
      dependencyCalls: deps ? dependencyCallNames(deps) : [],
      endpointPrefix: blueprint ? `${blueprint}.` : "",
      ...(AZURE_APP_CTOR.test(ctor!.text) ? { azure: true as const } : {}),
      ...(!ROUTER_CTORS.has(ctorName) ? { ctor: ctor!.text } : {}),
    });
  }
  return decls;
}

/**
 * The callables a `dependencies=[Depends(a), Security(b)]` list has the framework run before the handler — every
 * one, not only the guards among them (a dependency that loads the row the route edits reads its table); a factory
 * call (`Depends(get_authorizer())`) names the factory. `RouteInfo.middlewareCalls`.
 */
function dependencyCallNames(list: Node): string[] {
  const names: string[] = [];
  const items = list.type === "list" || list.type === "tuple" ? list.namedChildren : [list];
  for (const item of items) {
    if (item.type !== "call" || !dependencyGuard(item)) continue;
    const { named } = dependencyCallee(item);
    if (named && !names.includes(named.text)) names.push(named.text);
  }
  return names;
}

/** `[Depends(verify_token), Security(scopes_ok, scopes=["items:read"])]` → one guard each. */
function guardsFromDependencies(list: Node): GuardAttr[] {
  const guards: GuardAttr[] = [];
  const items = list.type === "list" || list.type === "tuple" ? list.namedChildren : [list];
  for (const item of items) {
    const guard = item.type === "call" ? dependencyGuard(item) : null;
    if (guard && (isSecurityMarker(item) || isAuthDependency(item))) guards.push(guard);
  }
  return guards;
}

/**
 * The callable a `Depends(…)` / `Security(…)` marker has the framework run: the
 * dependency named as a callable (`Depends(get_club)`), or the factory a call
 * builds it with (`Depends(get_authorizer())`); `dep` is the argument itself.
 */
function dependencyCallee(marker: Node): { named: Node | null; dep: Node | null } {
  const args = marker.childForFieldName("arguments");
  const dep = args ? firstPositionalArg(args) : null;
  const factory = dep?.type === "call" ? dep.childForFieldName("function") : null;
  const named = dep && (dep.type === "identifier" || dep.type === "attribute") ? dep : factory && (factory.type === "identifier" || factory.type === "attribute") ? factory : null;
  return { named, dep };
}

/** `Security(x)` — FastAPI's own marker for a security dependency; always a guard. */
function isSecurityMarker(call: Node): boolean {
  return call.childForFieldName("function")?.text === "Security";
}

/**
 * Whether `Depends(x)` is an authentication/authorization check rather than a
 * data provider: judged on the callable's NAME (a factory call's function,
 * never its arguments — `get_repository(UsersRepository)` is a repository),
 * and refused when the dependency is optional (`required=False`,
 * `auto_error=False`, `try_get_current_user`).
 */
function isAuthDependency(call: Node): boolean {
  const args = call.childForFieldName("arguments");
  const target = args ? firstPositionalArg(args) : null;
  const callable = target?.type === "call" ? target.childForFieldName("function") : target;
  if (!callable || (callable.type !== "identifier" && callable.type !== "attribute")) return false;
  if (target!.type === "call") {
    const factoryArgs = target!.childForFieldName("arguments");
    for (const kw of ["required", "auto_error"]) if (factoryArgs && keywordArg(factoryArgs, kw)?.text === "False") return false;
  }
  return namesCallerCheck(callable.text);
}

/**
 * `Depends(x)` → policy `x`; `Security(x, scopes=[…])` → policy `x` with the
 * scopes as roles. Returns null for anything else (`Query(...)`, a plain call).
 */
function dependencyGuard(call: Node): GuardAttr | null {
  const fn = call.childForFieldName("function");
  if (fn?.type !== "identifier" || (fn.text !== "Depends" && fn.text !== "Security")) return null;
  const args = call.childForFieldName("arguments");
  const target = args ? firstPositionalArg(args) : null;
  const dependency = target ? target.text : null;
  if (!dependency) return null;
  const scopes = args ? stringArgs(keywordArg(args, "scopes")) : [];
  return {
    text: collapse(call.text),
    policies: [dependency],
    roles: scopes,
    schemes: [],
  };
}

// ─── Guard decorators: Flask-Login, Flask-JWT-Extended, Flask-Security, DRF ──

/**
 * A decorator that guards the view. Flask has no single convention, but the
 * extensions converge on `*_required` (`login_required`, `jwt_required()`,
 * `roles_required("admin")`, `permission_required("edit")`, `admin_required`)
 * and Django REST on `permission_classes([...])` / `authentication_classes([...])`.
 * Role decorators fill `roles`, class lists and permission strings `policies`,
 * JWT/authentication classes `schemes`; a bare `*_required` is a policy named
 * after itself.
 */
function guardFromDecorator(dec: Node): GuardAttr | null {
  const name = decoratorName(dec);
  if (!name) return null;
  const callee = dec.namedChild(0);
  const args = callee?.type === "call" ? callee.childForFieldName("arguments") : null;
  const text = collapse(dec.text.replace(/^@/, ""));
  const guard = (fields: Partial<GuardAttr>): GuardAttr => ({ text, policies: [], roles: [], schemes: [], ...fields });

  if (/^jwt_(?:refresh_token_)?required$|^verify_jwt_in_request$/.test(name)) return guard({ schemes: ["jwt"] });
  if (name === "authentication_classes") return guard({ schemes: identifierArgs(args) });
  if (name === "permission_classes") return guard({ policies: identifierArgs(args) });
  if (/^roles?_(?:required|accepted)$|^requires?_roles?$/.test(name)) return guard({ roles: stringArgs(args) });
  if (/^permissions?_required$|^requires?_permissions?$/.test(name)) {
    const perms = stringArgs(args);
    return guard({ policies: perms.length > 0 ? perms : [name] });
  }
  if (/_required$|^requires?_/.test(name)) return guard({ policies: [name] });
  return null;
}

// ─── Routes ───────────────────────────────────────────────────────────────

interface RouteDecorator {
  receiver: string | null;
  methods: string[];
  path: string;
  /** The path when it names module values (`CLUBS_URL + "/<id>"`), as a `${…}` template. */
  pathTemplate: string | null;
  /** `dependencies=[…]` on the decorator. */
  guards: GuardAttr[];
  dependencyCalls: string[];
  /** `response_model=User`, `status_code=201` / `status.HTTP_201_CREATED`. */
  responseModel: string | null;
  statusCode: number | null;
  /** Flask `endpoint="x"`: the name `url_for` builds the URL from, instead of the function's. */
  endpoint: string | null;
  /** Azure Functions: `route="x"`, whether `methods=` was given, and `auth_level=`. */
  azureRoute: string | null;
  methodsListed: boolean;
  authLevel: string | null;
}

/**
 * `@x.get("/p")` (FastAPI/Flask verb shorthands), `@x.route("/p", methods=[…])`
 * (Flask, default GET) and `@x.api_route("/p", methods=[…])` (FastAPI).
 */
function routeDecorator(dec: Node): RouteDecorator | null {
  const call = dec.namedChild(0);
  if (call?.type !== "call") return null;
  const fn = call.childForFieldName("function");
  if (fn?.type !== "attribute") return null;
  const verb = fn.childForFieldName("attribute")?.text ?? "";
  const args = call.childForFieldName("arguments");
  const receiver = rootIdentifier(fn.childForFieldName("object")!);

  let methods: string[];
  if (HTTP_METHODS.has(verb.toLowerCase())) {
    methods = [verb.toUpperCase()];
  } else if (verb === "websocket" || verb === "websocket_route") {
    // A WebSocket endpoint is opened by a GET carrying the upgrade.
    methods = ["GET"];
  } else if (verb === "route" || verb === "api_route") {
    const listed = args ? stringArgs(keywordArg(args, "methods")) : [];
    methods = listed.length > 0 ? listed.map((m) => m.toUpperCase()) : ["GET"];
  } else {
    return null;
  }

  let path = "/";
  let pathTemplate: string | null = null;
  const first = args ? firstPositionalArg(args) : null;
  if (first) path = stripQuotes(first.text);
  // `@app.route(CLUBS_URL + "/<int:club_id>")`: names the project pass reads from the module defining them.
  if (first && first.type !== "string") {
    const t = pythonStringTemplate(first);
    if (t !== null && t.includes("${")) pathTemplate = t;
  }
  else if (args) {
    const named = literalKeywordArg(args, "path") ?? literalKeywordArg(args, "rule");
    if (named !== null) path = named;
  }
  const deps = args ? keywordArg(args, "dependencies") : null;
  const model = args ? keywordArg(args, "response_model") : null;
  const code = args ? keywordArg(args, "status_code") : null;
  const statusCode = code ? (/^\d{3}$/.test(code.text) ? Number(code.text) : Number(/HTTP_(\d{3})_/.exec(code.text)?.[1] ?? NaN)) : NaN;
  return {
    receiver,
    methods,
    path,
    pathTemplate,
    guards: deps ? guardsFromDependencies(deps) : [],
    dependencyCalls: deps ? dependencyCallNames(deps) : [],
    responseModel: model && model.text !== "None" ? model.text : null,
    statusCode: Number.isFinite(statusCode) ? statusCode : null,
    endpoint: (args ? stringKeyword(args, "endpoint", new Map()) : null) ?? null,
    azureRoute: args ? literalKeywordArg(args, "route") : null,
    methodsListed: !!args && stringArgs(keywordArg(args, "methods")).length > 0,
    authLevel: args ? keywordArg(args, "auth_level")?.text.replace(/^.*\./, "") ?? null : null,
  };
}

/** `@app.function_name(name="GetDriver")` → GetDriver. */
function azureFunctionName(dec: Node): string | null {
  const call = dec.namedChild(0);
  const fn = call?.type === "call" ? call.childForFieldName("function") : null;
  if (fn?.type !== "attribute" || fn.childForFieldName("attribute")?.text !== "function_name") return null;
  const args = call!.childForFieldName("arguments");
  const first = args ? firstPositionalArg(args) : null;
  return (args ? literalKeywordArg(args, "name") : null) ?? (first?.type === "string" ? stripQuotes(first.text) : null);
}

/**
 * Routes registered by a call instead of a decorator:
 *   Flask    `app.add_url_rule("/cars", view_func=handlers.list_cars)` or `("/cars", "list", list_cars)`
 *   FastAPI  `router.add_api_route("/cars", endpoint=list_cars, methods=["POST"])`, `add_api_websocket_route`
 *   Starlette `app.add_websocket_route("/ws", endpoint)`
 * The handler is the function as written (`handlers.list_cars` when another module's), which
 * the linker resolves through the file's imports; a function declared in this file also gives
 * its parameters.
 */
const REGISTRATION_CALLS = new Set(["add_url_rule", "add_api_route", "add_api_websocket_route", "add_websocket_route"]);

function walkForRegistrationCalls(
  root: Node,
  node: Node,
  routes: RouteInfo[],
  routers: ReadonlyMap<string, RouterDecl>,
  consts: ReadonlyMap<string, string>,
  receiverLines: Map<string, number[]>,
  owners: Map<RouteInfo, string>,
): void {
  if (node.type === "call") {
    const fn = node.childForFieldName("function");
    const leaf = fn?.type === "attribute" ? fn.childForFieldName("attribute")?.text : null;
    const args = leaf && REGISTRATION_CALLS.has(leaf) ? node.childForFieldName("arguments") : null;
    if (args && leaf) {
      const positional = args.namedChildren.filter((c) => c.type !== "keyword_argument" && c.type !== "comment");
      const pathNode = positional[0]?.type === "string" ? positional[0] : keywordArg(args, leaf === "add_url_rule" ? "rule" : "path");
      const path = pathNode?.type === "string" ? stringValue(pathNode.text, consts) : null;
      // `add_url_rule(rule, endpoint, view_func)`; the others take `(path, endpoint)`.
      const viewNode = keywordArg(args, leaf === "add_url_rule" ? "view_func" : "endpoint") ?? positional[leaf === "add_url_rule" ? 2 : 1] ?? null;
      const handlerNode = viewNode?.type === "call" && viewNode.childForFieldName("function")?.text.endsWith(".as_view") ? viewNode.childForFieldName("function")!.childForFieldName("object") : viewNode;
      const handler = handlerNode && (handlerNode.type === "identifier" || handlerNode.type === "attribute") ? handlerNode.text : null;
      if (path !== null && handler) {
        const receiverNode = fn!.childForFieldName("object");
        const router = receiverNode?.type === "identifier" ? routers.get(receiverNode.text) : undefined;
        if (receiverNode?.type === "identifier") pushLine(receiverLines, receiverNode.text, node.startPosition.row + 1);
        const listed = stringArgs(keywordArg(args, "methods")).map((m) => m.toUpperCase());
        const methods = leaf.includes("websocket") ? ["GET"] : listed.length > 0 ? listed : ["GET"];
        const fullPath = joinPrefix(router?.prefix ?? "", path);
        const def = handlerNode!.type === "identifier" ? functionDefinition(root, handlerNode!.text) : null;
        const signature = def ? signatureParams(def, fullPath) : { params: [], guards: [], dependencies: [] };
        const params = def ? [...signature.params, ...bodyAccessParams(def, fullPath, signature.params)] : [];
        const deps = keywordArg(args, "dependencies");
        const endpoint = leaf === "add_url_rule" ? (stringKeyword(args, "endpoint", consts) ?? (positional[1]?.type === "string" ? stripQuotes(positional[1].text) : null)) : null;
        for (const method of methods) {
          const route: RouteInfo = {
            path: fullPath,
            httpMethod: method,
            kind: "api",
            handler,
            calls: signature.dependencies.map((c) => ({ ...c })),
            middleware: [],
            line: node.startPosition.row + 1,
            ...(router && (endpoint ?? handler) ? { name: router.endpointPrefix + (endpoint ?? handler.split(".").pop()!) } : {}),
          };
          applyRouteMeta(route, { inheritedGuards: router?.guards, guards: [...(deps ? guardsFromDependencies(deps) : []), ...signature.guards], params });
          const middlewareCalls = [...new Set([...(router?.dependencyCalls ?? []), ...(deps ? dependencyCallNames(deps) : [])])];
          if (middlewareCalls.length > 0) route.middlewareCalls = middlewareCalls;
          if (router && receiverNode?.type === "identifier") owners.set(route, receiverNode.text);
          const declaredIn = enclosingFunctionName(node);
          if (declaredIn) route.declaredIn = declaredIn;
          routes.push(route);
        }
      }
    }
  }
  for (const child of node.namedChildren) walkForRegistrationCalls(root, child, routes, routers, consts, receiverLines, owners);
}

/** The module-level `def name(…)` of this file (decorated or not). */
function functionDefinition(root: Node, name: string): Node | null {
  for (const stmt of root.namedChildren) {
    const def = stmt.type === "decorated_definition" ? stmt.childForFieldName("definition") : stmt;
    if (def?.type === "function_definition" && def.childForFieldName("name")?.text === name) return def;
  }
  return null;
}

function joinPrefix(prefix: string, path: string): string {
  if (!prefix) return path;
  if (prefix.endsWith("/") && path.startsWith("/")) return prefix + path.slice(1);
  return prefix + path;
}

/** The named function `node` sits in; null at module level. */
function enclosingFunctionName(node: Node): string | null {
  let p: Node | null = node.parent;
  while (p) {
    if (p.type === "function_definition") return p.childForFieldName("name")?.text ?? null;
    p = p.parent;
  }
  return null;
}

function walkForPythonRoutes(node: Node, routes: RouteInfo[], routers: Map<string, RouterDecl>, receiverLines: Map<string, number[]>, owners: Map<RouteInfo, string>): void {
  if (node.type === "decorated_definition") {
    const routeDecs: RouteDecorator[] = [];
    const guards: GuardAttr[] = [];
    let fnDef: Node | null = null;
    let functionName: string | null = null;
    for (const child of node.children) {
      if (child.type === "decorator") {
        functionName ??= azureFunctionName(child);
        const rd = routeDecorator(child);
        if (rd) routeDecs.push(rd);
        else {
          const g = guardFromDecorator(child);
          if (g) guards.push(g);
        }
      } else if (child.type === "function_definition") {
        fnDef = child;
      }
    }
    if (routeDecs.length > 0) {
      const handler = fnDef?.childForFieldName("name")?.text ?? null;
      for (const rd of routeDecs) {
        const router = rd.receiver ? routers.get(rd.receiver) : undefined;
        if (rd.receiver) pushLine(receiverLines, rd.receiver, node.startPosition.row + 1);
        // Azure Functions: `route=` (else the function's name), any method unless `methods=` lists them.
        const azure = !!router?.azure && !!handler;
        if (azure) {
          if (!rd.methodsListed) rd.methods = ["ALL"];
          if (rd.authLevel) {
            const level = rd.authLevel.toLowerCase();
            guards.push(level === "anonymous" ? { text: `auth_level=${rd.authLevel}`, anonymous: true } : { text: `auth_level=${rd.authLevel}`, schemes: [`function-key:${level}`] });
          }
        }
        const path = azure ? azureFunctionPath(rd.azureRoute, functionName ?? handler!) : joinPrefix(router?.prefix ?? "", rd.path);
        const signature = fnDef ? signatureParams(fnDef, path) : { params: [], guards: [], dependencies: [] };
        const params = [...signature.params, ...bodyAccessParams(fnDef, path, signature.params)];
        // FastAPI's response: `response_model=`, else the return annotation (not a Response object), and `status_code=`.
        const annotated = fnDef?.childForFieldName("return_type")?.text;
        const bodyType = rd.responseModel ?? (annotated && !/^(?:None|Any|\w*Response)$/.test(annotated) ? annotated : null);
        const responses = bodyType || rd.statusCode !== null ? [{ status: rd.statusCode, ...(bodyType ? { type: bodyType } : {}) }] : undefined;
        for (const method of rd.methods) {
          const route: RouteInfo = {
            path,
            ...(rd.pathTemplate && !azure ? { pathTemplate: joinPrefix(router?.prefix ?? "", rd.pathTemplate) } : {}),
            httpMethod: method,
            kind: "api",
            handler,
            calls: signature.dependencies.map((c) => ({ ...c })),
            middleware: [],
            line: node.startPosition.row + 1,
            ...(responses ? { responses } : {}),
            // The name `url_for` builds its URL from, where the router is declared here.
            ...(router && (rd.endpoint ?? handler) ? { name: router.endpointPrefix + (rd.endpoint ?? handler) } : {}),
          };
          applyRouteMeta(route, {
            inheritedGuards: router?.guards,
            guards: [...rd.guards, ...guards, ...signature.guards],
            params,
          });
          const middlewareCalls = [...new Set([...(router?.dependencyCalls ?? []), ...rd.dependencyCalls])];
          if (middlewareCalls.length > 0) route.middlewareCalls = middlewareCalls;
          if (rd.receiver && router) owners.set(route, rd.receiver);
          const declaredIn = enclosingFunctionName(node);
          if (declaredIn) route.declaredIn = declaredIn;
          routes.push(route);
        }
      }
    }
  }

  for (const child of node.children) {
    walkForPythonRoutes(child, routes, routers, receiverLines, owners);
  }
}

// ─── Guards declared around a route: router classes and class-based views ──

/**
 * Facts for `fastapi-inherited-guards`: the router classes this file declares
 * (`class MemberRouter(APIRouter)` whose `__init__` passes `dependencies=[…]`
 * on), the routers it builds with a project class and the lines of the routes
 * and mounts on each, and every class with class-level dependencies or routes
 * — a class-based view's endpoints run the dependencies of the class and of
 * each base.
 */
function collectGuardFacts(root: Node, routers: ReadonlyMap<string, RouterDecl>, receiverLines: ReadonlyMap<string, number[]>, facts: RouteFact[]): void {
  for (const [variable, decl] of routers) {
    const lines = receiverLines.get(variable);
    if (!decl.ctor || !lines?.length) continue;
    facts.push({ kind: PY_ROUTER_CTOR, line: lines[0]!, data: { variable, ctor: decl.ctor, lines } satisfies PyRouterCtorFact });
  }
  const visit = (node: Node): void => {
    if (node.type === "class_definition") classGuardFacts(node, facts);
    for (const child of node.namedChildren) {
      if (child.type === "class_definition" || child.type === "decorated_definition" || child.type === "block") visit(child);
    }
  };
  visit(root);
}

function classGuardFacts(cls: Node, facts: RouteFact[]): void {
  const name = cls.childForFieldName("name")?.text;
  const body = cls.childForFieldName("body");
  if (!name || !body) return;
  const line = cls.startPosition.row + 1;
  const supers = cls.childForFieldName("superclasses")?.namedChildren ?? [];
  if (supers.some((s) => ROUTER_CLASS_NAME.test(s.text.replace(/\[.*$/s, "")))) {
    const deps = initDependencies(body);
    if (deps) facts.push({ kind: PY_ROUTER_CLASS, line, owner: name, data: { guards: guardsFromDependencies(deps), calls: dependencyCallNames(deps) } satisfies PyRouterClassFact });
  }
  const attrs: PyViewClassFact["attrs"] = [];
  const lines: number[] = [];
  let dependencies = false;
  for (const stmt of body.namedChildren) {
    if (stmt.type === "expression_statement") {
      const assignment = stmt.namedChild(0);
      const left = assignment?.type === "assignment" ? assignment.childForFieldName("left") : null;
      if (left?.type !== "identifier") continue;
      const right = assignment!.childForFieldName("right");
      const dependency = right?.type === "call" ? dependencyGuard(right) : null;
      if (dependency) dependencies = true;
      const callee = dependency ? dependencyCallee(right!).named?.text : undefined;
      attrs.push({
        name: left.text,
        guard: dependency && (isSecurityMarker(right!) || isAuthDependency(right!)) ? dependency : null,
        ...(callee ? { dependency: callee } : {}),
      });
    } else if (stmt.type === "decorated_definition" && stmt.childForFieldName("definition")?.type === "function_definition") {
      if (stmt.namedChildren.some((d) => d.type === "decorator" && routeDecorator(d))) lines.push(stmt.startPosition.row + 1);
    }
  }
  // A class with no route and no dependency says nothing; one whose dependencies guard nothing still shadows its bases'.
  if (lines.length > 0 || dependencies) facts.push({ kind: PY_VIEW_CLASS, line, owner: name, data: { attrs, lines } satisfies PyViewClassFact });
}

/** The `dependencies=[…]` list `__init__` hands its router base: `super().__init__(…)` or `APIRouter.__init__(self, …)`. */
function initDependencies(body: Node): Node | null {
  for (const stmt of body.namedChildren) {
    const fn = stmt.type === "decorated_definition" ? stmt.childForFieldName("definition") : stmt;
    if (fn?.type !== "function_definition" || fn.childForFieldName("name")?.text !== "__init__") continue;
    let found: Node | null = null;
    const walk = (n: Node): void => {
      if (found) return;
      if (n.type === "call" && /(?:^super\([^)]*\)|Router)\.__init__$/.test(n.childForFieldName("function")?.text ?? "")) {
        const deps = keywordArg(n.childForFieldName("arguments")!, "dependencies");
        if (deps && (deps.type === "list" || deps.type === "tuple")) found = deps;
        return;
      }
      for (const c of n.namedChildren) walk(c);
    };
    walk(fn.childForFieldName("body")!);
    return found;
  }
  return null;
}

// ─── Parameters: what FastAPI reads off the signature ─────────────────────

/** `Query(...)` / `Body(...)` … — the explicit binding markers. */
const MARKER_BINDINGS: Record<string, RouteParamBinding> = {
  Query: "query",
  Path: "route",
  Body: "body",
  Header: "header",
  Cookie: "header",
  Form: "form",
  File: "form",
  Depends: "services",
  Security: "services",
};

/** Types FastAPI binds by the type alone. */
const INJECTED_TYPES = new Set(["Request", "Response", "BackgroundTasks", "WebSocket", "HTTPConnection", "SecurityScopes"]);
const FORM_TYPES = new Set(["UploadFile"]);

/** Types FastAPI reads from the query string when nothing says otherwise; anything else is the body. */
const SIMPLE_TYPES = new Set([
  "int", "str", "float", "bool", "bytes", "UUID", "datetime", "date", "time", "timedelta", "Decimal",
  "EmailStr", "HttpUrl", "AnyUrl", "Any",
]);

function isSimpleType(typeText: string): boolean {
  const { type } = unwrapNullable(typeText);
  const g = splitGeneric(type);
  const name = g.name.replace(/^[\w.]*\./, "");
  if (g.args.length === 0) return SIMPLE_TYPES.has(name);
  if (/^(?:list|List|set|Set|Sequence|tuple|Tuple)$/.test(name)) return g.args.every((a) => a === "..." || isSimpleType(a));
  if (name === "Literal") return true;
  return false;
}

/** `Query(None)` → `Query`; anything that is not a marker call → null. */
function markerName(node: Node | null): string | null {
  if (node?.type !== "call") return null;
  const fn = node.childForFieldName("function");
  const name = fn?.type === "identifier" ? fn.text : fn?.type === "attribute" ? fn.childForFieldName("attribute")?.text : null;
  return name && name in MARKER_BINDINGS ? name : null;
}

/**
 * Bindings of the handler's parameters, FastAPI's way: an explicit marker as
 * the default (`q: str = Query(None)`) or inside `Annotated[str, Query()]`;
 * otherwise the framework's rule — a name the path declares → route, a
 * scalar type (or none) → query, a model type → body — marked `inferred`.
 * `Depends(x)` on an auth-looking callable is also a guard on the action.
 */
function signatureParams(fnDef: Node, path: string): { params: RouteParamInfo[]; guards: GuardAttr[]; dependencies: CallInfo[] } {
  const params: RouteParamInfo[] = [];
  const guards: GuardAttr[] = [];
  const dependencies: CallInfo[] = [];
  const paramsNode = fnDef.childForFieldName("parameters");
  const converters = pathConverterTypes(path);
  for (const p of paramsNode?.namedChildren ?? []) {
    let name: string | null = null;
    if (p.type === "identifier") name = p.text;
    else if (p.type === "typed_parameter") {
      const id = p.namedChild(0);
      name = id?.type === "identifier" ? id.text : null;
    } else if (p.type === "default_parameter" || p.type === "typed_default_parameter") {
      name = p.childForFieldName("name")?.text ?? null;
    }
    if (!name || name === "self" || name === "cls") continue;

    let type = p.childForFieldName("type")?.text.replace(/\s+/g, " ") ?? null;
    let marker: Node | null = p.childForFieldName("value");
    // `Annotated[T, Query(...)]` — the marker travels in the annotation.
    const typeNode = p.childForFieldName("type");
    const generic = typeNode?.namedChild(0);
    if (generic?.type === "generic_type" && generic.namedChild(0)?.text === "Annotated") {
      const members = generic.namedChild(1)?.namedChildren ?? [];
      type = members[0]?.text.replace(/\s+/g, " ") ?? type;
      for (const m of members.slice(1)) {
        const call = m.namedChild(0);
        if (markerName(call)) marker = call;
      }
    }
    if (type === null && converters.has(name)) type = converters.get(name)!;

    const mk = markerName(marker);
    if (mk) {
      params.push(boundParam(name, type, MARKER_BINDINGS[mk]!));
      if (mk === "Depends" || mk === "Security") {
        const guard = dependencyGuard(marker!);
        if (guard && (mk === "Security" || isAuthDependency(marker!))) guards.push(guard);
        // The framework calls a dependency named as a callable before the
        // handler runs (`Depends(get_club_from_path)`), so the route reaches
        // what it reads. A factory call (`Depends(get_authorizer())`) hands it
        // the dependency it returns: the route reaches what the factory hands
        // out (a module function it returns by name is a call of the factory).
        const { named, dep } = dependencyCallee(marker!);
        if (named) {
          // FastAPI hands a dependency the route's parameters by name (`def get_club(slug: str = Path(...))`).
          dependencies.push({ name: named.text, kind: "internal", target: null, line: named.startPosition.row + 1, ...(named === dep ? { routeParamsByName: true as const } : {}) });
        }
      }
      continue;
    }

    const bare = type ? unwrapNullable(type).type.replace(/^[\w.]*\./, "") : null;
    if (bare && INJECTED_TYPES.has(bare)) {
      params.push({ name, type, binding: "services", inferred: true });
    } else if (bare && FORM_TYPES.has(splitGeneric(bare).name)) {
      params.push(boundParam(name, type, "form"));
    } else {
      params.push(inferredParam(name, type, path, type === null || isSimpleType(type) ? "query" : "body"));
    }
  }
  return { params, guards, dependencies };
}

/** Flask converters: `/x/<int:id>` → id: int. */
function pathConverterTypes(path: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of path.matchAll(/<([\w.]+)(?:\([^)]*\))?:([A-Za-z_]\w*)>/g)) out.set(m[2]!, m[1]!);
  return out;
}

/** What the body reads off `request` (Flask/Django), as inferred params not already in the signature. */
function bodyAccessParams(fnDef: Node | null, path: string, declared: readonly RouteParamInfo[]): RouteParamInfo[] {
  const body = fnDef?.childForFieldName("body");
  if (!body || !/\brequest\b/.test(body.text)) return [];
  const seen = new Set(declared.map((p) => `${p.binding}:${p.name}`));
  const out: RouteParamInfo[] = [];
  for (const acc of scanRequestAccess(body)) {
    const key = `${acc.binding}:${acc.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(inferredParam(acc.name, acc.type, path, acc.binding));
  }
  return out;
}

/** Route-registry adapter for this plugin (see routes/base.ts). */
export const pythonRouteExtractor: RouteExtractor = {
  languages: ["python"],
  extractRoutes(tree, sourceText, _filePath, facts) {
    const routes: RouteInfo[] = [];
    extractPythonRoutes(tree.rootNode, routes, facts && /Router|Depends|Security/.test(sourceText) ? facts : undefined);
    // Code-first GraphQL (Strawberry, Graphene): the root fields a schema class serves.
    if (PY_GRAPHQL_GATE.test(sourceText)) extractPythonGraphqlRoutes(tree.rootNode, routes);
    if (facts) facts.push(...thriftHandlerFacts(sourceText, "python"));
    if (facts && /Servicer_to_server/.test(sourceText)) facts.push(...grpcRegisterFacts(sourceText, "python"));
    // Django / DRF routing is only facts per file; `django-urlconf` joins them.
    if (facts && DJANGO_GATE.test(sourceText)) collectDjangoFacts(tree.rootNode, facts);
    if (facts && (sourceText.includes("MIGRATION_MODULES") || sourceText.includes("INSTALLED_APPS"))) collectDjangoTextFacts(sourceText, facts);
    return routes;
  },
};
