import { execFile, execFileSync, spawn, type ChildProcessByStdio } from "child_process";
import { statSync } from "fs";
import { dirname, join, win32 } from "path";
import type { Readable } from "stream";

/**
 * The one place that starts git ({@link execGit}, {@link execGitSync}, {@link gitText},
 * {@link spawnGit}); a test in `git-safe.test.ts` fails when another source file does.
 *
 * A folder handed to `analyze` (a downloaded tree with its `.git/`, an untrusted
 * workspace) is data, never code: nothing its `.git/config`, `.git/hooks`,
 * `.gitattributes` or a submodule's own config names may run. Most of it is a fixed
 * setting (`GIT_SAFE_CONFIG`, `GIT_SAFE_DIFF`, the environment of {@link gitEnv});
 * content filters and configured hooks carry names of the repository's choosing, so
 * those are read first and switched off one by one ({@link namedOverrides}).
 *
 * - `core.fsmonitor` names a command git runs whenever it reads the index
 *   (`status`, `diff HEAD`, `ls-files`) — off for every call.
 * - `diff.external` and a `diff.<driver>.textconv` that `.gitattributes`
 *   selects run on any diff or `log -p` — `GIT_SAFE_DIFF` turns both off.
 * - `log.showSignature` runs the repository's `gpg.program` on every signed commit.
 * - `safe.bareRepository=explicit`: a bare repository planted in a subfolder, with a
 *   config of its own, is not picked up (git 2.38; an older git ignores the setting).
 * - `core.quotePath`, `diff.noprefix` and `diff.mnemonicPrefix` are pinned (config, so
 *   before the subcommand) and `GIT_SAFE_DIFF` states the prefixes, so a diff reads the same
 *   under every user's config. `GIT_SAFE_DIFF` also pins `--inter-hunk-context=0` and `--diff-algorithm=myers`:
 *   no hunk is widened or moved by the user's `diff.interHunkContext` or `diff.algorithm`.
 */
export const GIT_SAFE_CONFIG: readonly string[] = [
  "-c", "core.fsmonitor=false",
  "-c", "log.showSignature=false",
  "-c", "safe.bareRepository=explicit",
  "-c", "submodule.recurse=false",
  // The user's own settings must not change what a diff looks like: a non-ASCII name written
  // as `"spill\303\251.ts"`, `i/`/`w/` or no prefix at all.
  "-c", "core.quotePath=false",
  "-c", "diff.noprefix=false",
  "-c", "diff.mnemonicPrefix=false",
];

/** No hook file is found here: neither `.git/hooks` nor the folder a `core.hooksPath` names. */
const NO_HOOK_FILES: readonly string[] = ["-c", "core.hooksPath=/dev/null"];

/** Options for a command that renders a diff (`diff`, `log -p`, `show`). */
export const GIT_SAFE_DIFF: readonly string[] = [
  "--no-ext-diff", "--no-textconv", "--src-prefix=a/", "--dst-prefix=b/",
  // `diff.interHunkContext` joins two edits into one hunk and so reports the unchanged lines between them as changed.
  "--inter-hunk-context=0",
  // `diff.algorithm` moves hunk edges: on repeated shapes (several functions with one body) myers reports scattered
  // lines of unchanged functions where patience/histogram report one block. Pinned to git's own default, so every
  // user reads the same hunks as a repository without that config.
  "--diff-algorithm=myers",
  // `diff.submodule=diff` starts a git diff inside each submodule, under that submodule's own config.
  "--submodule=short",
];

/** Commands that read neither the working tree nor the index, so no filter and no hook can run in them. */
const READS_NO_CONTENT = new Set(["rev-parse", "config"]);

/** The commands `git lfs install --local` writes: the user's own git-lfs, looked up on PATH as a user-wide install has it. */
const STOCK_LFS = /^git-lfs (?:clean -- %f|smudge (?:--skip )?-- %f|filter-process(?: --skip)?)$/;

/** A repository's settings that make git-lfs run a program: while it cleans a file, and while it downloads one for a checkout. */
const LFS_CLEAN_PROGRAM = /^lfs\.extension\./;
const LFS_FETCH_PROGRAM = /^(?:lfs\..*(?:customtransfer|standalonetransferagent)|core\.(?:sshcommand|askpass)$|credential\..*helper$)/;

