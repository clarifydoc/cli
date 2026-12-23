import type { CallArguments, CallPattern, FollowingText } from "../shared/regex-base.js";
import { argumentList, operandDue, stringEnd } from "./argument-list.js";

/**
 * What a Groovy construction or method call passes (`CallInfo.argCount` / `argKinds`): `new ClubClient(whistle)` reaches the
 * Java constructor that takes one argument, not the first one declared. A call states them only when every argument is
 * written plainly: named arguments (one map) and a spread state nothing, a trailing closure is one more argument, and
 * the list is read over lines within a bounded span (Groovy's own parameters carry defaults, which the linker counts).
 */

/** Where the baseline's `Name(` leaf sits behind a `new` (its own match: the pattern below reads the whole construction). */
const BEHIND_NEW = /\bnew\s+((?:[A-Za-z_]\w*\.)*)$/;

/** A class path and the `(` of its construction, from where the path starts. */
const CONSTRUCTED = /^(?:[A-Za-z_]\w*\.)*[A-Z]\w*\s*\(/;

/** A construction from its `new` to its `(`. */
const CONSTRUCTION = /^new\s+(?:[A-Za-z_]\w*\.)*([A-Z]\w*)\s*\(/;

/** How much text after a construction's `)` is read for the chain that goes on from it. */
const TAIL_SPAN = 400;

/** What a text says after the construction it opens with: `rest` null when its list has no readable end, `cut` when more follows than was read. */
interface ConstructionTail { name: string; head: string; rest: string | null; cut: boolean }

/** A text without its `//` comments and the lines that hold only a comment: a chain goes on past them. */
function withoutComments(text: string): string {
  if (!text.includes("/")) return text;
  return text.split("\n").filter((line, i) => i === 0 || !/^\s*(?:\/\/|\/\*[^*]*\*\/\s*$)/.test(line)).map((line) => line.replace(/(?:^|\s)\/\/.*$/, "")).join("\n");
}

/** The construction a text opens with and the text after its `)`, comments left out; null when it opens with none. */
function constructionTail(init: string, following?: FollowingText): ConstructionTail | null {
  const m = CONSTRUCTION.exec(init);
  if (!m) return null;
  const list = argumentList(init, m[0].length, following);
  if (!list) return { name: m[1]!, head: m[0], rest: null, cut: false };
  const rest = (init.slice(m[0].length) + (following?.(list.end + TAIL_SPAN) ?? "")).slice(list.end);
  return { name: m[1]!, head: m[0], rest: withoutComments(rest), cut: !!following && rest.length >= TAIL_SPAN };
}

/**
 * The class a whole initializer constructs: `new Club(x)`, `new Club(x) { … }`, with a `;` or a comment after it. Null when the
 * expression goes on (`new ClubBuilder().build()`, `new Club() as Other`, `?:`, `+`) or its argument list has no readable end. With
 * the `following` lines the arguments and a chain on the next line are read too, and a list too long to read is taken as the whole.
 */
export function constructedClass(init: string, following?: FollowingText): string | null {
  const made = constructionTail(init, following);
  if (!made) return null;
  if (made.rest === null) return following ? made.name : null;
  return /^[ \t]*(?:\{|;|\/\/|\/\*|\n|$)/.test(made.rest) && !/^\s*\??\./.test(made.rest) ? made.name : null;
}

/** A text over several lines as one: a line that opens with `.` or `?.` goes on from the one before it, any other after a space. */
function joinLines(text: string): string {
  if (!text.includes("\n")) return text;
  return text.split("\n").map((line) => line.trim()).filter(Boolean).reduce((out, line) => out + (out === "" || /^\??\./.test(line) ? "" : " ") + line, "");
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
  const arrow = /^\{\s*([^{}()>"']*?)\s*->/.exec(from);
  if (!arrow) return "->";
  const names = arrow[1]!.trim();
  return `->${names === "" ? 0 : names.split(",").length}`;
}

/**
 * The member chain a whole initializer reads off a construction (`new Pitch(path).absoluteFile`, `new Garage().open().car`), as the
 * chain the linker types by its declared members, with the construction's arguments left out (`new Pitch().absoluteFile`); null
 * when the text is no such chain (an operator after it, an index, a closure, a safe-navigation `?.`, an argument list with no
 * readable end, a chain too long).
 */
export function constructedChain(init: string, following?: FollowingText): string | null {
  const made = constructionTail(init, following);
  if (!made || made.rest === null) return null;
  const lines = made.rest.split("\n");
  // The statement goes on over the lines that open with `.`; a blank line or any other ends it.
  let end = 1;
  while (end < lines.length && /^\s*\??\./.test(lines[end]!)) end++;
  if (made.cut && end === lines.length) return null;
  const rest = joinLines(lines.slice(0, end).join("\n")).replace(/\s*(?:;|\/\/.*|\/\*.*)?\s*$/, "");
  if (!rest.startsWith(".") || chainKind(`x${rest}`) === null) return null;
  return `${made.head})${rest}`;
}

/** The members of a string that give a string back, Java's and Groovy's. */
const STRING_MEMBER = /^\.(?:toString|trim|strip(?:Indent|Margin|Leading|Trailing)?|indent|translateEscapes|toLowerCase|toUpperCase|capitalize|uncapitalize|normalize|denormalize|replace|replaceAll|replaceFirst|concat|substring|repeat|formatted|intern|padLeft|padRight|center|multiply|plus|minus|reverse|tr|expand|unexpand|expandLine|unexpandLine|take|takeRight|drop|dropRight)\(/;

/**
 * Whether what follows a string literal keeps the whole a string: nothing, a string's own member, an index (`[0..1]`), a cast to
 * `String`, or `+`, `-` or `*` with no comparison, choice or other cast beside it.
 */
function staysString(rest: string): boolean {
  if (rest === "") return true;
  const member = STRING_MEMBER.exec(rest);
  if (member) {
    const list = argumentList(rest, member[0].length);
    return !!list && staysString(rest.slice(member[0].length + list.end).trimStart());
  }
  if (/^as\s+String$/.test(rest)) return true;
  // `*.` calls the member on each character, `**` is no operator of a string.
  const index = rest.startsWith("[");
  if (!/^(?:[+[-]|\*(?![.*]))/.test(rest)) return false;
  let depth = 0;
  for (let i = 0; i < rest.length; i++) {
    const ch = rest[i]!;
    if (ch === "\"" || ch === "'" || (ch === "/" && operandDue(rest, 0, i))) {
      const end = stringEnd(rest, i);
      if (end < 0) return false;
      i = end - 1;
    } else if (/[([{]/.test(ch)) depth++;
    else if (/[)\]}]/.test(ch)) {
      // What follows the index is read as what follows the literal is.
      if (--depth === 0 && index) return staysString(rest.slice(i + 1).trimStart());
    } else if (depth === 0 && (/[?=<>&|]/.test(ch) || /^\s(?:as|in|instanceof)\s/.test(rest.slice(i, i + 12)))) return /^\sas\s+String$/.test(rest.slice(i));
  }
  return true;
}

/** One argument's kind: a literal's type, `new Club(…)` its class, a variable `@name`, a closure literal `->N`, a member access or call chain `.chain` (one ending in `.toString()` a `string`); `?` for anything else. */
function argKind(arg: string): string {
  const text = joinLines(arg);
  if (text.startsWith("{") && text.endsWith("}")) return closureKind(text);
  if (/^(?:["'/]|\$\/)/.test(text)) {
    const end = stringEnd(text, 0);
    return end > 0 && staysString(text.slice(end).trimStart()) ? "string" : "?";
  }
  if (/^-?\d+[lL]$/.test(text)) return "long";
  if (/^-?\d+$/.test(text)) return "int";
  if (/^-?\d*\.\d+[fF]$/.test(text)) return "float";
  if (/^-?\d*\.\d+(?:[dDgG])?$/.test(text)) return "double";
  if (text === "true" || text === "false") return "boolean";
  if (text === "null") return "null";
  if (/^new\s/.test(text)) {
    const made = constructedClass(text);
    const chain = made ? null : constructedChain(text);
    return made ?? (chain ? `.${chain}` : "?");
  }
  if (/^[A-Za-z_]\w*$/.test(text)) return `@${text}`;
  const chain = chainKind(text);
  // Every object's `toString()` is a String, whatever the receiver: `props(path.toString())` takes the `String` overload.
  if (chain && /\.toString\(\s*\)$/.test(text)) return "string";
  return chain ?? "?";
}

/** An argument named by a word, a string, a number or an expression in parentheses: one entry of the call's map. */
const NAMED_ARGUMENT = /^(?:\w+|"[^"]*"|'[^']*'|\([^()]*\))\s*:(?!:)/;

/**
 * The arguments of the call whose `(` ends at `from` in `line`, the list read on into the lines after it; null when they are not all
 * stated: a list with no readable end, a named argument (`new Club(name: "x")` is one map, or setters), a spread (`*args`).
 * `closureAfter`: a closure written after the `)` (`chain.get(path) { … }`) is one more argument, of unknown kind.
 */
function callArguments(line: string, from: number, closureAfter: boolean, following?: FollowingText): CallArguments | null {
  const list = argumentList(line, from, following);
  if (!list || list.args.some((a) => a === "" || a.startsWith("*") || NAMED_ARGUMENT.test(a))) return null;
  const kinds = list.args.map(argKind);
  // A closure on the next line is a statement of its own.
  const trailing = closureAfter ? /^[ \t]*(?=\{)/.exec(list.rest) : null;
  if (trailing) kinds.push(closureKind(list.rest.slice(trailing[0].length)));
  return { argCount: kinds.length, ...(kinds.some((k) => k !== "?") ? { argKinds: kinds } : {}) };
}

/** The arguments of the construction whose `(` ends at `from` in `line`, null when not all stated. */
export function constructionArguments(line: string, from: number, following?: FollowingText): CallArguments | null {
  return callArguments(line, from, false, following);
}

/**
 * The arguments of a method call (the baseline's `r.register(x)`), with a trailing closure counted as one more: the
 * linker picks the overload of that arity (`register(Object)` beside `register(TypeToken, Supplier)`). A named-argument
 * call (one map), a spread and a list with no readable end (`argumentList`) state nothing.
 */
export function methodArguments(line: string, from: number, following?: FollowingText): CallArguments | null {
  return callArguments(line, from, true, following);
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
  buildName: (m, rawLine, following) => {
    const path = m[2]!.split(".");
    const name = PACKAGE_RUN.test(path.slice(0, -1).join(".")) ? m[2]! : path.slice(-2).join(".");
    const args = rawLine ? constructionArguments(rawLine, m.index + m[0].length, following) : null;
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
  buildName: (m, rawLine, following) => {
    const args = rawLine ? methodArguments(rawLine, m.index + m[0].length, following) : null;
    // The leaf is that class's member, never stdlib noise (`com.example.league.Fixtures.open(`).
    return { name: m[1]!, leafName: m[2]!, keepNoise: true, ...(args ? { args } : {}) };
  },
};
