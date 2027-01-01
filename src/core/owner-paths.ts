/**
 * Owner paths and overloads: the element id of a nested or function-local symbol carries the path of what owns it, joined
 * with `.` in every language. Two nested `Builder`s of one file are `Left.Builder` / `Left.Builder.build` and
 * `Right.Builder` / `Right.Builder.build`; a type declared inside the function `migrate` is `migrate.Row`.
 * A top-level symbol keeps its name. The label (a `ClassInfo.name`, a method's own name) keeps the spelling
 * the source writes; only the id the project passes (`symbolLinks`, `complexity`, `symbolDataAccess`) holds
 * the path.
 *
 * The path comes from the file alone, so the plugins stay as they are: a class whose lines lie inside another
 * class's or a function's lines is owned by it (innermost wins), a method takes its class's path, and a plugin
 * states an owner the lines do not show (`ClassInfo.owner`, a TypeScript `namespace`). Core reads no
 * language syntax here, and never parses an id back into a path.
 *

 * A function inside a function (a local function) is owned by its enclosing function (`via_def.kickoff`); one written
 * in place keeps its whole name behind the owner's (`warmUp.<worker.onmessage@11>`).
 * A class whose range equals its container's (two one-line classes) cannot be told nested from side by side
 * and stays as written.
 */

import { factsFor } from "./plugin-facts.js";
import { isHandedOnName } from "../extractors/shared/call-graph.js";
import type { ClassInfo, FileAnalysis, FunctionInfo, Language, ParamInfo, ProjectAnalysis } from "../types/analysis.js";
import { byOrdinal } from "./ordinal.js";
import { handlerInFile } from "./route-handler-scope.js";
import { twinClassNames } from "./twin-classes.js";

interface Node {
  kind: "class" | "fn";
  name: string;
  line: number;
  endLine: number;
  /** `FunctionInfo.column`/`endColumn`, where the function shares a line with another: what places it on that line. */
  column?: number;
  endColumn?: number;
  cls?: ClassInfo;
  /** The declared parameters, where the file states them. */
  params?: ParamInfo[];
  /** A property accessor (`FunctionInfo.accessor`, `getter`): never an overload. */
  accessor?: boolean;
  /** A class member (`Class.method`): owned by its class, never by a module. */
  member?: boolean;
  /** `FunctionInfo.traitImpl`: the trait this method comes from (`Named`). */
  traitImpl?: string;
  /** `FunctionInfo.cfg`: a platform predicate, whitespace collapsed. */
  cfg?: string;
  /** `FunctionInfo.templated`: declared under a template head of its own. */
  templated?: boolean;
  /** A registered test's title (`FunctionInfo.testCase` of a function, never of a method): a dot in it is text. */
  title?: boolean;
  /** Memoized id symbol. */
  q?: string;
}

/** An inline module block (`FileAnalysis.inlineModules`): owns the plain functions inside its lines. */
interface ModuleNode {
  name: string;
  /** The path a plugin writes into a function's name for a function of this block (`pitch::inner`). */
  path: string;
  line: number;
  endLine: number;
  q?: string;
}

/** The ids of one file's classes and functions that differ from their names. Empty for a file with no nesting. */
export interface OwnerIndex {
  /** The class declared at `line` under `name`: its id symbol (`name` when it is top-level). */
  classSymbol(name: string, line: number): string;
  /** The class named `name` whose lines contain `line` (innermost): its id symbol; `name` when no class says so. */
  classContaining(name: string, line: number): string;
  /**
   * The function or method a link spells `name` that starts at `line`: its id symbol. Two functions of one name on one
   * line (a minified file) are told apart by `column`, the column the function starts at.
   */
  functionSymbol(name: string, line: number, column?: number): string;
  /**
   * The function whose lines contain `line`, by the name a link's source names: its id symbol. `column` places a site on a
   * line where several functions of the name start or end.
   */
  functionContaining(name: string, line: number, column?: number): string;
  /** The ids of the functions named `name` that start at `line`, in column order: more than one where a line holds twins. */
  functionsAt(name: string, line: number): readonly string[];
  /** The one id symbol every declaration of `name` has in the file; `undefined` when two differ (the name stands for both). */
  symbolNamed(name: string): string | undefined;
  /** Whether any symbol of the file has an id other than its name (nested, function-local or overloaded). */
  readonly nested: boolean;
  /** Overload groups of the file, and those left unsplit because two members spell the same parameter types. */
  readonly overloadGroups: number;
  readonly unsplitOverloadGroups: number;
}

const NONE: OwnerIndex = {
  classSymbol: (n) => n,
  classContaining: (n) => n,
  functionSymbol: (n) => n,
  functionContaining: (n) => n,
  functionsAt: (n) => [n],
  symbolNamed: (n) => n,
  nested: false,
  overloadGroups: 0,
  unsplitOverloadGroups: 0,
};

/**
 * Strictly larger lines; a function on exactly its class's lines (a one-line record's accessor) is the class's member.
 * Two functions whose columns are known are placed by them on a shared line: one that ends before the other starts
 * there is its sibling (a minified file), one written inside the other is its child.
 */
const contains = (outer: Node, inner: Node): boolean => {
  if (outer.column !== undefined && inner.column !== undefined && outer.endColumn !== undefined && inner.endColumn !== undefined) {
    const starts = outer.line < inner.line || (outer.line === inner.line && outer.column <= inner.column);
    const ends = inner.endLine < outer.endLine || (inner.endLine === outer.endLine && inner.endColumn <= outer.endColumn);
    const larger = outer.line < inner.line || outer.endLine > inner.endLine || outer.column < inner.column || inner.endColumn < outer.endColumn;
    return starts && ends && larger;
  }
  return outer.line <= inner.line && outer.endLine >= inner.endLine && (outer.line < inner.line || outer.endLine > inner.endLine || (outer.kind === "class" && inner.kind === "fn"));
};

