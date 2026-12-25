import type { FileAnalysis, FunctionInfo, HandedNeed, SymbolLink } from "../types/analysis.js";
import { bareSymbol, ownerIndex } from "./owner-paths.js";
import { SELF_HEADS } from "./typed-receivers.js";

/**
 * A node of the call graph per declaration, where a file declares one name several times: the overloads of a method,
 * two local functions of one name in two functions.
 *
 * Links name such a function by its bare name, so a walk over them passes through one node for all of them and a caller of
 * `start()` inherits what only `start(Match)` does. `DeclarationNodes.split` rewrites the links for one walk: each end that
 * is one of several declarations gets a symbol of its own (the name with a marker, `declaredName` takes it off again), so
 * the walk stays as it is and its rows are put back together by the name. A name declared once, or several times under one
 * id (a declaration and its definition), keeps its symbol, and a project without any keeps its links array (`ONE_EACH`).
 *
 * - A link the dedupe folded further calls into (`SymbolLink.alsoAt`) leaves from the declaration around each of them.
 * - A declaration inside another of its name shares that one's node: the clauses of one function, not several functions.
 * - A call that settles on one overload (`SymbolLink.chosen`) reaches that one, any other may run each of them: one link to each.
 * - The declaration a call is written in is the innermost of the name around its line, else each of them.
 * - A declaration calling its own name with no link to show for it may run any of its siblings: a guess to each.
 */
export interface DeclarationNodes {
  /** The links with an end per declaration; `unlinked` is the confidence of the links to siblings nothing resolved. */
  split(links: readonly SymbolLink[], unlinked: SymbolLink["confidence"]): readonly SymbolLink[];
  /** The symbols that stand for `symbol` at `line` of `file`: more than one where the line does not tell the declaration. */
  at(file: string, symbol: string, line?: number, column?: number): readonly string[];
}

/** No name is declared twice: every symbol is its own node. */
export const ONE_EACH: DeclarationNodes = { split: (links) => links, at: (_file, symbol) => [symbol] };

const MARK = "\u0003";
/** A name declared more often than this in one file (a minified bundle's `e`) stays one node. */
const MAX_DECLARATIONS = 64;
/** The name of a symbol `DeclarationNodes` made: itself where it is none. */
export const declaredName = (symbol: string): string => {
  const i = symbol.indexOf(MARK);
  return i < 0 ? symbol : symbol.slice(0, i);
};

/** Whether two keys are declarations of one name in one file: a step between them is no step to the reader, who sees the name. */
export const oneName = (a: string, b: string): boolean => a.includes(MARK) && b.includes(MARK) && declaredName(a) === declaredName(b);

/** The neighbours of each key that are declarations of its own name; a key without any is not in it. */
export function besides(neighbours: ReadonlyMap<string, readonly string[]>): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [key, all] of neighbours) {
    if (!key.includes(MARK)) continue;
    const own = all.filter((other) => oneName(key, other));
    if (own.length > 0) out.set(key, own);
  }
  return out;
}

/** The symbol of the function a need belongs to. */
export const ownerSymbol = (nodes: DeclarationNodes, { owner }: HandedNeed): string => nodes.at(owner.file, owner.symbol, owner.line)[0]!;

interface Declaration {
  /** The symbol of its node; declarations of one id share it. */
  node: string;
  /** Its id without the parameters: what its overloads share and a namesake elsewhere in the file does not. */
  family: string;
  line: number;
  endLine: number;
  column?: number;
  endColumn?: number;
  calls: FunctionInfo["calls"];
}

/** Whether a call in a method of `owner` names `leaf` on the caller's own class: bare, or on the word for itself (`self.init(club)`, `this?.init(club)`, `Club.this.init()`). */
function callsOwn(callName: string, leaf: string, owner: string): boolean {
  if (callName === leaf) return true;
  if (!callName.endsWith(leaf)) return false;
  const parts = callName.split(/\.|->|::/);
  if (parts.pop() !== leaf) return false;
  const self = parts.pop()?.replace(/[?!]/g, "");
  // `Club.this` is the instance of the class it names, which in a nested class may be the outer one.
  return self !== undefined && SELF_HEADS.has(self) && (parts.length === 0 || (parts.length === 1 && parts[0] === owner));
}

/** Whether `inner` stands on the lines of `outer`, and `outer` on more of them. */
function encloses(outer: FunctionInfo, inner: FunctionInfo): boolean {
  const [end, innerEnd] = [outer.endLine ?? outer.line, inner.endLine ?? inner.line];
  return outer.line <= inner.line && innerEnd <= end && (outer.line < inner.line || innerEnd < end);
}

