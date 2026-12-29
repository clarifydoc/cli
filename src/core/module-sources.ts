import { dirname } from "node:path";
import { extensionFamily } from "../extractors/plugins/shared/path-utils.js";
import { applyAliases, applyPackageImports, applySourceRoot, loadTsconfigAliasesForDir, type AliasMap } from "../extractors/shared/tsconfig-aliases.js";
import { applyWorkspacePackages, loadWorkspacePackages } from "../extractors/shared/workspace-packages.js";

/** The file whose module specifiers are rewritten, and what its project names modules by. */
export interface ImportingFile {
  relativePath: string;
  absolutePath: string;
  projectRoot: string;
  /** The root's tsconfig `paths`: they hold where the folders above the file have none. */
  tsconfigAliases: AliasMap;
}

/** Module specifiers as the importing file writes them → as the project's aliases and packages name them. */
export function rewriteModuleSources(items: Array<{ source: string; commonJs?: boolean; rewritten?: true }>, language: string, from: ImportingFile): void {
  if (items.length === 0) return; // nothing to rewrite: no look for a tsconfig
  const written = items.map((imp) => imp.source);
  // Nearest tsconfig wins (the compiler's own rule): monorepo sub-projects
  // define their own `paths` and the repo root often has NO tsconfig, so
  // the task-level root map alone left whole SPAs' aliased imports — and
  // with them every cross-file link in those SPAs — unresolved.
  // `import { findClub } from "#db/clubs"`: the package's own `imports` map.
  if (extensionFamily(from.relativePath) === "script") {
    for (const imp of items) imp.source = applyPackageImports(imp.source, from.absolutePath, from.projectRoot);
  }
  const nearest = loadTsconfigAliasesForDir(dirname(from.absolutePath));
  const aliases = nearest.size > 0 ? nearest : from.tsconfigAliases;
  if (aliases.size > 0) {
    for (const imp of items) imp.source = applyAliases(imp.source, aliases, from.projectRoot);
  }
  // A package of this repository imported by its name (`@league/sdk`) is a
  // project file, not a dependency (workspace-packages.ts).
  if (language === "typescript" || language === "javascript") {
    const packages = loadWorkspacePackages(from.projectRoot);
    if (packages.size > 0) {
      for (const imp of items) imp.source = applyWorkspacePackages(imp.source, from.absolutePath, packages, from.projectRoot, imp.commonJs === true);
    }
  }
  // `import { Rest } from "model/rest"`: a module under the package's `src/` its bundler resolves.
  if (extensionFamily(from.relativePath) === "script") {
    for (const imp of items) imp.source = applySourceRoot(imp.source, from.absolutePath, from.projectRoot);
  }
  items.forEach((imp, i) => {
    // Only the spelling, from the file's bytes and the configuration: whether the path is a module of the project depends on
    // other files, so the readers that know the file set ask `isResolvedProjectImport`.
    if (imp.source !== written[i]) imp.rewritten = true;
  });
}
