/**
 * What holds where a C function stands at one of its places: which ids it was asked for (`case IDM_SCORE:`,
 * `if (id == IDM_SCORE)`), and whether the place runs at all for the constants it was handed.
 *
 * One pass follows the statements in order and carries what is known of each variable: past the arms of `if`, `switch`
 * and `#if`, a `return` or `break` before the place, a `!`, `&&`, `||` and `?:` around it, and what is assigned on the way.
 * Where two ways meet, what holds on both is left. A variable a loop sets is unknown in it. What cannot be read narrows
 * nothing. An `#if` whose arms are not whole statements is read by its first arm.
 */

/** What a variable may hold: one of `ids`, with `not` anything but them, or anything (null). */
interface Value {
  ids: ReadonlySet<string> | null;
  not: boolean;
  /** It is what the function was handed, and no constant: the id of a click, a message. */
  isAsked: boolean;
}

/** What is known of the variables; null where no way leads. */
type State = {
  vars: ReadonlyMap<string, Value>;
  /** On every way here a name was compared with a number: they may be the same. */
  isUnsure: boolean;
} | null;

/** What a place is asked for: any of `ids`, or with `not` none of them. */
export interface Fact {
  ids: ReadonlySet<string>;
  not: boolean;
}

export interface Standing {
  facts: Fact[];
  isUnsure: boolean;
}

/** A parameter's constant; null for a value that is neither a constant nor what the caller was handed. One left out is the latter. */
export type Given = ReadonlyMap<string, string | null>;

/** A function as it runs for what it was given. */
export interface Run {
  /** What holds at a place; null where none of its ways lead. */
  at(offset: number): Standing | null;
  /** What an argument at `from`…`to` hands on: a constant, null as in `Given`, undefined for what the function was handed. */
  handed(from: number, to: number): string | null | undefined;
}

export interface FlowText {
  code: string;
  /** The function in it: from its first line to the end of its last. */
  from: number;
  to: number;
  params: readonly string[];
  /** The name is a parameter or a variable of the function's own. */
  owns(name: string): boolean;
  /** The call of `callee` whose `(` stands at `open` answers the id in its argument: `LOWORD(wParam)`. */
  answersId(callee: string, open: number): boolean;
}

interface Tok {
  text: string;
  at: number;
  end: number;
}

type Expr =
  | { kind: "either"; from: number; to: number; test: Expr; yes: Expr; no: Expr }
  /** `items` in order; `last` when the last one is the value (a comma), else an assignment. */
  | { kind: "list"; from: number; to: number; items: Expr[]; last: boolean }
  | { kind: "and" | "or"; from: number; to: number; items: Expr[] }
  | { kind: "not"; from: number; to: number; item: Expr }
  | { kind: "equal"; from: number; to: number; left: Expr; right: Expr; not: boolean }
  | { kind: "other"; from: number; to: number };

interface Frame {
  breaks: State[];
  /** Of a `switch`: what holds before it, what it asks for, and all its labels. */
  choice: { entry: State; subject: string | null; labels: ReadonlySet<string>; hasDefault: boolean } | null;
}

