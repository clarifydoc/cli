import type { ClassInfo, FileAnalysis, FunctionInfo, ImportInfo, Language } from "../types/analysis.js";
import { ownValue } from "../extractors/shared/own-value.js";
import { escapeRegex } from "../extractors/plugins/shared/path-utils.js";
import { manifestFor } from "../extractors/registry.js";
import { classEncloses, classHolders, classesAround, classesInOrder, classesOpenAt } from "./class-nesting.js";
import { importsAtLine, isWildcardImport } from "./import-scope.js";
import { bareSupertypeName } from "./typed-receivers.js";

/**
 * Which of two same-named classes of one file a written name means, where a language keeps such twins apart by their owner
 * (`twinClassesByOwner`: `Entry` nested in `HomeTable` and in `AwayTable`). One lookup for every reader: the linker, the
 * injected members, the implementations of an interface and the class graph.
 */

const twinNamesMemo = new WeakMap<readonly ClassInfo[], Set<string> | null>();

/**
 * The names a file declares more than once (`Garage::Table` and `League::Table`, two nested `Builder`s, a reopened
 * class); null for the usual file with none. Memoized per `classes` array, which the index, `classAt` and the twin
 * lookups all read.
 */
export function twinClassNames(classes: readonly ClassInfo[]): Set<string> | null {
  if (classes.length < 2) return null;
  const hit = twinNamesMemo.get(classes);
  if (hit !== undefined) return hit;
  const seen = new Set<string>();
  let twins: Set<string> | null = null;
  for (const c of classes) {
    if (c.synthetic) continue;
    if (seen.has(c.name)) (twins ??= new Set()).add(c.name);
    seen.add(c.name);
  }
  twinNamesMemo.set(classes, twins);
  return twins;
}

/**
 * Whether `language` tells two classes of one name in a file apart by the class around each: one spelled by its owner
 * (`twinClassesByOwner`), or one that is an attribute of it (`nestedClassesAreMembers`).
 */
export function twinsKnownByOwner(language: string | undefined): boolean {
  const manifest = manifestFor(language as Language);
  return !!manifest?.twinClassesByOwner || !!manifest?.nestedClassesAreMembers;
}

/** A twin's key: the name and the line it is declared on. */
export function classKey(cls: ClassInfo): string {
  return `${cls.name}@L${cls.line}`;
}

/** The key a type reference gives `cls` of `classes`: its own where the file declares the name twice, else the name. */
export function classKeyIn(classes: readonly ClassInfo[], cls: ClassInfo): string {
  return twinClassNames(classes)?.has(cls.name) ? classKey(cls) : cls.name;
}

/** Which side of a class and its companion object a name written there means: a member called on it is the object's. */
export type TwinSide = "class" | "object";

/** The names of the classes `cls` of `analysis` extends, transitively as far as the reader can follow them. */
export type InheritedNames = (cls: ClassInfo, analysis: FileAnalysis) => ReadonlySet<string>;

/** The classes of one name in a file, by the path the source reaches each through. */
interface Twins {
  byPath: Map<string, ClassInfo[]>;
  /** By the name of the class around each: what a class extending that one inherits. */
  byOwner: Map<string, ClassInfo[]>;
  /** Those a function's own body declares: visible in it alone. */
  held: Array<{ cls: ClassInfo; holder: FunctionInfo }>;
}

interface Nesting {
  holders: Map<ClassInfo, FunctionInfo>;
  /** `membersOfClasses`' answer. */
  members?: ReadonlyMap<ClassInfo, ClassInfo>;
  /** `classesNamed`' answer, of every name. */
  named?: ReadonlyMap<string, readonly ClassInfo[]>;
  paths: Map<ClassInfo, readonly string[]>;
  twins: Map<string, Twins | null>;
  importBlocks: Map<ImportInfo, Block | null>;
  /** `classesByName`'s answer. */
  byName?: readonly ClassInfo[];
  /** `holdsFunctionTwins`' answer. */
  heldTwins?: boolean;
  /** `narrowestByLine` of the file's classes. */
  around?: ReadonlyMap<number, ClassInfo>;
  /** `narrowestByLine` of the classes `heldTwinAt` tells apart, by their name. */
  heldAt: Map<string, ReadonlyMap<number, ClassInfo>>;
}
type Block = { line: number; endLine: number };

