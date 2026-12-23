import type { ApiRouteLink, CallArgOrigin, CallInfo, Confidence, FileAnalysis, FunctionInfo, ParamOrigin, PropBinding, RouteInfo, ScreenInfo, SymbolLink, ValueStep } from "../types/analysis.js";
import { byOrdinal } from "./ordinal.js";
import { linkStandsFor } from "./symbol-dedup.js";

/**
 * Which value feeds a slot of an API call's URL — the screen's route
 * parameter, a literal, or nothing the analysis can name — followed back from
 * the call through the functions that hand it on (`ProjectAnalysis.paramOrigins`).
 *
 *   pages/ClubPage.tsx    const { id } = useParams();  useClub(Number(id))   ← route-param `id`
 *   hooks/useClub.ts      useClub(id)            → api.getClub(id)           arg 0
 *   api/clubs.ts          getClub(id)            → http.get(`/clubs/${id}`)  slot `id`
 *   ClubsController       GET /api/clubs/{id}    param id: Long, route
 *
 * Language-agnostic: the plugins report where each call's arguments come from
 * (`CallInfo.argOrigins`); this joins them over the symbol links. Value-flow
 * lite, not taint analysis: no tracking through reassigned variables, a call
 * the linker did not resolve ends the walk as `unknown`. A value the plugin
 * states is derived from a known one (`CallArgOrigin.derivation`: a property
 * of a record read off a store the value keys, what a function returns for
 * it) keeps that origin, the steps named (`ParamOrigin.derivation`, INFERRED)
 * — a function step only when it links to a project function, and a record
 * only when a property of it is read; otherwise the origin is `unknown`.
 *
 * Covers each `${slot}` that is a whole path segment or query value of the URL, and each `{slot}` of a
 * generated SDK operation whose descriptor spreads its own parameter (`DataSourceInfo.pathValues`). The walk
 * goes back from the call's enclosing function through its callers' `CallInfo.argOrigins`, by parameter name and,
 * for an object argument, the property (`field: "path.id"`); eight deep, sixteen per slot; a dispatch link ends
 * the walk; a call recorded twice is one site; a destructured parameter binds its own name. A component's `prop`
 * origin goes on to the URL value the route rendering it hands that prop (`RouteInfo.propsFromRoute`) and to the
 * value each parent's markup binds (`FileAnalysis.propBindings`, stated through `ast.propBindings`, the tag
 * resolved among the files the parent imports, barrel re-exports followed to the declaring file,
 * `throughBarrels`, three deep). A record handed whole or spread stands for the property a mutation callback
 * takes; a record in a URL slot is `unknown`; a member of what a composable returns for it needs the linked
 * function to state how it derives from that parameter (`FunctionInfo.derivedLocals`). The pass also reports the
 * backend route parameter a slot binds (segments aligned from the end of the joined route).
 */

const MAX_DEPTH = 8;
const MAX_PER_SLOT = 16;

interface Fn {
  file: string;
  symbol: string;
  fn: FunctionInfo;
}

type Step = NonNullable<ParamOrigin["derivation"]>[number];

const RANK: Record<Confidence, number> = { EXTRACTED: 2, INFERRED: 1, AMBIGUOUS: 0 };
const weakest = (a: Confidence, b: Confidence): Confidence => (RANK[a] <= RANK[b] ? a : b);

/** `${id}`, `${encodeURIComponent(slug)}`, `${String(n)}`, `${this.props.match.params.id}`. */
const SLOT = /\$\{\s*(?:(?:encodeURIComponent|encodeURI|encode|String|Number)\s*\(\s*)?([A-Za-z_$][\w$.]*)\s*\)?\s*\}/g;
/** An OpenAPI path template's placeholder (`/clubs/{id}`), filled from a request object (`DataSourceInfo.pathValues`). */
const BRACE_SLOT = /(?<!\$)\{([A-Za-z_$][\w$]*)\}/g;
/** A slot that reads the router itself: a route parameter (or query value) at the call. */
const DIRECT = /^(?:this\.)?(?:props\.)?(?:match\.params|\$route\.params)\.([\w$]+)$/;
const DIRECT_QUERY = /^(?:this\.)?\$route\.query\.([\w$]+)$/;
/** A slot that reads the component's own prop (`${props.clubId}`). */
const DIRECT_PROP = /^(?:this\.)?props\.([\w$]+)$/;

