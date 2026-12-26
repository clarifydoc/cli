import type { ExternalPackage, Language, PackageEcosystem } from "../types/analysis.js";
import { packageMatchingFor } from "../extractors/registry.js";
import { namesPackageOf } from "../extractors/shared/workspace-packages.js";
import { factsFor } from "./plugin-facts.js";

/** The names that tell whether an import leads to another package (`outsidePackageImports`). */
export interface PackageNames {
  /** What the manifests of the repository declare, its own packages (`ExternalPackage.local`) left out. */
  declared: ReadonlyArray<Pick<ExternalPackage, "ecosystem" | "name">>;
  /** What the packages of the repository are called (`workspacePackageNames`). */
  workspaceNames: readonly string[];
}

export function packageNamesOf(packages: readonly ExternalPackage[], workspaceNames: Iterable<string>): PackageNames {
  return { declared: packages.filter((p) => p.local === undefined).map(({ ecosystem, name }) => ({ ecosystem, name })), workspaceNames: [...workspaceNames] };
}

/**
 * Whether an import names a third-party package a manifest of the repository
 * declares (`import type { Node } from "web-tree-sitter"` beside a package.json
 * listing `web-tree-sitter`): such an import is no project file, and a name it
 * binds is never a project namesake. A package of this repository (`local`) is
 * left to the import rules. Matched as usage is (`importKey`, `packageKey`,
 * `prefixMatch` one way: the import under the declared name); an ecosystem
 * whose imports name no package (Maven, NuGet) never answers true.
 */
export function declaredPackageImports(packages: ReadonlyArray<Pick<ExternalPackage, "ecosystem" | "name" | "local">>): (source: string, language: Language) => boolean {
  const exact = new Map<PackageEcosystem, Set<string>>();
  for (const pkg of packages) {
    if (pkg.local !== undefined) continue;
    const spec = packageMatchingFor(pkg.ecosystem);
    if (!spec?.importKey) continue;
    let set = exact.get(pkg.ecosystem);
    if (!set) exact.set(pkg.ecosystem, (set = new Set()));
    set.add(spec.prefixMatch ? pkg.name.toLowerCase() : (spec.packageKey?.(pkg.name) ?? pkg.name.toLowerCase()));
  }
  const memo = new Map<string, boolean>();
  return (source, language) => {
    if (exact.size === 0) return false;
    const memoKey = `${language}\0${source}`;
    const known = memo.get(memoKey);
    if (known !== undefined) return known;
    let hit = false;
    for (const eco of factsFor(language)?.packageEcosystems ?? []) {
      const names = exact.get(eco);
      const spec = packageMatchingFor(eco);
      const key = names && spec?.importKey?.(source.trim());
      if (!key) continue;
      if (names!.has(key)) hit = true;
      else if (spec!.prefixMatch) {
        const sep = spec!.prefixMatch.separator;
        for (const name of names!) {
          if (key.startsWith(name + sep)) {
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
export function outsidePackageImports({ declared, workspaceNames }: PackageNames): (source: string, language: Language) => boolean {
  const thirdParty = declaredPackageImports(declared);
  const own = new Set(workspaceNames);
  return (source, language) => !namesPackageOf(own, source) && thirdParty(source, language);
}
