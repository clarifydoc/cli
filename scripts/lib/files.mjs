import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** The root of this package. */
export const CLI_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Whether the module at `url` is the script Node was started with, also when that was through a link. */
export function isMain(url) {
  // `node -e` has the first argument of its code there, which need not be a file.
  const [, started] = process.argv;
  return existsSync(started ?? "") && realpathSync(started) === fileURLToPath(url);
}

/** What the comment at the head of the script at `url` says, as the script's usage. */
export const usageOf = (url) => readFileSync(fileURLToPath(url), "utf8").split("/**\n")[1].split(" */")[0].replace(/^ \* ?/gm, "");

/** `file` as its path from `root`, with `/` between the folders on every system. */
export const posixFrom = (root, file) => relative(root, file).split(sep).join("/");

/** The folders that a build or an install fills. A build deletes files there while a check walks the tree. */
export const BUILT = new Set(["target", "node_modules"]);

/** Every entry under `folder`, without going into a folder with a name of `skipped`. */
export const entriesUnder = (folder, skipped = new Set()) =>
  readdirSync(folder, { withFileTypes: true })
    .filter((e) => !(e.isDirectory() && skipped.has(e.name)))
    .flatMap((e) => (e.isDirectory() ? [e, ...entriesUnder(join(e.parentPath, e.name), skipped)] : [e]));

/** Every file under `folder` whose name ends with `ending`, `skipped` as in `entriesUnder`. */
export const filesEndingWith = (folder, ending, skipped = new Set()) =>
  entriesUnder(folder, skipped)
    .filter((e) => e.isFile() && e.name.endsWith(ending))
    .map((e) => join(e.parentPath, e.name));
