import type { FileAnalysis, ImportInfo, SubProject } from "../types/analysis.js";
import { packageRootLookup, packageRootsOf } from "./import-directories.js";
import type { ImportIndex } from "../types/project.js";
import { extensionFamily, relativeModulePath } from "../extractors/plugins/shared/path-utils.js";
import { isStandardImport, resolveImportByFiles } from "../extractors/registry.js";
import { factsFor, hooksFor, sharedFacts } from "./plugin-facts.js";
import type { ImportResolveContext } from "../types/language-plugin.js";
import { byOrdinal } from "./ordinal.js";
import { isExternalPackage } from "../extractors/shared/link-scoring.js";
import { ownValue } from "../extractors/shared/own-value.js";
import { scopedSourceAt } from "./import-scope.js";

/**
 * Project-wide import index, built once after per-file extraction. Works
 * across every language because it consumes only `FileAnalysis.imports`,
 * which every extractor populates.
 *
 * Three complementary lookups:
 *   - localFor(file, name): if `name` was imported from a relative source
 *     that resolves to another file in the project, returns that file path.
 *     Used to disambiguate cross-file type/symbol references.
 *   - sourceFor(file, name): returns the raw import source string for `name`
 *     in `file` (bare package, relative path, or absolute alias). Used to
 *     confirm "this `prisma` actually came from `@prisma/client`" without
 *     needing to resolve the package itself. Also covers namespace alias
 *     imports (`import * as ns from 'pkg'` → name=ns) and Kotlin/Java
 *     `import com.foo.Bar` (name=Bar).
 *   - namespacesFor(file): list of namespace/wildcard import sources brought
 *     into scope without a binding name. Covers C# `using System.Linq`,
 *     Java/Kotlin `import com.foo.*`, Python `from pkg import *`. Useful as
 *     a secondary signal when a call's root identifier can't be resolved by
 *     name (e.g. EF Core's DI-injected `dbContext`).
 */
export type { ImportIndex } from "../types/project.js";

/**
 * Substring markers that flag a namespace import as data-access related.
 * Used to attribute database calls whose root identifier isn't a named
 * import (DI-injected repositories, EF DbContexts, Hibernate sessions, …).
 * Case-insensitive.
 */
const DB_NAMESPACE_MARKERS = [
  "entityframework", "prisma", "sequelize", "typeorm", "mongoose",
  "knex", "hibernate", "persistence", "jpa", "sqlalchemy",
  "mongo", "redis", "dapper", "repository", "dataaccess", "database",
];

/**
 * Walk every FileAnalysis and fill in `dataSources[].target` for entries
 * whose root identifier traces back through the file's imports. Works for
 * any language because it only reads `imports` + `dataSources`, both of
 * which every extractor populates. Non-destructive: only sets `target`
 * when it was previously null.
 *
 * Resolution order for a given data source:
 *   1. Named-import match — root identifier was imported by name.
 *      Example: `prisma.user.findMany` + `import { prisma } from '@/lib/prisma'`
 *      → target = `'@/lib/prisma'`.
 *   2. Namespace-import fallback (database kind only) — root identifier
 *      isn't named in imports, but the file pulls in a namespace whose
 *      source matches a DB marker (EF, Hibernate, …).
 *      Example: `_db.Users.Find(id)` + `using Microsoft.EntityFrameworkCore`
 *      → target = `'Microsoft.EntityFrameworkCore'`.
 */
export function enrichDataSourcesWithImports(analyses: FileAnalysis[], index: ImportIndex): void {
  for (const a of analyses) enrichFileDataSources(a, index);
}

/**
 * Resolve macro-valued dataSource targets/entities through extracted string
 * constants. C/C++ DAOs name their tables via preprocessor constants
 * (`#define CUE_TABLE "cues"` in the header, used as `"DELETE FROM "
 * CUE_TABLE` in the .cpp); Delphi forms declare a component's table
 * (`FDTable1: TFDTable` + `TableName = 'squad'`) that the companion unit
 * opens by component name.
 *
 * Resolution is TIERED, most-local first, and each tier nullifies a name
 * defined with conflicting values (safety over coverage):
 *   1. companion scope — constants from files sharing the path-minus-extension
 *      (fMain.fmx ↔ fMain.pas). IDE-default component names (`FDTable1`)
 *      repeat across projects with different tables; the project-wide union
 *      nullifies them, but each pair is unambiguous locally.
 *   2. project-wide union — cross-file macros (header → .cpp).
 * Each tier is consulted exact-case first, then case-folded (Pascal is a
 * case-insensitive language; `qrySales` in the form, `QrySales` in code).
 * Mutates analyses.
 */
