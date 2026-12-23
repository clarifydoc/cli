import { readTextFile } from "./read-text-file.js";
import { byOrdinal } from "./ordinal.js";
import { resolve, join, dirname, relative, sep, posix } from "path";
import { globUnignored as glob } from "./clarifydoc-ignore.js";
import type {
  ExternalPackage,
  PackageEcosystem,
  FrameworkDetection,
  FileAnalysis,
  Language,
  SubProject,
} from "../types/analysis.js";
import type { DeclaredPackage, ManifestAncestor, PackageManifestSpec } from "../types/language-plugin.js";
import {
  classifyKnownPackage,
  ecosystemPackageScopeOf,
  packageEcosystemsFor,
  packageKeyOf,
  packageRegistryOf,
  packageMatchingFor,
  PACKAGE_MANAGERS,
  type KnownPackageEntry,
} from "../extractors/registry.js";

/**
 * Project-wide third-party dependency inventory.
 *
 * Where `framework-detector.ts` answers "is framework X present?" from a fixed
 * allowlist, this module answers the broader question: *what is the
 * full external surface of this codebase, and how much of it is actually live?*
 * It (1) reads every registered manifest format for declared dependencies,
 * (2) buckets each into a functional category, (3) cross-references the
 * declarations against the imports in analyzed source to mark used/unused, and
 * (4) derives framework detections from the packages it recognises. Every
 * ecosystem-specific part — manifest parsers, how an import names a package —
 * belongs to the plugin owning the package manager (`PackageManagerSpec`).
 *
 * Everything here is project-level (it never touches per-file `FileAnalysis`
 * output), so changes do not require an `EXTRACTOR_VERSION` bump.
 */

// ─── Classification ───────────────────────────────────────────────────────
// The core holds NO hardcoded package names: each language plugin contributes
// its ecosystem's packages via `meta.knownPackages`, aggregated by the registry
// into `classifyKnownPackage`. Only ecosystem-agnostic name-shape heuristics
// (the long tail: `@types/*`, `*-eslint`, bundler/test names) live here.

/**
 * Categorise a package: plugin-contributed exact hit first (also tried on the
 * trailing coordinate segment so `gorm.io/gorm` / `group:artifact` resolve),
 * then generic name-shape heuristics, else "other". Carries the framework too.
 */
function classify(name: string, scope?: ReadonlySet<Language>): KnownPackageEntry {
  const lower = name.toLowerCase();
  // `@types/*` are TypeScript stubs — never the framework they shadow
  // (`@types/express` must not become "express"/framework). Check before the
  // segment fallback below, which would otherwise split off the tail name.
  if (lower.startsWith("@types/")) return { category: "types" };

  const direct = classifyKnownPackage(lower, scope);
  if (direct) return direct;

  // Try the trailing coordinate segment (Maven group:artifact, Go host/path,
  // dotted namespace). Skip npm `@scope/pkg` — its tail is a short name that
  // spuriously collides with unrelated packages.
  if (!lower.startsWith("@")) {
    const seg = lower.split(/[/:]/).pop();
    if (seg && seg !== lower) {
      const bySeg = classifyKnownPackage(seg, scope);
      if (bySeg) return bySeg;
    }
  }

  // Generic name-shape heuristics for the long tail.
  if (lower.endsWith("-types") || lower.startsWith("types-")) return { category: "types" };
  if (/(^|[-_./])eslint|prettier|stylelint|tslint|rubocop|(^|[-_])lint($|[-_])/.test(lower)) return { category: "lint" };
  if (/(^|[-_./])(webpack|rollup|vite|esbuild|babel|parcel|gulp|grunt|swc)($|[-_./])/.test(lower)) return { category: "build" };
  if (/(^|[-_./])(test|tests|jest|vitest|mocha|jasmine|cypress|pytest|junit|spec|mock)($|[-_./])/.test(lower)) return { category: "testing" };
  if (/(^|[-_./])(orm|sequelize|hibernate|sqlalchemy)($|[-_./])/.test(lower)) return { category: "orm" };
  if (/(^|[-_./])(logger|logging)($|[-_./])/.test(lower)) return { category: "logging" };
  return { category: "other" };
}

