import type { FollowingText } from "../shared/regex-base.js";
import { ownValue } from "../../shared/own-value.js";

/**
 * Reads one Groovy argument list from the text after its `(`: over lines, past comments, strings of every form (`'…'`, `"…"` with
 * `${…}`, triple-quoted, slashy, dollar-slashy), closures and type arguments.
 */

/**
 * How many characters of code an argument list is read for, so a line of many `f(` costs a bounded span each; a longer list is
 * not read. A literal or a comment counts as one, whatever its length (`new Club("<a long token>", 2)`).
 */
const ARGUMENTS_SPAN = 1000;

/** How much of the text after a list is still seen: a closure written after the `)`. */
const REST_SPAN = 100;

export interface ArgumentList {
  /** The arguments as written, trimmed, comments blanked; empty for `()`. */
  args: string[];
  /** The offset in the text just after the closing `)`. */
  end: number;
}

/** What stopped a read: the text ended inside a literal or a bracket. */
const OPEN = -1;
/** What stopped a read: the text is no argument list this reader follows. */
const UNREADABLE = -2;

/** The characters of code one read may still pass, shared with the code inside its literals' `${…}`. */
interface Budget { left: number }

/** The offset just after the literal that ends with `close`; a backslash skips the character after it, in a slashy string only a `/`. */
function endAt(text: string, from: number, close: string, interpolated: boolean, oneLine: boolean, budget: Budget): number {
  for (let i = from; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === "\\" && (close !== "/" || text[i + 1] === "/")) i++;
    else if (oneLine && ch === "\n") return UNREADABLE;
    else if (interpolated && ch === "$" && text[i + 1] === "{") {
      const end = bracketEnd(text, i + 2, "}", budget);
      if (end < 0) return end;
      i = end - 1;
    } else if (text.startsWith(close, i)) return i + close.length;
  }
  return OPEN;
}

/** The offset just after the string literal opening at `at` (a quote, a slashy `/` or a `$/`), or a negative answer. */
export function stringEnd(text: string, at: number, budget: Budget = { left: ARGUMENTS_SPAN }): number {
  const ch = text[at]!;
  if (ch === "$") {
    const end = text.indexOf("/$", at + 2);
    return end < 0 ? OPEN : end + 2;
  }
  if (ch === "/") return endAt(text, at + 1, "/", true, false, budget);
  if (text.startsWith(ch.repeat(3), at)) return endAt(text, at + 3, ch.repeat(3), ch === "\"", false, budget);
  return endAt(text, at + 1, ch, ch === "\"", true, budget);
}

/** Text that ends where an operand is due: at its start, after an operator that is no `++` or `--`, or after a keyword. */
const OPERAND_DUE = /(?:^|[(,=~[{:?&|!<>;*%]|(?<!\+)\+|(?<!-)-|(?<![\w$.])(?:return|in|case|assert))$/;

/** Whether the `/` at `at` in the code from `from` opens a slashy string: an operand is due there, so it divides nothing. */
export function operandDue(text: string, from: number, at: number): boolean {
  let end = at;
  while (end > from && /\s/.test(text[end - 1]!)) end--;
  // One character more than the longest keyword, so a word cut by the window is never read as one.
  return end === from || (end < from + 8 ? OPERAND_DUE.test(text.slice(from, end)) : OPERAND_DUE.test(text.slice(end - 8, end)));
}

/** The offset just after the comment opening at `at` (its newline left out), or a negative answer. */
function commentEnd(text: string, at: number): number {
  if (text[at + 1] === "/") {
    const end = text.indexOf("\n", at);
    return end < 0 ? OPEN : end;
  }
  const end = text.indexOf("*/", at + 2);
  return end < 0 ? OPEN : end + 2;
}

/** The offset just after a type argument list opening at `at` (`<String, List<Club>>`), or `at + 1` where `<` compares. */
function typeArgumentsEnd(text: string, at: number): number {
  if (!/(?:^|[^\w$])[A-Z][\w$]*$/.test(text.slice(Math.max(0, at - 60), at))) return at + 1;
  let depth = 0;
  for (let i = at; i < Math.min(text.length, at + 200); i++) {
    const ch = text[i]!;
    if (ch === "<") depth++;
    else if (ch === ">") {
      if (--depth === 0) return i + 1;
    } else if (!/[\w$\s.,?&[\]]/.test(ch)) break;
  }
  return at + 1;
}

const CLOSER: Record<string, string> = { "(": ")", "[": "]", "{": "}" };

/**
 * The offset just after `close`, the bracket that ends the text from `from`; `onComma` hears each comma written directly
 * inside it and `onComment` each comment's bounds.
 */
function bracketEnd(text: string, from: number, close: string, budget: Budget, onComma?: (at: number) => void, onComment?: (from: number, to: number) => void): number {
  const due = [close];
  for (let i = from; i < text.length; ) {
    if (--budget.left < 0) return UNREADABLE;
    const ch = text[i]!;
    if (ch === "/" && (text[i + 1] === "/" || text[i + 1] === "*")) {
      const end = commentEnd(text, i);
      if (end < 0) return end;
      onComment?.(i, end);
      i = end;
    } else if (ch === "\"" || ch === "'" || ((ch === "/" || (ch === "$" && text[i + 1] === "/")) && operandDue(text, from, i))) {
      const end = stringEnd(text, i, budget);
      if (end < 0) return end;
      i = end;
    } else if (ch === "<") i = typeArgumentsEnd(text, i);
    else {
      if (ownValue(CLOSER, ch)) due.push(ownValue(CLOSER, ch)!);
      else if (ch === ")" || ch === "]" || ch === "}") {
        if (due.pop() !== ch) return UNREADABLE;
        if (due.length === 0) return i + 1;
      } else if (ch === "," && due.length === 1) onComma?.(i);
      i++;
    }
  }
  return OPEN;
}

/** The argument list whose `(` ends at the start of `text`, or the negative answer that says why there is none. */
function readText(text: string): ArgumentList | number {
  const cuts: number[] = [];
  const comments: Array<[number, number]> = [];
  const end = bracketEnd(text, 0, ")", { left: ARGUMENTS_SPAN }, (at) => cuts.push(at), (from, to) => comments.push([from, to]));
  if (end < 0) return end;
  const args: string[] = [];
  let from = 0;
  let c = 0;
  for (const cut of [...cuts, end - 1]) {
    let arg = "";
    for (; c < comments.length && comments[c]![1] <= cut; c++) {
      arg += `${text.slice(from, comments[c]![0])} `;
      from = comments[c]![1];
    }
    args.push((arg + text.slice(from, cut)).trim());
    from = cut + 1;
  }
  // `(a, b,)`: the comma after the last argument adds none, and `()` has none.
  if (args[args.length - 1] === "") args.pop();
  return { args, end };
}

/**
 * The argument list whose `(` ends at `from` in `line`, read on into the lines after it (`following`) when the line leaves it
 * open; `rest` is the start of the text after its `)`. Null when it does not close within `ARGUMENTS_SPAN` characters of code
 * (of the lines after the first, of any text) or is not readable.
 */
export function argumentList(line: string, from: number, following?: FollowingText): (ArgumentList & { rest: string }) | null {
  let text = line.slice(from);
  let read = readText(text);
  if (read === OPEN && following) {
    text += following(ARGUMENTS_SPAN + REST_SPAN);
    read = readText(text);
  }
  return typeof read === "number" ? null : { ...read, rest: text.slice(read.end, read.end + REST_SPAN) };
}
