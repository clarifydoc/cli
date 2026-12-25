import type { CallInfo, FunctionInfo } from "../../../types/analysis.js";
import type { ObjectTypes } from "./object-types.js";

/**
 * The `With` blocks of a procedure and the object each one names, so that a member written with its dot alone
 * (`.Goals(1)`) is read as a member of that object:
 *
 *   With Me: n = .Size(1): End With        ← the file's own member
 *   With other: n = .Size(1): End With     ← a member of `other`, whatever the file declares under that name
 *
 * Lines are handed in with strings and comments blanked.
 */

/** The object of a `With` block. */
export interface WithTarget {
  /** The procedure's own instance, or a value of the class the file itself is (a VB6 class or form module). */
  own: boolean;
  /** What another object is written as, then the type the file declares it as (`CallInfo.withSubjects`); empty when the text says neither. */
  subjects: string[];
  /** The object written in full, the blocks around it included (`other.Captain`); null when one of them is not read. */
  expression: string | null;
}

/** The object of the innermost `With` block around a position (1-based line, 0-based column), if any. */
export type WithLookup = (line: number, column: number) => WithTarget | undefined;

const WITH_OPEN = /^\s*With\s+(?!\{)(.*)$/i;
const WITH_CLOSE = /^\s*End\s+With\b/i;
const NAME_CHAIN = /^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/;
/** `#If` opens conditional arms, `#Else` / `#ElseIf` starts the next one, `#End If` closes them. */
const CONDITIONAL = /^\s*#\s*(?:(If)|(Else(?:If)?)|End\s*If)\b/i;

/**
 * Line `line` (1-based) goes on with the statement the line before it ends with ` _`: it starts none. After
 * `Then _` or `Else _` it does start one (`If ok Then _` / `Goals(i) = 1`).
 */
export function continuesStatement(code: readonly string[], line: number): boolean {
  if (line <= 1) return false;
  const before = code[line - 2] ?? "";
  return /\s_\s*$/.test(before) && !/\b(?:Then|Else)\s+_\s*$/i.test(before);
}

/** The end of a line whose statement goes on below: ` _`, an open list, an operator, a member's dot. */
export const CARRIES_ON = /(?:\s_|[,(&+\-*\/{=<>.]|\b(?:And|AndAlso|Or|OrElse|Xor|Is|IsNot|Like|Mod|Not|In|Of|As|To|Step|Handles|Implements|Into|Equals))\s*$/i;

/** The first line (1-based) after a procedure's header, which ` _` may carry over lines. */
export function bodyStart(code: readonly string[], fn: FunctionInfo): number {
  const last = Math.min(fn.endLine, code.length);
  let body = fn.line;
  while (body < last && continuesStatement(code, body + 1)) body++;
  return body + 1;
}

/** Line `line` starts a statement of its own, not only after ` _`: VB.NET also goes on after an open list, an operator or a dot. */
function startsStatement(code: readonly string[], line: number): boolean {
  const before = code[line - 2] ?? "";
  return /\s_\s*$/.test(before) ? !continuesStatement(code, line) : !CARRIES_ON.test(before);
}

/** The body's lines, 1-based: the header's own first when statements follow it (`Sub Grow(): Cheer: End Sub`), the header itself blanked. */
function* bodyLines(code: readonly string[], fn: FunctionInfo): Generator<[line: number, text: string]> {
  const start = bodyStart(code, fn);
  const header = code[fn.line - 1] ?? "";
  const after = start === fn.line + 1 ? header.search(/:(?!=)/) : -1;
  if (after >= 0) yield [fn.line, " ".repeat(after) + header.slice(after)];
  for (let n = start; n <= Math.min(fn.endLine, code.length); n++) yield [n, code[n - 1] ?? ""];
}

/** The statements of a line, split at `:` (never a `:=`), each with the column it starts at. */
function statementsOf(text: string): Array<{ text: string; at: number }> {
  const out: Array<{ text: string; at: number }> = [];
  let at = 0;
  for (const part of text.split(/:(?!=)/)) {
    out.push({ text: part, at });
    at += part.length + 1;
  }
  return out;
}

/**
 * The lookup of the `With` block around a position of the procedure, or null when it opens none. Conditional arms that open
 * or close a block of their own (`#If` / `With a` / `#Else` / `With b`) are not read: null, so nothing is said about their
 * members. A block still open at the end was cut short (a lambda's `End Sub` ends the row) and holds to there.
 */
export function withBlocksOf(code: readonly string[], fn: FunctionInfo, types: ObjectTypes): WithLookup | null {
  const changes: Array<{ line: number; column: number; target: WithTarget | undefined }> = [];
  const open: WithTarget[] = [];
  const arms: number[] = [];
  for (const [n, text] of bodyLines(code, fn)) {
    const arm = CONDITIONAL.exec(text);
    if (arm) {
      if (arm[1]) arms.push(open.length);
      else if (arms.length > 0 && (arm[2] ? arms[arms.length - 1] : arms.pop()) !== open.length) return null;
      continue;
    }
    if (!/\bWith\b/i.test(text)) continue;
    const continued = continuesStatement(code, n);
    for (const [k, part] of statementsOf(text).entries()) {
      if (k === 0 && continued) continue;
      if (WITH_CLOSE.test(part.text)) {
        if (!open.pop()) return null;
        changes.push({ line: n, column: part.at, target: open[open.length - 1] });
        continue;
      }
      const written = WITH_OPEN.exec(part.text)?.[1];
      if (written === undefined) continue;
      open.push(targetOf(written.trim(), open[open.length - 1], types));
      changes.push({ line: n, column: part.at + part.text.length, target: open[open.length - 1] });
    }
  }
  if (changes.length === 0) return null;
  return (line, column) => lastChangeAt(changes, line, column)?.target;
}

/** The last of `changes`, in the order they stand in the file, at or before a position. */
export function lastChangeAt<T extends { line: number; column: number }>(changes: readonly T[], line: number, column: number): T | undefined {
  let from = 0;
  let to = changes.length;
  while (from < to) {
    const mid = (from + to) >> 1;
    const c = changes[mid]!;
    if (c.line < line || (c.line === line && c.column <= column)) from = mid + 1;
    else to = mid;
  }
  return changes[from - 1];
}

/** What `With <written>` names, inside the block of `outer` (`With .Captain` is a member of the outer object). */
function targetOf(written: string, outer: WithTarget | undefined, types: ObjectTypes): WithTarget {
  const member = written.startsWith(".");
  const expression = member ? (outer?.expression ? outer.expression + written : null) : written;
  if (expression && types.isOwn(expression)) return { own: true, subjects: [], expression };
  const named = !member ? [written] : outer?.own ? [expression!] : (outer?.subjects ?? []).map((s) => s + written);
  const type = expression ? types.subjectType(expression) : null;
  return { own: false, subjects: [...new Set([...named.filter((s) => NAME_CHAIN.test(s)), ...(type ? [type] : [])])], expression };
}

/**
 * Whether the dot before `column` follows an expression (`Squad(1).Size(2)`, or a line going on with one after ` _`)
 * rather than standing for the block's object.
 */
export function followsExpression(code: readonly string[], line: number, column: number): boolean {
  const before = (code[line - 1] ?? "").slice(0, column - 1);
  if (before.trim() !== "") return /[\w)\]}"!?>]$/.test(before);
  if (!continuesStatement(code, line)) return false;
  const text = (code[line - 2] ?? "").replace(/_\s*$/, "").trimEnd();
  return /[\w)\]}"]$/.test(text) && !/\b(?:And|AndAlso|Or|OrElse|Xor|Not|Mod|Is|IsNot|Like|In|To|Step|Call|If|ElseIf|While|Until|Case|Return)$/i.test(text);
}

