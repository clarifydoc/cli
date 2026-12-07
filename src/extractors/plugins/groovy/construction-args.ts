import type { CallArguments, CallPattern } from "../shared/regex-base.js";
import { splitBracketedArgs } from "../shared/regex-base.js";

/**
 * What a Groovy construction or method call passes (`CallInfo.argCount` / `argKinds`): `new ClubClient(whistle)` reaches the
 * Java constructor that takes one argument, not the first one declared. A call states them only when every argument is
 * written plainly: named arguments (one map) and a spread state nothing, a trailing closure is one more argument, and
 * a method call's list is read within a bounded span (Groovy's own parameters carry defaults, which the linker counts).
 */

/** Where the baseline's `Name(` leaf sits behind a `new` (its own match: the pattern below reads the whole construction). */
const BEHIND_NEW = /\bnew\s+((?:[A-Za-z_]\w*\.)*)$/;

/** A class path and the `(` of its construction, from where the path starts. */
const CONSTRUCTED = /^(?:[A-Za-z_]\w*\.)*[A-Z]\w*\s*\(/;

/** How far past its `(` a method call's arguments are read: a longer list states nothing, so a line of many `f(` costs a bounded span each. */
const METHOD_ARGS_SPAN = 400;

/** The offset of the `)` closing the call whose arguments start at `from`, or -1 when the line does not close it (within `span` characters). Quote- and comment-aware. */
function closeOf(line: string, from: number, span = Infinity): number {
  let depth = 1;
  let quote = "";
  for (let i = from, end = Math.min(line.length, from + span); i < end; i++) {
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
 * expression goes on (`new ClubBuilder().build()`, `new Club() as Other`, `?:`, `+`) or does not close on its line (unless `openIsWhole`: a local's multi-line argument list, whose tail the line does not show).
 */
export function constructedClass(init: string, openIsWhole = false): string | null {
  const m = /^new\s+(?:[A-Za-z_]\w*\.)*([A-Z]\w*)\s*\(/.exec(init);
  if (!m) return null;
  const close = closeOf(init, m[0].length);
  if (close < 0) return openIsWhole ? m[1]! : null;
  return /^\s*(?:\{|;|\/\/|\/\*|$)/.test(init.slice(close + 1)) ? m[1]! : null;
}

/** The longest member access or call chain read as one argument's kind. */
const CHAIN_MAX = 160;

/**
 * An argument written as a member access or call chain from a name (`file(path)`, `club.name`, `Garage.open(x).car`), as `.` and
 * its text: the linker types it by the field's or the method's declared result, as it types a receiver chain. Null for any other
 * text (a safe-navigation `?.`, an index, an operator, a closure, `new`), a string argument holding a bracket (the chain parser
 * does not read quotes), or a chain too long to be one.
 */
function chainKind(text: string): string | null {
  if (text.length > CHAIN_MAX || !/^[A-Za-z_]\w*(?:\.|\()/.test(text)) return null;
  let depth = 0;
  let quote = "";
  let plain = true;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = "";
      else if (/[()[\]{}]/.test(ch)) return null;
    } else if (ch === "\"" || ch === "'") quote = ch;
    else if (ch === "(") depth++;
    else if (ch === ")") { if (--depth < 0) return null; }
    else if (depth === 0) {
      // Outside the argument lists only names and dots: no index, no operator, no `?.`, no closure.
      if (!/[\w.]/.test(ch)) plain = false;
    } else if (ch === "{" || ch === "}" || ch === "[" || ch === "]") return null;
  }
  return plain && depth === 0 && !quote && /[\w)]$/.test(text) ? `.${text}` : null;
}

/** A closure's kind from the text that opens it: `{ a, b -> … }` is `->2`, `{ -> … }` `->0`, one with no parameter list (an implicit `it`) `->`. */
function closureKind(from: string): string {
  const arrow = /^\{\s*([^{}()>]*?)\s*->/.exec(from);
  if (!arrow) return "->";
  const names = arrow[1]!.trim();
  return `->${names === "" ? 0 : names.split(",").length}`;
}

/**
 * The member chain a whole initializer reads off a construction (`new Pitch(path).absoluteFile`, `new Garage().open().car`), as the
 * chain the linker types by its declared members, with the construction's arguments left out (`new Pitch().absoluteFile`); null
 * when the text is no such chain (an operator after it, an index, a closure, a safe-navigation `?.`, a construction that does not close
 * on its line, a chain too long).
 */
export function constructedChain(init: string): string | null {
  const made = /^new\s+(?:[A-Za-z_]\w*\.)*[A-Z]\w*\s*\(/.exec(init);
  if (!made) return null;
  const close = closeOf(init, made[0].length);
  if (close < 0) return null;
  const rest = init.slice(close + 1).replace(/\s*(?:;|\/\/.*|\/\*.*)?\s*$/, "");
  if (!rest.startsWith(".") || chainKind(`x${rest}`) === null) return null;
  return `${init.slice(0, made[0].length)})${rest}`;
}

/** One argument's kind: a literal's type, `new Club(…)` its class, a variable `@name`, a closure literal `->N`, a member access or call chain `.chain` (one ending in `.toString()` a `string`); `?` for anything else. */
function argKind(arg: string): string {
  const text = arg.trim();
  if (text.startsWith("{") && text.endsWith("}")) return closureKind(text);
  if (/^(?:"|')/.test(text)) return "string";
  if (/^-?\d+[lL]$/.test(text)) return "long";
  if (/^-?\d+$/.test(text)) return "int";
  if (/^-?\d*\.\d+[fF]$/.test(text)) return "float";
  if (/^-?\d*\.\d+(?:[dDgG])?$/.test(text)) return "double";
  if (text === "true" || text === "false") return "boolean";
  if (text === "null") return "null";
  const made = /^new\s+(?:[A-Za-z_]\w*\.)*([A-Z]\w*)\s*\(/.exec(text);
  if (made) return made[1]!;
  if (/^[A-Za-z_]\w*$/.test(text)) return `@${text}`;
  const chain = chainKind(text);
  // Every object's `toString()` is a String, whatever the receiver: `props(path.toString())` takes the `String` overload.
  if (chain && /\.toString\(\s*\)$/.test(text)) return "string";
  return chain ?? "?";
}

/**
 * The arguments of the call whose `(` ends at `from` in `line`; null when they are not all stated: a call that
 * does not close on the line, a named argument (`new Club(name: "x")` is one map, or setters), a spread (`*args`).
 * `closureAfter`: a closure written after the `)` (`chain.get(path) { … }`) is one more argument, of unknown kind.
 */
function callArguments(line: string, from: number, close: number, closureAfter: boolean): CallArguments | null {
  if (close < 0) return null;
  const inner = line.slice(from, close);
  let next = close + 1;
  while (closureAfter && next < line.length && /\s/.test(line[next]!)) next++;
  const trailing = closureAfter && line[next] === "{";
  if (inner.trim() === "") return trailing ? { argCount: 1, argKinds: [closureKind(line.slice(next))] } : { argCount: 0 };
  const args = splitBracketedArgs(inner).map((a) => a.trim());
  if (args.some((a) => a === "" || a.startsWith("*") || /^(?:[A-Za-z_]\w*|"[^"]*"|'[^']*')\s*:(?!:)/.test(a))) return null;
  const kinds = args.map(argKind);
  if (trailing) kinds.push(closureKind(line.slice(next)));
  return { argCount: kinds.length, ...(kinds.some((k) => k !== "?") ? { argKinds: kinds } : {}) };
}

/** The arguments of the construction whose `(` ends at `from` in `line`, null when not all stated. */
export function constructionArguments(line: string, from: number): CallArguments | null {
  return callArguments(line, from, closeOf(line, from), false);
}

/**
 * The arguments of a method call (the baseline's `r.register(x)`), with a trailing closure counted as one more: the
 * linker picks the overload of that arity (`register(Object)` beside `register(TypeToken, Supplier)`). A named-argument
 * call (one map), a spread and a list that does not close within `METHOD_ARGS_SPAN` characters of its line state nothing.
 */
export function methodArguments(line: string, from: number): CallArguments | null {
  return callArguments(line, from, closeOf(line, from, METHOD_ARGS_SPAN), true);
}

/** A package written from its root: two or more lowercase names (`com.example.league`), never a value and its member. */
const PACKAGE_RUN = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/;

/**
 * `new Club(…)` / `new league.Club(…)` (the call's column is the name's, where the baseline puts it): the call named as the
 * baseline names it (the last two segments), or by its whole path when a package of two or more lowercase names qualifies
 * the class (`new com.example.league.Kickoff(1)`, as Java names it: the linker binds the written package's class), with its
 * arguments where stated.
 */
export const GROOVY_CONSTRUCTION: CallPattern = {
  pattern: /\bnew(\s+)((?:[A-Za-z_]\w*\.)*[A-Z]\w*)\s*\(/,
  buildName: (m, rawLine) => {
    const path = m[2]!.split(".");
    const name = PACKAGE_RUN.test(path.slice(0, -1).join(".")) ? m[2]! : path.slice(-2).join(".");
    const args = rawLine ? constructionArguments(rawLine, m.index + m[0].length) : null;
    return { name, leafName: path[path.length - 1]!, nameAt: 3 + m[1]!.length, ...(args ? { args } : {}) };
  },
  baselineArguments: methodArguments,
  // The baseline's `Name(` behind a `new` that this pattern reads whole (a lowercase class name, `new lower(`, it does not).
  claimsLeafAt: (line, at) => {
    const behind = BEHIND_NEW.exec(line.slice(Math.max(0, at - 160), at));
    return !!behind && CONSTRUCTED.test(line.slice(at - behind[1]!.length, at + 160));
  },
};

/**
 * A static call written through a package of two or more lowercase names to a class (`com.example.league.Fixtures.open(`,
 * `com.example.league.Fixtures.Kickoff.open(`): named by the whole path, as Java names it, so the linker binds the written
 * package's class, never a namesake of the caller's own package (the baseline keeps the last two names); a noise-named member
 * (`open`, `close`) is kept, as the class's. A class name holds a lowercase letter (a constant, `a.b.MAX.c(`, is no class),
 * and the path starts no member access (`x.com.example.A.b(`).
 */
export const GROOVY_PACKAGE_PATH_CALL: CallPattern = {
  pattern: /(?<![\w$.])((?:[a-z][a-z0-9_]*\.){2,}(?:[A-Z][A-Z0-9_]*[a-z]\w*\.)+([a-z_]\w*))\s*\(/,
  buildName: (m, rawLine) => {
    const args = rawLine ? methodArguments(rawLine, m.index + m[0].length) : null;
    // The leaf is that class's member, never stdlib noise (`com.example.league.Fixtures.open(`).
    return { name: m[1]!, leafName: m[2]!, keepNoise: true, ...(args ? { args } : {}) };
  },
};
