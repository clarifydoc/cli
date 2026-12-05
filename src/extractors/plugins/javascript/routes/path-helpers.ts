import type { Node } from "web-tree-sitter";
import type { FileAnalysis, RouteFact, RouteInfo } from "../../../../types/analysis.js";
import type { RouteResolver } from "../../../route-resolvers/base.js";
import { enclosingFunctionNode, literalString, paramNames } from "../../../shared/node-helpers.js";
import { requiredSource } from "../imports-exports.js";

/**
 * A helper handed the router and the path, registering the route itself:
 *
 *     function mountProgress(app, routePath) { app.get(routePath, handler); }
 *     mountProgress(app, "/api/clubs/:id/progress");
 *
 * The helper's route has no path of its own — it is the parameter, which the
 * Express reader records (`PATH_PARAM_ROUTE`: the function and the parameter's
 * position) — and each call handing it a router and a literal path is a
 * `PATH_HELPER_CALL`. This pass serves the helper's route at every path its
 * calls bind; a helper no call binds keeps its row, whose path stays the
 * unknown hole. A helper name two functions declare binds nothing.
 */

export const PATH_PARAM_ROUTE = "express-path-param";
export const PATH_HELPER_CALL = "express-path-helper-call";

export interface PathParamRoute {
  fn: string;
  index: number;
}

export interface PathHelperCall {
  callee: string;
  /** Each argument's string literal, or null for any other expression. */
  args: Array<string | null>;
}

/** A name a project pass can fill a path from: `ROUTES`, `ClubPaths.DETAIL`, up to four steps. */
export const CONSTANT_REF = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*){0,3}$/;

