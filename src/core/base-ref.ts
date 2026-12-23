import { cp, mkdir, mkdtemp, readdir, rm } from "fs/promises";
import { existsSync, realpathSync } from "fs";
import { tmpdir } from "os";
import { basename, join, relative, resolve } from "path";
import { assertGitRef, execGit, gitEndOfOptions } from "./git-safe.js";
import { analyze } from "./analyzer.js";
import { getProjectTestDirectories, setProjectTestDirectories } from "./test-file-detector.js";

/**
 * The analysis of a project at another commit — the base of a change — for
 * `diff --base <ref>`: the commit checked out in a temporary detached
 * worktree, analyzed, and the worktree removed. The analysis is kept under
 * the head's analysis directory, `.base/<commit>/`, so a second diff against
 * the same base reuses it; seeded from the head's analysis when there is one,
 * so only the files that differ reparse. Nothing in the working tree, the
 * index or the branches is touched.
 */

const git = async (cwd: string, args: string[], checkout = false): Promise<string> => (await execGit(cwd, args, { checkout })).stdout.trim();

/**
 * The project at `ref` analyzed in a temporary worktree. The analysis sets the module's test folders to the base's
 * (and loading its summary does too); the reader's own summary is the one being served, so they are put back.
 */
export async function analysisAtRef(
  projectRoot: string,
  ref: string,
  opts: { headAnalysisDir?: string; cacheBase: string; log?: (line: string) => void },
): Promise<{ dir: string; commit: string; reused: boolean }> {
  const before = getProjectTestDirectories();
  try {
    return await analysisAtRefUnrestored(projectRoot, ref, opts);
  } finally {
    setProjectTestDirectories(before);
  }
}

async function analysisAtRefUnrestored(
  projectRoot: string,
  ref: string,
  opts: { headAnalysisDir?: string; cacheBase: string; log?: (line: string) => void },
): Promise<{ dir: string; commit: string; reused: boolean }> {
  assertGitRef(ref, "--base");
  const root = resolve(projectRoot);
  const repo = await git(root, ["rev-parse", "--show-toplevel"]).catch(() => {
    throw new Error(`${root} is not in a git repository: --base needs one`);
  });
  const commit = await git(root, ["rev-parse", "--verify", ...(await gitEndOfOptions()), `${ref}^{commit}`]).catch(() => {
    throw new Error(`No commit "${ref}" in ${repo}`);
  });
  const name = basename(root);
  const dir = join(resolve(opts.cacheBase), commit, name);
  if (existsSync(join(dir, "project-summary.json"))) return { dir, commit, reused: true };

  // The worktree's folders carry the repository's and the project's names: the analysis is filed under them.
  const scratch = await mkdtemp(join(tmpdir(), "clarifydoc-base-"));
  const wt = join(scratch, basename(repo));
  // Git answers with the real path (`/private/var/…` for `/var/…`): compare like with like.
  const rel = relative(realpathSync(repo), realpathSync(root));
  if (rel.startsWith("..")) throw new Error(`${root} is not inside ${repo}`);
  try {
    // The files are written by a second command that starts in the worktree: a config included for that folder
    // alone (`includeIf.gitdir`) names filters the repository's own folder does not show.
    await git(repo, ["worktree", "add", "--no-checkout", "--detach", "--force", wt, commit]);
    await git(wt, ["reset", "--hard", "--quiet"], true);
    const baseRoot = rel ? join(wt, rel) : wt;
    if (!existsSync(baseRoot)) throw new Error(`${rel || "the project"} does not exist at ${ref} (${commit.slice(0, 12)})`);
    if (opts.headAnalysisDir && existsSync(join(opts.headAnalysisDir, "manifest.json"))) {
      // Entry by entry, leaving out the cached bases themselves, which may sit inside it.
      const cache = resolve(opts.cacheBase);
      await mkdir(dir, { recursive: true });
      for (const entry of await readdir(opts.headAnalysisDir)) {
        const from = join(opts.headAnalysisDir, entry);
        if (resolve(from) === cache) continue;
        await cp(from, join(dir, entry), { recursive: true });
      }
    }
    opts.log?.(`analyzing ${ref} (${commit.slice(0, 12)}) in a temporary worktree`);
    // Its progress is nobody's result: a caller that prints JSON has stdout to itself.
    await analyze({ projectRoot: baseRoot, outputDir: dir, incremental: true, lsp: false, gitHistory: false, onProgress: () => {} });
    return { dir, commit, reused: false };
  } catch (err) {
    await rm(dir, { recursive: true, force: true });
    throw err;
  } finally {
    await git(repo, ["worktree", "remove", "--force", wt]).catch(() => undefined);
    await rm(scratch, { recursive: true, force: true });
    await git(repo, ["worktree", "prune"]).catch(() => undefined);
  }
}
