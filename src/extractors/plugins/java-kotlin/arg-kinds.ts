import type { Node } from "web-tree-sitter";
import type { CallInfo, ParamInfo } from "../../../types/analysis.js";
import { splitTopLevel } from "../../shared/split-top-level.js";
import { declaratorDimensions } from "./declarator-dimensions.js";
import { shortCodeText } from "../../shared/node-helpers.js";
import { boundedType } from "../shared/type-parameter-bounds.js";
import type { ElementFacts, TypeTest } from "./element-types.js";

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

/** Java's boxes, by simple name. */
const JAVA_BOXES: ReadonlySet<string> = new Set(["Integer", "Long", "Short", "Byte", "Float", "Double", "Character", "Boolean"]);

/** Whether a Java type is a primitive or the box of one (`calls.valueForm`); undefined for any other type. */
export function javaValueForm(type: string): "primitive" | "boxed" | undefined {
  const name = simpleType(type);
  return JAVA_PRIMITIVES.has(name) ? "primitive" : JAVA_BOXES.has(name) ? "boxed" : undefined;
}

/** The kind of a Java argument of a declared type: its key, a box by its own name (`Integer`), which `calls.valueForm` tells from the primitive. */
function javaArgumentKey(type: string): string {
  return javaValueForm(type) === "boxed" ? simpleType(type) : javaOverloadTypeKey(type);
}

/** What the JDK's `String`, boxed numbers, `Character` and `Boolean` are assignable to, besides `Object` (which the chooser reads as the top type). */
const NUMERIC_KEYS: ReadonlySet<string> = new Set(["int", "long", "short", "byte", "float", "double"]);
const STRING_SUPERTYPES: readonly string[] = ["CharSequence", "Comparable", "Serializable", "Constable", "ConstantDesc"];
const NUMBER_SUPERTYPES: readonly string[] = ["Number", "Comparable", "Serializable", "Constable", "ConstantDesc"];
const CHARACTER_SUPERTYPES: readonly string[] = ["Comparable", "Serializable", "Constable"];
const ARRAY_SUPERTYPES: readonly string[] = ["Cloneable", "Serializable"];

/**
 * The library types a value key (`string`, a primitive or its box) may be passed as, for `calls.valueSupertypes`: a `String`
 * argument is never a `Throwable`, an `int` never a `CharSequence`. `[]` asks for any array: never a `Date` nor a `List`.
 * Undefined for any other key.
 */
export function javaValueSupertypes(key: string): readonly string[] | undefined {
  if (key === "[]") return ARRAY_SUPERTYPES;
  if (key === "string") return STRING_SUPERTYPES;
  if (key === "char" || key === "boolean") return CHARACTER_SUPERTYPES;
  return NUMERIC_KEYS.has(key) ? NUMBER_SUPERTYPES : undefined;
}

/**
 * Java's own say on `null` (`calls.refusesArgument`): a primitive parameter refuses it, a box (`Integer`), a `String` or any
 * other class takes it, though a box folds to its primitive's key. Undefined for any other argument.
 */
export function javaRefusesArgument(kind: string, paramType: string): boolean | undefined {
  if (kind !== "null") return undefined;
  return JAVA_PRIMITIVES.has(simpleType(paramType));
}
const JAVA_PRIMITIVES: ReadonlySet<string> = new Set(["int", "long", "short", "byte", "float", "double", "char", "boolean"]);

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

/** The longest chain argument stated as text, comments aside: longer is no plain chain. */
const MAX_CHAIN_TEXT = 160;

/**
 * An argument written as a member access or a call chain (`club.name`, `club.count()`, `q.build().goals()`, a bare
 * `minutes()`, `Player.of("Rovers")`), as `.` and its text, literals emptied (`.Player.of("")`): the linker types it by
 * the field's or the method's declared result. Null where the chain starts from no name (`new Club().name()`, a literal, `super`), holds a lambda, a block
 * or written type arguments, or is too long to be one.
 */
