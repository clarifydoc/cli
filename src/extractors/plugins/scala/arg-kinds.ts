import type { TSNode } from "../../../parsers/parser-manager.js";
import type { CallArguments } from "../shared/regex-base.js";
import { splitTopLevel } from "../../shared/split-top-level.js";

/**
 * What a Scala call passes (`CallInfo.argCount` / `argKinds`) and how a declared type folds to the key the overload
 * chooser compares it with (`calls.overloadTypeKey`). One look at each argument's node type, never a walk.
 */

/** A spread argument (`xs: _*`, Scala 3 `xs*`): the kind only a repeated parameter takes (`SPREAD_KIND` in core's overload-args.ts). */
const SPREAD_KIND = "*";

/** Scala's value types and the top types → the chooser's keys. */
const VALUE_KEYS: Readonly<Record<string, string>> = {
  Int: "int", Long: "long", Short: "short", Byte: "byte", Float: "float", Double: "double", Char: "char", Boolean: "boolean",
  String: "string", Any: "object", AnyRef: "object", AnyVal: "object", Object: "object",
};

/** `A => B` / `(A, B) => C` / `() => Unit` → `->N:value|void`; null for a type that is no function type. */
function functionKey(type: string): string | null {
  let depth = 0;
  let arrow = -1;
  for (let i = 0; i < type.length - 1 && arrow < 0; i++) {
    const ch = type[i];
    if (ch === "[" || ch === "(") depth++;
    else if (ch === "]" || ch === ")") depth--;
    else if (ch === "=" && type[i + 1] === ">" && depth === 0) arrow = i;
  }
  if (arrow <= 0) return null;
  const head = type.slice(0, arrow).trim().replace(/^\((.*)\)$/s, "$1").trim();
  return `->${head === "" ? 0 : splitTopLevel(head, { brackets: "()[]", quotes: "", tail: "keep" }).length}:${type.slice(arrow + 2).trim() === "Unit" ? "void" : "value"}`;
}

