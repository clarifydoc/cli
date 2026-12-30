import type { ImportResolveContext } from "../../../types/language-plugin.js";
import { normalizeJoin } from "../shared/path-utils.js";

/**
 * The files an assembler source includes (`include club.inc`, `%include "club.inc"`): how the include is written and
 * which file it names. A leaf module — discovery asks it before any plugin loads.
 */

/** Extensions read only where an assembler file includes them. */
export const ASM_FRAGMENT_EXTENSIONS: readonly string[] = [".inc"];

const INCLUDE = /^[ \t]*%?include[ \t]+(?:<([^>\r\n]+)>|"([^"\r\n]+)"|'([^'\r\n]+)'|([^\s;<"']+))/i;

/** The path a line's include writes, with forward slashes; null for any other line. */
export function includeOf(line: string): string | null {
  const m = INCLUDE.exec(line);
  const written = m && (m[1] ?? m[2] ?? m[3] ?? m[4]);
  return written ? written.trim().replace(/\\/g, "/") : null;
}

/** Every path `text` includes that ends with `extension`. */
export function includedAsmFragments(text: string, extension: string): string[] {
  if (!/include/i.test(text)) return [];
  const out: string[] = [];
  for (const line of text.split("\n")) {
    const path = includeOf(line);
    if (path?.toLowerCase().endsWith(extension)) out.push(path);
  }
  return out;
}

const baseName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

const byName = new WeakMap<ReadonlySet<string>, Map<string, string[]>>();

/** The files of the set by lower-cased base name, built once per set. */
function filesNamed(files: ReadonlySet<string>, name: string): readonly string[] {
  let index = byName.get(files);
  if (!index) {
    byName.set(files, (index = new Map()));
    for (const file of files) {
      const key = baseName(file).toLowerCase();
      const list = index.get(key);
      if (list) list.push(file);
      else index.set(key, [file]);
    }
  }
  return index.get(name) ?? [];
}

/** The folder of a file, "" at the root. */
export const folderOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf("/")));

/** How many leading folders two folder paths share. */
export function sharedFolders(a: string, b: string): number {
  const x = a.split("/");
  const y = b.split("/");
  let n = 0;
  while (n < x.length && n < y.length && x[n] === y[n]) n++;
  return n;
}

/**
 * The file an include written `source` means, in any letter case (these sources come from file systems that keep none):
 * the one at that path from the includer's folder; else, of the files whose path ends with it, the one sharing the most
 * folders with the includer (the include directory of its own tree). Two equally near name nothing.
 */
export function resolveAsmInclude(importingFile: string, source: string, files: ReadonlySet<string>): string | null {
  if (source.startsWith("/") || /^[A-Za-z]:/.test(source)) return null;
  const from = folderOf(importingFile);
  // `..\inc\club.inc` from a build folder one level down: the folders it climbs are the build's, the rest is the path.
  const tail = normalizeJoin("", source).toLowerCase();
  const named = filesNamed(files, baseName(tail)).filter((f) => f !== importingFile);
  const beside = normalizeJoin(from, source).toLowerCase();
  const exact = named.filter((f) => f.toLowerCase() === beside);
  if (exact.length > 0) return exact.length === 1 ? exact[0]! : null;
  let best = -1;
  let hits: string[] = [];
  for (const file of named) {
    const lower = file.toLowerCase();
    if (lower !== tail && !lower.endsWith(`/${tail}`)) continue;
    const shared = sharedFolders(from, folderOf(file));
    if (shared > best) {
      best = shared;
      hits = [file];
    } else if (shared === best) hits.push(file);
  }
  return hits.length === 1 ? hits[0]! : null;
}

/** `resolveImport` of the manifest. */
export const resolveAsmImport = (importingFile: string, source: string, _specifier: string | undefined, ctx: ImportResolveContext): string | null =>
  resolveAsmInclude(importingFile, source, ctx.files);
