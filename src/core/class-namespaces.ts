import type { ClassInfo, FileAnalysis } from "../types/analysis.js";
import { loadedFactsFor } from "./plugin-facts.js";
import type { AnalysisPatch } from "./analysis-patches.js";

/**
 * Out-of-line definitions written through a namespace their file never opens
 * (`void Away::Club::play() {` in a source file that only includes the header
 * declaring `namespace Away { class Club … }`). The file alone cannot tell a
 * namespace from an enclosing class there, so its plugin names the part
 * `Away::Club`; once every file is read, a part no class of that path is
 * declared for, whose leading names are the namespace of exactly one declared
 * class of the remaining name, becomes that class's part: `Club` of namespace
 * `Away`. A class nested in a class (`Outer::Inner`) is declared under its path
 * and keeps it. A part written with no qualifier at all (`void Club::sign() {` after `using namespace league;`)
 * joins the class of that name a header it includes (or is paired with by file name) declares in a namespace the
 * file opens, when that is exactly one namespace: the file states none, so it would otherwise count as a second,
 * namespace-less class. States the places and writes nothing; once they are applied it finds none.
 */
export function namespacedPartPlaces(analyses: readonly FileAnalysis[]): AnalysisPatch[] {
  // Declared classes by language + name → the namespaces declaring one ("" for none).
  const declared = new Map<string, Set<string>>();
  // The files declaring a namespaced class, by language + name, with the namespace each declares it in.
  const declarers = new Map<string, Array<{ file: string; namespace: string }>>();
  let namespaced = false;
  for (const a of analyses) {
    for (const cls of a.classes) {
      if (cls.namespace) namespaced = true;
      if (cls.extension) continue;
      const key = `${a.language}\0${cls.name}`;
      (declared.get(key) ?? declared.set(key, new Set()).get(key)!).add(cls.namespace ?? "");
      if (cls.namespace) (declarers.get(key) ?? declarers.set(key, []).get(key)!).push({ file: a.filePath, namespace: cls.namespace });
    }
  }
  const places: AnalysisPatch[] = [];
  if (!namespaced) return places;
  for (const a of analyses) {
    // What the file includes and opens, read once per file for every bare part in it.
    let scope: FileScope | undefined;
    for (const [i, cls] of a.classes.entries()) {
      if (cls.extension && !cls.name.includes("::") && !cls.namespace) {
        scope ??= fileScope(a);
        const ns = bareExtensionNamespace(scope, cls, declarers.get(`${a.language}\0${cls.name}`), declared.get(`${a.language}\0${cls.name}`));
        if (ns) places.push({ file: a.filePath, class: i, name: cls.name, namespace: ns });
        continue;
      }
      if (!cls.extension || !cls.name.includes("::") || declared.has(`${a.language}\0${cls.name}`)) continue;
      const place = namespacePlacement(cls, (name) => declared.get(`${a.language}\0${name}`));
      if (place) places.push({ file: a.filePath, class: i, ...place });
    }
  }
  return places;
}

function namespacePlacement(
  cls: ClassInfo,
  namespacesOf: (name: string) => ReadonlySet<string> | undefined,
): { name: string; namespace: string } | null {
  const segments = cls.name.split("::");
  // The shortest qualifier first: `A::B::Club` is `Club` of `A::B` before it is `B::Club` of `A`.
  for (let k = segments.length - 1; k >= 1; k--) {
    const name = segments.slice(k).join("::");
    const written = segments.slice(0, k).join("::");
    const spaces = namespacesOf(name);
    if (!spaces) continue;
    // Written inside a namespace of its own (`namespace League { void Away::Club::play() {} }`) the path is
    // relative to it; else it names the namespace from the top.
    const candidates = [cls.namespace ? `${cls.namespace}::${written}` : null, written].filter((n): n is string => !!n);
    const hit = candidates.find((n) => spaces.has(n));
    if (hit) return { name, namespace: hit };
  }
  return null;
}

/** The file's name without directory or extension (`src/orm/Club.cc` → `Club`). */
function fileStem(path: string): string {
  const base = path.slice(path.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(0, dot) : base;
}

interface FileScope {
  /** The file's own stem: a header of that name is its pair. */
  ownStem: string;
  /** The paths its includes are written as, without leading `./` and `../`. */
  includes: string[];
  /** Every `using` source: a namespace (`league::cup`) or a name inside one (`league::Club`). */
  usings: Set<string>;
  /** The language's separator between a namespace and a name inside it. */
  separator: string;
}

function fileScope(a: FileAnalysis): FileScope {
  const includes: string[] = [];
  const usings = new Set<string>();
  for (const imp of a.imports) {
    if (imp.includeStem) includes.push(imp.source.replace(/^(?:\.{1,2}[\\/])+/, ""));
    else usings.add(imp.source);
  }
  return { ownStem: fileStem(a.filePath), includes, usings, separator: loadedFactsFor(a.language)?.nestedTypeSeparator ?? "::" };
}

/**
 * The one namespace an unqualified part belongs to: where every declaration of the class sits in a namespace (none
 * at top level), a declaring file is included by the part's file (by the path written) or, when it includes none,
 * shares its name, and the file opens that
 * namespace (`using namespace league;`, or `using league::Club;` naming the class itself).
 */
function bareExtensionNamespace(
  scope: FileScope,
  cls: ClassInfo,
  declarers: ReadonlyArray<{ file: string; namespace: string }> | undefined,
  spaces: ReadonlySet<string> | undefined,
): string | null {
  if (!declarers || spaces?.has("")) return null;
  // The declaring files the part's file includes by path; only when it includes none of them, the one it is paired
  // with by file name (`club.cc` beside `club.h`).
  const included = declarers.filter((d) => scope.includes.some((src) => d.file === src || d.file.endsWith(`/${src}`)));
  const hits = new Set<string>();
  for (const d of included.length > 0 ? included : declarers.filter((d) => fileStem(d.file) === scope.ownStem)) {
    if (scope.usings.has(d.namespace) || scope.usings.has(`${d.namespace}${scope.separator}${cls.name}`)) hits.add(d.namespace);
  }
  return hits.size === 1 ? [...hits][0]! : null;
}
