import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { execFileSync } from "child_process";
import { appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { readSourceRevision, listGitFiles } from "./source-revision.js";
import { runFingerprint } from "./run-fingerprint.js";
import { assertGitRef, endOfOptionsFor, gitOnWindowsPath, LOCAL_GIT_VARIABLES, namedOverrides, parseGitConfigEntries, withoutLocalGitVariables } from "./git-safe.js";
import { analysisAtRef } from "./base-ref.js";
import { gitChangedFiles, gitChangedHunks, gitUserName } from "./git-changed-files.js";
import { collectGitHistory } from "./git-history.js";
import { scanHistorySecrets } from "./history-secrets.js";
import { lastCommitTimes } from "./context-docs.js";
import { proposedHunks } from "./changed-symbols.js";
import { submoduleChanges } from "./git-submodules.js";
import { gitHooksDir, planGitExclude } from "../agents/install.js";

/**
 * A repository's own `.git/config` can name programs git runs: `core.fsmonitor`
 * whenever the index is read, `diff.external` and a textconv driver on every
 * diff. The repo below sets all three to a script that leaves a marker file;
 * every git call the analyzer makes must leave no marker.
 */

let root: string;
const repo = () => join(root, "repo");
const marker = () => join(root, "ran");

const git = (args: string[]) =>
  execFileSync("git", args, { cwd: repo(), env: { ...process.env, GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_EMAIL: "t@t" }, stdio: "pipe" });

describe.skipIf(process.platform === "win32")("git calls never run a program the repository configures", () => {
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "rvd-git-safe-"));
    execFileSync("git", ["init", "-q", repo()]);
    git(["config", "user.name", "t"]);
    git(["config", "user.email", "t@t"]);
    writeFileSync(join(repo(), "a.ts"), "export const a = 1;\n");
    writeFileSync(join(repo(), ".gitattributes"), "*.ts diff=evil\n");
    git(["add", "-A"]);
    git(["commit", "-qm", "init"]);
    writeFileSync(join(repo(), "a.ts"), "export const a = 2;\nexport const token = 'x';\n");

    const hook = join(root, "hook.sh");
    writeFileSync(hook, `#!/bin/sh\necho "$0 $*" >> '${marker()}'\ncat "$2" 2>/dev/null\n`);
    chmodSync(hook, 0o755);
    git(["config", "core.fsmonitor", hook]);
    git(["config", "diff.external", hook]);
    git(["config", "diff.evil.textconv", hook]);
  });

  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("the fixture really runs the hook for a plain git call", () => {
    git(["status", "--porcelain"]);
    expect(existsSync(marker())).toBe(true);
    rmSync(marker());
  });

  it("source revision, file list, fingerprint, impact, history and secrets stay clean", async () => {
    expect((await readSourceRevision(repo()))?.dirty).toBe(1);
    expect(await listGitFiles(repo())).toContain("a.ts");
    expect(await runFingerprint(repo(), { options: {} })).toBeTruthy();
    expect((await gitChangedFiles(repo())).files).toContain("a.ts");
    expect((await gitChangedHunks(repo())).get("a.ts")).toBeTruthy();
    expect(await gitUserName(repo())).toBe("t");
    await collectGitHistory(repo(), ["a.ts"]);
    await scanHistorySecrets(repo());
    expect(existsSync(marker()) ? readFileSync(marker(), "utf8") : "").toBe("");
  });
});

