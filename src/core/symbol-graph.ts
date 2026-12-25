import type { Confidence, SymbolLink } from "../types/analysis.js";

/**
 * Shared symbol-call-graph primitives — the adjacency builder and BFS used by
 * both the cross-tier trace-impact pass (trace-impact.ts) and the transitive
 * data-access propagation pass (data-flow-reach.ts). Extracted so the two walk
 * the SAME edges (regular symbol links plus the synthetic HTTP/MQ links) with
 * one implementation rather than two subtly-diverging copies.
 *
 * A graph node is a `file::symbol` key; edges are directed caller → callee
 * (`forward`) with the transpose in `reverse`.
 */

export const keyOf = (file: string, symbol: string): string => `${file}::${symbol}`;
/** The file part of a `file::symbol` key. */
export const fileOf = (key: string): string => key.slice(0, key.indexOf("::"));

/** The symbol call graph as adjacency lists over `file::symbol` keys. */
export interface SymbolAdjacency {
  /** caller key → callee keys */
  forward: Map<string, string[]>;
  /** callee key → caller keys */
  reverse: Map<string, string[]>;
  /** file path → the set of symbol keys declared/linked in it */
  symbolsByFile: Map<string, Set<string>>;
  /**
   * `edgeKey(caller, callee)` → the strongest confidence of the links that
   * make the edge. A walk that must not lean on a name guess (AMBIGUOUS:
   * `unique-global*`, `route-scan`) asks it per edge.
   */
  confidence: Map<string, Confidence>;
  /** `edgeKey(caller, callee)` → the line in the caller of its first call to the callee. */
  callLine: Map<string, number>;
}

/** Key of the directed edge caller → callee in `SymbolAdjacency.confidence`. */
export const edgeKey = (from: string, to: string): string => `${from}\u0000${to}`;

const CONFIDENCE_RANK: Record<Confidence, number> = { EXTRACTED: 2, INFERRED: 1, AMBIGUOUS: 0 };

/** The weaker of two confidences — a path is only as sure as its weakest link. */
export function weakest(a: Confidence, b: Confidence): Confidence {
  return CONFIDENCE_RANK[a] <= CONFIDENCE_RANK[b] ? a : b;
}

/** Comparator: stronger confidence first. */
export function strongerFirst(a: Confidence, b: Confidence): number {
  return CONFIDENCE_RANK[b] - CONFIDENCE_RANK[a];
}

/**
 * Build forward + reverse adjacency (and a per-file symbol index) from the
 * project's symbol links, de-duplicating parallel edges. Behavior is identical
 * to the inline builder trace-impact.ts previously used.
 */
/** One adjacency per links array (and length): the trace impact and the finding and pattern entries read the same links. */
const ADJACENCY = new WeakMap<readonly SymbolLink[], { length: number; adjacency: SymbolAdjacency }>();

/** The links' adjacency, built once per array; callers read it and never change it. */
export function buildSymbolAdjacency(symbolLinks: readonly SymbolLink[]): SymbolAdjacency {
  const hit = ADJACENCY.get(symbolLinks);
  if (hit && hit.length === symbolLinks.length) return hit.adjacency;
  const adjacency = buildAdjacency(symbolLinks);
  ADJACENCY.set(symbolLinks, { length: symbolLinks.length, adjacency });
  return adjacency;
}

function buildAdjacency(symbolLinks: readonly SymbolLink[]): SymbolAdjacency {
  const forward = new Map<string, string[]>();
  const reverse = new Map<string, string[]>();
  const symbolsByFile = new Map<string, Set<string>>();
  const addSym = (file: string, key: string): void => {
    let set = symbolsByFile.get(file);
    if (!set) symbolsByFile.set(file, (set = new Set()));
    set.add(key);
  };
  const edgeSeen = new Set<string>();
  const confidence = new Map<string, Confidence>();
  const callLine = new Map<string, number>();
  for (const l of symbolLinks) {
    const src = keyOf(l.sourceFile, l.sourceSymbol);
    const tgt = keyOf(l.targetFile, l.targetSymbol);
    addSym(l.sourceFile, src);
    addSym(l.targetFile, tgt);
    const ck = edgeKey(src, tgt);
    const prev = confidence.get(ck);
    const conf = l.confidence ?? "INFERRED";
    if (!callLine.has(ck)) callLine.set(ck, l.sourceLine);
    if (prev === undefined) confidence.set(ck, conf);
    else if (strongerFirst(conf, prev) < 0) confidence.set(ck, conf);
    // NUL separator (`edgeKey`): file paths/symbols may contain spaces but
    // never NUL, so the (src, tgt) dedup key can't collide across distinct edges.
    if (edgeSeen.has(ck)) continue;
    edgeSeen.add(ck);
    let f = forward.get(src);
    if (!f) forward.set(src, (f = []));
    f.push(tgt);
    let r = reverse.get(tgt);
    if (!r) reverse.set(tgt, (r = []));
    r.push(src);
  }
  return { forward, reverse, symbolsByFile, confidence, callLine };
}

