/**
 * Where a JS/TS source writes a quoted string or a regex literal: the
 * plugin's `securityInLiteral`. A security rule's match that starts in one is
 * the code's data — a rule table's `pattern: /dangerouslySetInnerHTML/`, a
 * message saying `"eval() executes arbitrary code"` — never a sink.
 *
 * A template literal is not one: its text is often code itself (a query, a
 * page's script, a test's input), and the rules that read SQL or HTML in it
 * start their match there. Its `${…}` holes are code all the more. Comments
 * are left to the scanner, which skips them by line.
 */
export function jsLiteralAt(source: string): (offset: number) => boolean {
  const inLiteral = readLiterals(source);
  return (offset) => inLiteral[offset] === LITERAL;
}

/** Where the template literals of a source stand, for a reader that asks what tags one. */
export interface TemplateSpans {
  /** Runs of template text in source order, `to` exclusive, the opener of a hole (`${`) included; `open` is the template's backtick. */
  texts: Array<{ from: number; to: number; open: number }>;
  /** Per opening backtick: the offset of the last character of code before it (comments and whitespace skipped), or -1. */
  codeBefore: Map<number, number>;
  /** Per closing bracket of the code: its opening one. */
  openerOf: Map<number, number>;
  /** Per character what it belongs to ({@link CODE} and its neighbours). */
  kinds: Uint8Array;
}

/** What a character of a source belongs to, in {@link TemplateSpans.kinds}. */
export const CODE = 0;
/** A quoted string or a regex literal. */
export const LITERAL = 1;
export const COMMENT = 2;
/** A template's text, its backticks and the `${` and `}` of its holes included. */
export const TEMPLATE_TEXT = 3;

/** The template literals of a source, their text apart from the code in their holes. One pass. */
export function readTemplates(source: string): TemplateSpans {
  const spans: TemplateSpans = { texts: [], codeBefore: new Map(), openerOf: new Map(), kinds: new Uint8Array(0) };
  spans.kinds = readLiterals(source, spans);
  return spans;
}

/** One pass over the source: marks quoted strings and regex literals, and with `spans` fills it and marks comments and template text too. */
function readLiterals(source: string, spans?: TemplateSpans): Uint8Array {
  const inLiteral = new Uint8Array(source.length);
  // The last character of code read, and the brackets and templates still open.
  let last = -1;
  const brackets: number[] = [];
  const templates: number[] = [];
  // Brace depth of each open `${` hole, innermost last; while non-empty the
  // scan is inside a template's hole, and a `}` at that depth resumes the template.
  const holes: number[] = [];
  let depth = 0;
  let i = 0;
  const n = source.length;
  const mark = (from: number, to: number) => {
    inLiteral.fill(LITERAL, from, to);
  };
  // A template body from `i` (just past its backtick or a hole's `}`) to its end or its next hole.
  const template = (): void => {
    const from = i;
    const ends = (): void => {
      spans?.texts.push({ from, to: i, open: templates[templates.length - 1] ?? -1 });
      // The backtick or the `}` before the run belongs to the template too.
      if (spans) inLiteral.fill(TEMPLATE_TEXT, from - 1, i);
      last = i - 1;
    };
    while (i < n) {
      const c = source[i]!;
      if (c === "\\") {
        i += 2;
        continue;
      }
      if (c === "`") {
        i++;
        ends();
        templates.pop();
        return;
      }
      if (c === "$" && source[i + 1] === "{") {
        i += 2;
        ends();
        holes.push(depth);
        depth++;
        return;
      }
      i++;
    }
  };
  while (i < n) {
    const c = source[i]!;
    if (c === "/" && source[i + 1] === "/") {
      const start = i;
      while (i < n && source[i] !== "\n") i++;
      if (spans) inLiteral.fill(COMMENT, start, i);
      continue;
    }
    if (c === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      if (spans) inLiteral.fill(COMMENT, i, end < 0 ? n : end + 2);
      i = end < 0 ? n : end + 2;
      continue;
    }
    if (c === '"' || c === "'") {
      const start = i++;
      while (i < n && source[i] !== c && source[i] !== "\n") i += source[i] === "\\" ? 2 : 1;
      i = Math.min(n, i + 1);
      mark(start, i);
      last = i - 1;
      continue;
    }
    if (c === "`") {
      spans?.codeBefore.set(i, last);
      templates.push(i);
      i++;
      template();
      continue;
    }
    if (c === "/" && regexMayStart(source, i)) {
      const end = regexEnd(source, i);
      if (end > i) {
        mark(i, end);
        i = end;
        last = i - 1;
        continue;
      }
    }
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (holes.length > 0 && holes[holes.length - 1] === depth) {
        holes.pop();
        i++;
        template();
        continue;
      }
    }
    if (spans) {
      if (c === "(" || c === "[" || c === "{") brackets.push(i);
      else if (c === ")" || c === "]" || c === "}") {
        const open = brackets.pop();
        if (open !== undefined && "([{".indexOf(source[open]!) === ")]}".indexOf(c)) spans.openerOf.set(i, open);
      }
      if (c !== " " && c !== "\t" && c !== "\n" && c !== "\r") last = i;
    }
    i++;
  }
  return inLiteral;
}

/** Whether a `/` at `i` opens a regex literal: a value is expected there (an operator, an opener, a keyword before it). */
function regexMayStart(source: string, i: number): boolean {
  // `</div>`: a JSX closing tag, not a literal.
  if (source[i - 1] === "<") return false;
  for (let k = i - 1; k >= 0; k--) {
    const c = source[k]!;
    if (c === " " || c === "\t" || c === "\r") continue;
    if (c === "\n") return true;
    if ("=(,:[!&|?{};+-*%<>~^".includes(c)) return true;
    return /\b(?:return|case|typeof|in|of|do|else|yield|await|void|delete|throw)$/.test(source.slice(Math.max(0, k - 9), k + 1));
  }
  return true;
}

/** The index just past a regex literal opening at `i`, or `i` when the line holds none (it was division). */
function regexEnd(source: string, i: number): number {
  let inClass = false;
  for (let k = i + 1; k < source.length; k++) {
    const c = source[k]!;
    if (c === "\\") {
      k++;
      continue;
    }
    if (c === "\n") return i;
    if (c === "[") inClass = true;
    else if (c === "]") inClass = false;
    else if (c === "/" && !inClass) {
      let end = k + 1;
      while (end < source.length && /[a-z]/.test(source[end]!)) end++;
      return end;
    }
  }
  return i;
}