const nestingMemo = new WeakMap<readonly ClassInfo[], Nesting>();

function nestingOf(analysis: FileAnalysis): Nesting {
  let n = nestingMemo.get(analysis.classes);
  if (!n) nestingMemo.set(analysis.classes, (n = { holders: classHolders(analysis), paths: new Map(), twins: new Map(), importBlocks: new Map(), heldAt: new Map() }));
  return n;
}

/** The classes another class of the file holds, each with the innermost one around it, where a nested class is an attribute of its owner (`nestedClassesAreMembers`); none elsewhere. */
function membersOfClasses(analysis: FileAnalysis): ReadonlyMap<ClassInfo, ClassInfo> {
  return (nestingOf(analysis).members ??= manifestFor(analysis.language as Language)?.nestedClassesAreMembers ? classesAround(classesInOrder(analysis.classes)) : new Map());
}

/** The number of type parameters a class declares. */
export function typeParameterCount(cls: ClassInfo): number {
  return cls.typeParameters?.length ?? 0;
}

/**
 * The classes called `name` that their number of type parameters alone tells from every namesake of the file, where that
 * number is part of a class's name (`typeParameterCountNamesClass`: `Outcome` beside `Outcome<T>`). None elsewhere, nor
 * of two that share the number (`#if`), nor of a class written in parts (`ClassInfo.partial`), whose other parts another
 * file may hold.
 */
function classesNamedByCount(analysis: FileAnalysis, name: string): readonly ClassInfo[] {
  if (!manifestFor(analysis.language as Language)?.typeParameterCountNamesClass || !twinClassNames(analysis.classes)?.has(name)) return [];
  const named = classesNamed(analysis, name).filter((c) => !c.synthetic);
  if (named.some((c) => c.partial)) return [];
  return named.filter((c) => !named.some((o) => o !== c && typeParameterCount(o) === typeParameterCount(c)));
}

/** The name `cls` goes by where its number of type parameters may tell it from its namesakes of the file (`classesNamedByCount`): its own key then, else its name. */
export function countTwinName(analysis: FileAnalysis, cls: ClassInfo): string {
  return classesNamedByCount(analysis, cls.name).includes(cls) ? classKey(cls) : cls.name;
}

/** The classes of the file called `name`, in its order. */
function classesNamed(analysis: FileAnalysis, name: string): readonly ClassInfo[] {
  const n = nestingOf(analysis);
  if (!n.named) {
    const named = (n.named = new Map<string, ClassInfo[]>());
    for (const c of analysis.classes) (named.get(c.name) ?? named.set(c.name, []).get(c.name)!).push(c);
  }
  return n.named.get(name) ?? [];
}

const holds = (outer: Block, inner: Block): boolean => outer.line <= inner.line && inner.endLine <= outer.endLine;
const size = (b: Block): number => b.endLine - b.line;

/** The function whose own body declares `cls`, no class between them. */
function directHolder(analysis: FileAnalysis, cls: ClassInfo): FunctionInfo | undefined {
  const holder = nestingOf(analysis).holders.get(cls);
  return holder && !analysis.classes.some((c) => c !== cls && c.line > holder.line && c.line < cls.line && holds(c, cls) && holds(holder, c)) ? holder : undefined;
}

/**
 * The names around `cls`, outermost first, and its own: the path the source writes it by. A function on the way stands
 * as a step no written path spells, so what it holds is reached from inside it alone.
 */
export function writtenOwnerPath(analysis: FileAnalysis, cls: ClassInfo): readonly string[] {
  const { paths } = nestingOf(analysis);
  let path = paths.get(cls);
  if (!path) {
    const around = analysis.classes.filter((c) => c !== cls && !c.synthetic && holds(c, cls) && size(c) > size(cls)).sort((a, b) => size(b) - size(a));
    path = [...around, cls].flatMap((c) => {
      const holder = directHolder(analysis, c);
      return [...(holder ? [`${holder.name}()${holder.line}`] : []), ...(c.owner?.split(".") ?? []), c.name];
    });
    paths.set(cls, path);
  }
  return path;
}

