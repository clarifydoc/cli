import { keyOf, usageGate } from "./symbol-graph.js";
import { routeSymbolPath } from "./route-symbol.js";
import type { ProjectAnalysis, SymbolLink } from "../types/analysis.js";
import { byOrdinal } from "./ordinal.js";
import { idFactory, mermaidLabel } from "./mermaid-text.js";
import { trimTrailingSlashes } from "../extractors/plugins/shared/path-utils.js";
import { frameArms, frameSpan, type FileSource, type SequenceFrame } from "./sequence-frames.js";
import { callSitesIn, leafName } from "./sequence-order.js";
import { inlineRouteDefinitions } from "./route-symbol.js";

/**
 * What an endpoint does, in order, as a Mermaid `sequenceDiagram`: the
 * route's handler, then every call it makes depth-first in source order,
 * each answered by a return once its own calls are drawn; the tables it
 * reads and writes, the queues it publishes to, and the HTTP calls it makes
 * to another tier — the linker's `http` edges, into the handler that serves
 * them. Lanes are classes
 * (`OrderService.create` → OrderService), else files.
 *
 * On demand, like `cfg`: computed from a written analysis, never stored.
 * Bounds: a visited set per path (a recursion is marked, not followed),
 * `depth` hops (default 8), and `fanOut` calls per caller (default 12) with
 * "+N more". A call the linker only guessed (AMBIGUOUS) is drawn as an
 * open-headed arrow, so it reads as uncertain. With `frames` (each walked
 * function's loops and branches, `sequence-frames.ts`), a call made inside a
 * loop or a branch is drawn inside a `loop` / `alt` / `opt` frame.
 *
 * The links give what each call reaches; order and repeats are read off the function's source
 * (`sequenceReading` → `SequenceOptions.sources`), since extractors keep one call row per callee and the linker
 * one link per caller and callee. `callSitesIn` finishes a call where its parentheses close
 * (`save(build(make()))` is make, build, save; a chain runs left to right). Every site of a name with one link is
 * drawn; a name with several links takes the site on its own line (of several on one line, by `SymbolLink.callColumns`); `await` marks the call it introduces; a link
 * no site matches keeps its line. Frames come from the CFG (`Cfg.regions`: a `try` with its `catch`/`finally` as
 * `critical` + `option`; `CfgNode.column`/`endColumn` split a one-line `if/else` into `alt`/`else`), by columns
 * only for a function whose sites were read, else lines.
 */

export interface SequenceOptions {
  depth?: number;
  fanOut?: number;
  /** Loops and branches per file (`sequenceFrames`). */
  frames?: ReadonlyMap<string, readonly SequenceFrame[]>;
  /**
   * Each file's text and function spans (`sequenceReading`): with them, calls are drawn in the order the body
   * runs them — arguments before the call receiving them, a chain left to right, every site of a repeated call,
   * `await` marked — instead of by line and target name.
   */
  sources?: ReadonlyMap<string, FileSource>;
  /**
   * `class` (the default): a lane per class, else per file. `package`: a lane
   * per directory, so a long flow reads at the level of its modules; the
   * directories in `expand` (and below them) keep their class lanes.
   */
  lanes?: "class" | "package";
  expand?: readonly string[];
}

type Row = ProjectAnalysis["routeMap"][number];

/**
 * The call-graph anchor of a route: the linker names it by the path its own
 * file declares (`route:GET /:id`), which a mount later prefixes
 * (`/api/users/:id`). The anchor in the route's file with its method whose
 * path the composed one ends with — exact first, then the longest.
 */
