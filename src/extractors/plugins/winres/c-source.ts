/** What the C side of a Windows program states about its resources: the calls that open one, and the code that tests an id. */

import type { FileAnalysis } from "../../../types/analysis.js";
import { splitLines } from "../../shared/source-lines.js";
import { C_CODE, CPP_CODE } from "../shared/c-family-code.js";
import { escapeRegex } from "../shared/path-utils.js";
import { callArgsAt, lineIndex } from "../shared/text-scan.js";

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

/** One call or assignment that names a resource. */
export interface Opening {
  in: CFunction;
  line: number;
  callName: string;
  /** The template as written: a name, a number or a string's text. */
  resource: string;
  quoted: boolean;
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

/** The procedure an expression makes: a name, or the first argument of `MakeProcInstance`. */
function procedureOf(expression: string): string | null {
  const thunk = /\bMakeProcInstance\s*\(/.exec(expression);
  return nameAtEnd(thunk ? (callArgsAt(expression, thunk.index + thunk[0].length - 1)[0]?.text ?? "") : expression);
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
  const inner = (made ? (callArgsAt(code, made.index + made[0].length - 1)[0]?.text ?? "") : code).trim();
  if (made && /^\d+$/.test(inner)) return { resource: inner, quoted: false };
  const name = nameAtEnd(inner);
  return name && !/^(?:NULL|nil|nullptr)$/.test(name) ? { resource: name, quoted: false } : null;
}

export function readCSource(file: FileAnalysis, sourceText: string): CSource {
  const hooks = file.language === "c" ? C_CODE : CPP_CODE;
  const lines = splitLines(sourceText);
  const code = hooks.codeLines(lines).join("\n");
  // Strings as written, at the same offsets.
  const raw = hooks.commentFreeLines(lines).join("\n");
  const lineAt = lineIndex(code);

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

  /** What the last assignment to `variable` before `offset` in the function made it. */
  const assigned = (variable: string, fn: CFunction, offset: number): string | null => {
    const assignment = new RegExp(`\\b${escapeRegex(variable)}\\s*=(?!=)([^;]*);`, "g");
    let found: string | null = null;
    for (const m of code.matchAll(assignment)) {
      if (m.index >= offset) break;
      if (lineAt(m.index) >= fn.line) found = procedureOf(m[1]!) ?? found;
    }
    return found;
  };

  const callAt = (callName: string, open: number, offset: number, resource: number, procedure: number): Opening | null => {
    const line = lineAt(offset);
    const fn = around(line);
    const args = callArgsAt(code, open);
    const template = args[resource];
    if (!fn || !template) return null;
    const named = resourceOf(template.text, raw.slice(template.at, template.at + template.text.length));
    if (!named) return null;
    const answer = procedure >= 0 ? args[procedure] : undefined;
    const written = answer ? procedureOf(answer.text) : null;
    const at = named.quoted ? -1 : fn.params.indexOf(named.resource);
    const made = written && !functions.some((f) => f.name === written) ? (assigned(written, fn, offset) ?? written) : written;
    return { in: fn, line, callName, ...named, procedure: made, passedOn: at >= 0 ? { resource: at, procedure: made ? fn.params.indexOf(made) : -1 } : null };
  };
  const openings = (call: RegExp, resource: number, procedure: number): Opening[] => {
    const out: Opening[] = [];
    for (const m of code.matchAll(call)) {
      const found = callAt(m[1]!, m.index + m[0].length - 1, m.index, resource, procedure);
      if (found) out.push(found);
    }
    return out;
  };

  const classMenus = (): Opening[] => {
    const out: Opening[] = [];
    for (const m of code.matchAll(CLASS_MENU)) {
      const fn = around(lineAt(m.index));
      const from = m.index + m[0].length;
      const end = code.indexOf(";", from);
      if (!fn || end < 0) continue;
      const named = resourceOf(code.slice(from, end), raw.slice(from, end));
      if (!named) continue;
      // The class it registers: the nearest `lpfnWndProc` of the function, before or after it.
      let procedure: string | null = null;
      let nearest = Infinity;
      for (const p of code.matchAll(/\blpfnWndProc\s*=(?!=)([^;]*);/g)) {
        const away = Math.abs(p.index - m.index);
        if (around(lineAt(p.index)) !== fn || away >= nearest) continue;
        nearest = away;
        procedure = procedureOf(p[1]!);
      }
      out.push({ in: fn, line: lineAt(m.index), callName: "lpszMenuName", ...named, procedure, passedOn: null });
    }
    return out;
  };

  let tests: Map<string, Array<{ fn: CFunction; isCase: boolean }>> | undefined;
  return {
    file,
    functions,
    dialogs: openings(DIALOG_CALL, 1, 3),
    menus: [...openings(LOAD_MENU, 1, -1), ...classMenus()],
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
