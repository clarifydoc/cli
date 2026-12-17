import type { CallInfo, ClassInfo, FunctionInfo } from "../../../types/analysis.js";
import { escapeRegex } from "../shared/path-utils.js";
import { matchingParen, splitTopLevelCommas } from "../shared/text-scan.js";
import { rubyTypeText } from "./di.js";

/**
 * Calls on a receiver the source types, in the spellings the call patterns leave out.
 *
 * `player.sprint` inside an expression (`x = player.sprint`, `return player.sprint`, `player.sprint if fit`,
 * `player&.sprint`) is an attribute read and a zero-argument call alike, so the patterns record none. Where the
 * receiver's type is stated — a parameter (YARD, a Sorbet `sig`, a constructing default), an instance variable every
 * assignment of which types alike, or a reader or method whose `sig` states what it returns — it is recorded as
 * `CallInfo.syntax`: the linker keeps it only where that type declares the member, never by the name alone. On an
 * untyped receiver it stays unrecorded.
 *
 * Sorbet's assertions hand their argument back, so a call on one is a call on it: `T.must(@sub).sprint` is
 * `@sub.sprint` (`withoutMust`), and `T.cast(x, Player).sprint` / `T.let(x, Player).sprint` a call on a `Player`.
 * `T.unsafe(x)` drops the type and states nothing.
 */

/** A method body as `[0-based line, code]` pairs: comments and heredocs blanked. */
type Body = ReadonlyArray<readonly [number, string]>;

const PATH = String.raw`@?[a-z_]\w*[?!]?(?:&?\.[a-z_]\w*[?!]?)*`;
const MUST = new RegExp(String.raw`(?<![\w.@$:])T\.must\([ \t]*(${PATH})[ \t]*\)`, "g");
/** What may not follow a paren-less member name: more of the name, an argument list, an assignment of the attribute. */
const READ_END = String.raw`(?![\w?!(]|\s*=[^=~>])`;

const withoutStrings = (code: string): string => code.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '""');

/** The lines with every `T.must(path)` read as the path it hands back, nested ones too; the same array when there is none. */
export function withoutMust(code: readonly string[]): readonly string[] {
  if (!code.some((l) => l.includes("T.must("))) return code;
  return code.map((line) => {
    let text = line;
    for (let prev = ""; text !== prev && text.includes("T.must("); ) {
      prev = text;
      text = text.replace(MUST, "$1");
    }
    return text;
  });
}

/** One class or module, possibly nilable: the type a member can be looked up on. Ruby's own value classes declare none of the project's. */
const VALUE_CLASSES: ReadonlySet<string> = new Set(["String", "Symbol", "Integer", "Float", "Numeric", "Hash", "Array", "Set", "Range", "Proc", "Object", "BasicObject", "Boolean", "Time", "Date", "DateTime", "NilClass", "TrueClass", "FalseClass"]);
function classType(type: string | null | undefined): string | null {
  const name = /^(?:::)?([A-Z]\w*(?:::[A-Z]\w*)*)(?: \| nil)?$/.exec(type ?? "")?.[1];
  return name && !VALUE_CLASSES.has(name) && !name.startsWith("T::") ? name : null;
}

/** The readers and methods of a class whose `sig` states the class they return: `captain` types `captain.sprint`. */
export function statedReaders(cls: ClassInfo): Set<string> {
  return new Set(cls.methods.filter((m) => !m.classLevel && /^[a-z_]\w*$/.test(m.name) && classType(m.returnType)).map((m) => m.name));
}

/** The instance variables of a class with a stated type, and of those the ones an `attr_reader` also reads bare. */
export function typedFields(cls: ClassInfo): { fields: Set<string>; readers: Set<string> } {
  const fields = new Set(cls.properties.filter((p) => classType(p.type)).map((p) => p.name));
  const readers = new Set(cls.methods.filter((m) => m.synthetic && !m.classLevel && fields.has(m.name) && m.decorators.some((d) => d === "attr_reader" || d === "attr_accessor")).map((m) => m.name));
  return { fields, readers };
}