export function routeAnchor(r: Pick<Row, "httpMethod" | "path" | "filePath"> & { registrar?: string | null }, links: readonly SymbolLink[]): string | null {
  const prefix = `route:${(r.httpMethod ?? "USE").toUpperCase()} `;
  // A registrar's route symbol carries ` @<registrar>` after the path (`routeSymbolName`); the path is what a mount prefixes.
  // A registrar's row takes only its own registrar's symbols and any other row only the unsuffixed ones, so two
  // registrars of one file declaring one method and path keep their own anchors.
  const suffix = r.registrar ? ` @${r.registrar}` : "";
  const symbolOf = new Map<string, string>();
  for (const l of links) {
    if (l.sourceFile !== r.filePath || !l.sourceSymbol.startsWith(prefix)) continue;
    const rest = l.sourceSymbol.slice(prefix.length);
    if (suffix ? !rest.endsWith(suffix) : routeSymbolPath(rest) !== rest) continue;
    symbolOf.set(routeSymbolPath(rest), l.sourceSymbol);
  }
  const exact = symbolOf.get(r.path);
  if (exact) return exact;
  const tail = [...symbolOf.keys()].filter((p) => p !== "/" && r.path.endsWith(p)).sort((a, b) => b.length - a.length)[0];
  return symbolOf.get(tail ?? "/") ?? null;
}

/** The routes a subject names: `GET /x` by method and path, exact first, then normalized, then a substring. */
export function findRoutes(routes: readonly Row[], subject: string, file?: string): Row[] {
  const verb = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+/i.exec(subject)?.[1]?.toUpperCase();
  const path = subject.replace(/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+/i, "").trim();
  const pool = routes.filter((r) => (!verb || (r.httpMethod ?? "").toUpperCase() === verb) && (!file || (r.filePath ?? "").includes(file)));
  const exact = pool.filter((r) => r.path === path);
  if (exact.length) return exact;
  const norm = (p: string) => trimTrailingSlashes(p.replace(/\{[^{}]+\}|:[\w]+/g, "{}")).toLowerCase();
  const same = pool.filter((r) => norm(r.path) === norm(path));
  return same.length ? same : pool.filter((r) => r.path.toLowerCase().includes(path.toLowerCase()));
}

/**
 * The seed a sequence starts from: the route's call-graph anchor, or the one
 * file declaring the symbol. Throws with the candidates when the subject names
 * none or several — `seq` and the MCP tool both say the same thing.
 */
export function sequenceSeed(summary: ProjectAnalysis, subject: { route?: string; symbol?: string; file?: string }): { file: string; symbol: string; title: string } {
  const { route, symbol, file } = subject;
  if (route) {
    const found = findRoutes(summary.routeMap ?? [], route, file);
    if (found.length !== 1) {
      throw new Error(found.length === 0 ? `No route matches "${route}"` : `"${route}" matches ${found.length} routes — pass the method, or the file:\n${found.slice(0, 15).map((r) => `  ${r.httpMethod ?? ""} ${r.path}  (${r.filePath}:${r.line})`).join("\n")}`);
    }
    const r = found[0]!;
    const anchor = routeAnchor(r, summary.symbolLinks ?? []);
    if (!anchor) throw new Error(`${r.httpMethod ?? ""} ${r.path} calls nothing the analysis resolved`);
    return { file: r.filePath!, symbol: anchor, title: `${r.httpMethod ? `${r.httpMethod.toUpperCase()} ` : ""}${r.path}` };
  }
  if (!symbol) throw new Error("Pass a route or a symbol");
  const defs = [...new Set((summary.symbolLinks ?? []).filter((l) => l.sourceSymbol === symbol && (!file || l.sourceFile.includes(file))).map((l) => l.sourceFile))];
  if (defs.length !== 1) throw new Error(defs.length === 0 ? `${symbol} calls nothing the analysis resolved` : `${symbol} is declared in ${defs.length} files — pass the file:\n${defs.map((f) => `  ${f}`).join("\n")}`);
  return { file: defs[0]!, symbol, title: symbol };
}

const classLane = (file: string, symbol: string): string => {
  if (symbol.startsWith("route:")) return file.split("/").pop()!;
  const dot = symbol.lastIndexOf(".");
  return dot > 0 ? symbol.slice(0, dot) : file.split("/").pop()!;
};

