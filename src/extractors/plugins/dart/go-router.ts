import type { FileAnalysis, RouteFact, RouteInfo } from "../../../types/analysis.js";
import type { ProjectContext } from "../../../types/project.js";
import type { RouteResolver } from "../../route-resolvers/base.js";
import { ownValue } from "../../shared/own-value.js";

/**
 * GoRouter routes. `GoRoute(path: '/home', …)` is a screen at a literal path;
 * the common form names a constant of the screen instead —
 *
 *   GoRoute(                                    // router.dart
 *     path: MobileHomeScreen.routeName,
 *     pageBuilder: (c, s) => MaterialExtendedPage(child: const MobileHomeScreen()),
 *   )
 *   static const routeName = '/home';           // mobile_home_screen.dart
 *
 * Per file the plugin records each such route as a fact (the class, the
 * field and the widget it builds); this pass reads the field's value off the
 * class the name resolves to and adds the route.
 */
export const GO_ROUTE_FACT = "dart:go-route";

/** A `GoRouter(initialLocation: '/x', …)` whose route of that path is not in its own file: {@link goRouterResolver} looks for it across the project. */
export const GO_INITIAL_FACT = "dart:go-initial";
/** A nested GoRoute's full path (`/league` + `table` = `/league/table`), keyed by the line it opens on. */
export const GO_COMPOSED_FACT = "dart:go-composed";

/** An auto_route top-level `AutoRoute(page: XRoute.page, initial: true)`: the page it is generated for opens the app. */
export const AUTO_INITIAL_FACT = "dart:auto-initial";

/** An auto_route route class names its page: `AlbumRoute` is generated for `AlbumPage` (the `replaceInRouteName: 'Page,Route'` convention). Any other target is the screen itself. */
export const screenOfTarget = (target: string): string => (/^[A-Z]\w+Route$/.test(target) ? target.replace(/Route$/, "Page") : target);

interface GoRouteFact {
  cls: string;
  field: string;
  widget: string | null;
  shell?: RouteInfo["shell"];
}

const PATH_RE = /\bpath\s*:\s*(?:'([^']*)'|"([^"]*)"|([A-Z]\w*)\.(\w+))/;

/** The text of the call opening at `open` on line `i`, up to its closing paren (`max` lines at most). */
function callText(lines: string[], i: number, open: number, max = 30): string {
  let depth = 0;
  let out = "";
  for (let k = i; k < Math.min(lines.length, i + max); k++) {
    const line = k === i ? lines[k]!.slice(open) : lines[k]!;
    for (let c = 0; c < line.length; c++) {
      const ch = line[c]!;
      if (ch === "(") depth++;
      else if (ch === ")" && --depth === 0) return out + line.slice(0, c + 1);
    }
    out += line + "\n";
  }
  return out;
}

/**
 * The widget a route builds: the page's `child:`, else what its builder returns.
 * A child held in a variable names no widget — the page wrapper around it is not the screen.
 */