/**
 * The classes the file's own names mean from outside a function: of a class some function holds and a namesake at the top of
 * the file (`function setup() { class Club {} }` beside `class Club {}`), the second alone, since no import and no other
 * function reaches the first by name. A namesake nested in a class is left out the same way only where it is an attribute
 * of its owner (`nestedClassesAreMembers`: `Club.Kit`, never a bare `Kit`). Every class where the file has no such pair,
 * and where one whose function the reader cut short looks the same.
 */
export function classesByName(analysis: FileAnalysis): readonly ClassInfo[] {
  const names = twinClassNames(analysis.classes);
  if (!names) return analysis.classes;
  const nesting = nestingOf(analysis);
  if (nesting.byName) return nesting.byName;
  const { holders } = nesting;
  const members = membersOfClasses(analysis);
  const open = new Set<string>();
  for (const c of analysis.classes) if (!c.synthetic && names.has(c.name) && !holders.has(c) && !analysis.classes.some((o) => !o.synthetic && classEncloses(o, c))) open.add(c.name);
  const hidden = (c: ClassInfo): boolean => open.has(c.name) && (holders.has(c) || members.has(c));
  return (nesting.byName = (holders.size === 0 && members.size === 0) || open.size === 0 ? analysis.classes : analysis.classes.filter((c) => !hidden(c)));
}

/** Whether a function of the file holds a class whose name the file declares again. */
export function holdsFunctionTwins(analysis: FileAnalysis): boolean {
  const names = twinClassNames(analysis.classes);
  if (!names) return false;
  const nesting = nestingOf(analysis);
  return (nesting.heldTwins ??= [...nesting.holders.keys()].some((c) => !c.synthetic && names.has(c.name)));
}

/**
 * The class named `name` the narrowest function around `line` declares, where the file declares the name again elsewhere.
 * Null where none or two are. `inHeader`: the name is written in the header of the function starting at `line`, which sees
 * nothing its body declares.
 */
export function functionTwin(analysis: FileAnalysis, line: number, name: string, inHeader = false): ClassInfo | null {
  if (!twinClassNames(analysis.classes)?.has(name)) return null;
  const { holders } = nestingOf(analysis);
  let out: ClassInfo | null = null;
  let span = Infinity;
  for (const cls of analysis.classes) {
    const holder = cls.name === name && !cls.synthetic ? holders.get(cls) : undefined;
    if (!holder || line < holder.line || line > holder.endLine || size(holder) > span || (inHeader && holder.line === line)) continue;
    out = size(holder) < span ? cls : null;
    span = size(holder);
  }
  return out;
}

/**
 * The class named `name`, held by a function, whose own code `line` stands in, where the file declares the name twice
 * (`home() { class Club { run() { this.kick() } } }` beside `away()`'s own `Club`): its body, or a method written apart from
 * it (a Rust `impl`). One held by a class counts too where it is an attribute of that class (`nestedClassesAreMembers`),
 * and one its number of type parameters names (`classesNamedByCount`).
 * The narrowest such; undefined where none is.
 */
export function heldTwinAt(analysis: FileAnalysis, name: string, line: number): ClassInfo | undefined {
  if (!twinClassNames(analysis.classes)?.has(name)) return undefined;
  const { holders, heldAt } = nestingOf(analysis);
  let byLine = heldAt.get(name);
  if (!byLine) {
    const members = membersOfClasses(analysis);
    const byCount = classesNamedByCount(analysis, name);
    heldAt.set(name, (byLine = narrowestByLine(classesNamed(analysis, name).filter((c) => holders.has(c) || members.has(c) || byCount.includes(c)))));
  }
  return byLine.get(line);
}

/** Whether `heldTwinAt` tells `cls` from a namesake of the file, and no narrower one of the name has the code at `line`. */
export function isHeldTwin(analysis: FileAnalysis, cls: ClassInfo, line = cls.line): boolean {
  return heldTwinAt(analysis, cls.name, line) === cls;
}

/** The one of `items` whose block, where it has one, is the narrowest; the first of several alike. */
function narrowest<T>(items: Iterable<T>, blockOf: (item: T) => Block | undefined): T | undefined {
  let out: T | undefined;
  let span = Infinity;
  for (const item of items) {
    const block = blockOf(item);
    if (!block || size(block) >= span) continue;
    out = item;
    span = size(block);
  }
  return out;
}

/**
 * By line, the class of `classes` whose code there is the narrowest, the first of two as narrow. A class's code is its
 * own lines and, outside them, those of a method written apart from it.
 */