/** `String` → `string`, `scala.Int` → `int`, `Either[Throwable, _]` → `Either`, `A => B` → `->1:value`, a by-name `=> T` and a repeated `T*` → `T`'s key. */
export function scalaOverloadTypeKey(type: string): string {
  if (/^->/.test(type)) return type;
  const written = type.trim();
  if (written.startsWith("=>")) return scalaOverloadTypeKey(written.slice(2));
  const fn = functionKey(written);
  if (fn) return fn;
  const name = written.replace(/\*$/, "").replace(/\[.*$/s, "").trim().split(".").pop()!;
  return VALUE_KEYS[name] ?? name;
}

/**
 * An argument written as a member access or a call chain (`c.id`, `club.name()`, `league.find(id).club`), as `.` and its text:
 * the linker types it by the field's or the method's declared result. Null where the text is no plain chain from a name
 * (a block, a lambda, an operator, a chain on a literal), or too long to be one.
 */
function chainKind(arg: TSNode): string | null {
  let root: TSNode | null = arg;
  while (root && (root.type === "field_expression" || root.type === "call_expression")) root = root.childForFieldName(root.type === "field_expression" ? "value" : "function");
  if (!root || (root.type !== "identifier" && root.type !== "this")) return null;
  const text = arg.text.replace(/\s+/g, " ");
  return text.length > 160 || /[{}]|=>/.test(text) ? null : `.${text}`;
}

/** The standard collections whose `Name(…)` is a `Name`: the kind is that type's own, so it fits a parameter `keys: List[K]` exactly. */
const COLLECTION_APPLY = new Set(["List", "Vector", "Set", "Seq", "IndexedSeq", "Array", "Map", "Iterable", "LazyList"]);

/** A call written `Name(…)` with a capitalised `Name`: `Some(x)` is an `Option`, `List(x)` a `List`, any other the construction of `Name` (`+Name`, which the linker keeps only for a project class). */
function appliedKind(fn: TSNode): string {
  if (fn.text === "Some") return "Option";
  if (COLLECTION_APPLY.has(fn.text)) return fn.text;
  return /^[A-Z]\w*$/.test(fn.text) ? `+${fn.text}` : "?";
}

/**
 * One argument's key, or `?`: a literal's canonical type (`s"…"` a string's, another interpolator's result is its own), `new Club(…)` its type, `Some(…)`/`None` an `Option`, a variable
 * `@name`, a lambda `->N`, a protobuf `Message.parseFrom(…)` its message, a member access or call chain `.chain` and a
 * construction `+Name` (both typed by the linker).
 */
function argKind(arg: TSNode): string {
  switch (arg.type) {
    case "string": return "string";
    case "interpolated_string_expression": return /^(?:s|f|raw)"/.test(arg.text) ? "string" : "?";
    case "integer_literal": return /[lL]$/.test(arg.text) ? "long" : "int";
    case "floating_point_literal": return /[fF]$/.test(arg.text) ? "float" : "double";
    case "boolean_literal": return "boolean";
    case "character_literal": return "char";
    case "null_literal": return "null";
    case "identifier": return arg.text === "None" ? "Option" : `@${arg.text}`;
    case "field_expression": return chainKind(arg) ?? "?";
    case "call_expression": {
      const fn = arg.childForFieldName("function");
      if (!fn) return "?";
      if (fn.type === "identifier") return /^[A-Z]/.test(fn.text) ? appliedKind(fn) : chainKind(arg) ?? "?";
      if (fn.type !== "field_expression") return "?";
      // A generated message's factory hands back its own message: `Proto.Club.parseFrom(bytes)` is a `Club`.
      const receiver = fn.childForFieldName("value")?.text;
      if (fn.childForFieldName("field")?.text === "parseFrom" && receiver && /^[A-Z]\w*(?:\.[A-Z]\w*)*$/.test(receiver)) return scalaOverloadTypeKey(receiver);
      return chainKind(arg) ?? "?";
    }
    case "instance_expression": {
      for (let i = 0; i < arg.namedChildCount; i++) {
        const part = arg.namedChild(i)!;
        const type = part.type === "generic_type" ? part.childForFieldName("type") : part;
        if (type?.type === "type_identifier" || type?.type === "stable_type_identifier") return scalaOverloadTypeKey(type.text);
      }
      return "?";
    }
    case "lambda_expression": {
      const first = arg.namedChild(0);
      if (first?.type === "bindings") return `->${first.namedChildCount}`;
      return first?.type === "identifier" || first?.type === "wildcard" ? "->1" : "->";
    }
    default: return "?";
  }
}

/**
 * The one argument a block hands over (`f { … }`): `->N` for a lambda (`{ x => … }`), `->` for a `case` block, which may
 * take several parameters (`{ case (a, b) => … }` fills a function of two as well as one of a pair), `?` for a block of
 * statements, whose value the last one gives.
 */
function blockKind(block: TSNode): string {
  if (block.type === "case_block") return "->";
  const only = block.namedChildCount === 1 ? block.namedChild(0)! : null;
  return only?.type === "lambda_expression" ? argKind(only) : "?";
}

/**
 * What a call passes to its callee's first parameter list: the count and the kinds. A block is one argument (`f { … }`),
 * and of a curried call (`f(a)(b)`, `f(a) { … }`) the first list is the callee's, the one a `def`'s parameters are read
 * from, so the later lists are only counted (`lists`). A spread (`xs: _*`) is `*`, which only a repeated parameter takes. Undefined
 * for a call of a call's result (the later lists) and a capitalised callee (a construction or `apply`, whose parameters
 * are the class's).
 */
export function scalaCallArguments(call: TSNode): CallArguments | undefined {
  const fn = call.childForFieldName("function");
  const args = call.childForFieldName("arguments");
  if (!fn || !args || fn.type === "call_expression") return undefined;
  const leaf = fn.type === "field_expression" ? fn.childForFieldName("field") : fn.type === "generic_function" ? fn.childForFieldName("function") : fn;
  const written = leaf?.type === "field_expression" ? leaf.childForFieldName("field")?.text : leaf?.text;
  if (!written || !/^[a-z_]/.test(written)) return undefined;
  const kinds: string[] = [];
  if (args.type === "block" || args.type === "case_block") kinds.push(blockKind(args));
  else if (args.type !== "arguments") return undefined;
  else {
    for (let i = 0; i < args.namedChildCount; i++) {
      const arg = args.namedChild(i)!;
      if (arg.type === "comment" || arg.type === "block_comment") continue;
      kinds.push(arg.type === "vararg" ? SPREAD_KIND : argKind(arg));
    }
  }
  let lists = 1;
  for (let at = call; at.parent?.type === "call_expression" && at.parent.childForFieldName("function")?.id === at.id; at = at.parent) lists++;
  return { argCount: kinds.length, ...(lists > 1 ? { lists } : {}), ...(kinds.some((k) => k !== "?") ? { argKinds: kinds } : {}), ...scopeOf(call, kinds) };
}

/** The `case` clause a call with a variable or member-access argument sits in, as a scope: each clause of a handler binds its own `res`. */
function scopeOf(call: TSNode, kinds: readonly string[]): { scope?: string } {
  if (!kinds.some((k) => k.startsWith("@") || k.startsWith("."))) return {};
  for (let node = call.parent; node; node = node.parent) {
    if (node.type === "case_clause") return { scope: `case@${node.startIndex}` };
    if (node.type === "function_definition" || node.type === "class_definition" || node.type === "object_definition") return {};
  }
  return {};
}
