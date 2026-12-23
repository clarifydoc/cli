import type { FileAnalysis, FunctionInfo } from "../types/analysis.js";

/** A place in a file as one number, ordered by line, then column. */
const place = (line: number, column: number): number => line * 1e8 + column;

/**
 * Same-named functions of one file whose lines meet: a minified bundle's `e`s, all on line 9. A name and a line do not say
 * which of them holds a call, so what is keyed by them (a call site, a value-flow cell) needs the function itself. Only
 * functions that state their columns (`FunctionInfo.column`) can be told apart; every other name keeps its plain symbol.
 */
export class LineTwins {
  /** `file\0symbol` → the twins of that symbol by start, with the furthest end up to each. */
  private readonly groups = new Map<string, { twins: FunctionInfo[]; reach: number[] }>();
  private readonly ids = new Map<FunctionInfo, string>();

  constructor(analyses: readonly FileAnalysis[]) {
    for (const a of analyses) {
      const named = new Map<string, FunctionInfo[]>();
      const placed = (fn: FunctionInfo): boolean => fn.column !== undefined && fn.endColumn !== undefined && fn.name !== "<setup>";
      const add = (symbol: string, fn: FunctionInfo): void => {
        const list = named.get(symbol);
        if (list) list.push(fn);
        else named.set(symbol, [fn]);
      };
      for (const f of a.functions) if (placed(f)) add(f.name, f);
      for (const c of a.classes) for (const m of c.methods) if (placed(m)) add(`${c.name}.${m.name}`, m);
      for (const [symbol, list] of named) if (list.length > 1) this.group(`${a.filePath}\0${symbol}`, symbol, list);
    }
  }

  private group(key: string, symbol: string, list: FunctionInfo[]): void {
    list.sort((x, y) => x.line - y.line || x.column! - y.column!);
    const twins: FunctionInfo[] = [];
    for (let i = 0; i < list.length; ) {
      // The functions from `i` on whose lines run into each other.
      let end = list[i]!.endLine;
      let j = i + 1;
      while (j < list.length && list[j]!.line <= end) end = Math.max(end, list[j++]!.endLine);
      const run = list.slice(i, j);
      // One function read twice (one span) is still one.
      if (run.some((f) => f.line !== run[0]!.line || f.column !== run[0]!.column)) twins.push(...run);
      i = j;
    }
    if (twins.length === 0) return;
    let furthest = 0;
    this.groups.set(key, { twins, reach: twins.map((f) => (furthest = Math.max(furthest, place(f.endLine, f.endColumn!)))) });
    for (const f of twins) this.ids.set(f, `${symbol}#${f.line}:${f.column}`);
  }

  /** The symbol what `fn` (named `symbol` in its file) holds is keyed by: `symbol` itself unless the function is a twin. */
  idOf(symbol: string, fn: FunctionInfo | null): string {
    return (fn && this.ids.get(fn)) ?? symbol;
  }

  /** Whether the function is one of several of its name that share lines. */
  isTwin(fn: FunctionInfo | null): boolean {
    return fn !== null && this.ids.has(fn);
  }

  /** The twin of `symbol` holding the place, innermost first; undefined where none does or the symbol has no twins. */
  private holding(file: string, symbol: string, line: number, column: number | undefined): FunctionInfo | undefined {
    const group = this.groups.get(`${file}\0${symbol}`);
    if (!group || column === undefined) return undefined;
    const at = place(line, column);
    let lo = 0;
    let hi = group.twins.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (place(group.twins[mid]!.line, group.twins[mid]!.column!) <= at) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo - 1; i >= 0 && group.reach[i]! > at; i--) {
      const f = group.twins[i]!;
      if (at < place(f.endLine, f.endColumn!)) return f;
    }
    return undefined;
  }

  /**
   * The ids of the functions a call of `callName` at a line of `symbol` can sit in: the twin holding the column, and without a
   * column (or outside every twin) each twin that makes such a call, or the plain symbol where there is none.
   */
  idsAt(file: string, symbol: string, line: number, column: number | undefined, callName: string): readonly string[] {
    const group = this.groups.get(`${file}\0${symbol}`);
    if (!group) return [symbol];
    const holder = this.holding(file, symbol, line, column);
    if (holder) return [this.idOf(symbol, holder)];
    const callers = group.twins.filter((f) => f.line <= line && line <= f.endLine && f.calls.some((c) => c.line === line && c.name === callName));
    return callers.length > 0 ? callers.map((f) => this.idOf(symbol, f)) : [symbol];
  }
}
