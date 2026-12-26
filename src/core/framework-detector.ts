import { readTextFile } from "./read-text-file.js";
import { byOrdinal } from "./ordinal.js";
import { existsSync } from "fs";
import { resolve, join } from "path";
import { glob, type GlobOptions } from "./glob.js";
import { loadIgnorePatterns, isIgnored, ignoredDirectories } from "./clarifydoc-ignore.js";
import type { FrameworkDetection } from "../types/analysis.js";
import type { ProjectInfo } from "../types/plugin.js";
import { FRAMEWORK_RULES, FRAMEWORK_MARKER_CANDIDATES, PACKAGE_MANAGERS } from "../extractors/registry.js";
import { parseJson } from "./cut-text.js";

/**
 * Framework detection over project/sub-project manifests. The rules themselves
 * live with the language plugins (`plugins/<lang>/frameworks.ts`, aggregated by
 * the registry into `FRAMEWORK_RULES`) — this module only gathers the
 * `ProjectInfo` evidence and runs the rules, so core knows no framework names.
 */

/** Gather project info from manifest files */
export async function gatherProjectInfo(
  projectRoot: string,
  scanRoot: string = projectRoot,
): Promise<ProjectInfo> {
  const root = resolve(projectRoot);

  // Framework detection must see the same project the scan does: a directory
  // excluded by `.clarifydoc/ignore` (or `.clarifydocignore`) should not be
  // reporting frameworks either. A Delphi repo vendors its component libraries
  // into the tree, and their demos drag in whole stacks the project never uses
  // — FireMonkey, Lazarus and Qt were all reported from vendored samples.
  const ignorePatterns = loadIgnorePatterns(root, scanRoot);
  const prune = ignoredDirectories(root, ignorePatterns);
  const globFiles = async (
    patterns: string | string[],
    options: GlobOptions,
  ): Promise<string[]> => {
    const found = await glob(patterns, { prune, ...options });
    if (ignorePatterns.length === 0) return found;
    return found.filter((rel) => !isIgnored(join(root, rel), root, ignorePatterns));
  };

  // Read package.json
  let packageJson: Record<string, unknown> | null = null;
  try {
    const raw = await readTextFile(join(root, "package.json"));
    packageJson = parseJson(raw) as typeof packageJson;
  } catch {
    // No package.json
  }

  // Find .csproj files
  const csprojFiles = await globFiles("**/*.csproj", {
    cwd: root,
    ignore: ["**/node_modules/**", "**/bin/**", "**/obj/**"],
    absolute: false,
    deep: 3,
  });

  // Concatenate .csproj contents for PackageReference scanning.
  let csprojText = "";
  for (const f of csprojFiles.slice(0, 20)) {
    try {
      csprojText += "\n" + (await readTextFile(join(root, f)));
    } catch {
      // Skip unreadable file
    }
  }

  // Read Python manifest (pyproject.toml as JSON-compatible or requirements.txt)
  let pythonManifest: Record<string, unknown> | null = null;
  try {
    const reqRaw = await readTextFile(join(root, "requirements.txt"));
    pythonManifest = {
      dependencies: reqRaw
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith("#")),
    };
  } catch {
    // Try pyproject.toml (basic parse)
    try {
      const raw = await readTextFile(join(root, "pyproject.toml"));
      // The owning plugin's manifest parser reads every layout — PEP 621
      // `[project] dependencies = [...]`, optional-dependencies, Poetry tables —
      // where a section-header scan here missed `[project]` (a real Django app
      // was not detected as Django) and took Poetry's version strings for names.
      const spec = PACKAGE_MANAGERS.flatMap((pm) => pm.manifests).find((m) => m.files.includes("pyproject.toml"));
      const declared = spec
        ? await spec.parse(raw, { declaredIn: "pyproject.toml", path: "pyproject.toml", readSibling: async () => null })
        : [];
      const deps = declared.map((d) => d.name);
      if (deps.length > 0) {
        pythonManifest = { dependencies: deps };
      }
    } catch {
      // No Python manifest
    }
  }

  // Read Gradle build file
  let gradleFile: string | null = null;
  for (const name of ["build.gradle.kts", "build.gradle"]) {
    try {
      gradleFile = await readTextFile(join(root, name));
      break;
    } catch {
      // Try next
    }
  }

  // Read Maven pom.xml
  let pomXml: string | null = null;
  try {
    pomXml = await readTextFile(join(root, "pom.xml"));
  } catch {
    // No pom.xml
  }

  // Get file extensions
  const fileExtensions = new Set<string>();
  const sampleFiles = await globFiles("**/*.*", {
    cwd: root,
    ignore: [
      "**/node_modules/**",
      "**/dist/**",
      "**/.git/**",
      "**/bin/**",
      "**/obj/**",
    ],
    absolute: false,
    deep: 3,
  });
  for (const f of sampleFiles) {
    const dot = f.lastIndexOf(".");
    if (dot >= 0) fileExtensions.add(f.slice(dot));
  }

  // Find .dproj files (Delphi)
  const dprojFiles = await globFiles("**/*.dproj", {
    cwd: root,
    ignore: ["**/node_modules/**", "**/bin/**", "**/obj/**"],
    absolute: false,
    deep: 3,
  });

  // Find .lpi files (Lazarus)
  const lpiFiles = await globFiles("**/*.lpi", {
    cwd: root,
    ignore: ["**/node_modules/**", "**/bin/**", "**/obj/**"],
    absolute: false,
    deep: 3,
  });

  // Scan a few Pascal source files for uses clauses (for framework detection)
  const delphiUses: string[] = [];
  const pasFiles = await globFiles("**/*.{pas,dpr,lpr}", {
    cwd: root,
    ignore: ["**/node_modules/**", "**/bin/**", "**/obj/**", "**/__history/**"],
    absolute: false,
    deep: 3,
  });
  // Delphi apps declare their whole stack in uses clauses, and the units that
  // identify it (FIBPlus, DevExpress, Indy) appear in the forms that use them,
  // not necessarily in the first few files alphabetically. Ten files is far too
  // small a sample on a several-thousand-unit project — the detector reported
  // frameworks picked up from whichever files happened to sort first. These are
  // small text files and this is a one-off pre-pass, so a much wider sample is
  // still cheap.
  for (const pf of pasFiles.slice(0, 200)) {
    try {
      const content = await readTextFile(join(root, pf));
      // Simple regex to extract unit names from uses clauses
      const usesMatches = content.matchAll(/\buses\b\s+([\s\S]*?);/gi);
      for (const m of usesMatches) {
        const units = m[1].split(",").map((u) => u.trim().replace(/\s+/g, ""));
        delphiUses.push(...units.filter((u) => u.length > 0));
      }
    } catch {
      // Skip unreadable files
    }
  }

  // Read go.mod, Cargo.toml, composer.json, Gemfile — for cross-language ORM detection.
  let goMod: string | null = null;
  try { goMod = await readTextFile(join(root, "go.mod")); } catch { /* no go.mod */ }

  let cargoToml: string | null = null;
  try { cargoToml = await readTextFile(join(root, "Cargo.toml")); } catch { /* no Cargo.toml */ }

  let composerJson: string | null = null;
  try { composerJson = await readTextFile(join(root, "composer.json")); } catch { /* no composer.json */ }

  let gemfile: string | null = null;
  try { gemfile = await readTextFile(join(root, "Gemfile")); } catch { /* no Gemfile */ }

  let pubspecYaml: string | null = null;
  try { pubspecYaml = await readTextFile(join(root, "pubspec.yaml")); } catch { /* no pubspec.yaml */ }

  let packageSwift: string | null = null;
  try { packageSwift = await readTextFile(join(root, "Package.swift")); } catch { /* no Package.swift */ }

  let cljProject: string | null = null;
  for (const name of ["project.clj", "deps.edn"]) {
    try { cljProject = await readTextFile(join(root, name)); break; } catch { /* try next */ }
  }

  let cmakeLists: string | null = null;
  try { cmakeLists = await readTextFile(join(root, "CMakeLists.txt")); } catch { /* no CMakeLists.txt */ }

  // Find .sql / .ddl files for raw-SQL framework detection
  const sqlFiles = await globFiles("**/*.{sql,ddl,dml,psql,tsql,plsql,mysql}", {
    cwd: root,
    ignore: ["**/node_modules/**", "**/dist/**", "**/.git/**", "**/bin/**", "**/obj/**"],
    absolute: false,
    deep: 5,
  });

  // JSP views + Spring Web Flow definitions (Java web monoliths nest these
  // deep under src/main/webapp/, hence the higher depth).
  const jspFiles = await globFiles("**/*.jsp", {
    cwd: root,
    ignore: ["**/node_modules/**", "**/target/**", "**/.git/**"],
    absolute: false,
    deep: 8,
  });
  const webflowFiles = await globFiles(["**/*webflow*.xml", "**/WEB-INF/flows/**/*.xml"], {
    cwd: root,
    ignore: ["**/node_modules/**", "**/target/**", "**/.git/**"],
    absolute: false,
    deep: 9,
  });

  // Framework marker files no manifest records (vendored frameworks) —
  // candidate paths are plugin-contributed via `meta.markerCandidates`.
  const markerFiles = FRAMEWORK_MARKER_CANDIDATES.filter(
    (rel) =>
      existsSync(join(root, ...rel.split("/"))) &&
      !isIgnored(join(root, ...rel.split("/")), root, ignorePatterns),
  );

  return {
    root,
    packageJson,
    csprojFiles,
    csprojText,
    pythonManifest,
    gradleFile,
    pomXml,
    fileExtensions,
    dprojFiles,
    lpiFiles,
    delphiUses,
    goMod,
    cargoToml,
    composerJson,
    gemfile,
    pubspecYaml,
    packageSwift,
    cljProject,
    sqlFiles,
    jspFiles,
    webflowFiles,
    cmakeLists,
    markerFiles,
  };
}

