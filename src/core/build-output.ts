/**
 * The default ignore globs and the build-output folder rule, kept apart from file discovery so a reader that
 * only needs them (the nested ignore-file walk, reached by `hook`) loads no language registry.
 */
import { basename, dirname } from "path";
import { listEntries, perRunAnswer } from "../extractors/shared/dir-listings.js";

/** Files that make a directory a project its build tool builds. */
const PROJECT_MANIFEST = /^(?:package\.json|pom\.xml|build\.gradle(?:\.kts)?|settings\.gradle(?:\.kts)?|build\.sbt|CMakeLists\.txt|Makefile|Cargo\.toml|go\.mod|composer\.json|Gemfile|mix\.exs|pyproject\.toml|setup\.py|pubspec\.yaml|[^/]+\.(?:csproj|fsproj|vbproj|sln))$/i;

/** Whether `dir` holds a project manifest — read from the run's shared listings, and remembered for the run only. */
function holdsManifest(dir: string): boolean {
  return perRunAnswer(`holdsManifest\0${dir}`, () => {
    try {
      return listEntries(dir).some((e) => PROJECT_MANIFEST.test(e.name));
    } catch {
      return false;
    }
  });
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
  // Declaration files of every module kind: `.d.cts` types a `.cjs`, `.d.mts` an `.mjs`.
  "**/*.d.{ts,cts,mts}",
];
