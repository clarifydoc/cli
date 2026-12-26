import type { ClassInfo, FileAnalysis, ImportInfo, Language, PackageEcosystem } from "../types/analysis.js";
import type { ImportResolveContext, PackageRoot } from "../types/language-plugin.js";
import { packageMatchingFor } from "../extractors/registry.js";
import { factsFor, hooksFor, loadedFactsFor, packageEcosystemsOf, sharedFacts } from "./plugin-facts.js";
import { resolveTarget } from "../extractors/shared/link-scoring.js";
import { importResolveContext as buildImportResolveContext, isExternalImportSource } from "./import-index.js";
import type { PackageKeys } from "./outside-packages.js";

/*
 * Which file a name means, for every reader that has only the analyses: the nearest of several, and whether an import
 * leads out of the project. The linker, the class index and the written supertypes share it, so it imports none of them.
 */

/**
 * Pick the candidate whose file shares the longest leading directory path with
 * `sourceFile` — used to disambiguate a duplicated type name across packages
 * (`app/IAppService` vs `mobileapp/IAppService`) by caller proximity. Returns
 * null on a tie so the caller can fall through instead of guessing.
 */
export function closestByDir<T>(items: T[], sourceFile: string, fileOf: (t: T) => string): T | null {
  if (items.length === 0) return null;
  if (items.length === 1) return items[0]!;
  const src = sourceFile.split("/").slice(0, -1);
  const score = (f: string): number => {
    const p = f.split("/").slice(0, -1);
    let n = 0;
    while (n < src.length && n < p.length && src[n] === p[n]) n++;
    return n;
  };
  let best: T | null = null;
  let bestScore = -1;
  let tie = false;
  for (const it of items) {
    const s = score(fileOf(it));
    if (s > bestScore) { bestScore = s; best = it; tie = false; }
    else if (s === bestScore) tie = true;
  }
  return tie ? null : best;
}

/**
 * Does `language` split one type across files of a directory (partial
 * classes, extensions, out-of-line methods, Go methods beside their struct —
 * `LanguagePluginManifest.typesSpanFiles`)? Only there are same-named classes
 * of one directory one type; in Python or Java they are different classes.
 */
export function typesSpanFiles(language: string | undefined): boolean {
  return !!language && factsFor(language as Language)?.typesSpanFiles === true;
}

/** Does an import put the imported file's top-level functions in scope (`importsShareScope`)? */
export function importsShareScope(language: string | undefined): boolean {
  return !!language && factsFor(language as Language)?.importsShareScope === true;
}

/**
 * The definition of class `name` among `files`, judged from `nearFile`: the
 * one closest by directory. When the closest are all in ONE directory of a
 * language whose types span files (`typesSpanFiles`) they are one type split
 * across files — a Swift class and its `extension`, a C#
 * partial class, Go method stubs beside their struct — and the richest
 * declaration stands for it (a base class, then the most members, then the
 * path, for determinism); its members and methods are found across the split
 * (`buildMemberTypes` partners, `methodBesideClass`). Otherwise a tie is null.
 */
export function pickDefinition(
  name: string,
  files: readonly string[],
  nearFile: string,
  declOf: (file: string, name: string) => ClassInfo | undefined,
  languageOf: (file: string) => string | undefined,
  /** Whether `nearFile` reaches a file through its includes (where includes share scope). */
  reaches?: (file: string) => boolean,
): string | null {
  if (files.length === 0) return null;
  if (files.length === 1) return files[0]!;
  // The referencing file's own directory before a subdirectory sharing its whole path.
  const nearDir = nearFile.slice(0, nearFile.lastIndexOf("/") + 1);
  const sameDir = files.filter((f) => f.slice(0, f.lastIndexOf("/") + 1) === nearDir);
  if (sameDir.length > 0 && sameDir.length < files.length) return pickDefinition(name, sameDir, nearFile, declOf, languageOf, reaches);
  const src = nearFile.split("/").slice(0, -1);
  const score = (f: string): number => {
    const p = f.split("/").slice(0, -1);
    let n = 0;
    while (n < src.length && n < p.length && src[n] === p[n]) n++;
    return n;
  };
  let bestScore = -1;
  let best: string[] = [];
  for (const f of files) {
    const sc = score(f);
    if (sc > bestScore) { bestScore = sc; best = [f]; }
    else if (sc === bestScore) best.push(f);
  }
  if (best.length === 1) return best[0]!;
  const dir = (f: string) => f.slice(0, f.lastIndexOf("/") + 1);
  if (new Set(best.map(dir)).size !== 1 || !best.every((f) => typesSpanFiles(languageOf(f)))) return null;
  // Where includes put declarations in scope, a class is written once: `club.h` and the `club.cpp` defining its
  // methods are one type, but two headers each declaring `Club` are namesakes. The caller's own declaration, else
  // the one its includes reach, is the one it means; otherwise nothing here says which.
  const declared = best.filter((f) => importsShareScope(languageOf(f)) && declOf(f, name) && !declOf(f, name)!.extension);
  if (declared.length > 1) {
    if (declared.includes(nearFile)) return nearFile;
    const reached = reaches ? declared.filter(reaches) : [];
    return reached.length === 1 ? reached[0]! : null;
  }
  const rank = (f: string): [number, number, number] => {
    const c = declOf(f, name);
    return [c?.extends ? 1 : 0, c?.properties.length ?? 0, c?.methods.length ?? 0];
  };
  return [...best].sort((a, b) => {
    const ra = rank(a), rb = rank(b);
    return rb[0] - ra[0] || rb[1] - ra[1] || rb[2] - ra[2] || (a < b ? -1 : a > b ? 1 : 0);
  })[0]!;
}

