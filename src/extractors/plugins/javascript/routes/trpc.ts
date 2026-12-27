import type { Node } from "web-tree-sitter";
import type { FileAnalysis, RouteFact, RouteInfo } from "../../../../types/analysis.js";
import type { ProjectContext } from "../../../../types/project.js";
import type { RouteResolver } from "../../../route-resolvers/base.js";
import { collectCallNames } from "../../../routes/base.js";
import { stripQuotes } from "../../../shared/node-helpers.js";
import { ownValue } from "../../../shared/own-value.js";

/**
 * tRPC procedures as the HTTP routes they are served at. A router
 *
 *   export const postRouter = createTRPCRouter({
 *     byId: publicProcedure.input(z.string()).query(({ input }) => db.post.findUnique(…)),
 *     create: protectedProcedure.mutation(…),
 *   });
 *   export const appRouter = createTRPCRouter({ post: postRouter });
 *
 * (tRPC 11's router record — a plain `{ … } satisfies TRPCRouterRecord` of
 * procedures — is a router too)
 * serves `GET /trpc/post.byId` (a query) and `POST /trpc/post.create` (a
 * mutation) — the paths tRPC's HTTP link requests, under the conventional
 * `/trpc` mount. Each procedure is a row owned by the router variable, its
 * handler's calls on it; a router mounted under a key in another router is a
 * `trpc-mount` fact, and the project pass below prefixes the mounted router's
 * rows with the keys that lead to it from a root. A procedure built on
 * anything but the plain `publicProcedure`/`procedure` carries that builder
 * as middleware (`protectedProcedure`).
 */

export const TRPC_PREFIX = "/trpc/";
const ROUTER_CALLEE_RE = /^(?:[\w$]+\.)?(?:router|createTRPCRouter|createRouter)$/;
const PROCEDURE_VERBS: Record<string, string> = { query: "GET", mutation: "POST", subscription: "GET" };
const PLAIN_BUILDERS = new Set(["publicProcedure", "procedure", "baseProcedure"]);

/** The file may define tRPC routers: it names tRPC (`@trpc/server`, `./trpc`, `createTRPCRouter`) or builds procedures. */
export function mayDefineTrpc(sourceText: string): boolean {
  return /trpc/i.test(sourceText) || /\b\w*[Pp]rocedure\b/.test(sourceText);
}

const keyOf = (pair: Node): string | null => {
  const k = pair.childForFieldName("key");
  if (!k) return null;
  return k.type === "string" ? stripQuotes(k.text) : k.text;
};

/**
 * `x.input(…).use(…).query(fn)` → the verb, the handler (an inline function, or
 * the name of one handed by reference), the builder the chain starts on, and a
 * named `.input(schema)`.
 */