/**
 * The index of one file. Functions are the names the links spell: the file's `complexities` rows, its functions
 * and its classes' methods as `Class.method`, generated members included (a link may end at a Lombok getter).
 */
export function ownerIndex(a: FileAnalysis, lexical = !!factsFor(a.language as Language)?.lexicalClassRanges): OwnerIndex {
  const classes = (a.classes ?? []).filter((c) => !c.synthetic && c.line > 0 && c.endLine >= c.line);
  // Where only a name the file declares in two scopes is spelled by its owner (`twinClassesByOwner`): the names written twice.
  const twinNames = !lexical && factsFor(a.language as Language)?.twinClassesByOwner ? twinClassNames(classes) : null;
  const overloading = !!factsFor(a.language as Language)?.overloadedMembers;
  const modules: ModuleNode[] = (a.inlineModules ?? []).filter((m) => m.name && m.line > 0 && m.endLine >= m.line).map((m) => ({ ...m }));
  const maybeNestedFns = (a.functions?.length ?? 0) + (a.complexities?.length ?? 0) >= 2;
  // Trait-impl / cfg facts (and duplicate method names they split) need an index even without lexical nesting.
  const maybeIdFacts = (a.classes ?? []).some((c) => (c.methods ?? []).some((m) => m.traitImpl || m.cfg))
    || (a.functions ?? []).some((f) => f.traitImpl || f.cfg);
  // A file with no classes still needs an index when lexical ranges own nested functions, nested fns may exist, or overloads / modules apply.
  if (classes.length === 0 && !overloading && modules.length === 0 && !lexical && !maybeNestedFns && !maybeIdFacts) return NONE;
  // Lines say nesting only where a class's lines are its block (`lexicalClassRanges`); a plugin's own owner holds anywhere.
  // Function-in-function ownership still applies without lexical class ranges (Rust, Go, …).
  if (!lexical && !overloading && modules.length === 0 && !maybeNestedFns && !maybeIdFacts && !twinNames && !classes.some((c) => c.owner || c.idPath)) return NONE;
  const nodes: Node[] = classes.map((c) => ({ kind: "class", name: c.name, line: c.line, endLine: c.endLine, cls: c }));
  const seen = new Set<string>();
  // Functions of one name starting on one line, each with its own column (a minified bundle's `e`s): each is a node of its own.
  const twinsAtLine = new Set<string>();
  if ((a.functions ?? []).some((f) => f.column !== undefined)) {
    const first = new Map<string, number | undefined>();
    for (const f of a.functions ?? []) {
      const key = `${f.name}|${f.line}`;
      if (!first.has(key)) first.set(key, f.column);
      else if (f.column !== undefined && first.get(key) !== undefined && f.column !== first.get(key)) twinsAtLine.add(key);
    }
  }
  const addFn = (name: string, line: number, endLine: number | undefined, member = false, placed?: FunctionInfo): void => {
    const column = placed?.column;
    const at = `${name}|${line}`;
    const key = twinsAtLine.has(at) ? `${at}|${column ?? ""}` : at;
    if (!name || !(line > 0) || seen.has(key)) return;
    // A generated member states no end line: it is the line it is generated from.
    const end = typeof endLine === "number" && endLine >= line ? endLine : line;
    seen.add(key);
    nodes.push({ kind: "fn", name, line, endLine: end, member, ...(twinsAtLine.has(at) ? { column, endColumn: placed?.endColumn } : {}) });
  };
  // A complexities row states no column: the functions of a twin line stand for their rows.
  for (const c of a.complexities ?? []) if (!twinsAtLine.has(`${c.functionName}|${c.line}`)) addFn(c.functionName, c.line, c.endLine);
  for (const f of a.functions ?? []) addFn(f.name, f.line, f.endLine, false, f);
  for (const c of classes) for (const m of c.methods ?? []) addFn(`${c.name}.${m.name}`, m.line, m.endLine, true);
  {
    const declared = new Map<string, { params: ParamInfo[]; accessor: boolean; traitImpl?: string; cfg?: string; templated?: boolean; title?: boolean }>();
    for (const f of a.functions ?? []) declared.set(`${f.name}|${f.line}`, { params: f.params ?? [], accessor: !!f.accessor || !!f.getter, traitImpl: f.traitImpl, cfg: f.cfg, templated: f.templated, title: !!f.testCase });
    for (const c of a.classes ?? []) for (const m of c.methods ?? []) declared.set(`${c.name}.${m.name}|${m.line}`, { params: m.params ?? [], accessor: !!m.accessor || !!m.getter, traitImpl: m.traitImpl, cfg: m.cfg, templated: m.templated });
    for (const n of nodes) {
      const d = n.kind === "fn" ? declared.get(`${n.name}|${n.line}`) : undefined;
      if (!d) continue;
      if (overloading) { n.params = d.params; n.accessor = d.accessor; }
      if (d.traitImpl) n.traitImpl = d.traitImpl;
      if (d.cfg) n.cfg = d.cfg;
      if (d.templated) n.templated = true;
      if (d.title) n.title = true;
    }
  }
  {
    // A function's columns, where it shares a line with another (`FunctionInfo.column`).
    const placed = new Map<string, FunctionInfo>();
    for (const f of a.functions ?? []) if (f.column !== undefined) placed.set(`${f.name}|${f.line}`, f);
    for (const c of a.classes ?? []) for (const m of c.methods ?? []) if (m.column !== undefined) placed.set(`${c.name}.${m.name}|${m.line}`, m);
    if (placed.size > 0) {
      for (const n of nodes) {
        const f = n.kind === "fn" ? placed.get(`${n.name}|${n.line}`) : undefined;
        if (f && n.column === undefined) {
          n.column = f.column;
          n.endColumn = f.endColumn;
        }
      }
    }
  }

  // The innermost container of each node, by a sweep over the nodes in source order.
  nodes.sort((x, y) => x.line - y.line || (x.column ?? 0) - (y.column ?? 0) || y.endLine - x.endLine || (y.endColumn ?? 0) - (x.endColumn ?? 0) ||
    (x.kind === "class" ? -1 : 1) - (y.kind === "class" ? -1 : 1));
  const around = new Map<Node, Node>();
  const stack: Node[] = [];
  for (const n of nodes) {
    while (stack.length && !contains(stack[stack.length - 1]!, n)) stack.pop();
    if (stack.length) around.set(n, stack[stack.length - 1]!);
    stack.push(n);
  }
  const twins = twinNames ? classesInSeveralScopes(nodes, around, twinNames) : undefined;
  const container = new Map<Node, Node>();
  for (const [n, outer] of around) {
    // Lexical class ranges own class nesting; a function inside a function is owned in every language. Where only the
    // twins are spelled by their owner, so are they and their own members, and nothing else.
    if (lexical || (outer.kind === "fn" && n.kind === "fn") ||
      twins?.has(n) || (n.kind === "fn" && twins?.has(outer) && n.name.startsWith(`${outer.name}.`))) container.set(n, outer);
  }
  // A class whose plugin states its path (`ClassInfo.idPath`, C++) owns the members named through its label, wherever
  // their lines are: `Left::Builder.build` defined outside the class is `Left.Builder.build`.
  for (const n of nodes) {
    if (n.kind !== "class" || !n.cls?.idPath) continue;
    for (const m of nodes) {
      if (m.kind !== "fn" || container.has(m) || !m.name.startsWith(`${n.name}.`)) continue;
      const held = container.get(m);
      if (!held || held.name.length < n.name.length) container.set(m, n);
    }
  }

  /** A class's own name: one a plugin already writes through its owner (`Left::Builder` inside `Left`) keeps only its last part. */
  const leafOf = (n: Node, owner: Node | undefined): string => {
    if (owner?.kind !== "class" || !n.name.startsWith(owner.name)) return n.name;
    const rest = n.name.slice(owner.name.length).replace(/^[^\w]+/, "");
    return rest && rest !== n.name.slice(owner.name.length) ? rest : n.name;
  };

  /**
   * What a local function adds to its owner's path: the member of a path-shaped name (`Club.build` → `build`). The name of
   * a function written in place (`<worker.onmessage@11>`) and a test's title (`parses 1.5 goals`) are one part, dots included.
   */
  const localPart = (n: Node): string => (n.title || isHandedOnName(n.name) ? n.name : n.name.slice(n.name.lastIndexOf(".") + 1));

  /** The innermost module block whose lines hold `line`..`endLine` (a module is never its own owner). */
  const moduleAround = (line: number, endLine: number, self?: ModuleNode): ModuleNode | undefined => {
    let best: ModuleNode | undefined;
    for (const m of modules) {
      if (m === self || m.line > line || m.endLine < endLine) continue;
      if (self && m.line === self.line && m.endLine === self.endLine) continue;
      if (!best || m.line > best.line || (m.line === best.line && m.endLine < best.endLine)) best = m;
    }
    return best;
  };
  const moduleSymbol = (m: ModuleNode): string => {
    if (m.q !== undefined) return m.q;
    m.q = m.name;
    const up = moduleAround(m.line, m.endLine, m);
    m.q = up ? `${moduleSymbol(up)}.${m.name}` : m.name;
    return m.q;
  };

  const symbolOf = (n: Node): string => {
    if (n.q !== undefined) return n.q;
    n.q = n.name; // a cycle cannot form (containers are strictly larger), but never loop
    const owner = container.get(n);
    let q = n.name;
    const mod = n.kind === "fn" && !n.member && !n.name.includes(".") && !owner ? moduleAround(n.line, n.endLine) : undefined;
    if (mod) {
      // A function the plugin already named by its module (`pitch::helper`) keeps one spelling: `pitch.helper`.
      const own = n.name.startsWith(`${mod.path}::`) ? n.name.slice(mod.path.length + 2) : n.name;
      q = `${moduleSymbol(mod)}.${own}`;
    } else if (n.kind === "class") {
      // Where only the twins are spelled by their owner, the owner a plugin states stands inside the one the lines show.
      const stated = twinNames ? (twins?.has(n) ? n.cls?.owner : undefined) : owner ? undefined : n.cls?.owner;
      const path = [owner ? symbolOf(owner) : undefined, stated].filter(Boolean).join(".");
      const leaf = leafOf(n, owner);
      // A path-shaped label the owner's name does not lead (a compact `League::Table` in `module Cup`) is spelled by its `idPath`.
      if (!owner && n.cls?.idPath) q = n.cls.idPath;
      else if (path) q = `${path}.${n.cls?.idPath && leaf === n.name ? n.cls.idPath : leaf}`;
    } else if (owner?.kind === "class") {
      // A member of its class: a name that already starts with the class (`Builder.build`) takes the class's
      // id in its place; a bare member name (`build`) is qualified only when the class itself is nested.
      const classQ = symbolOf(owner);
      if (n.name.startsWith(`${owner.name}.`)) {
        if (classQ !== owner.name) q = `${classQ}${n.name.slice(owner.name.length)}`;
      } else if (classQ !== owner.name) q = `${classQ}.${n.name}`;
    } else if (owner?.kind === "fn") {
      // A local function inside another: always owned (`via_def.kickoff`), including when a module-level namesake exists.
      // A test/example whose label already opens with the suite (`league › builds`, `Club › closes`) keeps that spelling.
      const ownerQ = symbolOf(owner);
      if (/[›>]/.test(n.name) && (n.name.startsWith(`${owner.name} ›`) || n.name.startsWith(`${owner.name} >`) || n.name.startsWith(`${owner.name}:`))) {
        q = n.name;
      } else {
        q = `${ownerQ}.${localPart(n)}`;
      }
    }
    n.q = q;
    return q;
  };

  const classByKey = new Map<string, Node>();
  const fnByKey = new Map<string, Node>();
  const fnTwins = new Map<string, Node[]>();
  const fnsByName = new Map<string, Node[]>();
  const fnsByLine = new Map<number, Node[]>();
  for (const n of nodes) {
    symbolOf(n);
    if (n.kind === "class") classByKey.set(`${n.name}|${n.line}`, n);
    else {
      if (n.column !== undefined && twinsAtLine.has(`${n.name}|${n.line}`)) {
        const at = fnTwins.get(`${n.name}|${n.line}`);
        if (at) at.push(n);
        else fnTwins.set(`${n.name}|${n.line}`, [n]);
      }
      if (!fnByKey.has(`${n.name}|${n.line}`)) fnByKey.set(`${n.name}|${n.line}`, n);
      const list = fnsByName.get(n.name);
      if (list) list.push(n);
      else fnsByName.set(n.name, [n]);
      const at = fnsByLine.get(n.line);
      if (at) at.push(n);
      else fnsByLine.set(n.line, [n]);
    }
  }
  // Ids of members are final only once every class and function has its owner path.
  const overloads = overloading ? spellOverloads(nodes) : { groups: 0, unsplit: 0 };
  spellTraitMethods(nodes);
  spellCfgVariants(nodes);
  // A member the file's functions do not list (a record's accessor, a generated constructor) is `Class.member` of the one class
  // of that name; two classes of the name leave it as written.
  const classesNamed = new Map<string, Node[]>();
  for (const n of nodes) if (n.kind === "class") (classesNamed.get(n.name) ?? classesNamed.set(n.name, []).get(n.name)!).push(n);
  const memberOfUniqueClass = (name: string): string => {
    const dot = name.indexOf(".");
    const owners = dot > 0 ? classesNamed.get(name.slice(0, dot)) : undefined;
    return owners?.length === 1 ? `${owners[0]!.q}${name.slice(dot)}` : name;
  };
  const nested = nodes.some((n) => n.q !== n.name);
  if (!nested) return NONE;
  return {
    nested,
    overloadGroups: overloads.groups,
    unsplitOverloadGroups: overloads.unsplit,
    classSymbol: (name, line) => classByKey.get(`${name}|${line}`)?.q ?? name,
    functionSymbol: (name, line, column) => {
      const key = `${name}|${line}`;
      const twins = column !== undefined ? fnTwins.get(key) : undefined;
      // The last twin at the column, as one map by (name, line, column) would keep.
      for (let i = (twins?.length ?? 0) - 1; i >= 0; i--) if (twins![i]!.column === column) return twins![i]!.q!;
      const exact = fnByKey.get(key);
      if (exact) return exact.q!;
      // A leaf name at a declaration line (LSP merge, a bare handler): the function that starts there.
      const leaf = bareSymbol(name);
      const atLine = fnsByLine.get(line);
      if (atLine) {
        for (const n of atLine) {
          const q = n.q!;
          if (n.name === name || n.name === leaf || n.name.endsWith(`.${leaf}`) || bareSymbol(q) === leaf || bareSymbol(q).endsWith(`.${leaf}`)) return q;
        }
      }
      return classByKey.get(`${name}|${line}`)?.q ?? memberOfUniqueClass(name);
    },
    classContaining: (name, line) => {
      const hit = classes.filter((c) => c.name === name && c.line <= line && line <= c.endLine);
      if (hit.length === 0) return name;
      const inner = hit.reduce((best, c) => (c.line > best.line ? c : best));
      return classByKey.get(`${name}|${inner.line}`)?.q ?? name;
    },
    symbolNamed: (name) => {
      const qs = new Set<string>();
      for (const n of nodes) if (n.name === name) qs.add(n.q!);
      return qs.size === 1 ? [...qs][0] : qs.size === 0 ? name : undefined;
    },
    functionsAt: (name, line) => {
      const key = `${name}|${line}`;
      const single = fnByKey.get(key);
      return (fnTwins.get(key) ?? (single ? [single] : [])).map((n) => n.q!);
    },
    functionContaining: (name, line, column) => {
      // On a line other functions start or end on, a site is held only between the columns of the function.
      const holds = (n: Node): boolean =>
        column === undefined || n.column === undefined || n.endColumn === undefined ||
        ((n.line < line || n.column <= column) && (line < n.endLine || column < n.endColumn));
      const named = fnsByName.get(name)?.filter((n) => n.line <= line && line <= n.endLine);
      const held = named?.filter(holds);
      const hit = held?.length ? held : named;
      if (hit?.length) return hit.reduce((best, n) => (n.line > best.line || (n.line === best.line && (n.column ?? 0) > (best.column ?? 0)) ? n : best)).q!;
      const cls = classes.filter((c) => c.name === name && c.line <= line && line <= c.endLine);
      return cls.length ? classByKey.get(`${name}|${cls[0]!.line}`)?.q ?? name : name;
    },
  };
}

