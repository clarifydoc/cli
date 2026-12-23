import type { DeclarationSpan, FileAnalysis, FunctionInfo } from "../types/analysis.js";

// How the callables of one file nest, read from their spans alone.

/** One callable of a file, placed in the file's nesting of callables. */
export interface ScopeNode {
  name: string;
  line: number;
  endLine: number;
  /** The callable whose body holds this one; null at the top level. */
  parent: ScopeNode | null;
  depth: number;
  fn: FunctionInfo;
}

/** The functions of a file (its methods aside) by name, each placed in the nesting. */
export function freeFunctionsByName(analysis: FileAnalysis, byFunction: ReadonlyMap<FunctionInfo, ScopeNode>): Map<string, ScopeNode[]> {
  const out = new Map<string, ScopeNode[]>();
  for (const fn of analysis.functions) {
    const n = byFunction.get(fn);
    if (!n) continue;
    const list = out.get(n.name);
    if (list) list.push(n);
    else out.set(n.name, [n]);
  }
  return out;
}

/**
 * Each function and method of a file, placed in its nesting (read from the line spans:
 * sorted by start, the parent is the nearest earlier one whose span holds it). Where two spans share a line,
 * their columns (`FunctionInfo.column`/`endColumn`) decide: one that ends before the other starts on that line is
 * its sibling, not its child (a minified file's functions). Without columns a shared line reads as holding.
 */
export function callableNesting(analysis: FileAnalysis): Map<FunctionInfo, ScopeNode> {
  const nodes: ScopeNode[] = [];
  const add = (fn: FunctionInfo, name: string) => {
    if (fn.name !== "<setup>" && fn.endLine >= fn.line) nodes.push({ name, line: fn.line, endLine: fn.endLine, parent: null, depth: 0, fn });
  };
  for (const fn of analysis.functions) add(fn, fn.name);
  for (const cls of analysis.classes) for (const m of cls.methods) add(m, `${cls.name}.${m.name}`);
  const order = nodes.map((n, i) => ({ n, i })).sort((a, b) =>
    a.n.line - b.n.line || (a.n.fn.column ?? 0) - (b.n.fn.column ?? 0) || b.n.endLine - a.n.endLine || (b.n.fn.endColumn ?? 0) - (a.n.fn.endColumn ?? 0) || a.i - b.i);
  // An unknown column on a shared line holds, as the lines alone read it.
  const upTo = (x: number | undefined, y: number | undefined): boolean => x === undefined || y === undefined || x <= y;
  const holds = (p: ScopeNode, n: ScopeNode): boolean =>
    (p.line < n.line || (p.line === n.line && upTo(p.fn.column, n.fn.column))) &&
    (n.endLine < p.endLine || (n.endLine === p.endLine && upTo(n.fn.endColumn, p.fn.endColumn)));
  const stack: ScopeNode[] = [];
  for (const { n } of order) {
    while (stack.length > 0 && !holds(stack.at(-1)!, n)) stack.pop();
    const parent = stack.at(-1) ?? null;
    if (parent) {
      n.parent = parent;
      n.depth = parent.depth + 1;
    }
    stack.push(n);
  }
  return new Map(nodes.map((n) => [n.fn, n]));
}

/** Whether a place (a call, a link's target) sits inside a span: by column on the span's first and last lines, by line alone where it states none. */
export function spanHolds(span: DeclarationSpan, at: { line: number; column?: number }): boolean {
  if (at.line < span.line || at.line > span.endLine) return false;
  if (at.column === undefined) return true;
  return !(at.line === span.line && at.column < span.column) && !(at.line === span.endLine && at.column >= span.endColumn);
}

/**
 * Of two namesakes with one holder whose scopes both hold a call, which is the nearer (above 0: `b`): the one of the anonymous
 * function that starts later (`FunctionInfo.localTo`), then of the later block (`FunctionInfo.blockScope`). 0: nothing says.
 */
export function nearerScope(a: ScopeNode, b: ScopeNode): number {
  return (b.fn.localTo?.line ?? 0) - (a.fn.localTo?.line ?? 0)
    || (b.fn.localTo?.column ?? 0) - (a.fn.localTo?.column ?? 0)
    || (b.fn.blockScope?.line ?? 0) - (a.fn.blockScope?.line ?? 0);
}

/** Of two namesakes whose scopes both hold a call, the one of the inner scope: the deeper holder, then `nearerScope`. Two of one scope: the later, `b`. */
export const innermost = (a: ScopeNode, b: ScopeNode): ScopeNode => ((b.depth - a.depth || nearerScope(a, b)) < 0 ? a : b);
