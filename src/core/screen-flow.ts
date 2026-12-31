import type {
  ComponentLaunch,
  Confidence,
  InteractiveElementInfo,
  RouteInfo,
  ScreenFlow,
  ScreenFlowEdge,
  ScreenFlowKind,
  ScreenFlowNode,
  ScreenInfo,
} from "../types/analysis.js";
import { byOrdinal } from "./ordinal.js";
import { importersOf } from "./importers.js";

/**
 * Which screen leads to which, and how — the navigation map of the app.
 *
 * Nodes are the pages (a routed screen, the main form, a window, a page a
 * server route renders) and the dialogs (what a screen opens, or a screen
 * whose form type says it is one). A client route that only redirects is a
 * `path` node, so `/` → `/dashboard` keeps its start. Edges are typed:
 *
 * - `navigate`: the screen's `navigatesTo`, resolved to the screen at that
 *   route (parameters alike), by name (`navigation.navigate("Profile")`) or by
 *   file (`<a href="clubs.html">`);
 * - `dialog`: a component launch (`componentLaunches`), file to file, or from the one screen to the other where it
 *   names both;
 * - `redirect`: a client route's `redirectTo`;
 * - `server-redirect`: a link, form or rendered page whose server route
 *   redirects (`RouteInfo.redirectsTo`), on to the page at that path;
 * - `submit`: a form whose request lands on a route another page is served at, or an event
 *   the page's route leads on from (`RouteInfo.leadsTo` — a Web Flow view's transitions).
 *
 * A screen is the sum of the components it uses: what a non-screen component
 * navigates to or opens counts for every page and dialog that imports it,
 * through the components between them however deep (a sidebar inside the
 * layout the `/` route renders), never through another screen and never
 * through two non-component modules in a row (`screensUsing`). A component most pages of its
 * sub-project include (`FRAME_PAGES`, `FRAME_SHARE`: a server template's navbar partial) is their
 * frame instead: a `shell` node carrying its links once, not every page carrying them all. What no screen uses but a
 * component rendering the router's outlet frames (a sidebar in the layout `App` mounts around
 * `<router-view>`) hangs off that component as a `shell` node, a start of the map. A launcher module's own
 * rows (`sourceSymbol` is the launcher) say what it opens, not who opens it,
 * and are skipped. Starts are the main form, the screen at `/` and a redirect from `/`.
 */
