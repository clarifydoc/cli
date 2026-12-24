import type { ClassInfo, FileAnalysis, Language } from "../types/analysis.js";
import { splitTopLevel } from "../extractors/shared/split-top-level.js";
import { manifestFor } from "../extractors/registry.js";
import { packageAt } from "./class-evidence.js";
import { classesOpenAt } from "./class-nesting.js";
import { ownerIndex, type OwnerIndex } from "./owner-paths.js";
import { classKey, twinClassNames, typeParameterCount } from "./twin-classes.js";

/**
 * Which of two classes of one name a written type means where a class is named by its name and its number of type
 * parameters (`typeParameterCountNamesClass`, C#: `Outcome` beside `Outcome<T>`, in one file or in two).
 */

/** How many type arguments a type states for the class: `<Club>` is 1, `<>` 1, `<,>` 2. */
function countArguments(text: string, open: number): number | undefined {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "<") depth++;
    else if (text[i] === ">" && --depth === 0) return splitTopLevel(text.slice(open + 1, i), { brackets: "<>()[]", quotes: "", tail: "keep" }).length;
  }
  return undefined;
}

/** How a written type spells a class: its number of type arguments, and the path before its name (`League.Cup`, "" for none). */
export interface Spelling {
  arity: number;
  qualifier: string;
}

/**
 * How `written` spells the class `name`: no arguments for `Outcome`, one for `League.Outcome<Club>?`. Where the name stands
 * inside another type (`Task<Outcome<Club>>`) every mention must agree. Undefined where the text does not spell the class
 * (an alias, a type nobody wrote), its mentions differ, or its owner is written with arguments (`Table<T>.Outcome`).
 */
export function spellingOf(written: string | null | undefined, name: string): Spelling | undefined {
  if (!written) return undefined;
  let found: Spelling | undefined;
  for (let at = written.indexOf(name); at >= 0; at = written.indexOf(name, at + name.length)) {
    const end = at + name.length;
    if (/[\w@$]/.test(written[at - 1] ?? "") || /[\w$]/.test(written[end] ?? "")) continue;
    let head = at;
    while (head > 0 && /[\w.:]/.test(written[head - 1]!)) head--;
    if (written[head - 1] === ">" && head < at) return undefined;
    let next = end;
    while (written[next] === " ") next++;
    // `Outcome.Reason`: the owner of what is meant.
    if (written[next] === ".") continue;
    const arity = written[next] === "<" ? countArguments(written, next) : 0;
    if (arity === undefined) return undefined;
    let cut = at;
    while (cut > head && /[.:]/.test(written[cut - 1]!)) cut--;
    const qualifier = written.slice(head, cut).replace(/^(?:global)?::/, "");
    // The type itself, whatever its arguments mention.
    if (written.slice(0, head).trim() === "") return { arity, qualifier };
    if (found && (found.arity !== arity || found.qualifier !== qualifier)) return undefined;
    found = { arity, qualifier };
  }
  return found;
}

interface Declaration {
  cls: ClassInfo;
  file: string;
  arity: number;
  /** Its language, project and namespace: what twins share. */
  scope: string;
  namespace: string;
  /** The classes around it and its own name. */
  path: string;
}

const aliasKey = (reach: string, name: string): string => `${reach}\0\0${name}`;

export interface TypeRef {
  typeName: string;
  typeFile: string;
}

/**
 * The classes of a run that share a name and a namespace and differ in their number of type parameters. A class written in
 * parts (`ClassInfo.partial`) is left to the lookup by name, which reads its other files.
 */
export class ArityTwins {
  private readonly byName = new Map<string, Declaration[]>();
  private readonly analysisOf = new Map<string, FileAnalysis>();
  private readonly owners = new Map<string, OwnerIndex>();
  /** What a type alias of a twin's own name stands for, by the file it reaches, or the language and project of one every file sees. */
  private readonly aliases = new Map<string, string>();