// ─── Manifest discovery ────────────────────────────────────────────────────
// Every manifest format belongs to the plugin that owns its package manager
// (`plugins/<lang>/package-manifests.ts`, aggregated by the registry into
// PACKAGE_MANAGERS); core only walks the roots and reads the files. The one
// format no language owns — `.gitmodules` — is read here.

const IGNORE = ["**/node_modules/**", "**/dist/**", "**/.git/**", "**/bin/**", "**/obj/**", "**/vendor/**"];

/** Read a file as UTF-8, or null when it cannot be read. */
/** `name` in `dir` or the nearest directory above it, never above `projectRoot`. */
async function readAbove(dir: string, name: string, projectRoot: string): Promise<string | null> {
  for (let current = resolve(dir); ; current = dirname(current)) {
    const text = await readIf(join(current, name));
    if (text !== null) return text;
    if (current === projectRoot || !current.startsWith(projectRoot) || dirname(current) === current) return null;
  }
}

/** What one inventory run reads and parses once, however many manifests ask: the files above a manifest and what a plugin built from them. */
interface InventoryRun {
  reads: Map<string, Promise<string | null>>;
  memos: Map<string, unknown>;
}

/** The directories above `dir` up to `projectRoot`, nearest first, each with `dir` relative to it, a reader and a memo, both shared by the run. */
function ancestorDirs(dir: string, projectRoot: string, run: InventoryRun): ManifestAncestor[] {
  const out: ManifestAncestor[] = [];
  const start = resolve(dir);
  for (let current = start; current !== projectRoot && current.startsWith(projectRoot) && dirname(current) !== current;) {
    current = dirname(current);
    if (!current.startsWith(projectRoot)) break;
    const here = current;
    out.push({
      below: relative(here, start).split(sep).join("/"),
      read: (name) => {
        const path = join(here, name);
        return run.reads.get(path) ?? run.reads.set(path, readIf(path)).get(path)!;
      },
      memo: <T>(key: string, build: () => T): T => {
        const id = `${here}\0${key}`;
        if (!run.memos.has(id)) run.memos.set(id, build());
        return run.memos.get(id) as T;
      },
    });
  }
  return out;
}

async function readIf(absPath: string): Promise<string | null> {
  try {
    return await readTextFile(absPath);
  } catch {
    return null;
  }
}

/**
 * `.gitmodules` — vendored submodules as declared dependencies. The package
 * name is the remote repo's basename (stable identity across checkouts); the
 * recorded "version" is null (submodules pin by commit, not by version).
 */
function parseGitmodules(text: string, declaredIn: string): DeclaredPackage[] {
  const out: DeclaredPackage[] = [];
  let path: string | null = null;
  let url: string | null = null;
  const flush = () => {
    if (!path && !url) return;
    const fromUrl = url?.replace(/(?<!\/)\/+$/, "").split("/").pop()?.replace(/\.git$/i, "");
    const fromPath = path?.replace(/\\/g, "/").replace(/(?<!\/)\/+$/, "").split("/").pop();
    const name = fromUrl || fromPath;
    if (name) out.push({ name, version: null, ecosystem: "git", scope: "prod", declaredIn });
    path = null;
    url = null;
  };
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*\[submodule\b/.test(line)) {
      flush();
      continue;
    }
    const kv = line.match(/^\s*(path|url)\s*=\s*(.+?)\s*$/);
    if (kv) {
      if (kv[1] === "path") path = kv[2]!;
      else url = kv[2]!;
    }
  }
  flush();
  return out;
}

/** The packages one manifest format declares at one root (`rel`: the root, relative to the project). */
async function readManifest(absRoot: string, rel: string, spec: PackageManifestSpec, projectRoot: string, run: InventoryRun): Promise<DeclaredPackage[]> {
  const files = spec.glob
    ? (await glob([...spec.files], { cwd: absRoot, ignore: IGNORE, deep: spec.glob.deep, absolute: false }))
        .slice(0, spec.glob.limit)
    : spec.files;
  const out: DeclaredPackage[] = [];
  for (const path of files) {
    const text = await readIf(join(absRoot, path));
    if (!text) continue;
    out.push(...await spec.parse(text, {
      declaredIn: rel ? `${rel}/${path}` : path,
      path,
      readSibling: (name) => readIf(join(absRoot, dirname(path), name)),
      readAbove: (name) => readAbove(join(absRoot, dirname(path)), name, projectRoot),
      ancestors: () => ancestorDirs(join(absRoot, dirname(path)), projectRoot, run),
    }));
    if (spec.firstOnly) break;
  }
  return out;
}