/**
 * Records the calls on typed receivers the patterns left out of `fn`. `body` is the method's code; `members` what the
 * class types: `fields` are written `@name`, `readers` `name` or `self.name` where the method binds no such local.
 */
export function addTypedReads(body: Body, fn: FunctionInfo, bound: ReadonlySet<string>, members?: { fields: ReadonlySet<string>; readers: ReadonlySet<string> }): void {
  const own = members && !fn.classLevel;
  const formals = new Set(fn.params.filter((p) => /^[a-z_]\w*$/.test(p.name) && classType(p.type)).map((p) => p.name));
  const readers = new Set(own ? [...members.readers].filter((n) => !bound.has(n)) : []);
  // Calls drop the `@`: a variable the method types itself, or whose name is also a local's, is not read here.
  const fields = new Set(own ? [...members.fields].filter((n) => !bound.has(n) && !fn.localTypes?.some((l) => l.name === n && l.field)) : []);
  const names = new Set([...formals, ...readers, ...fields]);
  const asserted = body.some(([, t]) => t.includes("T.must(") || t.includes("T.cast(") || t.includes("T.let("));
  if (names.size === 0 && !asserted) return;
  const have = new Set(fn.calls.map((c) => `${c.name}@${c.line}`));
  const add = (name: string, i: number, extra: Partial<CallInfo>): void => {
    if (have.has(`${name}@${i + 1}`)) return;
    have.add(`${name}@${i + 1}`);
    fn.calls.push({ name, kind: "internal", target: null, line: i + 1, ...extra });
  };
  const re = names.size > 0 ? new RegExp(String.raw`(?<![\w.@$:])(@|self\.)?(${[...names].map(escapeRegex).join("|")})&?\.([a-z_]\w*[?!]?)${READ_END}`, "g") : null;
  for (const [i, raw] of body) {
    if (!raw.includes(".")) continue;
    const code = withoutStrings(raw);
    if (asserted) addAssertedCalls(code, i, add);
    for (const m of re ? withoutMust([code])[0]!.matchAll(re!) : []) {
      const typed = m[1] === "@" ? fields : m[1] ? readers : formals.has(m[2]!) ? formals : readers;
      if (typed.has(m[2]!)) add(`${m[2]}.${m[3]}`, i, { syntax: true });
    }
  }
}

const MUST_CALL = new RegExp(String.raw`(?<![\w.@$:])T\.must\([ \t]*@?(?:self\.)?([a-z_]\w*[?!]?(?:&?\.[a-z_]\w*[?!]?)*)[ \t]*\)&?\.([a-z_]\w*[?!]?)\(`, "g");
const CAST = /(?<![\w.@$:])T\.(cast|let)\(/g;
const MEMBER = new RegExp(String.raw`^&?\.([a-z_]\w*[?!]?)(\(|${READ_END})`);

/** `T.must(@sub).sprint(1)`, `T.cast(x, Player).sprint` and `T.let(x, Player).sprint(1)` on one line of code. */
function addAssertedCalls(code: string, i: number, add: (name: string, i: number, extra: Partial<CallInfo>) => void): void {
  for (const m of code.matchAll(MUST_CALL)) add(`${m[1]!.replace(/&\./g, ".")}.${m[2]}`, i, {});
  for (const m of code.matchAll(CAST)) {
    const open = m.index + m[0].length - 1;
    const close = matchingParen(code, open);
    if (close < 0) continue;
    const args = splitTopLevelCommas(code.slice(open + 1, close));
    const type = args.length === 2 ? classType(rubyTypeText(args[1]!)) : null;
    const member = MEMBER.exec(code.slice(close + 1));
    if (type && member) add(`${m[1]}.${member[1]}`, i, { receiverType: type, ...(member[2] ? {} : { syntax: true }) });
  }
}