function javaChainKind(node: Node): string | null {
  let at: Node | null = node;
  while (at && (at.type === "field_access" || at.type === "method_invocation")) {
    if (at.type === "method_invocation" && at.childForFieldName("type_arguments")) return null;
    const object: Node | null = at.childForFieldName("object");
    // A bare call (`minutes()`) heads the chain itself.
    if (!object && at.type === "method_invocation") break;
    at = object;
  }
  if (!at || (at.type !== "identifier" && at.type !== "this" && at.type !== "method_invocation")) return null;
  const code = shortCodeText(node, MAX_CHAIN_TEXT);
  if (code === null) return null;
  // A string or a character literal keeps its quotes and loses its text: what it says types nothing, never reaches the
  // output, and a `.` or a `(` inside it is no part of the chain. One pass reads both from the left, so a `"` inside a
  // character literal (`'"'`) opens no string.
  const text = code.replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g, (m) => m[0] + m[0]);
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
  // An operand is unboxed first.
  const rank = (kind: string): number => {
    const k = JAVA_BOXES.has(kind) ? VALUE_KEYS[kind]! : kind;
    return k === "byte" || k === "short" || k === "char" ? 0 : PROMOTION_ORDER.indexOf(k);
  };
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
      return type ? javaArgumentKey(type.text) : "?";
    }
    case "array_creation_expression": {
      const type = node.childForFieldName("type");
      return type ? `${simpleType(type.text)}[]` : "?";
    }
    case "class_literal":
      return "Class";
    case "cast_expression": {
      const type = node.childForFieldName("type");
      return type ? javaArgumentKey(type.text) : "?";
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

/** What the variable arguments (`@name`) of one method's calls are, by what the method declares; its body is read on first need. */
export interface VariableArguments {
  /** What sets `name` apart at this call from the same name elsewhere in the method; undefined where nothing does. */
  nearer(name: string, call: CallPlace): string | undefined;
  /** Write the kinds of the variable arguments on the calls. */
  type(calls: readonly CallInfo[]): void;
}

type CallPlace = { line: number; column?: number };

/**
 * Types the variable arguments (`@name`) of a method's calls by what the method
 * itself declares — its parameters, its locals with a stated type or a
 * self-typed initializer (`String s = …`, `val n = 1L`, `var c = new Club()`) —
 * which, unlike `localTypes`, keeps primitives and strings. A lambda's untyped
 * parameter is unknown (`?`), so a field of that name never stands in for it.
 * What stays `@name` is left to the linker (fields, inherited state). In Kotlin a name declared again is typed by the
 * declaration its call sees (`KotlinArgumentScopes`); where that one states no type the kind stays the outer variable's
 * and the argument is listed in `CallInfo.unsureArgs`. A name a lambda around the call binds is what `facts.argumentOf` says it
 * is there, whatever else the method names so: a type, or what the linker reads it off (`CallInfo.argFrom`). Where a Kotlin
 * type test holds (`if (p is Keeper) row(p)`), the variable is of the tested type too (`castKind`).
 */
export function variableArguments(
  params: readonly ParamInfo[],
  body: Node | null,
  language: "java" | "kotlin",
  facts?: Pick<ElementFacts, "argumentOf" | "testsOf"> | null,
  bounds?: ReadonlyMap<string, string | null>,
): VariableArguments {
  const typeKey = language === "java" ? javaArgumentKey : kotlinOverloadTypeKey;
  const argKind = language === "java" ? javaArgKind : kotlinArgKind;
  const known = new Map<string, string>();
  const keyOf = (type: string | undefined | null, init?: Node | null): string => {
    const stated = type && type !== "var" ? typeKey(type) : init ? argKind(init) : "?";
    return stated.startsWith("@") ? "?" : stated;
  };
  const declare = (name: string | undefined, type: string | undefined | null, init?: Node | null): void => {
    if (name && !known.has(name)) known.set(name, keyOf(type, init));
  };
  const scopes = language === "kotlin" ? new KotlinArgumentScopes() : null;
  const values = language === "java" ? new JavaValueScopes(keyOf) : null;
  for (const p of params) {
    if (p.isReceiver) continue;
    declare(p.name, p.type);
    if (body) values?.add(p.name, keyOf(p.type), body.startPosition, body.endPosition);
  }
  const visit = (n: Node): void => {
    scopes?.read(n);
    values?.read(n);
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
        declare(name, type, eq >= 0 ? n.children[eq + 1] : null);
        break;
      }
      case "lambda_parameters":
        for (const p of n.namedChildren) {
          const name = p.namedChildren.find((c) => c.type === "simple_identifier")?.text;
          const type = p.namedChildren.find((c) => c.type !== "simple_identifier")?.text;
          declare(name, type);
        }
        break;
      case "for_statement":
        if (language === "kotlin") {
          const decl = n.namedChildren.find((c) => c.type === "variable_declaration");
          declare(decl?.namedChildren.find((c) => c.type === "simple_identifier")?.text, decl?.namedChildren.find((c) => c.type !== "simple_identifier")?.text);
        }
        break;
    }
    for (const c of n.namedChildren) visit(c);
  };
  let isRead = false;
  const read = (): void => {
    if (isRead || !body) return;
    isRead = true;
    visit(body);
  };
  const nearer = (name: string, call: CallPlace): string | undefined => {
    read();
    return values?.seenAt(name, call) ?? castOf(name, call) ?? scopes?.declaredAt(name, call);
  };
  const isParam = (name: string): boolean => params.some((p) => p.name === name && !p.isReceiver);
  /** The kind of a variable of the function where a type test of it holds or may; undefined where none does. */
  const castOf = (name: string, call: CallPlace): string | undefined => {
    const tests = facts?.testsOf?.(name);
    if (!tests || !scopes || call.column === undefined) return undefined;
    const seen = scopes.declaration(name, { line: call.line, column: call.column });
    if (!seen && !isParam(name)) return undefined;
    const test = scopes.testAt(name, tests, seen, { line: call.line, column: call.column });
    if (!test) return undefined;
    const tested = test.written?.split("|").map((type) => typeKey(boundedType(type, bounds ?? new Map()) ?? type)) ?? ["?"];
    return castKind(seen ? seen.key : known.get(name) ?? "?", tested);
  };
  const typeArguments = (c: CallInfo): void => {
    read();
    const unsure: number[] = [];
    const from: NonNullable<CallInfo["argFrom"]> = [];
    c.argKinds = c.argKinds!.map((k, i) => {
      if (!k.startsWith("@")) return k;
      const name = k.slice(1);
      const again = scopes?.declaredAt(name, c);
      // In Kotlin a declaration inside the lambda is nearer than the lambda's own parameter.
      const bound = !scopes || again === LAMBDA_PARAMETER || (again === undefined && name === "it") ? facts?.argumentOf?.(name, c) : undefined;
      if (bound) {
        const { type, from: chain, ...rest } = bound;
        const stated = type && (boundedType(type, bounds ?? new Map()) ?? type);
        if (chain) from.push({ at: i, ...(stated ? { type: stated } : {}), from: chain, ...rest });
        return stated && !chain ? typeKey(stated) : "?";
      }
      const cast = castOf(name, c);
      if (cast) {
        if (!isParam(name) && scopes!.onReceiver(c)) unsure.push(i);
        return cast;
      }
      if (again && again !== "?" && again !== LAMBDA_PARAMETER) return again;
      const kind = values?.seenAt(name, c) ?? known.get(name) ?? k;
      // The name means a declaration of no stated type, one of a block the call is not in, or maybe a receiver's member.
      if (scopes && kind !== "?" && (again || (!isParam(name) && (known.has(name) || scopes.onReceiver(c))))) unsure.push(i);
      return kind;
    });
    if (unsure.length > 0) c.unsureArgs = unsure;
    if (from.length > 0) c.argFrom = from;
  };
  return {
    nearer,
    type: (calls) => {
      if (body) for (const c of calls) if (c.argKinds?.some((k) => k.startsWith("@"))) typeArguments(c);
    },
  };
}