/**
 * The settings read once per folder, as `git config --get-regexp` takes them (git writes section and setting in lower
 * case): what {@link namedOverrides} needs, how submodules are listed, and whether the clone is a partial one.
 */
const NAMED_SETTINGS = "^((filter|hook|lfs|credential)[.]|core[.](sshcommand|askpass)$|submodule[.].*[.]ignore$|diff[.]ignoresubmodules$|remote[.].*[.]promisor$|extensions[.]partialclone$)";

export interface GitConfigEntry {
  /** From the user's own config (system, global, the environment), not the repository's. */
  own: boolean;
  key: string;
  value: string;
}

/** Always empty: what `--config-env` reads for a name `-c` cannot spell. */
const EMPTY_VAR = "CLARIFYDOC_GIT_EMPTY";

/**
 * The arguments that switch off every content filter and every configured hook the repository
 * names. A filter of the user's own config keeps its command, as in the user's own `git status`:
 * without it a fresh clone with LFS files would list each of them as changed. One the repository
 * redefines gets the user's command back. git-lfs is off when the repository's settings make it
 * run a program of theirs; for a `checkout`, which may download, that counts more settings.
 */
export function namedOverrides(entries: readonly GitConfigEntry[], checkout = false): string[] {
  const filters = new Map<string, Map<string, GitConfigEntry[]>>();
  const hooks = new Set<string>();
  let lfsOff = false;
  for (const e of entries) {
    if (!e.own && (LFS_CLEAN_PROGRAM.test(e.key) || (checkout && LFS_FETCH_PROGRAM.test(e.key)))) lfsOff = true;
    // `filter.<name>.<setting>`: the name may hold dots, the setting never does.
    const m = /^(filter|hook)\.([^]*)\.([^.]+)$/.exec(e.key);
    if (!m) continue;
    if (m[1] === "hook") {
      hooks.add(m[2]!);
      continue;
    }
    const settings = filters.get(m[2]!) ?? new Map<string, GitConfigEntry[]>();
    filters.set(m[2]!, settings);
    settings.set(m[3]!, [...(settings.get(m[3]!) ?? []), e]);
  }
  const mayRun = (e: GitConfigEntry) => (e.own || STOCK_LFS.test(e.value)) && !(lfsOff && /git[- ]lfs/i.test(e.value));
  const last = (written: readonly GitConfigEntry[], ok: (e: GitConfigEntry) => boolean) => written.filter(ok).at(-1)?.value ?? "";
  const out: string[] = [];
  const set = (key: string, value: string) => {
    // `-c` ends the key at the first `=`, `--config-env` at the last. A git before 2.31 does not know
    // the option and refuses the call, so such a name runs nothing there either.
    if (key.includes("=")) out.push(`--config-env=${key}=${EMPTY_VAR}`);
    else out.push("-c", `${key}=${value}`);
  };
  for (const [name, settings] of filters) {
    let runs = false;
    for (const setting of ["clean", "smudge", "process"]) {
      const written = settings.get(setting);
      if (!written) continue;
      const kept = last(written, mayRun);
      if (kept) runs = true;
      if (kept !== written.at(-1)!.value) set(`filter.${name}.${setting}`, kept);
    }
    // A required filter that runs nothing fails the whole command, so only the user's own word counts, and only with a command left.
    const required = settings.get("required");
    if (!required) continue;
    const kept = runs ? last(required, (e) => e.own) : "";
    if (kept !== required.at(-1)!.value) set(`filter.${name}.required`, kept);
  }
  for (const name of hooks) set(`hook.${name}.enabled`, "");
  return out;
}

/** The entries of `git config -z [--show-scope] --get-regexp`; without the scopes every one counts as the repository's. */
export function parseGitConfigEntries(out: string, scoped: boolean): GitConfigEntry[] {
  const fields = out.split("\0");
  const entries: GitConfigEntry[] = [];
  const step = scoped ? 2 : 1;
  for (let i = step - 1; i < fields.length; i += step) {
    const text = fields[i]!;
    if (!text) continue;
    const own = scoped && ["system", "global", "command"].includes(fields[i - 1]!);
    const nl = text.indexOf("\n");
    // A setting written without `=` has no value line.
    entries.push(nl < 0 ? { own, key: text, value: "" } : { own, key: text.slice(0, nl), value: text.slice(nl + 1) });
  }
  return entries;
}

const configEntries = new Map<string, readonly GitConfigEntry[]>();