/**
 * The classes among `names` that a file declares in two scopes or more (`Entry` in `HomeTable` and in `AwayTable`): those
 * whose owner paths differ. A class and its companion share one scope, as do the two sides of an owner written as
 * a pair, so their paths are the same and they tell nothing apart.
 */
function classesInSeveralScopes(nodes: readonly Node[], around: ReadonlyMap<Node, Node>, names: ReadonlySet<string>): ReadonlySet<Node> {
  const paths = new Map<string, Set<string>>();
  const pathOf = (n: Node): string => {
    let path = `${n.cls?.owner ?? ""}\0${n.name}`;
    for (let up = around.get(n); up; up = around.get(up)) path = `${up.cls?.owner ?? ""}\0${up.name}\0${path}`;
    return path;
  };
  const twins = nodes.filter((n) => n.kind === "class" && names.has(n.name));
  for (const n of twins) (paths.get(n.name) ?? paths.set(n.name, new Set()).get(n.name)!).add(pathOf(n));
  return new Set(twins.filter((n) => paths.get(n.name)!.size > 1));
}

/**
 * Every function and method of a file with the id the links name it by (`Cup.League.Table.rank`): what a reader of
 * the finished summary keys a member by, never `${c.name}.${m.name}`. `owner` is the class of a method.
 */
