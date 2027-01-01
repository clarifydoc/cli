import type { CallInfo, FileAnalysis, ImportInfo } from "../types/analysis.js";
import { ownValue } from "../extractors/shared/own-value.js";

// The imports that bind at one line: every import of the file's own level, and of those inside a function
// (`ImportInfo.scope`) the ones whose lines hold it.

interface ScopedImports { count: number; scoped: ImportInfo[]; lists: Map<string, readonly ImportInfo[]>; binders: Map<string, readonly ImportInfo[]> }
const scopedOf = new WeakMap<FileAnalysis, ScopedImports>();

/** Whether `imp` lists `name` only as what it renames (`from model import Club as Side` lists `Club`): it binds the alias, not the name. */
export const listsOriginal = (imp: ImportInfo, name: string): boolean =>
  imp.specifiers.includes(name) && ownValue(imp.aliases, name) === undefined && !!imp.aliases && Object.values(imp.aliases).includes(name);

/**
 * Whether the names `imp` lists are all others than `name`, though it may rename it or its path ends in it (`import { Club as Side }`,
 * `using Side = League.Club;`, `import { lap } from "./Club"`): `name`, as the file writes it, is not what this import brings.
 * An import of everything, or of a module under a name of its own, says nothing here, unless it states that it brings no other
 * name (`namesOnly`).
 */
export const bindsOtherNames = (imp: ImportInfo, name: string): boolean =>
  imp.specifiers.length > 0 && (!imp.isNamespace || !!imp.namesOnly) && !imp.glob && ownValue(imp.aliases, name) === undefined && (!imp.specifiers.includes(name) || listsOriginal(imp, name));

/**
 * The scoped rows of `imports`, as bindings. A row may list the exported name beside its local one
 * (`from league.match import Match as CoreMatch`): where another import binds that name, this one does not.
 */
function scopedRows(imports: readonly ImportInfo[]): ImportInfo[] {
  return imports.filter((i) => i.scope).map((imp) => {
    const hidden = imp.specifiers.filter((n) => listsOriginal(imp, n) && imports.some((o) => o.specifiers.includes(n) && !listsOriginal(o, n)));
    return hidden.length === 0 ? imp : { ...imp, specifiers: imp.specifiers.filter((n) => !hidden.includes(n)) };
  });
}

/** The scoped imports of a file, read once; a project pass may add an import to a file after the first look at it. */
function scopedImportsOf(analysis: FileAnalysis): ScopedImports {
  let entry = scopedOf.get(analysis);
  if (entry?.count !== analysis.imports.length) {
    scopedOf.set(analysis, (entry = { count: analysis.imports.length, scoped: scopedRows(analysis.imports), lists: new Map(), binders: new Map() }));
  }
  return entry;
}

/** Whether a function of the file imports something for itself: a name of the file may then mean another module per line. */
export function hasScopedImports(analysis: FileAnalysis): boolean {
  return scopedImportsOf(analysis).scoped.length > 0;
}

const binds = (imp: ImportInfo, name: string): boolean => imp.specifiers.includes(name) || ownValue(imp.aliases, name) !== undefined;

/** Every import that binds `name`, where a function of the file binds it for itself; empty where none does. */
export function scopedBinders(analysis: FileAnalysis, name: string): readonly ImportInfo[] {
  const entry = scopedImportsOf(analysis);
  if (entry.scoped.length === 0) return [];
  let found = entry.binders.get(name);
  if (!found) entry.binders.set(name, (found = entry.scoped.some((i) => binds(i, name)) ? [...analysis.imports.filter((i) => !i.scope), ...entry.scoped].filter((i) => binds(i, name)) : []));
  return found;
}

/**
 * The import that binds `name` for a question that states no line: the file's own level's, else the functions' where
 * they all bind it to one module. `accepts` narrows the rows asked.
 */
export function importBinding(analysis: FileAnalysis, name: string, accepts: (imp: ImportInfo) => boolean = () => true): ImportInfo | undefined {
  const found = (analysis.imports ?? []).filter((i) => binds(i, name) && accepts(i));
  return found.find((i) => !i.scope) ?? (found.every((i) => i.source === found[0]!.source) ? found[0] : undefined);
}

/** The places of `scoped` by the line their scope starts at, and how far the scopes up to each one reach. */
interface ByLine { order: number[]; reach: number[] }
const byLine = new WeakMap<readonly ImportInfo[], ByLine>();

function byLineOf(scoped: readonly ImportInfo[]): ByLine {
  let found = byLine.get(scoped);
  if (!found) {
    const order = scoped.map((_, i) => i).sort((a, b) => scoped[a]!.scope!.line - scoped[b]!.scope!.line);
    let furthest = 0;
    byLine.set(scoped, (found = { order, reach: order.map((i) => (furthest = Math.max(furthest, scoped[i]!.scope!.endLine))) }));
  }
  return found;
}

/** The scoped imports whose lines hold `line`, widest scope first, with a key naming the set. */
function holding(scoped: readonly ImportInfo[], line: number): { key: string; held: ImportInfo[] } {
  const { order, reach } = byLineOf(scoped);
  // The last scope that starts at `line` or above it.
  let low = 0;
  for (let high = order.length; low < high;) {
    const middle = (low + high) >> 1;
    if (scoped[order[middle]!]!.scope!.line <= line) low = middle + 1;
    else high = middle;
  }
  const at: number[] = [];
  for (let i = low - 1; i >= 0 && reach[i]! >= line; i--) if (scoped[order[i]!]!.scope!.endLine >= line) at.push(order[i]!);
  at.sort((a, b) => a - b);
  const size = (i: number): number => scoped[i]!.scope!.endLine - scoped[i]!.scope!.line;
  return { key: at.join(), held: [...at].sort((a, b) => size(b) - size(a) || a - b).map((i) => scoped[i]!) };
}

/**
 * Run `classify` over `calls`, each with the imports that reach its line; the innermost scope is last, where a later
 * import of a name wins. Returns `calls`.
 */
export function classifyInScope(calls: CallInfo[], imports: ImportInfo[], classify: (calls: CallInfo[], imports: ImportInfo[]) => void): CallInfo[] {
  const scoped = scopedRows(imports);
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
  const entry = scopedImportsOf(analysis);
  if (entry.scoped.length === 0 || !line) return analysis.imports;
  const { key, held } = holding(entry.scoped, line);
  let list = entry.lists.get(key);
  if (!list) entry.lists.set(key, (list = [...held.reverse(), ...analysis.imports.filter((i) => !i.scope)]));
  return list;
}

/** `from m import *` — every exported name, none spelled out. */
export function isWildcardImport(imp: { isNamespace: boolean; specifiers: readonly string[] }): boolean {
  return imp.isNamespace && imp.specifiers.length === 0;
}
