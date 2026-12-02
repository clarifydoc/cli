/**
 * The fragment files a C-family file includes (`includedFragments`): `#include "league/clubs.def"` names an X-macro
 * table, `#include "body.inc"` a piece of code spliced in. A leaf module — discovery calls it before any plugin loads.
 */

/** Extensions read only where something includes them: `.def` tables and `.inc` bodies. */
export const FRAGMENT_EXTENSIONS: readonly string[] = [".inc", ".def"];

/** Tables of macro calls (`CLUB(Rovers, 1902)`), not code. */
export const FRAGMENT_DATA_EXTENSIONS: readonly string[] = [".def"];

/**
 * Every path `text` writes in an `#include` of `extension`, as written. Anchored to the line start with horizontal
 * whitespace only, so a long run of spaces is read once; a line without the extension is never matched.
 */
export function includedFragmentPaths(text: string, extension: string): string[] {
  if (!text.includes(extension)) return [];
  const out: string[] = [];
  const re = /^[ \t]*#[ \t]*(?:include|import)[ \t]*[<"]([^>"\r\n]+)[>"]/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const path = m[1]!.trim();
    if (path.toLowerCase().endsWith(extension)) out.push(path);
  }
  return out;
}
