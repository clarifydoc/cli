import type { TSNode } from "../../../parsers/parser-manager.js";
import type { PatternCallName } from "../shared/antlr-calls.js";
import { splitTopLevel } from "../../shared/split-top-level.js";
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

/** The position of `text`'s first `->` outside every bracket, or -1. */
function arrowAt(text: string): number {
  let depth = 0;
  for (let i = 0; i < text.length - 1; i++) {
    const ch = text[i]!;
    if (ch === "-" && text[i + 1] === ">") {
      if (depth === 0) return i;
      i++;
    } else if ("([<".includes(ch)) depth++;
    else if (")]>".includes(ch)) depth--;
  }
  return -1;
}

/**
 * `String?` → `string`, `[Club]` → `Club[]`, `any League.Scoring` → `Scoring`, `@escaping (Club, Int) -> Void` → `->2`, a
 * dictionary → `Dictionary`, an `@autoclosure () -> Bool` → `boolean`; `?` for a tuple, a composition (`A & B`), `Self`.
 */
export function swiftOverloadTypeKey(type: string): string {
  let t = type.trim();
  if (t.startsWith("->")) return t;
  let evaluated = false;
  for (let prefix = TYPE_PREFIX.exec(t); prefix; prefix = TYPE_PREFIX.exec(t)) {
    if (prefix[0].startsWith("@autoclosure")) evaluated = true;
    t = t.slice(prefix[0].length);
  }
  const arrow = arrowAt(t);
  if (arrow >= 0) {
    if (evaluated) return swiftOverloadTypeKey(t.slice(arrow + 2));
    const params = t.slice(0, arrow).replace(/\)[^)]*$/, "").replace(/^\s*\(/, "").trim();
    return `->${splitTopLevel(params, { brackets: "()[]<>", quotes: "" }).length}`;
  }
  t = t.replace(/\.\.\.$/, "");
  while (/[?!\s]$/.test(t)) t = t.slice(0, -1);
  if (t.startsWith("(") && t.endsWith(")")) {
    const inner = t.slice(1, -1).trim();
    return inner && splitTopLevel(inner, { brackets: "()[]<>", quotes: "" }).length === 1 ? swiftOverloadTypeKey(inner) : "?";
  }
  if (!t || t === "Self" || t.includes("&")) return "?";
  if (/\.(?:Type|Protocol)$/.test(t)) return t.replace(/\s+/g, "");
  if (t.startsWith("[") && t.endsWith("]")) {
    const inner = t.slice(1, -1);
    return splitTopLevel(inner, { sep: ":", brackets: "()[]<>", quotes: "" }).length > 1 ? "Dictionary" : `${swiftOverloadTypeKey(inner)}[]`;
  }
  const wrapped = /^(?:Swift\.)?(Array|Optional)\s*<(.*)>$/s.exec(t);
  if (wrapped) return wrapped[1] === "Array" ? `${swiftOverloadTypeKey(wrapped[2]!)}[]` : swiftOverloadTypeKey(wrapped[2]!);
  const name = t.replace(/<.*$/s, "").split(".").pop()!.trim();
  return Object.hasOwn(VALUE_KEYS, name) ? VALUE_KEYS[name]! : name || "?";
}

/** `calls.refusesArgument`: `nil` fills an optional, whatever its value type; the rest is left to what core knows. */
export const swiftRefusesArgument = (kind: string, paramType: string): boolean | undefined =>
  kind === "null" && (/[?!]$/.test(paramType.trim()) || /^(?:Swift\.)?Optional\s*</.test(paramType.trim())) ? false : undefined;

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

/** One argument's kind, or `?`. A member read, a call's result, an operator and a closure say nothing here. */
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
    case "postfix_expression": return value.child(1)?.type === "bang" && value.namedChild(0)?.type === "simple_identifier" ? argKind(value.namedChild(0)!) : "?";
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

/** Once the whole body is read: the kind of a name another binding may hold is unknown, and a call that says nothing of its arguments states none. */
export function settleArgKinds(calls: readonly PatternCallName[], scope: NameScope): void {
  for (const { args } of calls) {
    if (!args?.argKinds) continue;
    args.argKinds = args.argKinds.map((k) => (k.startsWith("@") && mayBeAnother(k.slice(1), scope) ? "?" : k));
    if (args.argKinds.every((k) => k === "?")) delete args.argKinds;
  }
}