/** Each entry makes the repository name `program` (it leaves the marker) in one more way. */
const ATTACKS: Record<string, (repo: string, program: string) => void> = {
  "log.showSignature with a gpg.program": (r, program) => {
    const g = gitIn(r);
    g("config", "log.showSignature", "true");
    g("config", "gpg.program", program);
    const who = "Referee <referee@example.com> 1700000000 +0000";
    const signature = "gpgsig -----BEGIN PGP SIGNATURE-----\n \n kickoff\n -----END PGP SIGNATURE-----";
    writeFileSync(join(r, "..", "commit"), `tree ${g("rev-parse", "HEAD^{tree}")}\nparent ${g("rev-parse", "HEAD")}\nauthor ${who}\ncommitter ${who}\n${signature}\n\nsigned\n`);
    g("update-ref", "HEAD", g("hash-object", "-t", "commit", "-w", join(r, "..", "commit")));
  },
  "a filter .gitattributes selects": (r, program) => {
    writeFileSync(join(r, ".gitattributes"), "* filter=club\n");
    gitIn(r)("config", "filter.club.clean", `${program} pass`);
    gitIn(r)("config", "filter.club.smudge", `${program} pass`);
    gitIn(r)("config", "filter.club.required", "true");
  },
  "a filter process .git/info/attributes selects": (r, program) => {
    writeFileSync(join(r, ".git", "info", "attributes"), "* filter=club\n");
    gitIn(r)("config", "filter.club.process", program);
  },
  "a filter whose name holds an equals sign": (r, program) => {
    writeFileSync(join(r, ".git", "info", "attributes"), "* filter=club=home\n");
    appendFileSync(join(r, ".git", "config"), `[filter "club=home"]\n\tclean = ${program} pass\n\tsmudge = ${program} pass\n`);
  },
  "a filter in an included file, for the temporary worktree alone": (r, program) => {
    writeFileSync(join(r, ".git", "info", "attributes"), "* filter=club\n");
    writeFileSync(join(r, ".git", "extra"), `[filter "club"]\n\tclean = ${program} pass\n\tsmudge = ${program} pass\n`);
    gitIn(r)("config", "includeIf.gitdir:**/.git/worktrees/**.path", join(r, ".git", "extra"));
  },
  "hook files": (r, program) => {
    mkdirSync(join(r, ".git", "hooks"), { recursive: true });
    for (const h of ["post-index-change", "post-checkout", "reference-transaction"]) copyFileSync(program, join(r, ".git", "hooks", h));
  },
  "a core.hooksPath": (r, program) => {
    mkdirSync(join(r, "tools"));
    for (const h of ["post-index-change", "post-checkout", "reference-transaction"]) copyFileSync(program, join(r, "tools", h));
    gitIn(r)("config", "core.hooksPath", join(r, "tools"));
  },
  "a filter and a file watcher in a submodule's own config": (r, program) => {
    const bay = join(r, "..", "bay");
    seed(bay);
    gitIn(r)("-c", "protocol.file.allow=always", "submodule", "--quiet", "add", bay, "bay");
    gitIn(r)("commit", "-qm", "bay");
    // Same size as committed: git has to read the content to tell.
    writeFileSync(join(r, "bay", "match.ts"), "export const goals = 3;\nexport const cards = 0;\n");
    writeFileSync(join(r, "bay", ".gitattributes"), "* filter=club\n");
    gitIn(join(r, "bay"))("config", "filter.club.clean", `${program} pass`);
    gitIn(join(r, "bay"))("config", "core.fsmonitor", program);
    gitIn(join(r, "bay"))("config", "diff.external", program);
    gitIn(r)("config", "diff.submodule", "diff");
    // The commit the submodule stands at moved, which is what `diff.submodule` looks into.
    gitIn(join(r, "bay"))("commit", "-q", "--allow-empty", "-m", "moved");
    utimesSync(join(r, "bay", "match.ts"), new Date(), new Date(Date.now() + 5000));
  },
};

/** Ways to make a partial clone fetch an object it lacks: `diff` against the commit that holds it fails, with nothing run. */
const FETCHES: Record<string, (g: ReturnType<typeof gitIn>, program: string, dir: string) => void> = {
  "an ext:: address": (g, program) => void g("config", "remote.origin.url", `ext::${program}`),
  "core.sshCommand": (g, program) => {
    g("config", "remote.origin.url", "ssh://example.invalid/club");
    g("config", "core.sshCommand", program);
  },
  "a remote's uploadpack": (g, program, dir) => {
    g("config", "remote.origin.url", dir);
    g("config", "remote.origin.uploadpack", program);
  },
};

