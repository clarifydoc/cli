import { charLiteralEnd } from "../../shared/split-top-level.js";
import { findEndLine } from "./regex-base.js";

/**
 * Brace-language source read the way its compiler reads it before the regex
 * passes count braces or look for calls.
 *
 * Counting `{` and `}` on raw lines goes wrong at the first brace inside a
 * string, a rune, a raw string or a comment — `"{"`, `'}'`, a JSON template in
 * a raw string, a commented-out block — and every function after that point
 * ends early or swallows its neighbour. The call scan has the same problem one
 * level up: it blanks a quoted string on one line, but a raw string or a block
 * comment spanning lines reads as code, so the SQL or HTML inside it becomes
 * calls (`COALESCE(`, `alert(`).
 *
 * A `BraceLexicon` names a language's literal forms; `blankCode` blanks them
 * (and comments) keeping every other character where it was, newlines
 * included, so line and column numbers survive.
 */
export interface BraceLexicon {
  /** Line-comment tokens (`//`). */
  lineComments: readonly string[];
  /** Block comment delimiters; `nests` when a comment opened inside a comment needs its own close (Rust, Swift, Scala). */
  blockComment?: { open: string; close: string; nests?: boolean };
  /**
   * String forms, longest opener first (`"""` before `"`). `escapes`: a
   * backslash escapes the next character. `multiline`: the literal may span
   * lines (otherwise a newline ends it, which is how an unterminated quote in
   * odd code stays harmless).
   */
  strings: readonly { open: string; close: string; escapes: boolean; multiline: boolean }[];
  /**
   * A literal whose delimiters are computed — Rust `r#"…"#`, C++ `R"x(…)x"`,
   * Swift `#"…"#`: the index just past it when one starts at `i`, else -1.
   */
  rawString?: (text: string, i: number) => number;
  /** `'x'`, `'\n'`, `'\u{1F600}'` are character literals; any other `'` (a Rust lifetime, a Scala symbol) is code. */
  charLiterals?: boolean;
}

const IDENT_CHAR = /[A-Za-z0-9_]/;

/**
 * `text` with comments and literals blanked. With `keepSingleLine`, a string
 * that opens and closes on one line stays as written (the call scan blanks
 * those itself and its call patterns may read them); everything spanning
 * lines, raw strings and comments are blanked either way.
 */
export function blankCode(text: string, lex: BraceLexicon, keepSingleLine = false): string {
  // Built from slices — the code between blanked spans as written, each span
  // with its newlines kept. An array of the text's characters cost 8 bytes a
  // character (800 MB for a 100 MB generated parser) before the join copied
  // it. Spans come in order and never overlap; one may run past the end (an
  // escape as the last character), padded with spaces as the array was.
  const out: string[] = [];
  let emitted = 0;
  const blank = (from: number, to: number): void => {
    if (to <= from) return;
    if (from > emitted) out.push(text.slice(emitted, from));
    out.push(text.slice(from, to).replace(/[^\n]/g, " "));
    if (to > text.length) out.push(" ".repeat(to - text.length));
    emitted = to;
  };
  // Most characters open nothing: one whose first character starts no
  // comment or string, where no raw string or character literal is tried, is
  // passed over without asking the lexicon.
  const openers = [lex.blockComment?.open, ...lex.lineComments, ...lex.strings.map((s) => s.open)];
  const firstChars = openers.every((o) => o === undefined || o.length > 0)
    ? new Set(openers.filter((o): o is string => o !== undefined).map((o) => o[0]!))
    : undefined;
  const block = lex.blockComment;
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (
      firstChars && !firstChars.has(c) && !(c === "'" && lex.charLiterals) &&
      !(lex.rawString && (i === 0 || !IDENT_CHAR.test(text[i - 1]!)))
    ) {
      i++;
      continue;
    }
    if (block && text.startsWith(block.open, i)) {
      let depth = 1;
      let k = i + block.open.length;
      while (k < text.length && depth > 0) {
        if (block.nests && text.startsWith(block.open, k)) { depth++; k += block.open.length; continue; }
        if (text.startsWith(block.close, k)) { depth--; k += block.close.length; continue; }
        k++;
      }
      blank(i, k);
      i = k;
      continue;
    }
    if (lex.lineComments.some((t) => text.startsWith(t, i))) {
      let k = i;
      while (k < text.length && text[k] !== "\n") k++;
      blank(i, k);
      i = k;
      continue;
    }
    // A raw string starts a token: its prefix (`r`, `R`, `u8R`) is never the tail of an identifier.
    if (lex.rawString && (i === 0 || !IDENT_CHAR.test(text[i - 1]!))) {
      const end = lex.rawString(text, i);
      if (end > i) {
        blank(i, end);
        i = end;
        continue;
      }
    }
    if (c === "'" && lex.charLiterals) {
      const end = charLiteralEnd(text, i);
      if (end > i && !keepSingleLine) blank(i, end);
      i = Math.max(i + 1, end);
      continue;
    }
    const form = lex.strings.find((s) => text.startsWith(s.open, i));
    if (form) {
      let k = i + form.open.length;
      let closed = false;
      let spans = false;
      while (k < text.length) {
        if (form.escapes && text[k] === "\\") { if (text[k + 1] === "\n") spans = true; k += 2; continue; }
        if (text.startsWith(form.close, k)) { k += form.close.length; closed = true; break; }
        if (text[k] === "\n") {
          if (!form.multiline) break;
          spans = true;
        }
        k++;
      }
      if (!(keepSingleLine && closed && !spans)) blank(i, k);
      i = k;
      continue;
    }
    i++;
  }
  if (emitted < text.length) out.push(text.slice(emitted));
  return out.join("");
}

