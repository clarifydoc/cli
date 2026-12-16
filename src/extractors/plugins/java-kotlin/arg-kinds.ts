import type { Node } from "web-tree-sitter";
import { splitTopLevel } from "../../shared/split-top-level.js";
import { declaratorDimensions } from "./declarator-dimensions.js";

/**
 * What each argument of a Java or Kotlin call is, as its own expression says
 * (`CallInfo.argKinds`), and how a declared type folds to the key the
 * overload chooser compares it with (`calls.overloadTypeKey`). Cheap: one look
 * at each argument's node type, never a walk of the method.
 */

/** Primitive and boxed spellings of both languages → the chooser's keys. */
const VALUE_KEYS: Readonly<Record<string, string>> = {
  int: "int", Integer: "int", Int: "int",
  long: "long", Long: "long",
  short: "short", Short: "short",
  byte: "byte", Byte: "byte",
  float: "float", Float: "float",
  double: "double", Double: "double",
  char: "char", Character: "char", Char: "char",
  boolean: "boolean", Boolean: "boolean",
  String: "string",
  Object: "object", Any: "object",
};

/** The keys that are one value type each (the top type is none). */
const VALUE_KEY_NAMES: ReadonlySet<string> = new Set(Object.values(VALUE_KEYS).filter((k) => k !== "object"));

/**
 * The JDK's functional interfaces by result: `Runnable` and the consumers
 * return nothing, suppliers, functions, predicates and operators a value —
 * what tells `asSystem(Runnable)` from `asSystem(Supplier<T>)` for a lambda.
 */
function jdkFunctionalKey(name: string): string | null {
  if (name === "Runnable") return "->0:void";
  if (name === "Callable" || /^(?:Boolean|Int|Long|Double)?Supplier$/.test(name)) return "->0:value";
  if (/^(?:Int|Long|Double)?Consumer$/.test(name)) return "->1:void";
  if (/^(?:Bi|Obj(?:Int|Long|Double))Consumer$/.test(name)) return "->2:void";
  if (/^(?:Int|Long|Double)?(?:Predicate|UnaryOperator)$/.test(name)) return "->1:value";
  if (/^(?:Bi(?:Predicate)?|(?:Int|Long|Double)?BinaryOperator)$/.test(name)) return "->2:value";
  if (/^(?:(?:Int|Long|Double)|To(?:Int|Long|Double)|(?:Int|Long|Double)To(?:Int|Long|Double))?Function$/.test(name)) return "->1:value";
  if (/^(?:Bi|To(?:Int|Long|Double)Bi)Function$/.test(name)) return "->2:value";
  return null;
}

/** The simple name of a type as written: annotations, a package, type arguments and nullability dropped; an array keeps its `[]`. */
function simpleType(type: string): string {
  const t = type.replace(/@[\w.]+(?:\([^)]*\))?\s*/g, "").replace(/\s+/g, "").replace(/\?$/, "");
  const array = /(\[\])+$/.exec(t)?.[0] ?? "";
  const base = t.replace(/<.*$/s, "").replace(/(\[\])+$/, "").replace(/\.\.\.$/, "");
  return base.split(".").pop()! + array;
}

/** `Integer` → `int`, `java.lang.String` → `string`, `Supplier<T>` → `->0:value`, `Club<X>` → `Club`. */
export function javaOverloadTypeKey(type: string): string {
  if (/^->/.test(type)) return type;
  const name = simpleType(type);
  return VALUE_KEYS[name] ?? jdkFunctionalKey(name) ?? name;
}

/** What the JDK's `String`, boxed numbers, `Character` and `Boolean` are assignable to, besides `Object` (which the chooser reads as the top type). */
const NUMERIC_KEYS: ReadonlySet<string> = new Set(["int", "long", "short", "byte", "float", "double"]);
const STRING_SUPERTYPES: readonly string[] = ["CharSequence", "Comparable", "Serializable", "Constable", "ConstantDesc"];
const NUMBER_SUPERTYPES: readonly string[] = ["Number", "Comparable", "Serializable", "Constable", "ConstantDesc"];
const CHARACTER_SUPERTYPES: readonly string[] = ["Comparable", "Serializable", "Constable"];

/**
 * The library types a value key (`string`, a primitive or its box) may be passed as, for `calls.valueSupertypes`: a `String`
 * argument is never a `Throwable`, an `int` never a `CharSequence`. Undefined for any other key.
 */