export function functionIds(
  a: Pick<FileAnalysis, "functions" | "classes"> & Partial<Pick<FileAnalysis, "language" | "inlineModules" | "complexities">>,
): Array<{ symbol: string; fn: FunctionInfo; owner?: ClassInfo }> {
  const ids = ownerIndex(a as FileAnalysis);
  return [
    ...(a.functions ?? []).map((fn) => ({ symbol: ids.functionSymbol(fn.name, fn.line), fn })),
    ...(a.classes ?? []).flatMap((c) => (c.methods ?? []).map((fn) => ({ symbol: ids.functionSymbol(`${c.name}.${fn.name}`, fn.line), fn, owner: c }))),
  ];
}

/**
 * A parameter list as the id writes it: each type as the source writes it, whitespace dropped, no names, an untyped
 * parameter `_` (so `Pick(_,_)` still says two); joined with `,`.
 */
export function parameterTypes(params: readonly ParamInfo[]): string {
  // Whitespace is dropped, except one space where two words would otherwise run together (`const string`, `Func(Of T,Task)`).
  const spaced = (t: string): string => t.trim().replace(/\s+/g, (run, at: number, s: string) => (/\w/.test(s[at - 1] ?? "") && /\w/.test(s[at + run.length] ?? "") ? " " : ""));
  // Prefer `typeAsWritten` (C++ `const std::string&`) so overload ids match across a header and its `.cpp`.
  return params.map((p) => spaced(p.typeAsWritten ?? p.type ?? "") || "_").join(",");
}