/** One declaration of a Java name: its key, the places it is seen between, and the declaration seen where it begins. */
interface JavaDeclaration {
  key: string;
  from: number;
  to: number;
  outer?: JavaDeclaration;
}

/** A tree position as one number, in the order of the file. */
const placeOf = (at: Position): number => at.row * 2 ** 26 + at.column;

/**
 * Where a Java method body declares its names, for one declared a primitive or a box somewhere: `int x` and `Integer x` are
 * passed to different overloads, so the declaration a call sees decides, not the method's first. Every binder is read (a
 * local, a loop, `catch` or resource variable, a lambda's or a nested class's parameter and field, a pattern's variable);
 * where none is seen the name means a field.
 */
class JavaValueScopes {
  private readonly declared = new Map<string, JavaDeclaration[]>();
  /** The names a declaration of which is a primitive or a box. */
  private readonly ofValues = new Set<string>();
  private isSorted = false;

  constructor(private readonly keyOf: (type: string | undefined | null, init?: Node | null) => string) {}

  add(name: string | undefined, key: string, from: Position, to: Position): void {
    if (!name) return;
    if (javaValueForm(key)) this.ofValues.add(name);
    (this.declared.get(name) ?? this.declared.set(name, []).get(name)!).push({ key, from: placeOf(from), to: placeOf(to) });
  }