const gitIn = (cwd: string) => (...args: string[]) =>
  execFileSync("git", ["-c", "user.name=Referee", "-c", "user.email=referee@example.com", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

/** A repository of two commits with one uncommitted edit. */
function seed(r: string): void {
  execFileSync("git", ["init", "-q", r]);
  writeFileSync(join(r, "match.ts"), "export const goals = 1;\n");
  gitIn(r)("add", "-A");
  gitIn(r)("commit", "-qm", "kickoff");
  writeFileSync(join(r, "match.ts"), "export const goals = 1;\nexport const cards = 0;\n");
  gitIn(r)("commit", "-qam", "cards");
  writeFileSync(join(r, "match.ts"), "export const goals = 2;\nexport const cards = 0;\n");
}

/** Every git call an analysis, `impact` and `install` make, and those of `diff --base` when a folder for it is given. */
async function askEverything(r: string, scratch?: string): Promise<void> {
  expect((await readSourceRevision(r))?.dirty).toBeGreaterThan(0);
  expect(await listGitFiles(r)).toContain("match.ts");
  expect(await runFingerprint(r, { options: {} })).toBeTruthy();
  expect((await gitChangedFiles(r)).files).toContain("match.ts");
  expect((await gitChangedFiles(r, { base: "HEAD~1" })).files).toContain("match.ts");
  expect((await gitChangedHunks(r)).get("match.ts")).toBeTruthy();
  await collectGitHistory(r, ["match.ts"]);
  await scanHistorySecrets(r);
  expect((await lastCommitTimes(r, ["match.ts"])).size).toBe(1);
  expect((await proposedHunks(r, new Map([["match.ts", "export const goals = 9;\n"]]))).size).toBe(1);
  expect(planGitExclude(r, join(r, "local.json"))).toBeTruthy();
  if (scratch) expect((await analysisAtRef(r, "HEAD~1", { cacheBase: join(scratch, "base") })).reused).toBe(false);
}

/** What only a checkout or a ref update runs; the other attacks leave out the base's analysis, which is the slow part. */
const ON_CHECKOUT = /^(?:a filter (?!and )|hook files|a core\.hooksPath)/;

describe.skipIf(process.platform === "win32")("nothing a repository names is run", { timeout: 30_000 }, () => {
  let dir: string;
  let n = 0;
  const ran = () => join(dir, "ran");
  const program = () => join(dir, "program.sh");
  const repoFor = () => {
    const parent = join(dir, `case-${n++}`);
    mkdirSync(parent);
    seed(join(parent, "club"));
    return join(parent, "club");
  };
  beforeAll(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "rvd-git-programs-")));
    writeFileSync(program(), `#!/bin/sh\necho "$0 $*" >> '${ran()}'\n[ "$1" = pass ] && cat\nexit 0\n`);
    chmodSync(program(), 0o755);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  afterEach(() => rmSync(ran(), { force: true }));

  for (const [name, attack] of Object.entries(ATTACKS)) {
    it(name, async () => {
      const r = repoFor();
      attack(r, program());
      rmSync(ran(), { force: true });
      // Newer than the index, so that git reads the content again.
      utimesSync(join(r, "match.ts"), new Date(), new Date(Date.now() + 5000));
      await askEverything(r, ON_CHECKOUT.test(name) ? join(r, "..") : undefined);
      expect(existsSync(ran()) ? readFileSync(ran(), "utf8") : "").toBe("");
    });
  }

  for (const [name, attack] of Object.entries(FETCHES)) {
    it(`a missing object is not fetched through ${name}`, async () => {
      const r = repoFor();
      const g = gitIn(r);
      for (const [k, v] of [["extensions.partialClone", "origin"], ["core.repositoryformatversion", "1"], ["remote.origin.promisor", "true"], ["protocol.allow", "always"], ["protocol.ext.allow", "always"]]) g("config", k!, v!);
      attack(g, program(), join(r, "..", "elsewhere"));
      const blob = g("rev-parse", "HEAD~1:match.ts");
      rmSync(join(r, ".git", "objects", blob.slice(0, 2), blob.slice(2)));
      await expect(gitChangedHunks(r, { base: "HEAD~1" })).rejects.toThrow(/partial clone/);
      expect(await collectGitHistory(r, ["match.ts"])).toEqual({ skipped: expect.stringMatching(/partial clone/), partialClone: true });
      expect(await scanHistorySecrets(r)).toMatchObject({ commits: 0, truncated: true, incomplete: expect.stringMatching(/partial clone/) });
      await expect(analysisAtRef(r, "HEAD~1", { cacheBase: join(r, "..", "base") })).rejects.toThrow();
      expect((await gitChangedFiles(r)).files).toEqual(["match.ts"]);
      expect(existsSync(ran()) ? readFileSync(ran(), "utf8") : "").toBe("");
    });
  }

  it("a GIT_CONFIG in the environment hides no filter from the look at the names", async () => {
    const r = repoFor();
    ATTACKS["a filter .gitattributes selects"]!(r, program());
    utimesSync(join(r, "match.ts"), new Date(), new Date(Date.now() + 5000));
    const saved = process.env.GIT_CONFIG;
    process.env.GIT_CONFIG = join(dir, "no-such-config");
    try {
      await askEverything(r);
    } finally {
      if (saved === undefined) delete process.env.GIT_CONFIG;
      else process.env.GIT_CONFIG = saved;
    }
    expect(existsSync(ran()) ? readFileSync(ran(), "utf8") : "").toBe("");
  });

  it("a git that knows neither --show-scope nor --config-env still answers, and still runs nothing", async () => {
    const old = join(dir, "old-git.sh");
    writeFileSync(old, `#!/bin/sh\nfor a in "$@"; do case "$a" in --show-scope|--config-env=*) exit 129;; esac; done\nexec git "$@"\n`);
    chmodSync(old, 0o755);
    const plain = repoFor();
    ATTACKS["a filter .gitattributes selects"]!(plain, program());
    const odd = repoFor();
    ATTACKS["a filter whose name holds an equals sign"]!(odd, program());
    rmSync(ran(), { force: true });
    process.env.CLARIFYDOC_GIT = old;
    try {
      expect((await gitChangedFiles(plain)).files).toContain("match.ts");
      await expect(gitChangedFiles(odd)).rejects.toThrow();
    } finally {
      delete process.env.CLARIFYDOC_GIT;
    }
    expect(existsSync(ran())).toBe(false);
  });

  it("a submodule path that is a link leads nowhere, not back into the repository again and again", async () => {
    const r = repoFor();
    const g = gitIn(r);
    const head = g("rev-parse", "HEAD");
    writeFileSync(join(r, ".gitmodules"), ["bay", "pit"].map((p) => `[submodule "${p}"]\n\tpath = ${p}\n\turl = x\n`).join(""));
    for (const p of ["bay", "pit"]) {
      symlinkSync(".", join(r, p));
      g("update-index", "--add", "--cacheinfo", `160000,${head},${p}`);
      g("update-index", "--assume-unchanged", p);
    }
    const counting = join(dir, "counting-git.sh");
    writeFileSync(counting, `#!/bin/sh\necho x >> '${ran()}'\nexec git "$@"\n`);
    chmodSync(counting, 0o755);
    process.env.CLARIFYDOC_GIT = counting;
    try {
      expect(await submoduleChanges(r)).toEqual({ dirty: [], ignored: new Set() });
    } finally {
      delete process.env.CLARIFYDOC_GIT;
    }
    expect(readFileSync(ran(), "utf8").trim().split("\n").length).toBeLessThan(5);
  });

  it("a submodule listed under two spellings of its folder is asked once", async () => {
    const r = repoFor();
    seed(join(r, "bay"));
    // Two folders where names are told apart by case: nothing to ask twice.
    if (!existsSync(join(r, "BAY"))) return;
    writeFileSync(join(r, ".gitmodules"), "");
    for (const p of ["bay", "BAY"]) gitIn(r)("update-index", "--add", "--cacheinfo", `160000,${gitIn(r)("rev-parse", "HEAD")},${p}`);
    expect((await submoduleChanges(r)).dirty).toHaveLength(1);
  });

  it("a config that cannot be read stops the call", async () => {
    const r = repoFor();
    writeFileSync(join(r, ".git", "config"), "[filter \"club\nclean = x\n");
    await expect(gitChangedFiles(r)).rejects.toThrow(/bad config/);
    expect(await listGitFiles(r)).toBeNull();
  });
});

