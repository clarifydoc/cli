import { readFile } from "fs/promises";
import { resolve } from "path";
import { byOrdinal } from "./ordinal.js";
import type { CoChangePair, FileChurnInfo, FileComplexityInfo, HotspotInfo } from "../types/analysis.js";
import { PARTIAL_CLONE_ADVICE, execGit } from "./git-safe.js";
import { getLanguageForFile } from "../parsers/language-map.js";
import { isTestFile } from "./test-file-detector.js";
import { isProsePath } from "./run-fingerprint.js";

/**
 * Git-history signals: per-file churn (commits, line deltas, recency, authors)
 * from ONE `git log --numstat` pass over a bounded window, and churn ×
 * complexity hotspots derived from it.
 *
 * Design constraints:
 *  - Graceful everywhere: not a repo, git missing, a shallow clone with no
 *    commit past its cut (`--depth 1`), or a timeout all yield a `skipped`
 *    result — never an analysis failure.
 *  - A deeper shallow clone is read for the history it has. Its cut commits
 *    (`.git/shallow`) have no parent, so their diff is the whole tree: they
 *    count as no commit of any file, no co-change and no author's.
 *  - Renames are followed: walking newest-first, a commit that renames
 *    `old` to `new` makes every older mention of `old` count for `new`.
 *  - The window ends at HEAD's commit date, not today: an old checkout
 *    still has its history.
 *  - Authors are mailmap-aware (`%aN`): one identity per resolved name, and
 *    identities sharing an email are one author (union-find). Bots
 *    (`isBotIdentity`) count as commits and churn but are no author, owner,
 *    bus-factor holder or reviewer.
 *  - numstat paths are REPO-root-relative; when the analyzed root sits below
 *    the repo root (`--show-prefix` non-empty) the prefix is stripped so
 *    paths line up with the analysis' project-relative files[].
 *  - Only files still present in files[] are kept (case-insensitive fallback
 *    for corpora whose casing drifts between git and disk — classic Delphi).
 */

export interface GitHistoryOptions {
  /** git binary; defaults to $CLARIFYDOC_GIT then "git". */
  gitBin?: string;
  /** History window in months (default 24). */
  months?: number;
  /** Commit cap inside the window (default 10 000). */
  maxCommits?: number;
  /** Hard timeout per git invocation (default 30 s). */
  timeoutMs?: number;
}

/**
 * Per-file churn over the history window, or the reason history was skipped
 * (not a repository, a shallow clone with nothing past its cut, git failure). A skip is never an error:
 * the analysis simply goes without churn and hotspots.
 */
export type GitHistoryResult =
  | { churn: FileChurnInfo[]; commitCount: number; coChange: CoChangePair[] }
  | { skipped: string; /** The clone was made without the objects the history needs. */ partialClone?: true };

/** Commits touching more analyzed files than this are not co-change evidence. */
const MEGA_COMMIT = 20;
const CO_CHANGE_MIN_COUNT = 3;
const CO_CHANGE_MIN_SCORE = 0.3;
const CO_CHANGE_CAP = 500;

const TOP_AUTHORS = 3;

/** Names of automation that commits: never an owner, reviewer or contributor. */
const BOT_NAMES = new Set(["dependabot", "renovate", "renovate-bot", "github-actions", "web-flow", "gitlab-bot"]);
const BOT_EMAIL = /\[bot\]@users\.noreply\.github\.com$/i;

/** An identity that is automation: a `[bot]` name or noreply address, or a well-known name. */
export function isBotIdentity(name: string, email: string): boolean {
  const n = name.trim().toLowerCase();
  const e = email.trim().toLowerCase();
  return n.endsWith("[bot]") || BOT_EMAIL.test(e) || BOT_NAMES.has(n) || BOT_NAMES.has(e.split("@")[0] ?? "");
}

/**
 * Run one git command with a timeout and a large output buffer, never
 * rejecting: failures come back as `ok: false` with the stderr text.
 */
