import type { TSNode } from "../../../parsers/parser-manager.js";
import type { PatternCallName } from "../shared/antlr-calls.js";
import { ownValue } from "../../shared/own-value.js";
import { splitTopLevel } from "../../shared/split-top-level.js";
import { matchingParen, typeArrowAt } from "../shared/text-scan.js";
import { namedChildren } from "../shared/ts-nodes.js";

/**
 * What a Swift call's arguments are (`CallInfo.argKinds`) and how a declared type folds to the key the overload chooser
 * compares them with (`calls.overloadTypeKey`). An argument is read off its own node: a literal, a conversion or a
 * construction (`Int(x)`, `Club(…)`), a cast (`x as Club`) and a name. What a name means depends on what binds it, so
 * `NameScope` collects the bindings of a function while the reader walks it, and a name something other than its
 * parameters, stated locals and fields may bind is unknown.
 */

/** Swift's value types and top types → the chooser's keys. The other numbers keep their names: a literal may be one, a variable is none. */
const VALUE_KEYS: Readonly<Record<string, string>> = {
  String: "string", Int: "int", Int64: "long", Double: "double", Float: "float", Bool: "boolean", Any: "object", AnyObject: "object",
};

/** The library type each value key is, and the interfaces a type conforms to that a literal of the key may be written for (`calls.valueConformances`). */
export const SWIFT_VALUE_CONFORMANCES: Readonly<Record<string, { type: string; literals: readonly string[] }>> = {
  string: { type: "String", literals: ["ExpressibleByStringLiteral", "ExpressibleByStringInterpolation"] },
  int: { type: "Int", literals: ["ExpressibleByIntegerLiteral", "ExpressibleByFloatLiteral"] },
  long: { type: "Int64", literals: [] },
  double: { type: "Double", literals: ["ExpressibleByFloatLiteral"] },
  float: { type: "Float", literals: [] },
  boolean: { type: "Bool", literals: ["ExpressibleByBooleanLiteral"] },
};

/** `@escaping`, `inout`, `any`, … ahead of a type. */
const TYPE_PREFIX = /^(?:@\w+(?:\([^()]*\))?|inout|borrowing|consuming|sending|isolated|__owned|__shared|any|some|repeat|each)\s+/;

/** Whether a type is written with a function type (`() -> Void`, an optional or a list of one): a closure may fill it (`calls.isFunctionType`). */
export const swiftFunctionType = (type: string): boolean => type.includes("->");

/** A type without `@escaping`, `inout`, …; `evaluated`: one of them was `@autoclosure`. */
function withoutPrefixes(type: string): { type: string; evaluated: boolean } {
  let t = type.trim();
  let evaluated = false;
  for (let prefix = TYPE_PREFIX.exec(t); prefix; prefix = TYPE_PREFIX.exec(t)) {
    if (prefix[0].startsWith("@autoclosure")) evaluated = true;
    t = t.slice(prefix[0].length);
  }
  return { type: t, evaluated };
}

/** A type without the `?` and `!` after it. */
function withoutOptionalMarks(type: string): string {
  let t = type;
  while (/[?!\s]$/.test(t)) t = t.slice(0, -1);
  return t;
}

/** The types of a list, trimmed (`Club, [Int: Car]`). */
const typesOf = (list: string): string[] => splitTopLevel(list.trim(), { brackets: "()[]<>", quotes: "", trim: true });

/** The types a parenthesized type holds (one: the type itself, several: a tuple); null for a type without parentheses. */
const parenthesized = (t: string): string[] | null => (t.startsWith("(") && t.endsWith(")") ? typesOf(t.slice(1, -1)) : null);

/** `(Club, Int) async throws -> Void` → its parameters and result, whether it is `async` and whether it may throw (`throws(Never)` may not); null for a type that is no function's. */
function functionTypeOf(t: string): { params: string[]; async: boolean; throws: boolean; result: string } | null {
  const arrow = typeArrowAt(t);
  if (arrow < 0) return null;
  const head = t.slice(0, arrow);
  const open = head.indexOf("(");
  const close = matchingParen(head, open);
  const end = close < 0 ? head.length : close;
  return { params: typesOf(head.slice(open + 1, end)), async: /\basync\b/.test(head.slice(end)), throws: /\bthrows\b(?!\s*\(\s*Never\s*\))/.test(head.slice(end)), result: t.slice(arrow + 2) };
}

