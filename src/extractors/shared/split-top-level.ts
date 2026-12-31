export interface SplitTopLevelOptions {
  /** The separator (default `,`); more than one character is matched as a string (`||`). */
  sep?: string;
  /** Several single-character separators (`|&`): any one of them splits; `sep` is then ignored. */
  anyOf?: string;
  /** Bracket pairs as one string of opener+closer pairs, e.g. `()[]{}` (the default) or `()[]{}<>`. */
  brackets?: string;
  /** Characters that open a string literal; its text is kept in the piece and nothing inside it counts (default `"'` and a backtick). `""` skips no strings. */
  quotes?: string;
  /** The quote characters inside which a backslash skips the next character (default none). */
  escapes?: string;
  /** A `'` opens a character where one stands (`','`, `'\\''`) and is code anywhere else (a Rust lifetime, `&'a`); leave it out of `quotes`. */
  charLiterals?: boolean;
  /** Trim every piece. */
  trim?: boolean;
  /** What happens to the last piece when it is empty: `keep` it (so `""` gives `[""]`), drop it when `blank` (whitespace only; the default) or when `empty` (zero length). */
  tail?: "keep" | "blank" | "empty";
  /** Drop every blank piece, not only the last. */
  dropBlank?: boolean;
  /** A closer with nothing open leaves the depth at zero instead of going negative. */
  clamp?: boolean;
  /** A line comment's opener (`//`): the rest of its line counts for nothing, a separator or bracket in it included. */
  lineComment?: string;
  /** A closer with nothing open ends the list (a call's arguments inside a longer line). */
  stopAtCloser?: boolean;
}

/**
 * Split `text` at `sep` where no bracket is open and no string literal is being read.
 * One implementation for the plugins that each carried their own: which brackets count, whether
 * strings are skipped (and honour a backslash), whether pieces are trimmed and what an empty
 * input or trailing piece gives are options, so each caller states the spelling it always had.
 * An unterminated string runs to the end of the text.
 */
export function splitTopLevel(text: string, o: SplitTopLevelOptions = {}): string[] {
  const sep = o.sep ?? ",";
  const { openers, closers } = bracketSets(o.brackets ?? "()[]{}");
  const quotes = o.quotes ?? "\"'`";
  const escapes = o.escapes ?? "";
  const pieces: string[] = [];
  let depth = 0;
  let start = 0;
  let quote = "";
  let stopped = false;
  // No separator in the text: one piece, whatever the brackets and quotes say (a closer ends the list only with `stopAtCloser`).
  const scan = o.stopAtCloser || (o.anyOf !== undefined ? [...o.anyOf].some((c) => text.includes(c)) : sep !== "" && text.includes(sep));
  if (scan) for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      if (ch === "\\" && escapes.includes(quote)) i++;
      else if (ch === quote) quote = "";
      continue;
    }
    if (ch === "'" && o.charLiterals) i = Math.max(i, charLiteralEnd(text, i) - 1);
    else if (quotes.includes(ch)) quote = ch;
    else if (o.lineComment && text.startsWith(o.lineComment, i)) {
      const nl = text.indexOf("\n", i);
      i = nl < 0 ? text.length : nl - 1; // the newline itself is still read, so `sep: "\n"` splits there
    } else if (openers.has(ch)) depth++;
    else if (closers.has(ch)) {
      if (depth === 0 && o.stopAtCloser) {
        pieces.push(text.slice(start, i));
        stopped = true;
        break;
      }
      depth = o.clamp ? Math.max(0, depth - 1) : depth - 1;
    } else if (depth === 0 && (o.anyOf !== undefined ? o.anyOf.includes(ch) : sep.length === 1 ? ch === sep : sep !== "" && text.startsWith(sep, i))) {
      pieces.push(text.slice(start, i));
      if (o.anyOf === undefined) i += sep.length - 1;
      start = i + 1;
    }
  }
  if (!stopped) pieces.push(text.slice(start));
  const last = pieces.length - 1;
  const tail = o.tail ?? "blank";
  if (!o.dropBlank && !o.trim && tail === "keep") return pieces;
  const kept = pieces.filter((p, k) => {
    if (o.dropBlank && !p.trim()) return false;
    if (k !== last) return true;
    if (tail === "blank") return p.trim() !== "";
    if (tail === "empty") return p !== "";
    return true;
  });
  return o.trim ? kept.map((p) => p.trim()) : kept;
}

const CHAR_LITERAL = /'(?:\\(?:x[0-9a-fA-F]{2}|u\{[0-9a-fA-F]{1,6}\}|u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|[0-7]{1,3}|.)|[^\\'\n])'/y;

/** The index just past the character literal (`'x'`, `'\n'`, `'\u{1F600}'`) that starts at `i`, or -1: any other `'` is code. */
export function charLiteralEnd(text: string, i: number): number {
  CHAR_LITERAL.lastIndex = i;
  return CHAR_LITERAL.test(text) ? CHAR_LITERAL.lastIndex : -1;
}

/** The opener and closer sets of a `brackets` string, built once per spelling (callers use a handful). */
const BRACKET_SETS = new Map<string, { openers: Set<string>; closers: Set<string> }>();
function bracketSets(pairs: string): { openers: Set<string>; closers: Set<string> } {
  let sets = BRACKET_SETS.get(pairs);
  if (!sets) {
    sets = { openers: new Set<string>(), closers: new Set<string>() };
    for (let i = 0; i + 1 < pairs.length; i += 2) {
      sets.openers.add(pairs[i]!);
      sets.closers.add(pairs[i + 1]!);
    }
    BRACKET_SETS.set(pairs, sets);
  }
  return sets;
}
