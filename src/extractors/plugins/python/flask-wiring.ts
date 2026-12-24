import type { Node } from "web-tree-sitter";
import type { RouteParamInfo } from "../../../types/analysis.js";
import type { GuardAttr } from "../../shared/route-metadata.js";
import { stripQuotes } from "../../shared/node-helpers.js";
import { scanRequestAccess } from "./request-access.js";
import {
  collapse, collectModuleStrings, firstPositionalArg, guardFromCallable, guardFromDecorator, keywordArg,
  methodNames, stringKeyword, stringValue,
} from "./route-arguments.js";

/**
 * One file's part of Flask's object wiring: the blueprints, APIs and namespaces it builds, how it attaches them to each
 * other, and the classes it serves at a path. `flask-class-views.ts` joins the files.
 */
export const FLASK_WIRING = "py:flask-wiring";
export const FLASK_WIRING_GATE = /\bflask|\b(?:add_resource|add_namespace|add_url_rule|register_blueprint)\s*\(|@[\w.]+\.(?:route|api_route|resource)\s*\(/i;

/** `@clubs.route(…)`, `@clubs.get(…)`: the decorators that serve a function on a blueprint. */
const FUNCTION_ROUTE = /^(?:route|get|post|put|patch|delete|head|options|websocket)$/;

/** The verb methods Flask's `MethodView` (and the libraries on it) dispatches to. */
export const VIEW_VERBS: readonly string[] = ["get", "post", "put", "patch", "delete", "head", "options"];

const isVerbMethod = (name: string): boolean => name === "dispatch_request" || VIEW_VERBS.includes(name.replace(/^on_/, ""));

/**
 * A name as a line of code reads it. `scope` is the line of the function whose own binding (a parameter, an assignment)
 * the name is, 0 for the module's: only an object that binding builds is meant.
 */
export interface FlaskName {
  name: string;
  scope: number;
  line: number;
}

/** A path part: the text, `{ expr }` for a value this file cannot tell, undefined when the code states none. */
export type FlaskPath = string | { expr: string } | undefined;

export interface FlaskObject {
  variable: string;
  scope: number;
  line: number;
  kind: "blueprint" | "api" | "namespace";
  /** `Blueprint("clubs", …)`, `Namespace("clubs")`; absent when it is no literal. */
  name?: string;
  /** `url_prefix=`, an API's `prefix=`, a namespace's own `path=`. */
  path?: FlaskPath;
  /** What an API is built on (`Api(blueprint)`), or the API that built the namespace (`api.namespace("clubs")`). */
  parent?: FlaskName;
}

/** `api.add_namespace(clubs, "/clubs")`, `app.register_blueprint(clubs, url_prefix="/clubs")`, `api.init_app(blueprint)`. */
export interface FlaskAttachment {
  kind: "namespace" | "blueprint" | "init";
  /** The namespace, blueprint or (for `init`) API attached. */
  child: FlaskName;
  parent: FlaskName | null;
  path?: FlaskPath;
  line: number;
  /** The named function the call sits in. */
  fn?: string;
}

export interface FlaskClassRoute {
  via: "decorator" | "resource" | "view";
  /** The class as written (`Club`, `views.Club`), and its line when the route decorates it. */
  cls: string;
  clsLine?: number;
  receiver: FlaskName | null;
  /** The paths as written, `{ expr }` for one this file cannot tell. */
  paths: Array<string | { expr: string }>;
  /** `methods=` as listed; absent when not stated or not readable. */
  methods?: string[];
  /** The endpoint name `url_for` reads, when stated. */
  endpoint?: string;
  /** Guards wrapped around the view (`login_required(Clubs.as_view("clubs"))`) or decorating the class. */
  guards?: GuardAttr[];
  line: number;
  fn?: string;
}

/** What the class's own text states about its verbs, beyond the methods the class index holds. */
export interface FlaskViewClass {
  name: string;
  line: number;
  /** `methods = ["GET", "POST"]` in the class body. */
  methods?: string[];
  /** `decorators = [login_required]` (Flask), `method_decorators = […]` (flask-restful, flask-restx): `*` for every verb. */
  decorators?: Record<string, GuardAttr[]>;
  /**
   * Per verb method: its guard decorators, what its body reads off `request`, and its line where the class index holds no
   * method for it (`post = staticmethod(show)`, a `def` under an `if`).
   */
  verbs: Record<string, { guards?: GuardAttr[]; reads?: RouteParamInfo[]; line?: number }>;
}

export interface FlaskWiring {
  objects: FlaskObject[];
  attachments: FlaskAttachment[];
  routes: FlaskClassRoute[];
  views: FlaskViewClass[];
  /** The function routes (by the line of their row) on a blueprint this file builds or a name it imports. */
  functions?: Array<{ line: number; receiver: FlaskName }>;
}

/** `Clubs.as_view("clubs")` under any wrapping call (`login_required(…)`, `jwt_required()(…)`): the class, the endpoint and the wrappers' guards. */
export function asViewClass(node: Node | null): { cls: string; endpoint: string | null; guards: GuardAttr[] } | null {
  const guards: GuardAttr[] = [];
  for (let call = node; call?.type === "call"; ) {
    const fn: Node | null = call.childForFieldName("function");
    const args: Node | null = call.childForFieldName("arguments");
    if (fn?.type === "attribute" && fn.childForFieldName("attribute")?.text === "as_view") {
      const cls = fn.childForFieldName("object");
      if (cls?.type !== "identifier" && cls?.type !== "attribute") return null;
      const first = args ? (firstPositionalArg(args) ?? keywordArg(args, "name")) : null;
      return { cls: cls.text, endpoint: first?.type === "string" ? stringValue(first.text, new Map()) : null, guards };
    }
    const guard = guardFromCallable(fn);
    if (guard) guards.push(guard);
    call = args && args.namedChildren.length === 1 ? args.namedChild(0) : null;
  }
  return null;
}

/** The names a function's own text binds: parameters, assignments, loop and `with` targets; not a nested function's, not `global` ones. */
function boundNames(fn: Node): Set<string> {
  const names = new Set<string>();
  const globals = new Set<string>();
  const target = (n: Node | null): void => {
    if (!n) return;
    if (n.type === "identifier") names.add(n.text);
    else if (/^(?:pattern_list|tuple_pattern|list_pattern|list_splat_pattern|as_pattern_target)$/.test(n.type)) n.namedChildren.forEach(target);
  };
  for (const p of fn.childForFieldName("parameters")?.namedChildren ?? []) {
    if (p.type === "identifier") names.add(p.text);
    else if (p.type === "typed_parameter" || /splat_pattern$/.test(p.type)) target(p.namedChild(0));
    else target(p.childForFieldName("name"));
  }
  const visit = (n: Node): void => {
    if (n.type === "function_definition" || n.type === "class_definition" || n.type === "lambda") return;
    if (n.type === "assignment" || n.type === "for_statement") target(n.childForFieldName("left"));
    else if (n.type === "named_expression") target(n.childForFieldName("name"));
    else if (n.type === "as_pattern") target(n.childForFieldName("alias"));
    else if (n.type === "global_statement" || n.type === "nonlocal_statement") for (const g of n.namedChildren) globals.add(g.text);
    for (const c of n.namedChildren) visit(c);
  };
  const body = fn.childForFieldName("body");
  if (body) visit(body);
  for (const g of globals) names.delete(g);
  return names;
}

interface Scope {
  line: number;
  name: string;
  node: Node;
  names?: Set<string>;
}

/** The verbs a `methods` value lists, undefined unless every one of them is readable. */
function statedMethods(list: Node | null): string[] | undefined {
  const names = list ? methodNames(list) : [];
  const items = list?.type === "string" ? 1 : (list?.namedChildren.filter((c) => c.type !== "comment").length ?? 0);
  return names.length > 0 && names.length === items ? names : undefined;
}

/** Reads a file's Flask wiring, with the class view each `add_url_rule` call (by node id) serves; null when it holds nothing of it. */
export function collectFlaskWiring(root: Node): { wiring: FlaskWiring; views: Map<number, FlaskClassRoute> } | null {
  const consts = collectModuleStrings(root);
  const wiring: FlaskWiring = { objects: [], attachments: [], routes: [], views: [] };
  const views = new Map<number, FlaskClassRoute>();
  const functions: NonNullable<FlaskWiring["functions"]> = [];
  /** `clubs_view = Clubs.as_view("clubs")`, by scope and name. */
  const viewLocals = new Map<string, Node>();
  /** `scope`, `name` of what the file assigns: such a name is no import. */
  const assigned = new Set<string>();
  const scopes: Scope[] = [];
  const at = (n: Node) => n.startPosition.row + 1;
  const key = (o: { name: string; scope: number }) => `${o.scope}\0${o.name}`;

  const nameOf = (n: Node | null): FlaskName | null => {
    if (n?.type !== "identifier" && n?.type !== "attribute") return null;
    const name = collapse(n.text);
    const head = name.split(".")[0]!;
    if (!/^[A-Za-z_][\w.]*$/.test(name)) return null;
    // `self.api` is the object's, whichever method builds it.
    for (let i = scopes.length - 1; i >= 0 && head !== "self"; i--) {
      const s = scopes[i]!;
      if ((s.names ??= boundNames(s.node)).has(head)) return { name, scope: s.line, line: at(n) };
    }
    return { name, scope: 0, line: at(n) };
  };
  const pathOf = (n: Node | null | undefined): FlaskPath => {
    if (!n || n.type === "none") return undefined;
    const text = n.type === "string" ? stringValue(n.text, consts) : n.type === "identifier" ? (consts.get(n.text) ?? null) : null;
    return text ?? { expr: collapse(n.text) };
  };
  const positionals = (args: Node): Node[] => args.namedChildren.filter((c) => c.type !== "keyword_argument" && c.type !== "comment");
  const within = (): { fn?: string } => (scopes.length > 0 ? { fn: scopes[scopes.length - 1]!.name } : {});
  const literal = (n: Node | null | undefined): { name?: string } => {
    const text = n?.type === "string" ? stringValue(n.text, consts) : null;
    return text === null ? {} : { name: text };
  };

  const object = (left: Node, call: Node): void => {
    const target = nameOf(left);
    const ctor = call.childForFieldName("function");
    const args = call.childForFieldName("arguments");
    if (!target || !args || !ctor) return;
    const leaf = ctor.type === "attribute" ? ctor.childForFieldName("attribute")!.text : ctor.text;
    const pos = positionals(args);
    const base = { variable: target.name, scope: target.scope, line: at(call) };
    const nameNode = pos[0] ?? keywordArg(args, "name");
    if (/Blueprint$/.test(leaf)) {
      wiring.objects.push({ ...base, kind: "blueprint", ...literal(nameNode), path: pathOf(keywordArg(args, "url_prefix")) });
    } else if (leaf === "Namespace" || (leaf === "namespace" && ctor.type === "attribute")) {
      const parent = leaf === "namespace" ? nameOf(ctor.childForFieldName("object")) : null;
      wiring.objects.push({ ...base, kind: "namespace", ...literal(nameNode), path: pathOf(keywordArg(args, "path") ?? pos[2]), ...(parent ? { parent } : {}) });
    } else if (/(?:^|[a-z])Api$/.test(leaf)) {
      const parent = nameOf(pos[0] ?? keywordArg(args, "app") ?? keywordArg(args, "blueprint"));
      wiring.objects.push({ ...base, kind: "api", path: pathOf(keywordArg(args, "prefix")), ...(parent ? { parent } : {}) });
    }
  };

  const call = (n: Node): void => {
    const fn = n.childForFieldName("function");
    const args = n.childForFieldName("arguments");
    if (fn?.type !== "attribute" || !args) return;
    const leaf = fn.childForFieldName("attribute")!.text;
    const receiver = () => nameOf(fn.childForFieldName("object"));
    const pos = () => positionals(args);
    if (leaf === "add_namespace" || leaf === "register_blueprint") {
      const child = nameOf(pos()[0] ?? keywordArg(args, leaf === "add_namespace" ? "ns" : "blueprint"));
      const path = leaf === "add_namespace" ? (keywordArg(args, "path") ?? pos()[1]) : keywordArg(args, "url_prefix");
      if (child) wiring.attachments.push({ kind: leaf === "add_namespace" ? "namespace" : "blueprint", child, parent: receiver(), path: pathOf(path), line: at(n), ...within() });
    } else if (leaf === "init_app") {
      const child = receiver();
      const parent = nameOf(pos()[0] ?? keywordArg(args, "app"));
      if (child && parent) wiring.attachments.push({ kind: "init", child, parent, line: at(n), ...within() });
    } else if (leaf === "add_resource") {
      const cls = pos()[0];
      if (cls?.type !== "identifier" && cls?.type !== "attribute") return;
      const paths = pos().slice(1).map(pathOf).filter((p) => p !== undefined);
      if (paths.length > 0) wiring.routes.push({ via: "resource", cls: collapse(cls.text), receiver: receiver(), paths, ...options(args), line: at(n), ...within() });
    } else if (leaf === "add_url_rule") {
      const view = registeredView(args, viewLocals, nameOf);
      const rule = pathOf(pos()[0] ?? keywordArg(args, "rule"));
      if (!view) {
        const owner = receiver();
        if (owner) functions.push({ line: at(n), receiver: owner });
        return;
      }
      if (rule === undefined) return;
      const stated = options(args);
      const positional = pos()[1]?.type === "string" ? stripQuotes(pos()[1]!.text) : null;
      const endpoint = stated.endpoint ?? positional ?? view.endpoint;
      const route: FlaskClassRoute = {
        via: "view", cls: view.cls, receiver: receiver(), paths: [rule], ...stated, ...(endpoint ? { endpoint } : {}),
        ...(view.guards.length > 0 ? { guards: view.guards } : {}), line: at(n), ...within(),
      };
      wiring.routes.push(route);
      views.set(n.id, route);
    }
  };
  const options = (args: Node): { methods?: string[]; endpoint?: string } => {
    const methods = statedMethods(keywordArg(args, "methods"));
    const endpoint = stringKeyword(args, "endpoint", consts);
    return { ...(methods ? { methods } : {}), ...(endpoint ? { endpoint } : {}) };
  };

  const decorated = (n: Node): void => {
    const cls = n.childForFieldName("definition");
    const name = cls?.type === "class_definition" ? cls.childForFieldName("name")?.text : null;
    const decorators = n.namedChildren.filter((c) => c.type === "decorator");
    if (cls?.type === "function_definition") {
      for (const dec of decorators) {
        const fn = dec.namedChild(0)?.type === "call" ? dec.namedChild(0)!.childForFieldName("function") : null;
        const owner = fn?.type === "attribute" && FUNCTION_ROUTE.test(fn.childForFieldName("attribute")!.text) ? nameOf(fn.childForFieldName("object")) : null;
        if (owner) functions.push({ line: at(n), receiver: owner });
      }
    }
    if (!cls || !name) return;
    const guards = decorators.map(guardFromDecorator).filter((g): g is GuardAttr => !!g);
    for (const dec of decorators) {
      const route = dec.namedChild(0);
      const fn = route?.type === "call" ? route.childForFieldName("function") : null;
      const leaf = fn?.type === "attribute" ? fn.childForFieldName("attribute")!.text : null;
      if (leaf !== "route" && leaf !== "api_route" && leaf !== "resource") continue;
      const args = route!.childForFieldName("arguments")!;
      const written = positionals(args).length > 0 ? positionals(args) : [keywordArg(args, "rule") ?? keywordArg(args, "path")];
      const paths = written.map(pathOf).filter((p) => p !== undefined);
      wiring.routes.push({
        via: leaf === "resource" ? "resource" : "decorator", cls: name, clsLine: at(cls), receiver: nameOf(fn!.childForFieldName("object")),
        paths, ...options(args), ...(guards.length > 0 ? { guards } : {}), line: at(dec), ...within(),
      });
    }
  };

  const visit = (n: Node): void => {
    if (n.type === "function_definition") {
      scopes.push({ line: at(n), name: n.childForFieldName("name")?.text ?? "", node: n });
      for (const c of n.namedChildren) visit(c);
      scopes.pop();
      return;
    }
    if (n.type === "decorated_definition") decorated(n);
    else if (n.type === "class_definition") {
      const view = viewClass(n);
      if (view) wiring.views.push(view);
    } else if (n.type === "call") call(n);
    else if (n.type === "assignment") {
      const left = n.childForFieldName("left");
      const right = n.childForFieldName("right");
      if (left?.type === "identifier" && right) assigned.add(key(nameOf(left)!));
      if (left && right?.type === "call") {
        object(left, right);
        const target = nameOf(left);
        if (target) {
          if (asViewClass(right)) viewLocals.set(`${target.scope}\0${target.name}`, right);
          else viewLocals.delete(`${target.scope}\0${target.name}`);
        }
      }
    }
    for (const c of n.namedChildren) visit(c);
  };
  visit(root);
  const blueprints = new Set(wiring.objects.filter((o) => o.kind === "blueprint").map((o) => key({ name: o.variable, scope: o.scope })));
  const owned = functions.filter(({ receiver: r }) => blueprints.has(key(r)) || (r.scope === 0 && !assigned.has(key({ name: r.name.split(".")[0]!, scope: 0 }))));
  if (owned.length > 0) wiring.functions = owned;
  return wiring.objects.length + wiring.attachments.length + wiring.routes.length + wiring.views.length + owned.length > 0 ? { wiring, views } : null;
}

/** The class view an `add_url_rule(rule, endpoint, view_func)` serves, written in place or through a local. */
function registeredView(args: Node, locals: ReadonlyMap<string, Node>, nameOf: (n: Node | null) => FlaskName | null): ReturnType<typeof asViewClass> {
  const positional = args.namedChildren.filter((c) => c.type !== "keyword_argument" && c.type !== "comment");
  const view = keywordArg(args, "view_func") ?? positional[2] ?? null;
  if (view?.type !== "identifier") return asViewClass(view);
  const local = nameOf(view)!;
  return asViewClass(locals.get(`${local.scope}\0${local.name}`) ?? null);
}

/** What a class with verb methods states about them; null when it adds nothing to its method list. */
function viewClass(cls: Node): FlaskViewClass | null {
  const out: FlaskViewClass = { name: cls.childForFieldName("name")?.text ?? "", line: cls.startPosition.row + 1, verbs: {} };
  const statement = (stmt: Node, nested: boolean): void => {
    if (stmt.type === "expression_statement") {
      const assignment = stmt.namedChild(0);
      const right = assignment?.type === "assignment" ? assignment.childForFieldName("right") : null;
      const left = right ? assignment!.childForFieldName("left")!.text : "";
      if (left === "methods") {
        const methods = statedMethods(right);
        if (methods) out.methods = methods;
      } else if (left === "decorators" || left === "method_decorators") {
        out.decorators = {};
        const lists: Array<[string, Node]> = right!.type === "dictionary"
          ? right!.namedChildren.filter((p) => p.type === "pair").map((p) => [stripQuotes(p.childForFieldName("key")!.text).toLowerCase(), p.childForFieldName("value")!])
          : [["*", right!]];
        for (const [verb, list] of lists) out.decorators[verb] = list.namedChildren.map(guardFromCallable).filter((g): g is GuardAttr => !!g);
      } else if (isVerbMethod(left) && right!.type !== "none") {
        out.verbs[left] = { line: stmt.startPosition.row + 1 };
      }
      return;
    }
    const def = stmt.type === "decorated_definition" ? stmt.childForFieldName("definition") : stmt;
    if (def?.type !== "function_definition") {
      // `if FEATURE:` / `try:` in the class body: what they define is the class's too.
      if (/^(?:if_statement|elif_clause|else_clause|try_statement|except_clause|finally_clause|with_statement|block)$/.test(stmt.type)) {
        for (const c of stmt.namedChildren) statement(c, true);
      }
      return;
    }
    const name = def.childForFieldName("name")!.text;
    if (!isVerbMethod(name)) return;
    const guards = stmt.namedChildren.filter((c) => c.type === "decorator").map(guardFromDecorator).filter((g): g is GuardAttr => !!g);
    const reads = scanRequestAccess(def.childForFieldName("body"));
    if (nested || guards.length + reads.length > 0) {
      out.verbs[name] = {
        ...(guards.length > 0 ? { guards } : {}),
        ...(reads.length > 0 ? { reads } : {}),
        ...(nested ? { line: def.startPosition.row + 1 } : {}),
      };
    }
  };
  for (const stmt of cls.childForFieldName("body")?.namedChildren ?? []) statement(stmt, false);
  return out.methods || out.decorators || Object.keys(out.verbs).length > 0 ? out : null;
}