  /** Records what `n` declares. */
  read(n: Node): void {
    const type = n.childForFieldName("type")?.text;
    const name = n.childForFieldName("name")?.text;
    switch (n.type) {
      case "local_variable_declaration":
      case "field_declaration": {
        // A variable of a `case` group is seen in the groups after it, a field in its whole class.
        const block = n.parent?.type === "switch_block_statement_group" ? n.parent.parent : n.parent;
        if (!block) return;
        for (const c of n.namedChildren) {
          if (c.type !== "variable_declarator") continue;
          const key = this.keyOf(type && `${type}${declaratorDimensions(c)}`, c.childForFieldName("value"));
          this.add(c.childForFieldName("name")?.text, key, (n.type === "field_declaration" ? block : c).startPosition, block.endPosition);
        }
        return;
      }
      case "enhanced_for_statement":
        return this.add(name, this.keyOf(type), n.startPosition, n.endPosition);
      case "resource":
        if (n.parent?.parent) this.add(name, this.keyOf(type, n.childForFieldName("value")), n.startPosition, n.parent.parent.endPosition);
        return;
      case "catch_formal_parameter":
        if (n.parent) this.add(name, this.keyOf(n.namedChildren.find((c) => c.type === "catch_type")?.text), n.startPosition, n.parent.endPosition);
        return;
      case "formal_parameter":
      case "spread_parameter": {
        const holder = n.parent?.parent;
        const own = n.type === "formal_parameter" ? name : n.namedChildren.find((c) => c.type === "variable_declarator")?.childForFieldName("name")?.text;
        if (holder) this.add(own, n.type === "formal_parameter" ? this.keyOf(type) : "?", n.startPosition, holder.endPosition);
        return;
      }
      case "lambda_expression": {
        const ps = n.childForFieldName("parameters");
        for (const p of ps?.type === "identifier" ? [ps] : ps?.namedChildren ?? []) if (p.type === "identifier") this.add(p.text, "?", n.startPosition, n.endPosition);
        return;
      }
      case "instanceof_expression":
        if (name) this.addPattern(n, name, n.childForFieldName("right")?.text);
        return;
      case "type_pattern":
      case "record_pattern_component": {
        const bound = n.namedChildren.at(-1);
        if (bound?.type === "identifier" && n.namedChildCount > 1) this.addPattern(n, bound.text, n.namedChildren.at(-2)!.text);
        return;
      }
    }
  }

  /** What `name` is at a call: the key of the declaration it sees, `@name` (a field) where it sees none; undefined for a name no value type is declared for. */
  seenAt(name: string, call: CallPlace): string | undefined {
    if (call.column === undefined || !this.ofValues.has(name)) return undefined;
    if (!this.isSorted) this.sort();
    const list = this.declared.get(name)!;
    const at = placeOf({ row: call.line - 1, column: call.column });
    let [low, high] = [0, list.length];
    while (low < high) {
      const mid = (low + high) >> 1;
      if (list[mid]!.from <= at) low = mid + 1;
      else high = mid;
    }
    return seenFrom(list[low - 1], at)?.key ?? `@${name}`;
  }

  private sort(): void {
    this.isSorted = true;
    for (const list of this.declared.values()) {
      list.sort((a, b) => a.from - b.from);
      for (let i = 1; i < list.length; i++) list[i]!.outer = seenFrom(list[i - 1], list[i]!.from);
    }
  }

  /** A pattern's variable: seen in the arm, or as far as the condition holds, which after a `!` is the rest of the block. */
  private addPattern(n: Node, name: string, type: string | undefined): void {
    const key = this.keyOf(type);
    let holds = true;
    for (let at = n, parent = at.parent; parent; at = parent, parent = at.parent) {
      if (parent.type === "unary_expression") holds = !holds;
      else if (parent.type === "switch_label" && parent.parent) return this.add(name, key, n.startPosition, parent.parent.endPosition);
      else if (parent.type === "if_statement" || parent.type === "while_statement") {
        const [then, otherwise] = [parent.childForFieldName(parent.type === "if_statement" ? "consequence" : "body"), parent.childForFieldName("alternative")];
        // `if (o instanceof Integer n)`: the condition and the branch it opens.
        if (holds) return this.add(name, key, n.startPosition, (then ?? parent).endPosition);
        if (then) this.add(name, key, n.startPosition, then.startPosition);
        if (otherwise) this.add(name, key, otherwise.startPosition, otherwise.endPosition);
        return this.add(name, key, parent.endPosition, (parent.parent ?? parent).endPosition);
      } else if (/_statement$|_declaration$|^(?:block|lambda_expression|switch_rule)$/.test(parent.type)) return this.add(name, key, n.startPosition, parent.endPosition);
    }
  }
}

