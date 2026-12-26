import type { ExternalPackage, Language, PackageEcosystem } from "../types/analysis.js";
import { packageMatchingFor } from "../extractors/registry.js";
import { namesPackageOf } from "../extractors/shared/workspace-packages.js";
import type { PackageKey } from "../types/plugin-facts.js";
import { packageEcosystemsOf, sharedFacts } from "./plugin-facts.js";

/** The names that tell whether an import leads to another package (`outsidePackageImports`). */
export interface PackageNames {
  /** What the manifests of the repository declare, its own packages (`ExternalPackage.local`) left out. */
  declared: ReadonlyArray<Pick<ExternalPackage, "ecosystem" | "name">>;
  /** What the packages of the repository are called (`workspacePackageNames`). */
  workspaceNames: readonly string[];
}

/** The names of a run. A package of this repository (`local`) is left to the import rules. */
export function packageNamesOf(packages: readonly ExternalPackage[], workspaceNames: Iterable<string>): PackageNames {
  return { declared: packages.filter((p) => p.local === undefined).map(({ ecosystem, name }) => ({ ecosystem, name })), workspaceNames: [...workspaceNames] };
}

/** The key of a package's name in its ecosystem, by which it is compared (`PackageKey`). */
export type PackageKeys = (ecosystem: PackageEcosystem, name: string) => string;

/**
 * The keys of a run, by ecosystem and name. A name without one throws: its lower case looks like a key and is another
 * one wherever the ecosystem folds more than case (`Club_Stats` is `club-stats` of PyPI).
 */
export function packageKeysIn(rows: readonly PackageKey[]): PackageKeys {
  const keys = new Map(rows.map((r) => [`${r.ecosystem}\0${r.name}`, r.key]));
  return (ecosystem, name) => {
    const key = keys.get(`${ecosystem}\0${name}`);
    if (key === undefined) throw new Error(`no key for the ${ecosystem} package "${name}": packageKeysOf gives them`);
    return key;
  };
}

/**
 * Whether an import names a third-party package a manifest of the repository
 * declares (`import type { Node } from "web-tree-sitter"` beside a package.json
 * listing `web-tree-sitter`): such an import is no project file, and a name it
 * binds is never a project namesake. Matched as usage is (`importKey`,
 * `packageKey`, `prefixMatch` one way: the import under the declared name); an
 * ecosystem whose imports name no package (Maven, NuGet) never answers true.
 */
export function declaredPackageImports(packages: PackageNames["declared"], keyOf: PackageKeys): (source: string, language: Language) => boolean {
  const exact = new Map<PackageEcosystem, Set<string>>();
  for (const pkg of packages) {
    if (!sharedFacts.ecosystemsWithImportKey.has(pkg.ecosystem)) continue;
    let set = exact.get(pkg.ecosystem);
    if (!set) exact.set(pkg.ecosystem, (set = new Set()));
    set.add(keyOf(pkg.ecosystem, pkg.name));
  }
  const memo = new Map<string, boolean>();
  return (source, language) => {
    if (exact.size === 0) return false;
    const memoKey = `${language}\0${source}`;
    const known = memo.get(memoKey);
    if (known !== undefined) return known;
    let hit = false;
    for (const eco of packageEcosystemsOf(language)) {
      const names = exact.get(eco);
      const key = names && packageMatchingFor(eco)?.importKey?.(source.trim());
      const separator = sharedFacts.packageSeparators.get(eco);
      if (!key) continue;
      if (names!.has(key)) hit = true;
      else if (separator !== undefined) {
        for (const name of names!) {
          if (key.startsWith(name + separator)) {
            hit = true;
            break;
          }
        }
      }
      if (hit) break;
    }
    memo.set(memoKey, hit);
    return hit;
  };
}

/**
 * Whether an import names a third-party package a manifest of the repository declares (`declaredPackageImports`) and
 * none of the repository's own. It is asked of paths the code writes too, not only of import lines, so its answers
 * cannot be listed ahead: what crosses to a pass is the names.
 */
export function outsidePackageImports({ declared, workspaceNames }: PackageNames, keyOf: PackageKeys): (source: string, language: Language) => boolean {
  const thirdParty = declaredPackageImports(declared, keyOf);
  const own = new Set(workspaceNames);
  return (source, language) => !namesPackageOf(own, source) && thirdParty(source, language);
}
