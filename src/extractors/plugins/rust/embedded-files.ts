import type { FilePathRead } from "../../../types/analysis.js";
import { blankCode } from "../shared/brace-code.js";
import { RUST_LEXICON } from "./lexicon.js";

/** A use of one of the three macros, as code (`include_str!`, `include_bytes!`, `include!`). */
const MACRO_USE = /\b(include_str|include_bytes|include)[ \t\r\n]*!/g;
/** The argument when it is one plain string literal: `!("../data/banner.txt")`, a trailing comma allowed. */
const LITERAL_ARG = /^[ \t\r\n]*![ \t\r\n]*\([ \t\r\n]*"((?:[^"\\\n])+)"[ \t\r\n]*,?[ \t\r\n]*\)/;

/**
 * Files a Rust source embeds at compile time by a string literal: `include_str!("../data/banner.txt")`,
 * `include_bytes!("logo.png")` and `include!("table.inc")`, each read relative to the declaring file's directory
 * (`anchor: "file"`, `embedded`). `include!("x.rs")` names a module file (reachability.ts reads it), so it is no
 * embedded file here. `include_str!(concat!(env!("OUT_DIR"), "/x"))` and any other argument that is not one plain
 * string literal states nothing; the macro name in a comment or a string is no use of it (the uses are found on the
 * text with comments and literals blanked, `blankCode` with the Rust lexicon, and the literal read where it stands).
 */
export function extractRustEmbeddedFiles(source: string): FilePathRead[] {
  MACRO_USE.lastIndex = 0;
  if (!MACRO_USE.test(source)) return [];
  const code = blankCode(source, RUST_LEXICON);
  const out: FilePathRead[] = [];
  let line = 1;
  let counted = 0;
  MACRO_USE.lastIndex = 0;
  for (const m of code.matchAll(MACRO_USE)) {
    const name = m[1]!;
    const end = m.index + name.length;
    const arg = LITERAL_ARG.exec(source.slice(end, end + 600));
    if (!arg || (name === "include" && /\.rs$/i.test(arg[1]!))) continue;
    for (; counted < m.index; counted++) if (source.charCodeAt(counted) === 10) line++;
    out.push({ parts: [arg[1]!], line, anchor: "file", embedded: true });
  }
  return out;
}
