/**
 * The files a Rust file loads, as `FileAnalysis.pathReferences` states them: written by `extractRustModuleRefs`, read by
 * `parseModuleRef`. The dialect, each file relative to the declaring file's directory:
 *
 *   - `mod:<name>`: a `mod name;`, nested under inline modules as `mod:outer/name`;
 *   - `path:<file>`: a `#[path = "…"]` on one, also inside a `cfg_attr`;
 *   - `include:<file>`: an `include!("…")` of a `.rs` file;
 *   - `include:/<file>`: one below the crate's own directory (`concat!(env!("CARGO_MANIFEST_DIR"), "/…")`), see `includedFile`.
 *
 * Leaf code.
 */
import { ancestorDirs } from "../shared/path-utils.js";
import { join as normalizedJoin } from "./foreign-bindings.js";

/** A `pathReferences` entry read back; null for one in no form above. */
export function parseModuleRef(ref: string): { kind: "mod" | "path" | "include"; target: string } | null {
  const m = /^(mod|path|include):(.*)$/s.exec(ref);
  return m ? { kind: m[1] as "mod" | "path" | "include", target: m[2]! } : null;
}

/** The file an `include` target of `parseModuleRef` names, read in a file of directory `dir`; null for a crate path no directory above answers. */
export function includedFile(dir: string, target: string, has: (file: string) => boolean): string | null {
  if (!target.startsWith("/")) return normalizedJoin(dir, target);
  for (const above of [dir, ...ancestorDirs(dir)]) {
    const file = normalizedJoin(above, target);
    if (has(file)) return file;
  }
  return null;
}

/** The lines an `include!` is read over. */
const INCLUDE_LINES = 8;

/** An `include!` and its argument: the path, or `concat!(env!("CARGO_MANIFEST_DIR"), "/src/pitch.rs")`. */
const INCLUDED = /\binclude!\s*[({[]\s*(?:"([^"\n]+\.rs)"|concat!\s*[({[]\s*env!\s*\(\s*"CARGO_MANIFEST_DIR"\s*\)\s*,\s*"\/([^"\n]+\.rs)")/g;

/** What a line writes that states a reference; most files hold none. */
const REFERENCE = /\bmod\s+(?:r#)?[A-Za-z_]\w*\s*;|\binclude!/;

/**
 * `mod name;` declarations (not inline `mod name { … }` blocks), with the inline modules they sit in, plus
 * `#[path = "…"]` overrides and `include!`. A path a `cfg_attr` states holds under its condition only, so it stands
 * beside `mod:name`. A `#[path = "dir"]` on an inline module names the directory of the modules inside it, whose two
 * possible files are both written.
 */
export function extractRustModuleRefs(lines: string[]): string[] {
  if (!lines.some((l) => REFERENCE.test(l))) return [];
  const out: string[] = [];
  let pendingPath: string | null = null;
  let conditionalPaths: string[] = [];
  // The attribute being read, which may be written over several lines, and its open brackets.
  let attribute = "";
  let brackets = 0;
  // Inline modules currently open, with the brace depth each opened at and the directory a `#[path]` gave it.
  const inline: Array<{ name: string; depth: number; dir?: string }> = [];
  let depth = 0;
  for (const [at, raw] of lines.entries()) {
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
    // Several declarations may share a line (`mod pitch; mod stand;`).
    let rest = line;
    let declared = false;
    for (let decl; (decl = /^(?:#\[[^\]]*\]\s*)*(?:pub(?:\s*\([^)]*\))?\s+)?mod\s+(?:r#)?([A-Za-z_]\w*)\s*(;|\{)/.exec(rest)); ) {
      declared = true;
      rest = decl[2] === ";" ? rest.slice(decl[0].length).trim() : "";
      const dir = inline.at(-1)?.dir;
      if (dir !== undefined && decl[2] === ";") {
        for (const path of conditionalPaths) out.push(`path:${dir}/${path}`);
        if (pendingPath) out.push(`path:${dir}/${pendingPath}`);
        else out.push(`path:${dir}/${decl[1]}.rs`, `path:${dir}/${decl[1]}/mod.rs`);
      } else if (decl[2] === ";") {
        const prefix = inline.map((m) => m.name).join("/");
        for (const path of conditionalPaths) out.push(`path:${path}`);
        out.push(pendingPath ? `path:${pendingPath}` : `mod:${prefix ? `${prefix}/` : ""}${decl[1]}`);
      } else {
        const own = pendingPath ?? (dir === undefined ? undefined : decl[1]!);
        // Under an inline module without a path the directory depends on the file's place, which this text does not tell.
        const placed = own !== undefined && (dir !== undefined || inline.length === 0);
        inline.push({ name: decl[1]!, depth, ...(placed ? { dir: dir === undefined ? own : `${dir}/${own}` } : {}) });
      }
      pendingPath = null;
      conditionalPaths = [];
    }
    if (!declared && line && !inAttribute) {
      // An attribute applies to the next item only.
      pendingPath = null;
      conditionalPaths = [];
    }
    if (line.includes("include!")) {
      for (const inc of lines.slice(at, at + INCLUDE_LINES).join("\n").matchAll(INCLUDED)) {
        if (inc.index < raw.length) out.push(inc[1] ? `include:${inc[1]}` : `include:/${inc[2]}`);
      }
    }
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