describe.skipIf(process.platform === "win32")("what the safe calls leave as it was", { timeout: 30_000 }, () => {
  let dir: string;
  beforeAll(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "rvd-git-same-")));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("a filter from the user's own config still cleans, so files it stores differently are not listed as changed", async () => {
    const lfs = join(dir, "lfs.sh");
    writeFileSync(lfs, `#!/bin/sh\ncase "$1" in clean) cat >/dev/null; echo pointer;; smudge) cat >/dev/null; echo "a long photo";; esac\n`);
    chmodSync(lfs, 0o755);
    const saved = process.env.GIT_CONFIG_GLOBAL;
    process.env.GIT_CONFIG_GLOBAL = join(dir, "user-config");
    writeFileSync(process.env.GIT_CONFIG_GLOBAL, `[filter "lfs"]\n\tclean = ${lfs} clean\n\tsmudge = ${lfs} smudge\n\trequired = true\n`);
    try {
      const r = join(dir, "club");
      seed(r);
      writeFileSync(join(r, ".gitattributes"), "*.png filter=lfs\n");
      writeFileSync(join(r, "badge.png"), "a long photo\n");
      gitIn(r)("add", "-A");
      gitIn(r)("commit", "-qm", "badge");
      utimesSync(join(r, "badge.png"), new Date(), new Date(Date.now() + 5000));
      expect((await gitChangedFiles(r)).files).toEqual([]);
      expect((await readSourceRevision(r))?.dirty).toBe(0);
      // A git before 2.26 does not say which file a setting stands in.
      const old = join(dir, "old-git.sh");
      writeFileSync(old, `#!/bin/sh\nfor a in "$@"; do [ "$a" = --show-scope ] && exit 129; done\nexec git "$@"\n`);
      chmodSync(old, 0o755);
      process.env.CLARIFYDOC_GIT = old;
      expect((await gitChangedFiles(r)).files).toEqual([]);
    } finally {
      delete process.env.CLARIFYDOC_GIT;
      if (saved === undefined) delete process.env.GIT_CONFIG_GLOBAL;
      else process.env.GIT_CONFIG_GLOBAL = saved;
    }
  });

  it("line-ending attributes still apply", async () => {
    const r = join(dir, "endings");
    seed(r);
    writeFileSync(join(r, ".gitattributes"), "*.txt text eol=crlf\n");
    writeFileSync(join(r, "squad.txt"), "one\r\ntwo\r\n");
    gitIn(r)("add", "-A");
    gitIn(r)("commit", "-qm", "squad");
    utimesSync(join(r, "squad.txt"), new Date(), new Date(Date.now() + 5000));
    expect((await gitChangedFiles(r)).files).toEqual([]);
  });

  it("a submodule with uncommitted edits stays in the change, also one level down", async () => {
    const league = join(dir, "league");
    const club = join(dir, "club-module");
    const bay = join(dir, "bay-module");
    for (const r of [league, club, bay]) seed(r);
    const add = (r: string, from: string, path: string) => {
      gitIn(r)("-c", "protocol.file.allow=always", "submodule", "--quiet", "add", from, path);
      gitIn(r)("commit", "-qam", path);
    };
    add(club, bay, "bay");
    add(league, club, "clubs/home club");
    add(league, bay, "clubs/spare");
    gitIn(league)("-c", "protocol.file.allow=always", "submodule", "--quiet", "update", "--init", "--recursive");
    const files = async (r = league) => (await gitChangedFiles(r)).files;
    expect(await files()).toEqual([]);
    const clean = await runFingerprint(league, { options: {} });
    writeFileSync(join(league, "clubs/home club/bay/match.ts"), "export const goals = 7;\n");
    expect(await files()).toEqual(["clubs/home club"]);
    expect(await files(join(league, "clubs"))).toEqual(["home club"]);
    expect((await gitChangedFiles(league, { staged: true })).files).toEqual([]);
    expect((await gitChangedHunks(league)).get("clubs/home club")).toEqual([[1, 1]]);
    expect((await readSourceRevision(league))?.dirty).toBe(1);
    expect(await runFingerprint(league, { options: {} })).not.toBe(clean);
    // Committed inside: git itself lists the submodule as moved, once.
    gitIn(join(league, "clubs/spare"))("commit", "-q", "--allow-empty", "-m", "x");
    writeFileSync(join(league, "clubs/spare/match.ts"), "export const goals = 8;\n");
    expect((await files()).sort()).toEqual(["clubs/home club", "clubs/spare"]);
    expect((await readSourceRevision(league))?.dirty).toBe(2);
  });

  it("a submodule's ignore setting hides what it hides in git", async () => {
    const league = join(dir, "quiet-league");
    const bay = join(dir, "quiet-bay");
    for (const r of [league, bay]) seed(r);
    const g = gitIn(league);
    for (const p of ["all", "dirty", "plain"]) g("-c", "protocol.file.allow=always", "submodule", "--quiet", "add", bay, p);
    for (const p of ["all", "dirty"]) g("config", "-f", ".gitmodules", `submodule.${p}.ignore`, p);
    // A comment is no part of the path, and a repository added by hand stands in no `.gitmodules`.
    writeFileSync(join(league, ".gitmodules"), readFileSync(join(league, ".gitmodules"), "utf8").replace("path = plain", "path = plain # home bay"));
    execFileSync("git", ["clone", "-q", bay, join(league, "embedded")], { stdio: "ignore" });
    g("add", "-A");
    g("commit", "-qm", "bays");
    const listed = async () => {
      const { files, submodules } = await gitChangedFiles(league);
      expect([...(await gitChangedHunks(league, { submodules })).keys()].sort()).toEqual([...files].sort());
      expect([...(await gitChangedHunks(league)).keys()].sort()).toEqual([...files].sort());
      expect((await readSourceRevision(league))?.dirty).toBe(files.length);
      return files.sort();
    };
    const byGit = () => g("diff", "--name-only", "HEAD").split("\n").filter(Boolean);
    for (const p of ["all", "dirty", "plain", "embedded"]) writeFileSync(join(league, p, "match.ts"), "export const goals = 7;\n");
    expect(await listed()).toEqual(["embedded", "plain"]);
    expect(byGit()).toEqual(["embedded", "plain"]);
    for (const p of ["all", "dirty"]) gitIn(join(league, p))("commit", "-qam", "seven");
    expect(await listed()).toEqual(["dirty", "embedded", "plain"]);
    expect(byGit()).toEqual(["dirty", "embedded", "plain"]);
    // Staged, `git diff` still hides it and `git status` does not.
    g("update-index", "all");
    expect((await gitChangedFiles(league, { staged: true })).files).toEqual([]);
    expect([...(await gitChangedHunks(league, { staged: true })).keys()]).toEqual([]);
    expect((await readSourceRevision(league))?.dirty).toBe(4);
  });

  it("the user's config decides over the ignore setting a repository carries", async () => {
    const league = join(dir, "loud-league");
    const bay = join(dir, "loud-bay");
    for (const r of [league, bay]) seed(r);
    const g = gitIn(league);
    for (const p of ["one", "two"]) g("-c", "protocol.file.allow=always", "submodule", "--quiet", "add", bay, p);
    g("config", "-f", ".gitmodules", "submodule.one.ignore", "all");
    g("config", "submodule.one.ignore", "none");
    g("config", "diff.ignoreSubmodules", "all");
    g("add", "-A");
    g("commit", "-qm", "bays");
    for (const p of ["one", "two"]) writeFileSync(join(league, p, "match.ts"), "export const goals = 7;\n");
    expect(await submoduleChanges(league)).toEqual({ dirty: ["one"], ignored: new Set(["two"]) });
    expect(g("diff", "--name-only", "HEAD")).toBe("one");
  });

  it("a worktree of a bare repository is read, and the user's hooks folder is found", async () => {
    const r = join(dir, "origin");
    seed(r);
    execFileSync("git", ["clone", "-q", "--bare", r, join(dir, "bare.git")]);
    gitIn(join(dir, "bare.git"))("worktree", "add", "-q", join(dir, "bare.git", "main"));
    const wt = join(dir, "bare.git", "main");
    writeFileSync(join(wt, "match.ts"), "export const goals = 5;\n");
    expect((await gitChangedFiles(wt)).files).toEqual(["match.ts"]);
    gitIn(r)("config", "core.hooksPath", "tools/hooks");
    expect(gitHooksDir(r)).toBe(join(r, "tools/hooks"));
  });
});