/** A bare name that starts a statement with arguments or none after it: a call without parentheses (`Cheer 1`). */
const STATEMENT_CALL = /^\s*(?:Call\s+)?([A-Za-z_]\w*)(?=\s*$|\s+(?!(?:And|AndAlso|Or|OrElse|Xor|Is|IsNot|Like|Mod|Then|To|Step|As|In)\b)[\w"(.[])/i;

/**
 * The recorder keeps one row per name, its first site. A procedure that uses the name on two objects (`.Size(1)` in
 * `With other`, then `Size(2)`) gets a row for each: the file's own member, and, where `everyObject` asks for it, each
 * other object that is named. Runs before the rows are marked.
 */
export function splitWithRows(code: readonly string[], fn: FunctionInfo, blocks: WithLookup, callSite: RegExp, everyObject: boolean): void {
  const rows = new Map<string, { row: CallInfo; seen: Set<string> }>();
  for (const row of fn.calls) {
    if (row.column === undefined) continue;
    const key = row.name.toLowerCase();
    const object = objectAt(code, blocks, row.line, row.column);
    const had = rows.get(key);
    if (had) had.seen.add(object);
    else rows.set(key, { row, seen: new Set([object]) });
  }
  const added: CallInfo[] = [];
  const visit = (name: string, line: number, column: number): void => {
    const had = rows.get(name.toLowerCase());
    if (!had) return;
    const object = objectAt(code, blocks, line, column);
    if (had.seen.has(object) || (object !== OWN && (!everyObject || object === UNREAD))) return;
    had.seen.add(object);
    added.push({ ...had.row, name, line, column });
  };
  for (const [n, text] of bodyLines(code, fn)) {
    for (const [k, part] of statementsOf(text).entries()) {
      const called = k === 0 && !startsStatement(code, n) ? null : STATEMENT_CALL.exec(part.text);
      if (called) visit(called[1]!, n, part.at + called[0].length - called[1]!.length);
    }
    if (!text.includes("(")) continue;
    for (const m of text.matchAll(callSite)) visit(m[2]!, n, m.index! + m[1]!.length);
  }
  if (added.length === 0) return;
  fn.calls.push(...added);
  fn.calls.sort((a, b) => a.line - b.line);
}

const OWN = "own";
const UNREAD = "unread";

/** Which object the name at a position is a member of: `own` (or none written), the `With` subject, or `unread`. */
function objectAt(code: readonly string[], blocks: WithLookup, line: number, column: number): string {
  if (code[line - 1]?.[column - 1] !== ".") {
    // `club.` / `Goals(1)`: the dot ends the line before.
    return /\.\s*$/.test(code[line - 2] ?? "") && (code[line - 1] ?? "").slice(0, column).trim() === "" ? UNREAD : OWN;
  }
  if (followsExpression(code, line, column)) return UNREAD;
  const target = blocks(line, column);
  if (!target || target.own) return OWN;
  return target.subjects.length > 0 ? `.${target.subjects.join("|").toLowerCase()}` : UNREAD;
}