/** The declarations of the names a file declares under more than one id; undefined for most files. */
function severalOf(a: FileAnalysis): Map<string, Declaration[]> | undefined {
  const byName = new Map<string, FunctionInfo[]>();
  const seen = new Set<string>();
  const add = (name: string, fn: FunctionInfo): void => {
    const place = `${name}\0${fn.line}\0${fn.column ?? ""}`;
    if (seen.has(place)) return;
    seen.add(place);
    (byName.get(name) ?? byName.set(name, []).get(name)!).push(fn);
  };
  for (const f of a.functions ?? []) add(f.name, f);
  for (const c of a.classes ?? []) for (const m of c.methods ?? []) add(`${c.name}.${m.name}`, m);
  const twice = [...byName].filter(([, fns]) => fns.length > 1 && fns.length <= MAX_DECLARATIONS);
  if (twice.length === 0) return undefined;
  const index = ownerIndex(a);
  const out = new Map<string, Declaration[]>();
  for (const [name, fns] of twice) {
    const own = fns.map((f) => index.functionSymbol(name, f.line, f.column));
    // The outermost around each: the further clauses of a function are read inside the first, which spans them all.
    const ids = fns.map((f, i) => {
      const around = fns.map((_, j) => j).filter((j) => j !== i && encloses(fns[j]!, f));
      return own[around.length > 0 ? around.reduce((a, b) => (encloses(fns[b]!, fns[a]!) ? b : a)) : i]!;
    });
    const distinct = [...new Set(ids)];
    if (distinct.length < 2) continue;
    out.set(name, fns.map((f, i) => ({
      node: `${name}${MARK}${distinct.indexOf(ids[i]!)}`, family: bareSymbol(ids[i]!), line: f.line, endLine: f.endLine ?? f.line,
      ...(f.column !== undefined ? { column: f.column, endColumn: f.endColumn } : {}), calls: f.calls ?? [],
    })));
  }
  return out.size > 0 ? out : undefined;
}

const nodesOf = (declarations: readonly Declaration[]): string[] => [...new Set(declarations.map((d) => d.node))];

/** The table for one run: built once, asked for each walk. */
export function declarationNodes(analyses: readonly FileAnalysis[]): DeclarationNodes {
  const files = new Map<string, Map<string, Declaration[]>>();
  for (const a of analyses) {
    const several = severalOf(a);
    if (several) files.set(a.filePath, several);
  }
  if (files.size === 0) return ONE_EACH;

  const holding = (declarations: readonly Declaration[], line?: number, column?: number): readonly Declaration[] => {
    if (line === undefined) return declarations;
    const holds = (d: Declaration): boolean => d.line <= line && line <= d.endLine
      && (column === undefined || d.column === undefined || d.endColumn === undefined || ((d.line < line || d.column <= column) && (line < d.endLine || column < d.endColumn)));
    const around = declarations.filter(holds);
    if (around.length === 0) return declarations;
    const size = Math.min(...around.map((d) => d.endLine - d.line));
    return around.filter((d) => d.endLine - d.line === size);
  };
  const at = (file: string, symbol: string, line?: number, column?: number): readonly string[] => {
    const declarations = files.get(file)?.get(symbol);
    return declarations ? nodesOf(holding(declarations, line, column)) : [symbol];
  };
  const reached = (l: SymbolLink): readonly string[] => {
    const declarations = files.get(l.targetFile)?.get(l.targetSymbol);
    if (!declarations) return [l.targetSymbol];
    const starting = declarations.filter((d) => d.line === l.targetLine);
    const exact = starting.find((d) => d.column === l.targetColumn) ?? starting[0];
    if (!exact) return nodesOf(declarations);
    if (l.chosen) return [exact.node];
    return nodesOf(declarations.filter((d) => d.family === exact.family));
  };

  return {
    at,
    split(links, unlinked) {
      const out: SymbolLink[] = [];
      const linked = new Set<string>();
      for (const l of links) {
        const here = files.get(l.sourceFile)?.has(l.sourceSymbol);
        if (here) linked.add(`${l.sourceFile}\0${l.sourceSymbol}\0${l.sourceLine}\0${l.callName}`);
        if (!here && !files.get(l.targetFile)?.has(l.targetSymbol)) { out.push(l); continue; }
        const targets = reached(l);
        const from = at(l.sourceFile, l.sourceSymbol, l.sourceLine, l.sourceColumn);
        for (const sourceSymbol of from) for (const targetSymbol of targets) out.push({ ...l, sourceSymbol, targetSymbol });
        if (!here || !l.alsoAt) continue;
        // The calls of its other declarations folded into the link, each as sure as its own row was.
        const told = new Map(from.map((symbol) => [symbol, l.confidence]));
        for (const place of l.alsoAt) {
          linked.add(`${l.sourceFile}\0${l.sourceSymbol}\0${place.line}\0${l.callName}`);
          for (const sourceSymbol of at(l.sourceFile, l.sourceSymbol, place.line, place.column)) {
            const known = told.get(sourceSymbol);
            if (told.has(sourceSymbol) && (known !== "AMBIGUOUS" || place.confidence === "AMBIGUOUS")) continue;
            told.set(sourceSymbol, place.confidence);
            for (const targetSymbol of targets) out.push({ ...l, sourceSymbol, targetSymbol, sourceLine: place.line, confidence: place.confidence });
          }
        }
      }
      for (const [file, names] of files) {
        for (const [name, declarations] of names) {
          const path = name.split(".");
          const leaf = path.at(-1)!;
          const owner = path.at(-2) ?? "";
          for (const d of declarations) {
            const open = d.calls.find((c) => callsOwn(c.name, leaf, owner) && !c.passed && !c.boundLocally && !linked.has(`${file}\0${name}\0${c.line}\0${c.name}`));
            if (!open) continue;
            for (const other of declarations) {
              if (other.node === d.node || other.family !== d.family) continue;
              out.push({
                sourceFile: file, sourceSymbol: d.node, sourceLine: open.line, callName: open.name, targetFile: file, targetSymbol: other.node,
                targetLine: other.line, confidence: unlinked, relation: "calls", resolvedBy: "text",
              });
            }
          }
        }
      }
      return out;
    },
  };
}