export function javaValueSupertypes(key: string): readonly string[] | undefined {
  if (key === "string") return STRING_SUPERTYPES;
  if (key === "char" || key === "boolean") return CHARACTER_SUPERTYPES;
  return NUMERIC_KEYS.has(key) ? NUMBER_SUPERTYPES : undefined;
}

/** Java's keys, plus Kotlin's function types: `() -> Unit` → `->0:void`, `suspend (Club) -> Int` → `->1:value`. */
export function kotlinOverloadTypeKey(type: string): string {
  if (/^->/.test(type)) return type;
  const fnType = /^\(?\s*(?:suspend\s+)?(?:[\w.<>?]+\.)?\(([^()]*)\)\s*->\s*(.+?)\)?\??$/s.exec(type.trim());
  if (fnType) {
    const params = fnType[1]!.trim() ? splitTopLevel(fnType[1]!, { brackets: "()[]<>", quotes: "" }).length : 0;
    return `->${params}:${fnType[2]!.trim() === "Unit" ? "void" : "value"}`;
  }
  if (simpleType(type) === "Unit") return "?";
  return javaOverloadTypeKey(type);
}

/** The keys an `Int` may be passed as: the same type, and what an integer literal adapts to (the kinds do not tell a literal from a variable). */
const KOTLIN_INT_TARGETS: ReadonlySet<string> = new Set(["int", "long", "short", "byte"]);

/**
 * Kotlin's own say on an argument (`calls.refusesArgument`): `null` goes only where the type is written nullable, and no
 * number widens (a `Long` is never an `Int`'s `Double`), only an integer literal adapts. Undefined for anything else.
 */
export function kotlinRefusesArgument(kind: string, paramType: string): boolean | undefined {
  if (kind === "null") return !/\?\s*$/.test(paramType);
  const want = kotlinOverloadTypeKey(paramType);
  if (!VALUE_KEY_NAMES.has(kind) || !VALUE_KEY_NAMES.has(want)) return undefined;
  return kind === "int" ? !KOTLIN_INT_TARGETS.has(want) : kind !== want;
}

/** A Java numeric literal's key: `1L` → long, `2f` → float, `2.0` → double. */
function javaNumberKey(node: Node): string {
  const text = node.text;
  if (node.type === "decimal_floating_point_literal" || node.type === "hex_floating_point_literal") return /[fF]$/.test(text) ? "float" : "double";
  return /[lL]$/.test(text) ? "long" : "int";
}

/** Whether a statement-shaped expression body could be a `void` lambda's (`() -> save(x)`) as well as a value one. */
const JAVA_STATEMENT_EXPRESSIONS = new Set([
  "method_invocation", "object_creation_expression", "assignment_expression", "update_expression",
]);

/** Whether a lambda's block returns a value (`return x;`), not looking into nested lambdas or classes. */
function blockReturnsValue(block: Node, lambdaType: string, classBody: string): boolean {
  for (const c of block.namedChildren) {
    if (c.type === "return_statement" || c.type === "jump_expression") {
      if (c.namedChildren.some((x) => x.type !== "line_comment" && x.type !== "block_comment")) return true;
      continue;
    }
    if (c.type === lambdaType || c.type === classBody) continue;
    if (blockReturnsValue(c, lambdaType, classBody)) return true;
  }
  return false;
}

/** `.cs.getTime(12)`: a chain ending in a getter called with plain arguments, the type its name ends with captured. */
const GETTER_RESULT = /^\.(?:[\w$]+\.)+get([A-Z]\w*)\([^()]*\)$/;
/** `.Time.valueOf("")`, `.Club.of(1)`: a static factory of a capitalized class, the class captured. */
const FACTORY_RESULT = /^\.([A-Z]\w*)\.(?:valueOf|of|from|parse[A-Z]?\w*)\([^()]*\)$/;

/**
 * The type a chain argument names by the JavaBeans and factory conventions (`calls.resultTypeHint`): a getter named for
 * its type (`cs.getTime(12)` → `Time`, `rs.getBlob(1)` → `Blob`) or a class's static factory (`Time.valueOf("…")`).
 */
export function javaResultTypeHint(kind: string): string | null {
  return GETTER_RESULT.exec(kind)?.[1] ?? FACTORY_RESULT.exec(kind)?.[1] ?? null;
}

/** The longest chain argument stated as text: longer is no plain chain, and its text is never read. */
const MAX_CHAIN_TEXT = 160;