/**
 * `String?` → `string`, `[Club]` → `Club[]`, `any League.Scoring` → `Scoring`, `@escaping (Club, Int) -> Void` → `->2` (`->2!` where it may throw), a
 * dictionary → `Dictionary`, an `@autoclosure () -> Bool` → `boolean`, a metatype → `metatypeKey`; `?` for a tuple, a composition (`A & B`), `Self`.
 */
export function swiftOverloadTypeKey(type: string): string {
  let t = type.trim();
  if (t.startsWith("->")) return t;
  const { type: bare, evaluated } = withoutPrefixes(t);
  t = bare;
  const fn = functionTypeOf(t);
  if (fn) return evaluated ? swiftOverloadTypeKey(fn.result) : `->${fn.params.length}${fn.throws ? "!" : ""}`;
  t = withoutOptionalMarks(t.replace(/\.\.\.$/, ""));
  const parts = parenthesized(t);
  if (parts) return parts.length === 1 ? swiftOverloadTypeKey(parts[0]!) : "?";
  if (!t || t === "Self" || t.includes("&")) return "?";
  const kind = metatypeOf(t);
  if (kind !== null) return metatypeKey(kind);
  if (t.startsWith("[") && t.endsWith("]")) {
    const inner = t.slice(1, -1);
    return splitTopLevel(inner, { sep: ":", brackets: "()[]<>", quotes: "" }).length > 1 ? "Dictionary" : `${swiftOverloadTypeKey(inner)}[]`;
  }
  const wrapped = /^(?:Swift\.)?(Array|Optional)\s*<(.*)>$/s.exec(t);
  if (wrapped) return wrapped[1] === "Array" ? `${swiftOverloadTypeKey(wrapped[2]!)}[]` : swiftOverloadTypeKey(wrapped[2]!);
  const name = t.replace(/<.*$/s, "").split(".").pop()!.trim();
  return Object.hasOwn(VALUE_KEYS, name) ? VALUE_KEYS[name]! : name || "?";
}

/** What `X.Type` or `X.Protocol` is the metatype of; null for another type. */
const metatypeOf = (t: string): string | null => (/\.(?:Type|Protocol)$/.test(t) ? t.replace(/\s*\.\w+$/, "") : null);

/** A type read apart: `[]`, `[:]` and `?` (a list, a dictionary, an optional) or a name, over the types it is written with (none for a bare `Array`). */
interface TypeParts { head: string; args: TypeParts[] }

/** The library's long spellings, and the names of one type. */
const LONG_FORMS: Readonly<Record<string, string>> = { Array: "[]", Dictionary: "[:]", Optional: "?", TimeInterval: "Double", Float32: "Float", Float64: "Double" };

/** `Array<Any>` and `[Any]` → one reading; null where a part of the type is no plain one (a function, a tuple, `A & B`, `Self`, a metatype). */
function typeParts(type: string): TypeParts | null {
  const t = type.trim().replace(/^any\s+/, "");
  const over = (head: string, types: readonly string[]): TypeParts | null => {
    const args = types.map(typeParts);
    return args.every((a) => a !== null) ? { head, args } : null;
  };
  if (t.includes("->") || t.includes("&")) return null;
  if (/[?!]$/.test(t)) return over("?", [t.slice(0, -1)]);
  const held = parenthesized(t);
  if (held) return held.length === 1 ? typeParts(held[0]!) : null;
  if (t.startsWith("[") && t.endsWith("]")) {
    const types = splitTopLevel(t.slice(1, -1), { sep: ":", brackets: "()[]<>", quotes: "" });
    return types.length > 2 ? null : over(types.length === 2 ? "[:]" : "[]", types);
  }
  const at = t.indexOf("<");
  if (at >= 0 && !t.endsWith(">")) return null;
  const name = (at < 0 ? t : t.slice(0, at)).trim().replace(/^(?:Swift|Foundation)\s*\./, "");
  if (!/^[A-Z]\w*(?:\s*\.\s*[A-Z]\w*)*$/.test(name) || /(?:^|\.)\s*(?:Self|Type|Protocol)$/.test(name)) return null;
  return over(ownValue(LONG_FORMS, name) ?? name.replace(/\s+/g, ""), at < 0 ? [] : typesOf(t.slice(at + 1, -1)));
}

