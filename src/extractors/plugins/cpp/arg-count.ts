import { CPP_CODE } from "../shared/c-family-code.js";
import type { CallArguments } from "../shared/regex-base.js";
import { literalKind } from "./arg-kinds.js";

/** How far past its `(` a call's list is read, and how far past its `<` a template argument list: a longer one says nothing. */
const LIST_SPAN = 4000;
const ANGLE_SPAN = 400;
/** The shortest raw string (`R"()"`), which the scan's lines hold as blanks: a blank list this long may be one. */
const RAW_STRING_SPAN = 5;

/** A destructor called by name, up to its `(` (`club->~Club(`): the name is the class's, and what it passes chooses no constructor. */
const DESTRUCTOR_CALL = /(?:\.|->|::)\s?~\s?\w+\s?\($/;

/** The text before a bare name that is the member of a receiver. */
const UNREAD_RECEIVER = /(?:\.|->|>::)\s*$/;

/** One reading of the code from the `(` of a call on: line after line, a line break as one `\n`. */
interface Reader {
  /** The character at the place, or "" past the end of the text. */
  at: (row: number, col: number) => string;
  next: (row: number, col: number) => [row: number, col: number];
}

const readerOf = (code: readonly string[]): Reader => ({
  at: (row, col) => (row >= code.length ? "" : (code[row]![col] ?? "\n")),
  next: (row, col) => (col < code[row]!.length ? [row, col + 1] : [row + 1, 0]),
});

/**
 * Whether the `<` at the place opens template arguments that hold a comma of their own (`Pair<int, int>(1, 2)`): where they
 * end, `null` when a comparison's operand follows the `>` (the comma may then be the call's), `undefined` for any other `<`,
 * whose text cuts nothing.
 */
function templateListEnd(text: Reader, row: number, col: number): [row: number, col: number] | null | undefined {
  let depth = 0;
  let angles = 1;
  let comma = false;
  [row, col] = text.next(row, col);
  for (let n = 0; n < ANGLE_SPAN; n++, [row, col] = text.next(row, col)) {
    const ch = text.at(row, col);
    if (ch === "" || ch === ";") return undefined;
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") {
      if (--depth < 0) return undefined;
    } else if (depth > 0) continue;
    else if (ch === ",") comma = true;
    else if (ch === "<") angles++;
    else if (ch === ">" && --angles === 0) {
      if (!comma) return undefined;
      let [r, c] = text.next(row, col);
      while (/\s/.test(text.at(r, c))) [r, c] = text.next(r, c);
      return /[(){}[\]:,.>]/.test(text.at(r, c)) ? [row, col] : null;
    }
  }
  return undefined;
}

/**
 * What the one argument of a call is, by its text (`CallInfo.argKinds`): a literal's kind, `?` for anything else. A name is
 * not looked up, since the patterns read few of the declarations around it.
 */
function loneArgumentKind(text: string): string {
  if (text.length > 200) return "?";
  return literalKind(text) ?? (/^'(?:[^'\\]|\\.)[^']*'$/.test(text) ? "char" : "?");
}

/**
 * How many arguments the call whose `(` ends at column `from` of line `row` passes, counted on the text of a file no grammar
 * read (`CallPattern.argumentsAt`), its list on one line or several. Null where the text does not say: a pack expansion, a
 * comma that a comparison or a template argument list may hold, a preprocessor line inside the list, a list of blanks (a
 * comment or a raw string), a list that does not close, a destructor's call. The count is approximate (`CallInfo.argCountApproximate`): it
 * chooses among overloads and refuses none. Of a single argument it also says what it is ({@link loneArgumentKind}): `?` may
 * be a value of the class constructed, whose copy no written constructor runs. Null too for a bare name (`before`: the text
 * it follows) behind a receiver the scan could not read (`rows[i]->kick(`, `.kick(` opening a line).
 */
export function countedArguments(lines: readonly string[], row: number, from: number, before?: string): CallArguments | null {
  if (before !== undefined && UNREAD_RECEIVER.test(before)) return null;
  const code = CPP_CODE.codeLines(lines);
  const kept = CPP_CODE.callSourceLines(lines);
  if (DESTRUCTOR_CALL.test((code[row] ?? "").slice(Math.max(0, from - ANGLE_SPAN), from))) return null;
  const text = readerOf(code);
  let depth = 0;
  let commas = 0;
  let any = false;
  let col = from;
  const start = row;
  for (let n = 0; n < LIST_SPAN; n++, [row, col] = text.next(row, col)) {
    const ch = text.at(row, col);
    if (ch === "") return null;
    if (ch === "\n") {
      if (/^\s*#/.test(code[row + 1] ?? "")) return null;
      continue;
    }
    if (ch === " " || ch === "\t") {
      // A string is blank in the code and an argument all the same.
      if (!any && /\S/.test(kept[row]?.[col] ?? "")) any = true;
      continue;
    }
    if (ch === ")" && depth === 0) {
      if (!any && n >= RAW_STRING_SPAN) return null;
      if (!any || commas > 0) return { argCount: any ? commas + 1 : 0, approximate: true };
      const written = row === start ? kept[row]!.slice(from, col).trim() : "";
      return { argCount: 1, argKinds: [loneArgumentKind(written)], approximate: true };
    }
    any = true;
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") {
      if (--depth < 0) return null;
    } else if (depth > 0) continue;
    else if (ch === ",") commas++;
    else if (ch === ";") return null;
    else if (ch === "." && code[row]!.startsWith("...", col)) {
      if (!/\bsizeof\s*$/.test(code[row]!.slice(Math.max(0, col - 12), col))) return null;
      col += 2;
    } else if (ch === "<") {
      if (text.at(row, col + 1) === "<") {
        col++;
        continue;
      }
      const end = templateListEnd(text, row, col);
      if (end === null) return null;
      if (end) [row, col] = end;
    }
  }
  return null;
}
