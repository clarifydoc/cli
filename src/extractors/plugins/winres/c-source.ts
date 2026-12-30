/** What the C side of a Windows program states about its resources: the calls that open one, and the code that tests an id. */

import type { FileAnalysis } from "../../../types/analysis.js";
import { splitLines } from "../../shared/source-lines.js";
import { C_CODE, CPP_CODE } from "../shared/c-family-code.js";
import { escapeRegex } from "../shared/path-utils.js";
import { withoutDeadCode } from "../shared/preprocessor-branches.js";
import { callArgsAt, lineIndex } from "../shared/text-scan.js";
import { leadOf, reachOf } from "./reach.js";

/** A function of the file and where it stands. */
export interface CFunction {
  /** The name a link gives it (`Club.open` for a method). */
  symbol: string;
  name: string;
  params: string[];
  line: number;
  endLine: number;
  calls: string[];
}

/** One resource that a call or an assignment names; a statement that names two (`isCup ? DLG_CUP : DLG_LEAGUE`) is two. */
export interface Opening {
  in: CFunction;
  line: number;
  callName: string;
  /** The template as written: a name, a number or a string's text. */
  resource: string;
  quoted: boolean;
  /** One of several an `if` or a `switch` before it chose from: the statement opens this one or another. */
  oneOfSeveral: boolean;
  /** The procedure that answers it, when the same statement or an assignment before it names one. */
  procedure: string | null;
  /**
   * The places of the template and the procedure among the function's own parameters: whoever calls it names them. The
   * procedure's is -1 where the function names one itself (`procedure`), or none.
   */
  passedOn: { resource: number; procedure: number } | null;
}

export interface CSource {
  file: FileAnalysis;
  functions: CFunction[];
  dialogs: Opening[];
  menus: Opening[];
  /** The openings that calls of `name` make, its argument `resource` naming the dialog. */
  callsOf(name: string, resource: number, procedure: number): Opening[];
  /** The functions with a `case` of the id, or a comparison with it. */
  testing(id: string): Array<{ fn: CFunction; isCase: boolean }>;
}

