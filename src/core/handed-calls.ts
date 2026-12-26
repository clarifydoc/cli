import type { FlowStep, FlowGraph } from "./value-flow-arrivals.js";
import type { HandedNeed, SymbolLink } from "../types/analysis.js";
import { ONE_EACH, ownerSymbol, type DeclarationNodes } from "./declaration-nodes.js";
import { edgeKey, keyOf } from "./symbol-graph.js";

/**
 * Which callers of a function hand it the function it calls through a parameter.
 *
 * `save(block) { block() }` runs what each of its callers hands in, so the call graph's edge `save → writeClub` is a fact
 * about `save` and says nothing of one caller. The value-flow solver knows more: which argument of which call holds
 * `writeClub`. `handedNeeds` states that in a table of needs the link names a row of (`SymbolLink.handed`), `handedCalls`
 * reads both for the walks that go from a function back to its callers (the data-flow reach, the transitive throws).
 */

/** What the walks need beside the graph. */
export interface HandedGraph extends FlowGraph {
  /** Whether everything a cell holds is known: something, none of it dropped for being too much, and nothing that may be there without a name. */
  told: (cell: number) => boolean;
  /** Whether the function `inner` is `outer` or written inside it (both as `ownerOf` spells a function). */
  within: (inner: string, outer: string) => boolean;
  /** Whether running `held` may run `target`: an override of the method held, another overload of its name. */
  mayRun: (held: number, target: number) => boolean;
  /** The function a call site is written in, as `ownerOf` spells it. */
  callerOf: (site: string) => string;
  /** Whether the function calls the same callee again with arguments the solver did not bind. */
  unread: (site: string) => boolean;
  /** Whether every call of a function is among these sites. */
  everyCall: (owner: string, sites: { has(site: string): boolean }) => boolean;
  /** The place of a call site as a link names it (`handedSite`). */
  placeOf: (site: string) => string;
  /** The graph symbol of a function. */
  symbolOf: (owner: string) => { file: string; symbol: string; line: number };
}

/** Places visited at most for all the cells of one file; past it a link states no need. */
const PLACES_PER_FILE = 200_000;
/** Open calls remembered at most, as in `arrivals`. */
const DEPTH = 4;

/** The place a call stands at, as a link and `HandedNeed.sites` both name it. */
export const handedSite = (file: string, line: number, call: string): string => `${file}\0${line}\0${call}`;

/** What one call says of a function its callee needs: it hands it over, hands what its own caller must hand it, hands something else, or nothing known. */
type Handing = "hands" | "other" | HandedNeed | undefined;

/** Several calls read as one: one that hands it over is enough, and only when each hands something else does none. */
function combined(all: readonly Handing[]): Handing {
  if (all.includes("hands")) return "hands";
  const needs = new Set(all.filter((h) => typeof h === "object"));
  if (needs.size > 0) return needs.size === 1 ? [...needs][0] : undefined;
  return all.length > 0 && all.every((h) => h === "other") ? "other" : undefined;
}

/** Several arguments of one call read as one: only when each hands something else does the call. */
function among(all: readonly Handing[]): Handing {
  return all.includes(undefined) ? undefined : combined(all);
}

interface OpenCall { callee: string; site: string }

/**
 * The question for one solve: the callers that hand `target` to the function around `cell`, or undefined where the
 * function holds it whoever calls it (its own table, a field, a default) or the walk is too long to say. Each need is
 * added to `table`, which numbers it: solves that share a table never share a number. The needs of this solve start at `first`.
 */