function narrowestByLine(classes: readonly ClassInfo[]): ReadonlyMap<number, ClassInfo> {
  const code: Array<{ cls: ClassInfo; block: Block; own?: Block }> = [];
  for (const cls of classes) {
    code.push({ cls, block: cls });
    for (const m of cls.methods) if (m.line < cls.line || m.endLine > cls.endLine) code.push({ cls, block: m, own: cls });
  }
  const out = new Map<number, ClassInfo>();
  // The widest first, so that a narrower one writes over it.
  for (const { cls, block, own } of code.reverse().sort((a, b) => size(b.block) - size(a.block))) {
    for (let line = block.line; line <= block.endLine; line++) if (!own || line < own.line || line > own.endLine) out.set(line, cls);
  }
  return out;
}

/** The narrowest class whose code `line` stands in, where `heldTwinAt` tells it from a namesake: what `this` is there. */
export function heldTwinAround(analysis: FileAnalysis, line: number): ClassInfo | undefined {
  if (!holdsFunctionTwins(analysis) && !(twinClassNames(analysis.classes) && (membersOfClasses(analysis).size > 0 || manifestFor(analysis.language as Language)?.typeParameterCountNamesClass))) return undefined;
  const cls = (nestingOf(analysis).around ??= narrowestByLine(analysis.classes.filter((c) => !c.synthetic))).get(line);
  return cls && isHeldTwin(analysis, cls, line) ? cls : undefined;
}

/** The classes of `target` named `name` where it declares them in two scopes or more; a class and its companion alone are one type under one name (null). */
function twinsOf(target: FileAnalysis, name: string): Twins | null {
  if (!twinsKnownByOwner(target.language) || !twinClassNames(target.classes)?.has(name)) return null;
  const { twins } = nestingOf(target);
  let entry = twins.get(name);
  if (entry === undefined) {
    const made: Twins = { byPath: new Map(), byOwner: new Map(), held: [] };
    const add = (map: Map<string, ClassInfo[]>, key: string, cls: ClassInfo): void => void (map.get(key)?.push(cls) ?? map.set(key, [cls]));
    for (const cls of target.classes) {
      if (cls.name !== name || cls.synthetic) continue;
      const path = writtenOwnerPath(target, cls);
      add(made.byPath, path.join("."), cls);
      const holder = directHolder(target, cls);
      if (holder) made.held.push({ cls, holder });
      else if (path.length > 1) add(made.byOwner, path.at(-2)!, cls);
    }
    twins.set(name, (entry = made.byPath.size > 1 ? made : null));
  }
  return entry;
}

/** Whether a file of a language that tells twins apart declares `name` in two scopes. */
export function inSeveralScopes(target: FileAnalysis, name: string): boolean {
  return twinsOf(target, name) !== null;
}

/** Adds to `names` every supertype `start` states, and those of each class `declared` finds for one (its name, and the class stating it). */
export function addSupertypeNames<T extends { cls: ClassInfo }>(names: Set<string>, start: T, declared: (name: string, by: T) => readonly T[]): void {
  const queue = [start];
  for (const by of queue) {
    for (const base of [by.cls.extends, ...by.cls.implements]) {
      const name = bareSupertypeName(base);
      if (!name || names.has(name)) continue;
      names.add(name);
      queue.push(...declared(name, by));
    }
  }
}

/** The names the classes of one file extend, followed through that file's own classes. */
const inheritedInFile: InheritedNames = (cls, analysis) => {
  const names = new Set<string>();
  addSupertypeNames(names, { cls }, (name) => analysis.classes.filter((c) => c.name === name).map((c) => ({ cls: c })));
  return names;
};

/** The narrowest class or function around an import: it binds its names there alone. Null at the top of the file. */
function importBlock(from: FileAnalysis, imp: ImportInfo): Block | null {
  const { importBlocks } = nestingOf(from);
  let block = importBlocks.get(imp);
  if (block === undefined) {
    const blocks: Block[] = [...from.classes, ...from.functions, ...from.classes.flatMap((c) => c.methods)];
    block = narrowest(blocks, (b) => (b.line <= imp.line && imp.line <= b.endLine ? b : undefined)) ?? null;
    importBlocks.set(imp, block);
  }
  return block;
}