const DIALOG_CALL = /\b((?:DialogBox|CreateDialog)(?:Param)?[AW]?)\s*\(/g;
const LOAD_MENU = /\b(LoadMenu[AW]?)\s*\(/g;
const CLASS_MENU = /\blpszMenuName\s*=(?!=)/g;
const COMMON_TEMPLATE = /\blpTemplateName\s*=(?!=)/g;
/** The variable a field is written to: `cf.`, `state->font.`. */
const FIELD_OWNER = /(?:[A-Za-z_]\w*[ \t]*(?:\.|->)[ \t]*)+$/;
const CASE = /\bcase[\s(]+([A-Za-z_]\w*)[ \t)]*:/g;
const COMPARED = /==/g;

/** The name an expression ends in, past its casts and `&`: `(FARPROC)LineupProc` → `LineupProc`; null for anything else. */
function nameAtEnd(expression: string): string | null {
  let e = expression.trim();
  while (e.startsWith("(") || e.startsWith("&")) {
    if (e.startsWith("&")) e = e.slice(1).trim();
    else {
      let depth = 0;
      let close = 0;
      for (; close < e.length; close++) {
        if (e[close] === "(") depth++;
        else if (e[close] === ")" && --depth === 0) break;
      }
      // A pair around the whole is no cast.
      e = close >= e.length - 1 ? e.slice(1, -1).trim() : e.slice(close + 1).trim();
    }
  }
  return /^[A-Za-z_]\w*$/.test(e) ? e : null;
}

/** A string that is the whole argument, past casts and the macros that only spell it: `(LPSTR)"Score"`, `TEXT("Score")`. */
const WHOLE_STRING = /^\s*(?:\([\w \t*]*\)\s*)*\(?\s*(?:(?:_T|_TEXT|__T|TEXT|MAKEINTRESOURCE[AW]?)\s*\(\s*)?L?"([^"]*)"[\s)]*$/;

/** The resource an argument names: `MAKEINTRESOURCE(DLG_SCORE)`, `"Score"`, `(LPSTR)"Score"`, or a plain name. */
function resourceOf(code: string, raw: string): { resource: string; quoted: boolean } | null {
  if (raw.includes('"')) {
    const text = WHOLE_STRING.exec(raw)?.[1];
    // `"#101"` is the resource numbered so.
    return text ? { resource: text.replace(/^#(?=\d+$)/, ""), quoted: true } : null;
  }
  const made = /\bMAKEINTRESOURCE[AW]?\s*\(/.exec(code);
  const inner = (made ? (callArgsAt(code, made.index + made[0].length - 1)[0]?.text ?? "") : code).trim().replace(/^LOWORD\s*\(([^()]*)\)$/, "$1").trim();
  if (made && /^\d+$/.test(inner)) return { resource: inner, quoted: false };
  const name = nameAtEnd(inner);
  return name && !/^(?:NULL|nil|nullptr)$/.test(name) ? { resource: name, quoted: false } : null;
}

/** What may stand before a pair of parentheses that still names one resource: casts, and the macros that spell it. */
const SPELLS_IT = /^\s*(?:\([\w \t*]*\)\s*)*(?:MAKEINTRESOURCE[AW]?|_T|_TEXT|__T|TEXT)?\s*$/;

/** An expression as code (strings blanked) and as written, at the same offsets. */
interface Expression {
  code: string;
  raw: string;
}

/**
 * The expressions a condition chooses from, each in the casts and macros around it: `MAKEINTRESOURCE(isCup ? DLG_CUP :
 * DLG_LEAGUE)` is two. What the condition itself says is none of them. An expression without a condition is itself.
 */
function choicesOf({ code, raw }: Expression): Expression[] {
  let depth = 0;
  let asked = -1;
  let nested = 0;
  for (let i = 0; i < code.length; i++) {
    const ch = code[i]!;
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") depth--;
    else if (depth !== 0) continue;
    else if (ch === "?") {
      if (asked < 0) asked = i;
      else nested++;
    } else if (ch === ":" && asked >= 0 && nested-- === 0) {
      const part = (from: number, to: number): Expression => ({ code: code.slice(from, to), raw: raw.slice(from, to) });
      return [...choicesOf(part(asked + 1, i)), ...choicesOf(part(i + 1, code.length))];
    }
  }
  const end = code.trimEnd().length - 1;
  if (!code.includes("?") || code[end] !== ")") return [{ code, raw }];
  let open = end;
  for (let deep = 0; open >= 0; open--) {
    if (code[open] === ")") deep++;
    else if (code[open] === "(" && --deep === 0) break;
  }
  if (open < 0 || !SPELLS_IT.test(code.slice(0, open))) return [{ code, raw }];
  const around = (text: string, inner: string): string => `${text.slice(0, open + 1)}${inner})`;
  return choicesOf({ code: code.slice(open + 1, end), raw: raw.slice(open + 1, end) }).map((c) => ({ code: around(code, c.code), raw: around(raw, c.raw) }));
}

const isNothing = (code: string): boolean => /^(?:NULL|nil|nullptr|0L?)$/.test(nameAtEnd(code) ?? code.trim());

/** The procedures an expression may make, each arm of a condition: a name, or the first argument of `MakeProcInstance`. */
function proceduresOf(expression: string): string[] {
  const names = choicesOf({ code: expression, raw: expression }).flatMap(({ code }) => {
    const thunk = /\bMakeProcInstance\s*\(/.exec(code);
    const made = thunk ? (callArgsAt(code, thunk.index + thunk[0].length - 1)[0]?.text ?? "") : code;
    return choicesOf({ code: made, raw: made }).map((c) => (isNothing(c.code) ? null : nameAtEnd(c.code)));
  });
  return [...new Set(names.filter((n) => n !== null))];
}

/** A declaration of a local up to its name; one that is `static` keeps what an earlier run gave it. */
const DECLARES = /^\s*(?!(?:static|extern|return|else|goto|case|do)\b)[A-Za-z_]\w*[\s*]+(?:[A-Za-z_]|$)/;

/** How many locals a name is followed through. */
const MAX_LOCALS = 3;
/** How many assignments before a use are looked at, the nearest first: a table of cases may hold thousands. */
const MAX_VALUES = 16;

export function readCSource(file: FileAnalysis, sourceText: string): CSource {
  const hooks = file.language === "c" ? C_CODE : CPP_CODE;
  // Strings as written, at the same offsets as the code. A comment goes first: an `#if 0` in one starts nothing.
  const raw = withoutDeadCode(hooks.commentFreeLines(splitLines(sourceText)).join("\n"), file.language === "cpp");
  const code = hooks.codeLines(raw.split("\n")).join("\n");
  const lineAt = lineIndex(code);
  const lineStarts = [0];
  for (let i = code.indexOf("\n"); i >= 0; i = code.indexOf("\n", i + 1)) lineStarts.push(i + 1);
  const foundIn = new Map<CFunction, Map<string, Array<RegExpMatchArray & { index: number }>>>();
  /** What `pattern` finds in the lines of a function, in order. */
  const inFunction = (pattern: string, fn: CFunction): Array<RegExpMatchArray & { index: number }> => {
    let known = foundIn.get(fn);
    if (!known) foundIn.set(fn, (known = new Map()));
    let found = known.get(pattern);
    if (!found) {
      const from = lineStarts[fn.line - 1] ?? 0;
      found = [...code.slice(from, lineStarts[fn.endLine] ?? code.length).matchAll(new RegExp(pattern, "g"))].map((m) => Object.assign(m, { index: m.index + from }));
      known.set(pattern, found);
    }
    return found;
  };
  /** How many of `found`, which is in order, stand before `offset`. */
  const countBefore = (found: ReadonlyArray<{ index: number }>, offset: number): number => {
    let low = 0;
    for (let high = found.length; low < high; ) {
      const middle = (low + high) >> 1;
      if (found[middle]!.index < offset) low = middle + 1;
      else high = middle;
    }
    return low;
  };

  const functions: CFunction[] = [];
  const add = (fn: FileAnalysis["functions"][number], symbol: string): void =>
    void functions.push({
      symbol, name: fn.name, params: fn.params.map((p) => p.name), line: fn.line, endLine: fn.endLine ?? fn.line,
      calls: fn.calls.map((c) => c.name),
    });
  for (const fn of file.functions) add(fn, fn.name);
  for (const cls of file.classes) for (const m of cls.methods) add(m, `${cls.name}.${m.name}`);
  /** The smallest function around a line. */
  const around = (line: number): CFunction | null => {
    let best: CFunction | null = null;
    for (const f of functions) if (f.line <= line && line <= f.endLine && (!best || f.line >= best.line)) best = f;
    return best;
  };

  /** The name is a local that is new each time the function runs: where it first stands, it is declared. */
  const isLocal = (variable: string, fn: CFunction): boolean => {
    if (fn.params.includes(variable)) return true;
    const first = inFunction(`(?<![\\w.>])${escapeRegex(variable)}\\b`, fn)[0];
    return first !== undefined && DECLARES.test(leadOf(code, first.index));
  };
  type Value = Expression & { at: number };
  /** What an assignment gives; empty where the variable is changed (`box += kind`, `box++`): that is nothing that can be named. */
  const valueOf = (m: RegExpMatchArray & { index: number }): Value => {
    if (!/[\w\s]=$/.test(m[0])) return { code: "", raw: "", at: m.index };
    const from = m.index + m[0].length;
    let end = from;
    for (let depth = 0; end < code.length; end++) {
      const ch = code[end]!;
      if (ch === "(" || ch === "[" || ch === "{") depth++;
      else if ((ch === ")" || ch === "]" || ch === "}") && --depth < 0) break;
      else if (ch === ";" || (ch === "," && depth === 0)) break;
    }
    return { code: code.slice(from, end), raw: raw.slice(from, end), at: m.index };
  };
  /**
   * The values `variable` may have at `offset`, the last first: what the assignments of the function before it give, back
   * to one that always runs. `whole` when such a one was met: what the variable was before is then gone. `kept` when it
   * may instead hold what another function, or an earlier run of this one, gave it. `isSet` when anything is assigned at
   * all.
   */
  const valuesAt = (variable: string, fn: CFunction, offset: number): { values: Value[]; whole: boolean; kept: boolean; isSet: boolean } => {
    const found = inFunction(`(?<![\\w.>])${escapeRegex(variable)}\\s*(?:(?:[-+*/%&|^]|<<|>>)?=(?!=)|\\+\\+|--)`, fn);
    const values: Value[] = [];
    const elsewhere: Value[] = [];
    let seen = 0;
    let i = countBefore(found, offset) - 1;
    for (; i >= 0 && seen < MAX_VALUES; i--) {
      // `*lpBox = 0` writes where it points.
      if (/^\s*\*[\s*]*$/.test(leadOf(code, found[i]!.index))) continue;
      seen++;
      const value = valueOf(found[i]!);
      const reach = reachOf(code, value.at, offset);
      (reach === "never" ? elsewhere : values).push(value);
      if (reach === "always") return { values, whole: true, kept: false, isSet: true };
    }
    if (seen === 0) return { values, whole: false, kept: false, isSet: false };
    if (isLocal(variable, fn)) return { values, whole: false, kept: i >= 0, isSet: true };
    // A window procedure sets it for one message and uses it for another.
    return { values: [...values, ...elsewhere], whole: false, kept: true, isSet: true };
  };

  type Named = Pick<Opening, "resource" | "quoted" | "oneOfSeveral"> & { param: number };
  /** The resources an expression at `offset` names: each arm of a condition, and for a local what it was given. */
  const resourcesOf = (expression: Expression, fn: CFunction, offset: number, locals = 0): Named[] => {
    const out: Named[] = [];
    for (const choice of choicesOf(expression)) {
      const named = resourceOf(choice.code, choice.raw);
      if (!named) continue;
      const param = named.quoted ? -1 : fn.params.indexOf(named.resource);
      const { values, whole, kept, isSet } = named.quoted ? { values: [], whole: false, kept: false, isSet: false } : valuesAt(named.resource, fn, offset);
      const given = values.filter((v) => !isNothing(v.code));
      const own = param >= 0 && !whole;
      if (!isSet || own) out.push({ ...named, param, oneOfSeveral: given.length > 0 });
      if (locals === MAX_LOCALS) continue;
      for (const value of given) {
        for (const n of resourcesOf(value, fn, value.at, locals + 1)) out.push({ ...n, oneOfSeveral: n.oneOfSeveral || own || kept || given.length > 1 });
      }
    }
    return out;
  };

  /** The openings of a statement whose template is `template` and whose procedure `answer` says. */
  const openingsAt = (callName: string, offset: number, template: Expression, answer: string | undefined): Opening[] => {
    const line = lineAt(offset);
    const fn = around(line);
    if (!fn) return [];
    const named = resourcesOf(template, fn, offset);
    let procedures = answer === undefined ? [] : proceduresOf(answer);
    const written = procedures.length === 1 ? procedures[0]! : null;
    if (written !== null && !functions.some((f) => f.name === written)) {
      const given = valuesAt(written, fn, offset).values.map((v) => proceduresOf(v.code)).filter((names) => names.length > 0);
      // One dialog takes the last; which of several dialogs goes with which of several procedures is not said here.
      if (given.length > 0) procedures = named.length > 1 ? [...new Set(given.flat())] : given[0]!;
    }
    const procedure = procedures.length === 1 ? procedures[0]! : null;
    return named.map(({ param, ...resource }) => ({
      in: fn, line, callName, ...resource, procedure, passedOn: param >= 0 ? { resource: param, procedure: procedure ? fn.params.indexOf(procedure) : -1 } : null,
    }));
  };
  const written = (from: number, to: number): Expression => ({ code: code.slice(from, to), raw: raw.slice(from, to) });
  const openings = (call: RegExp, resource: number, procedure: number): Opening[] => {
    const out: Opening[] = [];
    for (const m of code.matchAll(call)) {
      const args = callArgsAt(code, m.index + m[0].length - 1);
      const template = args[resource];
      if (template) out.push(...openingsAt(m[1]!, m.index, written(template.at, template.at + template.text.length), args[procedure]?.text));
    }
    return out;
  };

  const ownerAt = (at: number): string | undefined => FIELD_OWNER.exec(code.slice(Math.max(0, at - 80), at))?.[0].replace(/\s/g, "");
  /** The structure is handed to a call between the two places: what is written to it afterwards is for the next one. */
  const isUsed = (owner: string, from: number, to: number): boolean => {
    const isPointer = owner.endsWith("->");
    const path = owner.replace(/(?:\.|->)$/, "").split(/(\.|->)/).map(escapeRegex).join("\\s*");
    const used = isPointer ? `(?<!sizeof[ \\t]?)[(,]\\s*(?:\\([\\w \\t*]*\\)\\s*)?${path}\\s*[,)]` : `&\\s*${path}\\b(?!\\s*(?:\\.|->|\\[))`;
    return new RegExp(used).test(code.slice(from, to));
  };
  /** What `field` of the structure written at `at` is when that is used: set before it, else after it. */
  const besideIt = (field: string, at: number, fn: CFunction): string | undefined => {
    const owner = ownerAt(at);
    if (!owner) return undefined;
    const found = inFunction(`\\b${field}\\s*=(?!=)([^;]*);`, fn);
    const first = countBefore(found, at);
    for (const step of [-1, 1]) {
      for (let i = step < 0 ? first - 1 : first, seen = 0; i >= 0 && i < found.length && seen < MAX_VALUES; i += step, seen++) {
        const m = found[i]!;
        const [from, to] = step < 0 ? [m.index, at] : [at, m.index];
        if (ownerAt(m.index) !== owner) continue;
        if (isUsed(owner, from, to)) break;
        if (reachOf(code, from, to) === "never") continue;
        if (!isNothing(m[1]!)) return m[1]!;
        break;
      }
    }
    return undefined;
  };
  /** The resources written to a field of a structure, answered by the procedure in another field of it. */
  const inFields = (field: RegExp, callName: string, procedureField: string): Opening[] => {
    const out: Opening[] = [];
    for (const m of code.matchAll(field)) {
      const from = m.index + m[0].length;
      const end = code.indexOf(";", from);
      const fn = around(lineAt(m.index));
      if (fn && end >= 0) out.push(...openingsAt(callName, m.index, written(from, end), besideIt(procedureField, m.index, fn)));
    }
    return out;
  };

  let tests: Map<string, Array<{ fn: CFunction; isCase: boolean }>> | undefined;
  return {
    file,
    functions,
    dialogs: [...openings(DIALOG_CALL, 1, 3), ...inFields(COMMON_TEMPLATE, "lpTemplateName", "lpfnHook")],
    menus: [...openings(LOAD_MENU, 1, -1), ...inFields(CLASS_MENU, "lpszMenuName", "lpfnWndProc")],
    callsOf: (name, resource, procedure) => (code.includes(name) ? openings(new RegExp(`\\b(${escapeRegex(name)})\\s*\\(`, "g"), resource, procedure).filter((o) => o.in.name !== name) : []),
    testing(id) {
      if (!tests) {
        tests = new Map();
        const add = (name: string, offset: number, isCase: boolean): void => {
          const fn = around(lineAt(offset));
          if (!fn) return;
          const list = tests!.get(name) ?? [];
          const same = list.find((t) => t.fn === fn);
          if (same) same.isCase ||= isCase;
          else list.push({ fn, isCase });
          tests!.set(name, list);
        };
        for (const m of code.matchAll(CASE)) add(m[1]!, m.index, true);
        for (const m of code.matchAll(COMPARED)) {
          const left = /([A-Za-z_]\w*)[ \t)]*$/.exec(code.slice(Math.max(0, m.index - 80), m.index))?.[1];
          const right = /^[\s(]*([A-Za-z_]\w*)/.exec(code.slice(m.index + 2, m.index + 82))?.[1];
          if (left) add(left, m.index, false);
          if (right) add(right, m.index, false);
        }
      }
      return tests.get(id) ?? [];
    },
  };
}