/**
 * An argument written as a member access or a call chain (`club.name`, `club.count()`, `q.build().goals()`, a bare
 * `minutes()`, `Player.of("Rovers")`), as `.` and its text, literals emptied (`.Player.of("")`): the linker types it by
 * the field's or the method's declared result. Null where the chain starts from no name (`new Club().name()`, a literal, `super`), holds a lambda, a block
 * or written type arguments, or is too long to be one.
 */
function javaChainKind(node: Node): string | null {
  if (node.endIndex - node.startIndex > MAX_CHAIN_TEXT) return null;
  let at: Node | null = node;
  while (at && (at.type === "field_access" || at.type === "method_invocation")) {
    if (at.type === "method_invocation" && at.childForFieldName("type_arguments")) return null;
    const object: Node | null = at.childForFieldName("object");
    // A bare call (`minutes()`) heads the chain itself.
    if (!object && at.type === "method_invocation") break;
    at = object;
  }
  if (!at || (at.type !== "identifier" && at.type !== "this" && at.type !== "method_invocation")) return null;
  // A string or a character literal keeps its quotes and loses its text: what it says types nothing, never reaches the
  // output, and a `.` or a `(` inside it is no part of the chain. One pass reads both from the left, so a `"` inside a
  // character literal (`'"'`) opens no string.
  const text = node.text.replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g, (m) => m[0] + m[0]);
  if (/->|[{}]/.test(text)) return null;
  // The text is short (`MAX_CHAIN_TEXT`): line breaks and the blanks around a `.` go, as a chain is written on one line.
  return `.${text.replace(/\s*\.\s*/g, ".").replace(/\s+/g, " ")}`;
}

/** Java's numeric keys, narrowest first: binary numeric promotion takes the wider of two, `int` at least. */
const PROMOTION_ORDER: readonly string[] = ["int", "long", "float", "double"];

/**
 * What a Java arithmetic expression is (`a * 2`, `n - 1`, `count << 2`): the promoted type of its operands where both are
 * known numbers (`int` at least, JLS 5.6.2), else `0` (`NUMERIC_KIND` in core: a number of a width the expression does not
 * state, never a reference or a `boolean`).
 */
function javaArithmeticKind(left: string, right: string, shift: boolean): string {
  const rank = (k: string): number => (k === "byte" || k === "short" || k === "char" ? 0 : PROMOTION_ORDER.indexOf(k));
  // A shift is its left operand's promoted type.
  const l = rank(left);
  const r = shift ? 0 : rank(right);
  return l >= 0 && r >= 0 ? PROMOTION_ORDER[Math.max(l, r)]! : "0";
}

/** Declarations whose body a bare `this` inside belongs to (a lambda's `this` is its class's, so a lambda is passed through). */
const THIS_OWNERS: ReadonlySet<string> = new Set(["class_declaration", "enum_declaration", "record_declaration", "interface_declaration"]);

/** `+Name` where `name` keys as itself (a capitalized class name no value or functional key stands for), else unknown. */
function instanceKind(name: string | undefined): string {
  return name && /^[A-Za-z_$][\w$]*$/.test(name) && javaOverloadTypeKey(name) === name ? `+${name}` : "?";
}

/**
 * A bare `this` as an argument: an instance of the class written around it, as the instance kind `+Name` (core types it
 * by the project's hierarchy, so `stop(this)` in a `Signal` takes `stop(Signal)`, never `stop(Flag)`; a class the project
 * does not declare stays unknown). Inside an anonymous class it is that class's base type; an enum constant's body is its enum's.
 */
function javaThisKind(node: Node): string {
  for (let at = node.parent; at; at = at.parent) {
    if (THIS_OWNERS.has(at.type)) return instanceKind(at.childForFieldName("name")?.text);
    if (at.type === "class_body" && at.parent?.type === "object_creation_expression") {
      const type = at.parent.childForFieldName("type")?.text;
      return type ? instanceKind(simpleType(type)) : "?";
    }
  }
  return "?";
}