/** Parse all dependencies declared at a single root directory. */
async function collectAtRoot(absRoot: string, rel: string, projectRoot: string, run: InventoryRun): Promise<DeclaredPackage[]> {
  const out: DeclaredPackage[] = [];
  for (const manager of PACKAGE_MANAGERS) {
    for (const spec of manager.manifests) out.push(...await readManifest(absRoot, rel, spec, projectRoot, run));
  }
  // Vendored git submodules — the de-facto dependency channel for ecosystems
  // without a package manager (Delphi, plain C, game engines): the library IS
  // an external dependency even though its source sits inside the repo.
  const gitmodules = await readIf(join(absRoot, ".gitmodules"));
  if (gitmodules) out.push(...parseGitmodules(gitmodules, rel ? `${rel}/.gitmodules` : ".gitmodules"));
  return out;
}

/**
 * Collect, de-duplicate, and categorise every declared dependency across the
 * analyzed root and each sub-project root. Dedup key is `<ecosystem> <name>`
 * (a space can't appear in either half); first declaration wins for
 * version/location, scope upgrades dev→prod if it appears as a prod dep anywhere.
 * A package declared in several manifests keeps each declaration, and is
 * marked `versionSkew` when they name different versions — the inventory used
 * to show one version where two sub-projects disagreed.
 */
export async function collectExternalPackages(
  projectRoot: string,
  subRoots: readonly string[],
  /** The analysis's plugins (`pluginScopeOf`): only their package tables classify. */
  scope?: ReadonlySet<Language>,
): Promise<InventoryPackage[]> {
  const root = resolve(projectRoot);
  const roots = ["", ...subRoots].filter((r, i, a) => a.indexOf(r) === i);
  const byKey = new Map<string, InventoryPackage>();
  const run: InventoryRun = { reads: new Map(), memos: new Map() };

  for (const rel of roots) {
    const raws = await collectAtRoot(rel ? resolve(root, rel) : root, rel.replace(/\\/g, "/"), root, run);
    for (const raw of raws) {
      const key = `${raw.ecosystem} ${raw.name.toLowerCase()}`;
      const existing = byKey.get(key);
      // A directory is written from the manifest's own: read it from the root, where two manifests can be compared.
      if (raw.standsFor?.path !== undefined) raw.standsFor = { ...raw.standsFor, path: projectDirectory(raw.declaredIn, raw.standsFor.path) };
      if (existing) {
        if (raw.standsFor) existing.standsFor ??= raw.standsFor;
        // Prefer the strongest scope (prod beats dev/peer/optional).
        if (raw.scope === "prod") existing.scope = "prod";
        // Declared directly anywhere: a direct dependency.
        if (!raw.transitive) delete existing.transitive;
        if (!existing.version && raw.version) existing.version = raw.version;
        if (!existing.resolvedVersion && raw.resolvedVersion) existing.resolvedVersion = raw.resolvedVersion;
        if (!existing.license && raw.license) existing.license = raw.license;
        if (raw.declaredIn !== existing.declaredIn || raw.version !== existing.version) {
          existing.declarations ??= [{ version: existing.version, declaredIn: existing.declaredIn, scope: existing.scope }];
          if (!existing.declarations.some((d) => d.declaredIn === raw.declaredIn && d.version === raw.version)) {
            existing.declarations.push({ version: raw.version, declaredIn: raw.declaredIn, scope: raw.scope });
          }
        }
        continue;
      }
      const { category } = classify(raw.name, ecosystemPackageScopeOf(raw.ecosystem, scope));
      byKey.set(key, { ...raw, category });
    }
  }

  for (const pkg of byKey.values()) {
    if (!pkg.declarations) continue;
    if (pkg.declarations.length < 2) { delete pkg.declarations; continue; }
    const versions = new Set(pkg.declarations.map((d) => d.version?.trim()).filter((v): v is string => !!v));
    if (versions.size > 1) pkg.versionSkew = true;
  }
  return [...byKey.values()].sort(
    (a, b) => byOrdinal(a.ecosystem, b.ecosystem) || byOrdinal(a.name, b.name),
  );
}

