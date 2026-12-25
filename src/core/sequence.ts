import { keyOf, usageGate } from "./symbol-graph.js";
import { lastPartStart } from "./owner-paths.js";
import { routeSymbolPath } from "./route-symbol.js";
import { ownValue } from "../extractors/shared/own-value.js";
import type { ProjectAnalysis, SymbolLink } from "../types/analysis.js";
import { byOrdinal } from "./ordinal.js";
import { idFactory, mermaidLabel } from "./mermaid-text.js";
import { trimTrailingSlashes } from "../extractors/plugins/shared/path-utils.js";
import { frameArms, frameSpan, type FileSource, type SequenceFrame } from "./sequence-frames.js";
import { withoutArguments } from "./sequence-order.js";
import { callsByLine, callsInRunOrder, type DrawnCall } from "./sequence-calls.js";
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
 * `depth` hops (default 8), and `fanOut` calls per caller (default 12, for
 * the handler of a route see `drawnOf`) with "+N more".
 * A call the linker only guessed (AMBIGUOUS) is drawn as an
 * open-headed arrow, so it reads as uncertain. With `frames` (each walked
 * function's loops and branches, `sequence-frames.ts`), a call made inside a
 * loop or a branch is drawn inside a `loop` / `alt` / `opt` frame.
 *
 * The links give what each call reaches; order and repeats are read off the function's source (`sequenceReading` →
 * `SequenceOptions.sources`), since extractors keep one call row per callee and the linker one link per caller and
 * callee. `callSitesIn` finishes a call where its parentheses close (`save(build(make()))` is make, build, save; a
 * chain runs left to right). A site draws the link of its own call row, and nothing where no link stands for the row
 * (`callsInRunOrder`); a site without a row draws the link its line has without a row (of several on one line, by
 * `SymbolLink.callColumns`), else the link written as the site is; `await` marks the call it introduces; a link no site
 * matches keeps its line, beside the calls of its chain. Frames come from the CFG (`Cfg.regions`: a `try` with its `catch`/`finally` as
 * `critical` + `option`; `CfgNode.column`/`endColumn` split a one-line `if/else` into `alt`/`else`), by columns only
 * for a function whose sites were read, else lines.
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

/** The title of the test a symbol is, whose dots are text; undefined for every other symbol. */
type TitleOf = (file: string, symbol: string) => string | undefined;

const classLane = (file: string, symbol: string, title?: string): string => {
  if (symbol.startsWith("route:")) return file.split("/").pop()!;
  const last = lastPartStart(symbol, title);
  return last > 1 ? symbol.slice(0, last - 1) : file.split("/").pop()!;
};

