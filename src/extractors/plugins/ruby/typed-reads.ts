import type { CallInfo, ClassInfo, FunctionInfo } from "../../../types/analysis.js";
import { matchingParen, splitTopLevelCommas } from "../shared/text-scan.js";
import { rubyTypeText } from "./di.js";
import { isRebound, type Rebinding } from "./rebindings.js";
import { blankStrings } from "./value-flow.js";

/**
 * Calls on a receiver the source types, in the spellings the call patterns leave out.
 *
 * `player.sprint` inside an expression (`x = player.sprint`, `return player.sprint`, `player.sprint if fit`,
 * `player&.sprint`) is an attribute read and a zero-argument call alike, so the patterns record none. Where the
 * receiver's type is stated — a parameter (YARD, a Sorbet `sig`, a constructing default), an instance variable every
 * assignment of which types alike, or a reader or method whose `sig` states what it returns — it is recorded as
 * `CallInfo.syntax`: the linker keeps it only where that type declares the member, never by the name alone. On an
 * untyped receiver, or where the body binds the name anew (rebindings.ts), it stays unrecorded.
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
  const [, absolute, name] = /^(::)?([A-Z]\w*(?:::[A-Z]\w*)*)(?: \| nil)?$/.exec(type ?? "") ?? [];
  // `::Player` is the top-level one, whatever the namespaces around it declare: the linker reads the marker.
  return name && !VALUE_CLASSES.has(name) && !name.startsWith("T::") ? `${absolute ?? ""}${name}` : null;
}

/** What a class types for the bodies of its methods. */
export interface TypedMembers {
  /** The instance variables with a stated type, written `@name`. */
  fields: ReadonlySet<string>;
  /** The names read bare (`name`, `self.name`): an `attr_reader` of a typed variable, and everything in `stated`. */
  readers: ReadonlySet<string>;
  /**
   * The readers and methods whose `sig` states the class they return: `captain` types `captain.sprint`. Not an
   * `attr_reader` of a typed variable: what the variable is assigned (`FileLog.new`) says more than the `Log` of its sig.
   */
  stated: ReadonlySet<string>;
  /** Of `stated`, those a variable of the same name is not known to agree with (`def captain; @captain.leader; end`). */
  differing: ReadonlySet<string>;
}

export function typedMembers(cls: ClassInfo): TypedMembers {
  const held = new Map(cls.properties.flatMap((p): Array<[string, string]> => { const type = classType(p.type); return type ? [[p.name, type]] : []; }));
  const attributes = new Set(cls.methods.filter((m) => m.synthetic && !m.classLevel && held.has(m.name) && m.decorators.some((d) => d === "attr_reader" || d === "attr_accessor")).map((m) => m.name));
  const stated = new Map(cls.methods.flatMap((m): Array<[string, string]> => {
    const type = m.classLevel || attributes.has(m.name) || !/^[a-z_]\w*$/.test(m.name) ? null : classType(m.returnType);
    return type ? [[m.name, type]] : [];
  }));
  return {
    fields: new Set(held.keys()),
    readers: new Set([...attributes, ...stated.keys()]),
    stated: new Set(stated.keys()),
    differing: new Set([...stated].filter(([name, type]) => held.get(name) !== type).map(([name]) => name)),
  };
}

/** The instance variables a body names. */
export function variablesNamedIn(body: Body): Set<string> {
  const out = new Set<string>();
  for (const [, text] of body) if (text.includes("@")) for (const m of text.matchAll(/(?<![\w@$])@([a-z_]\w*)/g)) out.add(m[1]!);
  return out;
}

/**
 * Records the calls on typed receivers the patterns left out of `fn`. `body` is the method's code, `rebindings` the
 * places it binds a name anew; with `own`, what the class types (`members`), the names the method binds (`bound`) and
 * the instance variables it names (`variables`).
 */
export function addTypedReads(body: Body, fn: FunctionInfo, rebindings: readonly Rebinding[], own?: { members: TypedMembers; bound: ReadonlySet<string>; variables: ReadonlySet<string> }): void {
  const members = fn.classLevel ? undefined : own?.members;
  const formals = new Set(fn.params.filter((p) => /^[a-z_]\w*$/.test(p.name) && classType(p.type)).map((p) => p.name));
  // Calls drop the `@`, so one name is one receiver: a reader is left out beside a variable of its name that may hold
  // another class, and a variable the method types itself, or whose name is also a local's.
  const readers = (n: string): boolean => !!members?.readers.has(n) && !own!.bound.has(n) && !(members.differing.has(n) && own!.variables.has(n));
  const fields = (n: string): boolean => !!members?.fields.has(n) && !own!.bound.has(n) && !fn.localTypes?.some((l) => l.name === n && l.field);
  const asserted = body.some(([, t]) => t.includes("T.must(") || t.includes("T.cast(") || t.includes("T.let("));
  const named = formals.size > 0 || (members !== undefined && members.fields.size + members.readers.size > 0);
  if (!named && !asserted) return;
  // Two assertions on one line may name two classes: `T.cast(a, Player).rank <=> T.cast(b, Mascot).rank`.
  const keyOf = (name: string, line: number, type: string | undefined): string => `${name}@${line}@${type ?? ""}`;
  const have = new Set(fn.calls.map((c) => keyOf(c.name, c.line, c.receiverType)));
  const add = (name: string, i: number, extra: Partial<CallInfo>): void => {
    const key = keyOf(name, i + 1, extra.receiverType);
    if (have.has(key)) return;
    have.add(key);
    fn.calls.push({ name, kind: "internal", target: null, line: i + 1, ...extra });
  };
  for (const [i, raw] of body) {
    if (!raw.includes(".")) continue;
    const code = blankStrings(raw);
    if (asserted) addAssertedCalls(code, i, add);
    if (!named) continue;
    const text = withoutMust([code])[0]!;
    const targets = assignedTargets(text);
    for (const m of text.matchAll(READ)) {
      const [, sigil, name] = m;
      const typed = sigil === "@" ? fields(name!) : !sigil && formals.has(name!) ? !isRebound(rebindings, name!, i, true) : readers(name!);
      if (typed && m.index >= targets) add(`${name}.${m[3]}`, i, { syntax: true });
    }
  }
}

/** Where the targets of a multiple assignment end on a line (`player.club, other.club = 1, 2`); 0 for any other line. */
function assignedTargets(code: string): number {
  if (!code.includes(",") || !code.includes("=")) return 0;
  const at = /(?<![=!<>~+\-*\/|&%^])=(?![=~>])/.exec(code)?.index ?? 0;
  const targets = code.slice(0, at);
  return targets.includes(",") && /^[\s\w@$.,*()[\]:&]*$/.test(targets) ? at : 0;
}

const READ = new RegExp(String.raw`(?<![\w.@$:])(@|self\.)?([a-z_]\w*)&?\.([a-z_]\w*[?!]?)${READ_END}`, "g");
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
    // With parentheses too the asserted class alone answers, never a namesake: the receiver has no name to go by.
    if (type && member) add(`${m[1]}.${member[1]}`, i, { receiverType: type, syntax: true });
  }
}
