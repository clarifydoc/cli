import { basename, dirname, join, resolve } from "path";
import { existsSync } from "fs";

// Where a project and its analysis are: no tool, no extractor — the `hook` command reads this on every agent action
// (`core/cli-startup.test.ts` keeps it that way). `mcp/server.ts` re-exports it.

/**
 * Markers that identify a project root when a client launches the server with
 * nothing but a working directory.
 */
const ROOT_MARKERS = [
  ".git",
  ".clarifydoc",
  "package.json",
  "go.mod",
  "Cargo.toml",
  "pom.xml",
  "build.gradle",
  "requirements.txt",
  "pyproject.toml",
  "composer.json",
  "Gemfile",
];

/**
 * The project root to serve when the client passed no path: the nearest
 * ancestor of `startDir` that looks like a project.
 *
 * Agents launch a stdio server with their workspace as the working directory,
 * but not always — a subdirectory is common, and analyzing that would map a
 * fraction of the project. Walking up to a marker makes an argument-free
 * config ("command": "clarifydoc-mcp") do the right thing from anywhere inside
 * the project. Falls back to `startDir` when nothing matches.
 */
export function findProjectRoot(startDir: string): string {
  return locateProjectRoot(startDir).root;
}

/** `findProjectRoot`, also saying whether a marker was found or `root` is the fallback. */
export function locateProjectRoot(startDir: string): { root: string; marked: boolean } {
  let dir = resolve(startDir);
  for (;;) {
    if (ROOT_MARKERS.some((marker) => existsSync(join(dir, marker)))) return { root: dir, marked: true };
    const parent = dirname(dir);
    if (parent === dir) return { root: resolve(startDir), marked: false };
    dir = parent;
  }
}

/** Where an analysis for `projectRoot` lives, given a base output dir. */
export function defaultAnalysisDir(projectRoot: string, outputBase = ".clarifydoc"): string {
  const root = resolve(projectRoot);
  return resolve(root, outputBase, basename(root));
}
