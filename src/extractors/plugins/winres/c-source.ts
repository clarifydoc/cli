/** What the C side of a Windows program states about its resources: the calls that open one, and the code that tests an id. */

import type { FileAnalysis } from "../../../types/analysis.js";
import { splitLines } from "../../shared/source-lines.js";
import { C_CODE, CPP_CODE } from "../shared/c-family-code.js";
import { escapeRegex } from "../shared/path-utils.js";
import { withoutDeadCode } from "../shared/preprocessor-branches.js";
import { callArgsAt, lineIndex } from "../shared/text-scan.js";
import { readFlow, type Given, type Run } from "./flow.js";
import { readMfc, type MfcSource } from "./mfc.js";
import { blockAround, leadOf, reachOf } from "./reach.js";

/** A type as a declaration writes it, and the lines the declaration holds for. */
export interface WrittenType {
  type: string;
  line: number;
  endLine: number;
}

/** What a call says of the function it means, beside the name. */
export interface CallSite {
  line: number;
  /** How many arguments it hands over. */
  args: number;
}

/** A function of the file and where it stands. */
export interface CFunction {
  /** The name a link gives it (`Club.open` for a method). */
  symbol: string;
  name: string;
  /** The class it is a method of, by the name the file gives it. */
  owner: string | null;
  params: string[];
  /** The written types of its parameters and locals, where they are known: one for each declaration of the name. */
  types: ReadonlyMap<string, readonly WrittenType[]>;
  line: number;
  endLine: number;
  /** What it calls, each with its receiver (`club.open`); a call on an expression is left out. */
  calls: string[];
}

/** One resource that a call or an assignment names; a statement that names two (`isCup ? DLG_CUP : DLG_LEAGUE`) is two. */
export interface Opening {
  in: CFunction;
  /** Where the call or the assignment stands in the text. */
  at: number;
  line: number;
  callName: string;
  /** The callee with its receiver, as `CFunction.calls` has it (`club.open`); null for one called on an expression. */
  callee: string | null;
  /** The template as written: a name, a number or a string's text. */
  resource: string;
  quoted: boolean;
  /** One of several an `if` or a `switch` before it chose from: the statement opens this one or another. */
  oneOfSeveral: boolean;
  /** The template is found (`FindResource`), and no call of the function that shows one is given it. */
  isOnlyFound: boolean;
  /** The procedure that answers it, when the same statement or an assignment before it names one. */
  procedure: string | null;
  /** The call leaves the procedure's argument out: the parameter's default answers. */
  isDefaulted: boolean;
  /**
   * The places of the template and the procedure among the function's own parameters: whoever calls it names them. The
   * procedure's is -1 where the function names one itself (`procedure`), or none.
   */
  passedOn: Places | null;
}

/** Where a call or a parameter list names a resource, its type and its procedure; -1 for one it does not. */
export interface Places {
  resource: number;
  type: number;
  procedure: number;
}

/** A function that tests an id. */
export interface IdTest {
  fn: CFunction;
  isCase: boolean;
  isClick: boolean;
}

export interface CSource {
  file: FileAnalysis;
  functions: CFunction[];
  dialogs: Opening[];
  menus: Opening[];
  /** The openings that calls of `name` make, on whatever receiver, whose arguments `at` name the dialog. `isFind`: it hands back what it found. */
  callsOf(name: string, at: Places, isFind: boolean): Opening[];
  /** A parameter or a variable of the function's own: no other function gives it a value. */
  owns(variable: string, fn: CFunction): boolean;
  /**
   * What the file gives a variable that no function owns: the procedure each assignment names, null for one that cannot
   * be read. `isPrivate` when the file declares it `static`: another file's variable of that name is another one.
   */
  given(variable: string): { procedures: Array<string | null>; isPrivate: boolean };
  /**
   * The function sends the clicks it does not know to another window: `SendMessage(hwndPitch, WM_COMMAND, wParam, 0L)`. One
   * for a single id (`case IDC_KICK: SendMessage(…)`) says nothing about the others.
   */
  sendsOn(fn: CFunction): boolean;
  /**
   * The functions with a `case` of the id, or a comparison with it. `isClick` where that is one of what the function was
   * handed: `wParam == IDC_KICK`, and not `idChecked == IDC_KICK`.
   */
  testing(id: string): IdTest[];
  /** The function as it runs for what it is given: what holds at each of its places. */
  runOf(fn: CFunction, given: Given): Run;
  /** Where a function makes a call of its `calls`, and the arguments. A member of that name (`club->Show(…)`) is another function. */
  callsIn(fn: CFunction, callee: string): Array<{ at: number; args: Array<{ from: number; to: number; text: string }> }>;
  /** It has a body in this file, and is not only declared. */
  hasBody(fn: CFunction): boolean;
  /**
   * The procedure that a parameter has by default, where the lines of a class declare a method with that many parameters:
   * `create(int id, DLGPROC proc = LineupBox::boxProc);`. Two overloads that state another one give none.
   */
  defaultOf(method: string, params: number, param: number, within: { line: number; endLine: number }): string | null;
  /**
   * The one method to which a procedure hands the message and its `wParam`: `box->onMessage(message, wParam, lParam)`. None
   * for a procedure that reads the clicks itself: what it hands them to first (`resizer.relay(…)`) is a helper.
   */
  handsMessagesTo(fn: CFunction): (CallSite & { callee: string }) | null;
  /** The call whose name stands at a place. */
  siteAt(at: number): CallSite;
  /** The line of a place in the text. */
  lineAt(at: number): number;
  /** What it states through the macros of MFC. */
  mfc(): MfcSource;
}

