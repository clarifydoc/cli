import { CODE, COMMENT, LITERAL, TEMPLATE_TEXT, type TemplateSpans } from "./literal-spans.js";

/**
 * What a JS/TS source itself gives a name, read off the text with its strings,
 * comments, templates and brackets told apart (`readTemplates`): every
 * assignment, default, property and function of that name, anywhere in the
 * file. No scopes: a reader asks "may this name hold one of those", and takes
 * any declaration of it as a yes.
 */

/** One place that gives a name a value. */
export interface OwnValue {
  /**
   * `function`: a declaration or method, or a value that is a function.
   * `getter`: a `get name()`. `property`: `name: value` in an object (or a
   * type written there). `value`: any other assigned value, default or pushed item.
   */
  kind: "function" | "getter" | "property" | "value";
  /** Written through its owner: `parts.order = …`. */
  dotted: boolean;
  /** The value, or the function's parameters and body; `to` exclusive. */
  from: number;
  to: number;
}

/** A name read in an expression. */
export interface NameRead {
  name: string;
  /** Read off something (`input.order`); `own`: off `this`. */
  member: boolean;
  own: boolean;
  /** Something is read off it in turn (`rows[0]`, `row.id`): the name of data, not of a function. */
  opened: boolean;
}

export interface OwnNames {
  /** Every value the source gives `name`. */
  valuesOf(name: string): OwnValue[];
  /**
   * The names the code of a range reads. With `carried`, those whose value the
   * expression passes on: not the arguments of a call, other than a `join`'s.
   */
  namesIn(from: number, to: number, carried?: boolean): NameRead[];
  /** The first character of a value, its enclosing parentheses, whitespace and comments left out. */
  startOf(value: OwnValue): number;
}

/** A name where one may be given a value: before `=`, `:`, a parameter list, type arguments or `.push(`. */
const GIVEN = /(?<![\w$])([A-Za-z_$][\w$]*)\s*(?:[?!]\s*)?(?=[:<(]|=(?![=>])|(?:\+|\|\||&&|\?\?)=|\.(?:push|unshift)\s*\()/g;

/** The end of what may be a pattern (`const { order } =`, `[a, b] =`) or an element (`parts["order"] =`) given a value. */
const GIVEN_PARTS = /[}\]]\s*=(?![=>])/g;

/** Characters before a name that make it an operand: `cond ? name : other`, `a + name(x) : b`. */
const OPERAND_BEFORE = "?:&|+-*/%!<>=";
const OPERAND_WORDS = new Set(["await", "case", "new", "typeof", "void", "return", "delete", "in", "of", "instanceof"]);

/** How many steps a type argument list is read for its end (a bracketed group is one). */
const MAX_TYPE_ARGUMENT_STEPS = 1_000;

/** How many characters of its own code a value is read for its end (a bracketed group, a string or a template is one). */
const MAX_VALUE_STEPS = 1_000;

