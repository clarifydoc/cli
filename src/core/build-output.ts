/**
 * The default ignore globs and the build-output folder rule, kept apart from file discovery so a reader that
 * only needs them (the nested ignore-file walk, reached by `hook`) loads no language registry.
 */
import { readdirSync } from "fs";
import { basename, dirname } from "path";

/** Files that make a directory a project its build tool builds. */
const PROJECT_MANIFEST = /^(?:package\.json|pom\.xml|build\.gradle(?:\.kts)?|settings\.gradle(?:\.kts)?|build\.sbt|CMakeLists\.txt|Makefile|Cargo\.toml|go\.mod|composer\.json|Gemfile|mix\.exs|pyproject\.toml|setup\.py|pubspec\.yaml|[^/]+\.(?:csproj|fsproj|vbproj|sln))$/i;

const manifestCache = new Map<string, boolean>();
function holdsManifest(dir: string): boolean {
  let hit = manifestCache.get(dir);
  if (hit === undefined) {
    try {
      hit = readdirSync(dir).some((name) => PROJECT_MANIFEST.test(name));
    } catch {
      hit = false;
    }
    manifestCache.set(dir, hit);
  }
  return hit;
}

/**
 * A `build/` directory a build tool writes: at the root, or beside the project's
 * manifest — unless it is a project itself (a NUKE / Cake build project with
 * its own `.csproj`). A `build` package deep in a source tree is source.
 */
export function buildOutput(root: string, dir: string): boolean {
  if (basename(dir).toLowerCase() !== "build") return false;
  if (holdsManifest(dir)) return false;
  const parent = dirname(dir);
  return parent === root || holdsManifest(parent);
}

export const DEFAULT_IGNORE = [
  "**/node_modules/**",
  // ClarifyDoc's own output, when it is written into the project.
  "**/.clarifydoc/**",
  "**/dist/**",
  "**/build/**",
  "**/out/**",
  "**/.git/**",
  "**/bin/**",
  "**/obj/**",
  "**/__pycache__/**",
  "**/.venv/**",
  "**/venv/**",
  // Installed Python packages under a virtualenv of any other name (`env/`,
  // conda envs) — the node_modules of Python.
  "**/site-packages/**",
  "**/bower_components/**",
  "**/vendor/**",
  "**/target/**",
  "**/Pods/**",
  "**/*.min.js",
  "**/*.bundle.js",
  "**/*.d.ts",
];
