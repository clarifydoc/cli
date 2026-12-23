import type { ClassInfo, FileAnalysis, Language } from "./analysis.js";

/**
 * Project-wide import lookups, built once after per-file extraction. Lives in
 * types (not core) because plugin-contributed project passes receive it: a
 * plugin may consume core's facts, never import core.
 *
 *   - localFor(file, name): the project file `name` was imported from, if the
 *     import resolves to one.
 *   - sourceFor(file, name): the raw import source `name` came from (a bare
 *     package, a relative path, an alias).
 *   - namespacesFor(file): sources imported without a binding name (C#
 *     `using`, Java `import x.*`, Python `from x import *`).
 */
export interface ImportIndex {
  localFor(file: string, name: string): string | null;
  sourceFor(file: string, name: string): string | null;
  namespacesFor(file: string): string[];
  /** The project file an import of `source` in `file` loads — any import of it, bound or not. */
  fileForSource?(file: string, source: string): string | null;
  /** The project file a module specifier names as a whole (no member picked), whether or not an import row spells it. */
  fileForModule?(file: string, source: string): string | null;
}

/** A class as declared in one file. */
export interface ClassRef {
  filePath: string;
  projectId: string;
  language: Language;
  cls: ClassInfo;
}

/** One supertype a class names, resolved to a project class when it is one. */
export interface SupertypeRef {
  /** As written: `ModelViewSet[Tag]`, `viewsets.ModelViewSet`, `BaseApiController`. */
  written: string;
  /** Simple name: `ModelViewSet`. */
  name: string;
  /** The project class it names, or null for a framework / third-party type. */
  ref: ClassRef | null;
  /** Import source of the name in the declaring file (`rest_framework.viewsets`), when imported. */
  importSource: string | null;
}

/**
 * Classes across the project, with supertypes resolved the way the import
 * graph and the type space allow: the declaring file, then an import binding,
 * then the one definition in the class's own sub-project (or the closest of
 * several by directory), then a definition unique across the language family.
 * A tie resolves to nothing — never to a guess.
 */
export interface ClassIndex {
  /** The project class `written` names when seen from `fromFile`; `header` is the class whose supertype it is, if any. */
  resolve(fromFile: string, written: string, header?: ClassInfo): ClassRef | null;
  /** Classes declared in a file. */
  classesIn(file: string): ClassRef[];
  /** Direct supertypes, `extends` first, in declaration order. */
  supertypes(ref: ClassRef): SupertypeRef[];
  /** Every supertype reachable, depth-first left-to-right, each once; cycle-safe and depth-capped. */
  ancestors(ref: ClassRef): SupertypeRef[];
  /** Every project class that has `ref` among its ancestors. */
  descendants(ref: ClassRef): ClassRef[];
}

/**
 * What a plugin's project-level pass may consult. Built once by the analyzer
 * after per-file extraction; every lookup is read-only.
 */
export interface ProjectContext {
  readonly importIndex: ImportIndex;
  readonly classes: ClassIndex;
  /** A module specifier as written (`./auth`, `dcim.api.urls`) → the project file it names, or null. */
  resolveModule(fromFile: string, specifier: string): string | null;
  /**
   * The project file an import path names as the importing file's language reads it (`resolveImport` of its plugin:
   * Rust `league_api::routes` → the crate's `lib.rs`), else the generic rule; null when none. For a pass that holds a
   * path written in code, not an import statement.
   */
  resolveImport?(fromFile: string, source: string, specifier?: string): string | null;
  fileOf(path: string): FileAnalysis | undefined;
  /** The root directory of a sub-project (`""` for the analysis root), or null for an unknown id. */
  projectRootOf?(projectId: string): string | null;
  /** The string value a name stands for in a file, followed into the module defining it. */
  moduleValue?: ModuleValueLookup;
}

/**
 * The string value a name stands for in `fromFile` (`config.ApiUri` →
 * `/api/v1`), followed through the import graph into the module that defines
 * it (`core/module-values.ts`); null when none, or several differ.
 */
export interface ModuleValueLookup {
  (fromFile: string, expr: string): string | null;
  /** The value as the defining module states it — holes unresolved — and that module's file. */
  locate(fromFile: string, expr: string): { value: string; file: string } | null;
}
