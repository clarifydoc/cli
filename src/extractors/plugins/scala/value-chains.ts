import { splitTopLevel } from "../../shared/split-top-level.js";
import { closeOf } from "../shared/code-lines.js";

/**
 * A value written as calls on calls (`RClub.find(id).map(_.name)`, a for-comprehension), read as one chain with empty
 * arguments, and what a member of a library wrapper gives back (`calls.libraryMemberResult`): together they type an overload
 * argument whose calls end in the library (`ConnectionIO[Option[Club]]` mapped is a `ConnectionIO`).
 */

/** Words that start an expression which is no chain from a name. */
const NOT_A_HEAD: ReadonlySet<string> = new Set(["new", "if", "while", "do", "try", "throw", "return", "match", "super", "null", "true", "false", "case", "yield", "for"]);

/** A chain read from code: `RClub.find().map()`, its last hop (`map()`), and the index just past it. */
interface ReadChain { chain: string; last: string; end: number }

/** The index past the blanks at `at`, a line break too with `lines`. */
function pastBlanks(code: string, at: number, lines: boolean): number {
  while (at < code.length && (code[at] === " " || code[at] === "\t" || (lines && (code[at] === "\n" || code[at] === "\r")))) at++;
  return at;
}

const NAME = /[A-Za-z_]\w*/y;

function nameAt(code: string, at: number): string | null {
  NAME.lastIndex = at;
  return NAME.exec(code)?.[0] ?? null;
}

/**
 * The chain starting at `at`: names joined by dots, each with its type arguments dropped and its one argument list or block
 * emptied. A second list (`f(a)(b)`) may be handed to the result, so such a chain is none. A library `traverse` over a lambda
 * gives its lambda's own effect back, so that list keeps the lambda's chain (`ids.traverse(=>RClub.remove())`): core reads it
 * only where the receiver is no type of the project (`scalaLibraryMemberResult`).
 */
function chainAt(code: string, at: number): ReadChain | null {
  const parts: string[] = [];
  for (;;) {
    const name = nameAt(code, at);
    if (!name || (parts.length === 0 && NOT_A_HEAD.has(name))) return null;
    at += name.length;
    let next = pastBlanks(code, at, false);
    if (code[next] === "[") {
      const end = closeOf(code, next);
      if (end < 0) return null;
      at = end;
      next = pastBlanks(code, at, false);
    }
    let list = "";
    if (code[next] === "(" || code[next] === "{") {
      const end = closeOf(code, next);
      if (end < 0) return null;
      const handed = name === "traverse" && parts.length > 0 ? lambdaChain(code.slice(next + 1, end - 1)) : null;
      list = handed ? `(=>${handed})` : "()";
      at = end;
      next = pastBlanks(code, at, false);
      if (code[next] === "(" || code[next] === "{") return null;
    }
    parts.push(name + list);
    const dot = pastBlanks(code, at, true);
    if (code[dot] !== ".") return { chain: parts.join("."), last: name + list, end: at };
    at = pastBlanks(code, dot + 1, true);
  }
}

/** The chain a one-expression lambda returns (`id => RClub.remove(id)`), when it is no chain from the lambda's own parameter. */
function lambdaChain(code: string): string | null {
  const head = /^\s*(?:\(\s*)?([a-z_]\w*)\s*(?::[^=()]*)?(?:\)\s*)?=>/.exec(code);
  if (!head) return null;
  const read = chainAt(code, pastBlanks(code, head[0].length, true));
  return read && code.slice(read.end).trim() === "" && nameAt(read.chain, 0) !== head[1] ? read.chain : null;
}

/**
 * The value a for-comprehension yields, as the calls the compiler writes for it: its first generator's value mapped, or
 * flat-mapped where further generators follow. The wrapper is the first generator's either way. `at` is the index past
 * `for`. Null without a `yield`, and for a generator whose value is no chain.
 */
function comprehensionAt(code: string, at: number): ReadChain | null {
  const open = pastBlanks(code, at, false);
  const end = code[open] === "{" || code[open] === "(" ? closeOf(code, open) : -1;
  if (end < 0) return null;
  const word = pastBlanks(code, end, true);
  if (nameAt(code, word) !== "yield") return null;
  const body = code.slice(open + 1, end - 1);
  const arrow = body.indexOf("<-");
  const first = arrow < 0 ? null : generatorAt(body, arrow + 2);
  if (!first) return null;
  const last = body.indexOf("<-", first.end) < 0 ? "map()" : "flatMap()";
  return { chain: `${first.chain}.${last}`, last, end: word };
}

