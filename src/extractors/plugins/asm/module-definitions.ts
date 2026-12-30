import { readdir } from "node:fs/promises";
import { posix } from "node:path";
import { insideRoot } from "../../../core/inside-root.js";
import { readTextFile } from "../../../core/read-text-file.js";
import { folderOf } from "../shared/path-utils.js";

/**
 * Which program a source file is linked into, and what that program hands to others, as its module definition files
 * (`.def`) state: a folder that holds one is a program's, with the folders below it down to the next.
 */
export interface Program {
  /** The folder of its module definitions, from the project root. */
  folder: string;
  /** What it exports, lower-cased: the outer name and, of `KickOff = IKickOff`, the inner one. */
  exports: ReadonlySet<string>;
}

/** The statements of a module definition file. */
const STATEMENT =
  /^(NAME|LIBRARY|DESCRIPTION|EXETYPE|SUBSYSTEM|STUB|CODE|DATA|SEGMENTS|SECTIONS|HEAPSIZE|STACKSIZE|IMPORTS|EXPORTS|PROTMODE|REALMODE|VERSION|OLD|BASE|APPLOADER|VXD)\b(.*)$/i;
const EXPORT = /^"?([\w?@$]+)"?[ \t]*(?:=[ \t]*(?:\w+\.)?([\w?@$]+))?/;

/** The names a module definition file exports, lower-cased; null for text that is none (a `.def` of C macros). */
export function moduleExports(text: string): Set<string> | null {
  const names = new Set<string>();
  let isDefinition = false;
  let exporting = false;
  for (const line of text.split("\n")) {
    const comment = line.indexOf(";");
    let entry = (comment < 0 ? line : line.slice(0, comment)).trim();
    // Written on, a statement's word may be an exported name (`Data @4`); `EXPORTS` opens the list.
    const statement = STATEMENT.exec(entry);
    if (statement && !(exporting && /^[ \t]*[@=]/.test(statement[2]!))) {
      isDefinition = true;
      exporting = /^exports$/i.test(statement[1]!);
      entry = statement[2]!.trim();
    }
    if (!exporting || entry === "") continue;
    const m = EXPORT.exec(entry);
    if (!m) continue;
    names.add(m[1]!.toLowerCase());
    if (m[2]) names.add(m[2].toLowerCase());
  }
  return isDefinition ? names : null;
}

/** The program of a folder ("" for the root): the nearest at or above it that holds a module definition file. Each folder is read once. */
export function programLookup(projectRoot: string): (folder: string) => Promise<Program | null> {
  const known = new Map<string, Promise<Program | null>>();
  const own = async (folder: string): Promise<Program | null> => {
    const at = insideRoot(projectRoot, folder);
    if (!at) return null;
    let exports: Set<string> | null = null;
    const names = await readdir(at).catch(() => []);
    for (const name of names.filter((n) => /\.def$/i.test(n)).sort()) {
      const path = insideRoot(projectRoot, posix.join(folder, name));
      const stated = path && moduleExports(await readTextFile(path).catch(() => ""));
      if (stated) exports = new Set([...(exports ?? []), ...stated]);
    }
    return exports && { folder, exports };
  };
  const lookup = (folder: string): Promise<Program | null> => {
    let program = known.get(folder);
    if (!program) {
      program = own(folder).then((found) => found ?? (folder === "" ? null : lookup(folderOf(folder))));
      known.set(folder, program);
    }
    return program;
  };
  return lookup;
}