export function resolveDataSourceStringConstants(analyses: FileAnalysis[]): void {
  type Tier = Map<string, string | null>; // null = conflicting → skip
  // Beyond a file's own companion, a name resolves within its sub-project: two samples'
  // `FDQuery1` components are different queries.
  const byProject = new Map<string, { exact: Tier; ci: Tier }>();
  const tierOf = (projectId: string | undefined) => {
    const key = projectId ?? "";
    let t = byProject.get(key);
    if (!t) byProject.set(key, (t = { exact: new Map(), ci: new Map() }));
    return t;
  };
  const localByBase = new Map<string, { exact: Tier; ci: Tier }>();

  const put = (m: Tier, k: string, v: string) => {
    const prev = m.get(k);
    if (prev === undefined) m.set(k, v);
    else if (prev !== v) m.set(k, null);
  };
  const baseOf = (p: string) =>
    p.replace(/\\/g, "/").replace(/\.[^./]+$/, "").toLowerCase();

  for (const a of analyses) {
    const entries = Object.entries(a.stringConstants ?? {});
    if (entries.length === 0) continue;
    const base = baseOf(a.filePath);
    let local = localByBase.get(base);
    if (!local) {
      local = { exact: new Map(), ci: new Map() };
      localByBase.set(base, local);
    }
    const project = tierOf(a.projectId);
    for (const [name, value] of entries) {
      put(project.exact, name, value);
      put(project.ci, name.toLowerCase(), value);
      put(local.exact, name, value);
      put(local.ci, name.toLowerCase(), value);
    }
  }
  if (byProject.size === 0) return;

  for (const a of analyses) {
    const local = localByBase.get(baseOf(a.filePath));
    const project = byProject.get(a.projectId ?? "");
    const resolve = (name: string): string | null => {
      const lower = name.toLowerCase();
      return (
        local?.exact.get(name) ?? local?.ci.get(lower) ??
        project?.exact.get(name) ?? project?.ci.get(lower) ?? null
      );
    };
    for (const ds of a.dataSources ?? []) {
      if (ds.kind !== "database") continue;
      const targetValue = ds.target ? resolve(ds.target) : null;
      if (ds.entity) {
        const v = resolve(ds.entity);
        if (v) ds.entity = v;
      } else if (targetValue) {
        // A datastore NAMED by a resolvable constant IS that table — backfill
        // the entity so symbol attribution reaches the physical entity (how
        // Delphi `qrySales.Open` in code joins the SQL declared on the form).
        ds.entity = targetValue;
      }
      if (targetValue) ds.target = targetValue;
    }
  }
}

/**
 * Same logic as `enrichDataSourcesWithImports` but for a single file —
 * runnable inline during per-file extraction so the on-disk per-file JSON
 * reflects the enriched `target`. The lookup only needs the file's own
 * imports, so we can build a tiny one-file index without project context.
 */
