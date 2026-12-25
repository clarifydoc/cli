import { readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";

/** `file` as its path from `root`, with `/` between the folders on every system. */
export const posixFrom = (root, file) => relative(root, file).split(sep).join("/");

/** Every file under `folder` whose name ends with `ending`. */
export const filesEndingWith = (folder, ending) =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith(ending))
    .map((e) => join(e.parentPath, e.name));