function runGit(root: string, args: string[], opts: { bin?: string; timeoutMs: number }): Promise<{ ok: boolean; out: string; err: string }> {
  return execGit(root, args, { ...opts, maxBuffer: 256 * 1024 * 1024 }).then(
    ({ stdout }) => ({ ok: true, out: stdout, err: "" }),
    (e: Error) => ({ ok: false, out: "", err: e.message }),
  );
}

/**
 * Collect per-file churn (commits, additions, deletions, top authors, last
 * touch) from `git log --numstat` over the last `months`.
 *
 * Paths from git are matched to `currentFiles` exactly, then
 * case-insensitively; history of files no longer present is dropped. Every git
 * call is bounded by `timeoutMs`.
 *
 * @param projectRoot - Directory inside the repository
 * @param currentFiles - Files in the analysis, as repo-relative posix paths
 * @param options - Window, commit cap, timeout and git binary
 * @returns Churn rows and the commit count, or a `skipped` reason
 */
export async function collectGitHistory(
  projectRoot: string,
  currentFiles: string[],
  options: GitHistoryOptions = {},
): Promise<GitHistoryResult> {
  const gitBin = options.gitBin;
  const months = options.months ?? 24;
  const maxCommits = options.maxCommits ?? 10_000;
  const timeoutMs = options.timeoutMs ?? 30_000;
  const g = (args: string[]) => runGit(projectRoot, args, { bin: gitBin, timeoutMs });

  const inside = await g(["rev-parse", "--is-inside-work-tree"]);
  if (!inside.ok || inside.out.trim() !== "true") return { skipped: "not a git repository" };
  // A shallow clone's cut commits (`.git/shallow`) show the whole tree as their diff: they are read past, never counted.
  const cut = new Set<string>();
  const shallow = await g(["rev-parse", "--is-shallow-repository"]);
  if (shallow.ok && shallow.out.trim() === "true") {
    const shallowFile = await g(["rev-parse", "--git-path", "shallow"]);
    let text: string | null = null;
    try {
      text = shallowFile.ok && shallowFile.out.trim() ? await readFile(resolve(projectRoot, shallowFile.out.trim()), "utf-8") : null;
    } catch {
      text = null;
    }
    for (const hash of (text ?? "").split(/\s+/)) if (/^[0-9a-f]{40,64}$/i.test(hash)) cut.add(hash.toLowerCase());
    if (cut.size === 0) return { skipped: "shallow clone (its cut commits could not be read)" };
  }
  const prefixRes = await g(["rev-parse", "--show-prefix"]);
  const prefix = prefixRes.ok ? prefixRes.out.trim().replace(/\\/g, "/") : "";

  const head = await g(["log", "-1", "--format=%cI"]);
  const headTime = head.ok && head.out.trim() ? Date.parse(head.out.trim()) : NaN;
  const since = new Date((Number.isFinite(headTime) ? headTime : Date.now()) - months * 30 * 86_400_000).toISOString().slice(0, 10);
  // \x01 record marker — never appears in author names or hashes.
  const log = await g([
    "log", "--numstat", "-M", `--max-count=${maxCommits}`, `--since=${since}`,
    "--pretty=format:%x01%H%x01%aN%x01%aI%x01%aE%x01%s", "--", ".",
  ]);
  if (!log.ok) {
    if (log.err.endsWith(PARTIAL_CLONE_ADVICE)) return { skipped: PARTIAL_CLONE_ADVICE, partialClone: true };
    return { skipped: `git log failed: ${log.err}` };
  }

  // Canonical path index over the current tree (exact, then case-insensitive).
  const canonical = new Map<string, string>();
  const lower = new Map<string, string>();
  for (const f of currentFiles) {
    const n = f.replace(/\\/g, "/");
    canonical.set(n, f);
    if (!lower.has(n.toLowerCase())) lower.set(n.toLowerCase(), f);
  }

  interface Acc {
    commits: number;
    additions: number;
    deletions: number;
    lastTouched: string;
    authors: Map<string, number>;
    /** Commits that fixed something (`isFixCommit`) in code, and the newest one's date. */
    fixes: number;
    lastFix?: string;
    /** The same fixes, each weighed by its age: half every FIX_HALF_LIFE_DAYS. */
    fixWeight: number;
  }
  const byFile = new Map<string, Acc>();
  /** Identity key (`n:<name>` / `e:<email>`) → the name it is shown by, and union-find parents joining a name to its email. */
  const names = new Map<string, string>();
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let r = x;
    while (parent.get(r) !== undefined && parent.get(r) !== r) r = parent.get(r)!;
    for (let c = x; c !== r; ) {
      const next = parent.get(c)!;
      parent.set(c, r);
      c = next;
    }
    return r;
  };
  const union = (a: string, b: string) => {
    if (!parent.has(a)) parent.set(a, a);
    if (!parent.has(b)) parent.set(b, b);
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(byOrdinal(ra, rb) <= 0 ? rb : ra, byOrdinal(ra, rb) <= 0 ? ra : rb);
  };
  /** Commits per name key, to pick the name a merged author is shown by. */
  const nameCommits = new Map<string, number>();
  let bot = false;
  /** Older path → the path it was renamed to (followed to the newest). */
  const renamedTo = new Map<string, string>();
  const follow = (p: string): string => {
    let cur = p;
    for (let i = 0; i < 50 && renamedTo.has(cur); i++) cur = renamedTo.get(cur)!;
    return cur;
  };
  const pairs = new Map<string, number>();
  let commitFiles: string[] = [];
  // A fix counts when the commit changed code: any path it touched (analysed or not), and the analysed files' tallies.
  let commitCode = false;
  let fixTallies: Array<{ file: string; acc: Acc }> = [];
  // Ages are measured from the newest commit in the window, so the same history always weighs the same.
  let newest: number | undefined;
  const flushCommit = () => {
    if (fix && commitCode) {
      const at = Date.parse(date);
      const weight = Number.isFinite(at) && newest !== undefined ? 0.5 ** ((newest - at) / 86_400_000 / FIX_HALF_LIFE_DAYS) : 1;
      for (const { file, acc } of fixTallies) {
        if (!isAnalyzedCode(file)) continue;
        acc.fixes++;
        acc.fixWeight += weight;
        acc.lastFix ??= date;
      }
    }
    commitCode = false;
    fixTallies = [];
    const unique = [...new Set(commitFiles)].sort(byOrdinal);
    commitFiles = [];
    if (unique.length < 2 || unique.length > MEGA_COMMIT) return;
    for (let i = 0; i < unique.length; i++) {
      for (let j = i + 1; j < unique.length; j++) {
        const key = `${unique[i]}\u0000${unique[j]}`;
        pairs.set(key, (pairs.get(key) ?? 0) + 1);
      }
    }
  };
  let commitCount = 0;
  let author = "";
  let date = "";
  let fix = false;
  // Dedup guard: numstat lists each path once per commit, but a merge commit
  // shown with default settings lists none — nothing to guard there.
  let atCut = false;
  for (const line of log.out.split("\n")) {
    if (line.startsWith("\x01")) {
      flushCommit();
      const parts = line.split("\x01");
      atCut = cut.has((parts[1] ?? "").toLowerCase());
      if (atCut) continue;
      // The mailmap-resolved name is the identity; the email only stands in
      // for a commit with no name.
      const name = parts[2] ?? "";
      const email = (parts[4] ?? "").trim().toLowerCase();
      bot = isBotIdentity(name, email);
      author = name.trim() ? `n:${name.trim().toLowerCase()}` : `e:${email}`;
      if (!bot) {
        if (!parent.has(author)) parent.set(author, author);
        if (email && author.startsWith("n:")) union(author, `e:${email}`);
        if (!names.has(author)) names.set(author, name || email);
        nameCommits.set(author, (nameCommits.get(author) ?? 0) + 1);
      }
      date = parts[3]?.trim() ?? "";
      // git log is newest-first: the first commit read is the one ages count from.
      if (newest === undefined && Number.isFinite(Date.parse(date))) newest = Date.parse(date);
      fix = isFixCommit(parts[5] ?? "");
      commitCount++;
      continue;
    }
    if (atCut) continue;
    const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line);
    if (!m) continue;
    let path = m[3]!;
    // C-style quoting for unusual characters — strip the quotes, keep the rest.
    if (path.startsWith('"') && path.endsWith('"')) path = path.slice(1, -1);
    // A rename: `src/{old => new}/x.ts` or `old.ts => new.ts`. This and every
    // older commit's mention of the old path count for the newest name.
    const renamed = renamePaths(path);
    if (renamed) {
      const [from, to] = renamed;
      path = follow(to);
      if (from !== path) renamedTo.set(from, path);
    } else {
      path = follow(path);
    }
    const inProject = !prefix || path.startsWith(prefix);
    const rel = prefix && inProject ? path.slice(prefix.length) : path;
    const file = inProject ? canonical.get(rel) ?? lower.get(rel.toLowerCase()) : undefined;
    // An analysed file has a language whatever its name (an extension-less script, by its `#!` line).
    if ((file || getLanguageForFile(path)) && isAnalyzedCode(path)) commitCode = true;
    if (!file) continue; // deleted since, or outside the analyzed set

    let acc = byFile.get(file);
    if (!acc) {
      byFile.set(file, (acc = { commits: 0, additions: 0, deletions: 0, lastTouched: date, authors: new Map(), fixes: 0, fixWeight: 0 }));
    }
    acc.commits++;
    if (fix) fixTallies.push({ file, acc });
    commitFiles.push(file);
    if (m[1] !== "-") acc.additions += Number(m[1]);
    if (m[2] !== "-") acc.deletions += Number(m[2]);
    // git log is newest-first, so the first sighting is the most recent touch.
    if (!bot) acc.authors.set(author, (acc.authors.get(author) ?? 0) + 1);
  }

  flushCommit();
  // The cut commits count for nothing: with nothing past them there is no history to read.
  if (cut.size > 0 && commitCount === 0) return { skipped: "shallow clone (no history past its cut commit; clone deeper or without --depth to enable)" };
  const churn: FileChurnInfo[] = [...byFile.entries()]
    .map(([file, acc]) => {
      // Identities sharing an email are one author, shown by the name with most commits (then the longer one).
      const merged = new Map<string, number>();
      for (const [id, n] of acc.authors) merged.set(find(id), (merged.get(find(id)) ?? 0) + n);
      const display = new Map<string, string>();
      const best = new Map<string, string>();
      for (const id of names.keys()) {
        const root = find(id);
        const cur = best.get(root);
        const better = !cur || (nameCommits.get(id) ?? 0) > (nameCommits.get(cur) ?? 0) || ((nameCommits.get(id) ?? 0) === (nameCommits.get(cur) ?? 0) && (names.get(id)!.length > names.get(cur)!.length || (names.get(id)!.length === names.get(cur)!.length && byOrdinal(names.get(id)!, names.get(cur)!) < 0)));
        if (better) best.set(root, id);
      }
      for (const [root, id] of best) display.set(root, names.get(id)!);
      const ranked = [...merged.entries()]
        .map(([id, n]) => [display.get(id) ?? id, n] as const)
        .sort((a, b) => b[1] - a[1] || byOrdinal(a[0], b[0]));
      const humanCommits = ranked.reduce((sum, [, n]) => sum + n, 0);
      let covered = 0;
      let busFactor = 0;
      for (const [, n] of ranked) {
        busFactor++;
        covered += n;
        if (covered * 2 > humanCommits) break;
      }
      return {
        file,
        commits: acc.commits,
        additions: acc.additions,
        deletions: acc.deletions,
        lastTouched: acc.lastTouched,
        authors: ranked.slice(0, TOP_AUTHORS).map(([name]) => name),
        authorCount: ranked.length,
        authorShares: ranked.slice(0, 5).map(([name, commits]) => ({ name, commits })),
        ...(busFactor ? { busFactor } : {}),
        ...(acc.fixes ? { fixes: acc.fixes, fixScore: Math.round(acc.fixWeight * 100) / 100, ...(acc.lastFix ? { lastFix: acc.lastFix } : {}) } : {}),
      };
    })
    .sort((a, b) => b.commits - a.commits || byOrdinal(a.file, b.file));

  const commitsOf = new Map(churn.map((c) => [c.file, c.commits]));
  const coChange: CoChangePair[] = [];
  for (const [key, count] of pairs) {
    if (count < CO_CHANGE_MIN_COUNT) continue;
    const [a, b] = key.split("\u0000") as [string, string];
    const score = count / Math.min(commitsOf.get(a) ?? count, commitsOf.get(b) ?? count);
    if (score < CO_CHANGE_MIN_SCORE) continue;
    coChange.push({ a, b, count, score: Math.round(Math.min(1, score) * 100) / 100 });
  }
  coChange.sort((x, y) => y.score - x.score || y.count - x.count || byOrdinal(x.a, y.a) || byOrdinal(x.b, y.b));

  return { churn, commitCount, coChange: coChange.slice(0, CO_CHANGE_CAP) };
}

