/**
 * The own-file scan of the JavaScript reachability model (`ReachabilityModel.ownFileUses`): which unused exports the
 * file itself still reads, so dropping their `export` keeps the code compiling (`own-file-only`) rather than deleting
 * them. Comments are blanked first (string-aware), so a doc comment naming an export is no use.
 */
import { escapeRegex } from "../shared/path-utils.js";
import { blankStringAwareComments } from "../shared/text-scan.js";

/**
 * `source` with `/* *\/` and `//` comments blanked, offsets and lines kept. A string ends at its line, and a `//` opens
 * a comment only at the start or after whitespace or `;,{}()[]`, so a regex literal like `/\/\//` or a URL on a later
 * template line keeps the code after it. Strings stay: a name in a string may be a property key.
 */
export function blankJsComments(source: string): string {
  return blankStringAwareComments(source, { quotes: "\"'`", strings: "keep", stringsEndAtLine: true, lineCommentAtBoundary: true });
}

/** An export line that declares one name: `export const A`, `export declare function A`. */
const DECLARED_EXPORT_RE = /^\s*export\s+(?:declare\s+)?(?:abstract\s+)?(?:const|let|var|function\*?|class|interface|type|enum|namespace)\s+([A-Za-z_$][\w$]*)/;

/** The names of `names` the file reads outside their own declaration and export lines. */
export function ownFileUses(source: string, names: readonly string[], exportLines: ReadonlySet<number>): Set<string> {
  const lines = blankJsComments(source).split("\n");
  const used = new Set<string>();
  for (const name of names) if (referencedOutsideDeclaration(lines, name, exportLines)) used.add(name);
  return used;
}

/**
 * Whether `name` is referenced anywhere other than where it is declared or exported: an export line states its own
 * name, but may read another one after it (`export const A: B = …`).
 */
function referencedOutsideDeclaration(lines: readonly string[], name: string, exportLines: ReadonlySet<number>): boolean {
  if (name === "default" || !/^[A-Za-z_$][\w$]*$/.test(name)) return false;
  const esc = escapeRegex(name);
  const word = new RegExp(`(?<![\\w$.])${esc}(?![\\w$])`, "g");
  const decl = new RegExp(`\\b(?:const|let|var|function\\*?|class|interface|type|enum|namespace)\\s+${esc}(?![\\w$])`);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (exportLines.has(i + 1)) {
      const head = DECLARED_EXPORT_RE.exec(line);
      if (head && head[1] !== name && (line.slice(head[0].length).match(word)?.length ?? 0) > 0) return true;
      continue;
    }
    const hits = line.match(word)?.length ?? 0;
    if (hits === 0) continue;
    if (hits > (decl.test(line) ? 1 : 0)) return true;
  }
  return false;
}
