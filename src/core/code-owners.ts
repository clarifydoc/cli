import { existsSync, readFileSync } from "fs";
import { join } from "path";
import { isIgnored, parseIgnorePattern } from "./clarifydoc-ignore.js";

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

/**
 * A pattern whose last segment is a wildcard (`docs/*`, `/src/*.ts`) owns files at that depth only: gitignore
 * would also match the directory `docs/a` and so everything below it, a forge does not. A slash-less `*.js` and a
 * `**` ending still reach every depth.
 */
function ownsDirectChildrenOnly(pattern: string): boolean {
  if (pattern.endsWith("/")) return false;
  const slash = pattern.lastIndexOf("/");
  if (slash === -1) return false;
  const last = pattern.slice(slash + 1);
  return last !== "**" && /[*?]/.test(last);
}

/** The owners of a project-relative path: the LAST matching rule wins, as on every forge. */
export function ownersOf(rules: readonly CodeOwnersRule[], relPath: string): string[] {
  const root = "/__codeowners__";
  let owners: string[] = [];
  for (const rule of rules) {
    const p = parseIgnorePattern(rule.pattern === "*" ? "**" : rule.pattern, root);
    if (!p) continue;
    const patterns = [{ ...p, negated: false }];
    if (!isIgnored(`${root}/${relPath}`, root, patterns)) continue;
    if (ownsDirectChildrenOnly(rule.pattern)) {
      // Matched through a directory above the file, not the file itself: not this rule's.
      let slash = relPath.indexOf("/");
      let viaDirectory = false;
      while (slash !== -1 && !viaDirectory) {
        viaDirectory = isIgnored(`${root}/${relPath.slice(0, slash)}`, root, patterns);
        slash = relPath.indexOf("/", slash + 1);
      }
      if (viaDirectory) continue;
    }
    owners = rule.owners;
  }
  return owners;
}