/**
 * The two paths of a numstat rename entry: `src/{a => b}/x.ts` → `src/a/x.ts`,
 * `src/b/x.ts`; `old.ts => new.ts`; `{ => sub}/x.ts`. Null for a plain path.
 */
/** A fix older by this many days than the newest commit weighs half as much. */
const FIX_HALF_LIFE_DAYS = 180;

/**
 * A path a fix in code touched, once it is known to be source a plugin reads (by extension, by name, or an
 * analysed extension-less script read by its `#!` line): neither a test nor documentation.
 */
function isAnalyzedCode(file: string): boolean {
  return !isTestFile(file) && !isProsePath(file);
}

/**
 * A commit that fixed something, by its subject: a conventional `fix:` /
 * `fix(scope):` / `bugfix:` / `hotfix:`, a revert, "fix #12" / "fixes #12" /
 * "fixed #12", or a subject that starts with "Fix" — the defect history of
 * the files it touched.
 */
export function isFixCommit(subject: string): boolean {
  const s = subject.trim();
  return /^(?:fix|bugfix|hotfix)(?:\([^)]*\))?!?:/i.test(s) || /^revert\b/i.test(s) || /\bfix(?:e[sd])?\s+#\d+/i.test(s) || /^fix(?:e[sd])?\b/i.test(s);
}