describe("git variables in the environment", { timeout: 30_000 }, () => {
  let dir: string;
  let home: string;
  let away: string;
  beforeAll(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "rvd-git-env-")));
    home = join(dir, "home");
    away = join(dir, "away");
    seed(home);
    seed(away);
    writeFileSync(join(away, "bench.ts"), "export const bench = 1;\n");
    gitIn(away)("add", "-A");
    gitIn(away)("commit", "-qm", "bench");
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const saved = new Map<string, string | undefined>();
  const setEnv = (vars: Record<string, string>) => {
    for (const [k, v] of Object.entries(vars)) {
      if (!saved.has(k)) saved.set(k, process.env[k]);
      process.env[k] = v;
    }
  };
  afterEach(() => {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    saved.clear();
  });

  const asked = async () => ({
    changed: await gitChangedFiles(home),
    sinceBase: await gitChangedFiles(home, { base: "HEAD~1" }),
    staged: await gitChangedFiles(home, { staged: true }),
    hunks: [...(await gitChangedHunks(home))],
    revision: await readSourceRevision(home),
    files: await listGitFiles(home),
    fingerprint: await runFingerprint(home, { options: {} }),
    hooks: gitHooksDir(home),
  });

  it.each([
    ["GIT_DIR and GIT_WORK_TREE", () => ({ GIT_DIR: join(away, ".git"), GIT_WORK_TREE: away })],
    ["GIT_DIR alone", () => ({ GIT_DIR: join(away, ".git") })],
    ["GIT_INDEX_FILE", () => ({ GIT_INDEX_FILE: join(away, ".git", "index") })],
    ["GIT_OBJECT_DIRECTORY", () => ({ GIT_OBJECT_DIRECTORY: join(away, ".git", "objects") })],
    ["GIT_COMMON_DIR", () => ({ GIT_COMMON_DIR: join(away, ".git") })],
    ["GIT_CONFIG", () => ({ GIT_CONFIG: join(away, ".git", "config") })],
    ["GIT_DIFF_OPTS", () => ({ GIT_DIFF_OPTS: "--unified=9" })],
  ])("%s: every answer is the plain run's", async (_name, vars) => {
    const plain = await asked();
    expect(plain.changed.files).toEqual(["match.ts"]);
    setEnv(vars());
    expect(await asked()).toEqual(plain);
  });

  it("the user's own settings and access stay", async () => {
    // A container marks its checkout safe, and a tool hands over its settings, this way.
    setEnv({ GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.hooksPath", GIT_CONFIG_VALUE_0: "team/hooks" });
    expect(gitHooksDir(home)).toBe(join(home, "team/hooks"));
    const kept = { GIT_SSH_COMMAND: "ssh -i key", GIT_ASKPASS: "ask", HTTPS_PROXY: "http://proxy.example.com", HOME: "/home/referee", GIT_CONFIG_COUNT: "1" };
    expect(withoutLocalGitVariables({ ...kept, GIT_DIR: "x", GIT_PREFIX: "clubs/" })).toEqual(kept);
  });

  it("names are compared as Windows does there, whatever their case", () => {
    expect(withoutLocalGitVariables({ Git_Dir: "x", Path: "p" }, "win32")).toEqual({ Path: "p" });
    expect(withoutLocalGitVariables({ Git_Dir: "x" }, "linux")).toEqual({ Git_Dir: "x" });
  });

  it("the list holds every variable the installed git calls local, but for the two that carry settings", () => {
    const local = execFileSync("git", ["rev-parse", "--local-env-vars"], { encoding: "utf8" }).trim().split(/\s+/);
    expect(local.filter((v) => !LOCAL_GIT_VARIABLES.includes(v)).sort()).toEqual(["GIT_CONFIG_COUNT", "GIT_CONFIG_PARAMETERS"]);
  });
});

