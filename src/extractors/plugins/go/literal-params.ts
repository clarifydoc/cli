import type { CallInfo, FunctionInfo } from "../../../types/analysis.js";
import { escapeRegex } from "../shared/path-utils.js";
import { blankStringLiterals } from "../shared/regex-base.js";
import { matchingClose, splitGoTopLevel, stripGoComment } from "./syntax.js";

/** What the function literals of a body bind as parameters. */
export interface GoLiteralParams {
  /** Every parameter name any literal binds, typed or not. */
  names: Set<string>;
  /** The parameters whose written type is one named type (`*Garage`, `repo.Store`), each name once with agreeing types. */
  typed: Array<{ name: string; type: string }>;
  /** The body as read: comments cut, strings blanked, lines kept. */
  text: string;
  /** Per name each literal binding it, outer before inner: the offsets in `text` of its parameter list and its body, and the type written, null where that is no named type. */
  bound: Map<string, Array<{ open: number; from: number; to: number; type: string | null }>>;
}

/** A type a member call can be resolved on: one (qualified) name, optionally behind a pointer. */
const NAMED_TYPE = /^\*?[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?$/;
/** What may follow a literal's parameter list before its body: nothing, one result type or a parenthesized list. */
const BODY_START = /^\s*(?:\([^()]*\)|[\w.*[\]]+)?\s*\{/;

/**
 * The parameters of the function literals in a function body — `run := func(g *Garage) { g.Open() }`,
 * `func(s *Store) { s.Save() }(nil)`, `sort.Slice(x, func(i, j int) bool {…})` — the way a declared function's own
 * parameters are read, so a call on one is typed by it. A literal's calls belong to the function that holds it, hence
 * these go in that function's `localTypes`. A name two literals type differently, or one literal leaves untyped, is
 * left out (which one a call sees cannot be told from here), as is a variadic or unnamed parameter; the calls on a name
 * a local, parameter or receiver of the function also binds are typed site by site (`typeLiteralParamCalls`).
 */
export function goLiteralParams(body: readonly string[]): GoLiteralParams {
  const text = body.map((l) => blankStringLiterals(stripGoComment(l))).join("\n");
  const names = new Set<string>();
  const bound: GoLiteralParams["bound"] = new Map();
  for (const m of text.matchAll(/(?<![\w.])func\s*\(/g)) {
    const open = m.index! + m[0].length - 1;
    const close = matchingClose(text, open);
    if (close < 0 || !BODY_START.test(text.slice(close + 1, close + 200))) continue;
    const bodyOpen = text.indexOf("{", close);
    const bodyClose = matchingClose(text, bodyOpen);
    const to = bodyClose < 0 ? text.length : bodyClose;
    const tokens = splitGoTopLevel(text.slice(open + 1, close));
    if (!tokens.some((t) => /^[A-Za-z_]\w*\s+\S/.test(t))) {
      // Unnamed parameters (`func(*Garage)`) or none: nothing is bound.
      continue;
    }
    // `a, b *Garage`: a bare name takes the type of the next token that writes one.
    let pending: string | null = null;
    for (let i = tokens.length - 1; i >= 0; i--) {
      const token = tokens[i]!;
      const named = /^([A-Za-z_]\w*)\s+(\S[\s\S]*)$/.exec(token);
      let name: string;
      if (named) {
        name = named[1]!;
        pending = named[2]!.replace(/\s+/g, "");
      } else if (/^[A-Za-z_]\w*$/.test(token)) name = token;
      else continue;
      names.add(name);
      if (name === "_") continue;
      (bound.get(name) ?? bound.set(name, []).get(name)!).push({ open, from: bodyOpen, to, type: pending && NAMED_TYPE.test(pending) ? pending : null });
    }
  }
  const typed: GoLiteralParams["typed"] = [];
  for (const [name, where] of bound) {
    // A name the function also uses outside the literals binding it may be something else there (a package value, an
    // outer local): it is no literal's alone, so nothing is said about it.
    if (usedOutside(text, name, where)) {
      names.delete(name);
      continue;
    }
    const { type } = where[0]!;
    if (type && where.every((b) => b.type?.replace(/^\*/, "") === type.replace(/^\*/, ""))) typed.push({ name, type });
  }
  return { names, typed, text, bound };
}

/** Whether `text` names `name` anywhere but in the literals binding it, parameter lists included. */
function usedOutside(text: string, name: string, where: ReadonlyArray<{ open: number; to: number }>): boolean {
  for (const use of text.matchAll(new RegExp(`(?<![\\w.])${name}(?!\\w)`, "g"))) {
    if (!where.some(({ open, to }) => use.index! >= open && use.index! <= to)) return true;
  }
  return false;
}

/** Stands for the type of a literal's parameter that is no named type. */
const UNREAD = "?";
const receiverFacts = (type: string): Pick<CallInfo, "receiverType" | "receiverUntyped"> => (type === UNREAD ? { receiverUntyped: true } : { receiverType: type });

/**
 * The calls on a function literal's parameter whose name the function binds too (`use(func(c *kit.Ctx) { c.Next() })`
 * beside a later `c := NewCaptain()`, or in a function with a parameter `c`): inside the literal the name is its
 * parameter, so the call states that type as its `receiverType`. One row stands for every call of a name in the
 * function, so a site that sees another declaration gets a row of its own. A parameter of any other type (`c interface{ Next() }`)
 * leaves the call untyped (`CallInfo.receiverUntyped`): the function's own `c` is not meant. A site after a declaration of the
 * name inside the literal stays as it was. `firstLine` is the line `literals.text` starts on.
 * Returns the lines whose calls on `name` are typed here.
 */
export function typeLiteralParamCalls(fn: FunctionInfo, literals: GoLiteralParams, name: string, firstLine: number): Set<number> {
  const typedLines = new Set<number>();
  const spans = literals.bound.get(name);
  const rows = fn.calls.filter((c) => !c.receiverType && c.name.startsWith(`${name}.`) && c.name.indexOf(".", name.length + 1) < 0);
  if (!spans || rows.length === 0) return typedLines;
  const { text } = literals;
  const word = escapeRegex(name);
  const declares = new RegExp(`(?<![\\w.])${word}(?:\\s*,\\s*[A-Za-z_]\\w*)*\\s*:=|\\bvar\\s+${word}\\b`, "g");
  const declared = [...text.matchAll(declares)].map((m) => m.index!);
  // The type a site's literal writes, `UNREAD` where that is no named type; null outside of one.
  const sites = new Map<string, Array<{ line: number; column: number; type: string | null }>>();
  let line = firstLine;
  let start = 0;
  for (const m of text.matchAll(new RegExp(`(?<![\\w.])${word}\\s*\\.\\s*([A-Za-z_]\\w*)\\s*\\(`, "g"))) {
    for (let nl = text.indexOf("\n", start); nl >= 0 && nl < m.index!; nl = text.indexOf("\n", start)) {
      line++;
      start = nl + 1;
    }
    const inner = spans.filter((s) => s.from < m.index! && m.index! < s.to).at(-1);
    const type = inner && !declared.some((d) => d > inner.from && d < m.index!) ? inner.type ?? UNREAD : null;
    (sites.get(m[1]!) ?? sites.set(m[1]!, []).get(m[1]!)!).push({ line, column: m.index! - start, type });
  }
  for (const [member, at] of sites) {
    const own = rows.filter((c) => c.name === `${name}.${member}`);
    if (own.length === 0 || !at.some((s) => s.type)) continue;
    const seen = new Set<string | null>();
    for (const row of own) {
      const type = at.find((s) => s.line === row.line)?.type ?? null;
      if (type) Object.assign(row, receiverFacts(type));
      seen.add(type);
    }
    for (const { line: siteLine, column, type } of at) {
      if (seen.has(type)) continue;
      seen.add(type);
      const { receiverType: _, receiverUntyped: _untyped, ...row } = own[0]!;
      fn.calls.push({ ...row, line: siteLine, column, ...(type ? receiverFacts(type) : {}) });
    }
    for (const s of at) if (s.type && !at.some((o) => o.line === s.line && !o.type)) typedLines.add(s.line);
  }
  return typedLines;
}