export function handedNeeds(graph: HandedGraph, table: HandedNeed[], first: number): (cell: number, target: number, holder: string) => HandedNeed | undefined {
  interface Into { plain: FlowStep[]; bySite: Map<string, FlowStep[]> }
  let into: Map<number, Into> | undefined;
  const spent = new Map<string, number>();
  const walked = new Map<string, readonly number[] | null | undefined>();
  const needs = new Map<string, HandedNeed>();
  /** The needs each call of their owner answers with something else. */
  const nowhere = new Set<HandedNeed>();

  /** The parameters of `holder` (or of a function around it) `target` arrives in at `start`: null where it does not come from them alone, undefined where the walk is too long. */
  const entries = (start: number, target: number, holder: string): readonly number[] | null | undefined => {
    const key = `${start}\0${target}\0${holder}`;
    if (walked.has(key)) return walked.get(key);
    const answer = walk(start, target, holder);
    walked.set(key, answer);
    return answer;
  };
  const walk = (start: number, target: number, holder: string): readonly number[] | null | undefined => {
    const file = graph.fileOf(start);
    const before = spent.get(file) ?? 0;
    const formals = new Set<number>();
    const seen = new Set<string>();
    const queue: Array<{ cell: number; open: readonly OpenCall[] }> = [];
    const visit = (cell: number, calls: readonly OpenCall[]): void => {
      const owner = graph.ownerOf(cell);
      let end = calls.length;
      while (end > 0 && calls[end - 1]!.callee !== owner) end--;
      const open = end === calls.length ? calls : calls.slice(0, end);
      const key = [cell, ...open.flatMap((o) => [o.callee, o.site])].join("\0");
      if (seen.has(key)) return;
      seen.add(key);
      queue.push({ cell, open });
    };
    const settle = (answer: readonly number[] | null | undefined): readonly number[] | null | undefined => {
      spent.set(file, before + queue.length);
      return answer;
    };
    visit(start, []);
    for (let i = 0; i < queue.length; i++) {
      if (before + i >= PLACES_PER_FILE) return settle(undefined);
      const { cell, open } = queue[i]!;
      // Written here by name, or read from a place any call may have written: whoever calls the holder runs it.
      if (graph.ownerOf(cell) === undefined || graph.seeds.get(cell)?.includes(target)) return settle(null);
      const steps = into!.get(cell);
      if (!steps) continue;
      const run = open[open.length - 1];
      const older = graph.outlives(cell) === "yes";
      for (const step of steps.plain) {
        if (!graph.held(step.from)?.has(target)) continue;
        if (older) return settle(null);
        visit(step.from, step.result ? [...open, { callee: step.callee!, site: step.site! }].slice(-DEPTH) : open);
      }
      if (run) {
        for (const step of steps.bySite.get(run.site) ?? []) if (graph.held(step.from)?.has(target)) visit(step.from, open.slice(0, -1));
        continue;
      }
      const entered = [...steps.bySite.values()].flat().find((step) => graph.held(step.from)?.has(target));
      if (!entered) continue;
      if (!graph.within(holder, entered.callee!)) return settle(null);
      formals.add(cell);
    }
    return settle(formals.size > 0 ? [...formals].sort((a, b) => a - b) : null);
  };

  /** The parameter of `holder` (or of a function around it) a cell stands for whole, through locals that hold nothing else. */
  const parameterOf = (cell: number, holder: string): number | undefined => {
    let at = cell;
    for (let hops = 0; hops < DEPTH; hops++) {
      const steps = into!.get(at);
      if (!steps || graph.seeds.has(at) || graph.outlives(at) === "yes" || graph.ownerOf(at) === undefined) return undefined;
      if (steps.plain.length === 0) return graph.within(holder, graph.ownerOf(at)!) ? at : undefined;
      if (steps.plain.length > 1 || steps.bySite.size > 0 || steps.plain[0]!.result) return undefined;
      at = steps.plain[0]!.from;
    }
    return undefined;
  };
  /** What an argument `target` never arrives in says: what the caller's own caller hands it where it is a parameter, else something else where all it holds is known. */
  const besides = (cell: number, target: number, holder: string): Handing => {
    const formal = parameterOf(cell, holder);
    // Nobody hands `target` to that parameter, or it would arrive: each caller says something else, or nothing.
    if (formal !== undefined) {
      const need = needOf([formal], target);
      if (!need || nowhere.has(need)) return need && "other";
      need.unknown = true;
      return need;
    }
    return graph.told(cell) && ![...graph.held(cell)!].some((t) => graph.mayRun(t, target)) ? "other" : undefined;
  };

  const needOf = (formals: readonly number[], target: number): HandedNeed | undefined => {
    const owner = graph.ownerOf(formals[0]!)!;
    if (formals.some((f) => graph.ownerOf(f) !== owner)) return undefined;
    const key = `${target}\0${formals.join()}`;
    const known = needs.get(key);
    if (known) return known;
    const need: HandedNeed = { id: table.length, inSolve: table.length - first, owner: graph.symbolOf(owner), sites: {} };
    table.push(need);
    // Kept before its sites are read: a function that hands its parameter on to itself needs what it needs.
    needs.set(key, need);
    const sites = new Map<string, FlowStep[]>();
    for (const f of formals) for (const [site, args] of into!.get(f)?.bySite ?? []) sites.set(site, [...(sites.get(site) ?? []), ...args]);
    const says = new Map<string, Handing[]>();
    for (const [site, args] of sites) {
      const place = graph.placeOf(site);
      const list = says.get(place) ?? says.set(place, []).get(place)!;
      const handing = args.filter((s) => graph.held(s.from)?.has(target));
      if (handing.length === 0) {
        const every = new Set(args.map((s) => s.to)).size === formals.length;
        list.push(every && !graph.unread(site) ? among(args.map((s) => besides(s.from, target, graph.callerOf(site)))) : undefined);
      }
      for (const s of handing) {
        const from = entries(s.from, target, graph.callerOf(site));
        list.push(from ? needOf(from, target) : from === null ? "hands" : undefined);
      }
    }
    let elsewhere = says.size > 0 && graph.everyCall(owner, sites);
    for (const [place, list] of says) {
      const one = combined(list);
      if (one) need.sites[place] = typeof one === "object" ? one.id : one;
      if (one !== "other" && one !== need) elsewhere = false;
    }
    if (elsewhere) nowhere.add(need);
    return need;
  };

  return (cell, target, holder) => {
    if (!into) {
      into = new Map();
      for (const s of graph.steps) {
        const cellInto = into.get(s.to) ?? into.set(s.to, { plain: [], bySite: new Map() }).get(s.to)!;
        if (s.site === undefined || s.result) cellInto.plain.push(s);
        else (cellInto.bySite.get(s.site) ?? cellInto.bySite.set(s.site, []).get(s.site)!).push(s);
      }
    }
    const formals = entries(cell, target, holder);
    return formals ? needOf(formals, target) : undefined;
  };
}

