import type { ClassInfo, FileAnalysis, ImportInfo, Language } from "../types/analysis.js";
import { factsFor } from "./plugin-facts.js";
import { buildFilePathMap } from "../extractors/shared/link-scoring.js";
import { ownValue } from "../extractors/shared/own-value.js";
import { declaredPackageAt, filesByTypePath, packageAt } from "./class-evidence.js";
import { libraryImportTest, pickDefinition } from "./definition-pick.js";
import { isExternalImportSource } from "./import-index.js";
import { isWildcardImport } from "./import-scope.js";
import { packageKeysIn } from "./outside-packages.js";
import { bareSupertypeName, sameTypeSpace } from "./typed-receivers.js";

/**
 * Which file declares a supertype a class writes through its package or namespace (`extends com.example.league.Club`,
 * `: League.IMatch`, `extends \Away\League\Club`), for every walk up a class's bases.
 *
 * `fileOf` answers with that file, `null` where the name written is no class of the project (a library's, whatever
 * project class shares its last name), and `undefined` where the qualifier decides nothing: a supertype written bare,
 * through a class (`Club.Kit`), an alias or a module, or beside a namesake whose file states no package. The bare
 * name's rules stand then.
 */
export interface WrittenSupertypes {
  fileOf(from: FileAnalysis, cls: ClassInfo | undefined, written: string): string | null | undefined;
}

/** Where one file declares the classes of a name. */
interface ClassPlaces {
  decls: ClassInfo[];
  /** Per declaration its package, or its owner's path where another class holds it (`com.example.league.Club` for its `Kit`); "" where the file states no package. */
  at: Array<{ path: string; nested: boolean }>;
}

/** What tells an import that leads out of the project (`libraryImportTest`); the well-known packages alone where absent. */
export interface OutsideImports {
  libraryImport: (source: FileAnalysis, imp: ImportInfo, name: string) => boolean;
  /** Whether an import names a third-party package a manifest of the repository declares (`declaredPackageImports`). */
  thirdParty?: (source: string, language: Language) => boolean;
}

/** The classes of `a` by name with where each is declared, and the path each is declared in, in one pass over them by position. */
function placesIn(a: FileAnalysis): { byName: Map<string, ClassPlaces>; pathOf: Map<ClassInfo, string> } {
  const out = new Map<string, ClassPlaces>();
  const pathOf = new Map<ClassInfo, string>();
  const open: ClassInfo[] = [];
  for (const c of [...a.classes].sort((x, y) => x.line - y.line || y.endLine - x.endLine)) {
    // Two classes of one range hold neither the other.
    while (open.length > 0 && (open.at(-1)!.endLine < c.line || (open.at(-1)!.line === c.line && open.at(-1)!.endLine === c.endLine))) open.pop();
    const holders = open.filter((o) => o.name !== c.name && c.endLine <= o.endLine);
    open.push(c);
    let places = out.get(c.name);
    if (!places) out.set(c.name, (places = { decls: [], at: [] }));
    places.decls.push(c);
    const pkg = declaredPackageAt(a, () => c.line);
    const path = pkg && [pkg, ...holders.map((o) => o.name)].join(".");
    pathOf.set(c, path);
    places.at.push({ path, nested: holders.length > 0 });
  }
  return { byName: out, pathOf };
}

/** The files declaring a class of each name, in the analyses' order; the first `cap` of them, for a reader that needs no complete list. */
export function filesByClassName(analyses: readonly FileAnalysis[], cap = Infinity): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const a of analyses) {
    for (const c of a.classes) {
      const list = out.get(c.name);
      if (!list) out.set(c.name, [a.filePath]);
      else if (list.length < cap && list.at(-1) !== a.filePath) list.push(a.filePath);
    }
  }
  return out;
}