/**
 * The settings of {@link NAMED_SETTINGS} in force at `root`, read once per process and folder. A config
 * that cannot be read (broken, or it does not end) throws: no command runs there with its names unknown.
 */
function readConfigEntries(bin: string, root: string): readonly GitConfigEntry[] {
  const memoKey = `${bin}\0${root}`;
  const known = configEntries.get(memoKey);
  if (known) return known;
  const read = (scope: string[]) =>
    execFileSync(bin, [...GIT_SAFE_CONFIG, "-C", root, "config", "-z", ...scope, "--get-regexp", NAMED_SETTINGS], {
      encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 5000, maxBuffer: 16 * 1024 * 1024, env: gitEnv(), windowsHide: true,
    });
  const attempt = (scoped: boolean): GitConfigEntry[] => {
    try {
      return parseGitConfigEntries(read(scoped ? ["--show-scope"] : []), scoped);
    } catch (e) {
      const err = e as { status?: number | null; code?: string; stderr?: string; message: string };
      // 1: nothing matches. ENOENT: no git, so the command itself will say so.
      if (err.status === 1 || err.code === "ENOENT") return [];
      // 129: a git before 2.26 has no `--show-scope`. What the user's own files say word for word is the user's.
      if (err.status === 129 && scoped) {
        const mine = new Set(["--system", "--global"].flatMap((file) => {
          try {
            return read([file, "--includes"]).split("\0");
          } catch {
            return []; // No such file, or nothing in it.
          }
        }));
        return attempt(false).map((e) => (mine.has(`${e.key}\n${e.value}`) ? { ...e, own: true } : e));
      }
      throw new Error((err.stderr || err.message).trim());
    }
  };
  const entries = attempt(true);
  configEntries.set(memoKey, entries);
  return entries;
}

/** The settings of {@link NAMED_SETTINGS} in force at `root`, in the order git reads them; throws when they cannot be read. */
export function gitConfigEntries(root: string): readonly GitConfigEntry[] {
  return readConfigEntries(gitProgram(), root);
}

/** The repository was cloned without some of its objects (`git clone --filter=…`): git fetches one when it is asked for, the analyzer never does. */
export function isPartialClone(root: string): boolean {
  try {
    return gitConfigEntries(root).some((e) => e.key === "extensions.partialclone" || (e.key.endsWith(".promisor") && !/^(?:false|no|off|0)$/i.test(e.value)));
  } catch {
    return false;
  }
}

/** What to do about a partial clone, for a message to the user. */
export const PARTIAL_CLONE_ADVICE = "This is a partial clone, and the analyzer never fetches what it lacks: `git fetch --refetch --no-filter` completes it (git 2.36 or later).";

/** git's message for an object that is not there: blob or commit, then tree. */
const MISSING_OBJECT = /lazy fetching disabled|promisor remote|bad tree object|unable to read tree/i;

/** True when a git that failed with `message` lacked an object a partial clone at `root` left out. */
export function lacksObject(message: string, root: string): boolean {
  return MISSING_OBJECT.test(message) && isPartialClone(root);
}

/**
 * The variables that tie a git process to one repository, whatever `-C` names: git sets them for every
 * hook it runs, so a CLI started from a hook would read the repository, index or objects of that commit
 * instead of its own folder's. The list is `git rev-parse --local-env-vars` without `GIT_CONFIG_COUNT`
 * and `GIT_CONFIG_PARAMETERS`, which carry settings of the user (`safe.directory` in a container) and
 * name no repository, and with `GIT_DIFF_OPTS`, whose context size beats a diff's own `-U0`.
 */
export const LOCAL_GIT_VARIABLES: readonly string[] = [
  "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_PREFIX",
  "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_CONFIG", "GIT_IMPLICIT_WORK_TREE",
  "GIT_GRAFT_FILE", "GIT_SHALLOW_FILE", "GIT_NO_REPLACE_OBJECTS", "GIT_REPLACE_REF_BASE", "GIT_DIFF_OPTS",
];

/** A copy of `env` without {@link LOCAL_GIT_VARIABLES}; Windows reads names in any case, so they go in any case there. */
export function withoutLocalGitVariables(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  const local = (name: string) => LOCAL_GIT_VARIABLES.includes(platform === "win32" ? name.toUpperCase() : name);
  return Object.fromEntries(Object.entries(env).filter(([name]) => !local(name)));
}