const TOKEN = /^[ \t]*#(?:.*\\\n)*.*$|\w+|::|\S/gm;
const DIRECTIVE = /^[ \t]*#[ \t]*(\w+)/;
const ASSIGNED = /(?<![\w.]|->)([A-Za-z_]\w*)\s*(?:((?:[-+*/%&|^]|<<|>>)?=)(?!=)|\+\+|--)|(?:\+\+|--)\s*([A-Za-z_]\w*)|&(?<=[(,=]\s*&)\s*([A-Za-z_]\w*)/g;
const STARTS = /^(?:if|else|for|while|do|switch|case|default|return|break|continue|goto)$/;
const CAST = /^\(\s*[A-Za-z_][\w\s*]*\)\s*(?=[\w(])/;
const NUMBER = /^(0x[\da-f]+|\d+)[lu]*$/i;
const CONSTANT = /^(?:\d+|[A-Z][A-Z0-9_]*)$/;
const NONE: ReadonlySet<string> = new Set();
/** A function nested deeper is not read: nothing is known of its places. */
const MAX_NESTING = 250;
const UNREAD: Run = { at: () => ({ facts: [], isUnsure: true }), handed: () => null };

/** Two constants as written: the same one, two, or (a name and a number, a name that may be a variable) not told. */
function compare(a: string, b: string): "same" | "different" | "mixed" | "unknown" {
  if (a === b) return "same";
  if (!CONSTANT.test(a) || !CONSTANT.test(b)) return "unknown";
  return /^\d/.test(a) === /^\d/.test(b) ? "different" : "mixed";
}

function either(values: readonly Value[]): Value {
  const isAsked = values.some((v) => v.isAsked);
  if (values.some((v) => v.ids === null)) return { ids: null, not: false, isAsked };
  const any = new Set<string>();
  let none: ReadonlySet<string> | null = null as ReadonlySet<string> | null;
  for (const { ids, not } of values) {
    if (!not) for (const id of ids!) any.add(id);
    else if (none === null || none === ids) none = ids;
    else none = new Set([...none].filter((id: string) => ids!.has(id)));
  }
  if (none === null) return { ids: any, not: false, isAsked };
  const left: ReadonlySet<string> = any.size === 0 ? none : new Set([...none].filter((id) => !any.has(id)));
  return left.size > 0 ? { ids: left, not: true, isAsked } : { ids: null, not: false, isAsked };
}

/** The text with the arms of an `#if` that are no whole statements left out but the first, at the same offsets. */
function withWholeArms(text: string): string {
  if (!/^[ \t]*#/m.test(text)) return text;
  const blank = (from: number, to: number): void => void (text = text.slice(0, from) + text.slice(from, to).replace(/[^\n]/g, " ") + text.slice(to));
  /** The last character that is no line of the preprocessor's. */
  const lastBefore = (from: number, to: number): string => {
    for (let end = to; end > from; ) {
      const start = Math.max(from, text.lastIndexOf("\n", end - 1) + 1);
      const line = text.slice(start, end).trim();
      if (line && !line.startsWith("#")) return line.at(-1)!;
      end = start - 1;
    }
    return "";
  };
  const isWhole = (from: number, to: number): boolean => {
    const last = lastBefore(from, to);
    if (last && !/[;}:]/.test(last)) return false;
    const arm = text.slice(from, to);
    if (/^\s*else\b/.test(arm)) return false;
    let depth = 0;
    for (const m of arm.matchAll(/[{}]/g)) if ((depth += m[0] === "{" ? 1 : -1) < 0) return false;
    return depth === 0;
  };
  const open: Array<Array<{ at: number; end: number }>> = [];
  for (const m of [...text.matchAll(/^[ \t]*#[ \t]*(if|ifdef|ifndef|elif|elifdef|elifndef|else|endif)\b.*$/gm)]) {
    const here = { at: m.index, end: m.index + m[0].length };
    if (m[1]!.startsWith("if")) open.push([here]);
    else open.at(-1)?.push(here);
    if (m[1] !== "endif") continue;
    const marks = open.pop();
    if (!marks) continue;
    const before = lastBefore(0, marks[0]!.at);
    const arms = marks.slice(1).map((mark, i) => [marks[i]!.end, mark.at] as const);
    if ((!before || /[;{}:]/.test(before)) && arms.every(([from, to]) => isWhole(from, to)) && !/^\s*else\b/.test(text.slice(here.end, here.end + 200))) continue;
    for (const [from, to] of arms.slice(1)) blank(from, to);
    for (const mark of marks) blank(mark.at, mark.end);
  }
  return text;
}

/** Reads a function; the answer runs it for what it is given. */
export function readFlow({ code: whole, from: base, to: last, params, owns, answersId }: FlowText): (given: Given) => Run {
  const code = withWholeArms(whole.slice(base, last));
  const toks: Tok[] = [];
  for (const m of code.matchAll(TOKEN)) toks.push({ text: m[0], at: m.index, end: m.index + m[0].length });
  /** The bracket that closes each open one. */
  const closing = new Map<number, number>();
  /** The same by place in the text. */
  const closingAt = new Map<number, number>();
  const open: number[] = [];
  const opener = new Map([[")", "("], ["]", "["], ["}", "{"]]);
  let isTooDeep = false;
  /** What nests without a bracket since the last statement ended: `if (a) while (b)`, `a ? b : c ? d : e`. */
  let unbraced = 0;
  toks.forEach((t, i) => {
    if (/^[;{}]$/.test(t.text)) unbraced = 0;
    else if (/^(?:if|for|while|do|switch|\?)$/.test(t.text)) unbraced++;
    isTooDeep ||= open.length + unbraced > MAX_NESTING;
    if (/^[([{]$/.test(t.text)) open.push(i);
    else if (opener.has(t.text)) {
      let k = open.length - 1;
      // A `}` ends what a `(` left open; a `)` too many ends nothing.
      while (k >= 0 && toks[open[k]!]!.text !== opener.get(t.text)) k = t.text === "}" || toks[open[k]!]!.text !== "{" ? k - 1 : -1;
      if (k < 0) return;
      closing.set(open[k]!, i);
      closingAt.set(toks[open[k]!]!.at, t.at);
      open.length = k;
    }
  });
  if (isTooDeep) return () => UNREAD;
  const isText = (i: number, text: string): boolean => toks[i]?.text === text;
  const isGroup = (i: number): boolean => isText(i, "(") && closing.has(i);

  const isVariable = new Map<string, boolean>(params.map((p) => [p, true]));
  /** Every place a variable of the function gets another value; `from` where that is written, -1 where it is not. */
  const assigned: Array<{ at: number; name: string; from: number }> = [];
  for (const m of code.matchAll(ASSIGNED)) {
    const name = (m[1] ?? m[3] ?? m[4])!;
    let is = isVariable.get(name);
    if (is === undefined) isVariable.set(name, (is = owns(name)));
    // `*lpScore = 1` leaves the pointer as it is.
    let before = m.index - 1;
    while (before >= 0 && /\s/.test(code[before]!)) before--;
    if (is && !(m[1] && code[before] === "*")) assigned.push({ at: m.index, name, from: m[2] === "=" ? m.index + m[0].length : -1 });
  }
  const isOwn = (name: string): boolean => isVariable.get(name) === true;
  const assignedIn = (from: number, to: number): typeof assigned => {
    let low = 0;
    for (let high = assigned.length; low < high; ) {
      const middle = (low + high) >> 1;
      if (assigned[middle]!.at < from) low = middle + 1;
      else high = middle;
    }
    let end = low;
    while (end < assigned.length && assigned[end]!.at < to) end++;
    return assigned.slice(low, end);
  };

  // Expressions.
  const parsed = new Map<string, Expr>();
  const parse = (from: number, to: number): Expr => {
    const key = `${from} ${to}`;
    let known = parsed.get(key);
    if (!known) parsed.set(key, (known = parseNew(from, to)));
    return known;
  };
  const parseNew = (from: number, to: number): Expr => {
    for (;;) {
      while (from < to && /\s/.test(code[from]!)) from++;
      while (to > from && /\s/.test(code[to - 1]!)) to--;
      if (code[from] !== "(" || closingAt.get(from) !== to - 1) break;
      from++;
      to--;
    }
    const at: Record<"," | "||" | "&&", number[]> = { ",": [], "||": [], "&&": [] };
    let assigns = -1;
    let asks = -1;
    let nested = 0;
    let otherwise = -1;
    let equals = -1;
    let hasBits = false;
    for (let i = from; i < to; i++) {
      const ch = code[i]!;
      const two = code.slice(i, i + 2);
      if (closingAt.has(i)) i = closingAt.get(i)!;
      else if (ch === ",") at[","].push(i);
      else if (two === "||" || two === "&&") at[two].push(i++);
      else if (two === "==" || two === "!=") {
        if (equals < 0) equals = i;
        i++;
      } else if (two === "<=" || two === ">=") i++;
      else if (ch === "=") {
        if (assigns < 0) assigns = i;
      } else if (ch === "&" || ch === "|" || ch === "^") hasBits = true;
      else if (ch === "?") {
        if (asks < 0) asks = i;
        else nested++;
      } else if (ch === ":" && asks >= 0 && otherwise < 0 && nested-- === 0) otherwise = i;
    }
    const split = (marks: readonly number[], width: number): Expr[] => {
      const cuts = [from - width, ...marks, to];
      return cuts.slice(1).map((end, i) => parse(cuts[i]! + width, end));
    };
    if (at[","].length > 0) return { kind: "list", from, to, items: split(at[","], 1), last: true };
    if (assigns >= 0) return { kind: "list", from, to, items: split([assigns], 1), last: false };
    if (otherwise >= 0) return { kind: "either", from, to, test: parse(from, asks), yes: parse(asks + 1, otherwise), no: parse(otherwise + 1, to) };
    if (at["||"].length > 0) return { kind: "or", from, to, items: split(at["||"], 2) };
    if (at["&&"].length > 0) return { kind: "and", from, to, items: split(at["&&"], 2) };
    if (equals >= 0 && !hasBits) return { kind: "equal", from, to, left: parse(from, equals), right: parse(equals + 2, to), not: code[equals] === "!" };
    if (code[from] === "!" && equals < 0) return { kind: "not", from, to, item: parse(from + 1, to) };
    return { kind: "other", from, to };
  };

  /** An expression without the casts before it. */
  const bare = (from: number, to: number): { from: number; text: string } => {
    for (;;) {
      const e = parse(from, to);
      const cast = CAST.exec(code.slice(e.from, e.to));
      if (!cast) return { from: e.from, text: code.slice(e.from, e.to) };
      from = e.from + cast[0].length;
      to = e.to;
    }
  };
  const constantIn = (from: number, to: number): string | null => {
    const { text } = bare(from, to);
    const number = NUMBER.exec(text)?.[1];
    if (number) return String(Number(number));
    if (!/^[A-Za-z_]\w*$/.test(text) || isOwn(text)) return null;
    return text === "TRUE" ? "1" : /^(?:FALSE|NULL)$/.test(text) ? "0" : text;
  };
  /** The variable whose value an expression has, or part of it: `(WORD)wParam`, `LOWORD(wParam)`, `(id = LOWORD(wParam))`. */
  const variableIn = (from: number, to: number): string | null => {
    const { from: start, text } = bare(from, to);
    const set = /^([A-Za-z_]\w*)\s*=(?!=)/.exec(text)?.[1];
    if (set) return isOwn(set) ? set : null;
    if (/[-+/%.[\]?{]/.test(text)) return null;
    let hasCall = false;
    for (const m of text.matchAll(/([A-Za-z_]\w*)\s*\(/g)) {
      if (!answersId(m[1]!, base + start + m.index + m[0].length - 1)) return null;
      hasCall = true;
    }
    const names = new Set((text.match(/[A-Za-z_]\w*/g) ?? []).filter(isOwn));
    return names.size === 1 || (hasCall && names.size > 0) ? [...names][0]! : null;
  };

  const valueOf = (state: NonNullable<State>, name: string): Value => state.vars.get(name) ?? { ids: null, not: false, isAsked: params.includes(name) };
  const withValue = (state: NonNullable<State>, name: string, value: Value): State => ({ ...state, vars: new Map(state.vars).set(name, value) });
  const join = (states: readonly State[]): State => {
    const live = [...new Set(states.filter((s) => s !== null))];
    if (live.length < 2) return live[0] ?? null;
    const vars = new Map<string, Value>();
    for (const name of new Set(live.flatMap((s) => [...s.vars.keys()]))) vars.set(name, either(live.map((s) => valueOf(s, name))));
    return { vars, isUnsure: live.every((s) => s.isUnsure) };
  };
  /** `state` where `name` is one of `ids`, or with `not` none of them. */
  const narrow = (state: State, name: string, ids: ReadonlySet<string>, not: boolean): State => {
    if (!state || (not && ids.size === 0)) return state;
    const value = valueOf(state, name);
    if (value.ids === null) return withValue(state, name, { ...value, ids, not });
    if (value.not) {
      const left = not ? new Set([...value.ids, ...ids]) : new Set([...ids].filter((id) => !value.ids!.has(id)));
      return left.size > 0 ? withValue(state, name, { ...value, ids: left, not }) : null;
    }
    let isTold = false;
    const left = new Set<string>();
    for (const held of value.ids) {
      if (ids.has(held)) {
        if (!not) left.add(held);
        isTold ||= !not;
        continue;
      }
      const others = [...ids].map((id) => compare(held, id));
      const isOpen = others.some((c) => c !== "different");
      if (not || isOpen) left.add(held);
      isTold ||= not ? !others.includes("mixed") : others.includes("unknown");
    }
    if (left.size === 0) return null;
    const next = withValue(state, name, { ...value, ids: left });
    return next && !value.isAsked && !isTold ? { ...next, isUnsure: true } : next;
  };
  /** `state` where the expression is true, or is not. */
  const assume = (e: Expr, isTrue: boolean, state: State): State => {
    if (!state) return null;
    if (e.kind === "list") return e.last ? assume(e.items.at(-1)!, isTrue, state) : state;
    if (e.kind === "not") return assume(e.item, !isTrue, state);
    if (e.kind === "either") return join([assume(e.yes, isTrue, assume(e.test, true, state)), assume(e.no, isTrue, assume(e.test, false, state))]);
    if (e.kind === "and" || e.kind === "or") {
      // All of an `&&` hold where it is true; where it is not, one fails after those before it held.
      const goesOn = e.kind === "and";
      let on: State = state;
      const ends: State[] = [];
      for (const item of e.items) {
        if (isTrue !== goesOn) ends.push(assume(item, isTrue, on));
        on = assume(item, goesOn, on);
      }
      return isTrue === goesOn ? on : join(ends);
    }
    if (e.kind === "equal") {
      for (const [one, other] of [[e.left, e.right], [e.right, e.left]] as const) {
        const constant = constantIn(one.from, one.to);
        const name = constant === null ? null : variableIn(other.from, other.to);
        if (name) return narrow(state, name, new Set([constant!]), e.not === isTrue);
      }
      return state;
    }
    const constant = constantIn(e.from, e.to);
    if (constant !== null && /^\d/.test(constant)) return (constant !== "0") === isTrue ? state : null;
    const name = variableIn(e.from, e.to);
    const value = name ? valueOf(state, name) : null;
    if (!value?.ids || value.not || value.isAsked) return state;
    const left = [...value.ids].filter((id) => !/^\d/.test(id) || (id !== "0") === isTrue);
    return left.length > 0 ? withValue(state, name!, { ...value, ids: new Set(left) }) : null;
  };
  /** `state` as it is at a place within the expression. */
  const within = (e: Expr, at: number, state: State): State => {
    const has = (x: Expr): boolean => x.from <= at && at < x.to;
    if (e.kind === "either") return has(e.test) ? within(e.test, at, state) : has(e.yes) ? within(e.yes, at, assume(e.test, true, state)) : within(e.no, at, assume(e.test, false, state));
    if (e.kind === "not") return within(e.item, at, state);
    if (e.kind === "equal") return within(has(e.left) ? e.left : e.right, at, state);
    if (e.kind !== "other") {
      let on = state;
      for (const item of e.items) {
        if (has(item)) return within(item, at, on);
        if (e.kind !== "list") on = assume(item, e.kind === "and", on);
      }
      return state;
    }
    for (let i = e.from; i < e.to && i <= at; i++) {
      const close = closingAt.get(i);
      if (close === undefined) continue;
      if (at > i && at < close) return within(parse(i + 1, close), at, state);
      i = close;
    }
    return state;
  };
  const valueIn = (from: number, to: number, state: NonNullable<State>): Value => {
    const e = parse(from, to);
    if (e.kind === "either") return either([valueIn(e.yes.from, e.yes.to, state), valueIn(e.no.from, e.no.to, state)]);
    if (e.kind === "list") return valueIn(e.items.at(-1)!.from, e.items.at(-1)!.to, state);
    const constant = constantIn(from, to);
    if (constant !== null && CONSTANT.test(constant)) return { ids: new Set([constant]), not: false, isAsked: false };
    const name = variableIn(from, to);
    return name ? valueOf(state, name) : { ids: null, not: false, isAsked: false };
  };
  /** Where the value written at `from` ends. */
  const valueEnd = (from: number, to: number): number => {
    for (let i = from; i < to; i++) {
      if (closingAt.has(i)) i = closingAt.get(i)!;
      else if (/[,;)}\]]/.test(code[i]!)) return i;
    }
    return to;
  };
  /** `state` after what an expression assigns. */
  const after = (from: number, to: number, state: State): State => {
    for (const a of assignedIn(from, to)) {
      if (!state) return null;
      const value = a.from < 0 ? { ids: null, not: false, isAsked: false } : valueIn(a.from, valueEnd(a.from, to), state);
      const next = withValue(state, a.name, value);
      state = /&&|\|\||\?/.test(code.slice(from, a.at)) ? join([state, next]) : next;
    }
    return state;
  };
  /** `state` without what the text between sets. */
  const forget = (from: number, to: number, state: State): State => {
    const names = new Set(assignedIn(from, to).map((a) => a.name));
    if (!state || names.size === 0) return state;
    const vars = new Map(state.vars);
    for (const name of names) vars.set(name, { ids: null, not: false, isAsked: false });
    return { ...state, vars };
  };

  /** The token after a statement that is no block or branch: past its `;`, or where another one starts. */
  const simpleEnd = (i: number): number => {
    for (let k = i; k < toks.length; k++) {
      const { text } = toks[k]!;
      if (text === ";") return k + 1;
      if (text === "}" || DIRECTIVE.test(text) || (k > i && STARTS.test(text))) return Math.max(k, i + 1);
      // The braces of a value belong to it.
      if (text === "{" && !/^[=,(]$/.test(toks[k - 1]?.text ?? "")) return Math.max(k, i + 1);
      if (closing.has(k)) k = closing.get(k)!;
    }
    return toks.length;
  };
  /** The token after the statement that starts at `i`. */
  const statementEnd = (i: number): number => {
    for (;;) {
      const text = toks[i]?.text;
      if (text === undefined) return toks.length;
      if (text === "{") return (closing.get(i) ?? toks.length - 1) + 1;
      if (text === "do") return simpleEnd(statementEnd(i + 1) + 1);
      if (/^(?:if|while|for|switch)$/.test(text) && isGroup(i + 1)) {
        const end = statementEnd(closing.get(i + 1)! + 1);
        if (text !== "if" || !isText(end, "else")) return end;
        i = end + 1;
      } else return simpleEnd(i);
    }
  };
  const labelEnd = (i: number): number => {
    while (i < toks.length && !isText(i, ":")) i++;
    return i;
  };
  const labels = new Map<number, ReadonlySet<string>>();
  /** The labels of the `switch` whose block opens at `i`, those of one inside it left out. */
  const labelsOf = (i: number): ReadonlySet<string> => {
    let known = labels.get(i);
    if (known) return known;
    const out = new Set<string>();
    const end = closing.get(i) ?? toks.length;
    for (let k = i + 1; k < end; k++) {
      if (isText(k, "switch") && isGroup(k + 1) && isText(closing.get(k + 1)! + 1, "{")) k = closing.get(closing.get(k + 1)! + 1) ?? end;
      else if (isText(k, "case")) {
        const constant = constantIn(toks[k]!.end, toks[labelEnd(k)]?.at ?? code.length);
        if (constant !== null) out.add(constant);
      }
    }
    labels.set(i, (known = out));
    return known;
  };
  const jumpsTo = new Map<string, number>();
  toks.forEach((t, i) => t.text === "goto" && toks[i + 1] && jumpsTo.set(toks[i + 1]!.text, i));

  const run = (given: Given): Run => {
    const start: NonNullable<State> = {
      vars: new Map([...given].map(([name, c]) => [name, { ids: c === null ? null : new Set([c]), not: false, isAsked: false }])), isUnsure: false,
    };
    /** The expressions in order, and what holds before each. */
    const pieces: Array<{ from: number; to: number; state: State }> = [];
    let state: State = start;
    const frames: Frame[] = [];
    const builds: Array<{ entry: State; ends: State[]; hasElse: boolean }> = [];
    const jumps = new Map<string, State[]>();
    const read = (from: number, to: number): void => {
      if (from >= to) return;
      pieces.push({ from, to, state });
      state = after(from, to, state);
    };
    const inLoop = (body: () => void): State[] => {
      const frame: Frame = { breaks: [], choice: null };
      frames.push(frame);
      body();
      frames.pop();
      return frame.breaks;
    };
    /** Reads the statement at `i` and answers the token after it. */
    const statement = (i: number): number => {
      const tok = toks[i]!;
      const { text } = tok;
      const directive = DIRECTIVE.exec(text)?.[1];
      if (directive) {
        const build = builds.at(-1);
        if (/^if/.test(directive)) builds.push({ entry: state, ends: [], hasElse: false });
        else if (build && /^el/.test(directive)) {
          build.ends.push(state);
          build.hasElse ||= directive === "else";
          state = build.entry;
        } else if (build && directive === "endif") {
          builds.pop();
          state = join([...build.ends, state, ...(build.hasElse ? [] : [build.entry])]);
        }
        return i + 1;
      }
      if (text === "{") return block(i);
      if (text === "if" && isGroup(i + 1)) {
        const ends: State[] = [];
        for (;;) {
          const close = closing.get(i + 1)!;
          const [from, to] = [toks[i + 1]!.end, toks[close]!.at];
          read(from, to);
          const test = parse(from, to);
          const before = state;
          state = assume(test, true, before);
          i = close + 1 < toks.length ? statement(close + 1) : toks.length;
          ends.push(state);
          state = assume(test, false, before);
          if (!isText(i, "else")) break;
          i++;
          if (isText(i, "if") && isGroup(i + 1)) continue;
          if (i < toks.length) i = statement(i);
          break;
        }
        state = join([...ends, state]);
        return i;
      }
      if (text === "switch" && isGroup(i + 1)) {
        const close = closing.get(i + 1)!;
        const [from, to] = [toks[i + 1]!.end, toks[close]!.at];
        read(from, to);
        const choice = { entry: state, subject: variableIn(from, to), labels: isText(close + 1, "{") ? labelsOf(close + 1) : NONE, hasDefault: false };
        const frame: Frame = { breaks: [], choice };
        frames.push(frame);
        state = null;
        const end = close + 1 < toks.length ? statement(close + 1) : toks.length;
        frames.pop();
        const isNone = choice.hasDefault ? null : choice.subject ? narrow(choice.entry, choice.subject, choice.labels, true) : choice.entry;
        state = join([...frame.breaks, state, isNone]);
        return end;
      }
      if (text === "case" || (text === "default" && isText(i + 1, ":"))) {
        const choice = [...frames].reverse().find((f) => f.choice)?.choice;
        const here = new Set<string>();
        let isAny = !choice?.subject;
        let isDefault = false;
        for (; isText(i, "case") || (isText(i, "default") && isText(i + 1, ":")); ) {
          const end = labelEnd(i);
          if (isText(i, "default")) isDefault = true;
          else {
            const constant = constantIn(toks[i]!.end, toks[end]?.at ?? code.length);
            if (constant === null) isAny = true;
            else here.add(constant);
          }
          i = end + 1;
        }
        if (!choice) return i;
        choice.hasDefault ||= isDefault;
        const { entry, subject, labels: all } = choice;
        const others = isDefault && here.size > 0 ? new Set([...all].filter((id) => !here.has(id))) : all;
        state = join([state, isAny ? entry : isDefault ? narrow(entry, subject!, others, true) : narrow(entry, subject!, here, false)]);
        return i;
      }
      if (text === "while" && isGroup(i + 1)) {
        const close = closing.get(i + 1)!;
        const end = statementEnd(close + 1);
        const [from, to] = [toks[i + 1]!.end, toks[close]!.at];
        state = forget(tok.at, toks[end - 1]!.end, state);
        read(from, to);
        const before = state;
        state = assume(parse(from, to), true, before);
        const breaks = inLoop(() => void (close + 1 < toks.length && statement(close + 1)));
        state = join([...breaks, assume(parse(from, to), false, before)]);
        return end;
      }
      if (text === "do") {
        const end = statementEnd(i + 1);
        state = forget(tok.at, toks[Math.min(end, toks.length) - 1]!.end, state);
        const before = state;
        inLoop(() => void (i + 1 < toks.length && statement(i + 1)));
        state = before;
        const past = simpleEnd(end + 1);
        if (isText(end, "while") && isGroup(end + 1)) read(toks[end + 1]!.end, toks[closing.get(end + 1)!]!.at);
        return Math.max(past, i + 1);
      }
      // Any other name with a block behind its parentheses is a macro for a loop.
      if ((text === "for" || (/^[A-Za-z_]/.test(text) && !STARTS.test(text) && isText(closing.get(i + 1) === undefined ? -1 : closing.get(i + 1)! + 1, "{"))) && isGroup(i + 1)) {
        const close = closing.get(i + 1)!;
        const parts: Array<[number, number]> = [];
        let from = toks[i + 1]!.end;
        for (let k = i + 2; k <= close; k++) {
          if (k < close && !isText(k, ";")) continue;
          parts.push([from, toks[k]!.at]);
          from = toks[k]!.end;
        }
        const end = text === "for" ? statementEnd(close + 1) : closing.get(close + 1)! + 1 || toks.length;
        read(...parts[0]!);
        state = forget(parts[0]![1], toks[end - 1]!.end, state);
        const before = state;
        for (const part of parts.slice(1)) {
          state = before;
          read(...part);
        }
        const test = parts.length === 3 && code.slice(...parts[1]!).trim() ? parse(...parts[1]!) : null;
        state = test ? assume(test, true, before) : before;
        const breaks = inLoop(() => void (close + 1 < toks.length && statement(close + 1)));
        state = join([...breaks, test ? assume(test, false, before) : before]);
        return end;
      }
      if (text === "break" || text === "continue" || text === "return" || text === "goto") {
        const end = simpleEnd(i + 1);
        read(tok.end, toks[end - 1]!.end);
        if (text === "break") frames.at(-1)?.breaks.push(state);
        else if (text === "goto" && toks[i + 1]) jumps.set(toks[i + 1]!.text, [...(jumps.get(toks[i + 1]!.text) ?? []), state]);
        state = null;
        return Math.max(end, i + 1);
      }
      if (/^[A-Za-z_]/.test(text) && !STARTS.test(text) && isText(i + 1, ":")) {
        const from = jumpsTo.get(text);
        // Reached from below, or from where a macro jumps.
        const isOpen = from === undefined || from > i;
        state = join([state, ...(jumps.get(text) ?? []), ...(isOpen ? [forget(0, code.length, start)] : [])]);
        return i + 2;
      }
      if (/^(?:;|\)|\]|\}|:|else)$/.test(text)) return i + 1;
      const end = simpleEnd(i);
      read(tok.at, toks[end - 1]!.end);
      return end;
    };
    const block = (i: number): number => {
      const end = closing.get(i) ?? toks.length;
      for (let k = i + 1; k < end; ) k = statement(k);
      return end + 1;
    };
    let body = 0;
    while (body < toks.length && !isText(body, "{")) body = closing.get(body) ?? body + 1;
    if (body < toks.length) block(body);

    const stateAt = (offset: number): State | undefined => {
      const at = offset - base;
      let low = 0;
      for (let high = pieces.length; low < high; ) {
        const middle = (low + high) >> 1;
        if (pieces[middle]!.from <= at) low = middle + 1;
        else high = middle;
      }
      const piece = pieces[low - 1];
      return piece && at < piece.to ? within(parse(piece.from, code[piece.to - 1] === ";" ? piece.to - 1 : piece.to), at, piece.state) : undefined;
    };
    const standingAt = (offset: number): Standing | null => {
      const here = stateAt(offset);
      if (here === null) return null;
      // A place in an arm that was left out: nothing is known of it.
      if (here === undefined) return { facts: [], isUnsure: true };
      const facts: Fact[] = [];
      for (const { ids, not, isAsked } of here.vars.values()) if (isAsked && ids) facts.push({ ids, not });
      return { facts, isUnsure: here.isUnsure };
    };
    const standings = new Map<number, Standing | null>();
    return {
      at(offset) {
        let known = standings.get(offset);
        if (known === undefined) standings.set(offset, (known = standingAt(offset)));
        return known;
      },
      handed(from, to) {
        const here = stateAt(from);
        if (!here) return null;
        const value = valueIn(from - base, to - base, here);
        if (value.isAsked) return undefined;
        return value.ids?.size === 1 && !value.not ? [...value.ids][0]! : null;
      },
    };
  };

  const runs = new Map<string, Run>();
  return (given) => {
    const key = params.map((p) => (given.has(p) ? (given.get(p) ?? "-") : "?")).join(" ");
    let known = runs.get(key);
    if (!known) runs.set(key, (known = run(given)));
    return known;
  };
}
