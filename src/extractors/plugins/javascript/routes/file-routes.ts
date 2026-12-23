import type { FileAnalysis, RouteFact, RouteInfo } from "../../../../types/analysis.js";
import { escapeRegex } from "../../shared/path-utils.js";
import { HTTP_VERBS } from "../../../shared/http-verbs.js";
import { lineIndex } from "../../shared/text-scan.js";

/**
 * Routes that a meta-framework derives from where a file sits rather than from
 * a route table in code: Next.js (`pages/`, `app/`), Nuxt (`pages/`), SvelteKit
 * (`src/routes/`) and Expo Router (`app/`). Each convention runs only under its
 * own framework — a `pages/` folder in a React Router or plain Vue app is a
 * folder name, not a router.
 *
 * Per file and path-only (SvelteKit and Expo API routes also read the file's
 * exported HTTP-method handlers). Directory routers configured in a Vite
 * config (`unplugin-vue-router`, `vite-plugin-pages`) are a project-level pass:
 * `file-based.ts`.
 */


function route(path: string, kind: "frontend" | "api", extra: Partial<RouteInfo> = {}): RouteInfo {
  return { path, httpMethod: null, kind, handler: null, calls: [], middleware: [], line: 1, ...extra };
}

/**
 * A route directory (`users/[id]`, `(shop)/cart`, `blog/[[...slug]]`) as the
 * URL it serves. Shared by every convention here, which agree on the brackets:
 *   - `(group)` folders organize files and are not in the URL;
 *   - `@slot` folders (Next.js parallel routes) render into a parent, not a URL;
 *   - a trailing `index` is its parent's path;
 *   - `[[...x]]` / `[...x]` → `*`, `[[x]]` → `:x?`, `[x]` → `:x`.
 */
export function routeFromSegments(dir: string): string {
  const segments = dir
    .split("/")
    .filter((s) => s.length > 0 && !/^\(.*\)$/.test(s) && !s.startsWith("@"));
  if (segments[segments.length - 1] === "index") segments.pop();
  const mapped = segments.map((s) =>
    s
      .replace(/\[\.\.\.\]/g, "*") // Nitro's unnamed catch-all
      .replace(/\[\[\.\.\.(\w+)\]\]/g, "*")
      .replace(/\[\.\.\.(\w+)\]/g, "*")
      .replace(/\[\[(\w+)\]\]/g, ":$1?")
      .replace(/\[(\w+)\]/g, ":$1"),
  );
  return "/" + mapped.join("/");
}

/** The function of that name the file declares at its top level, never one nested in another function. */
function moduleFunction(analysis: FileAnalysis, name: string): FileAnalysis["functions"][number] | undefined {
  return analysis.functions.find((f) => f.name === name && !analysis.functions.some((o) => o !== f && !o.name.startsWith("<") && o.line <= f.line && f.endLine <= o.endLine));
}

/**
 * The exported HTTP-method handlers of a file (`export function GET`, `export const POST = …`), each with the function
 * it runs and its line: `export { listClubs as GET }` runs the file's own `listClubs`. One that is no function of the
 * file (`export const { GET, POST } = handlers`, an imported or re-exported handler) keeps the method's name at the
 * line exporting it, and the linker follows that export.
 */
function exportedMethods(analysis: FileAnalysis): Array<{ method: string; handler: string; line: number }> {
  const methods = new Map<string, { method: string; handler: string; line: number }>();
  for (const fn of analysis.functions) if (HTTP_VERBS.has(fn.name) && !methods.has(fn.name)) methods.set(fn.name, { method: fn.name, handler: fn.name, line: fn.line });
  for (const exp of analysis.exports) {
    if (!HTTP_VERBS.has(exp.name)) continue;
    const own = exp.sourceName && !exp.source ? moduleFunction(analysis, exp.sourceName) : undefined;
    if (own) methods.set(exp.name, { method: exp.name, handler: own.name, line: own.line });
    else if (!methods.has(exp.name)) methods.set(exp.name, { method: exp.name, handler: exp.name, line: exp.line ?? 1 });
  }
  return [...methods.values()];
}

function methodRoutes(path: string, analysis: FileAnalysis): RouteInfo[] {
  return exportedMethods(analysis).map(({ method, handler, line }) => route(path, "api", { httpMethod: method, handler, line }));
}