/** Longest chain of re-exports followed to a definition. */
export const MAX_REEXPORT_DEPTH = 5;

/**
 * Whether an import leads out of the project: it names the language's standard library, a well-known package prefix or a
 * third-party package a manifest declares, and neither a package of this repository (a workspace member imported by its
 * name) nor a project file the language's own resolver finds (a module that shares a declared package's name). A
 * project module that re-exports the name from such an import counts as it. An import no manifest explains is no evidence.
 */
export function libraryImportTest(
  analyses: readonly FileAnalysis[],
  analysisOf: (file: string) => FileAnalysis | undefined,
  filePathMap: Map<string, string>,
  packageRoots: ReadonlyMap<string, readonly PackageRoot[]>,
  keyOf: PackageKeys,
  thirdParty?: (source: string, language: Language) => boolean,
): (source: FileAnalysis, imp: ImportInfo, name: string) => boolean {
  const hasFile = (p: string): boolean => filePathMap.get(p) === p;
  let resolveCtx: ImportResolveContext | undefined;
  // The keys of the repository's own packages, per ecosystem.
  const ownKeys = new Map<PackageEcosystem, string[]>();
  const ownKeysOf = (ecosystem: PackageEcosystem): string[] => {
    let keys = ownKeys.get(ecosystem);
    if (!keys) ownKeys.set(ecosystem, (keys = (packageRoots.get(ecosystem) ?? []).filter((p) => !p.external).map((p) => keyOf(ecosystem, p.name))));
    return keys;
  };
  const ownPackage = (source: string, language: Language): boolean => packageEcosystemsOf(language).some((ecosystem) => {
    const key = packageMatchingFor(ecosystem)?.importKey?.(source);
    if (!key) return false;
    const separator = sharedFacts.packageSeparators.get(ecosystem);
    return ownKeysOf(ecosystem).some((own) => key === own || (separator !== undefined && key.startsWith(own + separator)));
  });
  // `export { Club } from "@stadium/clubs"`: a project module that only hands the library's class on. A language with its
  // own resolver follows a re-export to the declaring file itself.
  const handsOn = (source: FileAnalysis, from: string, name: string, depth: number): boolean => {
    const target = factsFor(source.language as Language)?.has.resolveImport ? null : resolveTarget(from, source.filePath, filePathMap);
    const module = target && target !== source.filePath ? analysisOf(target) : undefined;
    if (!module || depth >= MAX_REEXPORT_DEPTH || module.classes.some((c) => c.name === name)) return false;
    const exported = module.exports.filter((e) => e.kind === "re-export" && e.source && e.name === name);
    return exported.length > 0 && exported.every((e) => fromLibrary(module, e.source!, e.sourceName ?? name, depth + 1));
  };
  const fromLibrary = (source: FileAnalysis, from: string, name: string, depth: number): boolean => {
    const language = source.language as Language;
    if (!isExternalImportSource(source.filePath, from, hasFile) && !thirdParty?.(from, language)) return handsOn(source, from, name, depth);
    if (ownPackage(from, language)) return false;
    if (!factsFor(language)?.has.resolveImport) return true;
    resolveCtx ??= buildImportResolveContext(analyses, new Set(analyses.map((a) => a.filePath)));
    return hooksFor(language)!.resolveImport!(source.filePath, from, name, resolveCtx) === null;
  };
  return (source, imp, name) => fromLibrary(source, imp.source, name, 0);
}
