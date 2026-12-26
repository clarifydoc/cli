import type { ExternalPackage, Language } from "../types/analysis.js";
import { namesPackageOf } from "../extractors/shared/workspace-packages.js";
import { declaredPackageImports } from "./dependency-inventory.js";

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
 * Whether an import names a third-party package a manifest of the repository declares (`declaredPackageImports`) and
 * none of the repository's own. It is asked of paths the code writes too, not only of import lines, so its answers
 * cannot be listed ahead: what crosses to a pass is the names.
 */
export function outsidePackageImports({ declared, workspaceNames }: PackageNames): (source: string, language: Language) => boolean {
  const thirdParty = declaredPackageImports(declared);
  const own = new Set(workspaceNames);
  return (source, language) => !namesPackageOf(own, source) && thirdParty(source, language);
}
