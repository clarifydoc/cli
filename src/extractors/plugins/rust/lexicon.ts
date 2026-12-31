import { splitTopLevel as splitTopLevelWith } from "../../shared/split-top-level.js";
import { braceCodeHooks, type BraceLexicon } from "../shared/brace-code.js";
import { blankStringLiterals } from "../shared/regex-base.js";

const RAW_STRING = /(?:b|c)?r(#*)"/y;

/** Rust's literal forms: strings that may span lines, `r#"…"#` raw strings, character literals (a lifetime `'a` is code). */
export const RUST_LEXICON: BraceLexicon = {
  lineComments: ["//"],
  blockComment: { open: "/*", close: "*/", nests: true },
  strings: [{ open: '"', close: '"', escapes: true, multiline: true }],
  rawString: (text, i) => {
    const c = text[i];
    if (c !== "r" && c !== "b" && c !== "c") return -1;
    RAW_STRING.lastIndex = i;
    const m = RAW_STRING.exec(text);
    if (!m) return -1;
    const close = text.indexOf(`"${m[1]}`, i + m[0].length);
    return close < 0 ? text.length : close + 1 + m[1]!.length;
  },
  charLiterals: true,
};

/** A turbofish `::<T, Vec<u8>>`, blanked so `x.parse::<T>(` reads as the call `x.parse(`. */
const TURBOFISH = /::<(?:[^<>()]|<(?:[^<>()]|<[^<>()]*>)*>)*>/g;
/** Keywords and closure-trait types that read like a call: `let (a, b)`, `match (x, y)`, `impl Fn(u8)`. */
const KEYWORD_PAREN = /\b(?:let|match|in|as|mut|ref|move|unsafe|loop|where|else|dyn|impl|Fn|FnMut|FnOnce)(?=\s*\()/g;

/** The name a function or a tuple struct is declared with, before its list. */
const DECLARED_NAME = /\b(fn|struct)(\s+)([A-Za-z_]\w*)(?=\s*\()/g;

/**
 * Block ends counted over code only; the call scan reads code with raw and
 * multi-line strings, comments, attribute lines (`#[cfg(test)]`), keyword
 * parentheses, turbofish generics and the name a declaration gives (`fn rest(`, `struct Cup(`) taken out. A metavariable
 * is a name of its own, spelled as the parser reads it (`$club.rest()` is `_club.rest()`).
 */
export const RUST_CODE = braceCodeHooks(RUST_LEXICON, (line) => {
  if (/^\s*#!?\[/.test(line)) return " ".repeat(line.length);
  let out = line.includes("::<") ? line.replace(TURBOFISH, (t) => " ".repeat(t.length)) : line;
  if (out.includes("$")) out = out.replace(/\$(?=[A-Za-z_])(?!crate\b)/g, "_");
  out = out.replace(DECLARED_NAME, (_m, word: string, gap: string, name: string) => word + gap + ";".repeat(name.length));
  return out.replace(KEYWORD_PAREN, (k) => " ".repeat(k.length));
});

/**
 * The lines as a body is read for what it binds and stores in: without comments, the text of each string blanked. The quotes
 * stay, and what stands behind `"https://…"`; the blanks a comment leaves at the end of its line do not.
 */
export function rustBodyLines(lines: readonly string[]): string[] {
  return RUST_CODE.commentFreeLines(lines).map((line) => blankStringLiterals(line).trimEnd());
}

/** Split on commas outside brackets, strings and characters: the `'` of a lifetime (`&'a Club, kit: Kit`) opens nothing. */
export function splitRustList(text: string): string[] {
  return splitTopLevelWith(text, { brackets: "()[]<>{}", quotes: "\"", charLiterals: true, clamp: true });
}