export function createWrittenSupertypes(analyses: readonly FileAnalysis[], outside?: OutsideImports): WrittenSupertypes {
  const analysisOf = new Map(analyses.map((a) => [a.filePath, a]));
  let filesByName: Map<string, string[]> | undefined;
  let aliases: Set<string> | undefined;
  const filesOf = (name: string): string[] => (filesByName ??= filesByClassName(analyses)).get(name) ?? [];
  const inSpaceOf = (from: FileAnalysis, file: string): boolean => sameTypeSpace(from.filePath, from.language, file, analysisOf.get(file)!.language);
  const filesNamed = (name: string, from: FileAnalysis): string[] => filesOf(name).filter((f) => inSpaceOf(from, f));
  const isAlias = (name: string): boolean => (aliases ??= new Set(analyses.flatMap((a) => (a.typeAliases ?? []).map((t) => t.name)))).has(name);
  const placesByFile = new Map<string, ReturnType<typeof placesIn>>();
  const NOWHERE: ClassPlaces = { decls: [], at: [] };
  const allPlaces = (file: string): ReturnType<typeof placesIn> => {
    let places = placesByFile.get(file);
    if (!places) placesByFile.set(file, (places = placesIn(analysisOf.get(file)!)));
    return places;
  };
  const placesOf = (file: string, name: string): ClassPlaces => allPlaces(file).byName.get(name) ?? NOWHERE;
  /** The declaration meant among files that all declare the class in the package written: the class's own sub-project's, the closest; one type's parts stand as one. Null on a tie. */
  const pick = (leaf: string, files: string[], from: FileAnalysis): string | null => {
    const own = files.filter((f) => analysisOf.get(f)!.projectId === from.projectId);
    const pool = own.length > 0 ? own : files;
    const declOf = (f: string, name: string): ClassInfo | undefined => {
      const { decls } = placesOf(f, name);
      return decls.find((c) => !c.extension) ?? decls[0];
    };
    return pickDefinition(leaf, pool, from.filePath, declOf, (f) => analysisOf.get(f)?.language) ?? (pool.every((f) => declOf(f, leaf)?.partial) ? pool[0]! : null);
  };

  const byPath = new Map<string, Map<string, Array<{ file: string; nested: boolean }>>>();
  /** The files declaring a class of the name, by the path each is declared at (`ClassPlaces.at`). */
  const pathsOf = (name: string): Map<string, Array<{ file: string; nested: boolean }>> => {
    let paths = byPath.get(name);
    if (!paths) {
      byPath.set(name, (paths = new Map()));
      for (const file of filesOf(name)) {
        for (const { path, nested } of placesOf(file, name).at) {
          const list = paths.get(path);
          if (list) list.push({ file, nested });
          else paths.set(path, [{ file, nested }]);
        }
      }
    }
    return paths;
  };

  let modules: Set<string> | undefined;
  /** Whether a directory or a file of the project has the name an import source starts with (`context`, `@stadium/clubs`' `clubs`). */
  const projectNamed = (source: string): boolean => {
    modules ??= new Set(analyses.flatMap((a) => a.filePath.split("/").map((s) => s.replace(/(?<=.)\..*$/, ""))));
    const name = /^(?:@[\w.-]+\/)?(\w[\w-]*)/.exec(source)?.[1];
    return name !== undefined && modules.has(name);
  };
  let ownTest: OutsideImports["libraryImport"] | undefined;
  const libraryImport: OutsideImports["libraryImport"] = (source, imp, name) =>
    (outside?.libraryImport ?? (ownTest ??= libraryImportTest(analyses, (f) => analysisOf.get(f), buildFilePathMap([...analyses]), new Map(), packageKeysIn([]))))(source, imp, name);
  /**
   * Whether what `imp` binds to `name` lies outside the project, where a name reaches a file only through its imports.
   * A well-known prefix alone (`requests`, another language's `context`) is no proof beside a project module of that name.
   */
  const outsideModule = (from: FileAnalysis, imp: ImportInfo, name: string): boolean =>
    libraryImport(from, imp, name) && (!!outside?.thirdParty?.(imp.source, from.language as Language) || !projectNamed(imp.source));

  const memo = new Map<ClassInfo | FileAnalysis, Map<string, string | null | undefined>>();
  const find = (from: FileAnalysis, cls: ClassInfo | undefined, written: string): string | null | undefined => {
    const leaf = bareSupertypeName(written);
    const manifest = factsFor(from.language as Language);
    const stated = ownValue(cls?.supertypePaths, leaf);
    if (stated !== undefined) {
      const sep = manifest?.classNamesByEvidence?.separator;
      const files = sep ? filesNamed(leaf, from) : [];
      if (!sep || files.length === 0) return undefined;
      const named = filesByTypePath(from, sep, stated, files, (f) => analysisOf.get(f), cls!.line);
      return named.length === 0 ? null : pick(leaf, named, from);
    }
    if (!written.includes(".")) return undefined;
    // An alias of the global namespace may lead (`global::League.Club`).
    const path = written.replace(/[<[(].*$/s, "").replace(/^.*::/s, "").trim().split(".");
    if (path.length < 2 || !path.every((p) => /^[A-Za-z_]\w*$/.test(p))) return undefined;
    const paths = pathsOf(leaf);
    const inSpace = (file: string): boolean => inSpaceOf(from, file);
    const qualifier = path.slice(0, -1).join(".");
    const declaredAt = (at: string, nestedOnly = false): string[] => [...new Set((paths.get(at) ?? []).filter((d) => (d.nested || !nestedOnly) && inSpace(d.file)).map((d) => d.file))];
    // An import binds the head to a package, or a class, of its own path: `import com.example.league` (`league.Club`),
    // `{league => cup}` (`cup.Club`), `using Cup = Example.League` (`Cup.Club`).
    const head = path[0]!;
    const bindings = from.imports.filter((i) => i.specifiers.includes(head) || ownValue(i.aliases, head) !== undefined);
    const realOf = (i: ImportInfo): string => ownValue(i.aliases, head) ?? head;
    for (const binding of bindings) {
      const rest = path.slice(1, -1);
      const hits = new Set([binding.source, `${binding.source}.${realOf(binding)}`].flatMap((p) => declaredAt([p, ...rest].join("."))));
      if (hits.size > 0) return pick(leaf, [...hits], from);
    }
    // A class of the file's own scope may lead the path (`Club.Kit`): one that a class around the heir holds, innermost
    // first, then one of its own package. Where a namespace is looked up from the inside out, each enclosing one is
    // searched the same way (`Cup.Club` in `League.Home` is `League.Home.Cup.Club` before `League.Cup.Club`).
    const own = packageAt(from, cls?.line);
    const heir = (cls && allPlaces(from.filePath).pathOf.get(cls)) || own;
    for (let scope = heir; scope; scope = scope.slice(0, Math.max(0, scope.lastIndexOf(".")))) {
      const inPackage = scope.length <= own.length;
      if (inPackage && scope !== own && !manifest?.nestedPackageLookup) break;
      const hits = declaredAt(`${scope}.${qualifier}`, !manifest?.nestedPackageLookup);
      if (hits.length > 0) return pick(leaf, hits, from);
    }
    const whole = declaredAt(qualifier);
    if (whole.length > 0) return pick(leaf, whole, from);
    // A class of a package imported whole (`import com.example.league.*`); two packages holding one decide nothing.
    if (bindings.length === 0) {
      const wide = new Set(from.imports.filter((i) => i.specifiers.length === 0 && isWildcardImport(i)).map((i) => `${i.source}.${qualifier}`));
      const hits = [...wide].map((p) => declaredAt(p, true)).filter((h) => h.length > 0);
      if (hits.length === 1) return pick(leaf, hits[0]!, from);
    }
    const spaced = [...paths].filter(([, at]) => at.some((d) => inSpace(d.file)));
    if (spaced.length === 0) return undefined;
    // A library's import holds the class (`Panel.Factory` of an imported `Panel`), unless the project declares the class imported.
    const importedClass = (i: ImportInfo): boolean => i.source.endsWith(`.${realOf(i)}`)
      && (pathsOf(realOf(i)).get(i.source.slice(0, -realOf(i).length - 1)) ?? []).some((d) => !d.nested && inSpace(d.file));
    const leadsOutside = (i: ImportInfo): boolean => manifest?.importsBindNames
      ? outsideModule(from, i, realOf(i))
      : isExternalImportSource(from.filePath, i.source, (f) => analysisOf.has(f)) && !importedClass(i);
    if (bindings.length > 0 && bindings.every(leadsOutside)) return null;
    // A class or an alias leads the path: no package of that spelling is meant.
    if (isAlias(head) || bindings.some((i) => isAlias(realOf(i))) || path.slice(1, -1).some((seg) => filesNamed(seg, from).length > 0)) return undefined;
    if (bindings.length === 0 ? filesNamed(head, from).length > 0 : bindings.some(importedClass)) return undefined;
    // A package written relative to one that encloses it, where the language's imports name packages (`league.Club`).
    if (bindings.length === 0) {
      const relative = [...new Set(spaced.filter(([at]) => at.endsWith(`.${qualifier}`)).flatMap(([at]) => declaredAt(at)))];
      if (relative.length > 0) return relative.length === 1 ? relative[0]! : undefined;
    }
    // Every namesake says where it is, and none is where the path leads, at an end of it a build may have shortened, or
    // around or below what an import of the head names.
    const meant = bindings.length === 0 ? [qualifier] : bindings.flatMap((i) => [i.source, `${i.source}.${realOf(i)}`]);
    const apart = (at: string): boolean => at !== "" && meant.every((m) => !m.endsWith(`.${at}`)
      && (bindings.length === 0 || (!`.${at}.`.includes(`.${m}.`) && !m.startsWith(`${at}.`))));
    return spaced.every(([at]) => apart(at)) ? null : undefined;
  };

  return {
    fileOf(from, cls, written) {
      if (!written.includes(".") && !cls?.supertypePaths) return undefined;
      const by = cls ?? from;
      let known = memo.get(by);
      if (!known) memo.set(by, (known = new Map()));
      if (!known.has(written)) known.set(written, find(from, cls, written));
      return known.get(written);
    },
  };
}
