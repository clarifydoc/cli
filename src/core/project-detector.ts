import { glob } from "./glob.js";
import { byOrdinal } from "./ordinal.js";
import { readdir, stat } from "fs/promises";
import { readTextFile } from "./read-text-file.js";
import { join, posix, resolve } from "path";
import type { PackageEcosystem, SubProject, SubProjectKind } from "../types/analysis.js";
import { loadIgnorePatterns, isIgnored, ignoredDirectories } from "./clarifydoc-ignore.js";
import { PACKAGE_MANAGERS, PROJECT_MARKERS, PROJECT_KIND_PRIORITY } from "../extractors/registry.js";
import type { SelfNameContext } from "../types/language-plugin.js";

/**
 * Sub-project detection.
 *
 * A repository may contain multiple independent projects (monorepo packages,
 * a Delphi client next to a .NET service, etc.). We detect them by looking
 * for well-known marker files (package.json, *.csproj, *.dpr, pom.xml, ...).
 *
 * A file is assigned to the INNERMOST enclosing project — so a file inside
 * `packages/api/src` belongs to `packages/api`, not the outer repo root.
 * Files with no enclosing marker fall back to the synthetic "root" project.
 */

/** Whether a marker pattern (a file name or `*.ext` under any directory) names a file, given its lower-cased base name. */
function markerMatches(pattern: string, base: string): boolean {
  const name = pattern.slice(pattern.lastIndexOf("/") + 1).toLowerCase();
  return name.startsWith("*.") ? base.endsWith(name.slice(1)) && base.length > name.length - 1 : base === name;
}

const MARKER_IGNORE = [
  "**/node_modules/**",
  "**/dist/**",
  "**/build/**",
  "**/out/**",
  "**/.git/**",
  "**/bin/**",
  "**/obj/**",
  "**/__pycache__/**",
  "**/.venv/**",
  "**/venv/**",
  "**/vendor/**",
  "**/target/**",
  "**/Pods/**",
];

/** The directory `path` names from the directory `from` (both posix, project-relative), as a sub-project's root is written: `""` for the project's own; a climb out of it keeps its `..`. */
export function directoryAt(from: string, path: string): string {
  const dir = posix.normalize(posix.join(from, path)).replace(/(?<!\/)\/+$/, "");
  return dir === "." ? "" : dir;
}

/** Detect all sub-projects under `projectRoot` by scanning for marker files. */
export async function detectSubProjects(
  projectRoot: string,
): Promise<SubProject[]> {
  const root = resolve(projectRoot);
  // Ignored directories are not sub-projects: a vendored component library is
  // full of package/project files (77 of them under one Delphi repo's
  // `Library/`), and each one otherwise becomes its own scanned root.
  const ignorePatterns = loadIgnorePatterns(root);
  const prune = ignoredDirectories(root, ignorePatterns);

  const byDir = new Map<
    string,
    { kinds: Set<SubProjectKind>; markers: Set<string> }
  >();

  // One walk for every marker: each pattern is `**/<name>` or `**/*.<ext>`, matched case-insensitively.
  const found = await glob(PROJECT_MARKERS.map((m) => m.pattern), {
    cwd: root,
    ignore: MARKER_IGNORE,
    absolute: false,
    dot: false,
    // Legacy Windows repos ship PROJECT.DPR / MAKEFILE-cased markers.
    caseSensitiveMatch: false,
    prune,
  });
  const matches = ignorePatterns.length === 0
    ? found
    : found.filter((rel) => !isIgnored(join(root, rel), root, ignorePatterns));
  for (const match of matches) {
    const norm = match.replace(/\\/g, "/");
    const lastSlash = norm.lastIndexOf("/");
    const dir = lastSlash >= 0 ? norm.slice(0, lastSlash) : "";
    const base = norm.slice(lastSlash + 1).toLowerCase();
    for (const { kind, isProjectRoot } of PROJECT_MARKERS.filter((m) => markerMatches(m.pattern, base))) {
      if (isProjectRoot && !(await isProjectRoot({ dir, text: () => readTextFile(join(root, match)).catch(() => "") }))) continue;
      let entry = byDir.get(dir);
      if (!entry) {
        entry = { kinds: new Set(), markers: new Set() };
        byDir.set(dir, entry);
      }
      entry.kinds.add(kind);
      entry.markers.add(norm);
    }
  }

  const subProjects: SubProject[] = [];
  for (const [dir, info] of byDir) {
    const primaryKind = pickPrimaryKind(info.kinds);
    const name = dir === "" ? "(root)" : dir.split("/").pop()!;
    subProjects.push({
      id: dir === "" ? "root" : slugify(dir),
      name,
      root: dir,
      kind: primaryKind,
      markers: [...info.markers].sort(),
    });
  }

  // Always provide a "root" fallback so files without any enclosing marker
  // have somewhere to live. If the repo root already has a marker, the
  // fallback is not needed — assignProjectId will find the real project.
  if (!subProjects.some((p) => p.id === "root")) {
    subProjects.push({
      id: "root",
      name: "(root)",
      root: "",
      kind: "root",
      markers: [],
    });
  }

  const declaredEdges = await addDeclaredProjects(root, subProjects, (dir) => ignorePatterns.length > 0 && isIgnored(join(root, dir), root, ignorePatterns));
  subProjects.sort((a, b) => byOrdinal(a.root, b.root));
  await Promise.all(subProjects.map(async (p) => {
    const { names, local, required } = await declaredPackages(root, p);
    const [first, ...rest] = names;
    if (first) {
      p.packageName = first.name;
      p.packageEcosystem = first.ecosystem;
    }
    if (rest.length + local.length > 0) p.packages = [...rest, ...local];
    if (required.length > 0) p.requiredPackages = required;
    const { imports, roots } = await buildNamespaces(root, p);
    if (imports.length > 0) p.implicitImports = imports;
    if (roots.length > 0) p.rootNamespaces = roots;
  }));
  await Promise.all(subProjects.map(async (p) => {
    const references = await declaredReferences(root, p, subProjects);
    const merged = new Map(references.map((r) => [r.project, r]));
    for (const r of declaredEdges.get(p.id) ?? []) if (r.project !== p.id && !merged.has(r.project)) merged.set(r.project, r);
    if (merged.size > 0) p.references = [...merged.values()].sort((a, b) => byOrdinal(a.project, b.project));
  }));
  return subProjects;
}