export function computeParamOrigins(input: {
  analyses: readonly FileAnalysis[];
  symbolLinks: readonly SymbolLink[];
  apiRouteLinks: readonly ApiRouteLink[];
  routes: ReadonlyArray<RouteInfo & { filePath?: string }>;
  screens: readonly ScreenInfo[];
  /** File → the files it imports: where a markup binding's component tag resolves. */
  componentGraph?: Readonly<Record<string, readonly string[]>>;
}): ParamOrigin[] {
  const { analyses } = input;
  if (!analyses.some((a) => hasOrigins(a))) return [];
  const byFile = new Map(analyses.map((a) => [a.filePath, a]));
  const fnsOf = new Map<string, Fn[]>();
  const fnAt = (file: string): Fn[] => {
    let list = fnsOf.get(file);
    if (!list) {
      const a = byFile.get(file);
      list = a ? [...a.functions.map((fn) => ({ file, symbol: fn.name, fn })), ...a.classes.flatMap((c) => c.methods.map((m) => ({ file, symbol: `${c.name}.${m.name}`, fn: m })))] : [];
      fnsOf.set(file, list);
    }
    return list;
  };
  const fnNamed = (file: string, symbol: string) => fnAt(file).find((f) => f.symbol === symbol);
  const innermost = (file: string, line: number): Fn | undefined => {
    let best: Fn | undefined;
    for (const f of fnAt(file)) {
      if (f.fn.name.startsWith("<") || line < f.fn.line || line > f.fn.endLine) continue;
      if (!best || f.fn.endLine - f.fn.line < best.fn.endLine - best.fn.line) best = f;
    }
    return best;
  };
  const callersOf = new Map<string, SymbolLink[]>();
  const linked = new Set(input.symbolLinks.map((l) => `${l.sourceFile}\0${l.sourceSymbol}\0${l.sourceLine}\0${l.callName}`));
  for (const l of input.symbolLinks) {
    if (l.relation === "reference" || l.navigational || l.sourceSymbol.startsWith("(")) continue;
    const k = `${l.targetFile}::${l.targetSymbol}`;
    const list = callersOf.get(k) ?? callersOf.set(k, []).get(k)!;
    list.push(l);
    // One link stands for every call of that name in its caller (`load(params.id, page)` and
    // `load(params.id)`): each other site handing on known values is a caller of its own.
    if ((l.relation ?? "calls") !== "calls" || l.strategy?.startsWith("dispatch:")) continue;
    const site = fnNamed(l.sourceFile, l.sourceSymbol)?.fn.calls.find((c) => c.line === l.sourceLine && c.name === l.callName);
    if (!site) continue;
    for (const c of fnNamed(l.sourceFile, l.sourceSymbol)!.fn.calls) {
      if (c === site || c.name !== site.name || c.key !== site.key || !c.argOrigins || linked.has(`${l.sourceFile}\0${l.sourceSymbol}\0${c.line}\0${c.name}`)) continue;
      list.push({ ...l, sourceLine: c.line });
    }
  }
  const screensOf = new Map<string, ScreenInfo[]>();
  for (const s of input.screens) (screensOf.get(s.filePath) ?? screensOf.set(s.filePath, []).get(s.filePath)!).push(s);
  const linkOf = new Map<string, ApiRouteLink>();
  for (const l of input.apiRouteLinks) if (!linkOf.has(`${l.source}:${l.sourceLine}`)) linkOf.set(`${l.source}:${l.sourceLine}`, l);
  const routeAt = new Map<string, RouteInfo & { filePath?: string }>();
  for (const r of input.routes) if (r.filePath) routeAt.set(`${r.filePath}:${r.line}`, r);

  // Many tags name the same component through the same barrel: each is followed once.
  const barrelHits = new Map<string, string>();
  const viaBarrel = (file: string, name: string): string => {
    const key = `${file}\0${name}`;
    let hit = barrelHits.get(key);
    if (hit === undefined) barrelHits.set(key, (hit = throughBarrels(file, name, byFile, input.componentGraph)));
    return hit;
  };
  // A component's props: what each parent's markup binds them to, and what the route rendering it hands them.
  const rendering = new Map<string, Array<RouteInfo & { filePath?: string }>>();
  for (const r of input.routes) {
    if (r.kind !== "frontend" || !r.propsFromRoute || !r.componentPath) continue;
    // The component as a file, or as the router file imports it (`component: ClubView`).
    const router = r.filePath ? byFile.get(r.filePath) : undefined;
    const file = byFile.has(r.componentPath) ? r.componentPath : router ? childFile(router, r.componentPath.replace(/^.*\//, "").replace(/\.\w+$/, ""), input.componentGraph?.[router.filePath] ?? [], viaBarrel) : null;
    if (file) (rendering.get(file) ?? rendering.set(file, []).get(file)!).push(r);
  }
  const boundTo = new Map<string, Array<{ file: string; binding: PropBinding }>>();
  for (const a of analyses) {
    for (const b of a.propBindings ?? []) {
      const child = childFile(a, b.component, input.componentGraph?.[a.filePath] ?? [], viaBarrel);
      if (child) (boundTo.get(`${child}\0${b.prop}`) ?? boundTo.set(`${child}\0${b.prop}`, []).get(`${child}\0${b.prop}`)!).push({ file: a.filePath, binding: b });
    }
  }

  /** The call of `link` in its source function, by line and name. */
  const callOf = (link: SymbolLink): CallInfo | undefined => {
    const src = fnNamed(link.sourceFile, link.sourceSymbol);
    const leaf = (link.callName ?? "").split(".").pop();
    return src?.fn.calls.find((c) => c.line === link.sourceLine && (!leaf || c.name.split(".").pop() === leaf) && linkStandsFor(link, c))
      ?? src?.fn.calls.find((c) => c.line === link.sourceLine);
  };

  // The function a call at a line links to: what a derivation's function step names (`helper(props.id)` inside `computed(…)`).
  const callTargets = new Map<string, Set<string>>();
  for (const l of input.symbolLinks) {
    if ((l.relation ?? "calls") !== "calls" || !l.callName || l.sourceSymbol.startsWith("(")) continue;
    const k = `${l.sourceFile}\0${l.sourceLine}\0${l.callName.split(".").pop()}`;
    (callTargets.get(k) ?? callTargets.set(k, new Set()).get(k)!).add(`${l.targetFile}\0${l.targetSymbol}`);
  }
  const targetOf = (file: string, line: number, name: string): { file: string; symbol: string } | undefined => {
    const hits = callTargets.get(`${file}\0${line}\0${name.split(".").pop()}`);
    if (hits?.size !== 1) return undefined;
    const [target, symbol] = [...hits][0]!.split("\0") as [string, string];
    return { file: target, symbol };
  };
  /**
   * The steps of an argument's derivation in `file`, resolved: a function step
   * names the project function its call links to — null when it links to none
   * (a library's function proves nothing) — and a lookup the store its head holds.
   */
  const resolveSteps = (steps: readonly ValueStep[] | undefined, file: string, nested = 0): Step[] | null => {
    const out: Step[] = [];
    for (const step of steps ?? []) {
      if (step.kind === "helper") {
        const target = targetOf(file, step.line, step.name);
        if (!target) return null;
        // A data query's options function: what the query returns derives from the value only where the
        // function's fetch passes it on (`queryFn: () => getClub(id)`), not when the id only keys the cache.
        if (step.query && !handsParam(fnNamed(target.file, target.symbol)?.fn, step.index)) return null;
        out.push({ ...step, file, target });
      } else if (step.kind === "returned") {
        // A composable's member: followed only where the composable states how it derives from that parameter.
        const target = targetOf(file, step.line, step.name);
        const fn = target ? fnNamed(target.file, target.symbol)?.fn : undefined;
        const local = fn?.returnedMembers?.find((m) => m.key === step.key)?.local;
        const derived = local && !fn!.returnedSpreads?.length ? fn!.derivedLocals?.find((d) => d.local === local && d.param === step.index) : undefined;
        if (!derived || nested >= 3) return null;
        const inner = resolveSteps(derived.derivation, target!.file, nested + 1);
        if (!inner) return null;
        // The member is a ref: `.value` is its value (a template reads it unwrapped).
        const field = step.field?.replace(/^value(?:\.|$)/, "") || undefined;
        if (field) {
          const last = inner[inner.length - 1];
          // A property of the parameter's own value, or of what the composable's step does not say is a record.
          if (last?.kind !== "lookup" && last?.kind !== "helper") return null;
          inner[inner.length - 1] = { ...last, field: last.field ? `${last.field}.${field}` : field };
        }
        const { field: _read, ...member } = step;
        out.push({ ...member, file, target: target! }, ...inner);
      } else {
        const target = step.from && step.fromLine ? targetOf(file, step.fromLine, step.from) : undefined;
        out.push({ ...step, file, ...(target ? { target } : {}) });
      }
    }
    return out;
  };

  /** Does the function hand its parameter `index` (as it is, or a value built from it) to a call? */
  const handsParam = (fn: FunctionInfo | undefined, index: number): boolean =>
    !!fn?.calls.some((c) => c.argOrigins?.some((a) => a.origin.kind === "param" && a.origin.index === index));

  type Leaf = { origin: ParamOrigin["origin"]; hops: ParamOrigin["hops"]; via: Step[]; confidence: Confidence };

  /**
   * The argument a call hands for parameter `field` of what it is asked about:
   * the argument (or its property) itself, else a whole record looked up by a
   * known value whose property this is (`mutateAsync(club.value)` for `id`).
   */
  const argFor = (args: readonly CallArgOrigin[] | undefined, lands: (a: CallArgOrigin) => boolean, field: string | undefined): CallArgOrigin | undefined => {
    const own = args?.find((a) => lands(a) && a.field === field);
    if (own || !field || field.includes(".")) return own;
    const whole = args?.find((a) => lands(a) && a.field === undefined && fieldless(a.derivation));
    if (!whole) return undefined;
    const last = whole.derivation![whole.derivation!.length - 1] as Extract<ValueStep, { kind: "lookup" | "returned" }>;
    return { ...whole, derivation: [...whole.derivation!.slice(0, -1), { ...last, field: last.field ? `${last.field}.${field}` : field }] };
  };

  /**
   * Where argument `arg` of the call at `site` (in function `caller`) comes
   * from: a leaf, or on up through the caller's own callers. `wholeField`:
   * the property asked for of a whole parameter the argument is (`club` for `club.id`).
   */
  const follow = (arg: CallArgOrigin, site: { file: string; line: number }, caller: Fn | undefined, wholeField: string | undefined, nestedInvoke: boolean, depth: number, seen: Set<string>, hops: ParamOrigin["hops"], via: Step[], confidence: Confidence, out: Leaf[]): void => {
    const unknown = (): void => void out.push({ origin: { kind: "unknown", file: site.file, line: site.line }, hops, via, confidence });
    const steps = resolveSteps(arg.derivation, site.file);
    if (!steps) return unknown();
    const v = [...steps, ...via];
    const conf = steps.length ? weakest(confidence, "INFERRED") : confidence;
    const o = arg.origin;
    switch (o.kind) {
      case "param": {
        const at = caller ? caller.fn.params.findIndex((p) => p.name === o.name) : -1;
        // A callback written in place (a held function: `mutationFn: (body) => add(gameId, body)`) sees its writer's
        // parameters: the one the name binds is the function around the callback's own lines.
        if (caller && at < 0 && depth < MAX_DEPTH && caller.fn.name.startsWith("<") && caller.fn.name !== "<setup>") {
          const writer = innermost(site.file, caller.fn.line);
          const outer = writer ? writer.fn.params.findIndex((p) => p.name === o.name) : -1;
          if (writer && outer >= 0) return walk(writer, outer, wholeField, depth + 1, seen, hops, v, conf, out);
        }
        if (!caller || at < 0 || depth >= MAX_DEPTH) return unknown();
        return walk(caller, at, wholeField, depth + 1, seen, hops, v, conf, out);
      }
      case "literal":
        return void out.push({ origin: { kind: "literal", value: o.value, file: site.file, line: site.line }, hops, via: v, confidence: conf });
      case "prop":
        return propOrigins(site.file, o.name, site.line, depth + 1, seen, hops, v, conf, out);
      case "invoked":
        if (!caller || nestedInvoke || depth >= MAX_DEPTH) return unknown();
        return invoked(caller, o.via, o.index, o.field, 0, depth + 1, seen, hops, v, conf, out);
      case "route-param":
      case "query-param":
        return void out.push({ origin: urlOrigin(o.kind, o.name, site.file, site.line), hops, via: v, confidence: conf });
      default:
        // A server's merged request value, or an object's field, is no screen's URL.
        return unknown();
    }
  };

  /** Every origin of parameter `index` of `target` — or of its property `field` — through its callers. */
  const walk = (target: Fn, index: number, field: string | undefined, depth: number, seen: Set<string>, hops: ParamOrigin["hops"], via: Step[], confidence: Confidence, out: Leaf[]): void => {
    const key = `${target.file}::${target.symbol}#${index}${field ? `.${field}` : ""}`;
    if (seen.has(key) || out.length >= MAX_PER_SLOT * 4) return;
    seen.add(key);
    const callers = (callersOf.get(`${target.file}::${target.symbol}`) ?? []).slice().sort((a, b) => byOrdinal(a.sourceFile, b.sourceFile) || a.sourceLine - b.sourceLine);
    // A call recorded twice — as a function's own and as a hook callback's data source (`onMounted(() => load(id))`,
    // the module's `<setup>` too) — is one site: the record naming no function of the file is its copy.
    const siteOf = (l: SymbolLink) => `${l.sourceFile}\0${l.sourceLine}\0${l.callName}`;
    const ownSites = new Set(callers.filter((l) => fnNamed(l.sourceFile, l.sourceSymbol)).map(siteOf));
    for (const link of callers) {
      if (ownSites.has(siteOf(link)) && !fnNamed(link.sourceFile, link.sourceSymbol)) continue;
      const call = callOf(link);
      const conf = weakest(confidence, link.confidence ?? "INFERRED");
      const hop = { file: link.sourceFile, symbol: link.sourceSymbol, line: link.sourceLine, arg: index, ...(field ? { field } : {}) };
      // A framework dispatch (an emitted event, a bus message) hands its arguments on by its own rules, not by position.
      const dispatched = link.strategy?.startsWith("dispatch:") ?? false;
      // An argument handed by name lands on the parameter of that name.
      const lands = (a: CallArgOrigin) => (a.param !== undefined ? a.param === target.fn.params[index]?.name : a.index === index);
      const arg = dispatched ? undefined : argFor(call?.argOrigins, lands, field);
      const site = { file: link.sourceFile, line: link.sourceLine };
      if (!arg) {
        out.push({ origin: { kind: "unknown", ...site }, hops: [hop, ...hops], via, confidence: conf });
        continue;
      }
      follow(arg, site, fnNamed(link.sourceFile, link.sourceSymbol), undefined, false, depth, seen, [hop, ...hops], via, conf, out);
    }
  };

  /**
   * A callback a library invokes (`mutationFn: ({ id }) => …` inside `owner`)
   * receives what its invoker is handed: the calls named one of `via`
   * (`mutation.mutateAsync({ id })`) linked to `owner` — or to a function that
   * returns what `owner` builds, up the callers with no such call of their own
   * (`deleteClubOptions` → `useDeleteClub` → the screen) — then on as any argument.
   */
  const invoked = (owner: Fn, invokers: readonly string[], index: number, field: string | undefined, up: number, depth: number, seen: Set<string>, hops: ParamOrigin["hops"], via: Step[], confidence: Confidence, out: Leaf[]): void => {
    const key = `${owner.file}::${owner.symbol}!${index}${field ? `.${field}` : ""}`;
    if (seen.has(key) || up > 3 || out.length >= MAX_PER_SLOT * 4) return;
    seen.add(key);
    const callers = (callersOf.get(`${owner.file}::${owner.symbol}`) ?? []).slice().sort((a, b) => byOrdinal(a.sourceFile, b.sourceFile) || a.sourceLine - b.sourceLine);
    const invokes = (l: SymbolLink) => invokers.includes((l.callName ?? "").split(".").pop() ?? "");
    const invokingCallers = new Set(callers.filter(invokes).map((l) => `${l.sourceFile}::${l.sourceSymbol}`));
    for (const link of callers) {
      const conf = weakest(confidence, link.confidence ?? "INFERRED");
      if (invokes(link)) {
        // The invoker's argument at `index` (or its property `field`) is the callback's.
        const call = callOf(link);
        const hop = { file: link.sourceFile, symbol: link.sourceSymbol, line: link.sourceLine, arg: index, ...(field ? { field } : {}) };
        const site = { file: link.sourceFile, line: link.sourceLine };
        // The property itself, else the whole argument it is read off (`mutateAsync(club)` for `club.id`).
        const own = argFor(call?.argOrigins, (a) => a.index === index, field);
        const whole = own || !field ? undefined : call?.argOrigins?.find((a) => a.index === index && a.field === undefined && a.origin.kind === "param");
        const arg = own ?? whole;
        const caller = fnNamed(link.sourceFile, link.sourceSymbol);
        if (!arg || !caller) {
          out.push({ origin: { kind: "unknown", ...site }, hops: [hop, ...hops], via, confidence: conf });
          continue;
        }
        follow(arg, site, caller, whole ? field : undefined, true, depth, seen, [hop, ...hops], via, conf, out);
        continue;
      }
      // A caller that only builds or hands on what `owner` returns: its own callers invoke it.
      if (invokingCallers.has(`${link.sourceFile}::${link.sourceSymbol}`)) continue;
      const caller = fnNamed(link.sourceFile, link.sourceSymbol);
      if (caller) invoked(caller, invokers, index, field, up + 1, depth, seen, [{ file: link.sourceFile, symbol: link.sourceSymbol, line: link.sourceLine, arg: index, ...(field ? { field } : {}) }, ...hops], via, conf, out);
    }
  };

  /**
   * Prop `prop` of the component in `file`: the URL value the route rendering
   * it hands that prop (Vue Router `props`), and the value each parent's markup
   * binds to it — followed further up when that is the parent's own prop.
   */
  const propOrigins = (file: string, prop: string, line: number, depth: number, seen: Set<string>, hops: ParamOrigin["hops"], via: Step[], confidence: Confidence, out: Leaf[]): void => {
    // Per read: two calls of one function in a component each reach the prop (`<setup>` and `handleUpdate`).
    const key = `${file}::prop:${prop}@${line}`;
    if (seen.has(key) || depth > MAX_DEPTH || out.length >= MAX_PER_SLOT * 4) return;
    seen.add(key);
    let found = false;
    for (const r of rendering.get(file) ?? []) {
      const given = r.propsFromRoute === true
        ? (namesParam(r.path, prop) ? { kind: "route-param" as const, name: prop } : undefined)
        : r.propsFromRoute?.find((e) => e.prop === prop);
      if (!given) continue;
      found = true;
      const screen = (screensOf.get(file) ?? []).find((s) => s.routePath === r.path) ?? screensOf.get(file)?.[0];
      out.push({
        origin: { kind: given.kind, name: given.name, file, line, ...(screen ? { screen: screen.name } : {}), routePath: r.path, ...(given.kind === "route-param" ? { inRoutePath: namesParam(r.path, given.name) } : {}) },
        hops: [{ file: r.filePath ?? file, symbol: `route:${r.path}`, line: r.line, arg: 0, field: prop }, ...hops],
        via,
        confidence,
      });
    }
    for (const { file: parent, binding } of (boundTo.get(`${file}\0${prop}`) ?? []).slice().sort((a, b) => byOrdinal(a.file, b.file) || a.binding.line - b.binding.line)) {
      found = true;
      const hop = { file: parent, symbol: `<${binding.component}>`, line: binding.line, arg: 0, field: prop };
      const o = binding.origin;
      // A markup binding's value is the parent's prop, a literal or a URL value: no function hands it on.
      if (o.kind === "prop" || o.kind === "literal" || o.kind === "route-param" || o.kind === "query-param") follow({ index: 0, origin: o, ...(binding.derivation ? { derivation: binding.derivation } : {}) }, { file: parent, line: binding.line }, undefined, undefined, true, depth, seen, [hop, ...hops], via, weakest(confidence, "INFERRED"), out);
      else out.push({ origin: { kind: "unknown", file: parent, line: binding.line }, hops: [hop, ...hops], via, confidence: weakest(confidence, "INFERRED") });
    }
    if (!found) out.push({ origin: { kind: "unknown", file, line }, hops, via, confidence });
  };
  /** A route or query value read in `file`, with the screen that file is and whether its route path names it. */
  const urlOrigin = (kind: "route-param" | "query-param", name: string, file: string, line: number): ParamOrigin["origin"] => {
    const own = screensOf.get(file) ?? [];
    const screen = (kind === "route-param" ? own.find((s) => s.routePath && namesParam(s.routePath, name)) : undefined) ?? own.find((s) => s.routePath) ?? own[0];
    const routePath = screen?.routePath ?? undefined;
    const inRoutePath = kind === "route-param" && routePath ? namesParam(routePath, name) : undefined;
    return { kind, name, file, line, ...(screen ? { screen: screen.name } : {}), ...(routePath ? { routePath } : {}), ...(inRoutePath !== undefined ? { inRoutePath } : {}) };
  };

  const rows: ParamOrigin[] = [];
  const emit = (sink: ParamOrigin["sink"], leaves: Leaf[], route: ParamOrigin["route"] | undefined, link: ApiRouteLink | undefined): void => {
    if (leaves.length === 0) return;
    for (const found of dedupe(leaves).slice(0, MAX_PER_SLOT)) {
      // A record looked up by the value, handed whole into the URL, is not the value.
      const last = found.via[found.via.length - 1];
      const leaf = last?.kind === "lookup" && !last.field ? { ...found, origin: { kind: "unknown" as const, file: last.file, line: last.line }, via: [] } : found;
      rows.push({
        sink,
        origin: leaf.origin,
        hops: leaf.hops,
        ...(leaf.via.length ? { derivation: leaf.via } : {}),
        ...(route ? { route } : {}),
        confidence: link ? weakest(leaf.confidence, link.confidence) : leaf.confidence,
      });
    }
  };
  for (const a of analyses) {
    for (const ds of a.dataSources ?? []) {
      if (ds.kind !== "api-call" || !ds.target || !(ds.target.includes("${") || ds.pathValues)) continue;
      const fn = innermost(a.filePath, ds.line);
      const link = linkOf.get(`${a.filePath}:${ds.line}`);
      for (const m of ds.target.matchAll(SLOT)) {
        const slot = m[1]!;
        // A value is a whole path segment or a query value (`/clubs/${id}`, `?season=${year}`);
        // a slot glued to other text (`/api${url}`) is a URL the caller composes, not a parameter.
        const before = ds.target[m.index! - 1];
        const after = ds.target[m.index! + m[0]!.length];
        if (!(before === "/" || before === "=") || !(after === undefined || after === "/" || after === "?" || after === "&" || after === "#")) continue;
        const sink = { file: a.filePath, line: ds.line, url: ds.target, slot };
        const leaves: Leaf[] = [];
        const direct = DIRECT.exec(slot) ?? DIRECT_QUERY.exec(slot);
        const ownProp = direct ? null : DIRECT_PROP.exec(slot);
        if (ownProp) {
          propOrigins(a.filePath, ownProp[1]!, ds.line, 0, new Set(), [], [], "EXTRACTED", leaves);
        } else if (direct) {
          leaves.push({ origin: urlOrigin(DIRECT.test(slot) ? "route-param" : "query-param", direct[1]!, a.filePath, ds.line), hops: [], via: [], confidence: "EXTRACTED" });
        } else {
          const at = fn && !slot.includes(".") ? fn.fn.params.findIndex((p) => p.name === slot) : -1;
          if (!fn || at < 0) continue; // a local or a member: not followed
          walk(fn, at, undefined, 0, new Set(), [], [], "EXTRACTED", leaves);
        }
        emit(sink, leaves, link ? routeParam(link, ds.target, m[0]!, routeAt) : undefined, link);
      }
      // A generated SDK's operation: `{id}` filled from its argument's `path` object.
      if (ds.pathValues && fn) {
        for (const m of ds.target.matchAll(BRACE_SLOT)) {
          const slot = m[1]!;
          const leaves: Leaf[] = [];
          walk(fn, ds.pathValues.index, `${ds.pathValues.field}.${slot}`, 0, new Set(), [], [], "EXTRACTED", leaves);
          emit({ file: a.filePath, line: ds.line, url: ds.target, slot }, leaves, link ? routeParam(link, ds.target, m[0]!, routeAt) : undefined, link);
        }
      }
    }
  }
  return rows;
}

/**
 * The file a markup tag renders, among the files the parent imports: the one
 * its import of that name points at, else the one file named like the tag.
 */
function childFile(a: FileAnalysis, tag: string, imported: readonly string[], follow: (file: string, name: string) => string): string | null {
  const hit = childFileOf(a, tag, imported);
  return hit ? follow(hit, pascalTag(tag)) : null;
}

/** A kebab-case tag as the component name it renders (`club-panel` → `ClubPanel`). */
function pascalTag(tag: string): string {
  return tag.includes("-") ? tag.replace(/(^|-)([a-z0-9])/g, (_m, _d, c: string) => c.toUpperCase()) : tag;
}

/**
 * Where a name a barrel forwards is declared: `export { ClubPanel } from './ClubPanel'` (renamed, or `export *`
 * whose one target declares the name), up to three barrels deep. A file that forwards nothing under the name is
 * the answer itself.
 */
function throughBarrels(file: string, name: string, byFile: ReadonlyMap<string, FileAnalysis>, graph: Readonly<Record<string, readonly string[]>> | undefined): string {
  let current = file;
  let wanted = name;
  for (let depth = 0; depth < 3; depth++) {
    const a = byFile.get(current);
    if (!a) return current;
    const imported = graph?.[current] ?? [];
    let next: string | null = null;
    for (const e of a.exports) {
      if (e.kind !== "re-export" || !e.source) continue;
      if (e.name === "*") {
        const targets = imported.filter((f) => resolvesTo(e.source!, f) && (byFile.get(f)?.exports.some((x) => x.name === wanted) || byFile.get(f)?.functions.some((fn) => fn.name === wanted)));
        if (next === null && targets.length === 1) next = targets[0]!;
      } else if (e.name === wanted) {
        const hits = imported.filter((f) => resolvesTo(e.source!, f));
        if (hits.length === 1) {
          next = hits[0]!;
          wanted = e.sourceName ?? wanted;
          break;
        }
      }
    }
    if (!next) return current;
    current = next;
  }
  return current;
}

/** A relative or aliased module specifier names this file (extension and `/index` left out). */
function resolvesTo(source: string, file: string): boolean {
  const stem = (f: string) => f.replace(/\.[\w]+$/, "");
  const tail = stem(source.replace(/^(?:\.\.?\/)+|^[@~]\/?/, ""));
  const s = stem(file);
  return s === tail || s.endsWith(`/${tail}`) || s.endsWith(`/${tail}/index`);
}

function childFileOf(a: FileAnalysis, tag: string, imported: readonly string[]): string | null {
  const name = pascalTag(tag);
  const source = a.imports.find((i) => i.specifiers.includes(name) || i.specifiers.includes(tag))?.source;
  if (source) {
    const hits = imported.filter((f) => resolvesTo(source, f));
    if (hits.length === 1) return hits[0]!;
  }
  const named = imported.filter((f) => f.replace(/\.[\w]+$/, "").split("/").pop() === name);
  return named.length === 1 ? named[0]! : null;
}

/**
 * A derivation ending in a record looked up whole (`clubStore.clubs[props.clubId]`, no property read), or a
 * composable's member read whole (`club.value`, `const { club } = useClub(…)`).
 */
function fieldless(steps: readonly ValueStep[] | undefined): boolean {
  const last = steps?.[steps.length - 1];
  return (last?.kind === "lookup" && !last.field) || (last?.kind === "returned" && (!last.field || last.field === "value"));
}

function hasOrigins(a: FileAnalysis): boolean {
  return a.functions.some((f) => f.calls.some((c) => c.argOrigins)) || a.classes.some((c) => c.methods.some((m) => m.calls.some((x) => x.argOrigins)));
}

/** One row per origin (and derivation): the shortest hop chain kept. */
function dedupe<T extends { origin: ParamOrigin["origin"]; hops: unknown[]; via: Step[] }>(leaves: T[]): T[] {
  const best = new Map<string, T>();
  for (const l of leaves) {
    const o = l.origin;
    const k = `${o.kind}|${"name" in o ? o.name : "value" in o ? o.value : ""}|${o.file}|${o.line}|${l.via.map((s) => `${s.kind}:${s.file}:${s.line}:${s.kind === "lookup" ? s.field ?? "" : `${s.name}.${s.kind === "returned" ? s.key ?? "" : s.field ?? ""}`}`).join(",")}`;
    const prev = best.get(k);
    if (!prev || l.hops.length < prev.hops.length) best.set(k, l);
  }
  return [...best.values()];
}

/** Does a client route path declare parameter `name` (`/clubs/:id`, `/@:username`, `[id]`, `{id}`)? */
function namesParam(routePath: string, name: string): boolean {
  return routePath.split("/").some((seg) => {
    const m = /:([\w$]+)\??$/.exec(seg) ?? /^\[(?:\.\.\.)?([\w$]+)\]$/.exec(seg) ?? /^\{([\w$]+)\}$/.exec(seg);
    return m?.[1] === name;
  });
}

/** Path segments of a URL as written: no scheme or host, no query, no trailing slash. */
function segments(url: string): string[] {
  return url.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, "").split(/[?#]/)[0]!.split("/").filter(Boolean);
}

/**
 * The route parameter a slot binds: the client's segment and the route's
 * aligned from the end (the base each side adds sits at the front), then the
 * route's declared binding and type for that name.
 */
function routeParam(link: ApiRouteLink, url: string, slotText: string, routeAt: Map<string, RouteInfo & { filePath?: string }>): ParamOrigin["route"] | undefined {
  const client = segments(url);
  const at = client.findIndex((s) => s.includes(slotText));
  if (at < 0) return undefined;
  const fromEnd = client.length - 1 - at;
  const routeSegs = segments(link.routePath);
  const seg = routeSegs[routeSegs.length - 1 - fromEnd];
  const name = seg ? /^(?::([\w$]+)\??|\{([\w$]+)(?::[^}]*)?\}|<(?:[\w]+:)?([\w$]+)>|\[(?:\.\.\.)?([\w$]+)\])$/.exec(seg) : null;
  const param = name ? (name[1] ?? name[2] ?? name[3] ?? name[4])! : null;
  if (!param) return undefined;
  const route = routeAt.get(`${link.target}:${link.targetLine}`);
  const declared = route?.params?.find((p) => p.name === param);
  return {
    file: link.target,
    line: link.targetLine,
    method: link.method,
    path: link.routePath,
    param,
    ...(declared?.binding ? { binding: declared.binding } : {}),
    ...(declared?.type ? { type: declared.type } : {}),
  };
}

/**
 * How a derived value comes from its origin, in words: `as clubStore.clubs[…].id`
 * for a store record's field, `through getSeasonIdFromClubId()` for a helper's result,
 * `through useClub().club` for a composable's member.
 */
export function describeDerivation(steps: ReadonlyArray<{ kind: string; object?: string; field?: string; name?: string; key?: string }> | undefined): string {
  return (steps ?? [])
    .map((s) => (s.kind === "lookup" ? `as ${s.object}[…]${s.field ? `.${s.field}` : ""}` : `through ${s.name}()${s.key ? `.${s.key}` : ""}${s.field ? `.${s.field}` : ""}`))
    .join(", ");
}
