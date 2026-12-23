import { GIT_SAFE_DIFF, assertGitRef, execGit, gitBytes, gitEndOfOptions, gitText } from "./git-safe.js";
import { submoduleChanges, type SubmoduleChanges } from "./git-submodules.js";
import { insideRoot } from "./inside-root.js";

/** A file git reads as moved: `from` is gone (its importers now import nothing), `to` is new. */
export interface RenamedFile {
  from: string;
  to: string;
  /** Git's similarity score, 0-100 (100 = identical content). */
  similarity: number;
}

/**
 * Reads `git diff --name-status -z` output strictly: NUL-separated tokens, a status then one path (two for a
 * rename). A path that is absolute or leaves the root (`insideRoot`) is dropped, a row it breaks with it.
 */
export function parseNameStatusZ(out: string, root: string): { files: string[]; added: string[]; renamed: RenamedFile[] } {
  const tokens = out.split("\0");
  const files: string[] = [];
  const added: string[] = [];
  const renamed: RenamedFile[] = [];
  const ok = (p: string | undefined): p is string => !!p && insideRoot(root, p) !== null;
  for (let i = 0; i < tokens.length; i++) {
    const status = tokens[i]!;
    if (!status) continue;
    const kind = status[0]!;
    if (kind === "R" || kind === "C") {
      const from = tokens[i + 1];
      const to = tokens[i + 2];
      i += 2;
      if (kind === "C") {
        // A copy leaves the source in place: only the new path is a change.
        if (ok(to)) { files.push(to); added.push(to); }
      } else if (ok(from) && ok(to)) {
        files.push(from, to);
        added.push(to);
        renamed.push({ from, to, similarity: Number(status.slice(1)) || 0 });
      } else {
        // One end refused: the other still counts as the plain change it is.
        if (ok(from)) files.push(from);
        if (ok(to)) { files.push(to); added.push(to); }
      }
      continue;
    }
    const path = tokens[++i];
    if (!ok(path)) continue;
    files.push(path);
    if (kind === "A") added.push(path);
  }
  return { files, added, renamed };
}

/**
 * Changed files via git, project-relative (matching the analysis `files[]`).
 * `-C root` + `--relative` scope the diff to the analyzed directory even when
 * it sits below the repository root. Default mode diffs the WORKING TREE
 * against `base` and appends untracked files; `--staged` diffs the index.
 *
 * Renames are read from `--name-status -z --find-renames` (pinned, so the user's `diff.renames` never
 * decides): a moved file lists both its old path (`files`, so its importers are charged as for a deletion) and
 * its new one (`files` and `added`), and is stated once in `renamed`. When git skipped exhaustive rename
 * detection (`diff.renameLimit`) `notes` says the list is incomplete; that never fails the call.
 *
 * Shared by the `impact` CLI command and the MCP server's impact tool.
 */
export async function gitChangedFiles(
  root: string,
  opts: { base?: string; staged?: boolean } = {},
): Promise<{ files: string[]; label: string; added: string[]; renamed: RenamedFile[]; notes: string[]; submodules: SubmoduleChanges }> {
  const split = (out: string): string[] =>
    out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  const label = opts.staged ? "staged" : assertGitRef(opts.base ?? "HEAD", "--base");
  const eoo = opts.staged ? [] : await gitEndOfOptions();
  const diff = await execGit(root, ["diff", "--name-status", "-z", "--find-renames", "--relative", ...GIT_SAFE_DIFF, ...(opts.staged ? ["--cached"] : [...eoo, label])]);
  const read = parseNameStatusZ(diff.stdout, root);
  // git is kept from looking inside a submodule: its uncommitted edits are a change too, and an ignored one is none.
  const submodules = await submoduleChanges(root, { look: !opts.staged });
  const listed = (p: string) => !submodules.ignored.has(p);
  const files = read.files.filter(listed);
  const added = read.added.filter(listed);
  const renamed = read.renamed.filter((r) => listed(r.to));
  const notes = /rename/i.test(diff.stderr) ? ["git skipped exhaustive rename detection (diff.renameLimit): a moved file may be listed as a deletion and an addition, and the rename list is incomplete"] : [];
  if (opts.staged) return { files, label, added, renamed, notes, submodules };
  files.push(...submodules.dirty.filter((p) => !files.includes(p)));
  const untracked = split((await execGit(root, ["ls-files", "--others", "--exclude-standard"])).stdout);
  // Added = what git itself calls new: files the diff against `base` adds (e.g. `git add`ed, or the new end of a
  // rename) and untracked files it does not ignore. Not filtered by language: a new README is added too.
  return { files: [...files, ...untracked], label, added: [...new Set([...added, ...untracked])], renamed, notes, submodules };
}

/** `git config user.name` at a path, or undefined when it is unset or git is missing. */
export async function gitUserName(cwd: string): Promise<string | undefined> {
  return (await gitText(cwd, ["config", "user.name"], 5000))?.trim() || undefined;
}

/**
 * The content of git objects by the ids a diff's `index` lines name, read in one `git cat-file --batch`. An id that
 * names no blob here (the working tree's own content, a submodule's commit) is left out, and every one is when git fails.
 */
export async function gitBlobs(root: string, ids: readonly string[]): Promise<Map<string, Buffer>> {
  const asked = ids.filter((id) => /^[0-9a-f]{4,64}$/.test(id));
  const out = new Map<string, Buffer>();
  if (!asked.length) return out;
  const text = await gitBytes(root, ["cat-file", "--batch"], asked.map((id) => `${id}\n`).join(""), { maxBuffer: 512 * 1024 * 1024 });
  // One answer per id, in order: `<id> blob <size>` and the bytes, or one line saying why there are none.
  for (let at = 0, i = 0; text && i < asked.length; i++) {
    const eol = text.indexOf(10, at);
    if (eol < 0) break;
    const head = /^[0-9a-f]+ (\w+) (\d+)$/.exec(text.toString("latin1", at, eol));
    at = eol + 1;
    if (!head) continue;
    const size = Number(head[2]);
    if (head[1] === "blob") out.set(asked[i]!, text.subarray(at, at + size));
    at += size + 1;
  }
  return out;
}

/**
 * The changed line ranges of the same diff `gitChangedFiles` lists, from
 * `git diff -U0 --no-renames` (a moved file reads as its old path removed and its new one added, as
 * `gitChangedFiles` charges it); an untracked file is wholly new (no ranges, so every
 * function in it counts as changed by the caller's file-level rule).
 *
 * @param opts.submodules - What `gitChangedFiles` returned for the same change, so that no submodule is asked twice.
 */
export async function gitChangedHunks(root: string, opts: { base?: string; staged?: boolean; submodules?: SubmoduleChanges } = {}): Promise<import("./changed-symbols.js").ChangedHunks> {
  const { parseUnifiedHunks } = await import("./changed-symbols.js");
  const eoo = await gitEndOfOptions();
  const { stdout } = await execGit(root, ["diff", "-U0", "--no-color", "--no-renames", ...GIT_SAFE_DIFF, "--relative", ...(opts.staged ? ["--cached"] : [...eoo, assertGitRef(opts.base ?? "HEAD", "--base")])]);
  const hunks = parseUnifiedHunks(stdout);
  // As git shows one: its `Subproject commit` line changed.
  const submodules = opts.submodules ?? (await submoduleChanges(root, { look: !opts.staged }));
  for (const p of submodules.ignored) hunks.delete(p);
  for (const p of submodules.dirty) if (!hunks.has(p)) hunks.set(p, [[1, 1]]);
  return hunks;
}