export function renamePaths(entry: string): [string, string] | null {
  const brace = /^(.*)\{(.*) => (.*)\}(.*)$/.exec(entry);
  if (brace) {
    const [, pre, from, to, post] = brace;
    const join = (mid: string) => `${pre}${mid}${post}`.replace(/\/\//g, "/").replace(/^\//, "");
    return [join(from!), join(to!)];
  }
  const plain = /^(.*) => (.*)$/.exec(entry);
  return plain ? [plain[1]!, plain[2]!] : null;
}

/**
 * Hotspots = normalized commit count × normalized total complexity, over files
 * that have BOTH signals. Normalization is within the project, so the score
 * ranks files against each other rather than against an absolute scale.
 */
export function computeHotspots(
  churn: FileChurnInfo[],
  complexity: FileComplexityInfo[],
  top = 50,
): HotspotInfo[] {
  const cxByFile = new Map<string, number>();
  for (const c of complexity) {
    cxByFile.set(c.filePath.toLowerCase(), c.totalComplexity);
  }
  const matched = churn
    .map((ch) => ({ ch, cx: cxByFile.get(ch.file.toLowerCase()) ?? 0 }))
    .filter((m) => m.ch.commits > 0 && m.cx > 0);
  if (matched.length === 0) return [];
  const maxCommits = Math.max(...matched.map((m) => m.ch.commits));
  const maxCx = Math.max(...matched.map((m) => m.cx));
  return matched
    .map(({ ch, cx }) => ({
      file: ch.file,
      score: Math.round((ch.commits / maxCommits) * (cx / maxCx) * 1000) / 1000,
      commits: ch.commits,
      totalComplexity: cx,
    }))
    .filter((h) => h.score > 0)
    .sort((a, b) => b.score - a.score || byOrdinal(a.file, b.file))
    .slice(0, top);
}