/**
 * Where a name is declared at two or more lines in one scope (the same owner-qualified symbol) and none of those is a property
 * accessor, each declaration's id carries its parameter types: `Squad.Pick(int)`. Members of a group that still spell
 * alike (`Pick(int)` twice, an overload told apart only by a Swift label) keep the plain name.
 */
function spellOverloads(nodes: Node[]): { groups: number; unsplit: number } {
  const stats = { groups: 0, unsplit: 0 };
  const groups = new Map<string, Node[]>();
  for (const n of nodes) {
    if (n.kind !== "fn" || !n.params || n.accessor) continue;
    const g = groups.get(n.q!);
    if (g) g.push(n);
    else groups.set(n.q!, [n]);
  }
  for (const [q, g] of groups) {
    if (g.length < 2) continue;
    stats.groups++;
    const spelled = g.map((n) => `${q}(${parameterTypes(n.params!)})`);
    const count = new Map<string, number>();
    for (const t of spelled) count.set(t, (count.get(t) ?? 0) + 1);
    // Templates the head tells apart (`FunctionInfo.templated`) are declarations of their own, though they spell alike: the
    // second and later carry `#2`, `#3`. The ordinal counts the group's templated nodes of that spelling, in line order.
    const ordinal = new Map<string, number>();
    const templatedAlike = new Map<string, number>();
    g.forEach((n, i) => { if (n.templated && count.get(spelled[i]!)! > 1) templatedAlike.set(spelled[i]!, (templatedAlike.get(spelled[i]!) ?? 0) + 1); });
    let alike = false;
    g.forEach((n, i) => {
      const t = spelled[i]!;
      if (count.get(t) === 1) n.q = t;
      else if (n.templated && templatedAlike.get(t) === count.get(t)) {
        const k = (ordinal.get(t) ?? 0) + 1;
        ordinal.set(t, k);
        n.q = k === 1 ? t : `${t}#${k}`;
      } else alike = true;
    });
    if (alike) stats.unsplit++;
  }
  return stats;
}

/**
 * Trait or cfg text as an id / search suffix: `::` → `.`, whitespace dropped (same spirit as
 * overload param types), so typing the id or a `::` path finds it via `symbolAnswersTo`.
 */
export function idFactSuffix(text: string): string {
  return text.replace(/::/g, ".").replace(/\s+/g, "");
}

/**
 * Where an inherent method and a trait method of one type share a name (`impl Club { fn name }` and
 * `impl Named for Club { fn name }`), the trait one's id carries the trait: `Club.name(Named)`. A lone
 * inherent or lone trait method keeps `Club.name`. Not an overload language — runs after owner paths.
 */
function spellTraitMethods(nodes: Node[]): void {
  const groups = new Map<string, Node[]>();
  for (const n of nodes) {
    if (n.kind !== "fn") continue;
    const g = groups.get(n.q!);
    if (g) g.push(n);
    else groups.set(n.q!, [n]);
  }
  for (const [q, g] of groups) {
    if (g.length < 2) continue;
    const inherent = g.some((n) => !n.traitImpl);
    const traits = g.filter((n) => n.traitImpl);
    if (traits.length === 0) continue;
    // Inherent + trait(s), or two+ traits of the same name (`Display`/`Debug` both `fmt`): each trait is suffixed.
    if (!inherent && traits.length < 2) continue;
    for (const n of traits) if (n.traitImpl) n.q = `${q}(${idFactSuffix(n.traitImpl)})`;
  }
}

/**
 * Where the same owner-qualified name exists under different `#[cfg]` predicates, each id carries its
 * predicate: `Club.save#unix`. A single-cfg method (or none) keeps its plain name.
 */
