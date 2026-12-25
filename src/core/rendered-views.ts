import type { FileAnalysis, RouteInfo, ScreenInfo, SymbolLink } from "../types/analysis.js";
import { pluginFor } from "../extractors/registry.js";
import { routeHandlers, type HandlerRef } from "./route-handlers.js";

/**
 * Server-rendered pages: a route handler that renders a template by name
 * makes that template's screen the page the route serves —
 *
 *   #[get("/clubs/overview")]
 *   fn clubs_overview() -> Html<String> { render_page("admin/clubs", data) }   // → templates/admin/clubs.hbs
 *   return render_template("league/table.html", rows=rows)                     // → templates/league/table.html
 *   return "garage/list";                                                      // → WEB-INF/views/garage/list.jsp
 *
 * A literal counts when it is the first string argument of a call whose name
 * says it renders (`render`, `template`, `view`, `html`, `page`), the value of
 * a field or key so named (`"page_content": "admin/login"`, `template_name =
 * "x.html"`), or a returned string — and only when it names exactly one
 * template screen by path suffix (`resolveViewBySuffix`'s rule: compound
 * extensions such as `.html.erb` are never part of the name). The handler is
 * the function the route's synthetic symbol links to (else the function at the
 * route's line), and the functions it calls two deep: a helper that renders
 * for several handlers is common, and the nearest render wins.
 *
 * Sets `ScreenInfo.routePath` where the screen had none and records the route
 * in `ScreenInfo.renderedBy`, which the data-flow pass reads: the page shows
 * what its route loaded. Returns how many routes now render a screen.
 */
export function linkRenderedViews(
  routes: ReadonlyArray<RouteInfo & { filePath: string }>,
  analyses: readonly FileAnalysis[],
  screens: ScreenInfo[],
  symbolLinks: readonly SymbolLink[],
  sourceOf: (file: string) => string | undefined,
): number {
  const byPath = new Map(analyses.map((a) => [a.filePath, a]));
  const pages = screens.filter((s) => byPath.has(s.filePath));
  if (pages.length === 0) return 0;

  const handlers = routeHandlers(analyses, symbolLinks);

  const viewsCache = new Map<string, string[]>();
  const viewsIn = (file: string, span: { line: number; endLine: number }): string[] => {
    const key = `${file}\0${span.line}`;
    const hit = viewsCache.get(key);
    if (hit) return hit;
    const whole = sourceOf(file) ?? "";
    const text = whole.split("\n").slice(span.line - 1, span.endLine).join("\n");
    const out = text ? [...viewLiterals(text), ...viewConstants(text, whole)] : [];
    viewsCache.set(key, out);
    return out;
  };

  const resolveCache = new Map<string, ScreenInfo | null>();
  const resolve = (view: string, from: FileAnalysis): ScreenInfo | null => {
    // The handler's file is part of the key: a framework spells a view relative to its controller.
    const key = `${view}\0${from.projectId ?? ""}\0${from.language}\0${from.filePath}`;
    if (resolveCache.has(key)) return resolveCache.get(key)!;
    const suffixRe = (rel: string, exact: boolean): RegExp => {
      const escaped = rel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return exact || /\.\w+$/.test(rel) ? new RegExp(`(^|/)${escaped}$`) : new RegExp(`(^|/)${escaped}(\\.\\w+)+$`);
    };
    // The framework's own spelling of the name, when the handler's plugin has one: its file is a
    // template whatever its language. Else (or when it names none), a template is another
    // language's file — the handler's own sources are code.
    const spelled = (pluginFor(from.language)?.templatePaths?.(view, from.filePath) ?? []).map((p) => suffixRe(p, true));
    let hits = pages.filter((s) => spelled.some((re) => re.test(s.filePath)));
    if (hits.length === 0) {
      const re = suffixRe(view.replace(/\\/g, "/").replace(/^\.?\/+/, ""), false);
      hits = pages.filter((s) => re.test(s.filePath) && byPath.get(s.filePath)!.language !== from.language);
    }
    if (hits.length > 1) {
      const same = hits.filter((s) => byPath.get(s.filePath)!.projectId === from.projectId);
      if (same.length > 0) hits = same;
    }
    const files = new Set(hits.map((s) => s.filePath));
    const out = files.size === 1 ? hits[0]! : null;
    resolveCache.set(key, out);
    return out;
  };

  let linked = 0;
  for (const route of routes) {
    // A page is what a GET serves: a POST that renders does so to re-show a form or an error.
    if (route.kind !== "api" || (route.httpMethod && route.httpMethod !== "GET")) continue;
    if (!byPath.has(route.filePath)) continue;
    let frontier = handlers.handlersOf(route);
    const seen = new Set<string>();
    let screen: ScreenInfo | null = null;
    // A handler written inline (`app.get("/clubs", (req, res) => res.render("clubs"))`) is no function of its own:
    // its lines are the route's, and the function enclosing them (the file's setup) would show every route's render.
    if (route.handlerEndLine && route.handlerEndLine >= route.line) {
      const owner = byPath.get(route.filePath)!;
      const found = new Set<ScreenInfo>();
      for (const v of viewsIn(route.filePath, { line: route.line, endLine: route.handlerEndLine })) {
        const s = resolve(v, owner);
        if (s) found.add(s);
      }
      if (found.size === 1) screen = [...found][0]!;
      if (found.size > 0) frontier = [];
    }
    for (let depth = 0; depth < 3 && frontier.length > 0 && !screen; depth++) {
      const found = new Set<ScreenInfo>();
      const next: HandlerRef[] = [];
      for (const ref of frontier) {
        const { file, symbol } = ref;
        const k = `${file}\0${symbol}\0${ref.line ?? ""}`;
        if (seen.has(k)) continue;
        seen.add(k);
        const span = handlers.spanOf(ref);
        const from = byPath.get(file);
        if (!span || !from) continue;
        for (const v of viewsIn(file, span)) {
          const s = resolve(v, from);
          if (s) found.add(s);
        }
        next.push(...handlers.calleesOf(ref));
      }
      // One page per route: a handler that renders several (an error page beside the normal one) names none.
      if (found.size === 1) screen = [...found][0]!;
      else if (found.size > 1) break;
      frontier = next;
    }
    if (!screen) continue;
    const by = { filePath: route.filePath, method: route.httpMethod ?? null, path: route.path, line: route.line };
    const list = (screen.renderedBy ??= []);
    if (list.some((r) => r.filePath === by.filePath && r.method === by.method && r.path === by.path)) continue;
    list.push(by);
    if (!screen.routePath) screen.routePath = route.path;
    linked++;
  }
  return linked;
}