export function enrichFileDataSources(
  a: FileAnalysis,
  index?: ImportIndex,
  /**
   * Variable-to-module bindings from the language plugin
   * (`const prisma = new PrismaClient()` → prisma → "@prisma/client"). An
   * import alone cannot name the receiver a call is made on, so without these
   * the commonest ORM idiom resolved to no datastore at all and every such
   * call collected under the graph's "(unresolved)" node.
   */
  variableAliases?: ReadonlyMap<string, { source: string } | string>,
): void {
  const idx = index ?? buildImportIndex([a]);
  const aliasSource = (name: string): string | undefined => {
    const hit = variableAliases?.get(name);
    return typeof hit === "string" ? hit : hit?.source;
  };
  for (const ds of a.dataSources ?? []) {
    if (ds.target) continue;
    // An api-call's target is an endpoint URL — and a queue op's target is a
    // broker destination (exchange/queue/topic) — never an import module; leave
    // them null rather than backfilling the caller's import source (which
    // produced bogus targets like "../store", "axios", "zod").
    if (ds.kind === "api-call" || ds.kind === "queue-publish" || ds.kind === "queue-consume") continue;
    const root = rootIdentifier(ds.name);

    // 1) Direct name match — strongest signal.
    if (root) {
      // A name a function imports for itself says nothing of another function's (`const db = require("./clubs-db")`).
      const scoped = scopedSourceAt(a, root, ds.line);
      const src = scoped === undefined ? idx.sourceFor(a.filePath, root) : scoped;
      if (src) {
        ds.target = src;
        continue;
      }
      // 1b) The receiver is a local bound to an imported constructor/factory.
      const viaAlias = aliasSource(root);
      if (viaAlias) {
        ds.target = viaAlias;
        ds.targetConfidence = "INFERRED";
        continue;
      }
    }

    // 2) Namespace fallback for DB-shaped calls only.
    if (ds.kind === "database") {
      const namespaces = idx.namespacesFor(a.filePath);
      const match = namespaces.find(matchesDbNamespace);
      if (match) ds.target = match;
    }
  }

  // Resolve the specific entity/table each DB call touches, derived from the
  // call chain (`prisma.user.findMany` → "user"). Runs independently of target
  // resolution so it also fires when `target` was already set. SQL DML names are
  // single-segment verbs (SELECT/INSERT/…) — `entitySegment` returns null for
  // those, leaving the SQL flow (table already in `target`) untouched.
  const delphi = a.language === "pascal" || a.language === "dfm";
  for (const ds of a.dataSources ?? []) {
    if (ds.kind !== "database" || ds.entity || ds.receiverIsInstance || ds.relatedField || ds.entityTypeParameter || ds.entityAttribute || ds.entityParameter || ds.mixinSelf) continue;
    // Delphi: `Query.FieldByName` / `dsPlayers.Open` is `component.method`, NOT
    // the `Model.findOne` shape `entitySegment` is reading it as. The receiver
    // is a dataset variable or form component, so naming it as the entity both
    // invents tables (`DataSet`, `ADataSet`, `Qry` — half of one real Delphi app's DB accesses)
    // and BLOCKS the real link: `resolveDataSourceStringConstants` backfills the
    // physical table from the form's component→table map only while `entity` is
    // still empty. Leave it empty and let that pass do its job.
    if (delphi && isDatasetApiCall(ds.name)) continue;
    // Prefer the call-chain segment; fall back to a generic type argument, which
    // is where EF Core / typed-ORM calls carry the entity (`_context.Set<User>()`,
    // `DbSet<Order>`, `repository.Query<Account>()`).
    const entity = entitySegment(ds.name) ?? entityFromGeneric(ds.target) ?? entityFromGeneric(ds.name);
    if (entity) ds.entity = entity;
  }
}

/**
 * Methods of Delphi's `TDataSet` / `TCustomConnection` API. A call whose leaf is
 * one of these operates ON a dataset or connection object, so its receiver is a
 * component instance (`dsPlayerInfo`, `Query`, `ADataSet`) — never a table name.
 * No ORM names a model method `FieldByName` or `ExecSQL`, so this stays a purely
 * Delphi-shaped signal even though it is matched by name.
 */
const DATASET_API_METHODS = new Set([
  "open", "close", "execsql", "execproc", "execute", "executedirect",
  "post", "append", "insert", "edit", "delete", "cancel", "refresh",
  "first", "last", "next", "prior", "locate", "lookup", "fieldbyname",
  "findfield", "parambyname", "applyupdates", "cancelupdates", "commitupdates",
  "starttransaction", "commit", "rollback", "commitretaining", "rollbackretaining",
  "disablecontrols", "enablecontrols", "fullrefresh", "checkbrowsemode", "prepare",
  // FIBPlus / IBX `TpFIBQuery.ExecQuery`, `TpFIBDataSet.CloseOpen`.
  "execquery", "closeopen",
]);