  constructor(analyses: readonly FileAnalysis[], private readonly projectOf: (a: FileAnalysis) => string | undefined = (a) => a.projectId) {
    const named = new Map<string, Array<{ a: FileAnalysis; cls: ClassInfo }>>();
    for (const a of analyses) {
      if (!manifestFor(a.language as Language)?.typeParameterCountNamesClass) continue;
      for (const cls of a.classes) if (!cls.synthetic) (named.get(cls.name) ?? named.set(cls.name, []).get(cls.name)!).push({ a, cls });
    }
    for (const [name, all] of named) {
      if (all.every(({ cls }) => typeParameterCount(cls) === typeParameterCount(all[0]!.cls))) continue;
      const scopes = new Map<string, Declaration[]>();
      for (const { a, cls } of all) {
        this.analysisOf.set(a.filePath, a);
        const path = this.ownersOf(a).classSymbol(cls.name, cls.line);
        const namespace = packageAt(a, cls.line);
        const scope = [a.language, projectOf(a) ?? "", namespace].join("\0");
        (scopes.get(scope) ?? scopes.set(scope, []).get(scope)!).push({ cls, file: a.filePath, arity: typeParameterCount(cls), scope, namespace, path });
      }
      const twins = [...scopes.values()].filter((ds) => ds.some((d) => d.arity !== ds[0]!.arity) && !ds.some((d) => d.cls.partial)).flat();
      if (twins.length > 0) this.byName.set(name, twins);
    }
    if (this.byName.size === 0) return;
    for (const a of analyses) {
      if (!manifestFor(a.language as Language)?.typeParameterCountNamesClass) continue;
      for (const t of a.typeAliases ?? []) if (this.byName.has(t.name)) this.aliases.set(aliasKey(t.fileScoped ? a.filePath : this.everyFile(a), t.name), t.type);
    }
  }

  private everyFile(a: FileAnalysis): string {
    return `${a.language}\0${this.projectOf(a) ?? ""}`;
  }

  /** The type `name` stands for in `from` where an alias gives it that name (`using Outcome = League.Outcome<Club>`). */
  private aliased(name: string, from: FileAnalysis | undefined): string | undefined {
    return from && (this.aliases.get(aliasKey(from.filePath, name)) ?? this.aliases.get(aliasKey(this.everyFile(from), name)));
  }

  private ownersOf(a: FileAnalysis): OwnerIndex {
    let ix = this.owners.get(a.filePath);
    if (!ix) this.owners.set(a.filePath, (ix = ownerIndex(a)));
    return ix;
  }

  /** Whether some file of the run declares `name` with two numbers of type parameters in one namespace. */
  has(name: string): boolean {
    return this.byName.has(name);
  }

  /**
   * The class `written` (at `line` of `from`) means, where the lookup by name found `name` in `file` and that declaration
   * has twins of another type-parameter count: the one of the written count in the innermost scope around the line that
   * holds one, by its own key (`classKey`) where its file declares the name twice. Null where the text shows no count, no
   * twin has it or two declarations do (`#if`): the lookup's own answer stands. A bare name an alias of the file takes means
   * what the alias states, unless the line's own scope declares the name.
   */
  named(name: string, file: string, written: string | null | undefined, from?: FileAnalysis, line?: number): TypeRef | null {
    const all = this.byName.get(name);
    const here = all?.filter((d) => d.file === file);
    if (!all || !here || here.length === 0) return null;
    let spelling = spellingOf(written, name);
    if (!spelling) return null;
    const around = from && line ? classesOpenAt(from.classes, line, true).map((c) => this.ownersOf(from).classSymbol(c.name, c.line)).sort((x, y) => y.split(".").length - x.split(".").length) : [];
    const paths = [...around.map((scope) => `${scope}.${name}`), name];
    const alias = spelling.arity === 0 && !spelling.qualifier ? this.aliased(name, from) : undefined;
    if (alias !== undefined) {
      const at = `${packageAt(from, line)}.`;
      const declaredHere = here.some((d) => paths.includes(d.path) && (!d.namespace || at.startsWith(`${d.namespace}.`)));
      if (!declaredHere) spelling = spellingOf(alias, name);
      if (!spelling) return null;
    }
    const { arity, qualifier } = spelling;
    const scopes = new Set(here.map((d) => d.scope));
    const fitting = all.filter((d) => d.arity === arity && scopes.has(d.scope));
    if (fitting.length === 0) return null;
    const one = (hits: readonly Declaration[]): TypeRef | null => (hits.length === 1 ? this.refTo(hits[0]!) : null);
    // Written through its namespace or its owner: that one, wherever the line stands.
    if (qualifier) return one(fitting.filter((d) => `.${d.namespace}.${d.path}`.endsWith(`.${qualifier}.${name}`)));
    for (const path of paths) {
      const hits = fitting.filter((d) => d.path === path);
      if (hits.length > 0) return one(hits);
    }
    return null;
  }

  /** Whether `file` and `other` each declare a class `name` of one group of twins. */
  together(name: string, file: string, other: string): boolean {
    const scopesIn = (f: string): string[] => (this.byName.get(name) ?? []).filter((d) => d.file === f).map((d) => d.scope);
    const there = scopesIn(other);
    return scopesIn(file).some((s) => there.includes(s));
  }

  private refTo(d: Declaration): TypeRef {
    return { typeName: twinClassNames(this.analysisOf.get(d.file)!.classes)?.has(d.cls.name) ? classKey(d.cls) : d.cls.name, typeFile: d.file };
  }
}