/** One Java argument's kind (see `CallInfo.argKinds`). */
export function javaArgKind(node: Node): string {
  switch (node.type) {
    case "this":
      return javaThisKind(node);
    case "string_literal":
    case "text_block":
      return "string";
    case "decimal_integer_literal":
    case "hex_integer_literal":
    case "octal_integer_literal":
    case "binary_integer_literal":
    case "decimal_floating_point_literal":
    case "hex_floating_point_literal":
      return javaNumberKey(node);
    case "true":
    case "false":
      return "boolean";
    case "character_literal":
      return "char";
    case "null_literal":
      return "null";
    case "object_creation_expression": {
      // An anonymous class (`new Runnable() { … }`) is the interface it implements.
      const type = node.childForFieldName("type");
      return type ? javaOverloadTypeKey(type.text) : "?";
    }
    case "array_creation_expression": {
      const type = node.childForFieldName("type");
      return type ? `${simpleType(type.text)}[]` : "?";
    }
    case "class_literal":
      return "Class";
    case "cast_expression": {
      const type = node.childForFieldName("type");
      return type ? javaOverloadTypeKey(type.text) : "?";
    }
    case "identifier":
      return `@${node.text}`;
    case "field_access": {
      const object = node.childForFieldName("object");
      const field = node.childForFieldName("field")?.text ?? "";
      if (object?.type === "this") return `@${field}`;
      // `Club.this`: the enclosing instance of the class it names.
      if (node.childForFieldName("field")?.type === "this" && object) return instanceKind(object.text.split(".").pop());
      // `Statement.RETURN_GENERATED_KEYS`: a constant (UPPER_CASE) of a type written by name; its own type is unknown, but it is no array (kind `#Owner`, `CONSTANT_KIND` in core; the owner lets core keep a project-declared one unknown).
      if ((object?.type === "identifier" || object?.type === "field_access") && /^[A-Z][A-Z0-9_]*$/.test(field) && /^[A-Z]/.test(object.text.split(".").pop()!)) return `#${object.text.split(".").pop()}`;
      return javaChainKind(node) ?? "?";
    }
    case "method_invocation":
      return javaChainKind(node) ?? "?";
    case "parenthesized_expression": {
      const inner = node.namedChildren[0];
      return inner ? javaArgKind(inner) : "?";
    }
    case "unary_expression": {
      const operand = node.childForFieldName("operand");
      const op = node.childForFieldName("operator")?.text ?? node.child(0)?.text;
      if (op === "!") return "boolean";
      // `-x`, `+x`, `~x`: a number, its operand's promoted type where that is known.
      return javaArithmeticKind(operand ? javaArgKind(operand) : "?", "int", true);
    }
    case "binary_expression": {
      // `"a" + 1` is a string; a comparison or a logical operator a boolean.
      const op = node.childForFieldName("operator")?.text;
      if (op && /^(?:==|!=|<|>|<=|>=|&&|\|\|)$/.test(op)) return "boolean";
      const l = node.childForFieldName("left");
      const r = node.childForFieldName("right");
      const lk = l ? javaArgKind(l) : "?";
      const rk = r ? javaArgKind(r) : "?";
      if (op === "+") {
        if (lk === "string" || rk === "string") return "string";
        // Either side may be a string the expression does not show: a number only where both are known ones.
        const sum = javaArithmeticKind(lk, rk, false);
        return sum === "0" ? "?" : sum;
      }
      // `-`, `*`, `/`, `%` and the shifts only ever give a number.
      if (op && /^(?:[-*/%]|<<|>>>?)$/.test(op)) return javaArithmeticKind(lk, rk, op.length > 1);
      return "?";
    }
    case "instanceof_expression":
      return "boolean";
    case "lambda_expression": {
      const params = node.childForFieldName("parameters");
      const arity = !params ? 0 : params.type === "identifier" ? 1 : params.namedChildren.filter((c) => c.type !== "line_comment" && c.type !== "block_comment").length;
      const body = node.childForFieldName("body");
      if (!body) return `->${arity}`;
      if (body.type === "block") return `->${arity}:${blockReturnsValue(body, "lambda_expression", "class_body") ? "value" : "void"}`;
      return JAVA_STATEMENT_EXPRESSIONS.has(body.type) ? `->${arity}` : `->${arity}:value`;
    }
    default:
      return "?";
  }
}

/** Java: each argument's kind, or null when the call passes none or none is known. */
export function javaArgKinds(node: Node): string[] | null {
  const args = node.childForFieldName("arguments");
  if (!args || args.namedChildCount === 0) return null;
  const kinds = args.namedChildren
    .filter((c) => c.type !== "line_comment" && c.type !== "block_comment")
    .map(javaArgKind);
  return kinds.some((k) => k !== "?") ? kinds : null;
}