function spellCfgVariants(nodes: Node[]): void {
  const groups = new Map<string, Node[]>();
  for (const n of nodes) {
    if (n.kind !== "fn" || !n.cfg) continue;
    const g = groups.get(n.q!);
    if (g) g.push(n);
    else groups.set(n.q!, [n]);
  }
  for (const [q, g] of groups) {
    if (g.length < 2) continue;
    const preds = new Set(g.map((n) => n.cfg!));
    if (preds.size < 2) continue;
    for (const n of g) n.q = `${q}#${idFactSuffix(n.cfg!)}`;
  }
}

/**
 * The name a symbol answers to without its parameter types (`Squad.Pick(int)` → `Squad.Pick`) or a cfg
 * suffix (`Club.save#unix` → `Club.save`). A JS/TS private member keeps its `#` (`Club.#secret`): the cfg
 * marker is only a `#` that is not the first character of the last dotted segment.
 */
export function bareSymbol(symbol: string): string {
  const hash = symbol.lastIndexOf("#");
  let base = symbol;
  if (hash > 0) {
    const afterDot = symbol.lastIndexOf(".", hash);
    // `#` starts the last segment → private field/method; otherwise a cfg predicate.
    if (afterDot !== hash - 1) base = symbol.slice(0, hash);
  }
  const open = base.indexOf("(");
  return open > 0 && base.endsWith(")") ? base.slice(0, open) : base;
}