/** `Receiver.Method` where Method is a TDataSet/connection API call. */
function isDatasetApiCall(callName: string): boolean {
  const chain = callName.split(/[([<]/)[0]!;
  const parts = chain.split(".").map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) return false;
  return DATASET_API_METHODS.has(parts[parts.length - 1]!.toLowerCase());
}

/** First generic type argument in a call/receiver string, e.g. `Set<AccountOwner>()`. */
const GENERIC_ARG_RE = /<\s*([A-Za-z_][\w.]*)\s*>/;

/**
 * Extract the entity from a generic type argument, e.g. `Set<AccountOwner>()` →
 * "AccountOwner", `DbSet<Order>` → "Order". Takes the first `<…>` argument,
 * keeps its last dotted segment, and accepts it only when it reads like a type
 * name (capitalised identifier) — so `Task<bool>` / `List<string>` are ignored.
 */
function entityFromGeneric(s: string | null | undefined): string | null {
  if (!s) return null;
  const m = s.match(GENERIC_ARG_RE);
  if (!m) return null;
  const last = m[1]!.split(".").pop()!;
  return /^[A-Z]/.test(last) && isIdentifier(last) ? last : null;
}

/**
 * Technical receiver roots that are never the entity itself — ORM clients,
 * connections, DI-injected contexts/repositories, query builders, etc.
 */
const NON_ENTITY_ROOTS = new Set([
  "prisma", "db", "client", "knex", "ctx", "context", "dbcontext", "_context",
  "_db", "session", "em", "entitymanager", "repo", "repository", "conn",
  "connection", "pool", "cursor", "engine", "datasource", "ds", "orm",
  "sequelize", "mongoose", "models", "qb", "querybuilder", "this", "self",
  "manager", "store",
]);

/**
 * Derive the entity/model/table segment from a DB call chain.
 *   `prisma.user.findMany`   → "user"   (segment before the ORM method)
 *   `_context.Users.Find`    → "Users"
 *   `User.findOne`           → "User"   (root is the entity when capitalised)
 *   `repository.save`        → null     (root is a technical receiver)
 *   `SELECT` / `EXEC`        → null     (single-segment SQL verb)
 */
function entitySegment(callName: string): string | null {
  if (!callName) return null;
  // A display label (`ADO.NET: ExecuteScalar`, `Settings: GetSetting`) names the API, not a call chain.
  if (/^[\w.]+:\s/.test(callName)) return null;
  const chain = callName.split(/[([<]/)[0]!; // drop args/generics
  const parts = chain.split(".").map((p) => p.trim()).filter(Boolean);
  if (parts.length >= 3) {
    const cand = parts[parts.length - 2]!; // segment before the method leaf
    return isEntityCandidate(cand) ? cand : null;
  }
  if (parts.length === 2) {
    const root = parts[0]!;
    // `User.findOne` — the root is the model when it isn't a technical receiver
    // and reads like a type name (Capitalised).
    if (!NON_ENTITY_ROOTS.has(root.toLowerCase()) && /^[A-Z]/.test(root) && isEntityCandidate(root)) {
      return root;
    }
  }
  return null;
}

/** A plain identifier that is not a known database-client root (`prisma`, `db`, `repo`, `session`, …). */
function isIdentifier(s: string): boolean {
  return /^[A-Za-z_$][\w$]*$/.test(s) && !NON_ENTITY_ROOTS.has(s.toLowerCase());
}

/**
 * A chain segment that can plausibly BE an entity/model. SCREAMING_SNAKE
 * segments are constants (`RE_CPP_CLASSNAME.findall`), and `_`/`__`-prefixed
 * segments are private internals (`this.__data__.get`) — neither is a model.
 */
function isEntityCandidate(s: string): boolean {
  if (!isIdentifier(s)) return false;
  if (/^[A-Z][A-Z0-9_]*$/.test(s) && s.includes("_")) return false;
  if (s.startsWith("_")) return false;
  return true;
}

/** Whether an opened namespace belongs to a database/ORM package. */
function matchesDbNamespace(ns: string): boolean {
  // `import static com.example.league.repository.Constants.*`: a class's static members, no namespace.
  if (/\.[A-Z][\w$]*(?:\.\*)?$/.test(ns) && /[a-z]\.[a-z]/.test(ns)) return false;
  const lower = ns.toLowerCase();
  return DB_NAMESPACE_MARKERS.some((m) => lower.includes(m));
}

/** The leading identifier of a call chain (`prisma` from `prisma.user.findMany(`), or null. */
function rootIdentifier(callName: string): string | null {
  if (!callName) return null;
  // Strip generic args, parens, etc. Use everything up to the first '.' or '('.
  const stop = callName.search(/[.([<]/);
  const head = stop >= 0 ? callName.slice(0, stop) : callName;
  return /^[A-Za-z_$][\w$]*$/.test(head) ? head : null;
}

/** What a plugin's own import resolver (`resolveImport`) may read of the project. */
export function importResolveContext(analyses: readonly FileAnalysis[], knownFiles: ReadonlySet<string>, subProjects?: readonly SubProject[]): ImportResolveContext {
  const byPath = new Map(analyses.map((a) => [a.filePath, a]));
  const declared = new Map<string, Set<string>>();
  let declarers: Map<string, string[]> | undefined;
  const memos = new Map<string, unknown>();
  return {
    files: knownFiles,
    pathReferencesOf: (file) => byPath.get(file)?.pathReferences ?? [],
    memo: <T>(key: string, build: () => T): T => {
      if (!memos.has(key)) memos.set(key, build());
      return memos.get(key) as T;
    },
    ...(subProjects?.length ? { packageRoot: packageRootLookup(packageRootsOf(subProjects)) } : {}),
    declaredBy: (name) => {
      if (!declarers) {
        declarers = new Map();
        const add = (n: string, file: string) => {
          const list = declarers!.get(n);
          if (!list) declarers!.set(n, [file]);
          else if (list[list.length - 1] !== file) list.push(file);
        };
        for (const a of [...analyses].sort((x, y) => byOrdinal(x.filePath, y.filePath))) {
          for (const f of a.functions ?? []) add(f.name, a.filePath);
          for (const c of a.classes ?? []) add(c.name, a.filePath);
        }
      }
      return declarers.get(name) ?? [];
    },
    declares: (file, name) => {
      let names = declared.get(file);
      if (!names) {
        const a = byPath.get(file);
        names = new Set([...(a?.functions ?? []).map((f) => f.name), ...(a?.classes ?? []).map((c) => c.name)]);
        declared.set(file, names);
      }
      return names.has(name);
    },
    globImportsOf: (file) => (byPath.get(file)?.imports ?? []).filter((i) => ((i.specifiers ?? []).length === 0 && i.includeStem === undefined) || i.specifiers.includes("*")).map((i) => i.source),
    namedImportOf: (file, name) => {
      const imp = (byPath.get(file)?.imports ?? []).find((i) => !i.isType && (i.specifiers.includes(name) || i.includeStem === name));
      return imp ? { source: imp.source, name: ownValue(imp.aliases, name) ?? name } : null;
    },
  };
}

/** The names no import of the file's own level binds and its functions bind to different modules. */
function namesBoundApart(imports: readonly ImportInfo[]): Set<string> {
  const apart = new Set<string>();
  if (!imports.some((i) => i.scope)) return apart;
  const fileWide = new Set(imports.filter((i) => !i.scope).flatMap((i) => i.specifiers ?? []));
  const sources = new Map<string, string>();
  for (const imp of imports) if (imp.scope) for (const name of imp.specifiers) {
    if (!fileWide.has(name) && (sources.get(name) ?? imp.source) !== imp.source) apart.add(name);
    sources.set(name, imp.source);
  }
  return apart;
}

/** The name an import binds `spec` from (`from pkg import items as legacy` → `items`); a default import's local name stays. */
function exportedName(imp: { aliases?: Record<string, string> }, spec: string): string {
  const exported = ownValue(imp.aliases, spec);
  return exported && exported !== "default" ? exported : spec;
}

/**
 * Index every file's imports so later passes can answer "what does this local
 * name refer to" without re-reading the import lists.
 *
 * For each file it records the bound local names → module source, the module
 * sources that resolve to project files, and the namespaces opened by
 * wildcard/side-effect imports (which classify database calls through
 * `DB_NAMESPACE_MARKERS`).
 *
 * @param analyses - Every file analysis
 * @returns The index, keyed by file path
 */
export function buildImportIndex(analyses: FileAnalysis[], subProjects?: readonly SubProject[]): ImportIndex {
  const knownFiles = new Set<string>(analyses.map((a) => a.filePath));
  const local = new Map<string, Map<string, string>>();
  const source = new Map<string, Map<string, string>>();
  const namespaces = new Map<string, string[]>();
  // A language whose imports name modules by a path of its own resolves them itself.
  const byPath = new Map(analyses.map((a) => [a.filePath, a]));
  const resolveCtx = importResolveContext(analyses, knownFiles, subProjects);
  // The one place an import's specifier becomes a file: by the name the module exports, through the language's own
  // resolver when it has one, else the generic one.
  const resolveSpecifier = (file: string, imp: ImportInfo, spec: string | undefined): string | null => {
    const name = spec === undefined ? undefined : exportedName(imp, spec);
    const language = byPath.get(file)!.language;
    return factsFor(language)?.has.resolveImport ? hooksFor(language)!.resolveImport!(file, imp.source, name as string, resolveCtx) : resolveImportSource(file, imp.source, knownFiles, name);
  };

  for (const a of analyses) {
    const lm = new Map<string, string>();
    const sm = new Map<string, string>();
    const ns: string[] = [];
    // A name only functions import for themselves (`ImportInfo.scope`), from different modules, has no file-wide answer.
    const apart = namesBoundApart(a.imports ?? []);
    for (const imp of a.imports ?? []) {
      // Imports with no name bindings = namespace/wildcard/side-effect.
      // C# `using System.Linq`, Java/Kotlin `import com.foo.*`, Python
      // `from pkg import *`, JS side-effect `import 'reflect-metadata'`.
      // An include states its header's stem, not a binding: the stem names the header's file like a spelled-out import.
      const named = imp.includeStem ? [...(imp.specifiers ?? []), imp.includeStem] : imp.specifiers ?? [];
      if (named.length === 0) {
        if (imp.source) ns.push(imp.source);
        continue;
      }
      for (const spec of named) {
        if (!sm.has(spec) && !apart.has(spec)) sm.set(spec, imp.source);
      }
      // Resolved per specifier, not once per import: `from app.api.routes
      // import authentication, comments` names two different FILES in one
      // statement, so a single resolution would map both to whichever one won.
      for (const spec of named) {
        if (lm.has(spec) || apart.has(spec)) continue;
        // An aliased name (`from app.api import items as legacy`) names the module it was exported as.
        const resolved = resolveSpecifier(a.filePath, imp, spec);
        if (resolved) lm.set(spec, resolved);
      }
    }
    local.set(a.filePath, lm);
    source.set(a.filePath, sm);
    namespaces.set(a.filePath, ns);
  }

  const bySource = new Map<string, string | null>();
  return {
    localFor: (file, name) => local.get(file)?.get(name) ?? null,
    sourceFor: (file, name) => source.get(file)?.get(name) ?? null,
    namespacesFor: (file) => namespaces.get(file) ?? [],
    fileForModule: (file, src) => {
      const key = `${file}\0${src}\0module`;
      if (bySource.has(key)) return bySource.get(key)!;
      // A module named as a whole (`export * from "./hooks"`, `from .hooks import *`): no name selects a member of a package.
      const resolved = byPath.has(file) ? resolveSpecifier(file, { source: src, specifiers: [], isDefault: false, isNamespace: true, isType: false, line: 0 }, undefined) : null;
      bySource.set(key, resolved);
      return resolved;
    },
    fileForSource: (file, src) => {
      const key = `${file}\0${src}`;
      if (bySource.has(key)) return bySource.get(key)!;
      const a = byPath.get(file);
      const imp = a?.imports.find((i) => i.source === src);
      let resolved: string | null = null;
      if (a && imp) {
        resolved = resolveSpecifier(file, imp, imp.specifiers[0] ?? imp.includeStem) ?? null;
      }
      bySource.set(key, resolved);
      return resolved;
    },
  };
}

/**
 * Where each file's star re-exports (`export * from "./hooks"`, `from .hooks import *`) resolve through the index:
 * file → source as written → project file. A source that names no project file is left out.
 */
export function starReexportTargets(analyses: readonly FileAnalysis[], index: ImportIndex): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = Object.create(null);
  for (const a of analyses) {
    for (const e of a.exports ?? []) {
      if (e.name !== "*" || !e.source) continue;
      const target = index.fileForModule?.(a.filePath, e.source);
      if (target && target !== a.filePath) (out[a.filePath] ??= {})[e.source] = target;
    }
  }
  return out;
}

/**
 * An import source naming a package or the importing language's standard
 * library (`pydantic`, Python `types`): what it binds is never a project name.
 */
export function isExternalImportSource(importingFile: string, source: string, hasFile: (path: string) => boolean): boolean {
  return isExternalPackage(source) || isStandardImport(importingFile, source, hasFile);
}

/** Extension and index-file spellings tried, in order, for an extension-less specifier. */
const PROJECT_PATH_EXTENSIONS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".vue", ".svelte", "/index.ts", "/index.tsx", "/index.js", "/index.vue"];

/**
 * Resolve a relative/absolute module specifier (as written in source) to a
 * concrete project file path, trying the common JS/TS/Vue extension and
 * index-file conventions. Returns null for bare package specifiers or when no
 * known file matches. Exported so consumers outside the import index (e.g. the
 * screen builder following a route's lazy component) can reuse it.
 */
export function resolveImportSource(
  importingFile: string,
  src: string,
  knownFiles: Set<string>,
  /**
   * The bound name, when the caller has one. Python needs it: `from pkg.mod
   * import thing` names the module in `src` and the *file* in the specifier, so
   * `pkg/mod/thing.py` cannot be reached from `src` alone.
   */
  specifier?: string,
): string | null {
  if (!src) return null;
  const norm = importingFile.replace(/\\/g, "/");
  const dir = norm.includes("/") ? norm.slice(0, norm.lastIndexOf("/")) : "";

  if (!src.startsWith(".") && !src.startsWith("/")) {
    // The language's standard library (`import types`), unless a project module shadows it.
    if (isStandardImport(norm, src, (p) => knownFiles.has(p))) return null;
    // A language that reads its own imports from the file set (a dotted module path).
    const own = resolveImportByFiles(norm, src, specifier, (p) => knownFiles.has(p));
    if (own !== undefined) return own;
    // A tsconfig alias (`@/foo`, a `baseUrl` path) is rewritten to a
    // project-relative path before this runs; it names a project file only if
    // one is there — a package import (`lodash/fp`) never matches.
    if (!src.includes("/")) return null;
    // Written with its extension: `page/albums.vue` → `frontend/src/page/albums.vue`.
    if (knownFiles.has(src)) return src;
    for (const ext of PROJECT_PATH_EXTENSIONS) {
      if (knownFiles.has(src + ext)) return src + ext;
    }
    return null;
  }

  // A discovered file whose basename starts with `.` (`.bashrc`): match as written
  // before `relativeModulePath` rewrites a leading-dot name as a relative module
  // (`.graph` → `./graph`). Only the path-scoped named-file claim puts these in
  // `knownFiles`; a decoy hidden file is never admitted and stays unresolved.
  if (!src.startsWith("./") && !src.startsWith("..") && knownFiles.has(src)) return src;

  // A language that names the module in the specifier (`from . import graph`) answers before the generic list.
  const own = resolveImportByFiles(norm, src, specifier, (p) => knownFiles.has(p));
  if (own !== undefined) return own;
  const joined = normalizeJoin(dir, relativeModulePath(src));
  const exts = ["", ".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".d.ts", ".vue",
                "/index.ts", "/index.tsx", "/index.js", "/index.jsx", "/index.vue",
                // Python relative imports: `from .articles import api`.
                ".py", "/__init__.py"];
  for (const ext of exts) {
    const candidate = joined + ext;
    if (knownFiles.has(candidate)) return candidate;
  }
  // TypeScript's ESM convention: `import { x } from "./client.gen.js"` names
  // the emitted file, so the source beside it is `client.gen.ts`.
  const emitted = /\.(m|c)?js(x)?$/.exec(joined);
  if (emitted) {
    const stem = joined.slice(0, emitted.index);
    for (const ext of emitted[2] ? [".tsx"] : [`.${emitted[1] ?? ""}ts`, ".tsx"]) {
      if (knownFiles.has(stem + ext)) return stem + ext;
    }
  }
  // Any other extension of the importer's own family: CoffeeScript's
  // `require './routes/orders'` names `orders.coffee`. A family whose
  // partials carry a prefix (Sass `_buttons.scss`) is tried with it too.
  const language = ownValue(sharedFacts.languageOfExtension, norm.slice(norm.lastIndexOf(".")).toLowerCase());
  const partial = language && factsFor(language)?.partialPrefix;
  const slash = joined.lastIndexOf("/");
  for (const ext of sharedFacts.extensionsOfFamily.get(extensionFamily(norm) ?? "") ?? []) {
    const candidates = [joined + ext, `${joined}/index${ext}`];
    if (partial) candidates.push(`${joined.slice(0, slash + 1)}${partial}${joined.slice(slash + 1)}${ext}`, `${joined}/${partial}index${ext}`);
    for (const candidate of candidates) {
      if (knownFiles.has(candidate)) return candidate;
    }
  }
  return null;
}

/** Join a directory and a relative path, resolving `.` and `..` segments, posix-style. */
function normalizeJoin(dir: string, rel: string): string {
  const parts = `${dir}/${rel}`.replace(/\\/g, "/").split("/");
  const out: string[] = [];
  for (const part of parts) {
    if (part === "" || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return out.join("/");
}