/**
 * Whether an import of the file binds `name`, or may (a star import), while the file's own classes of it are each an attribute
 * of another (`from library import Kit` beside `class Club: class Kit(Kit)`): a type written as the bare `name` is the
 * imported one. A class a method declares is none: that method's code names it.
 */
export function nestedBesideImport(analysis: FileAnalysis | undefined, name: string): analysis is FileAnalysis {
  if (!analysis || !manifestFor(analysis.language as Language)?.nestedClassesAreMembers || !analysis.imports.some((i) => !i.isType && !i.scope && (i.specifiers.includes(name) || isWildcardImport(i)))) return false;
  const members = membersOfClasses(analysis);
  const { holders } = nestingOf(analysis);
  const named = classesNamed(analysis, name);
  return named.length > 0 && named.every((c) => members.has(c) && !holders.has(c));
}

/** Whether every class `name` of `analysis` is held by a function whose lines do not hold `line` of `file`: no code there can name one. */
export function heldAwayFrom(analysis: FileAnalysis, name: string, file: string, line: number): boolean {
  const { holders } = nestingOf(analysis);
  if (holders.size === 0) return false;
  const named = classesNamed(analysis, name);
  return named.length > 0 && named.every((c) => {
    const holder = holders.get(c);
    return !!holder && !(file === analysis.filePath && holder.line <= line && line <= holder.endLine);
  });
}

/** The class `leaf` (`Kit`, or a `Club::Kit` of a method of `Club`) the innermost function around `line` declares in its own body; undefined when none does. */
export function functionLocalClass(analysis: FileAnalysis, leaf: string, line: number): ClassInfo | undefined {
  let best: { cls: ClassInfo; holder: FunctionInfo } | undefined;
  for (const [cls, outer] of nestingOf(analysis).holders) {
    if (cls.extension || !(outer.line <= line && line <= outer.endLine) || (cls.name !== leaf && !cls.name.endsWith(`::${leaf}`))) continue;
    const holder = directHolder(analysis, cls);
    if (holder && (!best || size(holder) < size(best.holder))) best = { cls, holder };
  }
  return best?.cls;
}

/** The class called `name` that code at `line` of `file` can name: one no function holds, before one held by a function around the line. */
export function classInReach(analysis: FileAnalysis, name: string, file: string, line: number): ClassInfo | undefined {
  const { holders } = nestingOf(analysis);
  const named = classesNamed(analysis, name).filter((c) => !c.extension);
  return named.find((c) => !holders.has(c)) ?? named.find((c) => file === analysis.filePath && holds(holders.get(c)!, { line, endLine: line }));
}

/** Whether a function `cls` declares holds `line` below its header: a name written there sees nothing the class body binds. */
export function insideFunctionOf(analysis: FileAnalysis, cls: ClassInfo, line: number): boolean {
  const below = (f: Block): boolean => f.line >= cls.line && f.line < line && line <= f.endLine;
  return cls.methods.some(below) || analysis.functions.some(below);
}

/** Whether `name` is what an import calls the module `file` is: its own stem, or the directory it is the index file of. */
export function namesModule(file: string, name: string): boolean {
  const segments = file.split("/");
  return segments.at(-1)!.replace(/\.[^.]+$/, "") === name || segments.at(-2) === name;
}

/**
 * The names of a type's path in `written` whose last one is `name` (`List[HomeTable.Entry]` and `Entry` → `["HomeTable",
 * "Entry"]`); the bare name where nothing in it does.
 */
export function pathTo(written: string | null | undefined, name: string): string[] {
  const path = written ? new RegExp(`(?:^|[^\\w.])((?:\\w+\\.)*)${escapeRegex(name)}(?![\\w.])`).exec(written)?.[1] : undefined;
  return [...(path ? path.slice(0, -1).split(".") : []), name];
}

/**
 * The one of two same-named classes of `target` that `written` means at `line` of `from`: the names as the source has
 * them, the last one the class (`["HomeTable", "Entry"]`; `["Entry"]` after `import league.HomeTable.Entry`). The scopes
 * around the line are asked from the inside out, each for what it declares (a function's own class, a class nested
 * in it), what its class inherits, and what an import written in it binds; then the file's imports and its package. Null
 * where the file declares the name in one scope, nothing names a twin, or two are named equally well: the lookup's own
 * answer stands then, as the guess it is. Where a nested class is an attribute of its owner (`nestedClassesAreMembers`), a
 * bare name sees the class body it is written in alone: not from a method in it, not from a class nested in it, not
 * what the class inherits. A path (`Junior.Kit`) does reach what its owner inherits.
 */