const DIALOG_CALL = /\b((?:DialogBox|CreateDialog)(?:Param)?[AW]?)\s*\(/g;
const FIND_RESOURCE = /\b(FindResource[AW]?)\s*\(/g;
const FIND_RESOURCE_EX = /\b(FindResourceEx[AW]?)\s*\(/g;
/** Shows the template that its second argument holds. */
const SHOWS_TEMPLATE = /\b(?:DialogBox|CreateDialog)Indirect(?:Param)?[AW]?\s*\(/g;
const LOAD_MENU = /\b(LoadMenu[AW]?)\s*\(/g;
const CLASS_MENU = /\blpszMenuName\s*=(?!=)/g;
const COMMON_TEMPLATE = /\blpTemplateName\s*=(?!=)/g;
/** The variable a field is written to: `cf.`, `state->font.`. */
const FIELD_OWNER = /(?:[A-Za-z_]\w*[ \t]*(?:\.|->)[ \t]*)+$/;
/** The calls that answer the id of a control or of a message's parameter; any other's answer is none (`DialogBox(…) == IDOK`). */
const ANSWERS_ID = /^(?:LOWORD|HIWORD|LOBYTE|D?WORD|U?INT|int|unsigned|short|long|GET_WM_COMMAND_ID|GetDlgCtrlID|GetWindow(?:Word|Long|LongPtr)[AW]?|GetWindowID|GetMenuItemID|if|while|return|switch|and|or|not)$/;
const CASE = /\bcase[\s(]+([A-Za-z_]\w*)[ \t)]*:/g;
const COMPARED = /==/g;

/** A procedure that reads which control a click is of: its id out of `wParam`, a `case` of one, or a macro that does. */
const READS_CLICKS = "\\b(?:LOWORD|GET_WM_COMMAND_ID|HANDLE_WM_COMMAND|HANDLE_MSG)\\s*\\(|\\bcase[\\s(]+(?!WM_)[A-Za-z_]";

const CPP_CAST = /^(?:static|reinterpret|const)_cast\s*<[^<>()]*>\s*(?=\()/;

/**
 * The name an expression ends in, past its casts and `&`: `(FARPROC)LineupProc` → `LineupProc`, and `&LineupBox::boxProc` →
 * `LineupBox.boxProc`; null for anything else.
 */
export function nameAtEnd(expression: string): string | null {
  let e = expression.trim().replace(CPP_CAST, "");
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
    e = e.replace(CPP_CAST, "");
  }
  return /^(?:::\s*)?[A-Za-z_]\w*(?:\s*::\s*[A-Za-z_]\w*)*$/.test(e) ? e.replace(/^::/, "").replace(/\s*::\s*/g, ".").trim() : null;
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
  const made = /\bMAKE(?:INTRESOURCE[AW]?|LONG)\s*\(/.exec(code);
  const parts = made ? callArgsAt(code, made.index + made[0].length - 1) : [];
  // `MAKELONG(DLG_SCORE, 0)` is the number; with anything in the high word it is another one.
  if (made?.[0].startsWith("MAKELONG") && !/^\s*0[LlUu]*\s*$/.test(parts[1]?.text ?? "")) return null;
  const inner = (made ? (parts[0]?.text ?? "") : code).trim().replace(/^LOWORD\s*\(([^()]*)\)$/, "$1").trim();
  if (made && /^\d+$/.test(inner)) return { resource: inner, quoted: false };
  const name = nameAtEnd(inner);
  return name && !/^(?:NULL|nil|nullptr)$/.test(name) ? { resource: name, quoted: false } : null;
}

/** The type of a resource is that of a dialog: `RT_DIALOG`, or its number. */
const isDialogType = (type: Expression): boolean => /^(?:RT_DIALOG|5)$/.test(resourceOf(type.code, type.raw)?.resource ?? "");

/** The openings without the finds that only ask whether a dialog is there which the same function then shows. */
function withoutQuestions(openings: Opening[]): Opening[] {
  const shown = new Set(openings.filter((o) => !o.isOnlyFound).map((o) => `${o.in.symbol} ${o.in.line} ${o.quoted} ${o.resource}`));
  return openings.filter((o) => !o.isOnlyFound || !shown.has(`${o.in.symbol} ${o.in.line} ${o.quoted} ${o.resource}`));
}

/** Hands on the resource, or the memory of its size, that it is given. */
const HANDS_ON = /^(?:FindResource(?:Ex)?|LoadResource|LockResource|SizeofResource|(?:Global|Local)(?:Alloc|Lock|Handle))[AW]?$/;
/** Its answer is a window or a button, never a template. */
const SHOWS = /^(?:DialogBox|CreateDialog)/;

/**
 * The variables and calls of an expression, each with how many calls it stands within that may make something else of it.
 * What a dialog is shown with is left out.
 */
function namesIn(text: string): Array<{ name: string; offset: number; isCall: boolean; within: number }> {
  const out: Array<{ name: string; offset: number; isCall: boolean; within: number }> = [];
  /** How many such calls are open at each open parenthesis. */
  const open = [0];
  for (const m of text.matchAll(/(?<![\w.>])([A-Za-z_]\w*)\b(\s*\()?(?!\s*(?:\.|->))|[()]/g)) {
    const within = open.at(-1)!;
    const name = m[1];
    if (m[0] === ")") {
      if (open.length > 1) open.pop();
    } else if (!name) open.push(within);
    else {
      if (within < Infinity) out.push({ name, offset: m.index, isCall: !!m[2], within });
      if (m[2]) open.push(SHOWS.test(name) ? Infinity : HANDS_ON.test(name) ? within : within + 1);
    }
  }
  return out;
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

/** The start of a declaration of a local; one that is `static` keeps what an earlier run gave it. */
const DECLARES = /^\s*(?!(?:static|extern|return|else|goto|case|do|if|for|while|switch|sizeof)\b)[A-Za-z_]\w*[\s*]+(?:[A-Za-z_(]|$)/;

/** The name between `lead` and `rest` is one that the statement declares, no value in it: `FARPROC lpOld = lpfnCup`. */
function declares(lead: string, rest: string): boolean {
  // A prototype (`BOOL FAR PASCAL CupProc();`) declares no variable.
  if (!DECLARES.test(lead) || /^\s*\(/.test(rest)) return false;
  // `BOOL (CALLBACK *lpfnCup)(HWND, …)`
  if (/^[\w\s*]+\([\w\s]*\*\s*$/.test(lead)) return /^\s*\)\s*\(/.test(rest);
  let depth = 0;
  let last = 0;
  for (let i = 0; i < lead.length; i++) {
    const ch = lead[i]!;
    if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth--;
    else if (ch === "," && depth === 0) last = i + 1;
  }
  return depth === 0 && /^[\w\s*]*$/.test(lead.slice(last));
}

/** What a call is made on: `club.`, `this->box->`, `League::`. */
const RECEIVER = /(?:[A-Za-z_]\w*\s*(?:\.|->|::)\s*)+$/;
/** A word that may stand before the `::` of a name outside every class: `return ::ShowBox(…)`. */
const WORD_BEFORE_GLOBAL = /^(?:return|else|do|throw|case|new|delete|co_return|co_await|co_yield)\s*::\s*/;

const CHAINED = /^(?:\s*[\w.>-]+\s*=(?!=))*/;

/** How many locals a name is followed through. */
const MAX_LOCALS = 3;
/** How many locals a template goes through from where it is found to where it is shown. */
const MAX_HANDLES = 4;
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
  const add = (fn: FileAnalysis["functions"][number], owner: string | null): void => {
    const types = new Map<string, WrittenType[]>();
    const endLine = fn.endLine ?? fn.line;
    const typed = (name: string, type: string | null | undefined, from = fn.line, to = endLine): void => {
      if (type) types.set(name, [...(types.get(name) ?? []), { type, line: from, endLine: to }]);
    };
    for (const p of fn.params) typed(p.name, p.type);
    for (const l of fn.localTypes ?? []) typed(l.name, l.type, l.line, l.endLine);
    functions.push({
      symbol: owner === null ? fn.name : `${owner}.${fn.name}`, name: fn.name, owner, params: fn.params.map((p) => p.name), types,
      line: fn.line, endLine, calls: fn.calls.filter((c) => !c.receiverCut).map((c) => c.name),
    });
  };
  for (const fn of file.functions) add(fn, null);
  for (const cls of file.classes) for (const m of cls.methods) add(m, cls.name);
  /** The smallest function around a line. */
  const around = (line: number): CFunction | null => {
    let best: CFunction | null = null;
    for (const f of functions) if (f.line <= line && line <= f.endLine && (!best || f.line >= best.line)) best = f;
    return best;
  };

  /** The callee whose name stands at `at`, with its receiver; null where that is no plain name (`clubs[0].open`). */
  const calleeAt = (at: number, name: string): string | null => {
    const before = code.slice(Math.max(0, at - 160), at);
    const receiver = (RECEIVER.exec(before)?.[0] ?? "").replace(WORD_BEFORE_GLOBAL, "");
    const rest = before.slice(0, before.length - receiver.length).trimEnd();
    if (/(?:\.|->)$/.test(rest)) return null;
    // `::Show(…)` is the function outside every class, `make<Club>::of(…)` one of a type that is not read.
    if (/>\s*::$/.test(rest)) return null;
    return `${receiver.replace(/\s*(?:\.|->|::)\s*/g, ".")}${name}`;
  };
  /** The parameter that holds a message's `wParam`: a procedure's third, a method's by its type. */
  const wParamOf = (fn: CFunction): string | undefined =>
    (fn.owner === null ? undefined : fn.params.find((p) => fn.types.get(p)?.[0]?.type === "WPARAM")) ?? fn.params[2];
  const bodyOf = (fn: CFunction): number => {
    const from = lineStarts[fn.line - 1] ?? 0;
    const open = code.indexOf("{", from);
    return open >= 0 && open < (lineStarts[fn.endLine] ?? code.length) ? open : -1;
  };

  /** The first use of a name in the function declares it: null where it does not, else whether as `static`. */
  const declared = (variable: string, fn: CFunction): { isStatic: boolean } | null => {
    const first = inFunction(`(?<![\\w.>])${escapeRegex(variable)}\\b`, fn)[0];
    if (!first) return null;
    const lead = leadOf(code, first.index);
    const kept = lead.replace(/^\s*static\b/, "");
    const end = first.index + variable.length;
    return declares(kept, code.slice(end)) ? { isStatic: kept !== lead } : null;
  };
  /** The name is a local that is new each time the function runs. */
  const isLocal = (variable: string, fn: CFunction): boolean => fn.params.includes(variable) || declared(variable, fn)?.isStatic === false;
  const owns = (variable: string, fn: CFunction): boolean => fn.params.includes(variable) || declared(variable, fn) !== null;
  const assignmentOf = (variable: string): string => `(?<![\\w.>])${escapeRegex(variable)}\\s*(?:(?:[-+*/%&|^]|<<|>>)?=(?!=)|\\+\\+|--)`;
  /** `*lpBox = 0` writes where it points. */
  const writesThrough = (at: number): boolean => /^\s*\*[\s*]*$/.test(leadOf(code, at));
  /** `at` is where the assignment stands, `from` where its value does. */
  type Value = Expression & { at: number; from: number };
  /** What an assignment gives; empty where the variable is changed (`box += kind`, `box++`): that is nothing that can be named. */
  const valueOf = (m: RegExpMatchArray & { index: number }): Value => {
    if (!/[\w\s]=$/.test(m[0])) return { code: "", raw: "", at: m.index, from: m.index };
    // `lpBox = lpOther = "Cup"` gives what the last of them does.
    const from = m.index + m[0].length + CHAINED.exec(code.slice(m.index + m[0].length, m.index + m[0].length + 400))![0].length;
    let end = from;
    for (let depth = 0; end < code.length; end++) {
      const ch = code[end]!;
      if (ch === "(" || ch === "[" || ch === "{") depth++;
      else if ((ch === ")" || ch === "]" || ch === "}") && --depth < 0) break;
      else if (ch === ";" || (ch === "," && depth === 0)) break;
    }
    return { code: code.slice(from, end), raw: raw.slice(from, end), at: m.index, from };
  };
  type Held = { values: Value[]; whole: boolean; kept: boolean; isSet: boolean };
  const held = new Map<string, Held>();
  /**
   * The values `variable` may have at `offset`, the last first: what the assignments of the function before it give, back
   * to one that always runs. `whole` when such a one was met: what the variable was before is then gone. `kept` when it
   * may instead hold what another function, or an earlier run of this one, gave it. `isSet` when anything is assigned at
   * all.
   */
  const valuesAt = (variable: string, fn: CFunction, offset: number): Held => {
    // Every template shown in a function is followed back over the same assignments.
    const key = `${offset}\0${variable}`;
    const known = held.get(key) ?? valuesBefore(variable, fn, offset);
    held.set(key, known);
    return known;
  };
  const valuesBefore = (variable: string, fn: CFunction, offset: number): Held => {
    const found = inFunction(assignmentOf(variable), fn);
    const values: Value[] = [];
    const elsewhere: Value[] = [];
    let seen = 0;
    let i = countBefore(found, offset) - 1;
    for (; i >= 0 && seen < MAX_VALUES; i--) {
      if (writesThrough(found[i]!.index)) continue;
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

  /**
   * The one procedure `answer` names for the call at `offset`, or null. Of what a variable may hold there, only what it
   * may hold on a way that comes by `past` counts: the arm that found the dialog names the procedure too.
   */
  const procedureOf = (answer: string, fn: CFunction, offset: number, past = offset): string | null => {
    let procedures = proceduresOf(answer);
    const written = procedures.length === 1 ? procedures[0]! : null;
    if (written !== null && !functions.some((f) => f.name === written)) {
      // Which of several it is, only the branch taken says.
      const { values } = valuesAt(written, fn, offset);
      const before = past === offset ? values : valuesAt(written, fn, past).values;
      const isOnTheWay = (v: Value): boolean => {
        if (v.at > past) return reachOf(code, past, v.at) !== "never";
        if (!before.some((b) => b.at === v.at)) return false;
        // What gets to the call and not to `past` is another arm's; what gets to neither is from an earlier run.
        return reachOf(code, v.at, past) !== "never" || reachOf(code, v.at, offset) === "never";
      };
      const onTheWay = past === offset ? values : values.filter(isOnTheWay);
      if (onTheWay.length === 0 && values.length > 0) return null;
      const given = new Set(onTheWay.flatMap((v) => proceduresOf(v.code)));
      if (given.size > 0) procedures = [...given];
    }
    return procedures.length === 1 ? procedures[0]! : null;
  };
  type Shown = Pick<Opening, "procedure" | "isOnlyFound">;
  /** The openings of a statement whose template is `template`; `shown` says what answers it. */
  const openingsAt = (callName: string, offset: number, template: Expression, shown: (fn: CFunction) => Shown, isDefaulted = false): Opening[] => {
    const line = lineAt(offset);
    const fn = around(line);
    const named = fn ? resourcesOf(template, fn, offset) : [];
    if (!fn || named.length === 0) return [];
    const { procedure, isOnlyFound } = shown(fn);
    return named.map(({ param, ...resource }) => ({
      in: fn, at: offset, line, callName, callee: calleeAt(offset, callName), ...resource, isOnlyFound, procedure, isDefaulted,
      passedOn: param >= 0 ? { resource: param, type: -1, procedure: procedure ? fn.params.indexOf(procedure) : -1 } : null,
    }));
  };
  const shownHere = (answer: string | undefined, offset: number) => (fn: CFunction): Shown => ({ procedure: answer === undefined ? null : procedureOf(answer, fn, offset), isOnlyFound: false });

  /** The calls of a function that show a template, and where the calls stand that may have made the one they show. */
  const shows = new Map<CFunction, Array<{ at: number; answer: string; made: Set<number> }>>();
  const showsOf = (fn: CFunction) => {
    let known = shows.get(fn);
    if (known) return known;
    known = [];
    shows.set(fn, known);
    for (const m of inFunction(SHOWS_TEMPLATE.source, fn)) {
      const args = callArgsAt(code, m.index + m[0].length - 1);
      if (!args[1]) continue;
      const made = new Set<number>();
      const seen = new Set<string>();
      // Its template back through the locals: `LockResource(hBox)`, `hBox = LoadResource(hInst, hRes)`, `hRes = FindResource(…)`.
      let steps = [{ from: args[1].at, text: args[1].text, at: m.index, others: 0 }];
      for (let hop = 0; hop <= MAX_HANDLES && steps.length > 0; hop++) {
        const next: typeof steps = [];
        for (const { from, text, at, others } of steps) {
          for (const { name, offset, isCall, within } of namesIn(text)) {
            // A function of the program may load the template or copy it; two in a row (`Build(CountItems(lpBox))`) make another.
            const through = others + within;
            if (through > 1) continue;
            if (isCall) {
              made.add(from + offset);
              continue;
            }
            for (const v of valuesAt(name, fn, at).values) {
              const key = `${v.from} ${through}`;
              if (seen.has(key) || !v.code) continue;
              seen.add(key);
              next.push({ from: v.from, text: v.code, at: v.at, others: through });
            }
          }
        }
        steps = next;
      }
      known.push({ at: m.index, answer: args[3]?.text ?? "", made });
    }
    return known;
  };
  /** How the template that the call at `offset` finds is shown: by the calls whose handle comes from there. */
  const shownFrom = (offset: number) => (fn: CFunction): Shown => {
    const by = showsOf(fn).filter(({ made }) => made.has(offset));
    const procedures = new Set(by.map((show) => procedureOf(show.answer, fn, show.at, Math.min(offset, show.at))));
    return { procedure: procedures.size === 1 ? [...procedures][0]! : null, isOnlyFound: by.length === 0 };
  };

  const written = (arg: { at: number; text: string }): Expression => ({ code: arg.text, raw: raw.slice(arg.at, arg.at + arg.text.length) });
  /** The openings that the calls `call` finds make. `isFind`: they hand back a template, and another call shows it. */
  const openings = (call: RegExp, at: Places, isFind = false): Opening[] => {
    const out: Opening[] = [];
    for (const m of code.matchAll(call)) {
      const args = callArgsAt(code, m.index + m[0].length - 1);
      const template = args[at.resource];
      if (!template) continue;
      let type = -1;
      if (at.type >= 0) {
        const stated = args[at.type] && written(args[at.type]!);
        type = around(lineAt(m.index))?.params.indexOf(nameAtEnd(stated?.code ?? "") ?? "") ?? -1;
        if (!stated || (type < 0 && !isDialogType(stated))) continue;
      }
      const isDefaulted = at.procedure >= args.length;
      for (const o of openingsAt(m[1]!, m.index, written(template), isFind ? shownFrom(m.index) : shownHere(args[at.procedure]?.text, m.index), isDefaulted)) {
        if (type < 0) out.push(o);
        // The callers name the type: only with the name do they say which dialog.
        else if (o.passedOn) out.push({ ...o, passedOn: { ...o.passedOn, type } });
      }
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
      if (fn && end >= 0) out.push(...openingsAt(callName, m.index, { code: code.slice(from, end), raw: raw.slice(from, end) }, shownHere(besideIt(procedureField, m.index, fn), m.index)));
    }
    return out;
  };

  const known = new Map<string, { procedures: Array<string | null>; isPrivate: boolean }>();
  const given = (variable: string): { procedures: Array<string | null>; isPrivate: boolean } => {
    const before = known.get(variable);
    if (before) return before;
    const out = { procedures: [] as Array<string | null>, isPrivate: false };
    known.set(variable, out);
    if (!code.includes(variable)) return out;
    for (const m of code.matchAll(new RegExp(assignmentOf(variable), "g"))) {
      const fn = around(lineAt(m.index));
      if ((fn && owns(variable, fn)) || writesThrough(m.index)) continue;
      const value = valueOf(m);
      if (isNothing(value.code)) continue;
      // Outside a function, or in one that was not read, nothing says whose variable it is.
      const names = fn ? proceduresOf(value.code) : [];
      // A parameter or a local is no function, whatever it is called.
      out.procedures.push(fn && names.length === 1 && !owns(names[0]!, fn) ? names[0]! : null);
    }
    for (const m of code.matchAll(new RegExp(`(?<![\\w.>])${escapeRegex(variable)}\\b`, "g"))) {
      const fn = around(lineAt(m.index));
      if (!fn) out.isPrivate ||= /^\s*static\b/.test(leadOf(code, m.index));
      // Whoever gets its address may give it anything.
      else if (/(?<!&)&\s*$/.test(code.slice(Math.max(0, m.index - 40), m.index)) && !owns(variable, fn)) out.procedures.push(null);
    }
    return out;
  };

  /** The statement at `at` runs for some ids only: a `case` of the parameter `id`, or a comparison with it, stands around it. */
  const isForSomeIds = (at: number, id: string, fn: CFunction): boolean => {
    const name = escapeRegex(id);
    const compared = new RegExp(`\\b${name}\\b[\\s)]*==|==[^=&|]*\\b${name}\\b`);
    const from = lineStarts[fn.line - 1] ?? 0;
    for (let inner = at; ; ) {
      if (compared.test(leadOf(code, inner))) return true;
      const { open, word } = blockAround(code, inner);
      if (open <= from) return false;
      // Its own `{` starts a statement too.
      const head = leadOf(code, open - 1);
      if (word === "switch" && new RegExp(`\\b${name}\\b`).test(head)) {
        let depth = 0;
        let label = "";
        for (const m of code.slice(open + 1, inner).matchAll(/[{}]|\b(?:case|default)\b/g)) {
          if (m[0] === "{") depth++;
          else if (m[0] === "}") depth--;
          else if (depth === 0) label = m[0];
        }
        if (label === "case") return true;
      }
      inner = open - 1;
    }
  };

  /** What is compared, up to `end`, is the answer of a call that answers no id. */
  const isOtherAnswer = (end: number): boolean => {
    let at = end - 1;
    while (at >= 0 && /\s/.test(code[at]!)) at--;
    if (code[at] !== ")") return false;
    const least = Math.max(0, at - 1000);
    for (let deep = 0; at >= least; at--) {
      if (code[at] === ")") deep++;
      else if (code[at] === "(" && --deep === 0) break;
    }
    const callee = /([A-Za-z_]\w*)\s*$/.exec(code.slice(Math.max(0, at - 80), Math.max(0, at)))?.[1];
    return callee !== undefined && !answersId(callee, at);
  };
  /** The call of `callee` whose `(` stands at `open` answers an id: a known one, or a macro on the message's parameter alone. */
  const answersId = (callee: string, open: number): boolean => {
    if (ANSWERS_ID.test(callee)) return true;
    const args = callArgsAt(code, open);
    const fn = around(lineAt(open));
    const id = fn ? wParamOf(fn) : undefined;
    return id !== undefined && args.length === 1 && nameAtEnd(args[0]!.text) === id;
  };

  const handed = new Map<CFunction, Map<string, boolean>>();
  /** The variable is a parameter, or a local that one gave its value (`id = LOWORD(wParam)`). */
  const isHanded = (variable: string | undefined, fn: CFunction): boolean => {
    if (variable === undefined || fn.params.includes(variable)) return variable !== undefined;
    let known = handed.get(fn);
    if (!known) handed.set(fn, (known = new Map()));
    let is = known.get(variable);
    if (is === undefined) {
      is = inFunction(assignmentOf(variable), fn).some((m) => (valueOf(m).code.match(/[A-Za-z_]\w*/g) ?? []).some((word) => fn.params.includes(word)));
      known.set(variable, is);
    }
    return is;
  };

  /** What an `==` compares: a name, and the variable or the call's argument on its other side. */
  const comparedAt = (at: number): Array<{ id: string; with: string | undefined }> => {
    const out: Array<{ id: string; with: string | undefined }> = [];
    const left = /([A-Za-z_]\w*)[ \t)]*$/.exec(code.slice(Math.max(0, at - 80), at))?.[1];
    const right = /^[\s(]*([A-Za-z_]\w*)/.exec(code.slice(at + 2, at + 82))?.[1];
    if (right && !isOtherAnswer(at)) out.push({ id: right, with: left });
    const call = /^[\s(]*[A-Za-z_]\w*\s*\(/.exec(code.slice(at + 2, at + 82));
    if (left && (!call || answersId(right!, at + 1 + call[0].length))) {
      const asked = call ? callArgsAt(code, at + 1 + call[0].length)[0]?.text : right;
      out.push({ id: left, with: /([A-Za-z_]\w*)[\s)]*$/.exec(asked ?? "")?.[1] });
    }
    return out;
  };

  const flows = new Map<CFunction, (given: Given) => Run>();
  let tests: Map<string, IdTest[]> | undefined;
  let macros: MfcSource | undefined;
  return {
    file,
    functions,
    dialogs: withoutQuestions([
      ...openings(DIALOG_CALL, { resource: 1, type: -1, procedure: 3 }),
      ...openings(FIND_RESOURCE, { resource: 1, type: 2, procedure: -1 }, true),
      ...openings(FIND_RESOURCE_EX, { resource: 2, type: 1, procedure: -1 }, true),
      ...inFields(COMMON_TEMPLATE, "lpTemplateName", "lpfnHook"),
    ]),
    menus: [...openings(LOAD_MENU, { resource: 1, type: -1, procedure: -1 }), ...inFields(CLASS_MENU, "lpszMenuName", "lpfnWndProc")],
    callsOf: (name, at, isFind) => (code.includes(name) ? openings(new RegExp(`\\b(${escapeRegex(name)})\\s*\\(`, "g"), at, isFind).filter((o) => o.in.name !== name || (o.callee !== name && o.at > bodyOf(o.in) && bodyOf(o.in) >= 0)) : []),
    owns,
    given,
    sendsOn: (fn) =>
      inFunction("\\b(?:Send|Post)Message[AW]?\\s*\\(", fn).some((m) => {
        const args = callArgsAt(code, m.index + m[0].length - 1).map((a) => a.text.trim());
        return args[1] === "WM_COMMAND" && args[2] !== undefined && args[2] === wParamOf(fn) && !isForSomeIds(m.index, args[2], fn);
      }),
    testing(id) {
      if (!tests) {
        tests = new Map();
        const add = (name: string, offset: number, isCase: boolean, compared?: string): void => {
          const fn = around(lineAt(offset));
          if (!fn) return;
          const list = tests!.get(name) ?? [];
          const isClick = isCase || isHanded(compared, fn);
          const same = list.find((t) => t.fn === fn);
          if (same) {
            same.isCase ||= isCase;
            same.isClick ||= isClick;
          } else list.push({ fn, isCase, isClick });
          tests!.set(name, list);
        };
        for (const m of code.matchAll(CASE)) add(m[1]!, m.index, true);
        for (const m of code.matchAll(COMPARED)) for (const c of comparedAt(m.index)) add(c.id, m.index, false, c.with);
      }
      return tests.get(id) ?? [];
    },
    runOf(fn, given) {
      let flow = flows.get(fn);
      if (!flow) {
        const [from, to] = [lineStarts[fn.line - 1] ?? 0, lineStarts[fn.endLine] ?? code.length];
        flows.set(fn, (flow = readFlow({ code, from, to, params: fn.params, owns: (name) => owns(name, fn), answersId })));
      }
      return flow(given);
    },
    callsIn(fn, callee) {
      const name = callee.slice(callee.lastIndexOf(".") + 1);
      return inFunction(`\\b${escapeRegex(name)}\\s*\\(`, fn).filter((m) => calleeAt(m.index, name) === callee).map((m) => ({
        at: m.index,
        args: callArgsAt(code, m.index + m[0].length - 1).map(({ at, text }) => ({ from: at, to: at + text.length, text })),
      }));
    },
    lineAt,
    siteAt: (at) => ({ line: lineAt(at), args: callArgsAt(code, code.indexOf("(", at)).length }),
    mfc: () => (macros ??= readMfc(code)),
    hasBody: (fn) => bodyOf(fn) >= 0,
    defaultOf(method, params, param, { line, endLine }) {
      const stated = new Set<string>();
      const from = lineStarts[line - 1] ?? 0;
      for (const m of code.slice(from, lineStarts[endLine] ?? code.length).matchAll(new RegExp(`\\b${escapeRegex(method)}\\s*\\(`, "g"))) {
        const args = callArgsAt(code, from + m.index + m[0].length - 1);
        const value = args.length === params ? /=([^=]*)$/.exec(args[param]?.text ?? "")?.[1] : undefined;
        const name = value === undefined || isNothing(value) ? null : nameAtEnd(value);
        if (name) stated.add(name);
      }
      return stated.size === 1 ? [...stated][0]! : null;
    },
    handsMessagesTo(fn) {
      const [, message, wParam] = fn.params;
      if (!message || !wParam || inFunction(`${READS_CLICKS}|\\b${escapeRegex(wParam)}\\b[\\s)]*==`, fn).length > 0) return null;
      const to = new Map<string, CallSite>();
      for (const m of inFunction("(?:\\.|->)\\s*([A-Za-z_]\\w*)\\s*\\(", fn)) {
        const args = callArgsAt(code, m.index + m[0].length - 1).map((a) => a.text.trim());
        if (!args.some((a, i) => a === message && args[i + 1] === wParam)) continue;
        to.set(calleeAt(m.index + m[0].indexOf(m[1]!), m[1]!) ?? `?.${m[1]!}`, { line: lineAt(m.index), args: args.length });
      }
      return to.size === 1 ? [...to].map(([callee, site]) => ({ callee, ...site }))[0]! : null;
    },
  };
}
