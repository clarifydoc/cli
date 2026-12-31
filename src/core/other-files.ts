import { readdirSync, readFileSync, statSync } from "node:fs";
import { relative } from "node:path";
import { shebangScriptAt } from "./file-discovery.js";
import { insideRoot } from "./inside-root.js";

/** What a file says of other files of the project: the text of a helper it loads, the scripts of a folder it names. */

const MAX_BYTES = 256 * 1024;
const MAX_DIR_ENTRIES = 5000;

/**
 * What a file or a folder said when last read, valid only while its mtime and size are the same: the files of a
 * project ask for the same helper and folders, and each more than once (its stamp, its reading). An entry is checked against the
 * file system on every use, so none survives a change or leaks from one run into the next; the cache is bounded, in its
 * entries and in the characters of its texts.
 */
const MEMO_LIMIT = 400;
const MEMO_CHARS = 8 * 1024 * 1024;
const textMemo = new Map<string, { key: string; text: string | null }>();
const folderMemo = new Map<string, { key: string; names: string[] }>();
function remember<T>(memo: Map<string, T>, abs: string, entry: T): void {
  if (memo.size >= MEMO_LIMIT) memo.clear();
  memo.set(abs, entry);
}

/** The text of a file, or null where there is none, it cannot be read or it is larger than a helper is. */
export function readText(abs: string): string | null {
  try {
    const st = statSync(abs);
    const key = `${st.mtimeMs}:${st.size}`;
    const hit = textMemo.get(abs);
    if (hit?.key === key) return hit.text;
    const text = st.size > MAX_BYTES ? null : readFileSync(abs, "utf8");
    const held = [...textMemo.values(), { text }].reduce((sum, known) => sum + (known.text?.length ?? 0), 0);
    if (held > MEMO_CHARS) textMemo.clear();
    remember(textMemo, abs, { key, text });
    return text;
  } catch {
    return null;
  }
}

/**
 * The names of the scripts discovery reads in a folder: a regular file whose `#!` line names a declared interpreter,
 * in a script folder. A file of any other kind is never analyzed, so a command naming it would be a dangling edge.
 * The listing is memoised by the folder's mtime; the first bytes of each file are judged on every use.
 */
export function scriptNames(projectRoot: string, folder: string, abs: string): string[] {
  const key = `${statSync(abs).mtimeMs}`;
  let names = folderMemo.get(abs)?.key === key ? folderMemo.get(abs)!.names : null;
  if (!names) {
    names = readdirSync(abs, { withFileTypes: true })
      .filter((e) => e.isFile() && /^[\w.+-]+$/.test(e.name))
      .map((e) => e.name)
      .sort()
      .slice(0, MAX_DIR_ENTRIES);
    remember(folderMemo, abs, { key, names });
  }
  return names.filter((name) => shebangScriptAt(projectRoot, folder === "." || folder === "" ? name : `${folder}/${name}`) !== null);
}

/**
 * What the reading of a file is told of another one that it asks for by its path from the root, or null where there is
 * nothing to tell: the text of a file, or, for a path that ends in `/`, the paths of the scripts in that folder, each on
 * a line. Those are from the root, whichever way the file goes to the folder. The path is one that the file wrote, so it
 * may not leave the root.
 */
export function readOther(projectRoot: string, path: string): string | null {
  const folder = path.endsWith("/") ? path.slice(0, -1) : undefined;
  const abs = insideRoot(projectRoot, folder ?? path);
  if (!abs) return null;
  if (folder === undefined) return readText(abs);
  try {
    const from = relative(projectRoot, abs).split("\\").join("/");
    return scriptNames(projectRoot, folder, abs).map((name) => (from ? `${from}/${name}` : name)).join("\n");
  } catch {
    return null;
  }
}
