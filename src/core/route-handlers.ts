import { routeSymbolName } from "./route-symbol.js";
import type { FileAnalysis, FunctionInfo, RouteInfo, SymbolLink } from "../types/analysis.js";

/** A function the analysis knows by file and symbol (`Class.method` for a method). */
export interface HandlerRef {
  file: string;
  symbol: string;
  /** Where it is declared: which of its overloads. Absent where nothing tells, and the first stands for all. */
  line?: number;
}

/** The lines a function or class body spans, 1-based and inclusive. */
export interface Span {
  line: number;
  endLine: number;
}

/**
 * How a route reaches the code it runs, for the passes that read a handler's
 * body (`rendered-views.ts`, `server-redirects.ts`): the function the route's
 * synthetic symbol links to — the route's own handler when two routes share
 * the symbol (Rocket ranks), of an overloaded one the declaration the link chose — else the function at the route's line; then the
 * functions each of them calls, by the symbol links.
 */
export interface RouteHandlers {
  handlersOf(route: RouteInfo & { filePath: string }): HandlerRef[];
  spanOf(ref: HandlerRef): Span | null;
  calleesOf(ref: HandlerRef): HandlerRef[];
}

export function routeHandlers(analyses: readonly FileAnalysis[], symbolLinks: readonly SymbolLink[]): RouteHandlers {
  const byPath = new Map(analyses.map((a) => [a.filePath, a]));
  const linksFrom = new Map<string, SymbolLink[]>();
  for (const l of symbolLinks) {
    const k = `${l.sourceFile}\0${l.sourceSymbol}`;
    (linksFrom.get(k) ?? linksFrom.set(k, []).get(k)!).push(l);
  }
  const fnSymbol = (a: FileAnalysis, line: number): { symbol: string; line: number; endLine: number } | null => {
    let best: { symbol: string; line: number; endLine: number } | null = null;
    const consider = (symbol: string, f: { line: number; endLine: number }) => {
      if (f.line <= line && line <= f.endLine && (!best || f.line >= best.line)) best = { symbol, line: f.line, endLine: f.endLine };
    };
    for (const f of a.functions) consider(f.name, f);
    for (const c of a.classes) for (const m of c.methods) consider(`${c.name}.${m.name}`, m);
    return best;
  };
  /** The declarations of a method's symbol, one for each overload; none for a function outside a class. */
  const declarationsOf = ({ file, symbol }: HandlerRef): FunctionInfo[] => {
    const dot = symbol.lastIndexOf(".");
    if (dot <= 0) return [];
    // Each part of a class written in several.
    const parts = byPath.get(file)?.classes.filter((c) => c.name === symbol.slice(0, dot)) ?? [];
    return parts.flatMap((c) => c.methods).filter((m) => m.name === symbol.slice(dot + 1));
  };
  // A link that names no overload lands on any one of them (an action's last clause), so its line tells nothing.
  const refTo = (l: SymbolLink): HandlerRef => ({ file: l.targetFile, symbol: l.targetSymbol, ...(l.chosen ? { line: l.targetLine } : {}) });
  return {
    handlersOf(route) {
      const links = linksFrom.get(`${route.filePath}\0${routeSymbolName(route)}`) ?? [];
      const own = route.handler ? links.filter((l) => l.targetSymbol.split(".").pop() === route.handler!.split(/[.#:]/).pop()) : [];
      const here = own.filter((l) => l.sourceLine === route.line);
      let refs = (here.length > 0 ? here : own.length > 0 ? own : links).map(refTo);
      if (refs.length === 0) {
        const a = byPath.get(route.filePath);
        const at = a ? fnSymbol(a, route.line) : null;
        if (at) refs = [{ file: route.filePath, symbol: at.symbol, line: at.line }];
      }
      return refs;
    },
    spanOf(ref) {
      const { file, symbol } = ref;
      const a = byPath.get(file);
      if (!a) return null;
      const declared = declarationsOf(ref);
      const method = declared.find((m) => m.line === ref.line) ?? declared[0];
      if (method) return method;
      // A class the route is anchored on (a class-based view stating `template_name`): its body.
      return a.functions.find((f) => f.name === symbol) ?? a.classes.find((c) => c.name === symbol) ?? null;
    },
    calleesOf(ref) {
      const links = linksFrom.get(`${ref.file}\0${ref.symbol}`) ?? [];
      const declared = declarationsOf(ref);
      const one = declared.length > 1 ? declared.find((m) => m.line === ref.line) : undefined;
      if (!one) return links.map(refTo);
      const inOne = (line: number): boolean => one.line <= line && line <= one.endLine;
      return links.filter((l) => inOne(l.sourceLine) || l.alsoAt?.some((at) => inOne(at.line))).map(refTo);
    },
  };
}