/** A collected package with what its key stands for, until `markLocalPackages` has read it. */
type InventoryPackage = ExternalPackage & Pick<DeclaredPackage, "standsFor">;

/** The project-relative directory `path` names from the manifest `declaredIn` (`""` for the root). */
function projectDirectory(declaredIn: string, path: string): string {
  const dir = posix.normalize(posix.join(posix.dirname(declaredIn), path.replace(/\\/g, "/"))).replace(/(?<!\/)\/+$/, "");
  return dir === "." ? "" : dir;
}

/** One sub-project's manifest declaring the package another sub-project is (`markLocalPackages`). */
export interface LocalPackageEdge {
  /** The declaring sub-project. */
  from: string;
  /** The sub-project the package is. */
  to: string;
  package: string;
  /** The declaring manifest, project-relative. */
  file: string;
}

/**
 * Mark the declared packages that are this repository's own: a package whose
 * key (`packageKeyOf`, compared within one registry) is the name a
 * sub-project's manifest gives itself (`SubProject.packageName`/`packages` —
 * an npm workspace member, a Cargo path crate, a go.mod module or `replace`
 * directory, or what a renamed dependency stands for: `standsFor`) gets `local` = that sub-project, so it is never sent to OSV,
 * listed as an SBOM component or judged unused. Returns one edge per
 * declaration in ANOTHER sub-project; a name two sub-projects give themselves
 * says nothing about which one is meant, so it is local but makes no edge.
 */
export function markLocalPackages(
  packages: InventoryPackage[],
  subProjects: readonly SubProject[],
  /** The sub-project owning a project-relative path (a manifest, a package root). */
  projectOf: (path: string) => string,
): LocalPackageEdge[] {
  const keyOf = (ecosystem: PackageEcosystem, name: string) => `${packageRegistryOf(ecosystem)}\0${packageKeyOf(ecosystem, name)}`;
  const owners = new Map<string, string[]>();
  const own = (key: string, project: string) => {
    const list = owners.get(key) ?? owners.set(key, []).get(key)!;
    if (!list.includes(project)) list.push(project);
  };
  // Only a sub-project that is a package: a directory of plain files is no dependency's project.
  const rootedAt = new Map(subProjects.filter((sp) => sp.packageName).map((sp) => [sp.root.replace(/\\/g, "/"), [sp.id]]));
  for (const sp of subProjects) {
    if (sp.packageName && sp.packageEcosystem) own(keyOf(sp.packageEcosystem, sp.packageName), sp.id);
    for (const p of sp.packages ?? []) own(keyOf(p.ecosystem, p.name), p.root === undefined ? sp.id : projectOf(p.root));
  }
  const edges: LocalPackageEdge[] = [];
  for (const pkg of packages) {
    const { standsFor } = pkg;
    delete pkg.standsFor;
    if (pkg.ecosystem === "git") continue;
    const projects = owners.get(keyOf(pkg.ecosystem, pkg.name))
      ?? (standsFor?.path !== undefined ? rootedAt.get(standsFor.path) : undefined)
      ?? (standsFor?.package !== undefined ? owners.get(keyOf(pkg.ecosystem, standsFor.package)) : undefined);
    if (!projects) continue;
    pkg.local = projects[0]!;
    if (projects.length > 1) continue;
    const seen = new Set<string>();
    for (const d of pkg.declarations ?? [{ declaredIn: pkg.declaredIn }]) {
      const from = projectOf(d.declaredIn);
      if (from === pkg.local || seen.has(from)) continue;
      seen.add(from);
      edges.push({ from, to: pkg.local, package: pkg.name, file: d.declaredIn });
    }
  }
  return edges;
}

/** Per ecosystem: import key → owning package name (see `PackageManagerSpec.installedOwners`). */
export type InstalledOwners = ReadonlyMap<PackageEcosystem, ReadonlyMap<string, string>>;

/**
 * What the package managers INSTALLED, read at the analyzed root and each
 * sub-project root (Composer's `vendor/composer/installed.json`): import key
 * → the package that owns it. A key found at an earlier root wins. Empty when
 * nothing is installed — usage then stays unknown, never falsely "unused".
 */