/**
 * Next.js or Nuxt: the route a page or route-handler file serves, or null.
 * Exported for unit tests.
 */
export function inferFileBasedRoute(relativePath: string, frameworkIds: string[]): RouteInfo | null {
  const isNextjs = frameworkIds.includes("nextjs");
  const isNuxt = frameworkIds.includes("nuxt");
  if (!isNextjs && !isNuxt) return null;
  const normalized = relativePath.replace(/\\/g, "/");

  if (isNuxt) {
    // Nuxt 4 serves pages from `app/` (its default `srcDir`); a Nuxt 3 project often sets `srcDir: "src"`.
    const page = normalized.match(/^(?:app\/|src\/)?pages\/(.+)\.vue$/);
    if (page) return route(routeFromSegments(page[1]!), "frontend");
  }
  if (!isNextjs) return null;

  // pages/ router: every file is a page, `pages/api/**` an API route.
  const pages = normalized.match(/^(?:src\/)?pages\/(.+)\.(?:tsx?|jsx?)$/);
  if (pages) {
    const file = pages[1]!;
    if (/(?:^|\/)_(?:app|document|error)$/.test(file)) return null;
    const path = routeFromSegments(file);
    if (path === "/api") return null;
    return route(path, path.startsWith("/api/") ? "api" : "frontend");
  }

  // app/ router: a folder is a URL segment; `page` renders it, `route` handles requests.
  const app = normalized.match(/^(?:src\/)?app\/(?:(.+)\/)?(page|route)\.(?:tsx?|jsx?)$/);
  // `_private` folders opt a folder and everything below out of routing; an interception
  // segment (`(.)car`, `(..)car`, `(...)car`) renders another route inside this one's layout, not a URL of its own.
  if (app && app[1]?.split("/").some((s) => s.startsWith("_") || /^\((?:\.\.\.|\.\.|\.)\)/.test(s))) return null;
  if (app) return route(routeFromSegments(app[1] ?? ""), app[2] === "page" ? "frontend" : "api");

  return null;
}

/**
 * Next.js routes with the file's handlers read: an App Router `route.ts`
 * serves one `api` route per exported HTTP-method handler (`export async
 * function POST`), as SvelteKit's `+server.ts` does; one exporting none keeps
 * the single method-less row.
 */
export function inferNextRoutes(relativePath: string, analysis: FileAnalysis, frameworkIds: string[], sourceText = ""): RouteInfo[] {
  const r = inferFileBasedRoute(relativePath, frameworkIds);
  if (!r) return [];
  if (r.kind === "api" && /(?:^|\/)route\.(?:tsx?|jsx?)$/.test(relativePath.replace(/\\/g, "/"))) {
    const handlers = methodRoutes(r.path, analysis);
    if (handlers.length > 0) return handlers;
  }
  if (r.kind === "api" && sourceText) return pagesApiRoutes(r, analysis, sourceText);
  return [r];
}

const METHOD_NAMES = "GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS";

/** The method keys of the object literal whose `{` is at `open` (its own keys only, not nested ones'). */
function objectMethodKeys(text: string, open: number): string[] {
  const keys: string[] = [];
  let depth = 0;
  const re = new RegExp(`^(${METHOD_NAMES})\\b\\s*(?=[:,}(])`);
  for (let i = open; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === "{" || ch === "(" || ch === "[") depth++;
    else if (ch === "}" || ch === ")" || ch === "]") {
      if (--depth === 0) break;
    } else if (depth === 1 && /[A-Z]/.test(ch) && !/\w/.test(text[i - 1] ?? " ")) {
      const m = re.exec(text.slice(i, i + 10));
      if (m) keys.push(m[1]!);
    }
  }
  return keys;
}

/**
 * The methods a `pages/api` file declares as a table rather than branching on
 * the request: next-connect's `.get().patch()`, the literal handed to the
 * default export's wrapper (`withMethods({ GET, DELETE })`, `defaultHandler({
 * GET: import(…) })`), or a handler map the function indexes by the request's
 * method (`handlers[req.method]`).
 */