/**
 * The environment of every git: the repository is the one of the folder named
 * ({@link withoutLocalGitVariables}), no prompt, and no transport. A partial clone would otherwise fetch an
 * object it lacks by running what its config names (an `ext::` address, `core.sshCommand`, a remote's
 * `uploadpack`); the analyzer never fetches, so a missing object stays missing. `GIT_NO_LAZY_FETCH` says so
 * to git 2.45 and later, the empty `GIT_ALLOW_PROTOCOL` list, which no config overrides, to older ones.
 */
function gitEnv(): NodeJS.ProcessEnv {
  return { ...withoutLocalGitVariables(process.env), GIT_TERMINAL_PROMPT: "0", GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "", [EMPTY_VAR]: "" };
}

/**
 * git's absolute path on Windows, where a bare `git` is looked up in the working directory before PATH:
 * a `git.exe` in the analyzed folder would run. Null when no absolute PATH entry has one.
 */
export function gitOnWindowsPath(pathVar: string | undefined, isFile: (p: string) => boolean): string | null {
  for (const raw of (pathVar ?? "").split(";")) {
    const dir = raw.trim().replace(/^"(.*)"$/, "$1");
    // `\tools` and `C:tools` depend on the current drive and folder.
    if (!/^(?:[A-Za-z]:[\\/]|\\\\)/.test(dir)) continue;
    const candidate = win32.join(dir, "git.exe");
    if (isFile(candidate)) return candidate;
  }
  return null;
}

let windowsGit: string | undefined;

/** The git to run: `$CLARIFYDOC_GIT`, else the one on PATH. */
function gitProgram(): string {
  if (process.env.CLARIFYDOC_GIT) return process.env.CLARIFYDOC_GIT;
  if (process.platform !== "win32") return "git";
  // Not on PATH: name a place outside the working directory, so that the call fails as "not found".
  windowsGit ??= gitOnWindowsPath(process.env.PATH, (p) => statSync(p, { throwIfNoEntry: false })?.isFile() ?? false) ?? join(dirname(process.execPath), "git.exe");
  return windowsGit;
}

export interface GitCallOptions {
  /** Default: no limit. */
  timeoutMs?: number;
  /** Default: 64 MB. */
  maxBuffer?: number;
  /** The git binary; default `$CLARIFYDOC_GIT`, then the one on PATH. */
  bin?: string;
  /** The command writes files of a commit into a folder (`reset --hard`): see {@link namedOverrides}. */
  checkout?: boolean;
  /** `root` is a scratch folder of ours: no repository around it is looked for, so its config is never read. */
  outsideRepository?: boolean;
}

/** The program, arguments and environment of `git -C root …args`, with everything the repository could run switched off. */
function gitCall(root: string, args: readonly string[], opts: GitCallOptions): { bin: string; args: string[]; env: NodeJS.ProcessEnv } {
  const bin = opts.bin ?? gitProgram();
  const env = gitEnv();
  if (opts.outsideRepository) env.GIT_CEILING_DIRECTORIES = dirname(root);
  const [command = "", ...rest] = args;
  // `rev-parse --git-path hooks` answers with the user's `core.hooksPath`, so the config is left alone there.
  if (READS_NO_CONTENT.has(command)) return { bin, args: [...GIT_SAFE_CONFIG, "-C", root, ...args], env };
  const named = opts.outsideRepository ? [] : namedOverrides(readConfigEntries(bin, root), opts.checkout);
  // Both start a `git status` in every checked-out submodule, where the submodule's own config names the
  // filters. Its uncommitted edits are asked for apart, with that config read (git-submodules.ts).
  const submodules = command === "status" || command === "diff" ? ["--ignore-submodules=dirty"] : [];
  return { bin, args: [...GIT_SAFE_CONFIG, ...NO_HOOK_FILES, ...named, "-C", root, command, ...submodules, ...rest], env };
}

/** Runs `git -C root …args` safely; rejects with git's message when it fails, cannot start or runs out of time. */
export async function execGit(root: string, args: readonly string[], opts: GitCallOptions & { /** An exit code that is an answer, not a failure. */ okCode?: number } = {}): Promise<{ stdout: string; stderr: string }> {
  const call = gitCall(root, args, opts);
  const failed = (message: string) => new Error(lacksObject(message, root) ? `${message}\n${PARTIAL_CLONE_ADVICE}` : message);
  return new Promise((resolve, reject) => {
    execFile(call.bin, call.args, { encoding: "utf8", env: call.env, timeout: opts.timeoutMs ?? 0, maxBuffer: opts.maxBuffer ?? 64 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) =>
      err && !(opts.okCode !== undefined && Number(err.code) === opts.okCode) ? reject(failed((stderr || err.message).trim())) : resolve({ stdout, stderr }),
    );
  });
}