export function namedTwin(
  from: FileAnalysis,
  target: FileAnalysis,
  line: number | undefined,
  written: readonly string[],
  name: string,
  opts: { side?: TwinSide; inherited?: InheritedNames; /** The class whose header writes the name: its own body is no scope of it. */ header?: ClassInfo } = {},
): ClassInfo | null {
  const twins = twinsOf(target, name);
  // A function's own class is that function's in every language that has them.
  if (!twins && from === target && line && written.length === 1 && !twinsKnownByOwner(target.language)) return functionTwin(target, line, name);
  if (!twins || written.length === 0) return null;
  const members = !!manifestFor(target.language as Language)?.nestedClassesAreMembers;
  const side = opts.side ?? "class";
  const inherited = opts.inherited ?? inheritedInFile;
  const [head, ...rest] = written as readonly [string, ...string[]];
  const sided = (hits: readonly ClassInfo[]): ClassInfo | null => {
    if (hits.length === 1) return hits[0]!;
    const one = hits.filter((c) => !!c.companionObject === (side === "object"));
    return one.length === 1 && hits.length === 2 ? one[0]! : null;
  };

  const pkg = target.packageName ?? "";
  /**
   * The twins whose own path one of `paths` ends with, by the longest such; null for two. What is left before it is the
   * package, which an import may write from its last names on; or, where files are modules (`members`), the import's module
   * (its first `module` names) or a path to the file's own.
   */
  const spelled = (paths: ReadonlyArray<{ path: readonly string[]; module?: number }>): readonly ClassInfo[] | null => {
    let best: { key: string; length: number } | null = null;
    let tied = false;
    for (const { path, module } of paths) {
      for (let cut = 0; cut < path.length; cut++) {
        const key = path.slice(cut).join(".");
        if (!twins.byPath.has(key) || (cut > 0 && !(members ? cut === module || (cut > (module ?? 0) && namesModule(target.filePath, path[cut - 1]!)) : `.${pkg}`.endsWith(`.${path.slice(0, cut).join(".")}`)))) continue;
        const length = path.length - cut;
        if (!best || length > best.length) {
          best = { key, length };
          tied = false;
        } else if (length === best.length && key !== best.key) tied = true;
        break;
      }
    }
    return tied ? null : best ? twins.byPath.get(best.key)! : [];
  };
  /** What `imports` say of the name: undefined where they say nothing. */
  const throughImports = (imports: readonly ImportInfo[]): ClassInfo | null | undefined => {
    const bound: Array<{ path: string[]; module: number }> = [];
    for (const imp of imports) {
      const exported = ownValue(imp.aliases, head) ?? (imp.specifiers.includes(head) ? head : undefined);
      if (exported === undefined) continue;
      const source = imp.source.split(".");
      // `import cup.table as t`: `t` is the module, where files are modules.
      if (members && imp.isNamespace && !source.includes(head)) {
        bound.push({ path: [...source, ...rest], module: source.length });
        continue;
      }
      // `import league.HomeTable.Entry` states the name in its path, `import league.HomeTable.{Entry, Row}` beside it.
      bound.push({ path: source.at(-1) !== exported || imp.specifiers.length > 1 ? [...source, exported, ...rest] : [...source, ...rest], module: source.length });
    }
    if (bound.length > 0) return sided(spelled(bound) ?? []);
    const wild = imports.flatMap((i) => {
      if (i.inScope) return i.inScope.names || i.inScope.except?.includes(head) ? [] : [{ path: [...i.inScope.module.split("."), ...written] }];
      return isWildcardImport(i) ? [{ path: [...i.source.split("."), ...written] }] : [];
    });
    const hits = wild.length > 0 ? spelled(wild) : [];
    return hits === null ? null : hits.length > 0 ? sided(hits) : undefined;
  };
  const throughBases = (cls: ClassInfo): ClassInfo | null | undefined => {
    if (rest.length > 0 || twins.byOwner.size === 0 || (!cls.extends && cls.implements.length === 0)) return undefined;
    const hits = [...inherited(cls, from)].flatMap((n) => twins.byOwner.get(n) ?? []);
    if (hits.length === 0) return undefined;
    return new Set(hits.map((c) => writtenOwnerPath(target, c).join("."))).size === 1 ? sided(hits) : null;
  };

  const own = from === target;
  const imports = importsAtLine(from, line).map((imp) => ({ imp, block: importBlock(from, imp) })).filter(({ block }) => !block || !line || holds(block, { line, endLine: line }));
  const held = own && line ? twins.held.filter((h) => holds(h.holder, { line, endLine: line })) : [];
  let open = line ? classesOpenAt(from.classes, line, true).filter((c) => c !== opts.header) : [];
  if (members) open = open.slice(0, 1).filter((c) => !insideFunctionOf(from, c, line!));
  /** What the functions around the line and the imports in them say, of those inside `scope` (null: the file). */
  const inside = (scope: ClassInfo | null): ClassInfo | null | undefined => {
    const near = held.filter((h) => !scope || holds(scope, h.holder)).sort((a, b) => size(a.holder) - size(b.holder));
    if (near.length > 0) return sided(near.filter((h) => h.holder === near[0]!.holder).map((h) => h.cls));
    const bound = imports.filter((i) => i.block && i.block !== scope && (!scope || holds(scope, i.block)));
    return bound.length > 0 ? throughImports(bound.map((i) => i.imp)) : undefined;
  };
  const nestedAt = (path: readonly string[]): readonly ClassInfo[] | undefined => (own ? twins.byPath.get([...path, ...written].join(".")) : undefined);
  /** The owners a plugin states of a class on its own line, which no line range shows. */
  const statedOwners = (cls: ClassInfo): ClassInfo | null | undefined => {
    const path = writtenOwnerPath(from, cls);
    for (let n = 1; n <= (cls.owner?.split(".").length ?? 0); n++) {
      const hits = nestedAt(path.slice(0, -n));
      if (hits) return sided(hits);
    }
    return undefined;
  };
  for (const scope of open) {
    const local = inside(scope);
    if (local !== undefined) return local;
    const nested = nestedAt(writtenOwnerPath(from, scope));
    if (nested) return sided(nested);
    const base = members ? undefined : throughBases(scope);
    if (base !== undefined) return base;
    const here = imports.filter((i) => i.block === scope);
    const bound = here.length > 0 ? throughImports(here.map((i) => i.imp)) : undefined;
    if (bound !== undefined) return bound;
    const stated = statedOwners(scope);
    if (stated !== undefined) return stated;
  }
  if (opts.header) {
    const stated = statedOwners(opts.header);
    if (stated !== undefined) return stated;
  }
  const local = inside(null);
  if (local !== undefined) return local;
  const top = nestedAt([]);
  if (top) return sided(top);
  const bound = throughImports(imports.filter((i) => !i.block).map((i) => i.imp));
  if (bound !== undefined) return bound;
  // No line says which class of the file writes the name: what any of them inherits.
  if (!line && !members) {
    const bases = new Set(from.classes.map(throughBases).filter((base) => base !== undefined));
    if (bases.size > 0) return bases.size === 1 ? [...bases][0]! : null;
  }
  // `Junior.Kit`: the class the nearest base of `Junior` nests, unless a nearer body binds the name to something else.
  if (members && rest.length > 0) {
    for (const a of own ? [target] : [target, from]) {
      const owners = a.classes.filter((c) => c.name === written.at(-2) && !c.synthetic);
      if (owners.length !== 1) continue;
      const binds = (owner: string): boolean => a.classes.some((c) => c.name === owner && !!c.boundMembers?.some((b) => b.name === name));
      const heir = [owners[0]!.name, ...inherited(owners[0]!, a)].find((n) => twins.byOwner.has(n) || binds(n));
      if (heir) return twins.byOwner.has(heir) ? sided(twins.byOwner.get(heir)!) : null;
    }
  }
  // As written in full, or a top-level name in scope in its own package and in those inside it.
  if (rest.length === 0 && !`${from.packageName ?? ""}.`.startsWith(`${pkg}.`)) return null;
  return sided(spelled([{ path: written }]) ?? []);
}