function widgetOf(text: string): string | null {
  const child = /\bchild\s*:\s*(?:const\s+)?([A-Za-z_]\w*)\s*[(,)\n]/.exec(text);
  if (child) return /^[A-Z]/.test(child[1]!) ? child[1]! : null;
  return /(?:=>|\breturn)\s*(?:const\s+)?([A-Z]\w*)\s*\(/.exec(text)?.[1] ?? null;
}

/**
 * The GoRoutes a file declares: literal paths as routes, constant paths as
 * facts for {@link goRouterResolver}. A nested route's own `routes: [...]` come
 * on later lines and are read there.
 */
export function goRoutes(lines: string[], facts: RouteFact[] | undefined): RouteInfo[] {
  const routes: RouteInfo[] = [];
  const shells = shellsByLine(lines);
  const all = lines.join("\n");
  const lineStart: number[] = [];
  for (let i = 0, at = 0; i < lines.length; at += lines[i]!.length + 1, i++) lineStart.push(at);
  /** Every GoRoute's span in `all` and its literal path, to compose a child's path with its parents'. */
  const spans: { start: number; end: number; line: number; path: string | null; route?: RouteInfo }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^\s*\/\//.test(line)) continue;
    for (const m of line.matchAll(/\bGoRoute\s*\(/g)) {
      const text = callText(lines, i, m.index!, lines.length);
      // Only this route's own arguments: a child route's `path:` sits inside its `routes: [`.
      const own = text.split(/\broutes\s*:\s*\[/)[0]!;
      const path = PATH_RE.exec(own);
      const start = lineStart[i]! + m.index!;
      const span: (typeof spans)[number] = { start, end: start + text.length, line: i + 1, path: path && !path[3] ? (path[1] ?? path[2]!) : null };
      spans.push(span);
      if (!path) continue;
      const widget = widgetOf(own);
      const shell = shells.get(i);
      if (path[3]) {
        facts?.push({ kind: GO_ROUTE_FACT, line: i + 1, data: { cls: path[3], field: path[4]!, widget, ...(shell ? { shell } : {}) } satisfies GoRouteFact });
        continue;
      }
      const route: RouteInfo = { path: path[1] ?? path[2]!, httpMethod: null, kind: "frontend", handler: widget, ...(widget ? { componentPath: widget } : {}), ...(shell ? { shell } : {}), calls: [], middleware: [], line: i + 1 };
      span.route = route;
      routes.push(route);
    }
  }
  // The full path of each route: a child's relative path joins its innermost enclosing GoRoute's.
  const full = new Map<(typeof spans)[number], string>();
  for (const s of spans) {
    if (s.path === null) continue;
    let path = s.path;
    if (!path.startsWith("/")) {
      const parent = spans.filter((p) => p.start < s.start && p.end > s.end).sort((a, b) => b.start - a.start)[0];
      const base = parent ? full.get(parent) : undefined;
      if (base === undefined) continue;
      path = base.replace(/\/+$/, "") + "/" + path;
    }
    full.set(s, path);
    if (path !== s.path) facts?.push({ kind: GO_COMPOSED_FACT, line: s.line, data: { path, own: s.path } });
  }
  // `GoRouter(initialLocation: '/kickoff', …)`: the route of that path is where the app opens — in this file, else another (the resolver).
  for (const g of all.matchAll(/\bGoRouter\s*\(/g)) {
    const lineOf = all.slice(0, g.index!).split("\n").length - 1;
    if (/^\s*\/\//.test(lines[lineOf]!)) continue;
    const start = initialLocation(callText(lines, lineOf, g.index! - lineStart[lineOf]!, 400));
    if (start === null) continue;
    const fullOf = new Map<RouteInfo, string>();
    for (const sp of spans) if (sp.route && full.has(sp)) fullOf.set(sp.route, full.get(sp)!);
    const at = routes.findIndex((r) => trimSlash(fullOf.get(r) ?? r.path) === start);
    // A route of this file at that path claims it, even one whose widget is a variable (it names no screen).
    if (at >= 0) {
      if (routes[at]!.componentPath) routes[at] = { ...routes[at]!, startup: "main" };
    } else facts?.push({ kind: GO_INITIAL_FACT, line: lineOf + 1, data: { path: start } });
  }
  return routes;
}

/** A call's own arguments: what sits inside nested parentheses, brackets and braces is blanked (strings at its own level kept). */
function ownArguments(call: string): string {
  let depth = 0;
  let quote = "";
  let top = "";
  for (const ch of call) {
    if (quote) {
      if (ch === quote) quote = "";
    } else if (ch === "'" || ch === '"') quote = ch;
    else if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") depth--;
    top += depth <= 1 ? ch : " ";
  }
  return top;
}

/** A path without its trailing slashes (`/league/` is `/league`), the root kept. */
const trimSlash = (p: string): string => (p.length > 1 ? p.replace(/\/+$/, "") || "/" : p);

/** The literal `initialLocation:` among a `GoRouter(...)` call's own arguments. */
function initialLocation(call: string): string | null {
  const m = /\binitialLocation\s*:\s*(?:'([^']*)'|"([^"]*)")/.exec(ownArguments(call));
  return m ? trimSlash(m[1] ?? m[2]!) : null;
}

/**
 * auto_route's `initial: true`: of the routes a file lists, only a top-level one (not inside another
 * route's `children:`, whose `initial` is that parent's default child) names the app's start page.
 * Recorded as a fact; {@link goRouterResolver} marks the screen of that name.
 */
export function autoRouteInitials(lines: string[], facts: RouteFact[] | undefined): void {
  if (!facts) return;
  const all = lines.join("\n");
  const calls: { start: number; end: number; own: string; line: number }[] = [];
  let at = 0;
  const lineStart: number[] = [];
  for (const l of lines) { lineStart.push(at); at += l.length + 1; }
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*\/\//.test(lines[i]!)) continue;
    for (const m of lines[i]!.matchAll(/\b(?:AutoRoute|CustomRoute|AdaptiveRoute|MaterialRoute|CupertinoRoute)\s*\(/g)) {
      const text = callText(lines, i, m.index!, lines.length);
      const start = lineStart[i]! + m.index!;
      calls.push({ start, end: start + text.length, own: ownArguments(text), line: i + 1 });
    }
  }
  for (const c of calls) {
    if (!/\binitial\s*:\s*true\b/.test(c.own) || calls.some((p) => p.start < c.start && p.end > c.end)) continue;
    if (!inRoutesList(all, c.start)) continue;
    const page = /\bpage\s*:\s*([A-Z]\w*Route)\.page\b/.exec(c.own)?.[1];
    if (page) facts.push({ kind: AUTO_INITIAL_FACT, line: c.line, data: { page: screenOfTarget(page) } });
  }
}

/** Whether the list literal a route at `at` sits in is the router's own `routes` (`routes = [`, `get routes => [`, `routes: [`), not a list another name holds. */
function inRoutesList(all: string, at: number): boolean {
  let depth = 0;
  for (let k = at - 1; k >= 0; k--) {
    const ch = all[k]!;
    if (ch === "]" || ch === ")" || ch === "}") depth++;
    else if (ch === "[" || ch === "(" || ch === "{") {
      if (depth > 0) { depth--; continue; }
      if (ch !== "[") return false;
      return /\broutes\s*(?:\(\s*\))?\s*(?:=>|=|:)\s*(?:const\s*)?(?:<[^<>]*>\s*)?$/.test(all.slice(Math.max(0, k - 120), k));
    }
  }
  return false;
}

/** `'/details': (context) => DetailsPage(),` / `TablePage.routeName: (c) { return const TablePage(); }` — one entry of a routes table. */
const TABLE_ENTRY_RE = /(?:'([^']*)'|"([^"]*)"|([A-Z]\w*)\.(\w+))\s*:\s*(?:\([^)]*\)|\w+)\s*(?:=>|\{\s*return)\s*(?:const\s+)?([A-Z]\w*)\s*(?:<[^<>()]*>)?\(/g;

/**
 * Flutter's own router: `MaterialApp(routes: {'/details': (c) => DetailsPage()})` (also Cupertino and
 * GetX apps). A literal key is a route; a constant of a screen's class (`TablePage.routeName`) is a fact
 * the same resolver as GoRouter's reads off that class.
 */
export function materialRoutes(lines: string[], facts: RouteFact[] | undefined): RouteInfo[] {
  const routes: RouteInfo[] = [];
  for (let i = 0; i < lines.length; i++) {
    const app = /\b(?:Material|Cupertino|GetMaterial|GetCupertino|Widgets)App(?:\.\w+)?\s*\(/.exec(lines[i]!);
    if (!app || /^\s*\/\//.test(lines[i]!)) continue;
    const text = callText(lines, i, app.index, 400);
    // The app's first screen: `initialRoute` when it names a route other than `/`, else `home:`, else the `/` entry.
    const initial = /\binitialRoute\s*:\s*(?:'([^']*)'|"([^"]*)")/.exec(text);
    const initialPath = initial ? (initial[1] ?? initial[2]!) : null;
    const home = /\bhome\s*:\s*(?:const\s+)?([A-Z]\w*)\s*(?:<[^<>()]*>)?\(/.exec(text);
    const routeWins = initialPath !== null && initialPath !== "/";
    if (home) routes.push({ path: home[1]!, httpMethod: null, kind: "frontend", handler: home[1]!, componentPath: home[1]!, calls: [], middleware: [], line: i + 1 + text.slice(0, home.index).split("\n").length - 1, navigation: true, ...(routeWins ? {} : { startup: "main" as const }) });
    const table = /\broutes\s*:\s*(?:<[^<>{}]*>\s*)?\{/.exec(text);
    if (!table) continue;
    // The table's own braces: its entries' closures hold braces of their own.
    let depth = 0;
    let end = text.length;
    for (let k = table.index + table[0].length - 1; k < text.length; k++) {
      if (text[k] === "{") depth++;
      else if (text[k] === "}" && --depth === 0) { end = k; break; }
    }
    const body = text.slice(table.index + table[0].length, end);
    const base = text.slice(0, table.index + table[0].length).split("\n").length - 1;
    for (const m of body.matchAll(TABLE_ENTRY_RE)) {
      const line = i + 1 + base + body.slice(0, m.index!).split("\n").length - 1;
      const widget = m[5]!;
      if (m[3]) facts?.push({ kind: GO_ROUTE_FACT, line, data: { cls: m[3], field: m[4]!, widget } satisfies GoRouteFact });
      else {
        const path = m[1] ?? m[2]!;
        routes.push({ path, httpMethod: null, kind: "frontend", handler: widget, componentPath: widget, calls: [], middleware: [], line, ...(path === initialPath && (routeWins || !home) ? { startup: "main" as const } : {}) });
      }
    }
  }
  return routes;
}

/**
 * The shells around GoRoutes, by the line each route opens on: a `StatefulShellRoute`'s builder
 * widget (`MobileBottomNavigationBar(navigationShell: …)`) frames its branches, each branch's
 * first route being what its tab opens; a `ShellRoute`'s frames every route of its `routes:`.
 */
function shellsByLine(lines: string[]): Map<number, NonNullable<RouteInfo["shell"]>> {
  const out = new Map<number, NonNullable<RouteInfo["shell"]>>();
  for (let i = 0; i < lines.length; i++) {
    const m = /\b(StatefulShellRoute|ShellRoute)\b(?:\.\w+)?\s*\(/.exec(lines[i]!);
    if (!m || /^\s*\/\//.test(lines[i]!)) continue;
    const text = callText(lines, i, m.index, 400);
    const head = text.split(/\b(?:branches|routes)\s*:/)[0]!;
    const component = /(?:=>|\breturn)\s*(?:const\s+)?([A-Z]\w*)\s*\(/.exec(head)?.[1];
    if (!component) continue;
    const end = i + text.split("\n").length;
    const stateful = m[1] === "StatefulShellRoute";
    let branchOpen = false;
    for (let k = i + 1; k < end && k < lines.length; k++) {
      if (/\bStatefulShellBranch\s*\(/.test(lines[k]!)) branchOpen = true;
      if (!/\bGoRoute\s*\(/.test(lines[k]!) || out.has(k)) continue;
      if (stateful) {
        if (!branchOpen) continue;
        branchOpen = false;
        out.set(k, { component, tab: true });
      } else out.set(k, { component });
    }
  }
  return out;
}

/** A path no screen of the app lives in: a test, an example or a sample package. */
const SIDE_PACKAGE_RE = /(?:^|\/)(?:test|tests|integration_test|example|examples|sample|samples)\//;

function sharedFolders(a: string, b: string): number {
  const x = a.split("/");
  const y = b.split("/");
  let n = 0;
  while (n < x.length - 1 && n < y.length - 1 && x[n] === y[n]) n++;
  return n;
}

/**
 * `GoRouter(initialLocation: '/', routes: buildRoutes())`: the router names where the app opens, its
 * routes come from elsewhere. The GoRoute of that full path in the same project (never a test's or an
 * example's, unless the router itself is there) is the start; two candidates are told apart by the
 * folders they share with the router's file, and a tie marks none.
 */
function markInitialRoutes(analyses: FileAnalysis[]): void {
  const composed = new Map<string, string>();
  for (const a of analyses) for (const f of a.routeFacts ?? []) if (f.kind === GO_COMPOSED_FACT) composed.set(`${a.filePath}:${f.line}:${(f.data as { own: string }).own}`, (f.data as { path: string }).path);
  for (const a of analyses) {
    for (const fact of a.routeFacts ?? []) {
      if (fact.kind !== GO_INITIAL_FACT) continue;
      const start = (fact.data as { path: string }).path;
      const sideOk = SIDE_PACKAGE_RE.test(a.filePath);
      let best: RouteInfo[] = [];
      let bestScore = -1;
      for (const b of analyses) {
        if (b.projectId !== a.projectId || (!sideOk && SIDE_PACKAGE_RE.test(b.filePath))) continue;
        for (const r of b.routes) {
          if (r.kind !== "frontend" || !r.componentPath || trimSlash(composed.get(`${b.filePath}:${r.line}:${r.path}`) ?? r.path) !== start) continue;
          const score = sharedFolders(a.filePath, b.filePath);
          if (score > bestScore) { best = [r]; bestScore = score; }
          else if (score === bestScore) best.push(r);
        }
      }
      if (best.length === 1) best[0]!.startup = "main";
    }
  }
}

/** The screens named by an auto_route `initial: true` fact: same project, never a test or example folder unless the router is there. */
function markAutoInitialScreens(analyses: FileAnalysis[]): void {
  for (const a of analyses) {
    for (const fact of a.routeFacts ?? []) {
      if (fact.kind !== AUTO_INITIAL_FACT) continue;
      const page = (fact.data as { page: string }).page;
      const sideOk = SIDE_PACKAGE_RE.test(a.filePath);
      for (const b of analyses) {
        if (b.projectId !== a.projectId || (!sideOk && SIDE_PACKAGE_RE.test(b.filePath))) continue;
        for (const s of b.screens) if (s.name === page) s.startup = "main";
      }
    }
  }
}

export const goRouterResolver: RouteResolver = {
  id: "go-router-constants",
  languages: ["dart"],
  priority: 45,
  resolve(analyses: FileAnalysis[], ctx: ProjectContext): void {
    for (const a of analyses) {
      for (const fact of a.routeFacts ?? []) {
        if (fact.kind !== GO_ROUTE_FACT) continue;
        const { cls, field, widget, shell } = fact.data as GoRouteFact;
        const path = ownValue(ctx.classes.resolve(a.filePath, cls)?.cls.fieldValues, field);
        if (!path) continue;
        a.routes.push({ path, httpMethod: null, kind: "frontend", handler: widget ?? cls, componentPath: widget ?? cls, ...(shell ? { shell } : {}), calls: [], middleware: [], line: fact.line });
      }
    }
    markInitialRoutes(analyses);
    markAutoInitialScreens(analyses);
  },
};
