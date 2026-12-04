import { readFileSync, existsSync } from "fs";
import { sep, posix, resolve, dirname } from "path";
import { trimTrailingSlashes } from "../extractors/plugins/shared/path-utils.js";
import { glob, type GlobOptions } from "./glob.js";
import { perRunAnswer, listEntries } from "../extractors/shared/dir-listings.js";
import { DEFAULT_IGNORE, buildOutput } from "./build-output.js";

/**
 * Full gitignore-semantics ignore-file support for ClarifyDoc.
 *
 * Ported from graphify-7 (detect.py:397-522). Implements:
 *   - .clarifydocignore at the project root and ancestor directories, and in the folders of the scan itself: a nested
 *     file applies to its own folder only, as `.gitignore` does, and a folder an outer file ignores is never entered
 *   - Walking up to the nearest project root (VCS dir or `.clarifydoc/`) as a ceiling
 *   - Last-match-wins semantics with `!` negation. Unlike git, a file CAN be
 *     re-included under an excluded parent (`src/**` then `!src/important.ts`):
 *     for a documentation tool that is the request people actually make.
 *   - Anchored patterns (`/foo`, `foo/bar`) vs unanchored (`foo`), decided when
 *     the pattern is parsed rather than while matching
 *   - Inline `#` comments, escape `\#` for literal hash
 *   - Trailing-space trimming unless escaped
 *
 * Hand-rolled fnmatch supports `*`, `**`, `?`, `[abc]` — the glob engine's
 * matcher is intentionally not used (avoids a fragile peer dep).
 */

/**
 * Directories that mark a project root, used as the ceiling when walking up for
 * ignore files. `.clarifydoc/` counts: it is where ClarifyDoc keeps the analysis
 * and the ignore file itself, so it identifies the project root even in a tree
 * with no VCS directory at all (a Delphi checkout exported from source control,
 * a vendored drop, a worktree). Without it the walk from a SUB-project root
 * stops immediately and the root's ignore file is never inherited.
 */
const ROOT_MARKERS = [".git", ".hg", ".svn", "_darcs", ".fossil", ".clarifydoc"] as const;
const IGNORE_FILENAME = ".clarifydocignore";
/**
 * Ignore file kept with the analysis instead of as a dotfile at the project
 * root: `<root>/.clarifydoc/ignore`. Same gitignore syntax, and its patterns
 * are relative to the PROJECT ROOT (not to `.clarifydoc/`), so
 * `/Library/mORMot-master/*` means what it reads as.
 */
const OUTPUT_DIR = ".clarifydoc";
const OUTPUT_IGNORE_FILENAME = "ignore";

/**
 * A parsed ignore line. Anchoring is decided HERE, when the pattern is read,
 * not rediscovered while matching: gitignore treats `foo/bar` as if it were
 * `/foo/bar`, but must NOT treat `foo` as `/foo`, and that distinction is
 * unrecoverable once the pattern has been reduced to a glob string.
 */
export interface IgnorePattern {
  /** Absolute path of the directory that contained the ignore file */
  anchor: string;
  /** Raw pattern as written (still carries leading `!` and `/`) */
  pattern: string;
  /** `!` prefix: a match re-includes instead of excluding. */
  negated: boolean;
  /**
   * True when the pattern is fixed to `anchor` — it starts with `/`, or it
   * carries a `/` anywhere but at the very end. An anchored pattern matches
   * the anchor-relative path or one of its leading directories, and nothing
   * else: no bare-name fallback, no interior segment.
   */
  anchored: boolean;
  /** Written with a trailing `/`, which marks a directory but does not anchor. */
  dirOnly: boolean;
  /** The glob itself: `!`, the anchoring `/` and any trailing `/` removed. */
  glob: string;
  /** Read from a folder inside the scan: it applies below `anchor` only, never to a path elsewhere in the scan. */
  scoped?: true;
}

/**
 * Read ignore files and return patterns in outer→inner order. Inner patterns
 * win on equal-match via last-match-wins traversal in isIgnored.
 *
 * Two locations, both gitignore syntax:
 *   - `.clarifydocignore` at the scan root and every directory up to the
 *     nearest project root (patterns relative to the file's own directory);
 *   - `.clarifydoc/ignore` in those same directories, kept alongside the
 *     analysis it affects (patterns relative to the directory that holds
 *     `.clarifydoc/`), read second within each directory so it has the
 *     final say.
 *
 * `scanRoot` is the directory the user asked to analyze when `root` is a
 * sub-root inside it; patterns that would ignore the scan root itself are
 * dropped (see below).
 */