/**
 * Sub-projects a build file declares by directory (`PackageManifestSpec.declaredProjects`: an sbt build's
 * `project in file("api")`): each existing directory becomes a sub-project of the declaring project's kind unless
 * one is rooted there, and the references the build states between them (`dependsOn`, `aggregate`, resolved by
 * declared name) are returned per sub-project id, each citing the build file. Mutates `subProjects`.
 */
async function addDeclaredProjects(
  root: string,
  subProjects: SubProject[],
  ignored: (dir: string) => boolean,
): Promise<Map<string, Array<{ project: string; file: string }>>> {
  const edges = new Map<string, Array<{ project: string; file: string }>>();
  const specs = PACKAGE_MANAGERS.flatMap((m) => m.manifests).filter((spec) => spec.declaredProjects && !spec.glob);
  if (specs.length === 0) return edges;
  const byRoot = new Map(subProjects.map((p) => [p.root, p]));
  const ids = new Set(subProjects.map((p) => p.id));
  // Only a host whose directory holds the build file (its marker) is read; the reads run together, the results are used in order.
  const reads = [...subProjects].flatMap((host) =>
    specs.flatMap((spec) => spec.files.filter((file) => host.markers.includes(file)).map((file) => ({ host, spec, file, text: readTextFile(join(root, host.root, file)).catch(() => null) }))));
  for (const { host, spec, file, text: pending } of reads) {
    const text = await pending;
    if (text === null) continue;
    const declared = spec.declaredProjects!(text);
    const idByName = new Map<string, string>();
    for (const d of declared) {
      const rel = directoryAt(host.root, d.path);
      if (rel === ".." || rel.startsWith("../") || posix.isAbsolute(rel)) continue;
      let project = byRoot.get(rel);
      if (!project) {
        if (ignored(rel) || !(await stat(join(root, rel)).then((s) => s.isDirectory(), () => false))) continue;
        const id = slugify(rel);
        if (ids.has(id)) continue;
        project = { id, name: rel.split("/").pop()!, root: rel, kind: host.kind, markers: [] };
        subProjects.push(project);
        byRoot.set(rel, project);
        ids.add(id);
      }
      idByName.set(d.name, project.id);
    }
    for (const d of declared) {
      const from = idByName.get(d.name);
      if (!from) continue;
      for (const ref of d.references) {
        const to = idByName.get(ref);
        if (!to || to === from) continue;
        const list = edges.get(from) ?? [];
        if (!list.some((e) => e.project === to)) list.push({ project: to, file: posix.join(host.root, file) });
        edges.set(from, list);
      }
    }
  }
  return edges;
}

/**
 * What the build says of a sub-project's namespaces: those it imports into every file (the registry's
 * `PackageManifestSpec.projectImports`) and those it puts in front of the declared ones (`rootNamespace`), read from the
 * manifests directly at its root: core reads the files, the plugin reads the format.
 */