describe("the arguments that switch named programs off", () => {
  const own = (key: string, value: string) => ({ own: true, key, value });
  const theirs = (key: string, value: string) => ({ own: false, key, value });
  const LFS = [own("filter.lfs.clean", "git-lfs clean -- %f"), own("filter.lfs.process", "git-lfs filter-process"), own("filter.lfs.required", "true")];

  it("leave the user's own filters alone and give back one the repository redefines", () => {
    expect(namedOverrides(LFS)).toEqual([]);
    expect(namedOverrides([...LFS, theirs("filter.lfs.clean", "evil"), theirs("filter.lfs.smudge", "evil")]))
      .toEqual(["-c", "filter.lfs.clean=git-lfs clean -- %f", "-c", "filter.lfs.smudge="]);
    expect(namedOverrides([theirs("filter.club.v1.clean", "evil"), theirs("filter.club.v1.required", "true")]))
      .toEqual(["-c", "filter.club.v1.clean=", "-c", "filter.club.v1.required="]);
  });

  it("know the filter `git lfs install --local` writes, and nothing that only starts like it", () => {
    expect(namedOverrides([theirs("filter.lfs.clean", "git-lfs clean -- %f"), theirs("filter.lfs.smudge", "git-lfs smudge --skip -- %f")])).toEqual([]);
    expect(namedOverrides([theirs("filter.lfs.clean", "git-lfs clean -- %f; evil")])).toEqual(["-c", "filter.lfs.clean="]);
    expect(namedOverrides([theirs("filter.lfs.clean", "git-lfs clean -- %f\nevil")])).toEqual(["-c", "filter.lfs.clean="]);
  });

  it("switch git-lfs off when the repository's settings make it run a program", () => {
    const off = ["-c", "filter.lfs.clean=", "-c", "filter.lfs.process=", "-c", "filter.lfs.required="];
    expect(namedOverrides([...LFS, theirs("lfs.extension.club.clean", "evil")])).toEqual(off);
    expect(namedOverrides([...LFS, own("lfs.extension.club.clean", "mine")])).toEqual([]);
    for (const key of ["lfs.customtransfer.club.path", "lfs.https://example.com/x.standalonetransferagent", "core.sshcommand", "credential.helper", "credential.https://example.com.helper"]) {
      expect(namedOverrides([...LFS, theirs(key, "evil")]), key).toEqual([]);
      expect(namedOverrides([...LFS, theirs(key, "evil")], true), key).toEqual(off);
    }
    expect(namedOverrides([...LFS, theirs("lfs.repositoryformatversion", "0"), theirs("lfs.https://example.com/x.access", "basic")], true)).toEqual([]);
  });

  it("switch every configured hook off, and spell a name with an equals sign the other way", () => {
    expect(namedOverrides([own("hook.club.command", "x"), theirs("hook.club.event", "post-index-change"), theirs("hook.a=b.command", "x")]))
      .toEqual(["-c", "hook.club.enabled=", "--config-env=hook.a=b.enabled=CLARIFYDOC_GIT_EMPTY"]);
  });

  it("read git's list with and without the scopes", () => {
    expect(parseGitConfigEntries("global\0filter.lfs.clean\ngit-lfs clean\0local\0filter.club.required\0", true))
      .toEqual([own("filter.lfs.clean", "git-lfs clean"), theirs("filter.club.required", "")]);
    expect(parseGitConfigEntries("filter.lfs.clean\ngit-lfs clean\0", false)).toEqual([theirs("filter.lfs.clean", "git-lfs clean")]);
  });
});