/** The lane a call lands in, by the options' lane level. */
function laneRule(opts: SequenceOptions): (file: string, symbol: string) => string {
  if (opts.lanes !== "package") return classLane;
  const expand = (opts.expand ?? []).map((d) => trimTrailingSlashes(d.replace(/^\.\//, ""))).filter(Boolean);
  return (file, symbol) => {
    if (expand.some((d) => file === d || file.startsWith(`${d}/`))) return classLane(file, symbol);
    const dir = file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : ".";
    return `${dir}/`;
  };
}

const short = (symbol: string): string => {
  if (symbol.startsWith("route:")) return symbol.slice("route:".length);
  const dot = symbol.lastIndexOf(".");
  return `${dot > 0 ? symbol.slice(dot + 1) : symbol}()`;
};

type DataAccess = NonNullable<ProjectAnalysis["symbolDataAccess"]>;

/** Read off every link of the analysis: a caller walking more than one flow builds them once and hands them on. */
export interface SequenceRows {
  calls: ReadonlyMap<string, readonly SymbolLink[]>;
  access: ReadonlyMap<string, Readonly<DataAccess>>;
}

/**
 * What each function (`file::symbol`) does, as a sequence walks it: its calls by line — an import, a name handed on, a
 * decorator and a navigational edge are none — and the data it reaches. What the members of an instance it builds in place
 * do (`SymbolLink.ownInstance`) stands among its own, as a lambda's calls do; a callee it calls itself too is one row.
 */
export function sequenceRows(summary: ProjectAnalysis): SequenceRows {
  const calls = new Map<string, SymbolLink[]>();
  const built = new Map<string, Set<string>>();
  for (const l of summary.symbolLinks ?? []) {
    const k = keyOf(l.sourceFile, l.sourceSymbol);
    if (l.ownInstance) (built.get(k) ?? built.set(k, new Set()).get(k)!).add(keyOf(l.targetFile, l.targetSymbol));
    if (l.relation === "reference" || l.relation === "passes" || l.relation === "decorates" || l.sourceSymbol === "(reference)" || l.navigational) continue;
    (calls.get(k) ?? calls.set(k, []).get(k)!).push(l);
  }
  const access = new Map<string, DataAccess>();
  for (const d of summary.symbolDataAccess ?? []) {
    const k = keyOf(d.file, d.symbol);
    (access.get(k) ?? access.set(k, []).get(k)!).push(d);
  }
  const gathered = [...built.keys()].map((builder) => {
    // A member may build an instance of its own.
    const parts = new Set([builder]);
    for (const part of parts) for (const member of built.get(part) ?? []) parts.add(member);
    const callees = new Map<string, SymbolLink>();
    for (const l of [...parts].flatMap((p) => calls.get(p) ?? [])) {
      const callee = `${keyOf(l.targetFile, l.targetSymbol)}\0${l.callName}`;
      if (!callees.has(callee)) callees.set(callee, l);
    }
    return { builder, calls: [...callees.values()], access: [...parts].flatMap((p) => access.get(p) ?? []) };
  });
  for (const own of gathered) {
    if (own.calls.length > 0) calls.set(own.builder, own.calls);
    if (own.access.length > 0) access.set(own.builder, own.access);
  }
  for (const list of calls.values()) list.sort((a, b) => a.sourceLine - b.sourceLine || byOrdinal(a.targetSymbol, b.targetSymbol));
  return { calls, access };
}

/**
 * Of the links of one name on one line, the one of the call whose name is written at `column`: a call starts at or before its
 * name (`SymbolLink.callColumns`) and after the name of the call written before it (`before`), so the nearest start between
 * the two is its own. A link stating no column stands for the calls no start is stated for (`horn.note(p)` after
 * `whistle.note(p); whistle.note(c)`).
 */
function linkAtSite(links: readonly SymbolLink[], column: number, before: number): SymbolLink | undefined {
  const starts = links.flatMap((l) => l.callColumns ?? []).filter((c) => c > before && c <= column);
  const start = starts.length > 0 ? Math.max(...starts) : undefined;
  return links.find((l) => start !== undefined && l.callColumns?.includes(start)) ?? links.find((l) => !l.callColumns);
}

/** A sequence diagram from a seed symbol (`route:GET /x` in its file, or `Class.method`). */
export function buildSequence(summary: ProjectAnalysis, seed: { file: string; symbol: string; title: string }, opts: SequenceOptions = {}, rows = sequenceRows(summary)): string {
  const depth = opts.depth ?? 8;
  const laneOf = laneRule(opts);
  const fanOut = opts.fanOut ?? 12;
  const { calls, access } = rows;
  const lanes = new Map<string, string>();
  const id = idFactory("p");
  const lane = (name: string): string => {
    if (!lanes.has(name)) lanes.set(name, id(name, name));
    return lanes.get(name)!;
  };
  const body: string[] = [];
  const say = (from: string, to: string, text: string, arrow = "->>") => body.push(`  ${from}${arrow}${to}: ${mermaidLabel(text)}`);

  // A route declared with an empty path (a child route mounted at its parent's
  // root) titles as nothing, and Mermaid rejects a bare `title` line.
  const title = seed.title.trim() || "/";
  const client = lane("Client");
  const start = lane(laneOf(seed.file, seed.symbol));
  say(client, start, title);

  const routeSpans = new Map<string, { line: number; endLine: number }>();
  if (opts.sources) for (const d of inlineRouteDefinitions(summary)) routeSpans.set(`${d.file}::${d.symbol}`, { line: d.line, endLine: d.endLine });
  const POS = 100000;
  /**
   * A function's calls as drawn: in run order with every site where the body is read (`opts.sources`), else one per
   * link by line. A name with one link takes all its sites; with several, a site goes to the link of its own line.
   */
  const callEvents = (file: string, symbol: string, links: SymbolLink[]): { events: Array<{ link: SymbolLink; pos: number; key: number; awaited: boolean }>; columnar: boolean } => {
    const legacy = () => ({ events: links.map((link) => ({ link, pos: link.sourceLine * POS, key: link.sourceLine * POS, awaited: false })), columnar: false });
    const src = opts.sources?.get(file);
    const range = routeSpans.get(`${file}::${symbol}`) ?? src?.functions.get(symbol);
    if (!src || !range) return legacy();
    const sites = callSitesIn(src.lines, range.line, range.endLine, src.blank);
    // Per site, the column of the name's site before it on the line.
    const nameBefore = new Map<(typeof sites)[number], number>();
    const lastAt = new Map<string, number>();
    for (const site of [...sites].sort((a, b) => a.column - b.column)) {
      const key = `${site.line}\0${site.name}`;
      nameBefore.set(site, lastAt.get(key) ?? -1);
      lastAt.set(key, site.column);
    }
    const byLeaf = new Map<string, SymbolLink[]>();
    for (const l of links) {
      const leaf = leafName(l.callName);
      (byLeaf.get(leaf) ?? byLeaf.set(leaf, []).get(leaf)!).push(l);
    }
    const out: Array<{ link: SymbolLink; pos: number; key: number; awaited: boolean }> = [];
    const placed = new Set<SymbolLink>();
    for (const site of sites) {
      const mine = byLeaf.get(site.name);
      if (!mine) continue;
      const link = mine.length === 1 ? mine[0]! : linkAtSite(mine.filter((l) => l.sourceLine === site.line), site.column, nameBefore.get(site)!);
      if (!link) continue;
      placed.add(link);
      out.push({ link, pos: site.line * POS + site.column, key: site.endLine * POS + site.endColumn, awaited: site.awaited });
    }
    for (const l of links) if (!placed.has(l)) out.push({ link: l, pos: l.sourceLine * POS + (/\S/.exec(src.lines[l.sourceLine - 1] ?? "")?.index ?? 0), key: l.sourceLine * POS + POS - 1, awaited: false });
    return { events: out.sort((a, b) => a.key - b.key), columnar: true };
  };

  // A walk that entered a shared component from one user leaves it through that user's bindings only (`usageGate`).
  const gate = usageGate(summary.symbolLinks ?? []);
  const walk = (file: string, symbol: string, level: number, path: Set<string>, state = ""): void => {
    const here = lane(laneOf(file, symbol));
    const key = `${file}::${symbol}`;
    for (const d of access.get(key) ?? []) {
      const target = d.access === "queue-publish" || d.access === "queue-consume" ? lane(`Queue ${d.datastore ?? d.entity}`) : lane(`DB ${d.entity}`);
      if (d.access === "queue-consume") say(target, here, `consume ${d.entity}`);
      else say(here, target, d.access === "queue-publish" ? `publish ${d.entity}` : `${d.sites[0]?.name ?? "query"}`);
    }
    const next = new Map<SymbolLink, string>();
    for (const l of calls.get(key) ?? []) {
      const to = gate.active ? gate.forward(state, keyOf(l.sourceFile, l.sourceSymbol), keyOf(l.targetFile, l.targetSymbol)) : "";
      if (to !== null) next.set(l, to);
    }
    const { events, columnar: cols } = callEvents(file, symbol, [...next.keys()]);
    const shown = events.slice(0, fanOut);
    // The frames open around the calls drawn so far, outermost first.
    const frames = opts.frames?.get(file) ?? [];
    const open: Array<{ frame: SequenceFrame; arm: number; end: number; arms: ReturnType<typeof frameArms> }> = [];
    const enter = (pos: number) => {
      while (open.length && (pos < frameSpan(open[open.length - 1]!.frame, cols).start || pos > open[open.length - 1]!.end)) {
        open.pop();
        body.push("  end");
      }
      for (const f of frames) {
        const span = frameSpan(f, cols);
        if (pos < span.start || pos > span.end || open.some((o) => o.frame === f)) continue;
        const enclosing = open[open.length - 1];
        if (enclosing && (span.start < frameSpan(enclosing.frame, cols).start || span.end > enclosing.end)) continue;
        open.push({ frame: f, arm: 0, end: span.end, arms: frameArms(f, cols) });
        body.push(`  ${f.kind} ${mermaidLabel(f.label)}`);
      }
      for (const o of open) {
        while (o.arm < o.arms.length && pos >= o.arms[o.arm]!.start) body.push(`  ${mermaidLabel(o.arms[o.arm++]!.text)}`);
      }
    };
    for (const ev of shown) {
      const l = ev.link;
      enter(ev.pos);
      const callee = `${l.targetFile}::${l.targetSymbol}`;
      const to = lane(laneOf(l.targetFile, l.targetSymbol));
      const arrow = l.confidence === "AMBIGUOUS" ? "-)" : "->>";
      const wait = ev.awaited ? "await " : "";
      if (path.has(callee)) {
        say(here, to, `${wait}${short(l.targetSymbol)} ↻ recursion`, arrow);
        continue;
      }
      // An HTTP hop into another tier says the request, not the method it lands in.
      const text = l.relation === "http" ? `HTTP ${l.callName}` : short(l.targetSymbol);
      say(here, to, wait + text + (l.confidence === "AMBIGUOUS" ? " ?" : ""), arrow);
      const before = body.length;
      if (level < depth) walk(l.targetFile, l.targetSymbol, level + 1, new Set([...path, callee]), next.get(l));
      else body.push(`  Note over ${to}: depth ${depth} reached`);
      // A call within the lane that led nowhere needs no return arrow to read.
      if (to !== here || body.length > before) say(to, here, "return", "-->>");
    }
    for (let i = open.length; i > 0; i--) body.push("  end");
    if (events.length > shown.length) body.push(`  Note over ${here}: +${events.length - shown.length} more calls`);
  };
  walk(seed.file, seed.symbol, 1, new Set([`${seed.file}::${seed.symbol}`]));

  say(start, client, "response", "-->>");
  const header = ["sequenceDiagram", `  title ${mermaidLabel(title)}`];
  const participants = [...lanes].map(([name, pid]) => `  participant ${pid} as ${mermaidLabel(name)}`);
  return [...header, ...participants, ...body].join("\n") + "\n";
}

/** The files a sequence from `seed` walks into — what `sequenceFrames` needs to read. */
export function sequenceFiles(summary: ProjectAnalysis, seed: { file: string; symbol: string }, opts: SequenceOptions = {}, { calls } = sequenceRows(summary)): string[] {
  const depth = opts.depth ?? 8;
  const files = new Set([seed.file]);
  const seen = new Set<string>();
  let frontier = [`${seed.file}::${seed.symbol}`];
  for (let level = 0; level < depth && frontier.length; level++) {
    const next: string[] = [];
    for (const k of frontier) {
      if (seen.has(k)) continue;
      seen.add(k);
      for (const l of calls.get(k) ?? []) {
        files.add(l.targetFile);
        next.push(`${l.targetFile}::${l.targetSymbol}`);
      }
    }
    frontier = next;
  }
  return [...files];
}