/** The declaration a place sees, from the last one that begins before it: that one, or the nearest around it that has not ended. */
function seenFrom(last: JavaDeclaration | undefined, at: number): JavaDeclaration | undefined {
  let seen = last;
  while (seen && seen.to <= at) seen = seen.outer;
  return seen;
}

/**
 * The kind of a variable declared with the key `declared` where a test says it is a `tested` one: both (`Player as Keeper`,
 * `CAST_KIND` in core), one alone where that says it all: a value type has no narrower one, `Any` no wider. Several: it is one
 * of them (`Player as Keeper|Winger`); `?`: it is no longer known which.
 */
function castKind(declared: string, tested: readonly string[]): string {
  if (VALUE_KEY_NAMES.has(declared) || tested.includes(declared) || tested.includes("object")) return declared;
  return tested.length === 1 && declared === "object" && VALUE_KEY_NAMES.has(tested[0]!) ? tested[0]! : `${declared} as ${tested.join("|")}`;
}

/** The key `KotlinArgumentScopes` records for an untyped lambda parameter, whose type what the lambda is handed says. */
const LAMBDA_PARAMETER = "it";

type Position = { row: number; column: number };

/** Whether a tree position lies at or before a call (`line` 1-based). */
function precedes(at: Position, call: { line: number; column: number }): boolean {
  return at.row + 1 < call.line || (at.row + 1 === call.line && at.column <= call.column);
}

/** The Kotlin nodes a `val` or `var` inside is visible in, innermost first met: a block's statements, or the one expression of a branch. */
const KOTLIN_SCOPES: ReadonlySet<string> = new Set(["statements", "lambda_literal", "control_structure_body", "function_body", "when_expression"]);

/** One declaration of a name in a Kotlin function body: its key, where it counts from and the node it is visible in. */
interface KotlinDeclaration {
  key: string;
  from: Position;
  scope: Node;
}

type CallPosition = { line: number; column: number };

/**
 * What a Kotlin function body declares and where it is visible, for a name declared more than once (`val v = shine(v)`, a
 * lambda's `v`). A declaration counts from its END, so its own initializer still means the outer variable, and only to the
 * end of its block. A property of an object literal or a local class is that body's alone.
 */
class KotlinArgumentScopes {
  private readonly declared = new Map<string, KotlinDeclaration[]>();
  private readonly receiverLambdas: Node[] = [];
  /** The places a name is assigned again, each with the lambda or local function it is written in. */
  private readonly assigned = new Map<string, Array<{ at: CallPosition; within: Node | null }>>();

  /** Records what `n` declares. The key is `?` where no type is stated, or where the name may as well mean an outer variable. */
  read(n: Node): void {
    switch (n.type) {
      case "variable_declaration": {
        const holder = n.parent?.type === "multi_variable_declaration" ? n.parent.parent : n.parent;
        if (!holder) return;
        if (holder.parent?.type === "class_body") return this.add(n, "?", holder.parent.startPosition, holder.parent);
        if (holder.type === "for_statement") {
          const loop = holder.namedChildren.find((c) => c.type === "control_structure_body");
          return this.add(n, this.keyOf(n, null), loop?.startPosition, loop);
        }
        let scope = holder.parent;
        while (scope && !KOTLIN_SCOPES.has(scope.type)) scope = scope.parent;
        if (holder.type === "lambda_parameters" && holder === n.parent) {
          const key = this.keyOf(n, null);
          return this.add(n, key === "?" ? LAMBDA_PARAMETER : key, holder.endPosition, scope);
        }
        const eq = holder === n.parent && holder.type === "property_declaration" ? holder.children.findIndex((c) => c.type === "=") : -1;
        return this.add(n, this.keyOf(n, eq >= 0 ? holder.children[eq + 1] : null), holder.endPosition, scope);
      }
      case "parameter":
        // Not a function type's (`(v: Int) -> Unit`), which declares nothing.
        if (n.parent?.type === "function_value_parameters") this.add(n, "?", n.endPosition, n.parent.parent);
        return;
      case "class_parameter": {
        const cls = n.parent?.parent;
        return this.add(n, "?", cls?.startPosition, cls);
      }
      case "catch_block":
        return this.add(n, "?", n.startPosition, n);
      case "assignment": {
        const target = n.namedChildren[0];
        const name = target?.type === "directly_assignable_expression" && target.namedChildCount === 1 && target.namedChildren[0]!.type === "simple_identifier" ? target.text : null;
        if (!name) return;
        let within = n.parent;
        while (within && within.type !== "lambda_literal" && within.type !== "function_declaration") within = within.parent;
        (this.assigned.get(name) ?? this.assigned.set(name, []).get(name)!).push({ at: { line: n.startPosition.row + 1, column: n.startPosition.column }, within });
        return;
      }
      case "lambda_literal":
        if (runsOnReceiver(n)) this.receiverLambdas.push(n);
    }
  }