/** The lane a call lands in, by the options' lane level. */
function laneRule(opts: SequenceOptions, titleOf: TitleOf): (file: string, symbol: string) => string {
  const byClass = (file: string, symbol: string) => classLane(file, symbol, titleOf(file, symbol));
  if (opts.lanes !== "package") return byClass;
  const expand = (opts.expand ?? []).map((d) => trimTrailingSlashes(d.replace(/^\.\//, ""))).filter(Boolean);
  return (file, symbol) => {
    if (expand.some((d) => file === d || file.startsWith(`${d}/`))) return byClass(file, symbol);
    const dir = file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : ".";
    return `${dir}/`;
  };
}

const short = (symbol: string, title?: string): string => {
  if (symbol.startsWith("route:")) return symbol.slice("route:".length);
  return `${symbol.slice(lastPartStart(symbol, title))}()`;
};

type DataAccess = NonNullable<ProjectAnalysis["symbolDataAccess"]>;

/** Read off every link of the analysis: a caller walking more than one flow builds them once and hands them on. */
export interface SequenceRows {
  calls: ReadonlyMap<string, readonly SymbolLink[]>;
  access: ReadonlyMap<string, Readonly<DataAccess>>;
  /**
   * Per route that left rows to its handler, that handler (of a route declared twice, each) and the calls left (`callId`):
   * the way into it is no hop of `SequenceOptions.depth`, and the calls keep their room (`drawnOf`).
   */
  handled?: ReadonlyMap<string, { by: ReadonlySet<string>; calls: ReadonlySet<string> }>;
}

/** The hops a call costs a walk. */
export const hopsOf = (rows: SequenceRows, caller: string, callee: string): 0 | 1 => (rows.handled?.get(caller)?.by.has(callee) ? 0 : 1);

/** One call wherever it is recorded: its line and what it calls. */
const callId = (l: SymbolLink): string => `${l.sourceFile}\0${l.sourceLine}\0${keyOf(l.targetFile, l.targetSymbol)}`;

const byLine = (a: SymbolLink, b: SymbolLink): number => a.sourceLine - b.sourceLine || byOrdinal(a.targetSymbol, b.targetSymbol);

/**
 * What each function (`file::symbol`) does, as a sequence walks it: its calls by line — an import, a name handed on, a
 * decorator and a navigational edge are none — and the data it reaches. What the members of an instance it builds in place
 * do (`SymbolLink.ownInstance`) stands among its own, as a lambda's calls do; a callee it calls itself too is one row.
 * What the named handler of a route does is the handler's alone (`leaveToHandler`).
 */
export function sequenceRows(summary: ProjectAnalysis): SequenceRows {
  const calls = new Map<string, SymbolLink[]>();
  const built = new Map<string, Set<string>>();
  const isHandler = handlerLinks(summary);
  const handlersOf = new Map<string, Set<string>>();
  for (const l of summary.symbolLinks ?? []) {
    const k = keyOf(l.sourceFile, l.sourceSymbol);
    if (l.ownInstance) (built.get(k) ?? built.set(k, new Set()).get(k)!).add(keyOf(l.targetFile, l.targetSymbol));
    if (l.relation === "reference" || l.relation === "passes" || l.relation === "decorates" || l.sourceSymbol === "(reference)" || l.navigational) continue;
    (calls.get(k) ?? calls.set(k, []).get(k)!).push(l);
    if (isHandler(l)) (handlersOf.get(k) ?? handlersOf.set(k, new Set()).get(k)!).add(keyOf(l.targetFile, l.targetSymbol));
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
  const leaveCalls = leaveToHandler(calls, callId, isHandler);
  const leaveAccess = leaveToHandler(access, (d) => JSON.stringify([d.file, d.entity, d.datastore, d.access, d.sites.map((s) => [s.name, s.line])]));
  const handled = new Map<string, { by: ReadonlySet<string>; calls: ReadonlySet<string> }>();
  for (const [route, by] of handlersOf) {
    const left = leaveCalls(route, by);
    if (leaveAccess(route, by).size + left.size > 0) handled.set(route, { by, calls: left });
  }
  for (const list of calls.values()) list.sort(byLine);
  return { calls, access, handled };
}

/**
 * Whether a link leads from a route to the handler it names: the linker found it as such, or it stands on the line of a row
 * of the route map and is called by the name the row states, whole or without its class and parameters
 * (`ClubsController#sign`, `Club.sign(Card)`: `sign`). A handler written inline has no name and no link.
 */
function handlerLinks(summary: ProjectAnalysis): (l: SymbolLink) => boolean {
  const named = new Map<string, Set<string>>();
  for (const r of summary.routeMap ?? []) {
    if (!r.handler) continue;
    const at = `${r.filePath}\0${r.line}`;
    const names = named.get(at) ?? named.set(at, new Set()).get(at)!;
    names.add(r.handler);
    const plain = withoutArguments(r.handler);
    for (const part of plain.matchAll(/(?<![\w$])[\w$]/g)) names.add(plain.slice(part.index));
  }
  return (l) =>
    l.sourceSymbol.startsWith("route:") &&
    (l.strategy === "route-scan" || l.strategy === "route-component" || !!named.get(`${l.sourceFile}\0${l.sourceLine}`)?.has(l.callName));
}

/**
 * Takes from a route's rows the ones a handler of it has too. A route may carry the calls of its handler as its own (a
 * controller's action, an annotated method), and walked from both they would be drawn twice. What the handler has no row
 * for stays the route's: middleware, a filter, a call only the route's own controller resolves. So does the way to the handler
 * (`stays`), also where a handler of one line calls itself. Returns the ones taken. What a handler has is read once, however
 * many routes name it.
 */
function leaveToHandler<T>(rows: Map<string, T[]>, identity: (row: T) => string, stays: (row: T) => boolean = () => false): (route: string, handlers: ReadonlySet<string>) => ReadonlySet<string> {
  const known = new Map<string, ReadonlySet<string>>();
  const rowsOf = (handler: string): ReadonlySet<string> => known.get(handler) ?? known.set(handler, new Set((rows.get(handler) ?? []).map(identity))).get(handler)!;
  return (route, handlers) => {
    const others = [...handlers].filter((h) => h !== route);
    const own = rows.get(route) ?? [];
    const taken = new Set<string>();
    const kept = own.filter((row) => {
      if (stays(row)) return true;
      const id = identity(row);
      if (!others.some((h) => rowsOf(h).has(id))) return true;
      taken.add(id);
      return false;
    });
    if (taken.size > 0) rows.set(route, kept);
    return taken;
  };
}

/**
 * The calls of a function a diagram has room for: the first `cap`. The calls a route left to its handler (`left`) bring the
 * room they had there, the first `cap` of them by line, one site each: getters among the arguments of a call, or repeated
 * before it, must not push out the call that writes.
 */
function drawnOf(events: readonly DrawnCall[], cap: number, left?: ReadonlySet<string>): readonly DrawnCall[] {
  if (!left || events.length <= cap) return events.slice(0, cap);
  const brought = new Map<string, DrawnCall>();
  for (const e of events) if (left.has(callId(e.link)) && !brought.has(callId(e.link))) brought.set(callId(e.link), e);
  const room = new Set([...brought.values()].sort((a, b) => byLine(a.link, b.link)).slice(0, cap));
  return events.filter((e, i) => i < cap || room.has(e));
}

/** A sequence diagram from a seed symbol (`route:GET /x` in its file, or `Class.method`). */
export function buildSequence(summary: ProjectAnalysis, seed: { file: string; symbol: string; title: string }, opts: SequenceOptions = {}, rows = sequenceRows(summary)): string {
  const depth = opts.depth ?? 8;
  const titleOf: TitleOf = (file, symbol) => ownValue(summary.testFunctions, file)?.find((t) => t.symbol === symbol)?.title;
  const laneOf = laneRule(opts, titleOf);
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
  /** A function's calls as drawn: in run order with every site where the body is read (`opts.sources`), else one per link by line. */
  const callEvents = (file: string, symbol: string, links: SymbolLink[]): { events: DrawnCall[]; columnar: boolean } => {
    const src = opts.sources?.get(file);
    const range = routeSpans.get(`${file}::${symbol}`) ?? src?.functions.get(symbol);
    return src && range ? { events: callsInRunOrder(src, range, symbol, links), columnar: true } : { events: callsByLine(links), columnar: false };
  };

  // A walk that entered a shared component from one user leaves it through that user's bindings only (`usageGate`).
  const gate = usageGate(summary.symbolLinks ?? []);
  const walk = (file: string, symbol: string, level: number, path: Set<string>, state = "", left?: ReadonlySet<string>): void => {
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
    const shown = drawnOf(events, fanOut, left);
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
        say(here, to, `${wait}${short(l.targetSymbol, titleOf(l.targetFile, l.targetSymbol))} ↻ recursion`, arrow);
        continue;
      }
      // An HTTP hop into another tier says the request, not the method it lands in.
      const text = l.relation === "http" ? `HTTP ${l.callName}` : short(l.targetSymbol, titleOf(l.targetFile, l.targetSymbol));
      say(here, to, wait + text + (l.confidence === "AMBIGUOUS" ? " ?" : ""), arrow);
      const before = body.length;
      const hops = hopsOf(rows, key, callee);
      if (level + hops <= depth) walk(l.targetFile, l.targetSymbol, level + hops, new Set([...path, callee]), next.get(l), hops === 0 ? rows.handled?.get(key)?.calls : undefined);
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
export function sequenceFiles(summary: ProjectAnalysis, seed: { file: string; symbol: string }, opts: SequenceOptions = {}, rows = sequenceRows(summary)): string[] {
  const depth = opts.depth ?? 8;
  const files = new Set([seed.file]);
  const seen = new Set<string>();
  let frontier = [`${seed.file}::${seed.symbol}`];
  for (let level = 0; level < depth && frontier.length; level++) {
    const next: string[] = [];
    for (const k of frontier) {
      if (seen.has(k)) continue;
      seen.add(k);
      for (const l of rows.calls.get(k) ?? []) {
        files.add(l.targetFile);
        const callee = `${l.targetFile}::${l.targetSymbol}`;
        // The list being read grows by a callee that costs no hop.
        (hopsOf(rows, k, callee) === 0 ? frontier : next).push(callee);
      }
    }
    frontier = next;
  }
  return [...files];
}