function procedureOf(value: Node): { verb: string; handler: Node | null; handlerRef: string | null; builder: string; input: string | null; inlineInput: boolean } | null {
  if (value.type !== "call_expression") return null;
  const fn = value.childForFieldName("function");
  if (fn?.type !== "member_expression") return null;
  const verb = fn.childForFieldName("property")?.text ?? "";
  if (!Object.hasOwn(PROCEDURE_VERBS, verb)) return null;
  let root: Node | null = fn.childForFieldName("object");
  let input: string | null = null;
  let inlineInput = false;
  /** The procedure the chain builds on, when it hangs off an instance: `t.procedure`, `t.protectedProcedure`. */
  let member: string | null = null;
  while (root && (root.type === "call_expression" || root.type === "member_expression")) {
    if (root.type === "member_expression") {
      const prop = root.childForFieldName("property")?.text ?? "";
      if (/^(?:procedure|\w+Procedure)$/.test(prop)) member = prop;
    }
    if (root.type === "call_expression") {
      const f = root.childForFieldName("function");
      const arg = root.childForFieldName("arguments")?.namedChildren[0];
      if (f?.type === "member_expression" && f.childForFieldName("property")?.text === "input") {
        if (arg?.type === "identifier") input = arg.text;
        // Only an object schema is a class (zod-schemas.ts); `z.string()` has no fields to flatten.
        else if (arg?.type === "call_expression" && /^\w+\s*\.\s*object\s*\(/.test(arg.text)) inlineInput = true;
      }
    }
    root = root.type === "call_expression" ? root.childForFieldName("function") : root.childForFieldName("object");
  }
  const builder = member ?? (root?.type === "identifier" ? root.text : "");
  const handler = value.childForFieldName("arguments")?.namedChildren[0] ?? null;
  const inline = !!handler && /function|arrow_function/.test(handler.type);
  // `.query(getGarage)`, `.mutation(garages.create)`: the function serving it.
  const handlerRef = handler && (handler.type === "identifier" || handler.type === "member_expression") ? handler.text.replace(/\s+/g, "") : null;
  return { verb, handler: inline ? handler : null, handlerRef, builder, input, inlineInput };
}

/** Collect the procedures and mounts of one router object, recursing into nested routers. */
function collectRouter(obj: Node, owner: string, prefix: string, routes: RouteInfo[], facts: RouteFact[] | undefined): void {
  for (const pair of obj.namedChildren) {
    if (pair.type !== "pair") continue;
    const key = keyOf(pair);
    const value = pair.childForFieldName("value");
    if (!key || !value) continue;
    const proc = procedureOf(value);
    if (proc) {
      // An inline `.input(z.object(…))` is the class zod-schemas.ts names after the procedure.
      const input = proc.input ?? (proc.inlineInput ? `${owner}.${prefix}${key}.input` : null);
      routes.push({
        path: `${TRPC_PREFIX}${prefix}${key}`,
        httpMethod: ownValue(PROCEDURE_VERBS, proc.verb)!,
        kind: "api",
        handler: proc.handlerRef,
        calls: proc.handler ? collectCallNames(proc.handler) : [],
        middleware: proc.builder && !PLAIN_BUILDERS.has(proc.builder) ? [proc.builder] : [],
        line: pair.startPosition.row + 1,
        owner,
        // `.input(createPost)`: the request is the schema's type (a zod schema is a class, zod-schemas.ts).
        ...(input ? { params: [{ name: "input", type: input, binding: "body" as const, inferred: true }] } : {}),
      });
      continue;
    }
    const inner = routerObject(value);
    if (inner) {
      collectRouter(inner, owner, `${prefix}${key}.`, routes, facts);
    } else if (value.type === "object") {
      // tRPC 11: a plain object nests procedures under its key.
      collectRouter(value, owner, `${prefix}${key}.`, routes, facts);
    } else if (value.type === "identifier" || value.type === "member_expression") {
      facts?.push({ kind: "trpc-mount", line: pair.startPosition.row + 1, owner, data: { key: `${prefix}${key}`, router: value.text } });
    }
  }
}

/** The object literal a `router({ … })` call builds, or null. */
function routerObject(node: Node): Node | null {
  if (node.type !== "call_expression") return null;
  const callee = node.childForFieldName("function")?.text ?? "";
  if (!ROUTER_CALLEE_RE.test(callee)) return null;
  const arg = node.childForFieldName("arguments")?.namedChildren[0];
  return arg?.type === "object" ? arg : null;
}

/**
 * A tRPC 11 router record: a plain object (`{ … } satisfies TRPCRouterRecord`)
 * that holds at least one procedure.
 */
function routerRecord(node: Node): Node | null {
  let v: Node | null = node;
  while (v && (v.type === "satisfies_expression" || v.type === "as_expression" || v.type === "parenthesized_expression")) v = v.namedChildren[0] ?? null;
  if (v?.type !== "object") return null;
  return v.namedChildren.some((p) => p.type === "pair" && !!p.childForFieldName("value") && procedureOf(p.childForFieldName("value")!) !== null) ? v : null;
}

/** Per-node visitor: a `const x = router({ … })` declaration, or a router record. */
export function visitTrpcRouter(node: Node, routes: RouteInfo[], facts: RouteFact[] | undefined): void {
  if (node.type !== "variable_declarator") return;
  const value = node.childForFieldName("value");
  const obj = value ? routerObject(value) ?? routerRecord(value) : null;
  const owner = node.childForFieldName("name")?.text;
  if (!obj || !owner) return;
  facts?.push({ kind: "trpc-router", line: node.startPosition.row + 1, owner, data: {} });
  collectRouter(obj, owner, "", routes, facts);
}

interface MountData {
  key: string;
  router: string;
}

/**
 * tRPC sub-routers, served under the keys that mount them. A router mounted
 * nowhere is a root (its procedures keep their own keys); every other one's
 * rows are rewritten to the dotted path each root reaches them by — once per
 * path, so a router mounted twice serves twice. A mount whose router the
 * import graph cannot place joins nothing.
 */
export const trpcRouterResolver: RouteResolver = {
  id: "trpc-routers",
  languages: ["typescript", "javascript"],
  priority: 40,
  resolve(analyses: FileAnalysis[], ctx: ProjectContext): void {
    const routers = new Set<string>();
    const children = new Map<string, Array<{ key: string; child: string }>>();
    for (const a of analyses) {
      for (const f of a.routeFacts ?? []) {
        if (f.kind === "trpc-router" && f.owner) routers.add(`${a.filePath}#${f.owner}`);
      }
    }
    if (routers.size === 0) return;
    for (const a of analyses) {
      for (const f of a.routeFacts ?? []) {
        if (f.kind !== "trpc-mount" || !f.owner) continue;
        const { key, router } = f.data as MountData;
        const name = router.split(".").pop()!;
        const file = router.includes(".") ? null : routers.has(`${a.filePath}#${name}`) ? a.filePath : ctx.importIndex.localFor(a.filePath, name);
        const child = file ? `${file}#${name}` : null;
        if (!child || !routers.has(child)) continue;
        const parent = `${a.filePath}#${f.owner}`;
        (children.get(parent) ?? children.set(parent, []).get(parent)!).push({ key, child });
      }
    }
    // A router handed to an HTTP adapter mounted at a file route (`pages/api/trpc/[trpc].ts`) is served there.
    const endpoints = new Map<string, string>();
    const catchAlls: Array<{ file: FileAnalysis; path: string }> = [];
    for (const a of analyses) {
      for (const f of a.routeFacts ?? []) {
        if (f.kind !== "trpc-endpoint") continue;
        const { base, router, route } = f.data as { base: string; router: string; route: string };
        const file = routers.has(`${a.filePath}#${router}`) ? a.filePath : ctx.importIndex.localFor(a.filePath, router);
        if (!file || !routers.has(`${file}#${router}`)) continue;
        if (!endpoints.has(`${file}#${router}`)) endpoints.set(`${file}#${router}`, base);
        catchAlls.push({ file: a, path: route });
      }
    }
    if (children.size === 0 && endpoints.size === 0) return;
    const mounted = new Set([...children.values()].flat().map((c) => c.child));
    // Every base and dotted prefix a root reaches each router by.
    const prefixes = new Map<string, Array<{ base: string; dotted: string }>>();
    const walk = (router: string, base: string, prefix: string, seen: Set<string>): void => {
      for (const { key, child } of children.get(router) ?? []) {
        if (seen.has(child)) continue;
        const p = `${prefix}${key}.`;
        (prefixes.get(child) ?? prefixes.set(child, []).get(child)!).push({ base, dotted: p });
        walk(child, base, p, new Set([...seen, child]));
      }
    };
    for (const r of routers) {
      if (mounted.has(r)) continue;
      const base = endpoints.get(r);
      if (base) prefixes.set(r, [{ base, dotted: "" }]);
      walk(r, base ?? TRPC_PREFIX, "", new Set([r]));
    }

    for (const a of analyses) {
      if (!a.routes.some((r) => r.owner && prefixes.has(`${a.filePath}#${r.owner}`) && r.path.startsWith(TRPC_PREFIX))) continue;
      const out: RouteInfo[] = [];
      for (const r of a.routes) {
        const ps = r.owner && r.path.startsWith(TRPC_PREFIX) ? prefixes.get(`${a.filePath}#${r.owner}`) : undefined;
        if (!ps) {
          out.push(r);
          continue;
        }
        const own = r.path.slice(TRPC_PREFIX.length);
        for (const p of ps) out.push({ ...r, path: `${p.base}${p.dotted}${own}` });
      }
      a.routes = out;
    }
    // The adapter's own `[trpc]` route stands for the procedures just placed under it.
    for (const { file, path } of catchAlls) file.routes = file.routes.filter((r) => !(r.kind === "api" && !r.owner && r.path === path));
  },
};
