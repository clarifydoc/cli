import { existsSync, readFileSync } from "fs";
import { join } from "path";
import { isIgnored, parseIgnorePattern } from "./clarifydoc-ignore.js";
import { escapeRegex } from "../extractors/plugins/shared/path-utils.js";

/** One CODEOWNERS line: a gitignore-style pattern and who owns what it matches. */
export interface CodeOwnersRule {
  pattern: string;
  owners: string[];
}

/** Where GitHub, GitLab and Bitbucket look for the file, in their order. */
const LOCATIONS = [".github/CODEOWNERS", "CODEOWNERS", "docs/CODEOWNERS", ".gitlab/CODEOWNERS", ".bitbucket/CODEOWNERS"];

/**
 * The CODEOWNERS rules at a project root — the first file of the usual
 * locations — or null. A rule with no owners stays: it un-owns what it
 * matches. GitLab `[Section]` headers are skipped; their rules still count.
 */
export function loadCodeOwners(root: string): { file: string; rules: CodeOwnersRule[] } | null {
  for (const file of LOCATIONS) {
    const path = join(root, file);
    if (!existsSync(path)) continue;
    let text: string;
    try {
      text = readFileSync(path, "utf8");
    } catch {
      continue;
    }
    const rules: CodeOwnersRule[] = [];
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.replace(/(^|\s)#.*$/, "").trim();
      if (!line || /^\^?\[[^\]]*\]/.test(line)) continue;
      const [pattern, ...owners] = line.split(/\s+/);
      if (pattern) rules.push({ pattern, owners: owners.filter((o) => /^@|@/.test(o)) });
    }
    return { file, rules };
  }
  return null;
}

/** One path segment against one glob segment (`*` and `?` stay inside a segment). */
function segmentMatches(glob: string, segment: string): boolean {
  if (!/[*?]/.test(glob)) return glob === segment;
  const re = glob.split(/([*?])/).map((p) => (p === "*" ? "[^/]*" : p === "?" ? "[^/]" : escapeRegex(p))).join("");
  return new RegExp(`^${re}$`).test(segment);
}

/** Glob segments against directory segments, `**` standing for any number of them; the whole directory must match. */
function dirMatches(globs: readonly string[], g: number, dirs: readonly string[], d: number): boolean {
  if (g === globs.length) return d === dirs.length;
  if (globs[g] === "**") {
    for (let skip = d; skip <= dirs.length; skip++) if (dirMatches(globs, g + 1, dirs, skip)) return true;
    return false;
  }
  return d < dirs.length && segmentMatches(globs[g]!, dirs[d]!) && dirMatches(globs, g + 1, dirs, d + 1);
}

/**
 * A pattern whose last segment is exactly `*` (`docs/*`, `/garage/*`, `**` + `/pitch/*`) owns the direct children of
 * the directories its front names, and only those: gitignore would also match the directory `docs/a` and so
 * everything below it, a forge documents that it does not. A front ending in `**` (`docs/**` + `/*`) names every
 * depth. Any other wildcard (`windows*`, `*.ts`) keeps gitignore semantics: a directory it matches owns its subtree.
 * Null when the rule is not that shape, else whether the file is a direct child.
 */
function directChild(pattern: string, relPath: string): boolean | null {
  if (!pattern.endsWith("/*")) return null;
  const front = pattern.slice(0, -2).replace(/^\//, "");
  const globs = front === "" ? [] : front.split("/");
  const dirs = relPath.split("/").slice(0, -1);
  return dirMatches(globs, 0, dirs, 0);
}

/** The owners of a project-relative path: the LAST matching rule wins, as on every forge. */
export function ownersOf(rules: readonly CodeOwnersRule[], relPath: string): string[] {
  const root = "/__codeowners__";
  let owners: string[] = [];
  for (const rule of rules) {
    const direct = directChild(rule.pattern, relPath);
    if (direct !== null) {
      if (direct) owners = rule.owners;
      continue;
    }
    const p = parseIgnorePattern(rule.pattern === "*" ? "**" : rule.pattern, root);
    if (p && isIgnored(`${root}/${relPath}`, root, [{ ...p, negated: false }])) owners = rule.owners;
  }
  return owners;
}