async function buildNamespaces(root: string, project: SubProject): Promise<{ imports: string[]; roots: string[] }> {
  const imports = new Set<string>();
  const roots = new Set<string>();
  let entries: string[] | null = null;
  for (const manager of PACKAGE_MANAGERS) {
    for (const spec of manager.manifests) {
      if (!spec.projectImports && !spec.rootNamespace) continue;
      entries ??= await readdir(join(root, project.root)).catch(() => []);
      const files = spec.glob
        ? entries.filter((e) => spec.files.some((f) => basenameGlob(f).test(e)))
        : spec.files.filter((f) => entries!.includes(f));
      for (const file of files) {
        const text = await readTextFile(join(root, project.root, file)).catch(() => null);
        if (text === null) continue;
        const context = selfNameContext(root, project.root, file);
        for (const name of (await spec.projectImports?.(text, context)) ?? []) imports.add(name);
        const rootNamespace = spec.rootNamespace?.(text, context);
        if (rootNamespace) roots.add(rootNamespace);
      }
    }
  }
  return { imports: [...imports], roots: [...roots] };
}

/**
 * The sibling sub-projects the build files at a sub-project's root declare it
 * depends on (`PackageManifestSpec.projectReferences`): each reference is a
 * directory, resolved from the manifest's own (or the build root's, `anchor`)
 * to the sub-project rooted there — or, for a loose spelling, the one whose
 * path matches it ignoring case and separators. Never itself, never none.
 */
async function declaredReferences(root: string, project: SubProject, subProjects: readonly SubProject[]): Promise<Array<{ project: string; file: string }>> {
  const out = new Map<string, string>();
  const base = project.root.replace(/\\/g, "/");
  let entries: string[] | null = null;
  const looseKey = (path: string) => path.toLowerCase().replace(/[^a-z0-9/]/g, "");
  for (const manager of PACKAGE_MANAGERS) {
    for (const spec of manager.manifests) {
      if (!spec.projectReferences) continue;
      entries ??= await readdir(join(root, project.root)).catch(() => []);
      const files = spec.glob
        ? entries.filter((e) => spec.files.some((f) => basenameGlob(f).test(e)))
        : spec.files.filter((f) => entries!.includes(f));
      for (const file of spec.firstOnly ? files.slice(0, 1) : files) {
        const text = await readTextFile(join(root, project.root, file)).catch(() => null);
        if (text === null) continue;
        for (const ref of await spec.projectReferences(text, selfNameContext(root, project.root, file))) {
          if (ref.package) {
            const eco = manager.registry ?? manager.ecosystem;
            const named = subProjects.filter((p) => p.id !== project.id && p.packageName === ref.package && (p.packageEcosystem ?? eco) === eco);
            if (named.length === 1 && !out.has(named[0]!.id)) out.set(named[0]!.id, posix.join(base, file));
            continue;
          }
          let from = base;
          if (ref.anchor) {
            let dir = base;
            let found: string | null = null;
            for (;;) {
              const names = await readdir(join(root, dir)).catch(() => [] as string[]);
              if (ref.anchor.some((a) => names.includes(a))) { found = dir; break; }
              if (!dir) break;
              dir = posix.dirname(dir) === "." ? "" : posix.dirname(dir);
            }
            if (found === null) continue;
            from = found;
          }
          let target: SubProject | undefined;
          if (ref.loose) {
            const want = looseKey(from ? `${from}/${ref.path}` : ref.path);
            const hits = subProjects.filter((p) => p.id !== project.id && looseKey(p.root.replace(/\\/g, "/")) === want);
            if (hits.length === 1) target = hits[0];
          } else {
            const dir = directoryAt(from, ref.path);
            if (dir === ".." || dir.startsWith("../") || posix.isAbsolute(dir)) continue;
            target = subProjects.find((p) => p.root.replace(/\\/g, "/") === dir);
          }
          if (target && target.id !== project.id && !out.has(target.id)) out.set(target.id, posix.join(base, file));
        }
      }
    }
  }
  return [...out].map(([id, file]) => ({ project: id, file })).sort((a, b) => byOrdinal(a.project, b.project));
}

/**
 * The packages the manifests at a sub-project's root declare, asked of every
 * registered package-manager format that can say (the registry's
 * `PackageManifestSpec.selfName` / `localPackages`): core reads the file, the
 * plugin reads the format. The first format whose manifest names one gives
 * `packageName`; each other ecosystem's name follows, then the packages a
 * manifest maps to a directory of the repository (rooted inside it only).
 */