const LABEL_AT_END = /<[^<>]*@\d+(?:#\d+)?>$/;

/** A member at the end of an id: a plain name, a closing `!`, `?` or `=` some languages allow, a twin's number. */
const NAME_AT_END = /\.[\p{L}_$][\p{L}\p{N}_$]*[!?=]?(?:#\d+)?$/u;

/**
 * Where the last part of an id starts, for a reader that shows the owner and the member apart: 0 when it has one part.
 * A label written in place (`warmUp.<worker.onmessage@11>`) is one part. A dot after the first space or bracket is the
 * text of a test's title or a parameter's type, unless a plain name ends the id: a helper inside a test (`parses goals.kickOff`).
 * Only the `title` of a test's own row (`TestFunctionRow.title`) tells `reads garage.car` from such a helper; pass it where known.
 */
export function lastPartStart(symbol: string, title?: string): number {
  const label = LABEL_AT_END.exec(symbol);
  if (label) return label.index;
  const titled = !!title && symbol.endsWith(title);
  const head = titled ? symbol.slice(0, -title.length) : symbol;
  if (titled && head.endsWith(".")) return head.length;
  const helper = titled ? -1 : symbol.search(NAME_AT_END);
  if (helper >= 0) return helper + 1;
  const text = head.search(/[\s(]/);
  return (text < 0 ? head : head.slice(0, text)).lastIndexOf(".") + 1;
}

/**
 * Whether `symbol` answers to what a person typed (`want`, lowercased): the whole id, or a trailing run of its dotted
 * path (a `::` path typed names the same `.` path). Typing no parameter list names every overload (`squad.pick` finds `Squad.Pick(int)` and `Squad.Pick(string)`);
 * typing one (`squad.pick(int)`) names the one.
 */
export function symbolAnswersTo(symbol: string, typed: string): boolean {
  // A `::` path typed (a C++ label `Left::Builder.build`, a Rust `fmt::Display` trait suffix) names the id's `.` path;
  // whitespace is dropped so a typed suffix matches the id's spelling (`From<HashMap<u8, u8>>`).
  const fold = (t: string): string => t.replace(/::/g, ".").replace(/\s+/g, "").toLowerCase();
  const want = fold(typed);
  const s = fold(symbol);
  const hit = (c: string): boolean => c === want || c.endsWith(`.${want}`);
  return hit(s) || (!want.includes("(") && hit(fold(bareSymbol(symbol))));
}

/**
 * One run's side table of the declaration line a summary row names by its label alone — a member-effect row's class
 * (`FieldWriteRow.class`), a symbol signature's function: kept off the row, so the summary does not grow. The analyzer
 * makes one per run and hands it to the passes that build those rows and to `qualifyNestedSymbols`, which reads it to
 * tell two nested namesakes apart.
 */
export type RowLines = WeakMap<object, number>;

/** What `qualifyNestedSymbols` changed, by section. */
export interface QualifyCounts {
  symbolLinks: number;
  complexity: number;
  symbolDataAccess: number;
  symbolReach: number;
  /** Hops of `dataFlows` paths. */
  dataFlows?: number;
  blastRadius?: number;
  entryPoints?: number;
  routeMap?: number;
  deadCode?: number;
  /** Overload groups spelled by parameter types, and groups left unsplit (two members spell alike). */
  overloadGroups?: number;
  unsplitOverloadGroups?: number;
}

/**
 * Give every symbol of a nested or function-local declaration its owner path, in every summary section that names a
 * symbol by (file, symbol). Runs once, after every pass that matches a symbol to a declaration by its name; a name
 * two declarations of one file share (`Builder.build` in both `Left` and `Right`) is told apart by the line the
 * section states. A `symbolReach` row states no line, so a name that stands for two declarations stays as written.
 *
 * Sections rewritten here (the registry): `symbolLinks`, `complexity`, `symbolDataAccess`, `symbolReach` (+ effects),
 * `dataFlows` hops, member effects, `symbolSignatures`, `systemCalls`, `testFunctions` rows, profile `topSymbols`, `blastRadius` exported symbols /
 * type-usage sites, `entryPoints[].handler`, same-file `routeMap[].handler`, `deadCode.exports`.
 */
export function qualifyNestedSymbols(project: ProjectAnalysis, analyses: readonly FileAnalysis[], rowLines?: RowLines): QualifyCounts {
  const counts: QualifyCounts = { symbolLinks: 0, complexity: 0, symbolDataAccess: 0, symbolReach: 0 };
  const indexes = new Map<string, OwnerIndex>();
  const analysisAt = new Map(analyses.map((a) => [a.filePath, a]));
  for (const a of analyses) {
    const ix = ownerIndex(a);
    if (ix.nested) indexes.set(a.filePath, ix);
    counts.overloadGroups = (counts.overloadGroups ?? 0) + ix.overloadGroups;
    counts.unsplitOverloadGroups = (counts.unsplitOverloadGroups ?? 0) + ix.unsplitOverloadGroups;
  }
  // The dedupe identity fields end here: a link now carries its qualified `sourceSymbol`, and none of them is output.
  for (const l of project.symbolLinks ?? []) {
    delete l.twin;
    delete l.overload;
    delete l.declared;
    if (indexes.size === 0) {
      delete l.sourceColumn;
      delete l.targetColumn;
    }
  }
  if (indexes.size === 0) return counts;

  for (const l of project.symbolLinks ?? []) {
    const target = indexes.get(l.targetFile);
    if (target) {
      const q = target.functionSymbol(l.targetSymbol, l.targetLine, l.targetColumn);
      if (q !== l.targetSymbol) { l.targetSymbol = q; counts.symbolLinks++; }
    }
    const source = indexes.get(l.sourceFile);
    if (source) {
      const q = source.functionContaining(l.sourceSymbol, l.sourceLine, l.sourceColumn);
      if (q !== l.sourceSymbol) { l.sourceSymbol = q; counts.symbolLinks++; }
    }
    delete l.sourceColumn;
    delete l.targetColumn;
  }
  for (const c of project.complexity ?? []) {
    const ix = indexes.get(c.filePath);
    if (!ix) continue;
    // Rows of twins on one line (a minified bundle's `e`s) come in column order, one per function.
    // A row states no column, so the pairing is by position: a plugin that emits the twins' rows in
    // another order or drops one would shift the ids. A plugin stating `column` must keep the order.
    const taken = new Map<string, number>();
    for (const f of c.functions) {
      const at = ix.functionsAt(f.functionName, f.line);
      const nth = taken.get(`${f.functionName}|${f.line}`) ?? 0;
      taken.set(`${f.functionName}|${f.line}`, nth + 1);
      const q = at.length > 1 ? at[Math.min(nth, at.length - 1)]! : ix.functionSymbol(f.functionName, f.line);
      if (q !== f.functionName) { f.functionName = q; counts.complexity++; }
    }
  }
  for (const d of project.symbolDataAccess ?? []) {
    const ix = indexes.get(d.file);
    if (!ix) continue;
    const q = ix.functionSymbol(d.symbol, d.symbolLine);
    if (q !== d.symbol) { d.symbol = q; counts.symbolDataAccess++; }
  }
  for (const c of project.systemCalls ?? []) c.symbol = indexes.get(c.file)?.functionSymbol(c.symbol, c.symbolLine) ?? c.symbol;
  for (const r of project.symbolReach ?? []) {
    const q = indexes.get(r.file)?.symbolNamed(r.symbol);
    if (q !== undefined && q !== r.symbol) { r.symbol = q; counts.symbolReach++; }
    for (const e of r.effects ?? []) {
      const qe = indexes.get(e.originFile)?.symbolNamed(e.originSymbol);
      if (qe !== undefined && qe !== e.originSymbol) { e.originSymbol = qe; counts.symbolReach++; }
    }
  }
  for (const f of project.dataFlows ?? []) {
    for (const h of f.via ?? []) {
      const ix = indexes.get(h.file);
      if (!ix) continue;
      const q = h.line !== undefined ? ix.functionContaining(h.symbol, h.line) : ix.symbolNamed(h.symbol);
      if (q !== undefined && q !== h.symbol) { h.symbol = q; counts.dataFlows = (counts.dataFlows ?? 0) + 1; }
    }
  }
  for (const rows of [project.fieldWrites, project.fieldReads, project.thrownTypes]) {
    for (const r of (rows ?? []) as Array<{ function: string; file: string; line: number; class?: string; classFile?: string }>) {
      const q = indexes.get(r.file)?.functionContaining(r.function, r.line);
      if (q !== undefined) r.function = q;
      const cl = rowLines?.get(r);
      if (r.class !== undefined && r.classFile !== undefined && cl !== undefined) {
        const qc = indexes.get(r.classFile)?.classSymbol(r.class, cl);
        if (qc !== undefined) r.class = qc;
      }
    }
  }
  for (const g of project.symbolSignatures ?? []) {
    const line = rowLines?.get(g);
    const q = line === undefined ? undefined : indexes.get(g.file)?.functionSymbol(g.symbol, line);
    if (q !== undefined) g.symbol = q;
  }
  // A test function row names its function like a link does (`Rooms.ClubsControllerTest.lists`), so a reader of the finished summary finds a link's caller among the rows.
  for (const [file, rows] of Object.entries(project.testFunctions ?? {})) {
    const ix = indexes.get(file);
    if (!ix) continue;
    for (const t of rows) t.symbol = ix.functionSymbol(t.symbol, t.line);
  }
  const top = (file: string, rows: Array<{ symbol: string; line: number }>): void => {
    const ix = indexes.get(file);
    if (!ix) return;
    for (const t of rows) t.symbol = ix.functionSymbol(t.symbol, t.line);
  };
  const seenTop = new Set<object>();
  for (const r of project.responsibilityProfiles ?? []) if (r.topSymbols && !seenTop.has(r.topSymbols)) { seenTop.add(r.topSymbols); top(r.filePath, r.topSymbols); }
  for (const r of project.refactorPressure ?? []) {
    const rows = r.concentration?.topSymbols;
    if (rows && !seenTop.has(rows)) { seenTop.add(rows); top(r.filePath, rows); }
  }

  // blastRadius.exportedSymbols were keyed by the pre-qualify link target; rebuild from the qualified links.
  if (project.blastRadius?.length && project.symbolLinks?.length) {
    const byFile = new Map<string, Map<string, { file: string; line: number }[]>>();
    const seen = new Map<string, Set<string>>();
    for (const link of project.symbolLinks) {
      if (link.sourceFile === link.targetFile || !indexes.has(link.targetFile)) continue;
      if (link.navigational) continue;
      let symMap = byFile.get(link.targetFile);
      if (!symMap) byFile.set(link.targetFile, (symMap = new Map()));
      let callers = symMap.get(link.targetSymbol);
      if (!callers) symMap.set(link.targetSymbol, (callers = []));
      const symKey = `${link.targetFile}::${link.targetSymbol}`;
      let sites = seen.get(symKey);
      if (!sites) seen.set(symKey, (sites = new Set()));
      const siteKey = `${link.sourceFile}::${link.sourceLine}`;
      if (sites.has(siteKey)) continue;
      sites.add(siteKey);
      callers.push({ file: link.sourceFile, line: link.sourceLine });
    }
    for (const info of project.blastRadius) {
      if (!indexes.has(info.filePath)) continue;
      const symMap = byFile.get(info.filePath);
      const next = symMap
        ? [...symMap.entries()].map(([name, callers]) => ({ name, usedByCount: callers.length, callers: callers.slice().sort((a, b) => byOrdinal(a.file, b.file) || a.line - b.line).slice(0, 10) }))
          .sort((a, b) => b.usedByCount - a.usedByCount || byOrdinal(a.name, b.name))
        : [];
      if (JSON.stringify(info.exportedSymbols.map((s) => s.name)) !== JSON.stringify(next.map((s) => s.name))) {
        counts.blastRadius = (counts.blastRadius ?? 0) + 1;
      }
      info.exportedSymbols = next;
      for (const tu of info.typeUsages ?? []) {
        const qType = indexes.get(info.filePath)?.classSymbol(tu.typeName, tu.definedAt.line);
        if (qType !== undefined && qType !== tu.typeName) { tu.typeName = qType; counts.blastRadius = (counts.blastRadius ?? 0) + 1; }
        for (const by of tu.usagesByFile ?? []) {
          for (const site of by.sites ?? []) {
            const q = indexes.get(by.filePath)?.functionContaining(site.symbol, site.line);
            if (q !== undefined && q !== site.symbol) { site.symbol = q; counts.blastRadius = (counts.blastRadius ?? 0) + 1; }
          }
        }
      }
    }
  }

  for (const e of project.entryPoints ?? []) {
    if (!e.handler) continue;
    const ix = indexes.get(e.filePath);
    if (!ix) continue;
    const a = analysisAt.get(e.filePath);
    const decl = a ? functionIds(a).find((x) => x.fn.name === e.handler || `${x.owner?.name}.${x.fn.name}` === e.handler || x.symbol === e.handler || bareSymbol(x.symbol) === e.handler) : undefined;
    const q = decl ? decl.symbol : ix.symbolNamed(e.handler);
    if (q !== undefined && q !== e.handler) { e.handler = q; counts.entryPoints = (counts.entryPoints ?? 0) + 1; }
  }

  // routeMap handlers: only a same-file function/method the route can place — leave Controller#action and ViewSet.action.
  // Where two declarations of the file answer to the name (an inner `show` in each of two functions), the one the
  // route's own EXTRACTED handler link lands on (same file, the route's line, its handler as the call) names it; a
  // guess among namesakes (AMBIGUOUS) names nothing.
  let routeTargets: Map<string, Set<string>> | null = null;
  const linkedHandler = (file: string, line: number, handler: string): string | undefined => {
    if (!routeTargets) {
      routeTargets = new Map();
      for (const l of project.symbolLinks ?? []) {
        if (l.sourceFile !== l.targetFile || l.confidence !== "EXTRACTED" || !l.sourceSymbol.startsWith("route:")) continue;
        const key = `${l.sourceFile}\0${l.sourceLine}\0${l.callName}`;
        const set = routeTargets.get(key);
        if (set) set.add(l.targetSymbol);
        else routeTargets.set(key, new Set([l.targetSymbol]));
      }
    }
    const hits = routeTargets.get(`${file}\0${line}\0${handler}`);
    return hits?.size === 1 ? [...hits][0] : undefined;
  };
  for (const r of project.routeMap ?? []) {
    if (!r.handler || /[#:]/.test(r.handler) || !r.filePath) continue;
    const ix = indexes.get(r.filePath);
    if (!ix) continue;
    const a = analysisAt.get(r.filePath);
    if (!a) continue;
    const leaf = r.handler;
    let named = functionIds(a).filter((x) => x.fn.name === leaf || x.symbol === leaf || bareSymbol(x.symbol) === leaf || `${x.owner?.name}.${x.fn.name}` === leaf);
    // Imported, or declared only where the route does not see it: the name stays as written, a method of the class around the route aside.
    const inFile = handlerInFile(a, r.handler, r.line);
    if (inFile === null) named = named.filter((x) => x.owner && x.owner.line <= r.line && r.line <= x.owner.endLine);
    // One of several the file nests: no row names a guess.
    if (inFile?.confidence === "AMBIGUOUS") continue;
    const linked = named.length > 1 ? linkedHandler(r.filePath, r.line, r.handler) : undefined;
    const decl = (linked !== undefined ? named.find((x) => x.symbol === linked) : undefined) ?? named.find((x) => x.fn === inFile?.fn) ?? named[0];
    if (!decl) continue;
    if (decl.symbol !== r.handler) { r.handler = decl.symbol; counts.routeMap = (counts.routeMap ?? 0) + 1; }
  }

  for (const row of project.deadCode?.exports ?? []) {
    const ix = indexes.get(row.filePath);
    if (!ix) continue;
    const q = ix.functionSymbol(row.name, row.line);
    if (q !== row.name) { row.name = q; counts.deadCode = (counts.deadCode ?? 0) + 1; }
  }

  return counts;
}