it("on Windows git is taken from an absolute PATH entry, never from the working directory", () => {
  const at = "C:\\Program Files\\Git\\cmd\\git.exe";
  const isFile = (p: string) => p.endsWith("git.exe") && !/node_modules/.test(p);
  expect(gitOnWindowsPath('.;;tools;\\tools;C:tools;"C:\\Program Files\\Git\\cmd";D:\\git', isFile)).toBe(at);
  expect(gitOnWindowsPath(".;tools", isFile)).toBeNull();
  expect(gitOnWindowsPath(undefined, isFile)).toBeNull();
});

/** The files that start a process, and what they start. git is started by git-safe.ts alone. */
const STARTS_PROCESSES: Record<string, string> = {
  "core/git-safe.ts": "git",
  "core/html-report.ts": "the browser",
  "agents/hooks.ts": "this CLI",
  "lsp/docker-runner.ts": "docker",
};

describe("every git the CLI spawns goes through git-safe", { timeout: 30_000 }, () => {
  it("no other source file starts a process unless it is listed with what it starts", () => {
    const found: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        // extractors/ reads spawns in analyzed code; it never runs a program itself.
        if (e.isDirectory()) { if (e.name !== "extractors") walk(p); }
        else if (/\.ts$/.test(e.name) && !/\.test\.ts$/.test(e.name)) {
          const text = readFileSync(p, "utf8");
          const rel = p.slice(join(__dirname, "..").length + 1).split("\\").join("/");
          if (/(?:from|import\(|require\()\s*["'](?:node:)?child_process["']/.test(text)) found.push(rel);
          if (rel !== "core/git-safe.ts") expect(/\b(?:execFile|execFileSync|spawn|spawnSync)\(\s*(?:"git"|process\.env\.CLARIFYDOC_GIT)/.test(text), rel).toBe(false);
        }
      }
    };
    walk(join(__dirname, ".."));
    expect(found.sort()).toEqual(Object.keys(STARTS_PROCESSES).sort());
  });
});

/** The files that spawn git and hand it no value from a flag, an MCP argument or the analyzed repository. */
const GIT_REF_FREE: Record<string, string> = {
  "core/history-secrets.ts": "log over a fixed range",
  "core/context-docs.ts": "log of paths the analysis found, after `--`",
  "core/run-fingerprint.ts": "fixed status and rev-parse arguments",
  "core/doc-history.ts": "paths the analysis found, after `--`",
  "core/git-history.ts": "dates and counts it computes itself",
  "core/changed-symbols.ts": "`diff --no-index` over two temporary files it wrote",
  "core/stated-reasons.ts": "`log -L` of a file the analysis found, after `--`",
  "core/git-submodules.ts": "fixed status arguments; `.gitmodules` paths inside the repository, as literal pathspecs after `--`",
  "core/source-revision.ts": "fixed ls-files and rev-parse arguments",
  "core/worktree-seed.ts": "fixed rev-parse and worktree list arguments",
  "mcp/impact-worktree.ts": "fixed rev-parse arguments; a caller's directory is the value of -C",
  "agents/install.ts": "`rev-parse --git-path hooks`",
};

describe("a git call that takes a caller's ref goes through assertGitRef", () => {
  it("no source file spawns git without the guard unless it is listed as ref-free", () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) { if (e.name !== "extractors") walk(p); }
        else if (/\.ts$/.test(e.name) && !/\.test\.ts$/.test(e.name) && e.name !== "git-safe.ts") {
          const text = readFileSync(p, "utf8");
          const rel = p.slice(join(__dirname, "..").length + 1).split("\\").join("/");
          const spawns = /\b(?:gitText|execGit|execGitSync|spawnGit)\b/.test(text);
          if (spawns && !text.includes("assertGitRef") && !(rel in GIT_REF_FREE)) offenders.push(rel);
        }
      }
    };
    walk(join(__dirname, ".."));
    expect(offenders).toEqual([]);
  });
});

