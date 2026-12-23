/**
 * The files a Rust file loads, as `FileAnalysis.pathReferences` states them: written by `extractRustModuleRefs`, read by
 * `parseModuleRef`. The dialect, each file relative to the declaring file's directory:
 *
 *   - `mod:<name>`: a `mod name;`, nested under inline modules as `mod:outer/name`;
 *   - `path:<file>`: a `#[path = "…"]` on one, also inside a `cfg_attr`;
 *   - `include:<file>`: an `include!("…")` of a `.rs` file.
 *
 * Leaf code.
 */

/** A `pathReferences` entry read back; null for one in no form above. */
export function parseModuleRef(ref: string): { kind: "mod" | "path" | "include"; target: string } | null {
  const m = /^(mod|path|include):(.*)$/s.exec(ref);
  return m ? { kind: m[1] as "mod" | "path" | "include", target: m[2]! } : null;
}

/** What a line writes that states a reference; most files hold none. */
const REFERENCE = /\bmod\s+(?:r#)?[A-Za-z_]\w*\s*;|\binclude!/;

/**
 * `mod name;` declarations (not inline `mod name { … }` blocks), with the inline modules they sit in, plus
 * `#[path = "…"]` overrides and `include!`. A path a `cfg_attr` states holds under its condition only, so it stands
 * beside `mod:name`.
 */
export function extractRustModuleRefs(lines: string[]): string[] {
  if (!lines.some((l) => REFERENCE.test(l))) return [];
  const out: string[] = [];
  let pendingPath: string | null = null;
  let conditionalPaths: string[] = [];
  // The attribute being read, which may be written over several lines, and its open brackets.
  let attribute = "";
  let brackets = 0;
  // Inline modules currently open, with the brace depth each opened at.
  const inline: Array<{ name: string; depth: number }> = [];
  let depth = 0;
  for (const raw of lines) {
    const line = stripCommentsAndStrings(raw).trim();
    const original = raw.trim();
    const inAttribute = brackets > 0 || line.startsWith("#[");
    if (inAttribute) {
      attribute += `${original} `;
      for (const ch of line) {
        if (ch === "[") brackets++;
        else if (ch === "]") brackets--;
      }
      if (brackets <= 0) {
        const attr = /#\[\s*path\s*=\s*"([^"]+)"\s*\]/.exec(attribute);
        if (attr) pendingPath = attr[1]!;
        if (/#\[\s*cfg_attr\b/.test(attribute)) {
          for (const m of attribute.matchAll(/,\s*path\s*=\s*"([^"]+\.rs)"/g)) conditionalPaths.push(m[1]!);
        }
        attribute = "";
        brackets = 0;
      }
    }
    const decl = /^(?:#\[[^\]]*\]\s*)*(?:pub(?:\s*\([^)]*\))?\s+)?mod\s+(?:r#)?([A-Za-z_]\w*)\s*(;|\{)/.exec(line);
    if (decl) {
      if (decl[2] === ";") {
        const prefix = inline.map((m) => m.name).join("/");
        for (const path of conditionalPaths) out.push(`path:${path}`);
        out.push(pendingPath ? `path:${pendingPath}` : `mod:${prefix ? `${prefix}/` : ""}${decl[1]}`);
      } else {
        inline.push({ name: decl[1]!, depth });
      }
      pendingPath = null;
      conditionalPaths = [];
    } else if (line && !inAttribute) {
      // An attribute applies to the next item only.
      pendingPath = null;
      conditionalPaths = [];
    }
    for (const inc of original.matchAll(/\binclude!\s*\(\s*"([^"]+\.rs)"\s*\)/g)) out.push(`include:${inc[1]}`);
    for (const ch of line) {
      if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        while (inline.length > 0 && depth <= inline[inline.length - 1]!.depth) inline.pop();
      }
    }
  }
  return [...new Set(out)];
}

/** Line comments and string/char literal bodies removed, so their braces don't count. */
function stripCommentsAndStrings(line: string): string {
  return line
    .replace(/"(?:[^"\\]|\\.)*"/g, '""')
    .replace(/'(?:[^'\\]|\\.)'/g, "''")
    .replace(/\/\/.*$/, "");
}