/** `{ head: "[]", args: [Any] }` → `[Any]`. */
function writtenParts({ head, args }: TypeParts): string {
  const types = args.map(writtenParts);
  if (head === "?" && types.length === 1) return `${types[0]}?`;
  if ((head === "[]" && types.length === 1) || (head === "[:]" && types.length === 2)) return `[${types.join(":")}]`;
  return types.length > 0 ? `${head}<${types.join(",")}>` : head;
}

/** The key of a metatype, of what a parameter writes (`Array<Any>.Type`) and of an argument (`[Any].self`): `[Any].Type`. `?` where the type is not read. */
function metatypeKey(type: string): string {
  const parts = typeParts(type);
  return parts ? `${writtenParts(parts)}.Type` : "?";
}

/** Library types whose values no call can be made of, beside those `VALUE_KEYS` names. */
const NEVER_CALLED: ReadonlySet<string> = new Set([
  "Void", "Never", "Character", "Substring", "Int8", "Int16", "Int32", "UInt", "UInt8", "UInt16", "UInt32", "UInt64", "CGFloat", "Decimal",
  "Array", "ArraySlice", "Dictionary", "Set", "Range", "ClosedRange", "Result", "Date", "TimeInterval", "URL", "Data", "UUID",
]);

/**
 * `calls.resultApplication.never`: a value of the type is no function and has no `callAsFunction` of its own (`String`, `[Club]`,
 * a tuple, a metatype). A type written with a function type anywhere in it may hold one, and a name
 * the project gives a type of its own (`ownType`) is not the library's.
 */
export function swiftValueNeverCalled(type: string, ownType?: (name: string) => boolean): boolean {
  if (type.includes("->")) return false;
  const t = withoutOptionalMarks(withoutPrefixes(type).type);
  const parts = parenthesized(t);
  if (parts) return parts.length !== 1 || swiftValueNeverCalled(parts[0]!, ownType);
  if (t.includes("&")) return false;
  if (t.startsWith("[") || /\.(?:Type|Protocol)$/.test(t)) return true;
  const name = t.replace(/^Swift\./, "").replace(/\s*<.*$/s, "");
  return isValueType(name) && !ownType?.(name);
}

/** A library type that is a value: nothing is a subtype of it. */
const isValueType = (name: string): boolean => NEVER_CALLED.has(name) || (name !== "Any" && name !== "AnyObject" && Object.hasOwn(VALUE_KEYS, name));

/** The names the standard library and Combine give their type parameters: written in an extension of a library type, where no declaration of the project says so. */
const LIBRARY_TYPE_PARAMETERS: ReadonlySet<string> = new Set(["Element", "Key", "Value", "Wrapped", "Success", "Failure", "Output", "Input", "Bound"]);

/**
 * `calls.refusesArgument`: `nil` fills an optional, whatever its value type; a closure fills no metatype (`Club.Type`), list,
 * dictionary or tuple. A function type of one parameter that is a tuple, `Void` or a name that may stand for either
 * (`openNames`: a type parameter, an alias of a tuple) takes a closure written out with any number of parameters:
 * `{ club, seat in … }` is a `((Club, Int)) -> Void`, `{ }` a `(Void) -> Void`. A type passed as a value (`String.self`) fills
 * no metatype of another value type (`metatypeRefused`). The rest is left to what core knows.
 */
export function swiftRefusesArgument(kind: string, paramType: string, openNames?: ReadonlySet<string>, declared?: (name: string) => boolean): boolean | undefined {
  let t = paramType.trim();
  if (kind.endsWith(".Type")) return metatypeRefused(kind, t, openNames, declared) || undefined;
  if (kind === "null") return /[?!]$/.test(t) || /^(?:Swift\.)?Optional\s*</.test(t) ? false : undefined;
  if (!kind.startsWith("->")) return undefined;
  const bare = withoutPrefixes(t);
  if (bare.evaluated) return undefined;
  t = bare.type;
  const fn = functionTypeOf(t);
  if (fn) {
    const only = fn.params.length === 1 ? withoutPrefixes(fn.params[0]!).type.replace(/^_\s+\w+\s*:\s*/, "") : null;
    const name = only?.split(".").pop() ?? "";
    const open = only !== null && (only.startsWith("(") || /^(?:Swift\.)?Void$/.test(only) || !!openNames?.has(name) || LIBRARY_TYPE_PARAMETERS.has(name));
    return open ? false : undefined;
  }
  t = withoutOptionalMarks(t);
  const parts = parenthesized(t);
  if (parts) return parts.length === 1 ? swiftRefusesArgument(kind, parts[0]!, openNames) : true;
  return t.startsWith("[") || /\.(?:Type|Protocol)$/.test(t) ? true : undefined;
}