export async function collectInstalledOwners(
  projectRoot: string,
  subRoots: readonly string[],
): Promise<InstalledOwners> {
  const root = resolve(projectRoot);
  const roots = ["", ...subRoots].filter((r, i, a) => a.indexOf(r) === i);
  const out = new Map<PackageEcosystem, Map<string, string>>();
  for (const manager of PACKAGE_MANAGERS) {
    if (!manager.installedOwners) continue;
    const merged = out.get(manager.ecosystem) ?? new Map<string, string>();
    for (const rel of roots) {
      const abs = rel ? resolve(root, rel) : root;
      const owners = await manager.installedOwners.load((path) => readIf(join(abs, path)));
      for (const [key, pkg] of owners) if (!merged.has(key)) merged.set(key, pkg);
    }
    if (merged.size > 0) out.set(manager.ecosystem, merged);
  }
  return out;
}

// ─── Usage cross-check ───────────────────────────────────────────────────
// How an import names a package is the owning plugin's knowledge
// (`PackageManagerSpec.importKey` / `prefixMatch` / `assertsUnused`), and which
// ecosystems a language imports from is its manifest's `packageEcosystems`.

/**
 * Whether an import names a third-party package a manifest of the repository
 * declares (`import type { Node } from "web-tree-sitter"` beside a package.json
 * listing `web-tree-sitter`): such an import is no project file, and a name it
 * binds is never a project namesake. A package of this repository (`local`) is
 * left to the import rules. Matched as usage is (`importKey`, `packageKey`,
 * `prefixMatch` one way: the import under the declared name); an ecosystem
 * whose imports name no package (Maven, NuGet) never answers true.
 */