/** `const router = express.Router()`, `app = express()`, `new Hono()`, `new Router()`, `fastify()`: a receiver made a router. */
const ROUTER_FACTORY = /\b([A-Za-z_$][\w$]*)\s*=\s*(?:new\s+)?(?:require\(\s*['"][\w@/.-]+['"]\s*\)\s*\.\s*)?(?:express\s*\.\s*)?(express|Router|Hono|Koa|KoaRouter|fastify|polka)\s*\(/gi;

/** The names a router factory makes in this file, lowercased. */
export function routerFactoryNames(sourceText: string): Set<string> {
  return new Set([...sourceText.matchAll(ROUTER_FACTORY)].map((m) => m[1]!.toLowerCase()));
}

/** The names a factory made an application (`express()`, `new Koa()`, `fastify()`), not a router (`Router()`), as written. */
export function appFactoryNames(sourceText: string): Set<string> {
  return new Set([...sourceText.matchAll(ROUTER_FACTORY)].filter((m) => !/^(?:Router|KoaRouter)$/i.test(m[2]!)).map((m) => m[1]!));
}

/** Names a call hands a router by: `app`, `router`, `server`, `api`, and what a router factory made in this file. */
export const ROUTER_ARG = /^(?:app|router|server|api|routes?|r)$/i;
/** A conventional router name passed as an argument — the gate before walking the file's calls. */
export const ROUTER_ARG_PASSED = /[(,]\s*(?:app|router|server|api|routes?|r)\s*[,)]/i;
/** Calls that take a path but never register a route. */
export const NOT_HELPERS = new Set(["fetch", "require", "import", "get", "post", "put", "patch", "delete", "use", "all", "route", "listen", "join", "resolve", "redirect", "render", "sendFile"]);

/** Every call in the file handing on a router and a literal path (`mountProgress(app, "/api/x")`). */
export function collectPathHelperCalls(root: Node, sourceText: string, facts: RouteFact[]): void {
  if (!/['"`]\//.test(sourceText)) return;
  const made = routerFactoryNames(sourceText);
  if (made.size === 0 && !ROUTER_ARG_PASSED.test(sourceText)) return;
  for (const call of root.descendantsOfType("call_expression")) {
    if (!call) continue;
    const fn = call.childForFieldName("function");
    const callee = fn?.type === "identifier" ? fn.text : fn?.type === "member_expression" ? fn.childForFieldName("property")?.text : undefined;
    if (!callee || NOT_HELPERS.has(callee)) continue;
    const args = call.childForFieldName("arguments")?.namedChildren ?? [];
    if (!args.some((a) => a.type === "identifier" && (ROUTER_ARG.test(a.text) || made.has(a.text.toLowerCase())))) continue;
    const values = args.map((a) => literalString(a));
    if (!values.some((v) => v !== null && v.startsWith("/"))) continue;
    facts.push({ kind: PATH_HELPER_CALL, line: call.startPosition.row + 1, data: { callee, args: values } satisfies PathHelperCall });
  }
}

/** The function `node` sits in and its parameter names, for a route whose path is one of them. */
export function enclosingFunction(node: Node): { name: string; params: string[] } | null {
  const n = enclosingFunctionNode(node);
  if (!n) return null;
  const named = n.childForFieldName("name")?.text
    ?? (n.parent?.type === "variable_declarator" ? n.parent.childForFieldName("name")?.text : undefined)
    ?? (n.parent?.type === "pair" ? n.parent.childForFieldName("key")?.text : undefined);
  return named ? { name: named, params: paramNames(n) } : null;
}

/** Serves each helper's route at the paths its calls hand it. */
export const pathHelperResolver: RouteResolver = {
  id: "express-path-helper",
  languages: ["typescript", "javascript"],
  priority: 35,
  resolve(analyses: FileAnalysis[]): void {
    const helpers = new Map<string, Array<{ a: FileAnalysis; line: number; index: number }>>();
    for (const a of analyses) {
      for (const f of a.routeFacts ?? []) {
        if (f.kind !== PATH_PARAM_ROUTE) continue;
        const { fn, index } = f.data as PathParamRoute;
        (helpers.get(fn) ?? helpers.set(fn, []).get(fn)!).push({ a, line: f.line, index });
      }
    }
    // A name one file declares: the helper. Two files declaring it: neither.
    for (const [fn, list] of helpers) if (new Set(list.map((h) => h.a)).size > 1) helpers.delete(fn);
    if (helpers.size === 0) return;
    const bound = new Map<FileAnalysis, Map<number, Set<string>>>();
    for (const a of analyses) {
      for (const f of a.routeFacts ?? []) {
        if (f.kind !== PATH_HELPER_CALL) continue;
        const call = f.data as PathHelperCall;
        for (const h of helpers.get(call.callee) ?? []) {
          const path = call.args[h.index];
          if (!path || !path.startsWith("/")) continue;
          const lines = bound.get(h.a) ?? bound.set(h.a, new Map()).get(h.a)!;
          (lines.get(h.line) ?? lines.set(h.line, new Set()).get(h.line)!).add(path);
        }
      }
    }
    for (const [a, lines] of bound) {
      for (const [line, paths] of lines) {
        const placeholders = a.routes.filter((r) => r.line === line && (r.pathUnresolved?.length || r.pathTemplate));
        if (placeholders.length === 0) continue;
        const copies: RouteInfo[] = [];
        for (const r of placeholders) {
          const { pathTemplate: _t, pathUnresolved: _u, prefixUnresolved: _p, ...rest } = r;
          for (const path of [...paths].sort()) copies.push({ ...rest, path, resolvedBy: pathHelperResolver.id });
        }
        a.routes = [...a.routes.filter((r) => !placeholders.includes(r)), ...copies];
      }
    }
  },
};

const EXPRESS_SOURCE = /^express(?:-[\w-]+)?$/;

/** The file imports or requires `express` (never a `Router` of vue-router, react-router or a local module). */
export function readsAsExpress(root: Node): boolean {
  for (const stmt of root.namedChildren) {
    if (stmt.type === "import_statement") {
      if (EXPRESS_SOURCE.test(stmt.childForFieldName("source")?.text.slice(1, -1) ?? "")) return true;
    } else if (stmt.text.includes("require") && /\brequire\(\s*['"]express(?:-[\w-]+)?['"]\s*\)/.test(stmt.text)) return true;
  }
  return false;
}

/** The names a binding pattern declares (`x`, `{ a, b: c }`, `[x, y]`, an import clause): its identifiers and shorthand keys. */
export function patternBindingNames(pattern: Node | null): string[] {
  const out: string[] = [];
  for (const c of pattern?.descendantsOfType(["identifier", "shorthand_property_identifier_pattern"]) ?? []) if (c) out.push(c.text);
  return out;
}

interface RelativeBindings { names: Set<string>; modules: Set<string> }
const bindingsOf = new WeakMap<object, RelativeBindings>();

/**
 * The relative modules' local names (`names`): `import x`, `import * as x`, `import { a as x }`, `const x = require("./m")`,
 * `const { x } = require("./m")`. `modules` is the part that names a whole module (a default or namespace import, a
 * required one), the receiver of `modules.mountClubs(r)`; a named import is a function or value, never a receiver.
 */
function readRelativeBindings(root: Node): RelativeBindings {
  const names = new Set<string>();
  const modules = new Set<string>();
  const patternNames = (p: Node | null) => {
    for (const n of patternBindingNames(p)) names.add(n);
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

/** `readRelativeBindings`, read once per tree: the Express reader and the delegate pass share it (neither changes the sets). */
export function relativeBindings(root: Node): RelativeBindings {
  let found = bindingsOf.get(root.tree);
  if (!found) bindingsOf.set(root.tree, (found = readRelativeBindings(root)));
  return found;
}