export function loadIgnorePatterns(root: string, scanRoot: string = root): IgnorePattern[] {
  // Read once per analysis and root: every reader that walks the tree asks again, and each ask walked up to the
  // project root checking markers (about 600 `existsSync` calls from a tree with no VCS directory). The callers only read it.
  return perRunAnswer(`ignore\0${resolve(root)}\0${resolve(scanRoot)}`, () => readIgnorePatterns(root, scanRoot));
}

function readIgnorePatterns(root: string, scanRoot: string): IgnorePattern[] {
  const absRoot = resolve(root);
  const ceiling = findProjectRoot(absRoot) ?? absRoot;

  // Collect directories ceiling → root (outer first).
  const dirs: string[] = [];
  let current = absRoot;
  while (true) {
    dirs.push(current);
    if (current === ceiling) break;
    const parent = dirname(current);
    if (parent === current) break; // filesystem root
    current = parent;
  }
  dirs.reverse(); // ceiling first, scan root last

  const patterns: IgnorePattern[] = [];
  for (const dir of dirs) {
    const p = toPosix(dir);
    readInto(patterns, posix.join(p, IGNORE_FILENAME), dir);
    // Read second, so within one directory it wins on an equal match.
    readInto(patterns, posix.join(p, OUTPUT_DIR, OUTPUT_IGNORE_FILENAME), dir);
  }
  // The scan root is what was asked for. An inherited pattern that covers it —
  // a parent's `/checkouts/` while analyzing `checkouts/x` — would drop every
  // file and answer an empty project, so it does not apply; the ancestor's
  // patterns for paths below the scan root still do. A sub-root inside the
  // scan stays covered by what covers it (`/Library/*` for `Library/x`).
  const scanPosix = toPosix(resolve(scanRoot));
  const inherited = patterns.filter((pattern) =>
    pattern.negated || !coversSubtree(scanPosix, scanPosix, pattern));
  return inherited.concat(readNestedPatterns(absRoot, inherited));
}

/** Folders no nested ignore file is looked for in (the same ones every walk skips by name). */
const NESTED_SKIP = new Set([".git", ".hg", ".svn", "_darcs", ".fossil", "node_modules"]);

/** The folder names discovery's default ignores skip (`**\/dist/**`), lower-cased; `build` is decided per folder by `buildOutput`. */
function defaultIgnoredNames(): ReadonlySet<string> {
  return perRunAnswer("ignore-default-names", () => new Set(
    DEFAULT_IGNORE.flatMap((p) => {
      const m = /^\*\*\/([^*/]+)\/\*\*$/.exec(p);
      return m && m[1] !== "build" ? [m[1]!.toLowerCase()] : [];
    })));
}

/**
 * The patterns of every `.clarifydocignore` and `.clarifydoc/ignore` below `root`, outer folder first so an inner file
 * wins on an equal match. Folders discovery never enters (its default ignores, a build tool's `build/`) and a folder the
 * patterns read so far ignore (and no later `!` re-includes anything from) are not entered, so no file in them is read.
 * Each pattern is `scoped` to the folder of its file, and so is its effect on pruning: a nested `!` lifts the pruning
 * of the folders below its own folder only. Only a regular file counts, never a link that may point outside the scan.
 */
function readNestedPatterns(root: string, inherited: readonly IgnorePattern[]): IgnorePattern[] {
  const nested: IgnorePattern[] = [];
  const skipped = defaultIgnoredNames();
  const visit = (dir: string, pruned: ReturnType<typeof ignoredDirectories>): void => {
    let entries;
    try {
      entries = listEntries(dir);
    } catch {
      return;
    }
    if (dir !== root) {
      const before = nested.length;
      const p = toPosix(dir);
      if (entries.some((e) => e.name === IGNORE_FILENAME && e.isFile())) readInto(nested, posix.join(p, IGNORE_FILENAME), dir, true);
      if (entries.some((e) => e.name === OUTPUT_DIR && e.isDirectory())) readInto(nested, posix.join(p, OUTPUT_DIR, OUTPUT_IGNORE_FILENAME), dir, true);
      // This folder's patterns prune its own subtree only; siblings keep the pruning they had.
      if (nested.length > before) pruned = ignoredDirectories(root, [...inherited, ...ancestorPatterns(nested, p)]);
    }
    for (const e of entries) {
      // Linked folders are not followed: a link back up the tree would never end.
      if (!e.isDirectory() || NESTED_SKIP.has(e.name) || e.name === OUTPUT_DIR || skipped.has(e.name.toLowerCase())) continue;
      const sub = posix.join(toPosix(dir), e.name);
      if (pruned?.(sub) || buildOutput(root, sub)) continue;
      visit(sub, pruned);
    }
  };
  visit(root, ignoredDirectories(root, inherited));
  return nested;
}