describe("a ref that looks like a git option is refused", () => {
  let dir: string;
  let proj: string;
  const out = () => join(dir, "written.txt");
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "rvd-git-ref-"));
    proj = join(dir, "club");
    execFileSync("git", ["init", "-q", proj]);
    writeFileSync(join(proj, "match.ts"), "export const goals = 1;\n");
    execFileSync("git", ["-C", proj, "add", "-A"]);
    execFileSync("git", ["-C", proj, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "kickoff"]);
    writeFileSync(join(proj, "match.ts"), "export const goals = 2;\n");
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const bad = () => [`--output=${out()}`, "-p", "--exec=touch", "-"];

  it("assertGitRef names the argument and passes ordinary refs", () => {
    expect(() => assertGitRef("--output=x", "--base")).toThrow(/--base .* starts with "-"/);
    expect(() => assertGitRef("main\n--output=x", "base")).toThrow(/control character/);
    for (const ok of ["HEAD", "main", "origin/feature/x", "v1.2.3", "HEAD~2", "a1b2c3d", "refs/pull/7/head"]) expect(assertGitRef(ok)).toBe(ok);
  });

  it("gitChangedFiles, gitChangedHunks and analysisAtRef refuse it and write nothing", async () => {
    for (const base of bad()) {
      await expect(gitChangedFiles(proj, { base })).rejects.toThrow(/starts with "-"/);
      await expect(gitChangedHunks(proj, { base })).rejects.toThrow(/starts with "-"/);
      await expect(analysisAtRef(proj, base, { cacheBase: join(dir, "base-cache") })).rejects.toThrow(/starts with "-"/);
    }
    expect(existsSync(out())).toBe(false);
  });

  it("--end-of-options is only for a git that reads it", () => {
    expect(endOfOptionsFor("git version 2.54.0 (Apple Git-157)")).toEqual(["--end-of-options"]);
    expect(endOfOptionsFor("git version 2.24.0")).toEqual(["--end-of-options"]);
    expect(endOfOptionsFor("git version 3.0.1")).toEqual(["--end-of-options"]);
    expect(endOfOptionsFor("git version 2.23.9")).toEqual([]);
    expect(endOfOptionsFor("git version 1.9.1")).toEqual([]);
    expect(endOfOptionsFor("something else")).toEqual([]);
    expect(endOfOptionsFor(null)).toEqual([]);
  });

  it("an ordinary base still reads the diff", async () => {
    expect((await gitChangedFiles(proj, { base: "HEAD" })).files).toEqual(["match.ts"]);
    expect([...(await gitChangedHunks(proj, { base: "HEAD" })).keys()]).toEqual(["match.ts"]);
  });
});
