import type { FilePathRead } from "../../../types/analysis.js";

const MACROS = new Set(["include_str", "include_bytes", "include"]);

/**
 * Files a Rust source embeds at compile time by a string literal: `include_str!("../data/banner.txt")`,
 * `include_bytes!("logo.png")` and `include!("table.inc")`, each read relative to the declaring file's directory
 * (`anchor: "file"`, `embedded`). `include!("x.rs")` names a module file (reachability.ts reads it), so it is no
 * embedded file here. `include_str!(concat!(env!("OUT_DIR"), "/x"))` and any other argument that is not one plain
 * string literal states nothing; the macro name in a comment or a string is no use of it.
 */
export function extractRustEmbeddedFiles(source: string): FilePathRead[] {
  if (!source.includes("include")) return [];
  const out: FilePathRead[] = [];
  const n = source.length;
  let i = 0;
  let line = 1;
  const isIdent = (c: string | undefined): boolean => c !== undefined && /[A-Za-z0-9_]/.test(c);
  while (i < n) {
    const c = source[i]!;
    if (c === "\n") { line++; i++; continue; }
    if (c === "/" && source[i + 1] === "/") {
      while (i < n && source[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && source[i + 1] === "*") {
      let depth = 1;
      i += 2;
      while (i < n && depth > 0) {
        if (source[i] === "/" && source[i + 1] === "*") { depth++; i += 2; }
        else if (source[i] === "*" && source[i + 1] === "/") { depth--; i += 2; }
        else { if (source[i] === "\n") line++; i++; }
      }
      continue;
    }
    if (c === "r" && !isIdent(source[i - 1]) && /^r#*"/.test(source.slice(i, i + 40))) {
      const hashes = /^r(#*)"/.exec(source.slice(i, i + 40))![1]!;
      const close = `"${hashes}`;
      const end = source.indexOf(close, i + 2 + hashes.length);
      const stop = end < 0 ? n : end + close.length;
      for (let k = i; k < stop; k++) if (source[k] === "\n") line++;
      i = stop;
      continue;
    }
    if (c === '"') {
      i++;
      while (i < n && source[i] !== '"') {
        if (source[i] === "\\") i++;
        if (source[i] === "\n") line++;
        i++;
      }
      i++;
      continue;
    }
    if (c === "'") {
      // A character literal (`'"'`, `'\''`) opens no string; a lifetime (`'a`) is code.
      const m = /^'(?:[^'\\\n]|\\[^\n]{1,10}?)'/.exec(source.slice(i, i + 14));
      i += m ? m[0].length : 1;
      continue;
    }
    if (/[A-Za-z_]/.test(c) && !isIdent(source[i - 1])) {
      let j = i;
      while (j < n && isIdent(source[j])) j++;
      const name = source.slice(i, j);
      if (MACROS.has(name)) {
        const m = /^[ \t\r\n]*![ \t\r\n]*\([ \t\r\n]*"((?:[^"\\\n])+)"[ \t\r\n]*,?[ \t\r\n]*\)/.exec(source.slice(j, j + 600));
        if (m && !(name === "include" && /\.rs$/i.test(m[1]!)) && !m[1]!.includes("\\")) {
          out.push({ parts: [m[1]!], line, anchor: "file", embedded: true });
        }
      }
      i = j;
      continue;
    }
    i++;
  }
  return out;
}
