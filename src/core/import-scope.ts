import type { CallInfo, FileAnalysis, ImportInfo } from "../types/analysis.js";

// The imports that bind at one line: every import of the file's own level, and of those inside a function
// (`ImportInfo.scope`) the ones whose lines hold it.

interface ScopedImports { count: number; scoped: ImportInfo[]; lists: Map<string, readonly ImportInfo[]> }
const scopedOf = new WeakMap<FileAnalysis, ScopedImports>();

/** The scoped imports whose lines hold `line`, widest scope first, with a key naming the set. */
function holding(scoped: readonly ImportInfo[], line: number): { key: string; held: ImportInfo[] } {
  const at: number[] = [];
  scoped.forEach((imp, i) => { if (imp.scope!.line <= line && line <= imp.scope!.endLine) at.push(i); });
  const size = (i: number): number => scoped[i]!.scope!.endLine - scoped[i]!.scope!.line;
  return { key: at.join(), held: [...at].sort((a, b) => size(b) - size(a) || a - b).map((i) => scoped[i]!) };
}

/**
 * Run `classify` over `calls`, each with the imports that reach its line; the innermost scope is last, where a later
 * import of a name wins. Returns `calls`.
 */
export function classifyInScope(calls: CallInfo[], imports: ImportInfo[], classify: (calls: CallInfo[], imports: ImportInfo[]) => void): CallInfo[] {
  const scoped = imports.filter((i) => i.scope);
  if (scoped.length === 0) {
    classify(calls, imports);
    return calls;
  }
  const groups = new Map<string, { calls: CallInfo[]; held: ImportInfo[] }>();
  for (const call of calls) {
    const { key, held } = holding(scoped, call.line);
    const group = groups.get(key);
    if (group) group.calls.push(call);
    else groups.set(key, { calls: [call], held });
  }
  const fileWide = imports.filter((i) => !i.scope);
  for (const g of groups.values()) classify(g.calls, [...fileWide, ...g.held]);
  return calls;
}

/**
 * The source of the import that binds `name` at `line` in a file where a function binds it for itself; undefined where
 * no scoped import names it (the file-wide lookups answer), null where one does but not at this line.
 */
export function scopedSourceAt(analysis: FileAnalysis, name: string, line: number): string | null | undefined {
  const binders = (analysis.imports ?? []).filter((i) => i.specifiers?.includes(name));
  if (!binders.some((i) => i.scope)) return undefined;
  return holding(binders.filter((i) => i.scope), line).held.at(-1)?.source ?? binders.find((i) => !i.scope)?.source ?? null;
}

/**
 * The imports that bind names at `line`: without those of functions that do not hold the line, the innermost scope's
 * first (a lookup takes the first import binding a name). The file's own list when none is scoped. For a question about
 * a name at a call only: what a file imports at all (evidence, its dependencies) is `analysis.imports`.
 */
export function importsAtLine(analysis: FileAnalysis, line: number | undefined): readonly ImportInfo[] {
  let entry = scopedOf.get(analysis);
  // A project pass may add an import to a file after the first look at it.
  if (entry?.count !== analysis.imports.length) {
    scopedOf.set(analysis, (entry = { count: analysis.imports.length, scoped: analysis.imports.filter((i) => i.scope), lists: new Map() }));
  }
  if (entry.scoped.length === 0 || !line) return analysis.imports;
  const { key, held } = holding(entry.scoped, line);
  let list = entry.lists.get(key);
  if (!list) entry.lists.set(key, (list = [...held.reverse(), ...analysis.imports.filter((i) => !i.scope)]));
  return list;
}
