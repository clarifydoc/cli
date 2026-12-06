import type { CallArguments, CallPattern } from "../shared/regex-base.js";
import { splitBracketedArgs } from "../shared/regex-base.js";

/**
 * What a Groovy construction passes (`CallInfo.argCount` / `argKinds`): `new ClubClient(whistle)` reaches the Java
 * constructor that takes one argument, not the first one declared. Only a construction states them: a method call may
 * pass named arguments (one map), a trailing closure or a spread, and Groovy's own parameters carry defaults.
 */

/** Where the baseline's `Name(` leaf sits behind a `new` (its own match: the pattern below reads the whole construction). */
const BEHIND_NEW = /\bnew\s+((?:[A-Za-z_]\w*\.)*)$/;

/** A class path and the `(` of its construction, from where the path starts. */
const CONSTRUCTED = /^(?:[A-Za-z_]\w*\.)*[A-Z]\w*\s*\(/;

/** The offset of the `)` closing the call whose arguments start at `from`, or -1 when the line does not close it. Quote- and comment-aware. */
function closeOf(line: string, from: number): number {
  let depth = 1;
  let quote = "";
  for (let i = from; i < line.length; i++) {
    const ch = line[i]!;
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = "";
    } else if (ch === "\"" || ch === "'") quote = ch;
    else if (ch === "/" && line[i + 1] === "/") return -1;
    else if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") {
      if (--depth === 0) return ch === ")" ? i : -1;
    }
  }
  return -1;
}

/**
 * The class a whole initializer constructs: `new Club(x)`, `new Club(x) { … }`, with a `;` or a comment after it. Null when the
 * expression goes on (`new ClubBuilder().build()`, `new Club() as Other`, `?:`, `+`) or does not close on its line.
 */
export function constructedClass(init: string): string | null {
  const m = /^new\s+(?:[A-Za-z_]\w*\.)*([A-Z]\w*)\s*\(/.exec(init);
  if (!m) return null;
  const close = closeOf(init, m[0].length);
  if (close < 0) return null;
  return /^\s*(?:\{|;|\/\/|\/\*|$)/.test(init.slice(close + 1)) ? m[1]! : null;
}

/** One argument's kind: a literal's type, `new Club(…)` its class, a variable `@name`; `?` for anything else. */
function argKind(arg: string): string {
  const text = arg.trim();
  if (/^(?:"|')/.test(text)) return "string";
  if (/^-?\d+[lL]$/.test(text)) return "long";
  if (/^-?\d+$/.test(text)) return "int";
  if (/^-?\d*\.\d+[fF]$/.test(text)) return "float";
  if (/^-?\d*\.\d+(?:[dDgG])?$/.test(text)) return "double";
  if (text === "true" || text === "false") return "boolean";
  if (text === "null") return "null";
  const made = /^new\s+(?:[A-Za-z_]\w*\.)*([A-Z]\w*)\s*\(/.exec(text);
  if (made) return made[1]!;
  return /^[A-Za-z_]\w*$/.test(text) ? `@${text}` : "?";
}

/**
 * The arguments of the construction whose `(` ends at `from` in `line`; null when they are not all stated: a call that
 * does not close on the line, a named argument (`new Club(name: "x")` is one map, or setters), a spread (`*args`).
 */
export function constructionArguments(line: string, from: number): CallArguments | null {
  const close = closeOf(line, from);
  if (close < 0) return null;
  const inner = line.slice(from, close);
  if (inner.trim() === "") return { argCount: 0 };
  const args = splitBracketedArgs(inner).map((a) => a.trim());
  if (args.some((a) => a === "" || a.startsWith("*") || /^(?:[A-Za-z_]\w*|"[^"]*"|'[^']*')\s*:(?!:)/.test(a))) return null;
  const kinds = args.map(argKind);
  return { argCount: args.length, ...(kinds.some((k) => k !== "?") ? { argKinds: kinds } : {}) };
}

/** `new Club(…)` / `new league.Club(…)` (the call's column is the name's, where the baseline puts it): the call named as the baseline names it (the last two segments), with its arguments where stated. */
export const GROOVY_CONSTRUCTION: CallPattern = {
  pattern: /\bnew(\s+)((?:[A-Za-z_]\w*\.)*[A-Z]\w*)\s*\(/,
  buildName: (m, rawLine) => {
    const path = m[2]!.split(".");
    const name = path.slice(-2).join(".");
    const args = rawLine ? constructionArguments(rawLine, m.index + m[0].length) : null;
    return { name, leafName: path[path.length - 1]!, nameAt: 3 + m[1]!.length, ...(args ? { args } : {}) };
  },
  // The baseline's `Name(` behind a `new` that this pattern reads whole (a lowercase class name, `new lower(`, it does not).
  claimsLeafAt: (line, at) => {
    const behind = BEHIND_NEW.exec(line.slice(Math.max(0, at - 160), at));
    return !!behind && CONSTRUCTED.test(line.slice(at - behind[1]!.length, at + 160));
  },
};
