import type { TSNode } from "../../../parsers/parser-manager.js";
import type { CallArguments } from "../shared/regex-base.js";

/**
 * What a Scala call passes (`CallInfo.argCount` / `argKinds`) and how a declared type folds to the key the overload
 * chooser compares it with (`calls.overloadTypeKey`). One look at each argument's node type, never a walk.
 */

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
  return `->${head === "" ? 0 : splitTop(head).length}:${type.slice(arrow + 2).trim() === "Unit" ? "void" : "value"}`;
}

/** The parts of `text` between the commas outside brackets. */
function splitTop(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "[" || ch === "(") depth++;
    else if (ch === "]" || ch === ")") depth--;
    else if (ch === "," && depth === 0) {
      parts.push(text.slice(from, i));
      from = i + 1;
    }
  }
  parts.push(text.slice(from));
  return parts;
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

/** One argument's key, or `?`: a literal's canonical type, `new Club(…)` its type, a variable `@name`, a lambda `->N`. */
function argKind(arg: TSNode): string {
  switch (arg.type) {
    case "string": return "string";
    case "integer_literal": return /[lL]$/.test(arg.text) ? "long" : "int";
    case "floating_point_literal": return /[fF]$/.test(arg.text) ? "float" : "double";
    case "boolean_literal": return "boolean";
    case "character_literal": return "char";
    case "null_literal": return "null";
    case "identifier": return `@${arg.text}`;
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
 * The arguments of a parenthesised call: their count and kinds. Undefined where the count is no safe evidence of the
 * overload — a block argument (`f { … }`), a spread (`xs: _*`), a call whose result is called again (`f(a)(b)`, the
 * parameter lists past the first), and a capitalised callee (a construction or `apply`, whose parameters are the class's).
 */
export function scalaCallArguments(call: TSNode): CallArguments | undefined {
  const fn = call.childForFieldName("function");
  const args = call.childForFieldName("arguments");
  if (!fn || !args || args.type !== "arguments" || fn.type === "call_expression") return undefined;
  if (call.parent?.type === "call_expression" && call.parent.childForFieldName("function")?.id === call.id) return undefined;
  const leaf = fn.type === "field_expression" ? fn.childForFieldName("field") : fn.type === "generic_function" ? fn.childForFieldName("function") : fn;
  const written = leaf?.type === "field_expression" ? leaf.childForFieldName("field")?.text : leaf?.text;
  if (!written || !/^[a-z_]/.test(written)) return undefined;
  const kinds: string[] = [];
  for (let i = 0; i < args.namedChildCount; i++) {
    const arg = args.namedChild(i)!;
    if (arg.type === "vararg") return undefined;
    if (arg.type === "comment" || arg.type === "block_comment") continue;
    kinds.push(argKind(arg));
  }
  return { argCount: kinds.length, ...(kinds.some((k) => k !== "?") ? { argKinds: kinds } : {}) };
}
