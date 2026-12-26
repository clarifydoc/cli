import type { FileAnalysis, Language, SubProject } from "../types/analysis.js";
import type { PackageRoot } from "../types/language-plugin.js";
import { factsFor, manifestFor, packageEcosystemsOf } from "./plugin-facts.js";
import type { AnalysisPatch } from "./analysis-patches.js";

/** Resolves a package import to a directory; `exact` says whether the language's own package rule decided it. */
export interface ImportDirectoryResolver {
  (source: string, fromFile: string): string | null;
  /** The plugin's answer (`packageDirectory`): a directory holding analyzed files, null for no package of the repository, else undefined. */
  exact(source: string, fromFile: string): string | null | undefined;
  /** As `exact`, but undefined where two packages of the repository carry the name and only their order picked one. */
  certain(source: string, fromFile: string): string | null | undefined;
}

/**
 * The packages of this repository by the name an importer writes, per
 * ecosystem: each sub-project's declared names (`packageName`, `packages`).
 */
export function packageRootsOf(subProjects: readonly SubProject[]): Map<string, PackageRoot[]> {
  const out = new Map<string, PackageRoot[]>();
  const listOf = (ecosystem: string): PackageRoot[] => out.get(ecosystem) ?? out.set(ecosystem, []).get(ecosystem)!;
  const add = (ecosystem: string, name: string, root: string) => {
    const list = listOf(ecosystem);
    if (!list.some((p) => p.name === name && p.root === root)) list.push({ name, root });
  };
  for (const p of subProjects) {
    const root = p.root.replace(/\\/g, "/").replace(/(?<!\/)\/+$/, "");
    if (p.packageName && p.packageEcosystem) add(p.packageEcosystem, p.packageName, root);
    for (const pkg of p.requiredPackages ?? []) {
      const list = listOf(pkg.ecosystem);
      if (!list.some((q) => q.name === pkg.name)) list.push({ name: pkg.name, root, external: true });
    }
    for (const pkg of p.packages ?? []) add(pkg.ecosystem, pkg.name, pkg.root ?? root);
  }
  return out;
}

/** Those of them that `language` can import: the packages of its ecosystems, in their order. */
export function packagesOfLanguage(language: Language, roots: ReadonlyMap<string, readonly PackageRoot[]>): PackageRoot[] {
  return packageEcosystemsOf(language).flatMap((ecosystem) => roots.get(ecosystem) ?? []);
}

/** `packageRoot` of an import resolver's context: the ONE root a package name has in an ecosystem. */
export function packageRootLookup(roots: ReadonlyMap<string, readonly PackageRoot[]>): (ecosystem: string, name: string) => string | null {
  return (ecosystem, name) => {
    const hits = new Set((roots.get(ecosystem) ?? []).filter((p) => p.name === name && !p.external).map((p) => p.root));
    return hits.size === 1 ? [...hits][0]! : null;
  };
}

/**
 * The imports whose spellings, read from their path alone, the directory's package clauses narrow to the name they state
 * (`importBindingNames`), before any linking reads `ImportInfo.specifiers`; the per-file JSON keeps what the
 * file says. Only an unaliased import of several spellings that the language's own package rule resolves to a
 * directory of analyzed files is asked.
 */
export function narrowedImportBindings(analyses: ReadonlyArray<FileAnalysis>, resolver: ImportDirectoryResolver): AnalysisPatch[] {
  const clausesOf = new Map<string, Set<string>>();
  for (const a of analyses) {
    if (!a.packageClause) continue;
    const dir = a.filePath.slice(0, Math.max(a.filePath.lastIndexOf("/"), 0));
    (clausesOf.get(dir) ?? clausesOf.set(dir, new Set()).get(dir)!).add(a.packageClause);
  }
  const narrowed: AnalysisPatch[] = [];
  if (clausesOf.size === 0) return narrowed;
  for (const a of analyses) {
    if (!factsFor(a.language as Language)?.has.importBindingNames) continue;
    const narrow = manifestFor(a.language as Language)!.importBindingNames!;
    for (const [i, imp] of a.imports.entries()) {
      if (imp.specifiers.length < 2 || imp.inScope) continue;
      const dir = resolver.exact(imp.source, a.filePath);
      const clauses = typeof dir === "string" ? clausesOf.get(dir) : undefined;
      const names = clauses && narrow(imp.specifiers, clauses);
      if (names && names.length > 0 && (names.length !== imp.specifiers.length || names.some((n, at) => n !== imp.specifiers[at]))) {
        narrowed.push({ file: a.filePath, import: i, specifiers: [...names] });
      }
    }
  }
  return narrowed;
}

/**
 * The ONE project directory a package import names (Go, Rust, Ruby —
 * `importsNameDirectories`). A language that knows how its import paths map
 * to directories (`packageDirectory`: a Go import is the go.mod module path,
 * then the directory) decides it from the repository's packages, exactly —
 * the standard library and downloads are no directory. Otherwise, or when no
 * manifest names a package, the directory whose path ends with the longest
 * run of the import's trailing segments (`code.example.com/league/modules/setting`
 * → `modules/setting`, never `routers/web/repo/setting`). Anchored when two or
 * more segments agree, or the whole directory path does (a root-level
 * `handler/` under a module path); otherwise only a directory unique by name
 * in the importer's sub-project. A tie is no directory — fanning one import
 * out across same-named packages made a large Go graph ~4× its real size.
 */