/** {@link execGit} for a caller that cannot wait: git's stdout, or a throw. */
export function execGitSync(root: string, args: readonly string[], opts: GitCallOptions = {}): string {
  const call = gitCall(root, args, opts);
  return execFileSync(call.bin, call.args, { encoding: "utf8", env: call.env, timeout: opts.timeoutMs, maxBuffer: opts.maxBuffer ?? 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
}

/** {@link execGit} for a command that reads `input` and answers in bytes; null when git is missing or fails. */
export async function gitBytes(root: string, args: readonly string[], input: string, opts: GitCallOptions = {}): Promise<Buffer | null> {
  return new Promise<Buffer>((resolve, reject) => {
    const call = gitCall(root, args, opts);
    const child = execFile(call.bin, call.args, { encoding: "buffer", env: call.env, timeout: opts.timeoutMs ?? 0, maxBuffer: opts.maxBuffer ?? 64 * 1024 * 1024, windowsHide: true }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
    // Git gone before it read the input: the callback above reports it.
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  }).catch(() => null);
}

/** {@link execGit} for a caller that reads the output, and what git says of a failure, as they come. */
export function spawnGit(root: string, args: readonly string[], opts: GitCallOptions = {}): ChildProcessByStdio<null, Readable, Readable> {
  const call = gitCall(root, args, opts);
  return spawn(call.bin, call.args, { env: call.env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
}

/** A git command's stdout, run safely under a timeout; null when git is missing, fails or times out. */
export async function gitText(root: string, args: readonly string[], timeoutMs = 3000): Promise<string | null> {
  return execGit(root, args, { timeoutMs }).then((r) => r.stdout, () => null);
}

/**
 * A revision, branch or range that came from a caller (a `--base` flag, an MCP argument, a forge's
 * pull request) read as a ref and never as a git option: a value that starts with `-` is refused
 * (`--output=<file>` would make `git diff` write a file, `--exec=…` and `-p` change what it does),
 * as is one holding a NUL or a line break. `what` names the argument in the error. Every git call
 * that takes such a value passes it through here, and puts `--end-of-options` in front of it
 * where git reads one (`diff`, `rev-parse`, `log`; see {@link gitEndOfOptions}); a test in
 * `git-safe.test.ts` fails on a source file that spawns git without it.
 */
export function assertGitRef(value: string, what = "ref"): string {
  if (value.startsWith("-")) throw new Error(`${what} "${value}" starts with "-": a git ref cannot be an option`);
  if (/[\0\r\n]/.test(value)) throw new Error(`${what} holds a control character: not a git ref`);
  return value;
}

/** Ends the options of a git command: what follows is a revision, never a flag (git 2.24 and later). */
export const GIT_END_OF_OPTIONS = "--end-of-options";

/** `[GIT_END_OF_OPTIONS]` for a `git version` text of 2.24 or later, else `[]`; an unreadable version gives `[]`. */
export function endOfOptionsFor(versionText: string | null): string[] {
  const m = /(\d+)\.(\d+)/.exec(versionText ?? "");
  if (!m) return [];
  const [major, minor] = [Number(m[1]), Number(m[2])];
  return major > 2 || (major === 2 && minor >= 24) ? [GIT_END_OF_OPTIONS] : [];
}

let endOfOptionsProbe: Promise<string[]> | undefined;

/**
 * What goes before a caller's ref: `--end-of-options` when the installed git reads it, nothing on git
 * before 2.24 (the refusal in {@link assertGitRef} alone closes the injection there). One `git version`
 * per process, asked only by the diff, impact and base-ref paths.
 */
export function gitEndOfOptions(): Promise<string[]> {
  endOfOptionsProbe ??= new Promise((resolve) => {
    execFile(gitProgram(), ["version"], { timeout: 5000, windowsHide: true }, (err, out) =>
      resolve(err ? [] : endOfOptionsFor(out.toString())),
    );
  });
  return endOfOptionsProbe;
}