export function readOwnNames(source: string, { texts, openerOf, kinds }: TemplateSpans): OwnNames {
  const closerOf = new Map<number, number>();
  for (const [close, open] of openerOf) closerOf.set(open, close);
  const templateEnd = new Map<number, number>();
  for (const { to, open } of texts) templateEnd.set(open, to);

  /** The word that ends right before `k`, or "". */
  const wordBefore = (k: number): string => {
    let start = k;
    while (start > 0 && /[\w$]/.test(source[start - 1]!)) start--;
    return source.slice(start, k);
  };

  // Per name, in pairs: where it (or the pattern it stands in) starts, and the character that gives it the value.
  const given = new Map<string, number[]>();
  const give = (name: string, start: number, by: number): void => {
    const at = given.get(name);
    if (at) at.push(start, by);
    else given.set(name, [start, by]);
  };
  for (const m of source.matchAll(GIVEN)) if (kinds[m.index] === CODE) give(m[1]!, m.index, m.index + m[0].length);
  for (const m of source.matchAll(GIVEN_PARTS)) {
    const open = kinds[m.index] === CODE ? openerOf.get(m.index) : undefined;
    if (open === undefined) continue;
    const by = m.index + m[0].length - 1;
    const owner = source[open] === "[" ? wordBefore(open) : "";
    if (owner) give(owner, open - owner.length, by);
    else for (const name of source.slice(open, m.index).matchAll(/([\w$]+)\s*(:?)/g)) if (!name[2]) give(name[1]!, open, by);
  }

  const isSpace = (k: number): boolean => /\s/.test(source[k]!);
  /** The first character from `k` on that is neither whitespace nor comment. */
  const next = (k: number): number => {
    while (k < source.length && (kinds[k] === COMMENT || (kinds[k] === CODE && isSpace(k)))) k++;
    return k;
  };
  const wordAt = (k: number): string => {
    let end = k;
    while (end < source.length && /[\w$]/.test(source[end]!)) end++;
    return source.slice(k, end);
  };
  const isArrow = (k: number): boolean => kinds[k] === CODE && source.startsWith("=>", k);

  /** Whether the statement ends at the newline `nl`, whose last code before it is at `before`. */
  const lineEnds = (before: number, nl: number): boolean => {
    if (kinds[before] === CODE && ("=+-*/%&|^?:.,<!~".includes(source[before]!) || (source[before] === ">" && source[before - 1] === "="))) return false;
    const k = next(nl);
    if (k >= source.length) return true;
    if (kinds[k] === TEMPLATE_TEXT) return false;
    return kinds[k] !== CODE || (!".?:&|+-*/%,=<>^([".includes(source[k]!) && !/^(?:as|satisfies|instanceof|in)$/.test(wordAt(k)));
  };

  /** The end of the expression or type from `from` on, or the first place in it `stop` names. */
  const expressionEnd = (from: number, stop?: (k: number, before: number) => boolean): number => {
    let angles = 0;
    let before = from;
    let k = from;
    let steps = 0;
    while (k < source.length && steps < MAX_VALUE_STEPS) {
      const c = source[k]!;
      if (kinds[k] !== COMMENT && kinds[k] !== LITERAL) steps++;
      if (kinds[k] === COMMENT) k++;
      else if (kinds[k] === LITERAL) before = k++;
      else if (kinds[k] === TEMPLATE_TEXT) {
        k = templateEnd.get(k) ?? k + 1;
        before = k - 1;
      } else if (isSpace(k)) {
        if (c === "\n" && angles === 0 && before > from && lineEnds(before, k)) return k;
        k = next(k);
      } else {
        if (angles === 0 && stop?.(k, before)) return k;
        if (c === ";" || c === ")" || c === "]" || c === "}" || (c === "," && angles === 0)) return k;
        if (c === "(" || c === "[" || c === "{") {
          const close = closerOf.get(k);
          if (close === undefined) return k;
          before = close;
          k = close + 1;
          continue;
        }
        if (c === "<" && /[\w$]/.test(source[k - 1] ?? "")) angles++;
        else if (c === ">" && source[k - 1] !== "=" && angles > 0) angles--;
        before = k++;
      }
    }
    return k;
  };

  /** Past the type arguments that open at `k`, or -1 where `<` compares. */
  const pastTypeArguments = (k: number): number => {
    let depth = 0;
    for (let step = 0; k < source.length && step < MAX_TYPE_ARGUMENT_STEPS; step++, k++) {
      const c = source[k]!;
      if (c === "(" || c === "[" || c === "{") k = closerOf.get(k) ?? source.length;
      else if (c === "<") depth++;
      else if (c === ">" && source[k - 1] !== "=" && --depth === 0) return k + 1;
      else if (c === ";" || c === ")" || c === "]" || c === "}") return -1;
    }
    return -1;
  };

  /** The start of the value at `k`, past the parentheses around it. */
  const unwrapped = (k: number): number => {
    k = next(k);
    while (kinds[k] === CODE && source[k] === "(" && !isFunction(k)) k = next(k + 1);
    return k;
  };
  /** Whether the value at `k`, itself not in parentheses, is a function. */
  const isFunction = (k: number): boolean => {
    if (kinds[k] !== CODE) return false;
    if (source[k] === "<") return true;
    if (source[k] === "(") {
      const close = closerOf.get(k);
      const after = close === undefined ? -1 : next(close + 1);
      return after >= 0 && (isArrow(after) || (kinds[after] === CODE && source[after] === ":"));
    }
    const word = wordAt(k);
    if (word === "function") return true;
    const after = next(k + word.length);
    return word !== "" && (isArrow(after) || (word === "async" && after < source.length && !".,;)]}".includes(source[after]!) && isFunction(after)));
  };

  /** What the name at `start`, followed by code at `after`, is given there; null for a call, a comparison, an operand. */
  const read = (start: number, after: number): OwnValue | null => {
    let b = start - 1;
    if (source[b] === "#") b--;
    while (b >= 0 && isSpace(b)) b--;
    const before = b >= 0 && kinds[b] === CODE ? source[b]! : "";
    const word = wordBefore(b + 1);
    const dotted = before === "." && source[b - 1] !== ".";
    const operand = dotted || (before !== "" && OPERAND_BEFORE.includes(before)) || OPERAND_WORDS.has(word);
    const valueFrom = (from: number, kind: "value" | "property", to = expressionEnd(from)): OwnValue => ({
      kind: isFunction(unwrapped(from)) ? "function" : kind,
      dotted,
      from,
      to,
    });
    const c = source[after]!;
    if (c === ".") {
      const open = source.indexOf("(", after);
      return { kind: "value", dotted, from: open + 1, to: closerOf.get(open) ?? open + 1 };
    }
    if (c === "(" || c === "<") {
      const open = c === "(" ? after : next(Math.max(pastTypeArguments(after), 0));
      const close = source[open] === "(" ? closerOf.get(open) : undefined;
      if (dotted || open < after || close === undefined) return null;
      let body = next(close + 1);
      // `name(…): Type {`, not `cond ? name(…) : other`.
      if (source[body] === ":" && kinds[body] === CODE && !operand) {
        body = expressionEnd(body + 1, (k, last) => source[k] === "{" && !":|&".includes(source[last]!) && !(source[last] === ">" && source[last - 1] === "="));
      }
      if (source[body] !== "{" || kinds[body] !== CODE) return null;
      return { kind: word === "get" ? "getter" : "function", dotted, from: open, to: closerOf.get(body) ?? body };
    }
    if (c === ":") {
      if (operand) return null;
      const end = expressionEnd(after + 1, (k) => source[k] === "=" && !"=>".includes(source[k + 1]!) && !"=!<>".includes(source[k - 1]!));
      return source[end] === "=" ? valueFrom(end + 1, "value") : valueFrom(after + 1, "property", end);
    }
    return valueFrom(source.indexOf("=", after) + 1, "value");
  };

  const values = new Map<string, OwnValue[]>();
  return {
    valuesOf(name) {
      let of = values.get(name);
      if (!of) {
        of = [];
        const at = given.get(name) ?? [];
        for (let i = 0; i < at.length; i += 2) {
          const value = read(at[i]!, at[i + 1]!);
          if (value) of.push(value);
        }
        values.set(name, of);
      }
      return of;
    },
    namesIn(from, to, carried = false) {
      const names: NameRead[] = [];
      let last = "";
      for (let k = from; k < to; k++) {
        if (kinds[k] !== CODE || isSpace(k)) continue;
        const word = wordAt(k);
        if (word) {
          const dot = source[k - 1] === "#" ? k - 2 : k - 1;
          const member = source[dot] === "." && source[dot - 1] !== ".";
          k += word.length - 1;
          if (!/^\d/.test(word)) names.push({ name: word, member, own: member && last === "this", opened: /^(?:!?\??\.|!?\[)/.test(source.slice(k + 1, k + 4)) });
          last = word;
        } else if (carried && source[k] === "(" && /[\w$)>\]]/.test(source[k - 1] ?? "") && last !== "join") {
          k = closerOf.get(k) ?? k;
        }
      }
      return names;
    },
    startOf: (value) => unwrapped(value.from),
  };
}