/**
 * BFS over an adjacency map from a set of roots; calls `visit()` for every key
 * reached (roots included). Cycle-safe via a visited set; visits in
 * shortest-path (breadth) order.
 */
export function bfs(
  roots: Iterable<string>,
  adj: Map<string, string[]>,
  visit: (key: string) => void,
  gate?: UsageGate,
): void {
  if (gate?.active) {
    gatedBfs(roots, adj, visit, gate);
    return;
  }
  const visited = new Set<string>();
  const queue: string[] = [];
  for (const r of roots) {
    if (!visited.has(r)) {
      visited.add(r);
      queue.push(r);
    }
  }
  let qi = 0;
  while (qi < queue.length) {
    const k = queue[qi++]!;
    visit(k);
    for (const next of adj.get(k) ?? []) {
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }
}

/**
 * `bfs` under a usage gate: nodes are keyed by symbol and gate state, so a walk that entered a shared child from one
 * user leaves it only through that user's bindings. `visit` is called once per symbol.
 */
function gatedBfs(roots: Iterable<string>, adj: Map<string, string[]>, visit: (key: string) => void, gate: UsageGate): void {
  // Nodes without a state (most of them) in one set; a symbol's states in a set of their own, no node strings built.
  const plain = new Set<string>();
  const stated = new Map<string, Set<string>>();
  const mark = (key: string, state: string): boolean => {
    if (!state) {
      if (plain.has(key)) return false;
      plain.add(key);
      return true;
    }
    let states = stated.get(key);
    if (!states) stated.set(key, (states = new Set()));
    if (states.has(state)) return false;
    states.add(state);
    return true;
  };
  const seen = new Set<string>();
  const queue: Array<[string, string]> = [];
  for (const r of roots) if (mark(r, "")) queue.push([r, ""]);
  let qi = 0;
  while (qi < queue.length) {
    const [k, state] = queue[qi++]!;
    if (!seen.has(k)) {
      seen.add(k);
      visit(k);
    }
    for (const next of adj.get(k) ?? []) {
      const to = gate.forward(state, k, next);
      if (to !== null && mark(next, to)) queue.push([next, to]);
    }
  }
}

/**
 * Context-sensitive reach through dispatches back to a component's user.
 *
 * A child's emit, callback-prop call or dialog close is one link per binding
 * (`SymbolLink.viaUsage`), but a call graph has one node per function: a walk
 * that enters a shared `<ConfirmDialog>` from `ClubPage` and leaves through its
 * `confirm` would reach every page's handler. The gate keeps the walk's last
 * cross-file entry and lets it leave a child file through a bound link only
 * back to a file binding it there. A handler drilled through middle components
 * (`viaUsage[].through`) holds the walk to the whole chain: the forward state
 * keeps the files the walk came through while each is such a middle, and the
 * reverse state keeps the sites above the middle the walk must still pass. A file that uses
 * the child — imports it, calls into it through a template ref
 * (`dialogRef.value.close()`), or binds any of its events — is one instance's
 * parent: a walk entering from it leaves only through that file's own
 * bindings, and through none when it binds that event nowhere. A subclass is
 * the child itself, not a user. Only a file with no such evidence is an
 * unknown instance (nothing to tell the bindings apart by, so all of them
 * stay). A walk that starts inside the child has no entry and takes every
 * binding.
 *
 * States are opaque strings, `""` for none, so a walk keys its visited set by
 * node and state (`stateNode`); with no bound link in the project every state
 * is `""` and a walk behaves exactly as without the gate.
 */
export interface UsageGate {
  /** Whether any link carries binding sites. */
  readonly active: boolean;
  /** Whether the link caller → callee is a dispatch back to a component's user (it carries binding sites). */
  bound(caller: string, callee: string): boolean;
  /** The state after the forward step caller → callee, or null when the gate refuses it. */
  forward(state: string, caller: string, callee: string): string | null;
  /** The state after the reverse step callee → caller (a walk from effects back to entries), or null when refused. */
  reverse(state: string, callee: string, caller: string): string | null;
}

/** A node of a gated walk: the key, and its state when there is one. */
export const stateNode = (key: string, state: string): string => (state ? `${key}\u0001${state}` : key);
/** The `file::symbol` key of a `stateNode`. */
export const nodeKey = (node: string): string => {
  const i = node.indexOf("\u0001");
  return i < 0 ? node : node.slice(0, i);
};

/** What the gate reads of a link: its ends and binding sites (a summary read back from disk has the same). */
type GateLink = Pick<SymbolLink, "sourceFile" | "sourceSymbol" | "targetFile" | "targetSymbol" | "viaUsage"> & {
  /** Read only to tell a file using a child (an import, a template-ref call) from one merely calling it. */
  readonly strategy?: string;
  readonly relation?: string;
};
const GATES = new WeakMap<readonly GateLink[], { length: number; gate: UsageGate }>();
const OPEN_GATE: UsageGate = { active: false, bound: () => false, forward: () => "", reverse: () => "" };

/** The links' usage gate, built once per array. */
export function usageGate(symbolLinks: readonly GateLink[]): UsageGate {
  const hit = GATES.get(symbolLinks);
  if (hit && hit.length === symbolLinks.length) return hit.gate;
  const gate = symbolLinks.some((l) => l.viaUsage?.length) ? buildUsageGate(symbolLinks) : OPEN_GATE;
  GATES.set(symbolLinks, { length: symbolLinks.length, gate });
  return gate;
}

function buildUsageGate(symbolLinks: readonly GateLink[]): UsageGate {
  // Edge → its binding chains (each the site's file, then the files of its `through` sites); an edge one link states
  // no binding for is open to every entry.
  const bound = new Map<string, string[][] | null>();
  for (const l of symbolLinks) {
    const ek = edgeKey(keyOf(l.sourceFile, l.sourceSymbol), keyOf(l.targetFile, l.targetSymbol));
    const prev = bound.get(ek);
    if (prev === null) continue;
    if (!l.viaUsage?.length) {
      bound.set(ek, null);
      continue;
    }
    const chains = prev ?? [];
    for (const u of l.viaUsage) {
      const chain = [u.file, ...(u.through ?? []).map((t) => t.file)];
      if (!chains.some((c) => c.length === chain.length && c.every((f, i) => f === chain[i]))) chains.push(chain);
    }
    bound.set(ek, chains);
  }
  // Child file → every file using it: binding something of it, importing it, or calling into it through a template ref.
  const users = new Map<string, Set<string>>();
  const use = (child: string, file: string): void => {
    (users.get(child) ?? users.set(child, new Set()).get(child)!).add(file);
  };
  const chainsOf = new Map<string, string[][]>();
  // A file a drilled chain holds below its outer end: a walk that entered it must remember where it came from.
  const middles = new Set<string>();
  for (const [ek, chains] of bound) {
    if (!chains) continue;
    chainsOf.set(ek, chains);
    const child = fileOf(ek.slice(0, ek.indexOf("\u0000")));
    for (const c of chains) {
      use(child, c[0]!);
      for (let i = 1; i < c.length; i++) {
        use(c[i - 1]!, c[i]!);
        middles.add(c[i - 1]!);
      }
    }
  }
  if (chainsOf.size === 0) return OPEN_GATE;
  // Files whose forward state is ever read: a child some bound link leaves, or a chain's middle. Anywhere else the
  // state says nothing a later step checks, so it is dropped and a symbol is walked once, not once per entry file.
  // Caller → callee → chains: a walk looks a step up without building its edge key.
  const chainsBy = new Map<string, Map<string, string[][]>>();
  const boundFrom = new Set<string>();
  for (const [ek, chains] of chainsOf) {
    const cut = ek.indexOf("\u0000");
    const caller = ek.slice(0, cut);
    let byCallee = chainsBy.get(caller);
    if (!byCallee) chainsBy.set(caller, (byCallee = new Map()));
    byCallee.set(ek.slice(cut + 1), chains);
    boundFrom.add(fileOf(caller));
  }
  const stateful = new Set<string>([...middles, ...boundFrom]);
  // A subclass is the child itself, not a user of it: `TransferDialog extends EditDialog` is the instance its opener binds.
  const extending = new Set<string>();
  for (const l of symbolLinks) if (l.strategy === "inheritance" && l.sourceFile !== l.targetFile) extending.add(`${l.targetFile}\u0000${l.sourceFile}`);
  for (const l of symbolLinks) {
    if (l.sourceFile === l.targetFile || !users.has(l.targetFile) || extending.has(`${l.targetFile}\u0000${l.sourceFile}`)) continue;
    if (l.relation === "reference" || l.strategy === "reference" || l.strategy === "dispatch:template-ref" || l.strategy === "dispatch:renders" || l.strategy === "dispatch:renders-open") use(l.targetFile, l.sourceFile);
  }
  // A user spreading props or listeners into the child states no binding to be held to: it keeps taking every one.
  const open = new Set<string>();
  for (const l of symbolLinks) if (l.strategy === "dispatch:renders-open" && users.has(l.targetFile)) open.add(`${l.targetFile}\u0000${l.sourceFile}`);
  // A file the walk entered `child` from that states nothing to hold it to: it uses the child nowhere, or spreads into it.
  const escapes = (child: string, entry: string): boolean => !users.get(child)?.has(entry) || open.has(`${child}\u0000${entry}`);
  // Whether a walk inside `child`, entered from `entries[0]` (which it entered from `entries[1]`, …), leaves through a
  // link bound at `chains`: some chain names the entry, and each file further up the walk names the chain's next site
  // (or states nothing to hold it to there).
  const admits = (child: string, entries: readonly string[], chains: readonly string[][]): boolean => {
    if (escapes(child, entries[0]!)) return true;
    return chains.some((c) => {
      if (c[0] !== entries[0]) return false;
      for (let i = 1; i < c.length && i < entries.length; i++) {
        if (c[i] === entries[i]) continue;
        return escapes(c[i - 1]!, entries[i]!);
      }
      return true;
    });
  };
  // Forward state: `<child file>\u0002<file it was entered from>\u0002<the file that one was entered from>…` — deeper
  // entries kept only while the file before them is a drilled chain's middle.
  // Reverse state: `<child file>\u0002<chains, \u0003-joined, each file \u0004-joined>` — the bindings the walk left the
  // child by, each with the sites above it that the walk must still pass.
  const encode = (chains: readonly string[][]): string => chains.map((c) => c.join("\u0004")).sort().join("\u0003");
  // A walk asks the same few questions millions of times: parsed states, entry pairs and admissions are kept.
  const files = new Map<string, string>();
  const fileOfKey = (key: string): string => {
    let file = files.get(key);
    if (file === undefined) files.set(key, (file = fileOf(key)));
    return file;
  };
  const parsed = new Map<string, string[]>();
  const pairs = new Map<string, Map<string, string>>();
  const pairState = (to: string, from: string): string => {
    let byFrom = pairs.get(to);
    if (!byFrom) pairs.set(to, (byFrom = new Map()));
    let st = byFrom.get(from);
    if (st === undefined) byFrom.set(from, (st = `${to}\u0002${from}`));
    return st;
  };
  const admitted = new Map<readonly string[][], Map<string, boolean>>();
  const admitsState = (child: string, parts: readonly string[], state: string, chains: readonly string[][]): boolean => {
    let byState = admitted.get(chains);
    if (!byState) admitted.set(chains, (byState = new Map()));
    let ok = byState.get(state);
    if (ok === undefined) byState.set(state, (ok = admits(child, parts.slice(1), chains)));
    return ok;
  };
  return {
    active: true,
    bound: (caller, callee) => chainsOf.has(edgeKey(caller, callee)),
    forward(state, caller, callee) {
      const from = fileOfKey(caller);
      const to = fileOfKey(callee);
      // No entry yet: nothing to check, and the state says only where a stateful file was entered from.
      if (!state) return from === to || !stateful.has(to) ? "" : pairState(to, from);
      let parts = parsed.get(state);
      if (!parts) parsed.set(state, (parts = state.split("\u0002")));
      // The walk is inside the file the state names: its entries (`parts[1]`, …) hold the walk to their bindings.
      const inChild = parts[0] === from && parts.length > 1;
      const chains = boundFrom.has(from) ? chainsBy.get(caller)?.get(callee) : undefined;
      if (chains && inChild && !admitsState(from, parts, state, chains)) return null;
      if (from === to) return state;
      if (!stateful.has(to)) return "";
      if (chains || !inChild || !middles.has(from)) return pairState(to, from);
      const stack = [to, from];
      for (let i = 1; i < parts.length && middles.has(stack[stack.length - 1]!); i++) stack.push(parts[i]!);
      return stack.join("\u0002");
    },
    reverse(state, callee, caller) {
      const from = fileOf(caller);
      const at = fileOf(callee);
      // Leaving the child for a file above: allowed through a binding that file states, or when it states none to hold
      // it to; a drilled binding then holds the walk to the next site up the chain.
      let carried = "";
      if (state) {
        const i = state.indexOf("\u0002");
        const child = state.slice(0, i);
        if (from !== child) {
          const chains = state.slice(i + 1).split("\u0003").map((c) => c.split("\u0004"));
          const named = chains.filter((c) => c[0] === from);
          if (named.length === 0) {
            if (!escapes(child, from)) return null;
          } else if (named.every((c) => c.length > 1)) {
            carried = `${from}\u0002${encode(named.map((c) => c.slice(1)))}`;
          }
        }
      }
      const chains = chainsOf.get(edgeKey(caller, callee));
      if (chains) return `${from}\u0002${encode(chains)}`;
      return from === at ? state : carried;
    },
  };
}
