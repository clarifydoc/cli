import { CPP_CODE } from "../shared/c-family-code.js";
import type { FunctionInfo } from "../../../types/analysis.js";
import { splitTopLevel } from "../../shared/split-top-level.js";
import { blankStringLiterals, type CallArguments } from "../shared/regex-base.js";
import { literalKind } from "./arg-kinds.js";
import { stripAngleGroups } from "../shared/path-utils.js";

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

/** `#define PAIR 1, 2`, `#define PAIR(x) x, 2`: a macro, the parenthesis of a function-like one, and its body, the lines a `\` continues joined. */
const MACRO = /^\s*#\s*define\s+([A-Za-z_]\w*)(?:(\()[^()\n]*\)|(?=\s|$))([^\n]*)$/;

/** The macros a file defines: every name, and the ones whose body holds a comma, so that one written argument passes several. */
interface FileMacros {
  names: ReadonlySet<string>;
  /** Object-like, as an argument kind names one (`@PAIR`). */
  several: ReadonlySet<string>;
  /** Function-like: `PAIR(`, however the parenthesis is spaced. */
  calls: RegExp | null;
}

function fileMacros(lines: readonly string[]): FileMacros {
  const names = new Set<string>();
  const several = new Set<string>();
  const calls = new Set<string>();
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i]!.includes("define")) continue;
    const written = [lines[i]!];
    while (/\\\s?$/.test(lines[i]!) && i + 1 < lines.length) written.push(lines[++i]!);
    const m = MACRO.exec(written.map((l) => l.replace(/\\\s?$/, " ")).join(""));
    if (!m) continue;
    names.add(m[1]!);
    if (splitTopLevel(blankStringLiterals(m[3]!, ["//", "/*"])).length < 2) continue;
    if (m[2]) calls.add(m[1]!);
    else several.add(`@${m[1]}`);
  }
  return { names, several, calls: calls.size > 0 ? new RegExp(String.raw`(?<!\w)(?:${[...calls].join("|")})\s*\(`, "g") : null };
}

/** The name and line of the call whose argument list holds the place, read backwards from it: `drag` of `drag(PAIR(1))`. */
function callAround(code: readonly string[], row: number, col: number): { name: string; line: number } | null {
  let depth = 0;
  for (let n = 0; n < LIST_SPAN && row >= 0; n++) {
    if (--col < 0) {
      if (--row < 0) return null;
      col = code[row]!.length;
      continue;
    }
    const ch = code[row]![col]!;
    if (ch === ")" || ch === "]" || ch === "}") depth++;
    else if (ch === ";") return null;
    else if ((ch === "(" || ch === "[" || ch === "{") && --depth < 0) {
      const name = /(\w+)\s*$/.exec(code[row]!.slice(Math.max(0, col - ANGLE_SPAN), col))?.[1];
      return ch === "(" && name ? { name, line: row + 1 } : null;
    }
  }
  return null;
}

/**
 * Marks what a file's macros leave uncounted: a call passing, as one argument, a macro of the file whose body holds a comma
 * (`tow(PAIR)`, `tow(PAIR(1))` pass two; `CallInfo.argCountApproximate`), and a function whose parameters are not the ones read
 * (`FunctionInfo.paramsApproximate`, {@link paramsUncounted}).
 */
export function markMacroCounts(lines: readonly string[], fns: readonly FunctionInfo[]): void {
  if (fns.length === 0) return;
  const macros = fileMacros(lines);
  const code = CPP_CODE.codeLines(lines);
  const around = new Set<string>();
  if (macros.calls) {
    for (const [row, line] of code.entries()) {
      if (/^\s*#/.test(line)) continue;
      for (const m of line.matchAll(macros.calls)) {
        const call = callAround(code, row, m.index);
        if (call) around.add(`${call.line}\0${call.name}`);
      }
    }
  }
  for (const fn of fns) {
    if (paramsUncounted(code, fn, macros.names)) fn.paramsApproximate = true;
    if (macros.several.size === 0 && around.size === 0) continue;
    for (const c of fn.calls) {
      if (c.argKinds?.some((k) => macros.several.has(k)) || (around.size > 0 && around.has(`${c.line}\0${c.name.split(/[.:]/).pop()}`))) c.argCountApproximate = true;
    }
  }
}

/** A word a header's macro is likely to be: capitals throughout, two letters at least (`MOCK_ARGS`, not a template's `T`). */
const CAPITALS = /^[A-Z][A-Z0-9_]+$/;
const LONE_WORD = /^\w+$/;
/** Words before a parameter's type, and the types that are words of the language: what follows one of them is no macro after the parameter's name. */
const TYPE_QUALIFIER = /^(?:const|volatile|struct|class|enum|union|typename|register)$/;
const TYPE_WORD = /^(?:unsigned|signed|long|short|int|char|float|double|bool|auto)$/;

/** The first place `line` writes `name`, as a whole word at its start, with the sticky `opening` straight behind it: where the name starts and where the opening ends. */
export function nameOpening(line: string, name: string, opening: RegExp): { at: number; end: number } | null {
  for (let at = line.indexOf(name); at >= 0; at = line.indexOf(name, at + 1)) {
    opening.lastIndex = at + name.length;
    if (!/\w/.test(line[at - 1] ?? "") && opening.test(line)) return { at, end: opening.lastIndex };
  }
  return null;
}

/** What opens a parameter list behind a name, the arguments of a specialization included. */
const PARAMETERS_OPENING = /\s*(?:<[^()]*>\s*)?\(/y;

/**
 * Whether the parameter list of `fn` is not what its parameters state: a preprocessor line inside it, a parameter that is a
 * macro alone (`load(ARGS)`), a macro after a parameter's name (`int line OPT(0)`, which may be a default), or another number of
 * pieces than the parameters read. A list the name does not open on its line says nothing.
 */
function paramsUncounted(code: readonly string[], fn: FunctionInfo, macros: ReadonlySet<string>): boolean {
  let row = fn.line - 1;
  const head = code[row] ?? "";
  const opening = nameOpening(head, fn.name, PARAMETERS_OPENING);
  if (!opening) return false;
  let col = opening.end;
  const text = readerOf(code);
  let depth = 0;
  let list = "";
  for (let n = 0; ; n++, [row, col] = text.next(row, col)) {
    const ch = text.at(row, col);
    if (ch === "" || n >= LIST_SPAN) return false;
    if (ch === "\n" && /^\s*#/.test(code[row + 1] ?? "")) return true;
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if ((ch === ")" || ch === "]" || ch === "}") && --depth < 0) break;
    list += ch;
  }
  const pieces = splitTopLevel(list, { brackets: "()[]{}<>" }).map((p) => p.trim()).filter((p) => p !== "");
  for (const piece of pieces) {
    if (LONE_WORD.test(piece) ? macros.has(piece) || CAPITALS.test(piece) : macroAfterName(piece)) return true;
  }
  const counted = pieces.filter((p) => p !== "void" && p !== "...").length;
  return counted !== fn.params.filter((p) => !p.isReceiver && p.name !== "...").length;
}

/** `int line OPT(0)`, `int bay LOC_ARG`: a parameter's type and name with a macro after them (`size_t LIMIT` and `long LIMIT` are a type and a name). */
function macroAfterName(piece: string): boolean {
  const words = (stripAngleGroups(piece.split(/[=(]/, 1)[0]!).match(/[\w:]+/g) ?? []).filter((w) => !TYPE_QUALIFIER.test(w));
  return words.length > 2 && CAPITALS.test(words.at(-1)!) && !TYPE_WORD.test(words.at(-2)!);
}
