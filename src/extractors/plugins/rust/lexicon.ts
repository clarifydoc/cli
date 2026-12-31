import { splitTopLevel as splitTopLevelWith } from "../../shared/split-top-level.js";
import { braceCodeHooks, type BraceLexicon } from "../shared/brace-code.js";
import { blankStringLiterals } from "../shared/regex-base.js";
import { withoutTurbofish } from "./qualified-self.js";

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

/** A path from the root, `::league::rank(1)`: its first `::` is no part of its name. What stands before it ends no path. */
const ROOT_PATH = /(^|[^\w\s>)\]:]|[=-]>|\s>(?=\s)|:(?=\s)|\b(?:return|break|yield|in|if|while|match|mut)\b)(\s*)::(?=[A-Za-z_$])/g;
/** Keywords and closure-trait types that read like a call: `let (a, b)`, `match (x, y)`, `impl Fn(u8)`. */
const KEYWORD_PAREN = /\b(?:let|match|in|as|mut|ref|move|unsafe|loop|where|else|dyn|impl|Fn|FnMut|FnOnce)(?=\s*\()/g;

/** The name a function or a tuple struct is declared with, before its list. */
const DECLARED_NAME = /\b(fn|struct)(\s+)([A-Za-z_]\w*)(?=\s*\()/g;

/** What `let` binds: `let Lineup(home, away) = …`, `if let Ok(Cup(year)) = …`. */
const LET_PATTERN = /\blet\s[^=;]*=(?!=)/g;
/** What a parameter or the arm of a `match` takes apart: `State(club): State<Club>`, `Red(a) | Some(Red(a)) =>`. */
const TAKEN_APART = /\b[A-Z]\w*\s*\((?:[^()]|\([^()]*\))*\)\s*(?::(?!:)|=>|\|(?!\|)|if\b)/g;
/** The names before a list, taken out of a pattern: it builds nothing. */
const withoutNames = (pattern: string): string => pattern.replace(/[A-Za-z_]\w*(?=\s*\()/g, (name) => ";".repeat(name.length));
/** A function that is called: no pattern holds one, so `Kit(rank(1)) | Kit(2)` is a value. */
const CALLED = /\b[a-z_]\w*\s*\(/;

/**
 * Block ends counted over code only; the call scan reads code with raw and
 * multi-line strings, comments, attribute lines (`#[cfg(test)]`), keyword
 * parentheses, turbofish generics, the `::` that a path starts with and the name a declaration gives (`fn rest(`,
 * `struct Cup(`) taken out. A metavariable is a name of its own, spelled as the parser reads it (`$club.rest()` is `_club.rest()`).
 */
export const RUST_CODE = braceCodeHooks(RUST_LEXICON, (line) => {
  if (/^\s*#!?\[/.test(line)) return " ".repeat(line.length);
  let out = line.includes("::") ? line.replace(ROOT_PATH, (_m, before: string, gap: string) => `${before}${gap}  `) : line;
  if (out.includes("::<")) out = withoutTurbofish(out);
  if (out.includes("$")) out = out.replace(/\$(?=[A-Za-z_])(?!crate\b)/g, "_");
  out = out.replace(DECLARED_NAME, (_m, word: string, gap: string, name: string) => word + gap + ";".repeat(name.length));
  if (out.includes("let")) out = out.replace(LET_PATTERN, withoutNames);
  out = out.replace(KEYWORD_PAREN, (k) => ";".repeat(k.length));
  if (/\)\s*(?:[:|=]|if\b)/.test(out)) out = out.replace(TAKEN_APART, (pattern) => (CALLED.test(pattern) ? pattern : withoutNames(pattern)));
  return out;
}, undefined, true);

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