/** One Kotlin argument expression's kind. */
export function kotlinArgKind(node: Node): string {
  switch (node.type) {
    case "string_literal":
    case "line_string_literal":
    case "multi_line_string_literal":
      return "string";
    case "integer_literal":
    case "hex_literal":
    case "bin_literal":
      return "int";
    case "long_literal":
      return "long";
    case "real_literal":
      return /[fF]$/.test(node.text) ? "float" : "double";
    case "boolean_literal":
      return "boolean";
    case "character_literal":
      return "char";
    case "null":
      return "null";
    case "simple_identifier":
      return `@${node.text}`;
    case "parenthesized_expression": {
      const inner = node.namedChildren[0];
      return inner ? kotlinArgKind(inner) : "?";
    }
    case "as_expression": {
      const type = node.namedChildren[node.namedChildCount - 1];
      return type ? kotlinOverloadTypeKey(type.text) : "?";
    }
    case "navigation_expression": {
      // `this.y` is the field; `Club::class` reads as a callable reference.
      const [head, suffix] = node.namedChildren;
      if (head?.type === "this_expression" && suffix) return `@${suffix.text.replace(/^\./, "")}`;
      return "?";
    }
    case "call_expression": {
      // `ByteArray(2)`, `Club(name)`: a capitalized plain callee is a construction.
      const callee = node.child(0);
      return callee?.type === "simple_identifier" && /^[A-Z]/.test(callee.text) ? kotlinOverloadTypeKey(callee.text) : "?";
    }
    case "annotated_lambda":
    case "lambda_literal": {
      const lambda = node.type === "lambda_literal" ? node : node.namedChildren.find((c) => c.type === "lambda_literal");
      const params = lambda?.namedChildren.find((c) => c.type === "lambda_parameters");
      // Without parameters a lambda takes none or one (`it`); its last expression is its value, so its result is open.
      return params ? `->${params.namedChildren.length}` : "->";
    }
    default:
      return "?";
  }
}

/**
 * Kotlin: each argument's kind, a trailing lambda last, or null when the call
 * passes none, none is known, or an argument is named (named arguments may
 * come in any order) or spread.
 */
export function kotlinArgKinds(node: Node): string[] | null {
  // `save(o) { … }` parses as a call of the call `save(o)`: the inner node reads both suffixes.
  if (node.child(0)?.type === "call_expression") return null;
  const suffixes = node.children.filter((c) => c.type === "call_suffix");
  const outer = node.parent?.type === "call_expression" && node.parent.child(0)?.id === node.id ? node.parent : null;
  for (const c of outer?.children ?? []) if (c.type === "call_suffix") suffixes.push(c);
  const kinds: string[] = [];
  for (const part of suffixes.flatMap((s) => s.children)) {
    if (part.type === "annotated_lambda") kinds.push(kotlinArgKind(part));
    else if (part.type === "value_arguments") {
      for (const arg of part.namedChildren) {
        if (arg.type !== "value_argument") continue;
        if (arg.children.some((c) => c.type === "=") || arg.text.trimStart().startsWith("*")) return null;
        const expr = arg.namedChildren[arg.namedChildCount - 1];
        kinds.push(expr ? kotlinArgKind(expr) : arg.text.trim() === "null" ? "null" : "?");
      }
    }
  }
  return kinds.some((k) => k !== "?") ? kinds : null;
}

/**
 * Type the variable arguments (`@name`) of a method's calls by what the method
 * itself declares — its parameters, its locals with a stated type or a
 * self-typed initializer (`String s = …`, `val n = 1L`, `var c = new Club()`) —
 * which, unlike `localTypes`, keeps primitives and strings. A lambda's untyped
 * parameter is unknown (`?`), so a field of that name never stands in for it.
 * What stays `@name` is left to the linker (fields, inherited state).
 */