  /** The key of the innermost declaration of `name` a call sees, its last one there; undefined where the body declares none it sees. */
  declaredAt(name: string, call: { line: number; column?: number }): string | undefined {
    const { line, column } = call;
    if (column === undefined) return this.declared.has(name) ? "?" : undefined;
    return this.declaration(name, { line, column })?.key;
  }

  /** The declaration `declaredAt` reads. */
  declaration(name: string, at: CallPosition): KotlinDeclaration | undefined {
    let found: KotlinDeclaration | undefined;
    for (const d of this.declared.get(name) ?? []) {
      if (!precedes(d.from, at) || !holds(d.scope, at)) continue;
      if (!found || d.scope.startIndex >= found.scope.startIndex) found = d;
    }
    return found;
  }

  /**
   * The nearest of the `tests` of `name`, given by where they begin, that holds at a call and is of the declaration the call
   * sees (`seen`; undefined: the parameter). One of a variable assigned again while it holds, or by a lambda, states no type.
   */
  testAt(name: string, tests: readonly TypeTest[], seen: KotlinDeclaration | undefined, call: CallPosition): Pick<TypeTest, "written"> | undefined {
    for (let i = tests.length - 1; i >= 0; i--) {
      const { from, to, written } = tests[i]!;
      const [test, end]: Position[] = [{ row: from[0], column: from[1] }, { row: to[0], column: to[1] }];
      if (!precedes(test!, call) || precedes(end!, call)) continue;
      if (this.declaration(name, { line: from[0] + 1, column: from[1] }) !== seen) continue;
      const again = !!seen && !!this.assigned.get(name)?.some(({ at, within }) =>
        (precedes(test!, at) && !precedes(end!, at) || !!within && within.startIndex > seen.scope.startIndex) && this.declaration(name, at) === seen);
      return written && !again ? { written } : {};
    }
    return undefined;
  }

  /** Whether a call sits in a `with(x) { }`, `x.apply { }` or `x.run { }` lambda, where a bare name may be a member of `x`. */
  onReceiver(call: { line: number; column?: number }): boolean {
    const { line, column } = call;
    return this.receiverLambdas.some((l) => column === undefined || holds(l, { line, column }));
  }

  private keyOf(decl: Node, init: Node | null | undefined): string {
    const type = decl.namedChildren.find((c) => c.type !== "simple_identifier")?.text;
    const key = type ? kotlinOverloadTypeKey(type) : init ? kotlinArgKind(init) : "?";
    return key.startsWith("@") ? "?" : key;
  }

  private add(decl: Node, key: string, from: Position | undefined, scope: Node | null | undefined): void {
    const name = decl.namedChildren.find((c) => c.type === "simple_identifier")?.text;
    if (!name || !from || !scope) return;
    (this.declared.get(name) ?? this.declared.set(name, []).get(name)!).push({ key, from, scope });
  }
}

/** Whether a node spans a call's position. */
function holds(node: Node, call: { line: number; column: number }): boolean {
  return precedes(node.startPosition, call) && !precedes(node.endPosition, call);
}

/** Whether a lambda trails `with(x)`, `x.apply` or `x.run`. */
function runsOnReceiver(lambda: Node): boolean {
  const callee = lambda.parent?.type === "annotated_lambda" ? lambda.parent.parent?.parent?.child(0) : null;
  if (callee?.type === "call_expression") return callee.child(0)?.text === "with";
  return callee?.type === "navigation_expression" && /^\??\.\s*(?:apply|run)$/.test(callee.namedChildren[callee.namedChildCount - 1]?.text ?? "");
}
