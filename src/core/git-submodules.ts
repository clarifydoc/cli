import { existsSync } from "fs";
import { lstat, readFile, realpath } from "fs/promises";
import { dirname, join, relative, resolve } from "path";
import { gitConfigEntries, gitText } from "./git-safe.js";
import { insideRoot } from "./inside-root.js";

/**
 * What git says about submodules when nobody keeps it from looking inside them. `git status` and
 * `git diff` start a git in each one, where the submodule's own config names the content filters;
 * git-safe.ts forbids that with an option that also overrides the user's `ignore` settings. So this
 * asks each submodule on its own, its config read like any other, and applies those settings.
 */
export interface SubmoduleChanges {
  /** Checked-out submodules with uncommitted edits to tracked files, their own submodules included. */
  dirty: string[];
  /** Submodules set to `ignore = all`: git lists no change of theirs, a new commit neither. */
  ignored: ReadonlySet<string>;
}

/**
 * The state of the submodules around `projectRoot`. One whose status cannot be read counts as edited:
 * nobody can say that it is not. A repository without a `.gitmodules` file is taken to have none.
 *
 * @param opts.from - What the paths are relative to, posix: the project's folder (default; submodules
 *   outside it are left out, as `--relative` does), or the repository's top.
 * @param opts.look - False to leave `dirty` empty: the index alone is compared.
 */
export async function submoduleChanges(projectRoot: string, opts: { from?: "project" | "top"; look?: boolean } = {}): Promise<SubmoduleChanges> {
  return changesIn(projectRoot, opts, new Set());
}

/** @param seen - Real paths already asked, so that no spelling of a folder is entered twice. */
async function changesIn(projectRoot: string, opts: { from?: "project" | "top"; look?: boolean }, seen: Set<string>): Promise<SubmoduleChanges> {
  const root = resolve(projectRoot);
  const top = repositoryTop(root);
  const modes = top ? await ignoreModes(top) : new Map<string, string>();
  const relativeTo = (path: string) => (opts.from === "top" ? path : relative(root, join(top!, path)).split("\\").join("/"));
  const inside = (path: string) => path !== "" && path !== ".." && !path.startsWith("../");
  const ignored = new Set([...modes].filter(([, mode]) => mode === "all").map(([path]) => relativeTo(path)));
  const dirty: string[] = [];
  const look = async (path: string) => {
    const dir = await checkedOutAt(top!, path);
    if (!dir || seen.has(dir)) return;
    seen.add(dir);
    if ((await uncommittedIn(dir, seen))?.size !== 0) dirty.push(relativeTo(path));
  };
  const asked = opts.look === false ? [] : [...modes].filter(([path, mode]) => mode !== "all" && mode !== "dirty" && inside(relativeTo(path))).map(([path]) => path);
  for (let i = 0; i < asked.length; i += 8) await Promise.all(asked.slice(i, i + 8).map(look));
  return { dirty: dirty.sort(), ignored };
}

/** The tracked paths `git status` lists as changed in the repository around `dir`, relative to its top; null when it does not say. */
export async function uncommittedPaths(dir: string): Promise<Set<string> | null> {
  return uncommittedIn(dir, new Set());
}

async function uncommittedIn(dir: string, seen: Set<string>): Promise<Set<string> | null> {
  const status = await gitText(dir, ["status", "--porcelain", "-z", "--untracked-files=no"], 10_000);
  if (status === null) return null;
  const { dirty, ignored } = await changesIn(dir, { from: "top" }, seen);
  const paths = new Set<string>(dirty);
  const rows = status.split("\0");
  for (let i = 0; i < rows.length; i++) {
    // `XY <path>`: X compares the index with the commit, Y the files with the index. A move is followed by its old path.
    const row = rows[i]!;
    if (!row) continue;
    const path = row.slice(3);
    if (/[RC]/.test(row.slice(0, 2))) i++;
    // `ignore = all` hides the submodule's own commit; one that is staged is listed all the same.
    if (row[0] === " " && ignored.has(path)) continue;
    paths.add(path);
  }
  return paths;
}

/** Each submodule of the index (mode 160000) with the `ignore` setting git applies to it, `""` for none. */
async function ignoreModes(top: string): Promise<Map<string, string>> {
  const modes = new Map<string, string>();
  const file = join(top, ".gitmodules");
  // git follows no link here either.
  if (!(await lstat(file).catch(() => null))?.isFile()) return modes;
  const index = await gitText(top, ["ls-files", "--stage", "-z"], 10_000);
  const paths = (index ?? "").split("\0").filter((e) => e.startsWith("160000 ")).map((e) => e.slice(e.indexOf("\t") + 1));
  if (paths.length === 0) return modes;
  let config: ReturnType<typeof gitConfigEntries>;
  try {
    config = gitConfigEntries(top);
  } catch {
    // Unreadable: no git command answers here, so there is no setting to apply.
    config = [];
  }
  // The last one written wins, as git reads it.
  const set = new Map(config.map((e) => [e.key, e.value]));
  const byDefault = set.get("diff.ignoresubmodules") ?? "";
  const nameOf = new Map<string, string>();
  const written = new Map<string, string>();
  // `submodule.<name>.<setting>`: the settings go by name, so the file is read only when one is made.
  if (config.some((e) => e.key.startsWith("submodule.")) || /ignore/i.test(await readFile(file, "utf8").catch(() => ""))) {
    const out = await gitText(top, ["config", "-z", "--no-includes", "-f", file, "--get-regexp", "^submodule[.].*[.](path|ignore)$"], 5000);
    for (const entry of (out ?? "").split("\0")) {
      const [, name, setting, value] = /^submodule\.([^]*)\.(path|ignore)\n([^]*)$/.exec(entry) ?? [];
      if (setting === "path") nameOf.set(value!, name!);
      else if (setting === "ignore") written.set(name!, value!);
    }
  }
  for (const path of paths) {
    const name = nameOf.get(path);
    // The user's config comes before the file the repository carries.
    modes.set(path, (name === undefined ? undefined : set.get(`submodule.${name}.ignore`) ?? written.get(name)) ?? byDefault);
  }
  return modes;
}

/**
 * The real path of the submodule checked out at `path`, or null. Nothing is entered through a link: git
 * sees a changed file there, not a submodule, and a link back to a folder above would be followed for ever.
 */
async function checkedOutAt(top: string, path: string): Promise<string | null> {
  const dir = insideRoot(top, path);
  if (!dir || dir === resolve(top)) return null;
  for (let d = dir; d !== resolve(top); d = dirname(d)) if (!(await lstat(d).catch(() => null))?.isDirectory()) return null;
  return existsSync(join(dir, ".git")) ? realpath(dir).catch(() => null) : null;
}

/** The nearest folder at or above `dir` that holds a `.git`. */
function repositoryTop(dir: string): string | null {
  for (let d = dir; ; d = dirname(d)) {
    if (existsSync(join(d, ".git"))) return d;
    if (dirname(d) === d) return null;
  }
}