/**
 * Whether the metatype `kind` is surely none of the parameter's (`Array<Any>.Type`): the parameter's is a value type's, which
 * has no subtypes (a class's takes a subclass, a protocol's what conforms), and the two differ in a name each side is known by
 * — a library type, a type the project declares (`declared`) — that stands for no other (`openNames`).
 */
function metatypeRefused(kind: string, paramType: string, openNames?: ReadonlySet<string>, declared?: (name: string) => boolean): boolean {
  let t = withoutOptionalMarks(withoutPrefixes(paramType).type);
  for (let held = parenthesized(t); held?.length === 1; held = parenthesized(t)) t = withoutOptionalMarks(held[0]!);
  const of = metatypeOf(t);
  const want = of === null ? null : typeParts(of);
  const have = typeParts(kind.slice(0, -".Type".length));
  const isForm = (head: string): boolean => /^\W/.test(head);
  if (!want || !have || !(isForm(want.head) || (isValueType(want.head) && !openNames?.has(want.head) && !declared?.(want.head)))) return false;
  const known = (head: string): boolean => {
    if (isForm(head)) return true;
    if (openNames?.has(head.split(".").pop()!) || LIBRARY_TYPE_PARAMETERS.has(head)) return false;
    return isValueType(head) || head === "Any" || head === "AnyObject" || head === "AnyHashable" || !!declared?.(head);
  };
  const differ = (a: TypeParts, b: TypeParts): boolean =>
    a.head === b.head ? a.args.length === b.args.length && a.args.some((x, i) => differ(x, b.args[i]!)) : known(a.head) && known(b.head) && !sameLeaf(a.head, b.head);
  return differ(have, want);
}

/** `Club` and `League.Club` may be one type. */
const sameLeaf = (a: string, b: string): boolean => a.split(".").pop() === b.split(".").pop();

/** The function type a parameter is written with, `@escaping`, optional or in parentheses; null for another type and an `@autoclosure`. */
function writtenFunction(type: string): ReturnType<typeof functionTypeOf> {
  const { type: bare, evaluated } = withoutPrefixes(type);
  if (evaluated) return null;
  const fn = functionTypeOf(bare);
  if (fn) return fn;
  const inner = /^\((.*)\)[?!]*$/s.exec(bare.trim())?.[1];
  return inner?.includes("->") ? writtenFunction(inner) : null;
}

const VOID = /^(?:(?:Swift\.)?Void|\(\s*\))$/;

/**
 * `calls.emptyClosurePicks`: `() -> Void` before `(T) -> Void`. A body that awaits, throws or returns a value may fill one of
 * the two only, so a pair of types that differ in `async`, an open one alone that may throw, and an open one with a result other than `Void`
 * (`(T) -> U`) leave the tie; the parameter that stands for `Void` is `Void` as a result too (`(Match) -> T` beside it).
 */
export function swiftEmptyClosurePicks(written: readonly string[], open: readonly string[]): boolean {
  const pairs = written.map((type, i) => (type === open[i] ? null : { own: writtenFunction(type), other: writtenFunction(open[i]!) }));
  const standsForVoid = new Set(pairs.flatMap((p) => (p?.own?.params.length === 0 && p.other?.params.length === 1 ? [p.other.params[0]!] : [])));
  return pairs.every((p) => {
    if (!p) return true;
    const { own, other } = p;
    if (!own || !other || own.async !== other.async || (other.throws && !own.throws)) return false;
    const result = other.result.trim();
    return VOID.test(own.result.trim()) && (VOID.test(result) || standsForVoid.has(result));
  });
}

const NUMBER_MEMBERS: Readonly<Record<string, string>> = {
  intValue: "Int", uintValue: "UInt", int8Value: "Int8", uint8Value: "UInt8", int16Value: "Int16", uint16Value: "UInt16",
  int32Value: "Int32", uint32Value: "UInt32", int64Value: "Int64", uint64Value: "UInt64",
  doubleValue: "Double", floatValue: "Float", boolValue: "Bool", stringValue: "String", decimalValue: "Decimal",
};