const NAME = String.raw`["'\x60]([^"'\x60\s{}$<>]+)["'\x60]`;
/** The first string argument of a call named for rendering: `render_template("x")`, `Page::new("a/b", …)`, `c.HTML(200, "x.tmpl")`. */
const RENDER_CALL = new RegExp(String.raw`[\w.:$]*(?:render|template|view|html|page)[\w$]*(?:::new)?\s*!?\s*\(\s*(?:[^()"'\x60;]{0,80}?,\s*)?${NAME}`, "gi");
/** A field, key or keyword argument named for the view: `"page_content": "admin/login"`, `template_name = "x.html"`, `view: 'x'`. */
const VIEW_FIELD = new RegExp(String.raw`["']?\w*(?:template|view|page)\w*["']?\s*(?::|=>?|=)\s*${NAME}`, "gi");
/** A render call handed the view as a symbol: Phoenix `render(conn, :show)`, Rails `render :edit`. */
const RENDER_ATOM = /[\w.:$]*render[\w$]*\s*!?\s*\(?\s*(?:[\w@.]+\s*,\s*)?:(\w+)\b(?!\s*[:=])/g;
/** A handler returning the view's name (Spring MVC, Struts, Grails). */
const RETURN_NAME = new RegExp(String.raw`\breturn\s+${NAME}`, "g");

/** A render call handed a name (`ctx.HTML(http.StatusOK, tplClubSettings)`), not a literal. */
const RENDER_CALL_NAME = /[\w.:$]*(?:render|template|view|html|page)[\w$]*\s*!?\s*\(\s*(?:[^()"'\x60;,]{0,80},\s*)?([A-Za-z_][\w$]*)\s*[,)]/gi;

/** A handler returning the view's name through a constant: `return VIEWS_CLUB_FORM;` (Spring MVC). */
const RETURN_CONSTANT = /\breturn\s+([A-Z][A-Z0-9_]*)\s*(?:;|$)/gm;

/**
 * The template names a function body hands a render call, or returns, through a
 * constant of its file: `tplClubSettings templates.TplName = "club/settings"` (Go),
 * `const VIEW = 'club/settings'`, `static final String VIEWS_CLUB_FORM = "clubs/form"; … return VIEWS_CLUB_FORM;`.
 */
export function viewConstants(body: string, file: string): string[] {
  const out = new Set<string>();
  RENDER_CALL_NAME.lastIndex = 0;
  RETURN_CONSTANT.lastIndex = 0;
  for (const m of [...body.matchAll(RENDER_CALL_NAME), ...body.matchAll(RETURN_CONSTANT)]) {
    const name = m[1]!;
    const decl = new RegExp(String.raw`(?:^|[\s(,])${name}\b[^=\n;(]*=\s*["'\x60]([^"'\x60\s{}$<>]+)["'\x60]`, "m").exec(file);
    if (decl) out.add(decl[1]!);
  }
  return [...out];
}

/** The template names a function body states, by the three shapes above. */
export function viewLiterals(text: string): string[] {
  const out = new Set<string>();
  for (const re of [RENDER_CALL, VIEW_FIELD, RETURN_NAME, RENDER_ATOM]) {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) {
      const v = m[1]!;
      // A URL or a bare word with no letters is not a view name.
      if (/^(?:https?:|\/\/)/.test(v) || !/[A-Za-z0-9]/.test(v)) continue;
      out.add(v);
    }
  }
  return [...out];
}