function declaredMethods(sourceText: string): string[] {
  const methods = new Set<string>();
  if (/from\s+['"]next-connect['"]|require\(\s*['"]next-connect['"]/.test(sourceText)) {
    for (const m of sourceText.matchAll(/\.\s*(get|post|put|patch|delete|head|options)\s*\(/g)) methods.add(m[1]!.toUpperCase());
  }
  const wrapped = /\bexport\s+default\s+(?:[\w.$]+\s*\(\s*)+\{/.exec(sourceText);
  if (wrapped) for (const k of objectMethodKeys(sourceText, wrapped.index + wrapped[0].length - 1)) methods.add(k);
  for (const m of sourceText.matchAll(/\b([A-Za-z_$][\w$]*)\s*\[\s*(?:\w+\.)?method(?:\s*\.\s*toUpperCase\s*\(\s*\))?\s*\]/g)) {
    const decl = new RegExp(`\\b(?:const|let|var)\\s+${escapeRegex(m[1]!)}\\b[^=]*=\\s*\\{`).exec(sourceText);
    if (decl) for (const k of objectMethodKeys(sourceText, decl.index + decl[0].length - 1)) methods.add(k);
  }
  return [...methods];
}

/** A file with no default export (a helper under `pages/api/_lib/`, a `_get.ts`) is no endpoint. */
function hasDefaultExport(sourceText: string): boolean {
  return /\bexport\s+default\b|\bexport\s*\{[^}]*\bdefault\b[^}]*\}|\bmodule\.exports\s*=|\bexports\.default\s*=|\bexport\s*\*\s*from/.test(sourceText);
}

/**
 * A `pages/api` route's handler is the default export — through a wrapping
 * middleware call (`export default withAuth(handler)`) — and the methods it
 * serves are the ones it declares (`declaredMethods`) or its body branches on
 * (`switch (method) { case 'GET': …`, `req.method === 'POST'`): one row per
 * method, else the method-less row. A body that only answers a CORS
 * `OPTIONS` preflight and then goes on serves every method; a `=== 'POST'`
 * branch with an `else` serves the others too (a method-less row beside it).
 * A file that exports no default is not an endpoint.
 */
function pagesApiRoutes(r: RouteInfo, analysis: FileAnalysis, sourceText: string): RouteInfo[] {
  if (!hasDefaultExport(sourceText)) return [];
  const exported = /\bexport\s+default\s+(?:async\s+)?(?:function\s+(\w+)|(?:[\w.]+\s*\(\s*)*(\w+)\s*\)*\s*;?\s*$)/m.exec(sourceText);
  const name = exported?.[1] ?? exported?.[2];
  // An anonymous default export (`export default withAuth(async (req, res) => …)`) is the function named `default`.
  const fn = analysis.functions.find((f) => f.name === (name ?? "default"));
  const declared = declaredMethods(sourceText);
  const row = (method: string | null): RouteInfo => ({ ...r, httpMethod: method, handler: fn?.name ?? name ?? null, line: fn?.line ?? 1 });
  if (declared.length > 0) return declared.map(row);
  if (!fn) return [r];
  const body = sourceText.split("\n").slice(fn.line - 1, fn.endLine).join("\n");
  const methods = new Set<string>();
  for (const m of body.matchAll(/\bcase\s+['"`](GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)['"`]\s*:/g)) methods.add(m[1]!);
  const equals = new Set<string>();
  for (const m of body.matchAll(/\bmethod\s*([!=])==?\s*['"`](GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)['"`]/g)) {
    methods.add(m[2]!);
    if (m[1] === "=") equals.add(m[2]!);
  }
  // `if (method === 'OPTIONS') return` is a preflight guard, not what the handler serves.
  if (methods.size === 1 && methods.has("OPTIONS") && equals.has("OPTIONS")) methods.clear();
  if (methods.size === 0) return [{ ...r, handler: fn.name, line: fn.line }];
  const others = equals.size > 0 && equals.size === methods.size && (/\belse\b/.test(body) || continuesPastMethodBranches(body));
  return [...methods, ...(others ? [null] : [])].map(row);
}

/**
 * `if (method === 'POST') { …; return }` with no `else`: what follows the last such branch serves the other
 * methods — unless it only refuses them (`405`, an `Allow` header, a 4xx status).
 */
function continuesPastMethodBranches(body: string): boolean {
  let end = -1;
  for (const m of body.matchAll(/\bif\s*\([^)]*\bmethod\s*===?\s*['"`][A-Z]+['"`][^)]*\)\s*\{/g)) {
    let depth = 1;
    let i = m.index + m[0].length;
    for (; i < body.length && depth > 0; i++) {
      if (body[i] === "{") depth++;
      else if (body[i] === "}") depth--;
    }
    end = Math.max(end, i);
  }
  if (end < 0) return false;
  const after = body.slice(end).replace(/\}\s*$/, "").trim();
  if (after === "" || after.startsWith("else")) return false;
  return !/\b405\b|\bAllow\b|not allowed|\.status\(\s*4\d\d\s*\)|\bsendStatus\(\s*4\d\d/i.test(after);
}

/**
 * A tRPC router mounted at a file route — `pages/api/trpc/[trpc].ts` with
 * `createNextApiHandler({ router: appRouter })`, an App Router `route.ts` with
 * `fetchRequestHandler({ endpoint: '/api/trpc', router: appRouter, … })` — is
 * served under that route's path. The `trpc-endpoint` fact names the router
 * and the base; the tRPC resolver rewrites the router's rows to it.
 */
export function inferTrpcEndpointFacts(relativePath: string, sourceText: string, frameworkIds: string[]): RouteFact[] {
  if (!/\b(?:createNextApiHandler|fetchRequestHandler|createHTTPHandler|createOpenApiNextHandler)\s*\(/.test(sourceText)) return [];
  const r = inferFileBasedRoute(relativePath, frameworkIds);
  if (!r || r.kind !== "api") return [];
  const router = /\brouter\s*:\s*([A-Za-z_$][\w$]*)/.exec(sourceText)?.[1] ?? (/[{,]\s*router\s*[,}]/.test(sourceText) ? "router" : null);
  if (!router) return [];
  const endpoint = /\bendpoint\s*:\s*['"`](\/[^'"`]*)['"`]/.exec(sourceText)?.[1];
  const dynamic = /^(.*)\/(?::\w+\??|\*)$/.exec(r.path);
  const base = endpoint ?? (dynamic ? dynamic[1]! : null);
  if (!base) return [];
  return [{ kind: "trpc-endpoint", line: 1, data: { base: `${base.replace(/(?<!\/)\/+$/, "")}/`, router, route: r.path } }];
}

/**
 * Nuxt's Nitro server under `server/`: a file in `server/api/` serves `/api/<path>`,
 * one in `server/routes/` serves `/<path>`, each only with a default export (the
 * event handler). A method suffix — `[id].put.ts`, `index.get.ts` — fixes the
 * method; a file without one answers every method. The handler is usually an
 * anonymous `defineEventHandler(…)`, so the route carries the calls the file
 * makes from that export on (its wrapper aside).
 */
export function inferNuxtServerRoutes(relativePath: string, analysis: FileAnalysis, frameworkIds: string[], sourceText = ""): RouteInfo[] {
  if (!frameworkIds.includes("nuxt") || !sourceText) return [];
  const m = relativePath.replace(/\\/g, "/").match(/^(?:src\/)?server\/(api|routes)\/(.+)\.(?:[cm]?[tj]s)$/);
  if (!m || !hasDefaultExport(sourceText)) return [];
  // `hello.dev.ts` / `hello.prod.ts` serve `/hello` in one environment: the environment is no part of the path.
  const named = m[2]!.replace(/\.(?:dev|prod|prerender)$/i, "");
  const suffix = /^(.*)\.(get|post|put|patch|delete|head|options)$/i.exec(named);
  const file = suffix ? suffix[1]! : named;
  const path = routeFromSegments(m[1] === "api" ? `api/${file}` : file);
  const line = analysis.exports.find((e) => e.name === "default" || e.kind === "default")?.line ?? 1;
  const wrappers = /^(?:define(?:Cached|Lazy)?EventHandler|eventHandler|defineWebSocketHandler|defineCachedEventHandler)$/;
  // An anonymous `export default defineEventHandler(async (event) => …)` is the function `default`, which holds
  // the handler's calls; what the file runs from the export on stays in `<setup>`.
  const handlerFn = analysis.functions.find((f) => f.name === "default");
  const calls = [...(analysis.functions.find((f) => f.name === "<setup>")?.calls ?? []).filter((c) => c.line >= line), ...(handlerFn?.calls ?? [])].filter((c) => !wrappers.test(c.name));
  // A handler that forwards (h3's `proxyRequest`/`sendProxy`) is a proxy to another service, not a route this one
  // serves: a catch-all `server/api/[...].ts` would otherwise take every call the backend's routes did not.
  if (calls.some((c) => /^(?:proxyRequest|sendProxy)$/.test(c.name))) return [];
  // A WebSocket handler is upgraded from a GET.
  const socket = !suffix && /\bdefineWebSocketHandler\s*\(/.test(sourceText);
  return [route(path, "api", { httpMethod: suffix ? suffix[2]!.toUpperCase() : socket ? "GET" : null, handler: handlerFn ? "default" : null, calls, line })];
}

/**
 * SvelteKit under `src/routes/`: `+page.svelte` is a page; `+server.ts` is an
 * endpoint with one `api` route per exported HTTP-method handler.
 */
export function inferSvelteKitRoutes(relativePath: string, analysis: FileAnalysis, frameworkIds: string[], sourceText = ""): RouteInfo[] {
  if (!frameworkIds.includes("sveltekit")) return [];
  const normalized = relativePath.replace(/\\/g, "/");

  const page = normalized.match(/^(?:src\/)?routes\/(.*)\+page\.svelte$/);
  if (page) return [route(routeFromSegments(page[1]!), "frontend", { componentPath: null })];

  const server = normalized.match(/^(?:src\/)?routes\/(.*)\+server\.(?:tsx?|jsx?)$/);
  if (server) return methodRoutes(routeFromSegments(server[1]!), analysis);

  const actions = normalized.match(/^(?:src\/)?routes\/(.*)\+page\.server\.(?:tsx?|jsx?)$/);
  if (actions && sourceText) return svelteActionRoutes(routeFromSegments(actions[1]!), analysis, sourceText);

  return [];
}

/**
 * Astro under `src/pages/`: a `.astro` file is a page at its path (`[id]`, `[...slug]` as elsewhere); a
 * `.ts`/`.js` endpoint serves one `api` route per exported HTTP-method handler. A file or folder whose
 * name starts with `_` is no route.
 */
export function inferAstroRoutes(relativePath: string, analysis: FileAnalysis, frameworkIds: string[], rawSource = ""): RouteInfo[] {
  if (!frameworkIds.includes("astro")) return [];
  const normalized = relativePath.replace(/\\/g, "/");
  const m = /^(?:.*\/)?src\/pages\/(.+)\.(astro|[cm]?[tj]s)$/.exec(normalized);
  if (!m || m[1]!.split("/").some((s) => s.startsWith("_"))) return [];
  const path = routeFromSegments(m[1]!);
  if (m[2] === "astro") return [route(path, "frontend", { componentPath: null, ...astroRedirects(rawSource) })];
  // An endpoint's file extension is not part of its URL (`feed.json.ts` serves `/feed.json`).
  return methodRoutes(path, analysis);
}

/**
 * `return Astro.redirect("/login")` in a page's frontmatter: a page with no markup of its own is only that
 * redirect (`redirectTo`, wiring rather than a screen); a page with markup redirects some requests (a guard) and
 * leads on to the target (`leadsTo`, followed as a server redirect). A computed target says nothing.
 */
function astroRedirects(source: string): Pick<RouteInfo, "redirectTo" | "leadsTo"> {
  if (!source.includes("Astro.redirect")) return {};
  const parts = source.split(/^---\s*$/m);
  const frontmatter = parts.length >= 3 ? parts[1]! : "";
  const markup = parts.length >= 3 ? parts.slice(2).join("---") : "";
  const targets = [...new Set([...frontmatter.matchAll(/\bAstro\.redirect\(\s*(['"`])(\/[^'"`$]*)\1/g)].map((m) => m[2]!))];
  if (targets.length === 0) return {};
  if (targets.length === 1 && markup.trim() === "") return { redirectTo: targets[0]! };
  return { leadsTo: targets.map((path) => ({ path, on: "redirect", redirect: true as const })) };
}

/**
 * The entries of the object literal whose `{` is at `open`: each key with the
 * line its value starts and ends on, strings and comments skipped.
 */
function objectEntries(text: string, open: number): Array<{ key: string; from: number; to: number }> {
  const out: Array<{ key: string; from: number; to: number }> = [];
  const lineAt = lineIndex(text);
  let depth = 0;
  let start = open + 1;
  const flush = (end: number) => {
    const m = /^\s*(?:async\s+)?(?:(['"])(.+?)\1|([A-Za-z_$][\w$]*))\s*(?=[:(,]|$)/.exec(text.slice(start, end));
    if (m) out.push({ key: m[2] ?? m[3]!, from: lineAt(start + m[0].length), to: lineAt(end) });
  };
  for (let i = open; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '"' || ch === "'" || ch === "`") {
      for (i++; i < text.length && text[i] !== ch; i++) if (text[i] === "\\") i++;
    } else if (ch === "/" && text[i + 1] === "/") i = text.indexOf("\n", i) < 0 ? text.length : text.indexOf("\n", i);
    else if (ch === "/" && text[i + 1] === "*") i = text.indexOf("*/", i) < 0 ? text.length : text.indexOf("*/", i) + 1;
    else if (ch === "{" || ch === "(" || ch === "[") depth++;
    else if (ch === "}" || ch === ")" || ch === "]") {
      if (--depth === 0) {
        flush(i);
        break;
      }
    } else if (ch === "," && depth === 1) {
      flush(i);
      start = i + 1;
    }
  }
  return out;
}

/**
 * SvelteKit form actions: `export const actions = { rename, remove: async … }`
 * in a `+page.server.ts` is one POST route per action, at the page's path with
 * the action's name after `?/` (`POST /clubs?/rename`); `default` is the page's
 * own path. A form's `action="?/rename"` posts to it. The calls of an inline
 * action are the file's `<setup>` calls on its lines; a referenced function
 * (`{ rename }`) is the handler.
 */
function svelteActionRoutes(path: string, analysis: FileAnalysis, sourceText: string): RouteInfo[] {
  const decl = /\bexport\s+const\s+actions\b[^=\n]*=\s*\{/.exec(sourceText);
  if (!decl) return [];
  const setup = analysis.functions.find((f) => f.name === "<setup>")?.calls ?? [];
  return objectEntries(sourceText, decl.index + decl[0].length - 1).map(({ key, from, to }) => {
    const fn = analysis.functions.find((f) => f.name === `actions.${key}` || f.name === key);
    return route(key === "default" ? path : `${path}?/${key}`, "api", {
      httpMethod: "POST",
      handler: fn?.name ?? null,
      calls: fn ? [] : setup.filter((c) => c.line >= from && c.line <= to),
      line: fn?.line ?? from,
    });
  });
}

/**
 * Expo Router under `app/` (or `src/app/`): every component file is a screen at
 * its path — `(group)` folders and `index` dropped, brackets as in Next.js.
 * `_layout` files wrap a folder's screens and `+not-found` / `+html` are
 * special files, so none is a route. `name+api.ts` is an API route serving
 * `/name`, one per exported HTTP-method handler.
 *
 * Not applied in a Next.js project, whose `app/` means its own router.
 */
export function inferExpoRouterRoutes(relativePath: string, analysis: FileAnalysis, frameworkIds: string[]): RouteInfo[] {
  if (!frameworkIds.includes("expo-router") || frameworkIds.includes("nextjs")) return [];
  const normalized = relativePath.replace(/\\/g, "/");
  const m = normalized.match(/^(?:src\/)?app\/(.+)\.(?:tsx?|jsx?)$/);
  if (!m) return [];
  const file = m[1]!;
  const base = file.slice(file.lastIndexOf("/") + 1);

  const api = file.match(/^(.*)\+api$/);
  if (api) return methodRoutes(routeFromSegments(api[1]!), analysis);
  if (base.startsWith("_") || base.startsWith("+")) return [];
  return [route(routeFromSegments(file), "frontend", { componentPath: null })];
}

/** A flat-routes file name split at its unescaped dots: `concerts.$city`, `sitemap[.]xml`. */
function flatSegments(name: string): Array<{ text: string; literal: boolean }> {
  const out: Array<{ text: string; literal: boolean }> = [];
  let cur = "";
  let escaped = false;
  let anyEscape = false;
  for (const ch of name) {
    if (ch === "[" && !escaped) {
      escaped = true;
      anyEscape = true;
    } else if (ch === "]" && escaped) escaped = false;
    else if (ch === "." && !escaped) {
      out.push({ text: cur, literal: anyEscape });
      cur = "";
      anyEscape = false;
    } else cur += ch;
  }
  out.push({ text: cur, literal: anyEscape });
  return out;
}

/**
 * The URL a flat-routes module serves (Remix v2, React Router 7's
 * `flatRoutes()`): dots are slashes, `_index` is its parent's index, a
 * `_name` segment is a pathless layout, a trailing `_` leaves its layout but
 * not the path, `$id` is `:id`, `($lang)` is `:lang?`, a lone `$` the splat,
 * `[.]` escapes. Exported for unit tests.
 */
export function flatRoutePath(name: string): string {
  const parts: string[] = [];
  for (const { text, literal } of flatSegments(name)) {
    if (literal) {
      parts.push(text);
      continue;
    }
    if (text === "_index" || text === "index") continue;
    if (text.startsWith("_")) continue;
    const s = text.endsWith("_") ? text.slice(0, -1) : text;
    if (s === "$") parts.push("*");
    else if (/^\(\$(\w+)\)$/.test(s)) parts.push(`:${s.slice(2, -1)}?`);
    else if (/^\((\w[\w-]*)\)$/.test(s)) parts.push(`${s.slice(1, -1)}?`);
    else if (s.startsWith("$")) parts.push(`:${s.slice(1)}`);
    else if (s) parts.push(s);
  }
  return "/" + parts.join("/");
}

/**
 * Remix v2 flat routes under `app/routes/` (and React Router 7 framework
 * mode when its `app/routes.ts` delegates to `flatRoutes()`): a module with a
 * default export is a page; one without is a resource route — its `loader`
 * serves GET, its `action` the other methods (as POST). A folder holds a
 * route in its `route.tsx`; any other file in a folder is a module, not a route.
 */
export function inferFlatRoutes(relativePath: string, analysis: FileAnalysis, frameworkIds: string[], opts: { flatRoutes?: boolean } = {}): RouteInfo[] {
  const applies = frameworkIds.includes("remix") || (frameworkIds.includes("react-router-framework") && opts.flatRoutes === true);
  if (!applies) return [];
  const normalized = relativePath.replace(/\\/g, "/");
  // `app/` by default; React Router's `appDirectory` is often `src/`.
  const m = normalized.match(/^(?:app|src)\/routes\/(.+)\.(?:tsx?|jsx?|mdx?)$/);
  if (!m) return [];
  let name = m[1]!;
  if (name.includes("/")) {
    const folder = name.match(/^([^/]+)\/route$/);
    if (!folder) return [];
    name = folder[1]!;
  }
  // A pathless layout (`_auth`) wraps its children and has no URL of its own.
  const last = flatSegments(name).at(-1)!;
  if (!last.literal && last.text.startsWith("_") && last.text !== "_index") return [];
  const path = flatRoutePath(name);
  const exported = (n: string) => analysis.exports.some((e) => e.name === n) || analysis.functions.some((f) => f.name === n && f.isExported !== false);
  const hasDefault = analysis.exports.some((e) => e.kind === "default" || e.name === "default");
  if (hasDefault) return [route(path, "frontend", { componentPath: null })];
  const line = (n: string) => analysis.functions.find((f) => f.name === n)?.line ?? 1;
  return [
    ...(exported("loader") ? [route(path, "api", { httpMethod: "GET", handler: "loader", line: line("loader") })] : []),
    ...(exported("action") ? [route(path, "api", { httpMethod: "POST", handler: "action", line: line("action") })] : []),
  ];
}

/** A string literal at `i` (after whitespace): its value and where it ends, or null. */
function stringAt(text: string, i: number): { value: string; end: number } | null {
  const m = /^\s*(["'`])((?:\\.|(?!\1)[^\\])*)\1/.exec(text.slice(i));
  return m ? { value: m[2]!, end: i + m[0].length } : null;
}

/**
 * React Router 7 framework mode's route config (`app/routes.ts`): `route(path,
 * file, children?)`, `index(file)`, `layout(file, children)` and `...prefix(path,
 * children)`, nested — each a page route at the call's line, its module as
 * the component. `flatRoutes()` there says the folder convention applies too
 * (`inferFlatRoutes`). Read off the text: the config is one literal array.
 */
export function inferReactRouterConfig(relativePath: string, sourceText: string, frameworkIds: string[]): { routes: RouteInfo[]; flatRoutes: boolean } {
  const none = { routes: [], flatRoutes: false };
  if (!frameworkIds.includes("react-router-framework")) return none;
  if (!/^(?:app|src)\/routes\.(?:ts|js|mts|mjs)$/.test(relativePath.replace(/\\/g, "/"))) return none;
  const flatRoutes = /\bflatRoutes\s*\(/.test(sourceText);
  const lineAt = lineIndex(sourceText);
  const join = (base: string, p: string) => (p.startsWith("/") ? p : `${base.replace(/\/$/, "")}/${p}`).replace(/\/+/g, "/") || "/";
  const routes: RouteInfo[] = [];

  /** Parse the array whose `[` is at `open` under `base`; returns the index after its `]`. */
  const parseList = (open: number, base: string): number => {
    let i = open + 1;
    while (i < sourceText.length) {
      const rest = sourceText.slice(i);
      const ws = /^[\s,]*(?:\/\/[^\n]*\n[\s,]*|\/\*[\s\S]*?\*\/[\s,]*)*/.exec(rest)![0].length;
      i += ws;
      if (sourceText[i] === "]") return i + 1;
      const call = /^(?:\.\.\.\s*)?(?:await\s+)?(route|index|layout|prefix|flatRoutes)\s*\(/.exec(sourceText.slice(i));
      if (!call) {
        // Something else (a spread of a variable, a comment): skip one balanced item.
        let depth = 0;
        for (; i < sourceText.length; i++) {
          const ch = sourceText[i];
          if (ch === "(" || ch === "[" || ch === "{") depth++;
          else if (ch === ")" || ch === "]" || ch === "}") {
            if (depth === 0) break;
            depth--;
          } else if (ch === "," && depth === 0) break;
        }
        if (sourceText[i] === "]") return i + 1;
        i++;
        continue;
      }
      const kind = call[1]!;
      const at = i;
      let j = i + call[0].length;
      const args: Array<{ value: string } | { list: number }> = [];
      // Read the call's arguments: strings, arrays (children), objects (options, skipped).
      for (;;) {
        const s = stringAt(sourceText, j);
        if (s) {
          args.push({ value: s.value });
          j = s.end;
        } else {
          const k = j + /^\s*/.exec(sourceText.slice(j))![0].length;
          const ch = sourceText[k];
          if (ch === "[") {
            args.push({ list: k });
            j = k;
            break;
          } else if (ch === "{") {
            let depth = 0;
            let q = k;
            for (; q < sourceText.length; q++) {
              if (sourceText[q] === "{") depth++;
              else if (sourceText[q] === "}" && --depth === 0) break;
            }
            j = q + 1;
          } else if (ch === ")") {
            j = k + 1;
            break;
          } else if (ch === ",") j = k + 1;
          else {
            j = k + 1;
            if (k >= sourceText.length) break;
          }
        }
        const k = j + /^\s*,?\s*/.exec(sourceText.slice(j))![0].length;
        if (sourceText[k] === ")") {
          j = k + 1;
          break;
        }
        j = k;
      }
      const strs = args.filter((a): a is { value: string } => "value" in a).map((a) => a.value);
      const list = args.find((a): a is { list: number } => "list" in a);
      const page = (path: string, file: string | undefined) => {
        if (file) routes.push(route(path, "frontend", { componentPath: `./${file.replace(/^\.\//, "")}`, line: lineAt(at) }));
      };
      let childBase = base;
      if (kind === "route") {
        childBase = join(base, strs[0] ?? "");
        page(childBase, strs[1]);
      } else if (kind === "index") page(base, strs[0]);
      else if (kind === "layout") page(base, undefined);
      else if (kind === "prefix") childBase = join(base, strs[0] ?? "");
      i = list ? parseList(list.list, childBase) : j;
      // Close the call around the children.
      const close = /^\s*\)/.exec(sourceText.slice(i));
      if (list && close) i += close[0].length;
    }
    return i;
  };

  const start = sourceText.search(/export\s+default\s*\[/);
  if (start < 0) return { routes, flatRoutes };
  parseList(sourceText.indexOf("[", start), "/");
  return { routes, flatRoutes };
}