/** The nested patterns whose folder is `dir` or one of its ancestors. */
function ancestorPatterns(nested: readonly IgnorePattern[], dir: string): IgnorePattern[] {
  return nested.filter((n) => relativeBelow(dir, toPosix(n.anchor)) !== null);
}

/** Append every pattern in `file` (if it exists), anchored at `anchor`. */
function readInto(out: IgnorePattern[], file: string, anchor: string, scoped = false): void {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, "utf-8").split(/\r?\n/)) {
    const cleaned = parseIgnoreLine(line);
    if (!cleaned) continue;
    const parsed = parseIgnorePattern(cleaned, anchor);
    if (parsed) out.push(scoped ? { ...parsed, scoped: true } : parsed);
  }
}

/**
 * Split a cleaned line into the record `isIgnored` matches with. Returns null
 * for a line that is nothing but `!` and slashes.
 */
export function parseIgnorePattern(cleaned: string, anchor: string): IgnorePattern | null {
  const negated = cleaned.startsWith("!");
  const body = negated ? cleaned.slice(1) : cleaned;
  const dirOnly = body.endsWith("/");
  // Trailing slashes go first: `Library/` names a directory at any depth, so
  // its one slash must not be mistaken for the interior slash that anchors.
  const trimmed = trimTrailingSlashes(body);
  const anchored = trimmed.includes("/");
  const glob = trimmed.replace(/^\/+/, "");
  if (!glob) return null;
  return { anchor, pattern: cleaned, negated, anchored, dirOnly, glob };
}

/**
 * Parse a single .clarifydocignore line per the gitignore spec.
 * Returns null for blank lines and full-line comments.
 */