export function buildImportDirectoryResolver(
  analyses: ReadonlyArray<{ filePath: string; projectId?: string; language?: Language }>,
  subProjects: readonly SubProject[] = [],
): ImportDirectoryResolver {
  const languageOf = new Map<string, Language>();
  const roots = packageRootsOf(subProjects);
  const projectOf = new Map<string, string>();
  const firstFileOf = new Map<string, string>();
  const dirsByName = new Map<string, string[]>();
  for (const a of analyses) {
    if (a.projectId) projectOf.set(a.filePath, a.projectId);
    if (a.language) languageOf.set(a.filePath, a.language);
    const slash = a.filePath.lastIndexOf("/");
    const dir = slash >= 0 ? a.filePath.slice(0, slash) : "";
    if (firstFileOf.has(dir)) continue;
    firstFileOf.set(dir, a.filePath);
    if (!dir) continue;
    const name = dir.slice(dir.lastIndexOf("/") + 1);
    (dirsByName.get(name) ?? dirsByName.set(name, []).get(name)!).push(dir);
  }
  const cache = new Map<string, string | null>();
  const exactCache = new Map<string, string | null | undefined>();
  const certainCache = new Map<string, string | null | undefined>();
  const packagesFor = new Map<Language, PackageRoot[]>();
  const lastFirst = new Map<Language, PackageRoot[]>();
  const packagesOf = (language: Language): PackageRoot[] => {
    let packages = packagesFor.get(language);
    if (!packages) packagesFor.set(language, (packages = packagesOfLanguage(language, roots)));
    return packages;
  };
  const exact = (source: string, fromFile: string): string | null | undefined => {
    const language = languageOf.get(fromFile);
    if (!language || !factsFor(language)?.has.packageDirectory) return undefined;
    const key = `${fromFile}\0${source}`;
    if (exactCache.has(key)) return exactCache.get(key);
    const packages = packagesOf(language);
    const dir = manifestFor(language)!.packageDirectory!(fromFile, source, packages, (d) => firstFileOf.has(d));
    // A package of the repository whose directory holds no analyzed file (generated code, gitignored)
    // is not foreign: the trailing-segment match may still find its source (the `.proto` it is built from).
    const result = dir === null || dir === undefined ? dir : firstFileOf.has(dir) ? dir : undefined;
    exactCache.set(key, result);
    return result;
  };
  const resolver = ((source: string, fromFile: string): string | null => {
    const decided = exact(source, fromFile);
    if (decided !== undefined) return decided;
    const project = projectOf.get(fromFile) ?? "";
    const key = `${project}\0${source}`;
    if (cache.has(key)) return cache.get(key)!;
    const segs = source.split(/[/\\.:]+/).filter(Boolean);
    const dirs = dirsByName.get(segs[segs.length - 1] ?? "") ?? [];
    const scored = dirs.map((d) => {
      const dsegs = d.split("/");
      let k = 0;
      while (k < dsegs.length && k < segs.length && dsegs[dsegs.length - 1 - k] === segs[segs.length - 1 - k]) k++;
      return { d, k, anchored: k >= 2 || k === dsegs.length };
    });
    const projectOfDir = (d: string) => projectOf.get(firstFileOf.get(d)!) ?? "";
    const unique = (list: typeof scored): string | null => {
      if (list.length === 1) return list[0]!.d;
      const own = list.filter((c) => projectOfDir(c.d) === project);
      return own.length === 1 ? own[0]!.d : null;
    };
    const anchored = scored.filter((c) => c.anchored);
    let result: string | null;
    if (anchored.length > 0) {
      const best = Math.max(...anchored.map((c) => c.k));
      result = unique(anchored.filter((c) => c.k === best));
    } else {
      const own = scored.filter((c) => projectOfDir(c.d) === project);
      result = own.length === 1 ? own[0]!.d : null;
    }
    cache.set(key, result);
    return result;
  }) as ImportDirectoryResolver;
  resolver.exact = exact;
  resolver.certain = (source, fromFile) => {
    const dir = exact(source, fromFile);
    if (typeof dir !== "string") return dir;
    const key = `${fromFile}\0${source}`;
    if (certainCache.has(key)) return certainCache.get(key);
    // The rule takes the first listed of the packages that carry the name: the last one, where they are listed backwards.
    const language = languageOf.get(fromFile)!;
    const packages = lastFirst.get(language) ?? lastFirst.set(language, [...packagesOf(language)].reverse()).get(language)!;
    const other = manifestFor(language)!.packageDirectory!(fromFile, source, packages, (d) => firstFileOf.has(d));
    const result = other === dir ? dir : undefined;
    certainCache.set(key, result);
    return result;
  };
  return resolver;
}