/** The chain a generator runs over, `at` the index past its `<-`; null where the line or the next one goes on after it. */
function generatorAt(code: string, at: number): ReadChain | null {
  const read = chainAt(code, pastBlanks(code, at, true));
  return read && /^[ \t]*(?:[\r\n;})]|yield\b|if\b|$)/.test(code.slice(read.end, read.end + 200)) && !operatorBelow(code, read.end) ? read : null;
}

/**
 * The call a generator binds the held value of, as `localTypes[].from` spells it: one call on a path (`league.clubs.update()`),
 * wrapped over lines or not, or any chain ended by `attempt`, whose value holds the error or the result (an `Either`). `code`
 * starts past the `<-`. Any other chain (`clubs.find(id).map(…)`) holds what this reading cannot name.
 */
function generatorChain(code: string): string | null {
  const read = generatorAt(code, 0);
  if (!read || code.slice(0, read.end).includes("/*")) return null;
  return /^(?:\w+\.)*\w+\(\)$|\.attempt(?:\(\))?$/.test(read.chain) ? read.chain : null;
}

/** A generator over a plain name, first on its line or behind the comprehension's `for (`: `club <-`, the name in group 1. */
export const GENERATOR_HEAD = /^[^\S\r\n]*(?:for\s*[({]\s*)?([a-z]\w*)[^\S\r\n]*<-/;

/**
 * The local the generator on line `at` of `code` binds and the call it holds the value of (`generatorChain`), read over at
 * most `lines` lines; null for a pattern, or a generator over anything else.
 */
export function generatorBinding(code: readonly string[], at: number, lines: number): { name: string; from: string } | null {
  const head = GENERATOR_HEAD.exec(code[at]!);
  const from = head && generatorChain(code.slice(at, at + lines).join("\n").slice(head[0].length));
  return from ? { name: head[1]!, from } : null;
}

/** Whether the next line of code goes on with an operator (`⏎  ++ more`): the expression before it is not the whole value. */
function operatorBelow(code: string, at: number): boolean {
  const next = pastBlanks(code, at, true);
  return /[-+*/%&|^<>=!:?~#\\]/.test(code[next] ?? "") || nameAt(code, next) === "match";
}

/** The one chain an argument is, whole (`code` has its strings and comments blanked): a chain of calls or a for-comprehension. */
export function argumentChain(code: string): string | null {
  if (code.includes("/*")) return null;
  const at = pastBlanks(code, 0, true);
  if (nameAt(code, at) === "for") return comprehensionAt(code, at + 3)?.chain ?? null;
  const read = chainAt(code, at);
  return read && code.slice(read.end).trim() === "" ? read.chain : null;
}

/**
 * The chain a local's initializer is, wrapped over lines or not, where its last call keeps a library wrapper
 * (`keepsWrapper`): a for-comprehension, `RClub.find(id).map(_.name)`. Any other chain is not stated, as before.
 * `code` starts past the `=` and holds the lines the initializer may run over, strings and comments blanked.
 */
export function initializerChain(code: string): string | null {
  const at = pastBlanks(code, 0, true);
  if (nameAt(code, at) === "for") {
    const read = comprehensionAt(code, at + 3);
    return read && !code.slice(at, read.end).includes("/*") ? read.chain : null;
  }
  const read = chainAt(code, at);
  if (!read || code.slice(at, read.end).includes("/*") || !/^[ \t]*(?:[\r\n;})]|$)/.test(code.slice(read.end, read.end + 200)) || operatorBelow(code, read.end)) return null;
  const kept = read.last.startsWith("traverse(=>") || (read.last.endsWith("()") && keepsWrapper(read.last.slice(0, -2)));
  return kept ? read.chain : null;
}

/** Members every wrapper below gives itself back from, over another element. */
const MAPPED: ReadonlySet<string> = new Set(["map", "as", "void", "collect", "filter", "filterNot"]);
/** …and the ones only a wrapper that takes nothing but itself does (an `Option` flat-mapped over a list is a list). */
const CHAINED: ReadonlySet<string> = new Set(["flatMap", "flatTap", "handleErrorWith", "recoverWith"]);
/** …and the ones a sequence or a stream does. */
const SLICED: ReadonlySet<string> = new Set(["take", "drop", "takeWhile", "dropWhile"]);
/** …and the ones only a stream has. */
const STREAMED: ReadonlySet<string> = new Set(["evalMap", "evalTap", "evalFilter", "through"]);
/** What a compiled stream (`rows.compile`) gives in its effect. */
const COMPILED: ReadonlySet<string> = new Set(["toList", "toVector", "to", "drain", "last", "lastOrError", "count", "foldMonoid", "onlyOrError", "string"]);
/** What a transformer (`OptionT[F, Club]`) opens to its effect. */
const OPENED: ReadonlySet<string> = new Set(["value", "getOrElse", "getOrElseF", "isDefined", "isEmpty"]);

const SEQUENCES: ReadonlySet<string> = new Set(["List", "Vector", "Seq", "IndexedSeq", "LazyList", "Stream", "Array", "Iterator"]);
const TRANSFORMERS: ReadonlySet<string> = new Set(["OptionT", "EitherT"]);
/** The library's types mapped and flat-mapped into themselves; so is an effect, one passed in (`F[Club]`) too. */
const WRAPPERS: ReadonlySet<string> = new Set(["Either", "Set", "NonEmptyList", "Nel", "Chain", "Future", "Try"]);
const EFFECTS: ReadonlySet<string> = new Set(["IO", "Task", "ConnectionIO"]);

/** Whether `member` gives some wrapper back. */
function keepsWrapper(member: string): boolean {
  return MAPPED.has(member) || CHAINED.has(member) || SLICED.has(member) || STREAMED.has(member);
}

/** A type written with its arguments (`cats.data.OptionT[F, Club]`): the head as written, its last name and the arguments; null for any other. */
export function appliedType(type: string): { head: string; name: string; args: string[] } | null {
  const written = type.trim();
  const open = written.indexOf("[");
  if (open <= 0 || !written.endsWith("]")) return null;
  const head = written.slice(0, open).trim();
  return { head, name: head.split(".").pop()!, args: splitTopLevel(written.slice(open + 1, -1), { brackets: "()[]", quotes: "", trim: true }) };
}

/**
 * What a member of a library wrapper returns (`calls.libraryMemberResult`): `ConnectionIO[Club]` mapped is `ConnectionIO[_]`,
 * `OptionT[ConnectionIO, Club].value` is `ConnectionIO[_]`, `F[Club].attempt` is `F[Either[Throwable, Club]]`. Only the wrappers
 * named here, whose members are known to keep them: not `Map` (mapped to pairs or not), a `Range`, or a type whose `map` gives
 * its supertype. A `traverse` gives back what its lambda returns (`handed`), mapped, whatever it runs over.
 */
export function scalaLibraryMemberResult(type: string, member: string, handed?: string): string | null {
  if (handed) return member === "traverse" ? scalaLibraryMemberResult(handed, "map") : null;
  const applied = appliedType(type);
  if (!applied) return null;
  const { head, name, args } = applied;
  const inFirst = /^[A-Za-z][\w.]*$/.test(args[0]!) && args[0] !== "Pure" ? `${args[0]}[_]` : null;
  const kept = `${head}[_]`;
  if (TRANSFORMERS.has(name)) return OPENED.has(member) ? inFirst : MAPPED.has(member) || CHAINED.has(member) ? `${head}[${args[0]}, _]` : null;
  if (name === "Option") return MAPPED.has(member) ? kept : null;
  // A stream over an effect (`Stream[F, Club]`): what it is compiled to runs in that effect.
  if (name === "Stream" && args.length === 2) return member === "compile" ? `CompileOps[${args[0]}, _]` : keepsWrapper(member) ? `${head}[${args[0]}, _]` : null;
  if (name === "CompileOps") return COMPILED.has(member) ? inFirst : null;
  if (SEQUENCES.has(name)) return MAPPED.has(member) || CHAINED.has(member) || SLICED.has(member) ? kept : null;
  if (EFFECTS.has(name) || /^[A-Z]$/.test(head)) {
    if (member === "attempt" && args.length === 1) return `${head}[Either[Throwable, ${args[0]}]]`;
  } else if (!WRAPPERS.has(name)) return null;
  return MAPPED.has(member) || CHAINED.has(member) ? kept : null;
}