export function declaredPackageImports(packages: readonly ExternalPackage[]): (source: string, language: Language) => boolean {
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
    for (const eco of packageEcosystemsFor(language)) {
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
 * Mark each package used/unused by cross-referencing declarations against the
 * imports in analyzed files. An ecosystem whose every import is visible
 * (`assertsUnused`: npm, Go, Cargo, pub) reports a declared package nothing
 * imports as unused; the rest are positive-only (a hit marks "used", a miss
 * stays unknown); an ecosystem whose imports name no package (Maven, Gradle,
 * Clojars) stays unknown.
 */
export function attachPackageUsage(
  packages: ExternalPackage[],
  analyses: readonly FileAnalysis[],
  opts?: { installedOwners?: InstalledOwners },
): void {
  const counts = new Map<PackageEcosystem, Map<string, number>>();
  const bump = (eco: PackageEcosystem, key: string) => {
    let b = counts.get(eco);
    if (!b) counts.set(eco, (b = new Map()));
    b.set(key, (b.get(key) ?? 0) + 1);
  };

  for (const fa of analyses) {
    const ecos = packageEcosystemsFor(fa.language);
    if (ecos.length === 0) continue;
    for (const source of [...fa.imports.map((imp) => imp.source.trim()), ...(fa.packageReferences ?? [])]) {
      if (!source) continue;
      for (const eco of ecos) {
        const key = packageMatchingFor(eco)?.importKey?.(source);
        if (key) bump(eco, key);
      }
    }
  }

  // Sum the import counts in a bucket whose key satisfies a prefix/containment test.
  const matchCount = (bucket: Map<string, number> | undefined, test: (key: string) => boolean): number => {
    if (!bucket) return 0;
    let c = 0;
    for (const [k, n] of bucket) if (test(k)) c += n;
    return c;
  };

  // Installed owners: each imported key belongs to the package owning its
  // longest key (equal, or extended past the separator) — usage per package.
  const ownedUsage = new Map<PackageEcosystem, Map<string, number>>();
  for (const [eco, owners] of opts?.installedOwners ?? []) {
    const separator = packageMatchingFor(eco)?.installedOwners?.separator;
    if (separator === undefined || owners.size === 0) continue;
    const used = new Map<string, number>();
    for (const [key, n] of counts.get(eco) ?? []) {
      let owner: string | undefined;
      let bestLen = -1;
      for (const [prefix, pkgName] of owners) {
        if ((key === prefix || key.startsWith(prefix + separator)) && prefix.length > bestLen) {
          owner = pkgName;
          bestLen = prefix.length;
        }
      }
      if (owner) used.set(owner, (used.get(owner) ?? 0) + n);
    }
    ownedUsage.set(eco, used);
  }

  for (const pkg of packages) {
    const spec = packageMatchingFor(pkg.ecosystem);
    const bucket = counts.get(pkg.ecosystem);
    const name = pkg.name.toLowerCase();
    let count: number;
    if (spec?.installedOwners) {
      count = ownedUsage.get(pkg.ecosystem)?.get(name) ?? 0;
    } else if (spec?.prefixMatch) {
      const { separator, bidirectional } = spec.prefixMatch;
      count = matchCount(bucket, (k) =>
        k === name || k.startsWith(name + separator) || (bidirectional === true && name.startsWith(k + separator)));
    } else {
      count = bucket?.get(spec?.packageKey?.(pkg.name) ?? name) ?? 0;
    }

    // Types for a package that is imported: `@types/react` with `react`.
    const implied = count === 0 ? spec?.impliedBy?.(pkg.name) : null;
    const impliedUse = implied ? (bucket?.get(implied) ?? 0) + matchCount(bucket, (k) => k.startsWith(implied + "/")) : 0;
    if (impliedUse > 0) pkg.usedBy = [...new Set([...(pkg.usedBy ?? []), "types" as const])];

    if (count > 0) {
      pkg.used = true;
      pkg.usageCount = count;
    } else if (impliedUse > 0 || (pkg.usedBy?.length ?? 0) > 0) {
      // Run by a script, loaded by a tool's config, or the types of an import.
      pkg.used = true;
      pkg.usageCount = 0;
    } else if (spec?.assertsUnused && !pkg.transitive && pkg.local === undefined) {
      // A transitive requirement is there for another package, not for an
      // import; a package of this repository is imported as its files.
      pkg.used = false;
      pkg.usageCount = 0;
    }
    // else: unknown (positive-only ecosystems / no reliable mapping).
  }
}

// ─── Framework derivation ──────────────────────────────────────────────────

/**
 * Derive framework detections from recognised packages. Confidence reflects how
 * the dependency is consumed: a prod/peer dependency that's also imported is a
 * "high" signal; a dev-only or declared-but-unused one is "medium".
 */
export function deriveFrameworksFromPackages(packages: readonly ExternalPackage[], scope?: ReadonlySet<Language>): FrameworkDetection[] {
  const byId = new Map<string, FrameworkDetection>();
  for (const pkg of packages) {
    if (pkg.local !== undefined) continue; // this repository's own package is no framework
    const known = classify(pkg.name, ecosystemPackageScopeOf(pkg.ecosystem, scope));
    if (!known.framework) continue;
    const strong = (pkg.scope === "prod" || pkg.scope === "peer") && pkg.used !== false;
    const detection: FrameworkDetection = {
      id: known.framework.id,
      name: known.framework.name,
      confidence: strong ? "high" : "medium",
      detectedVia: `${pkg.ecosystem} dependency (${pkg.name})`,
    };
    const existing = byId.get(detection.id);
    // Keep the strongest confidence seen for this framework id.
    if (!existing || (existing.confidence !== "high" && detection.confidence === "high")) {
      byId.set(detection.id, detection);
    }
  }
  return [...byId.values()];
}

/**
 * Merge rule-based detections (from `framework-detector.ts`) with inventory-
 * derived ones. The rule-based entry wins on an id collision (its `detectedVia`
 * is more specific and keeps existing output stable); inventory-only frameworks
 * are appended. Order: rule-based first, then new ones alphabetically by name.
 */
export function mergeFrameworkDetections(
  ruleBased: readonly FrameworkDetection[],
  derived: readonly FrameworkDetection[],
): FrameworkDetection[] {
  const byId = new Map<string, FrameworkDetection>();
  for (const f of ruleBased) byId.set(f.id, f);
  const added: FrameworkDetection[] = [];
  for (const f of derived) {
    if (!byId.has(f.id)) {
      byId.set(f.id, f);
      added.push(f);
    }
  }
  added.sort((a, b) => byOrdinal(a.name, b.name));
  return [...ruleBased, ...added];
}