/** What a member of Foundation's boxed values gives. */
const LIBRARY_MEMBERS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  NSNumber: NUMBER_MEMBERS,
  NSDecimalNumber: NUMBER_MEMBERS,
  NSString: { length: "Int", integerValue: "Int", intValue: "Int32", longLongValue: "Int64", doubleValue: "Double", floatValue: "Float", boolValue: "Bool" },
};

/** `calls.libraryMemberResult`: `id.int64Value` of an `id: NSNumber?` is an `Int64`. */
export function swiftLibraryMemberResult(type: string, member: string): string | null {
  const name = /^(?:Foundation\.)?(NS\w+)[?!]*$/.exec(type.trim())?.[1];
  return (name ? ownValue(ownValue(LIBRARY_MEMBERS, name), member) : undefined) ?? null;
}

const LITERALS: Readonly<Record<string, string>> = {
  integer_literal: "int", hex_literal: "int", oct_literal: "int", bin_literal: "int", real_literal: "double",
  line_string_literal: "string", multi_line_string_literal: "string", raw_string_literal: "string", boolean_literal: "boolean", nil_literal: "null",
};

/** A type written as a callee or after `as`: a value's key, else `+Name`, which the linker keeps only for a class of the project. */
function typeKind(name: string): string {
  if (!/^[A-Z]\w*$/.test(name)) return "?";
  const key = swiftOverloadTypeKey(name);
  return key === "object" ? "?" : key === name ? `+${name}` : key;
}

/** What has bodies and `$n` of its own inside a closure. */
const OWN_BODIES: ReadonlySet<string> = new Set(["lambda_literal", "function_declaration", "class_declaration", "computed_property"]);

/** The block of a `defer { … }`, which the grammar reads as a call with a trailing closure: a statement of the body around it. */
const isDeferred = (node: TSNode): boolean =>
  node.type === "lambda_literal" && node.parent?.type === "call_suffix" && node.parent.namedChildCount === 1 && node.parent.parent?.namedChild(0)?.text === "defer";

/**
 * `->N` for a closure of N parameters: those it names, else the highest `$n` its own body reads (a closure or function
 * inside it has its own), none for one that reads none. `->N!` for one that throws: it says so, or writes a `try` or
 * `throw` outside every `do`, whose `catch` may take the error, and outside a call's arguments, one of which the callee may
 * evaluate itself (an `@autoclosure`: `checkCalm(try kick())`). `?` where the grammar could not read it whole.
 */
export function closureKind(closure: TSNode): string {
  if (closure.hasError) return "?";
  const stated = namedChildren(closure).find((c) => c.type === "lambda_function_type");
  const list = stated && namedChildren(stated).find((c) => c.type === "lambda_function_type_parameters");
  let throws = !!stated && namedChildren(stated).some((c) => c.type === "throws");
  let count = 0;
  const stack = namedChildren(closure).filter((c) => c.type === "statements").map((node) => ({ node, caught: false }));
  while (stack.length > 0) {
    const { node, caught } = stack.pop()!;
    if (OWN_BODIES.has(node.type) && !isDeferred(node)) continue;
    if (node.type === "simple_identifier") count = Math.max(count, Number(/^\$(\d+)$/.exec(node.text)?.[1] ?? -1) + 1);
    throws ||= !caught && (node.type === "throw_keyword" || (node.type === "try_operator" && node.text === "try"));
    // `try? f()` and `try! f()` end the error where they stand, and no error leaves a `defer`.
    const ends = node.type === "do_statement" || node.type === "value_arguments" || node.type === "lambda_literal" || (node.type === "try_expression" && node.namedChild(0)?.text !== "try");
    for (const child of namedChildren(node)) stack.push({ node: child, caught: caught || ends });
  }
  return `->${stated ? (list ? namedChildren(list).filter((c) => c.type === "lambda_parameter").length : 0) : count}${throws ? "!" : ""}`;
}