/**
 * Detect frameworks used in the project. Runs every plugin-contributed rule
 * against the gathered info; results are sorted by id so the output is
 * independent of plugin registration order.
 */
export function detectFrameworks(
  projectInfo: ProjectInfo,
): FrameworkDetection[] {
  const results: FrameworkDetection[] = [];

  for (const rule of FRAMEWORK_RULES) {
    if (rule.check(projectInfo)) {
      results.push({
        id: rule.id,
        name: rule.name,
        confidence: "high",
        detectedVia: rule.detectedVia,
      });
    }
  }

  return results.sort((a, b) => byOrdinal(a.id, b.id));
}

/**
 * Result of `detectFrameworksMultiRoot`: the merged list, and which root each
 * detection came from.
 */
export interface MultiRootFrameworks {
  /** De-duped union across the analyzed root and every sub-project root. */
  merged: FrameworkDetection[];
  /** Per-root detections, keyed by the (relative) root string passed in (`""` = analyzed root). */
  byRoot: Map<string, FrameworkDetection[]>;
}

/** Sub-project roots read at once by `detectFrameworksAcrossRoots`. */
const ROOT_READ_BATCH = 32;

/**
 * Detect frameworks at the analyzed root AND at each sub-project root, merging
 * the results. Build manifests (`package.json`, `Gemfile`, `*.csproj`, …) are
 * frequently nested — a `/spa` Vue app beside a `/server` Rails app under one
 * repo, or a wrapper dir whose real app lives a level down — so a root-only scan
 * (which reads `package.json`/`Gemfile`/`go.mod`/… at exactly the root) sees
 * none of them and the project looks frameworkless. Gathering per sub-project
 * root closes that gap. Detections are de-duped by framework id, first root wins
 * (for the detectedVia evidence); the merged list is sorted by id.
 *
 * `subRoots` are relative to `projectRoot` (the same strings carried on
 * `SubProject.root`); `""` denotes the analyzed root and is always included.
 */
export async function detectFrameworksAcrossRoots(
  projectRoot: string,
  subRoots: readonly string[],
): Promise<MultiRootFrameworks> {
  const roots = ["", ...subRoots].filter((r, i, a) => a.indexOf(r) === i);
  const byRoot = new Map<string, FrameworkDetection[]>();
  const merged = new Map<string, FrameworkDetection>();
  // Roots are read in parallel batches (a repository with hundreds of sub-projects idled on one
  // read at a time) and judged in path order, so "first root wins" is unchanged.
  for (let i = 0; i < roots.length; i += ROOT_READ_BATCH) {
    const batch = roots.slice(i, i + ROOT_READ_BATCH);
    const infos = await Promise.all(batch.map((rel) => gatherProjectInfo(rel ? resolve(projectRoot, rel) : projectRoot, projectRoot)));
    batch.forEach((rel, k) => {
      const fws = detectFrameworks(infos[k]);
      byRoot.set(rel, fws);
      for (const f of fws) if (!merged.has(f.id)) merged.set(f.id, f);
    });
  }
  return {
    merged: [...merged.values()].sort((a, b) => byOrdinal(a.id, b.id)),
    byRoot,
  };
}