export function parseIgnoreLine(raw: string): string | null {
  let line = raw.replace(/(?<![\r\n])[\r\n]+$/, "");
  line = line.replace(/^\s+/, "");
  if (!line || line.startsWith("#")) return null;
  // Strip inline comments: whitespace + `#` + rest, but only when # is unescaped
  line = line.replace(/\s+#+[^\\].*$/, "");
  // Unescape \# → literal #
  line = line.replace(/\\#/g, "#");
  // Remove unescaped trailing spaces
  line = line.replace(/(?<!\\) +$/, "");
  return line || null;
}

/**
 * Test whether an absolute path is ignored under the given patterns and root.
 * Implements last-match-wins: every pattern is checked in order; the final
 * matching pattern decides. `!` flips a previous match.
 */
export function isIgnored(
  absPath: string,
  root: string,
  patterns: readonly IgnorePattern[],
): boolean {
  if (patterns.length === 0) return false;

  const path = toPosix(absPath);
  const rootPosix = toPosix(resolve(root));

  let ignored = false;
  for (const pattern of patterns) {
    if (matches(path, rootPosix, pattern)) ignored = !pattern.negated;
  }
  return ignored;
}

/**
 * Whether a posix path is covered by one ignore pattern, honouring whether the
 * pattern is anchored to the directory of the ignore file that declared it.
 */
function matches(path: string, rootPosix: string, pattern: IgnorePattern): boolean {
  const anchorPosix = toPosix(pattern.anchor);
  if (pattern.scoped) rootPosix = anchorPosix;

  if (pattern.anchored) {
    const rel = relativeBelow(path, anchorPosix);
    return rel !== null && matchesAnchored(rel, pattern.glob);
  }

  // Unanchored: relative to the scan root first, and to the ignore file's own
  // directory as well when a sub-root scan inherited it from above.
  const rel = relativeBelow(path, rootPosix);
  if (rel !== null && matchesUnanchored(rel, pattern.glob)) return true;
  if (anchorPosix === rootPosix) return false;
  const relAnchor = relativeBelow(path, anchorPosix);
  return relAnchor !== null && matchesUnanchored(relAnchor, pattern.glob);
}

/**
 * Anchored: the whole relative path, or one of its leading directories — so
 * `/dist` covers `dist/a.js` but never `src/dist/a.js`.
 */
function matchesAnchored(rel: string, glob: string): boolean {
  // Every leading run of segments, shortest first, cut by position rather than split and rejoined.
  let end = rel.indexOf("/");
  while (end !== -1) {
    if (fnmatch(rel.slice(0, end), glob)) return true;
    end = rel.indexOf("/", end + 1);
  }
  return fnmatch(rel, glob);
}

/** Unanchored: any single segment, so the name may sit at any depth. */
function matchesUnanchored(rel: string, glob: string): boolean {
  if (fnmatch(rel, glob)) return true; // a `**` glob that spans separators
  return matchesSegment(rel, glob);
}

function matchesSegment(rel: string, glob: string): boolean {
  return rel.split("/").some((part) => fnmatch(part, glob));
}

/**
 * The directories a walk need not enter, as a predicate on absolute paths:
 * those a pattern ignores in a way every path below inherits — an anchored
 * pattern matching the directory or one of its parents, an unanchored one
 * matching one of its names — and that no later `!` pattern could re-include
 * anything from. `isIgnored` drops every file below such a directory anyway;
 * walking it first is pure cost, and one gitignored tree of cloned
 * repositories held 1.1M files. Undefined when no pattern can prune.
 */
export function ignoredDirectories(
  root: string,
  patterns: readonly IgnorePattern[],
): ((absDir: string) => boolean) | undefined {
  let lastNegated = -1;
  patterns.forEach((p, i) => { if (p.negated) lastNegated = i; });
  const final = patterns.slice(lastNegated + 1);
  if (final.length === 0) return undefined;
  const rootPosix = toPosix(resolve(root));
  // A walk asks about a directory after its parent, and `coversSubtree` is a test of every leading
  // run of the path: the answer for a directory is its parent's, or the one new run. Only where the
  // parent is neither the root nor a pattern's anchor (a path equal to a base has the empty
  // relative path, which the leading runs of its children do not repeat).
  const answers = new Map<string, boolean>();
  const bases = new Set<string>([rootPosix, ...final.map((p) => toPosix(p.anchor))]);
  return (absDir) => {
    const path = toPosix(absDir);
    const known = answers.get(path);
    if (known !== undefined) return known;
    const slash = path.lastIndexOf("/");
    const parent = slash > 0 && slash < path.length - 1 ? path.slice(0, slash) : null;
    const parentAnswer = parent !== null && !bases.has(parent) ? answers.get(parent) : undefined;
    let covered: boolean;
    if (parentAnswer === true) covered = true;
    else if (parentAnswer === false) covered = final.some((pattern) => coversNewRun(path, rootPosix, pattern));
    else covered = final.some((pattern) => coversSubtree(path, rootPosix, pattern));
    answers.set(path, covered);
    return covered;
  };
}

/**
 * `coversSubtree` for a path whose parent is not covered: only the run that ends at the path itself
 * (anchored) or its last segment (unanchored) is new.
 */
function coversNewRun(path: string, rootPosix: string, pattern: IgnorePattern): boolean {
  const anchorPosix = toPosix(pattern.anchor);
  if (pattern.scoped) rootPosix = anchorPosix;
  if (pattern.anchored) {
    const rel = relativeBelow(path, anchorPosix);
    return rel !== null && fnmatch(rel, pattern.glob);
  }
  const lastSegment = (rel: string): string => rel.slice(rel.lastIndexOf("/") + 1);
  const rel = relativeBelow(path, rootPosix);
  if (rel !== null && fnmatch(lastSegment(rel), pattern.glob)) return true;
  if (anchorPosix === rootPosix) return false;
  const relAnchor = relativeBelow(path, anchorPosix);
  return relAnchor !== null && fnmatch(lastSegment(relAnchor), pattern.glob);
}

/** `matches`, minus the whole-path `**` match a path below may not repeat. */
function coversSubtree(path: string, rootPosix: string, pattern: IgnorePattern): boolean {
  const anchorPosix = toPosix(pattern.anchor);
  if (pattern.scoped) rootPosix = anchorPosix;
  if (pattern.anchored) {
    const rel = relativeBelow(path, anchorPosix);
    return rel !== null && matchesAnchored(rel, pattern.glob);
  }
  const rel = relativeBelow(path, rootPosix);
  if (rel !== null && matchesSegment(rel, pattern.glob)) return true;
  if (anchorPosix === rootPosix) return false;
  const relAnchor = relativeBelow(path, anchorPosix);
  return relAnchor !== null && matchesSegment(relAnchor, pattern.glob);
}

/** Return path relative to base if path is at or below base; null otherwise. */
function relativeBelow(path: string, base: string): string | null {
  if (path === base) return "";
  if (path.startsWith(base + "/")) return path.slice(base.length + 1);
  return null;
}

/**
 * Walk up from `start` to the nearest directory holding a root marker (a
 * VCS directory such as `.git`, or `.clarifydoc`). Stops at the filesystem root or the user's
 * home directory, answering null, so a scan of a stray folder never inherits
 * an ignore file from `~`.
 */
function findProjectRoot(start: string): string | null {
  let current = resolve(start);
  const home = process.env.HOME ?? process.env.USERPROFILE ?? null;
  while (true) {
    for (const marker of ROOT_MARKERS) {
      if (existsSync(posix.join(toPosix(current), marker))) return current;
    }
    const parent = dirname(current);
    if (parent === current) return null;
    if (home && current === resolve(home)) return null;
    current = parent;
  }
}

/** Platform separators → `/`. */
function toPosix(p: string): string {
  return p.split(sep).join("/");
}

/**
 * Minimal fnmatch supporting `*`, `**`, `?`, `[...]`.
 *   `**`  → any number of path segments (including zero)
 *   `*`   → any chars except `/`
 *   `?`   → exactly one char (not `/`)
 *   `[abc]` / `[!abc]` → character class with optional negation
 *
 * Compiled regexes are cached per pattern so file-discovery's per-file ×
 * per-pattern × per-prefix loop doesn't recompile the same regex thousands
 * of times for a normal repo scan.
 */
const FNMATCH_CACHE = new Map<string, RegExp>();
/**
 * Test one path (or name) against a glob in the dialect documented above.
 *
 * @param name - The posix path or basename to test
 * @param pattern - The glob pattern; its compiled regex is cached
 * @returns Whether the whole of `name` matches
 */
export function fnmatch(name: string, pattern: string): boolean {
  let re = FNMATCH_CACHE.get(pattern);
  if (!re) {
    re = new RegExp("^" + globToRegex(pattern) + "$");
    FNMATCH_CACHE.set(pattern, re);
  }
  return re.test(name);
}

/**
 * Compile one glob (the dialect documented on `fnmatch`) to a regex source,
 * without the `^`/`$` anchors.
 */
function globToRegex(pattern: string): string {
  let re = "";
  let i = 0;
  while (i < pattern.length) {
    const ch = pattern[i]!;
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        i += 2;
        if (pattern[i] === "/") {
          // `**/` matches zero or more COMPLETE path segments. Compiling it to
          // `.*` (as this did) ignored the separator, so `a/**/b` matched
          // `a/xb` and `**/vendor/**` matched `myvendor/`: the glob silently
          // claimed files the author never named. That dialect is shared by
          // `.clarifydoc/ignore` and the config's layers/exempt/generated
          // globs, so an overmatch there excludes real code from the map.
          re += "(?:[^/]*/)*";
          i++;
        } else {
          // Trailing `/**`, or a `**` with no separator after it: anything,
          // separators included.
          re += ".*";
        }
      } else {
        re += "[^/]*";
        i++;
      }
    } else if (ch === "?") {
      re += "[^/]";
      i++;
    } else if (ch === "[") {
      const close = pattern.indexOf("]", i + 1);
      if (close === -1) {
        re += "\\[";
        i++;
      } else {
        let cls = pattern.slice(i + 1, close);
        if (cls.startsWith("!")) cls = "^" + cls.slice(1);
        re += "[" + cls.replace(/\\/g, "\\\\") + "]";
        i = close + 1;
      }
    } else if (/[.+^$()|{}\\]/.test(ch)) {
      re += "\\" + ch;
      i++;
    } else {
      re += ch;
      i++;
    }
  }
  return re;
}

/**
 * `glob` as the scan sees the tree: a directory `.clarifydocignore` / `.clarifydoc/ignore` covers is
 * never entered, and an ignored file a pattern still lists is dropped. Every reader that walks the
 * tree for its own files (deployment manifests, CI pipelines, config and package files, docs) goes
 * through it, so an ignored folder's compose file or manifest never becomes a container or a fact.
 * The ignore files are looked up from `options.cwd` up to its project root, as discovery does.
 */
export async function globUnignored(patterns: string | readonly string[], options: GlobOptions): Promise<string[]> {
  const root = resolve(options.cwd);
  const ignorePatterns = loadIgnorePatterns(root);
  if (ignorePatterns.length === 0) return glob(patterns, options);
  const pruneIgnored = ignoredDirectories(root, ignorePatterns);
  const own = options.prune;
  const prune = pruneIgnored && own ? (dir: string) => own(dir) || pruneIgnored(dir) : (pruneIgnored ?? own);
  const found = await glob(patterns, { ...options, ...(prune ? { prune } : {}) });
  return found.filter((f) => !isIgnored(options.absolute ? f : resolve(root, f), root, ignorePatterns));
}