/** `club?.bay.plate`, `self.bay!.plate` → `.club.bay.plate`, `.self.bay.plate`: members read from a name, which the linker types; `?` for any other. */
function memberChain(value: TSNode): string {
  const names: string[] = [];
  let at = value;
  for (;;) {
    if (at.type === "postfix_expression" && at.child(1)?.type === "bang") at = at.namedChild(0)!;
    else if (at.type === "navigation_expression") {
      const member = at.namedChild(1)?.namedChild(0);
      if (member?.type !== "simple_identifier" || !/^\w+$/.test(member.text)) return "?";
      names.unshift(member.text);
      at = at.namedChild(0)!;
    } else break;
  }
  const head = at.type === "self_expression" ? "self" : at.type === "simple_identifier" && /^[a-z_]\w*$/.test(at.text) ? at.text : null;
  return head && names.length > 0 ? `.${head}.${names.join(".")}` : "?";
}

/** The longest metatype read (characters). */
const MAX_METATYPE = 200;

/** `String.self`, `[Any].self`, `Array<Any>.self` (which the grammar reads as comparisons) → the key of the metatype; null for any other expression. */
function metatypeArgument(value: TSNode): string | null {
  if (value.endIndex - value.startIndex > MAX_METATYPE) return null;
  const text = value.text;
  return /^[A-Z[(]/.test(text) && /\.\s*self$/.test(text) ? metatypeKey(text.replace(/\s*\.\s*self$/, "")) : null;
}

/**
 * `Dictionary<String, Any>.self` as the last argument, which the grammar splits at its comma (`Dictionary < String` and
 * `Any > .self`) → its kind and the index of its last part; null where `passed[at]` starts no such type.
 */
export function splitMetatype(passed: readonly { label?: string; value?: TSNode }[], at: number): { kind: string; last: number } | null {
  const first = passed[at]?.value;
  if (first?.type !== "comparison_expression" || first.endIndex - first.startIndex > MAX_METATYPE) return null;
  let text = first.text;
  if (!/^[A-Z][\w.\s]*</.test(text) || /\.\s*self$/.test(text)) return null;
  for (let last = at + 1; last < passed.length; last++) {
    const { label, value: part } = passed[last]!;
    if (label || !part || part.endIndex - first.startIndex > MAX_METATYPE) return null;
    text += `,${part.text}`;
    if (/>\s*\.\s*self$/.test(text)) return { kind: metatypeKey(text.replace(/\s*\.\s*self$/, "")), last };
  }
  return null;
}

/** One argument's kind, or `?`. A call's result and an operator say nothing here. */
export function argKind(value: TSNode | undefined): string {
  if (!value) return "?";
  const literal = LITERALS[value.type];
  if (literal) return literal;
  switch (value.type) {
    case "simple_identifier": return /^[a-z_]\w*$/.test(value.text) ? `@${value.text}` : "?";
    case "prefix_expression": {
      const operand = value.namedChild(value.namedChildCount - 1);
      const sign = value.child(0)?.text;
      if (sign === "!") return "boolean";
      if (sign === "&") return operand?.type === "simple_identifier" ? argKind(operand) : "?";
      return (sign === "-" || sign === "+") && operand && /^(?:integer|real)_literal$/.test(operand.type) ? LITERALS[operand.type]! : "?";
    }
    case "postfix_expression": return value.child(1)?.type === "bang" && /^(?:simple_identifier|navigation_expression)$/.test(value.namedChild(0)?.type ?? "") ? argKind(value.namedChild(0)!) : "?";
    case "navigation_expression": return metatypeArgument(value) ?? memberChain(value);
    case "comparison_expression": return metatypeArgument(value) ?? "?";
    // `day - 1`: a value and a number written out give the value's own type (`Int`, a `Date` moved by seconds).
    case "additive_expression":
    case "multiplicative_expression": {
      const sides = [value.namedChild(0), value.namedChild(value.namedChildCount - 1)];
      const valued = sides.filter((s) => !/^(?:integer|real)_literal$/.test(s?.type ?? ""));
      return valued.length === 1 && /^(?:simple_identifier|navigation_expression)$/.test(valued[0]?.type ?? "") ? argKind(valued[0]!) : "?";
    }
    case "lambda_literal": return closureKind(value);
    case "as_expression": {
      const type = value.namedChild(value.namedChildCount - 1);
      return type?.type === "user_type" ? typeKind(type.text) : "?";
    }
    case "call_expression": {
      const callee = value.namedChild(0);
      // `Seats[0]` is no construction.
      const called = value.namedChild(1)?.namedChild(0);
      return callee?.type === "simple_identifier" && !(called?.type === "value_arguments" && called.child(0)?.type === "[") ? typeKind(callee.text) : "?";
    }
    default: return "?";
  }
}

/** What binds the names of a function's body. */
export interface NameScope {
  params: Set<string>;
  /** `stated`: only by locals the plugin states with a type or the call that gives it (`let club: Club`, `let club = find(id)`). */
  bound: Map<string, "stated" | "opaque">;
  /** The function this one is declared in, whose names its body sees too. */
  outer: NameScope | null;
}

/** The scope of a function's (or an accessor's) body. */
export function nameScope(node: TSNode, outer: NameScope | null): NameScope {
  const params = new Set<string>();
  for (const c of namedChildren(node)) if (c.type === "parameter") params.add(namedChildren(c).filter((p) => p.type === "simple_identifier").at(-1)?.text ?? "");
  return { params, bound: new Map(), outer };
}

/** Record what `node` binds in the scope it stands in. Asked of every node of a body: it looks at the type first. */
export function recordBindings(node: TSNode, scope: NameScope): void {
  const opaque = (name: string | undefined): void => {
    if (name) scope.bound.set(name, "opaque");
  };
  switch (node.type) {
    case "lambda_parameter":
      opaque(namedChildren(node).filter((c) => c.type === "simple_identifier").at(-1)?.text);
      return;
    case "capture_list_item": {
      const name = namedChildren(node).find((c) => c.type === "simple_identifier")?.text;
      const value = namedChildren(node).at(-1);
      if (value && value.type !== "simple_identifier") opaque(name);
      return;
    }
    case "property_declaration": {
      const parts = namedChildren(node);
      parts.forEach((part, i) => {
        if (part.type !== "pattern") return;
        const name = part.namedChildCount === 1 ? part.namedChild(0)! : null;
        const next = parts[i + 1];
        if (name?.type === "simple_identifier" && (next?.type === "type_annotation" || (next?.type === "call_expression" && next.namedChild(1)?.namedChild(0)?.child(0)?.type === "("))) {
          if (!scope.bound.has(name.text)) scope.bound.set(name.text, "stated");
        } else for (const leaf of leaves(part)) opaque(leaf);
      });
      return;
    }
    case "pattern":
      // A property's own is read with its declaration.
      if (node.parent?.type !== "property_declaration" && node.parent?.type !== "pattern") for (const leaf of leaves(node)) opaque(leaf);
      return;
    case "if_statement":
    case "guard_statement":
    case "while_statement": {
      for (let i = 0; i + 1 < node.childCount; i++) {
        if (node.child(i)!.type !== "value_binding_pattern") continue;
        const name = node.child(i + 1)!;
        if (name.type !== "simple_identifier") continue;
        // `if let club`, `if let club = self.club` read the value of that name.
        const same = node.child(i + 2)?.type !== "=" || node.child(i + 3)?.text === name.text;
        if (!same) opaque(name.text);
      }
      return;
    }
    default:
  }
}

/** The names a pattern holds, an enum case's among them. */
function leaves(pattern: TSNode): string[] {
  return namedChildren(pattern).flatMap((c) => (c.type === "simple_identifier" ? [c.text] : c.type === "pattern" ? leaves(c) : []));
}

/** Whether something other than what the function states (its parameters, stated locals, its type's fields) may bind `name`. */
function mayBeAnother(name: string, scope: NameScope): boolean {
  const own = scope.bound.get(name);
  if (own) return own === "opaque" || scope.params.has(name);
  if (scope.params.has(name)) return false;
  for (let at = scope.outer; at; at = at.outer) if (at.params.has(name) || at.bound.has(name)) return true;
  return false;
}

/** Whether the function, or one around it, binds `name` anywhere in what the walk has read of it. */
export function bindsSomewhere(name: string, scope: NameScope): boolean {
  for (let at: NameScope | null = scope; at; at = at.outer) if (at.params.has(name) || at.bound.has(name)) return true;
  return false;
}

/** Once the whole body is read: the kind of a name another binding may hold is unknown, and a call that says nothing of its arguments states none. */
export function settleArgKinds(calls: readonly PatternCallName[], scope: NameScope): void {
  for (const { args } of calls) {
    if (!args?.argKinds) continue;
    args.argKinds = args.argKinds.map((k) => {
      const name = /^[@.](\w+)/.exec(k)?.[1];
      return name && name !== "self" && mayBeAnother(name, scope) ? "?" : k;
    });
    if (args.argKinds.every((k) => k === "?")) delete args.argKinds;
  }
}