/** The needs of a graph's edges, and what each caller says of them. */
export interface HandedCalls {
  /** Whether any edge has a need: without one a walk behaves as if there were none. */
  readonly active: boolean;
  /** The need of the edge caller → callee: absent where one of its links states none. */
  needOf(caller: string, callee: string): HandedNeed | undefined;
  /** The `file::symbol` key of the function that takes what is needed. */
  ownerOf(need: HandedNeed): string;
  /** What `caller`, calling the need's owner, hands it. */
  handing(need: HandedNeed, caller: string): Handing;
}

/**
 * The rows of `table` the links name (`SymbolLink.handed`), by the `file::symbol` keys of the call graph; `nodes` where the
 * links carry a symbol per declaration.
 */
export function handedCalls(links: readonly SymbolLink[], table: readonly HandedNeed[], nodes: DeclarationNodes = ONE_EACH): HandedCalls {
  /** The needs of an implementing method as the requirement above it has them, by the key of the requirement. */
  const lifted = new Map<HandedNeed, { root: HandedNeed; key: string }>();
  const ownerOf = (need: HandedNeed): string => lifted.get(need)?.key ?? keyOf(need.owner.file, ownerSymbol(nodes, need));
  const needs = new Map<string, HandedNeed | null>();
  // The ends of those edges: most edges of the graph have neither, which is told without building their key.
  const callers = new Set<string>();
  const callees = new Set<string>();
  for (const l of links) {
    if (l.handed === undefined) continue;
    const [from, to] = [keyOf(l.sourceFile, l.sourceSymbol), keyOf(l.targetFile, l.targetSymbol)];
    callers.add(from);
    callees.add(to);
    needs.set(edgeKey(from, to), table[l.handed]!);
  }
  if (needs.size === 0) return { active: false, needOf: () => undefined, ownerOf, handing: () => undefined };
  /** The places each caller calls a function some need belongs to. */
  const places = new Map<string, string[]>();
  const owners = new Set<string>();
  const known = new Set<HandedNeed>();
  /** The requirements each method implements, by its key. */
  const above = new Map<string, Map<string, SymbolLink>>();
  for (const l of links) {
    if (l.strategy !== "interface-fanout") continue;
    const to = keyOf(l.targetFile, l.targetSymbol);
    (above.get(to) ?? above.set(to, new Map()).get(to)!).set(keyOf(l.sourceFile, l.sourceSymbol), l);
  }
  const lifts = new Map<HandedNeed, Map<string, HandedNeed>>();
  /**
   * `need` as the requirement at `key` has it, which `need`'s owner implements. A call of the requirement hands the owner its
   * arguments, and the solver states them under the place of that call, so the sites are the same.
   */
  const lift = (need: HandedNeed, key: string, link: SymbolLink): HandedNeed => {
    const root = lifted.get(need)?.root ?? need;
    const all = lifts.get(root) ?? lifts.set(root, new Map()).get(root)!;
    const made = all.get(key);
    if (made) return made;
    const id = -1 - lifted.size;
    const up: HandedNeed = { id, inSolve: id, owner: { file: link.sourceFile, symbol: link.sourceSymbol, line: link.sourceLine }, sites: root.sites };
    all.set(key, up);
    lifted.set(up, { root, key });
    return up;
  };
  const said = (need: HandedNeed, place: string): Handing => {
    const says = need.sites[place];
    return typeof says === "number" ? table[says] : says;
  };
  const note = (need: HandedNeed): void => {
    if (known.has(need)) return;
    known.add(need);
    owners.add(ownerOf(need));
    for (const [key, link] of above.get(ownerOf(need)) ?? []) note(lift(need, key, link));
    for (const s of Object.values(need.sites)) if (typeof s === "number") note(table[s]!);
  };
  for (const need of needs.values()) if (need) note(need);
  for (const l of links) {
    const to = keyOf(l.targetFile, l.targetSymbol);
    if (!callees.has(to) && !owners.has(to)) continue;
    const edge = edgeKey(keyOf(l.sourceFile, l.sourceSymbol), to);
    const need = needs.get(edge);
    if (need && l.handed !== need.id) needs.set(edge, null);
    if (owners.has(to) && l.strategy !== "interface-fanout") (places.get(edge) ?? places.set(edge, []).get(edge)!).push(handedSite(l.sourceFile, l.sourceLine, l.callName));
  }
  return {
    active: true,
    needOf: (caller, callee) => (callers.has(caller) && callees.has(callee) ? needs.get(edgeKey(caller, callee)) ?? undefined : undefined),
    ownerOf,
    handing: (need, caller) => {
      const at = places.get(edgeKey(caller, ownerOf(need)));
      const requirement = at ? undefined : above.get(ownerOf(need))?.get(caller);
      return requirement ? lift(need, caller, requirement) : combined((at ?? []).map((p) => said(need, p)));
    },
  };
}