/**
 * 0-based line of a declaration → 1-based line its block ends on, computed on
 * first ask by `endOf` (brace matching over blanked code by default).
 */
export class LazyBlockEnds extends Map<number, number> {
  constructor(
    private readonly code: string[],
    private readonly endOf: (code: string[], i: number) => number = (c, i) => findEndLine(c, i, "brace"),
  ) {
    super();
  }
  override get(i: number): number | undefined {
    let end = super.get(i);
    if (end === undefined && i >= 0 && i < this.code.length) {
      end = this.endOf(this.code, i);
      super.set(i, end);
    }
    return end;
  }
}

export interface BraceCodeHooks {
  /** `RegexLangSpec.blockEnds`: brace matching over code only. */
  blockEnds: (lines: readonly string[]) => ReadonlyMap<number, number>;
  /** `RegexLangSpec.callSourceLines`: multi-line literals and comments blanked, one-line strings kept. */
  callSourceLines: (lines: readonly string[]) => readonly string[];
  /** The lines with every comment and literal blanked: code only. */
  codeLines: (lines: readonly string[]) => readonly string[];
  /** The lines with comments and multi-line literals blanked, one-line strings kept — what a route scan reads. */
  commentFreeLines: (lines: readonly string[]) => readonly string[];
  /**
   * Whether line `i` starts in code — not inside a block comment or a raw string
   * (a commented-out function, a code template in a string): a function
   * pattern's `accept`.
   */
  startsInCode: (lines: readonly string[], i: number) => boolean;
}

export interface BraceCodeOptions {
  /** Where the block declared on a line ends, over blanked code — brace matching unless the language says otherwise. */
  endOf?: (code: string[], i: number) => number;
  /** The call scan's lines hold no string at all (Go, Rust: `SELECT count(*)` calls nothing, and `${` in a string holds no code). */
  coverStrings?: boolean;
}

/** The blanked text of one file's lines, per lexicon and form: the hooks and a plugin's own readers share one blanking. */
const blankedTexts = new WeakMap<readonly string[], Map<BraceLexicon, [string?, string?]>>();

/**
 * `blankCode` of the joined `lines`, computed once per lines array, lexicon and `keepSingleLine` form (the array is the
 * file's, so nothing outlives it).
 */
export function blankedText(lines: readonly string[], lex: BraceLexicon, keepSingleLine = false): string {
  let byLex = blankedTexts.get(lines);
  if (!byLex) blankedTexts.set(lines, (byLex = new Map()));
  let forms = byLex.get(lex);
  if (!forms) byLex.set(lex, (forms = []));
  const at = keepSingleLine ? 1 : 0;
  return (forms[at] ??= blankCode(lines.join("\n"), lex, keepSingleLine));
}

/** A `;` for each sign of a text that calls nothing: unlike a space, no call reaches over it to the name before. */
export const covered = (text: string): string => ";".repeat(text.length);

/** The line with a `;` for each sign that `code` has blanked: what a string says is no code, and no space either (`"lap".rest()`). */
function stringsCovered(line: string, code: string): string {
  if (line === code) return line;
  let out = "";
  for (let k = 0; k < line.length; k++) out += line[k] === code[k] ? line[k] : line[k]! < "\x80" ? ";" : code[k];
  return out;
}

/**
 * The hooks a brace language's `RegexLangSpec` takes from its lexicon,
 * computed once per file. `callCode` may rewrite the call scan's lines
 * further (blank a keyword that reads like a call, Go's `func(`).
 */
export function braceCodeHooks(
  lex: BraceLexicon,
  callCode?: (line: string) => string,
  { endOf, coverStrings }: BraceCodeOptions = {},
): BraceCodeHooks {
  const blanked = new WeakMap<readonly string[], string[]>();
  const ends = new WeakMap<readonly string[], ReadonlyMap<number, number>>();
  const kept = new WeakMap<readonly string[], readonly string[]>();
  const calls = new WeakMap<readonly string[], readonly string[]>();
  /** The lines each `callSourceLines` answer was made from, so the hooks asked with that answer blank nothing a second time. */
  const madeFrom = new WeakMap<readonly string[], readonly string[]>();
  const keptOf = (lines: readonly string[]): readonly string[] => {
    let k = kept.get(lines);
    if (!k) {
      k = blankedText(lines, lex, true).split("\n");
      kept.set(lines, k);
    }
    return k;
  };
  const codeOf = (lines: readonly string[]): string[] => {
    let code = blanked.get(lines);
    if (!code) {
      const source = madeFrom.get(lines);
      if (!source) code = blankedText(lines, lex).split("\n");
      else code = callCode ? codeOf(source).map(callCode) : codeOf(source);
      blanked.set(lines, code);
    }
    return code;
  };
  return {
    blockEnds(lines) {
      let e = ends.get(lines);
      if (!e) {
        e = new LazyBlockEnds(codeOf(lines), endOf);
        ends.set(lines, e);
      }
      return e;
    },
    callSourceLines(lines) {
      let c = calls.get(lines);
      if (!c) {
        const code = coverStrings ? keptOf(lines).map((line, i) => stringsCovered(line, codeOf(lines)[i]!)) : keptOf(lines);
        c = callCode ? code.map(callCode) : code;
        calls.set(lines, c);
        calls.set(c, c);
        madeFrom.set(c, lines);
      }
      return c;
    },
    codeLines: codeOf,
    commentFreeLines: keptOf,
    startsInCode(lines, i) {
      const raw = lines[i] ?? "";
      const at = raw.search(/\S/);
      return at < 0 || (codeOf(lines)[i] ?? "")[at] === raw[at];
    },
  };
}