export function buildScreenFlow(input: {
  screens: readonly ScreenInfo[];
  routes: ReadonlyArray<RouteInfo & { filePath: string; projectId?: string }>;
  launches: readonly ComponentLaunch[];
  elements: ReadonlyArray<InteractiveElementInfo & { filePath: string }>;
  /** File → the files it uses: for a screen, the components its markup renders and the non-screen modules it imports. */
  componentGraph: Record<string, string[]>;
  projectOf: (file: string) => string | undefined;
  /** UI files rendering their router's outlet (the language's `routerOutlet`). */
  outlets?: ReadonlySet<string>;
  /** Whether a page of sub-project `b` can be a link target from sub-project `a` (same app, or a library it uses). */
  related?: (a: string | undefined, b: string | undefined) => boolean;
}): ScreenFlow | undefined {
  const { screens, routes, launches, elements, componentGraph, projectOf } = input;
  const outlets = input.outlets ?? new Set<string>();
  const related = input.related ?? (() => true);
  if (screens.length === 0) return undefined;

  // One node id per screen: its file, or `file#Name` where a file holds several.
  const perFile = new Map<string, ScreenInfo[]>();
  for (const s of screens) (perFile.get(s.filePath) ?? perFile.set(s.filePath, []).get(s.filePath)!).push(s);
  const idOf = (s: ScreenInfo) => (perFile.get(s.filePath)!.length > 1 ? `${s.filePath}#${s.name}` : s.filePath);
  const fileNode = (file: string): string | null => {
    const list = perFile.get(file);
    return list ? idOf(list[0]!) : null;
  };

  const nodes = new Map<string, ScreenFlowNode>();
  const launchTargets = new Set(launches.filter((l) => !l.targetScreen).map((l) => l.targetFile));
  const pageOf = (s: ScreenInfo) =>
    !!s.routePath || !!s.startup || !!s.renderedBy?.length || WINDOWISH.test(s.formType);
  const addScreen = (s: ScreenInfo): string => {
    const id = idOf(s);
    if (!nodes.has(id)) {
      const dialog = DIALOGISH.test(s.formType) || (!pageOf(s) && launchTargets.has(s.filePath));
      const projectId = projectOf(s.filePath);
      nodes.set(id, {
        id,
        name: s.caption || s.name,
        kind: dialog ? "dialog" : "page",
        ...(s.routePath ? { path: s.routePath } : {}),
        ...(projectId ? { projectId } : {}),
        ...(s.startup === "main" || (!!s.routePath && pathKey(s.routePath) === "/") ? { start: true as const } : {}),
      });
    }
    return id;
  };
  for (const s of screens) if (pageOf(s) || DIALOGISH.test(s.formType)) addScreen(s);

  const { screenAtPath, writtenAs } = screenPathMatcher(screens, projectOf, related, outlets);
  const byName = new Map<string, ScreenInfo[]>();
  for (const s of screens) (byName.get(s.name) ?? byName.set(s.name, []).get(s.name)!).push(s);
  /** The one screen file among `xs` — two files answering to one target name neither. */
  const one = (xs: ScreenInfo[]): ScreenInfo | null =>
    xs.length > 0 && new Set(xs.map((x) => x.filePath)).size === 1 ? xs[0]! : null;

  // Client redirects and server routes by path.
  const clientRedirects = new Map<string, Array<RouteInfo & { filePath: string; projectId?: string }>>();
  const serverRoutes = new Map<string, Array<RouteInfo & { filePath: string; projectId?: string }>>();
  for (const r of routes) {
    const k = pathKey(r.path);
    if (r.kind === "frontend" && r.redirectTo?.startsWith("/")) (clientRedirects.get(k) ?? clientRedirects.set(k, []).get(k)!).push(r);
    if (r.kind === "api") (serverRoutes.get(k) ?? serverRoutes.set(k, []).get(k)!).push(r);
  }

  const edges = new Map<string, ScreenFlowEdge>();
  const addEdge = (from: string, to: string, kind: ScreenFlowKind, via?: string, confidence?: Confidence) => {
    // A page is no link to itself, except a form's own-page post (`POST /clubs/new` served by the page's own route).
    if (from === to && !(kind === "submit" && /^(?:POST|PUT|PATCH|DELETE) \//i.test(via ?? ""))) return;
    const key = `${from}\0${to}\0${kind}`;
    // The surest of several ways to one screen stands.
    if (!edges.has(key) || (!confidence && edges.get(key)!.confidence)) edges.set(key, { from, to, kind, ...(via ? { via } : {}), ...(confidence ? { confidence } : {}) });
  };

  // `path:/x` → the screen it redirects to; the path node only exists when that resolves.
  const redirectNode = (p: string, project: string | undefined): string | null => {
    const k = pathKey(p);
    const hops = clientRedirects.get(k);
    if (!hops) return null;
    const id = `path:${k}`;
    if (nodes.has(id)) return id;
    let targets = 0;
    for (const r of hops) {
      const to = screenAtPath(r.redirectTo!, r.projectId ?? project);
      if (!to) continue;
      if (!nodes.has(id)) nodes.set(id, { id, name: r.path || "/", kind: "path", path: r.path || "/", ...(r.projectId ? { projectId: r.projectId } : {}), ...(k === "/" ? { start: true as const } : {}) });
      addEdge(id, addScreen(to), "redirect", r.redirectTo);
      targets++;
    }
    return targets > 0 ? id : null;
  };
  for (const k of clientRedirects.keys()) redirectNode(k, undefined);

  // A router's shell around its routes (a go_router `StatefulShellRoute`'s navigation bar): the frame a
  // node of its own, a start, and its tabs links to the pages they open.
  for (const r of routes) {
    if (r.kind !== "frontend" || !r.shell) continue;
    const project = r.projectId;
    const named = (byName.get(r.shell.component) ?? []).filter((x) => projectOf(x.filePath) === project);
    const shellScreen = one(named);
    const id = shellScreen ? idOf(shellScreen) : `shell:${project ?? "root"}:${r.shell.component}`;
    const existing = nodes.get(id);
    if (existing) {
      existing.kind = "shell";
      existing.start = true;
    } else {
      nodes.set(id, { id, name: shellScreen ? shellScreen.caption || shellScreen.name : r.shell.component, kind: "shell", ...(project ? { projectId: project } : {}), start: true });
    }
    if (!r.shell.tab) continue;
    const page = screenAtPath(r.path, project);
    if (page) addEdge(id, addScreen(page), "navigate", `tab ${r.path}`);
  }

  // A route's own statement of where its page leads (a Web Flow view's transitions): the page posts the
  // event and the server shows the next view — a submit.
  for (const r of routes) {
    if (r.kind !== "frontend" || !r.leadsTo?.length) continue;
    const from = screenAtPath(r.path, r.projectId);
    if (!from) continue;
    for (const t of r.leadsTo) {
      const to = screenAtPath(t.path, r.projectId);
      if (to) addEdge(addScreen(from), addScreen(to), t.redirect ? "server-redirect" : "submit", t.on ? `on ${t.on}` : t.path);
    }
  }

  // Routes by the name their framework registers (`RouteInfo.name`).
  const byRouteName = new Map<string, Array<RouteInfo & { filePath: string; projectId?: string }>>();
  for (const r of routes) if (r.name) (byRouteName.get(r.name) ?? byRouteName.set(r.name, []).get(r.name)!).push(r);
  // The name a framework derives for a route nothing names (`RouteInfo.derivedName`): read after every stated one.
  const byDerivedName = new Map<string, Array<RouteInfo & { filePath: string; projectId?: string }>>();
  for (const r of routes) if (r.derivedName && !r.name) (byDerivedName.get(r.derivedName) ?? byDerivedName.set(r.derivedName, []).get(r.derivedName)!).push(r);
  /** The paths a route name stands for: its own sub-project's routes, the verb's first. */
  const pathsNamed = (name: string, method: string, project: string | undefined): string[] => {
    // The caller's own sub-project first (a stated name, then the derived one), only then another's.
    const stated = byRouteName.get(name) ?? [];
    const derived = byDerivedName.get(name) ?? [];
    const inOwn = (rs: typeof stated) => rs.filter((r) => (r.projectId ?? "root") === (project ?? "root"));
    const own = inOwn(stated).length > 0 ? inOwn(stated) : inOwn(derived);
    const rows = own.length > 0 ? own : (stated.length > 0 ? stated : derived).filter((r) => related(project, r.projectId));
    const verb = rows.filter((r) => !r.httpMethod || r.httpMethod === method.toUpperCase());
    return [...new Set((verb.length > 0 ? verb : rows).map((r) => r.path))];
  };

  /** Follow a request to a server route: the page it renders, and where it redirects. */
  const viaServer = (from: string, method: string, target: string, project: string | undefined, kind: "navigate" | "submit"): boolean => {
    const rs = (serverRoutes.get(pathKey(target)) ?? []).filter((r) => !method || !r.httpMethod || r.httpMethod === method.toUpperCase());
    const same = rs.filter((r) => r.projectId === project);
    let found = false;
    for (const r of same.length > 0 ? same : rs) {
      for (const p of r.redirectsTo ?? []) {
        const to = screenAtPath(p, r.projectId ?? project);
        if (to) {
          addEdge(from, addScreen(to), "server-redirect", `${r.httpMethod ?? method} ${r.path}`);
          found = true;
        }
      }
    }
      if (!found) {
      const page = screenAtPath(target, project);
      if (page) {
        addEdge(from, addScreen(page), kind, kind === "submit" ? `${method || "GET"} ${target}` : target);
        found = true;
      }
    }
    return found;
  };

  const resolveTarget = (s: ScreenInfo, t: string, project = projectOf(s.filePath)): ScreenInfo | null => {
    if (t.startsWith("/")) return screenAtPath(t, project);
    // A route path as its router spells it (Angular's `clubs/:id`, a flow state): the screen at it.
    if (writtenAs(t)) return screenAtPath(t, project);
    const named = byName.get(t);
    if (named) {
      const same = named.filter((x) => projectOf(x.filePath) === project);
      return one(same.length > 0 ? same : named);
    }
    if (/\.html?$/i.test(t)) {
      const dir = s.filePath.includes("/") ? s.filePath.slice(0, s.filePath.lastIndexOf("/") + 1) : "";
      const file = normalizePath(dir + t);
      return perFile.get(file)?.[0] ?? null;
    }
    return null;
  };

  // Navigation and requests from each screen file; a non-page source is lifted.
  // `to` resolved where the screen is, or `target` resolved where it is used: a shared component
  // library's link (`/item/{id}`) leads to the page of the app rendering it.
  type Out = { to: string; kind: ScreenFlowKind; via?: string } | { target: string; from: ScreenInfo; kind: ScreenFlowKind; via?: string };
  const outOf = new Map<string, Out[]>();
  const push = (file: string, o: Out) => (outOf.get(file) ?? outOf.set(file, []).get(file)!).push(o);
  const sources = new Map<string, string>(); // scratch node id per file, for the server-route walk
  for (const s of screens) {
    const project = projectOf(s.filePath);
    for (const t of s.navigatesTo) {
      const to = resolveTarget(s, t);
      if (to) {
        // A screen that code starts (`invokedBy`: a BMS map a program sends) is a node of its own, and the edge leaves from it:
        // the file it is declared in may hold several, and is no page the walk below starts from.
        if (s.invokedBy?.length) addEdge(addScreen(s), addScreen(to), "navigate", t);
        else push(s.filePath, { to: addScreen(to), kind: "navigate", via: t });
        continue;
      }
      if (!t.startsWith("/")) continue;
      const hop = redirectNode(t, project);
      if (hop) {
        push(s.filePath, { to: hop, kind: "navigate", via: t });
        continue;
      }
      const scratch = `scratch:${s.filePath}`;
      sources.set(scratch, s.filePath);
      if (!viaServer(scratch, "GET", t, project, "navigate")) push(s.filePath, { target: t, from: s, kind: "navigate", via: t });
    }
    // A rendered page whose route also redirects (a sign-in check before the page).
    for (const r of s.renderedBy ?? []) {
      const scratch = `scratch:${s.filePath}`;
      sources.set(scratch, s.filePath);
      viaServer(scratch, r.method ?? "GET", r.path, project, "navigate");
    }
  }
  // A link or form's request: an app path, or a route by name (`route('clubs.show')`, `{% url 'clubs:detail' %}`).
  for (const el of elements) {
    const target = el.request?.target;
    if (!target) continue;
    const project = projectOf(el.filePath);
    const method = el.request!.method;
    const paths = target.startsWith("/") ? [target] : target.startsWith("route:") ? pathsNamed(target.slice(6), method, project) : [];
    const kind = el.element === "link" && (method === "GET" || method === "") ? "navigate" : "submit";
    const scratch = `scratch:${el.filePath}`;
    sources.set(scratch, el.filePath);
    for (const p of paths) viaServer(scratch, method, p, project, kind);
  }
  // A dialog no screen describes: a node of its own, named after the file.
  const launchNode = (file: string): string => {
    if (!nodes.has(file)) {
      const projectId = projectOf(file);
      nodes.set(file, { id: file, name: file.slice(file.lastIndexOf("/") + 1).replace(/\.[^.]+$/, ""), kind: "dialog", ...(projectId ? { projectId } : {}) });
    }
    return file;
  };
  for (const l of launches) {
    if (l.sourceScreen && l.targetScreen) {
      const named = (file: string, name: string) => perFile.get(file)?.find((s) => s.name === name);
      const from = named(l.sourceFile, l.sourceScreen);
      const to = named(l.targetFile, l.targetScreen);
      if (from && to) addEdge(addScreen(from), addScreen(to), "dialog", l.launcher, l.confidence);
      continue;
    }
    // The launcher's own module stating what it opens is no screen opening it: its callers are.
    if (l.sourceSymbol === l.launcher && !perFile.has(l.sourceFile)) continue;
    const shown = perFile.get(l.targetFile)?.[0];
    const to = shown ? addScreen(shown) : launchNode(l.targetFile);
    push(l.sourceFile, { to, kind: "dialog", via: l.launcher });
  }
  // Edges the server walk added from a scratch source move onto the file's outgoing list.
  for (const [key, e] of [...edges]) {
    const file = sources.get(e.from);
    if (!file) continue;
    edges.delete(key);
    push(file, { to: e.to, kind: e.kind, via: e.via });
  }

  // Who imports each file, for lifting a component's edges to its pages.
  const importers = importersOf(componentGraph);
  /**
   * The screens (pages and dialogs) that use a file, through the UI components
   * between them — never through another screen. One module that is no
   * component may sit between two (a table's column definitions rendering its
   * row actions); two in a row (a query module importing a model that imports
   * a dialog) is code depending on code, not a screen showing it.
   */
  const screensUsing = (file: string): string[] => {
    const pages = new Set<string>();
    const isUi = (f: string) => perFile.has(f);
    // File → the fewest non-component modules in a row it was reached with.
    const best = new Map<string, number>([[file, isUi(file) ? 0 : 1]]);
    let frontier = [file];
    while (frontier.length > 0) {
      const next: string[] = [];
      for (const f of frontier) {
        const run = best.get(f)!;
        for (const imp of importers.get(f) ?? []) {
          const id = fileNode(imp);
          if (id && nodes.has(id)) {
            pages.add(id);
            continue;
          }
          const r = isUi(imp) ? 0 : run + 1;
          if (r > 1 || (best.get(imp) ?? Infinity) <= r) continue;
          best.set(imp, r);
          next.push(imp);
        }
      }
      frontier = next;
    }
    return [...pages];
  };
  /**
   * The shells framing a component no screen uses: the files rendering the router's outlet it
   * sits in (itself, or the components above it), which become `shell` nodes and starts.
   */
  const shellsAbove = (file: string): string[] => {
    const found = new Set<string>();
    const seen = new Set([file]);
    let frontier = [file];
    while (frontier.length > 0) {
      const next: string[] = [];
      for (const f of frontier) {
        if (outlets.has(f) && perFile.has(f)) {
          found.add(f);
          continue;
        }
        for (const imp of importers.get(f) ?? []) if (!seen.has(imp) && perFile.has(imp)) { seen.add(imp); next.push(imp); }
      }
      frontier = next;
    }
    return [...found].map((f) => {
      const s = perFile.get(f)![0]!;
      const id = idOf(s);
      if (!nodes.has(id)) {
        const projectId = projectOf(f);
        nodes.set(id, { id, name: s.caption || s.name, kind: "shell", ...(projectId ? { projectId } : {}), start: true });
      }
      return id;
    });
  };
  // Pages per sub-project, for telling a frame most pages include from a part some pages use.
  const pagesIn = new Map<string, number>();
  for (const n of nodes.values()) if (n.kind === "page") pagesIn.set(n.projectId ?? "root", (pagesIn.get(n.projectId ?? "root") ?? 0) + 1);
  /** A component most pages of its sub-project include (a server template's header partial): the frame, a shell node of its own. */
  const frameNode = (file: string): string => {
    const s = perFile.get(file)![0]!;
    const id = idOf(s);
    if (!nodes.has(id)) {
      const projectId = projectOf(file);
      nodes.set(id, { id, name: s.caption || s.name, kind: "shell", ...(projectId ? { projectId } : {}), start: true });
    }
    return id;
  };
  for (const [file, outs] of outOf) {
    const own = fileNode(file);
    let from = own && nodes.has(own) ? [own] : screensUsing(file);
    if (from.length === 0) from = shellsAbove(file);
    else if (!(own && nodes.has(own)) && perFile.has(file)) {
      const total = pagesIn.get(projectOf(file) ?? "root") ?? 0;
      if (from.length >= FRAME_PAGES && from.length >= total * FRAME_SHARE) from = [frameNode(file)];
    }
    for (const f of from) {
      for (const o of outs) {
        if ("to" in o) addEdge(f, o.to, o.kind, o.via);
        else {
          const to = resolveTarget(o.from, o.target, nodes.get(f)?.projectId ?? projectOf(f));
          if (to) addEdge(f, addScreen(to), o.kind, o.via);
        }
      }
    }
  }

  return {
    nodes: [...nodes.values()].sort((a, b) => byOrdinal(a.id, b.id)),
    edges: [...edges.values()].sort((a, b) => byOrdinal(a.from, b.from) || byOrdinal(a.to, b.to) || byOrdinal(a.kind, b.kind)),
  };
}

/**
 * The screen a path opens, as the navigation map matches a link: the route path as written first
 * (a flow's states carry `#`), then segment for segment with every parameter alike, then a concrete
 * path against the routes with parameters — the most literal segments win. The screen's own
 * sub-project first, else one `related` to it; one screen file or none.
 */
export function screenPathMatcher(
  screens: readonly ScreenInfo[],
  projectOf: (file: string) => string | undefined,
  related: (a: string | undefined, b: string | undefined) => boolean = () => true,
  /** Files rendering their router's outlet: a layout route, which yields to the index page at its own path. */
  frames: ReadonlySet<string> = new Set(),
): {
  screenAtPath(p: string, project: string | undefined): ScreenInfo | null;
  /** Every screen at the path (a nested route's layout and its index page alike), when they are of one sub-project. */
  screensAtPath(p: string, project: string | undefined): ScreenInfo[];
  writtenAs(p: string): boolean;
} {
  // Screens by route key.
  const byKey = new Map<string, Set<ScreenInfo>>();
  // Paths as written first: a flow's states (`league.wf.club#details`) are no URLs, and a key would cut their `#`.
  const byExact = new Map<string, Set<ScreenInfo>>();
  const addKey = (p: string, s: ScreenInfo) => {
    (byExact.get(p) ?? byExact.set(p, new Set()).get(p)!).add(s);
    // `/teachers/:uuid?` answers at `/teachers` too.
    const bare = p.replace(/(?:\/(?::\w+\?|\[\[[^\]]+\]\]))+\/?$/, "") || "/";
    for (const variant of new Set([p, bare])) {
      const k = pathKey(variant);
      (byKey.get(k) ?? byKey.set(k, new Set()).get(k)!).add(s);
    }
  };
  for (const s of screens) {
    if (s.routePath) addKey(s.routePath, s);
    for (const p of s.otherRoutes ?? []) addKey(p, s);
    for (const r of s.renderedBy ?? []) addKey(r.path, s);
  }
  /** The one screen file among `xs` — two files answering to one target name neither. */
  const one = (xs: ScreenInfo[]): ScreenInfo | null =>
    xs.length > 0 && new Set(xs.map((x) => x.filePath)).size === 1 ? xs[0]! : null;
  /** A concrete path (`/clubs/42`) against the routes with parameters: the most literal segments win. */
  const byParams = (k: string): ScreenInfo[] => {
    const segs = k.split("/");
    let best: ScreenInfo[] = [];
    let bestLiterals = -1;
    for (const [rk, set] of byKey) {
      if (!rk.includes("{}")) continue;
      const rs = rk.split("/");
      if (rs.length !== segs.length || !rs.every((seg, i) => seg === "{}" || seg === segs[i])) continue;
      const literals = rs.filter((seg) => seg !== "{}").length;
      if (literals > bestLiterals) { best = [...set]; bestLiterals = literals; }
      else if (literals === bestLiterals) best.push(...set);
    }
    return best;
  };
  const hitsAt = (p: string, project: string | undefined): ScreenInfo[] => {
    const k = pathKey(p);
    const hits = byExact.has(p) ? [...byExact.get(p)!] : byKey.has(k) ? [...byKey.get(k)!] : byParams(k);
    const same = hits.filter((s) => projectOf(s.filePath) === project);
    return same.length > 0 ? same : hits.filter((s) => related(project, projectOf(s.filePath)));
  };
  /** A screen with nothing on it — a SPA's mount document, an empty `<div id="root">` and a script — at a path a real screen is routed at too. */
  const hollow = (s: ScreenInfo) => s.components.length === 0 && s.navigatesTo.length === 0;
  return {
    screenAtPath: (p, project) => {
      const hits = hitsAt(p, project);
      // `/app` is both the layout (`<Outlet />`) and its index page (`dashboard`): a link opens the page.
      const pages = hits.filter((s) => !frames.has(s.filePath));
      const shown = pages.length > 0 ? pages : hits;
      const full = shown.filter((s) => !hollow(s));
      return one(full.length > 0 ? full : shown);
    },
    screensAtPath(p, project) {
      const hits = hitsAt(p, project);
      return new Set(hits.map((s) => projectOf(s.filePath))).size === 1 ? hits : [];
    },
    writtenAs: (p) => byExact.has(p),
  };
}

/** A component included by at least this many pages, and this share of its sub-project's, frames them (a shell). */
const FRAME_PAGES = 8;
const FRAME_SHARE = 0.25;
/** A desktop window: what the Screens tab lists as a page. */
const WINDOWISH = /(^|:)(Q?(Dialog|MainWindow|Wizard)|ApplicationWindow|Window)$/;
/** A form type that says the screen is a dialog. */
const DIALOGISH = /(Dialog|Modal|Popup|Sheet)$/i;

/**
 * A route path compared segment for segment, every parameter alike: `/clubs/:id/` ≡ `/clubs/{clubId}`.
 * A catch-all (`*`, `:path+`, `[...all]`) reads `**`, which no concrete path's segment matches:
 * a link to an unknown path is no link to the not-found page.
 */
export function pathKey(p: string): string {
  const k = ("/" + p.split(/[?#]/)[0]!)
    .replace(/\/{2,}/g, "/")
    .replace(/\/$/, "")
    .split("/")
    .map((seg) => (/^(?:\*\*?|:\w+[+*]|\[\[?\.\.\.[^\]]*\]\]?)$/.test(seg) ? "**" : /^(?::\w+\??|\{[^}]*\}|\[[^\]]*\]|\$\w+)$/.test(seg) ? "{}" : seg))
    .join("/");
  return k || "/";
}

function normalizePath(p: string): string {
  const out: string[] = [];
  for (const seg of p.split("/")) {
    if (seg === "..") out.pop();
    else if (seg !== "." && seg !== "") out.push(seg);
  }
  return out.join("/");
}
