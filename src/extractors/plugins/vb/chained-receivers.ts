import type { CallInfo, FunctionInfo } from "../../../types/analysis.js";
import type { ObjectTypes } from "./object-types.js";
import { bodyStart, followsExpression } from "./with-blocks.js";

/**
 * What a member written after a dot belongs to, where that is no variable by its bare name. The recorder keeps the last two
 * names of a chain (`Boss.Score` of `match.Boss.Score(1)`), and `Boss` read alone is a field of the caller's class:
 *
 *   match.Boss.Score(1)                                         ← `Boss` of whatever `match` is
 *   New Match(cup) With { .Boss = home, .Cap = .Boss.Pick() }   ← `Boss` of `Match`
 *
 * Lines are handed in with strings and comments blanked.
 */

/** The procedure's own instance, whose fields a bare name reads as well. */
const OWN_INSTANCE = /^(?:Me|MyClass|MyBase)$/i;
/** How much text before a member is read for its object: a long chain of calls on one line is not read again for each of them. */
const MAX_OWNER = 400;
/** A call by its last two names (`Boss.Score(`), wherever in a chain they stand, or by its one (`Score(`). */
const CALL_SITE = /(?<!\w)[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?(?=\s*\()/g;

/**
 * States the object of the calls of a procedure whose member is no name of its own (`CallInfo.withMember` with
 * `CallInfo.withSubjects`): the declared type answers, or nothing does. An object whose type the file does not state leaves its
 * call as it was. The recorder keeps one row per name, its first site, so a name called on two types, or on one and on the
 * procedure's own instance, gets a row for each.
 */
export function stateChainedCalls(code: readonly string[], fn: FunctionInfo, types: ObjectTypes): void {
  const initializers = initializersOf(code, fn);
  /** The types to look the member up in; undefined where the call is no other object's, or of one the file does not type. */
  const objectAt = (line: number, column: number, name: string): string[] | "untyped" | undefined => {
    const text = code[line - 1] ?? "";
    if (text[column - 1] !== ".") return undefined;
    if (!followsExpression(code, line, column)) {
      const made = initializers?.(line, column - 1);
      return made === undefined ? undefined : valueOf(made && types.subjectType(`New ${made}`));
    }
    const member = memberOf(name);
    if (!member) return "untyped";
    const owner = chainOwner(text, column - 1);
    if (!owner || OWN_INSTANCE.test(owner)) return undefined;
    // `Garage.Bay.Sweep(1)`: `Bay` is a type of `Garage`, read by its name.
    if (types.isTypeWithout(owner, member)) return undefined;
    const type = types.subjectType(owner);
    return type ? valueOf(type) : "untyped";
  };
  const rows = new Map<string, { row: CallInfo; seen: Set<string>; stated: boolean }>();
  for (const call of fn.calls) {
    if (call.column === undefined) continue;
    const row = { ...call };
    const object = objectAt(call.line, call.column, call.name);
    if (Array.isArray(object)) {
      call.withMember = true;
      call.withSubjects = object;
    }
    const had = rows.get(call.name.toLowerCase()) ?? { row, seen: new Set<string>(), stated: memberOf(call.name) !== null };
    had.seen.add(keyOf(object));
    had.stated ||= Array.isArray(object);
    rows.set(call.name.toLowerCase(), had);
  }
  const added: CallInfo[] = [];
  const last = Math.min(fn.endLine, code.length);
  for (let n = [...rows.values()].some((r) => r.stated) ? bodyStart(code, fn) : last + 1; n <= last; n++) {
    for (const m of (code[n - 1] ?? "").matchAll(CALL_SITE)) {
      const had = rows.get(m[0].toLowerCase());
      if (!had?.stated) continue;
      const object = objectAt(n, m.index, m[0]);
      const key = keyOf(object);
      if (object === "untyped" || had.seen.has(key)) continue;
      had.seen.add(key);
      added.push({ ...had.row, name: m[0], line: n, column: m.index, ...(object ? { withMember: true, withSubjects: object } : {}) });
    }
  }
  if (added.length === 0) return;
  fn.calls.push(...added);
  fn.calls.sort((a, b) => a.line - b.line);
}

/** The member a recorded name goes through (`Boss` of `Boss.Score`), or null for a bare name. */
const memberOf = (name: string): string | null => (name.includes(".") ? name.slice(0, name.indexOf(".")) : null);

/** An object of the type as a subject: spelled as one made in place, so a type named through its class (`Match.Kickoff`) is read as a type. */
const valueOf = (type: string | null): string[] => (type ? [`new ${type}()`] : []);

/** Calls with one key are one row: a call on an untyped object is read as one on the procedure's own field. */
function keyOf(object: string[] | "untyped" | undefined): string {
  return Array.isArray(object) ? `.${object.join("|").toLowerCase()}` : "";
}

/**
 * The object a member chain goes on from at the dot in column `dot`: `Garage(2).Bay` of `Garage(2).Bay.Boss`, a `New ` before it
 * included. Null where the chain opens with its dot alone, stands on more than this line, is longer than `MAX_OWNER`, or holds an
 * operand it cannot read.
 */
function chainOwner(line: string, column: number): string | null {
  const text = line.slice(Math.max(0, column - MAX_OWNER), column);
  const dot = text.length;
  let at = dot;
  for (;;) {
    let end = text[at - 1] === "?" ? at - 1 : at;
    while (text[end - 1] === ")") {
      end = openingParen(text, end - 1);
      if (end < 0) return null;
    }
    const name = nameStart(text, end, /\w/);
    // `(club).Boss`: the parentheses are the operand.
    if (name === end && end === at) return null;
    const before = text[name - 1] ?? "";
    if (/[!}\]"$]/.test(before)) return null;
    if (before !== ".") {
      if (name === 0 && column > MAX_OWNER) return null;
      const made = /\bNew\s+$/i.exec(text.slice(Math.max(0, name - 12), name));
      const owner = text.slice(name, dot).replace(/\?(?=\.|$)/g, "");
      // `New Match.Kickoff(…)`: what stands before the first parenthesis is the type's name and no object.
      return !made ? owner : owner.includes("(") ? `New ${owner}` : null;
    }
    at = name - 1;
  }
}

/** Where the run of `part` characters ending at `end` begins. */
function nameStart(text: string, end: number, part: RegExp): number {
  let at = end;
  while (at > 0 && part.test(text[at - 1]!)) at--;
  return at;
}

/** The column of the `(` closed at `close`, or -1. */
function openingParen(text: string, close: number): number {
  let depth = 0;
  for (let i = close; i >= 0; i--) {
    if (text[i] === ")") depth++;
    else if (text[i] === "(" && --depth === 0) return i;
  }
  return -1;
}

/** The type whose object initializer stands around a position (1-based line, 0-based column). */
type InitializerLookup = (line: number, column: number) => string | null | undefined;

/** A `With` block, whose members are the block's own also where an initializer holds the lambda it is in. */
const WITH_BLOCK = /^\s*With\s+(?!_\s*$)[^\s{]/i;
const WITH_END = /^\s*End\s+With\b/i;

/**
 * The type written in the innermost `New Club(…) With { … }` around a position of the procedure: null where its type is
 * not read (an anonymous `New With {`), undefined outside every initializer. An array or `From {` list keeps the one around it.
 */
function initializersOf(code: readonly string[], fn: FunctionInfo): InitializerLookup | null {
  const changes: Array<{ line: number; column: number; made: string | null | undefined }> = [];
  const open: Array<string | null | undefined> = [];
  const at = (line: number, column: number, made: string | null | undefined): void => {
    changes.push({ line, column, made });
  };
  for (let n = fn.line; n <= Math.min(fn.endLine, code.length); n++) {
    const text = code[n - 1] ?? "";
    if (open.length > 0 && WITH_BLOCK.test(text)) {
      open.push(undefined);
      at(n, text.length, undefined);
      continue;
    }
    if (open.length > 0 && WITH_END.test(text)) {
      open.pop();
      at(n, 0, open[open.length - 1]);
      continue;
    }
    for (const m of text.matchAll(/[{}]/g)) {
      if (m[0] === "{") {
        const before = text.slice(0, m.index);
        // `New Club()` / `With {`: the type stands on the line before.
        const whole = /^\s*(?:With\s*)?$/i.test(before) ? `${(code[n - 2] ?? "").replace(/\s_\s*$/, " ")}${before}` : before;
        open.push(madeBefore(whole, open[open.length - 1]));
      } else open.pop();
      at(n, m.index, open[open.length - 1]);
    }
  }
  if (changes.length === 0) return null;
  return (line, column) => {
    let from = 0;
    let to = changes.length;
    while (from < to) {
      const mid = (from + to) >> 1;
      const c = changes[mid]!;
      if (c.line < line || (c.line === line && c.column < column)) from = mid + 1;
      else to = mid;
    }
    return changes[from - 1]?.made;
  };
}

/** The type of the object whose initializer opens after `before`, else what stands around it. */
function madeBefore(before: string, around: string | null | undefined): string | null | undefined {
  const text = before.trimEnd();
  if (!/\bWith$/i.test(text)) return around;
  let head = text.slice(0, -4).trimEnd();
  // The constructor's arguments, and the type's own (`New Squad(Of Player)(4)`).
  while (head.endsWith(")")) head = head.slice(0, Math.max(0, openingParen(head, head.length - 1))).trimEnd();
  const from = nameStart(head, head.length, /[\w.]/);
  return from < head.length && /\bNew\s+$/i.test(head.slice(Math.max(0, from - 12), from)) ? head.slice(from) : null;
}