export function typeVariableArgs(
  calls: readonly import("../../../types/analysis.js").CallInfo[],
  params: readonly import("../../../types/analysis.js").ParamInfo[],
  body: Node | null,
  language: "java" | "kotlin",
): void {
  if (!body || !calls.some((c) => c.argKinds?.some((k) => k.startsWith("@")))) return;
  const typeKey = language === "java" ? javaOverloadTypeKey : kotlinOverloadTypeKey;
  const argKind = language === "java" ? javaArgKind : kotlinArgKind;
  const known = new Map<string, string>();
  for (const p of params) if (!p.isReceiver) known.set(p.name, p.type ? typeKey(p.type) : "?");
  // Kotlin: a name declared again (a lambda's parameter, a `val` of another block) is another variable inside its own scope.
  const again = new Map<string, Array<{ key: string; at: Node; scope: Node }>>();
  const declare = (name: string | undefined, type: string | undefined | null, init?: Node | null, at?: Node): void => {
    if (!name || (known.has(name) && !at)) return;
    const k = type && type !== "var" ? typeKey(type) : init ? argKind(init) : "?";
    const key = k.startsWith("@") ? "?" : k;
    if (!known.has(name)) known.set(name, key);
    if (at) (again.get(name) ?? again.set(name, []).get(name)!).push({ key, at, scope: kotlinScopeOf(at, body) });
  };
  const keyAt = (name: string, call: { line: number; column?: number }): string | undefined => {
    // The innermost scope around the call that declares the name before it: the last one entered, its last declaration.
    let found: { key: string; scope: Node } | undefined;
    for (const d of again.get(name) ?? []) {
      if (call.column === undefined || !precedes(d.at.startPosition, call) || !precedes(d.scope.startPosition, call) || precedes(d.scope.endPosition, call)) continue;
      if (!found || d.scope.startIndex >= found.scope.startIndex) found = d;
    }
    if (found) return found.key;
    const param = params.find((p) => p.name === name && !p.isReceiver);
    return param?.type ? typeKey(param.type) : known.get(name);
  };
  const visit = (n: Node): void => {
    switch (n.type) {
      case "local_variable_declaration": {
        const type = n.childForFieldName("type")?.text;
        for (const c of n.namedChildren) if (c.type === "variable_declarator") declare(c.childForFieldName("name")?.text, type && language === "java" ? `${type}${declaratorDimensions(c)}` : type, c.childForFieldName("value"));
        break;
      }
      case "enhanced_for_statement":
        declare(n.childForFieldName("name")?.text, n.childForFieldName("type")?.text);
        break;
      case "catch_formal_parameter":
        declare(n.childForFieldName("name")?.text, n.namedChildren.find((c) => c.type === "catch_type")?.text);
        break;
      case "lambda_expression": {
        const ps = n.childForFieldName("parameters");
        if (ps?.type === "identifier") declare(ps.text, null);
        else for (const p of ps?.namedChildren ?? []) {
          if (p.type === "identifier") declare(p.text, null);
          else if (p.type === "formal_parameter") declare(p.childForFieldName("name")?.text, p.childForFieldName("type")?.text);
        }
        break;
      }
      case "property_declaration": {
        const decl = n.namedChildren.find((c) => c.type === "variable_declaration");
        const name = decl?.namedChildren.find((c) => c.type === "simple_identifier")?.text;
        const type = decl?.namedChildren.find((c) => c.type !== "simple_identifier")?.text;
        const eq = n.children.findIndex((c) => c.type === "=");
        declare(name, type, eq >= 0 ? n.children[eq + 1] : null, language === "kotlin" ? n : undefined);
        break;
      }
      case "lambda_parameters":
        for (const p of n.namedChildren) {
          const name = p.namedChildren.find((c) => c.type === "simple_identifier")?.text;
          const type = p.namedChildren.find((c) => c.type !== "simple_identifier")?.text;
          declare(name, type, null, p);
        }
        break;
      case "for_statement":
        if (language === "kotlin") {
          const decl = n.namedChildren.find((c) => c.type === "variable_declaration");
          declare(decl?.namedChildren.find((c) => c.type === "simple_identifier")?.text, decl?.namedChildren.find((c) => c.type !== "simple_identifier")?.text, null, decl);
        }
        break;
    }
    for (const c of n.namedChildren) visit(c);
  };
  visit(body);
  for (const c of calls) {
    if (!c.argKinds?.some((k) => k.startsWith("@"))) continue;
    c.argKinds = c.argKinds.map((k) => (k.startsWith("@") ? keyAt(k.slice(1), c) ?? k : k));
  }
}

/** Whether a tree position lies at or before a call (`line` 1-based). */
function precedes(at: { row: number; column: number }, call: { line: number; column?: number }): boolean {
  return at.row + 1 < call.line || (at.row + 1 === call.line && at.column <= (call.column ?? 0));
}

/** The Kotlin nodes a declaration inside is visible in. */
const KOTLIN_SCOPES: ReadonlySet<string> = new Set(["lambda_literal", "for_statement", "control_structure_body", "function_body", "when_entry", "try_expression", "catch_block", "finally_block", "anonymous_function"]);

/** The nearest scope around a Kotlin declaration, the method's body at the latest. */
function kotlinScopeOf(decl: Node, body: Node): Node {
  let at = decl.parent;
  while (at && at.id !== body.id && !KOTLIN_SCOPES.has(at.type)) at = at.parent;
  return at ?? body;
}