async function declaredPackages(
  root: string,
  project: SubProject,
): Promise<{
  names: Array<{ name: string; ecosystem: PackageEcosystem }>;
  local: Array<{ name: string; ecosystem: PackageEcosystem; root: string }>;
  required: Array<{ name: string; ecosystem: PackageEcosystem }>;
}> {
  const out: Array<{ name: string; ecosystem: PackageEcosystem }> = [];
  const required: Array<{ name: string; ecosystem: PackageEcosystem }> = [];
  const local: Array<{ name: string; ecosystem: PackageEcosystem; root: string }> = [];
  const dir = join(root, project.root);
  let entries: string[] | null = null;
  for (const manager of PACKAGE_MANAGERS) {
    let named = out.some((p) => p.ecosystem === manager.ecosystem);
    for (const spec of manager.manifests) {
      if (!spec.selfName && !spec.localPackages && !spec.requiredPackages) continue;
      if (spec.glob) {
        // A format spread over many files names its package in the ONE file at the project's root that names one.
        if (!spec.selfName || named) continue;
        entries ??= await readdir(dir).catch(() => []);
        const names = new Set<string>();
        for (const file of entries.filter((e) => spec.files.some((f) => basenameGlob(f).test(e)))) {
          const text = await readTextFile(join(dir, file)).catch(() => null);
          const name = text === null ? null : await spec.selfName(text, selfNameContext(root, project.root, file));
          if (name) names.add(name);
        }
        if (names.size === 1) {
          out.push({ name: [...names][0]!, ecosystem: manager.ecosystem });
          named = true;
        }
        continue;
      }
      for (const file of spec.files) {
        let text: string;
        try {
          text = await readTextFile(join(root, project.root, file));
        } catch {
          continue;
        }
        const name = named || !spec.selfName ? null : await spec.selfName(text, selfNameContext(root, project.root, file));
        if (name) {
          out.push({ name, ecosystem: manager.ecosystem });
          named = true;
        }
        const own = out.find((p) => p.ecosystem === manager.ecosystem)?.name;
        const separator = manager.prefixMatch?.separator;
        if (own && separator !== undefined && spec.requiredPackages) {
          for (const name of spec.requiredPackages(text)) {
            if (name.startsWith(own + separator) && !required.some((r) => r.name === name && r.ecosystem === manager.ecosystem)) required.push({ name, ecosystem: manager.ecosystem });
          }
        }
        for (const pkg of spec.localPackages?.(text) ?? []) {
          const dir = directoryAt(posix.join(project.root.replace(/\\/g, "/"), posix.dirname(file)), pkg.path);
          if (dir === ".." || dir.startsWith("../") || posix.isAbsolute(dir)) continue;
          local.push({ name: pkg.name, ecosystem: manager.ecosystem, root: dir });
        }
      }
    }
  }
  return { names: out, local, required };
}

/** The file-name part of a `**\/*.csproj`-style pattern as a regex over a directory entry. */
function basenameGlob(pattern: string): RegExp {
  const base = pattern.slice(pattern.lastIndexOf("/") + 1);
  const body = base.replace(/[.+^$(){}|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]");
  return new RegExp("^" + body + "$", "i");
}

/** What a manifest's own-name reader may look at around it: its directory, and the directories above up to the analysis root. */
function selfNameContext(root: string, projectRoot: string, file: string): SelfNameContext {
  const dir = posix.dirname(posix.join(projectRoot.replace(/\\/g, "/"), file));
  const rel = dir === "." ? "" : dir;
  const read = (path: string) => readTextFile(join(root, path)).catch(() => null);
  return {
    fileName: posix.basename(file),
    dirName: rel ? posix.basename(rel) : null,
    readSibling: (name) => read(posix.join(rel, name)),
    readAncestors: async (name) => {
      const out: string[] = [];
      for (let d = rel; d; ) {
        d = posix.dirname(d) === "." ? "" : posix.dirname(d);
        const text = await read(posix.join(d, name));
        if (text !== null) out.push(text);
      }
      return out;
    },
  };
}

/** The most specific kind among several markers in one directory, by the plugins' marker priorities. */
function pickPrimaryKind(kinds: Set<SubProjectKind>): SubProjectKind {
  for (const k of PROJECT_KIND_PRIORITY) if (kinds.has(k)) return k;
  return "root";
}

/**
 * A sub-project id from its relative path: separators and odd characters
 * become dashes; the empty path is `root`.
 */
function slugify(p: string): string {
  const slug = p
    .replace(/\\/g, "/")
    .replace(/[^A-Za-z0-9/_-]/g, "-")
    .replace(/\/+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return slug || "root";
}

/**
 * Return the id of the innermost sub-project whose root is an ancestor of
 * `filePath`. Falls back to "root" if no project encloses the file.
 */
export function assignProjectId(
  filePath: string,
  subProjects: SubProject[],
): string {
  const normalized = filePath.replace(/\\/g, "/");
  let best: SubProject | null = null;
  for (const sp of subProjects) {
    if (sp.root === "") continue;
    const prefix = sp.root.endsWith("/") ? sp.root : sp.root + "/";
    if (normalized === sp.root || normalized.startsWith(prefix)) {
      if (!best || sp.root.length > best.root.length) best = sp;
    }
  }
  return best ? best.id : "root";
}
