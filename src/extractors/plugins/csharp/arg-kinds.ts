import type { Node } from "web-tree-sitter";
import type { CallInfo, FunctionInfo, ParamInfo } from "../../../types/analysis.js";
import { shortCodeText } from "../../shared/node-helpers.js";
import { ownValue } from "../../shared/own-value.js";

/**
 * What each argument of a C# call is, as its own expression says
 * (`CallInfo.argKinds`), and how a declared type folds to the key the
 * overload chooser compares it with (`calls.overloadTypeKey`): keyword types
 * and their `System` structs alike, delegates by their arity and result.
 */

const VALUE_KEYS: Readonly<Record<string, string>> = {
  int: "int", Int32: "int",
  long: "long", Int64: "long",
  short: "short", Int16: "short",
  byte: "byte", Byte: "byte",
  float: "float", Single: "float",
  double: "double", Double: "double",
  char: "char", Char: "char",
  bool: "boolean", Boolean: "boolean",
  string: "string", String: "string",
  object: "object", Object: "object",
  decimal: "decimal", Decimal: "decimal",
};

/** The top-level type arguments of `Name<A, B<C>>`, as written. */
function typeArgs(type: string): string[] {
  const open = type.indexOf("<");
  if (open < 0) return [];
  const out: string[] = [];
  let depth = 0;
  let start = open + 1;
  for (let i = open + 1; i < type.length; i++) {
    const c = type[i];
    if (c === "<" || c === "(") depth++;
    else if (c === ">" || c === ")") {
      if (depth === 0) {
        out.push(type.slice(start, i).trim());
        break;
      }
      depth--;
    } else if (c === "," && depth === 0) {
      out.push(type.slice(start, i).trim());
      start = i + 1;
    }
  }
  return out.filter(Boolean);
}

/** `int?` → `int`, `System.String` → `string`, `Action<Club>` → `->1:void`, `Func<Club, bool>` → `->1:value`, `Expression<Func<T>>` → `->0:value`. */
export function csharpOverloadTypeKey(type: string): string {
  if (/^->/.test(type)) return type;
  const t = type.replace(/\s+/g, "").replace(/\?$/, "");
  const base = t.replace(/<.*$/s, "").split(".").pop()!;
  const args = typeArgs(t);
  if (base === "Expression" && args.length === 1) return csharpOverloadTypeKey(args[0]!);
  if (base === "Action") return `->${args.length}:void`;
  if (base === "Func" && args.length > 0) return `->${args.length - 1}:value`;
  if (base === "Predicate" && args.length === 1) return "->1:value";
  const array = /(\[,*\])+$/.exec(base)?.[0] ?? "";
  const name = base.replace(/(\[,*\])+$/, "");
  return (ownValue(VALUE_KEYS, name) ?? name) + array;
}

/** C#'s own say on `null` (`calls.refusesArgument`): it fills a value type only where the type is written nullable (`int?`). Undefined for any other argument or type. */
export function csharpRefusesArgument(kind: string, paramType: string): boolean | undefined {
  if (kind !== "null") return undefined;
  if (/\?\s*$/.test(paramType)) return false;
  const key = csharpOverloadTypeKey(paramType);
  return key !== "string" && key !== "object" && Object.values(VALUE_KEYS).includes(key) ? true : undefined;
}

const STATEMENT_EXPRESSIONS = new Set([
  "invocation_expression", "object_creation_expression", "assignment_expression", "await_expression",
  "postfix_unary_expression", "prefix_unary_expression",
]);

/** Whether a lambda's block returns a value, not looking into nested lambdas or local functions. */
function blockReturnsValue(block: Node): boolean {
  for (const c of block.namedChildren) {
    if (c.type === "return_statement") {
      if (c.namedChildren.some((x) => x.type !== "comment")) return true;
      continue;
    }
    if (c.type === "lambda_expression" || c.type === "anonymous_method_expression" || c.type === "local_function_statement") continue;
    if (blockReturnsValue(c)) return true;
  }
  return false;
}

/** The longest chain argument stated as text, comments aside: longer is no plain chain. */
const MAX_CHAIN_TEXT = 160;

/**
 * An argument written as a member access or a call chain (`left.Grade`, `club.Count()`, `q.Build().Goals`, a bare
 * `Minutes()`), as `.` and its text: the linker types it by the property's, field's or method's declared result. Null where
 * the chain starts from no name (`new Club().Name`, a literal, `base`), holds a lambda, a block, a null-conditional hop or
 * written type arguments, or is too long to be one.
 */
function csharpChainKind(node: Node): string | null {
  let at: Node | null = node;
  while (at && (at.type === "member_access_expression" || at.type === "invocation_expression")) {
    if (at.type === "invocation_expression") {
      const fn: Node | null = at.childForFieldName("function");
      // A bare call (`Minutes()`) heads the chain itself.
      if (fn?.type === "identifier") break;
      at = fn;
      continue;
    }
    if (at.childForFieldName("name")?.type !== "identifier") return null;
    at = at.childForFieldName("expression");
  }
  if (!at || (at.type !== "identifier" && at.type !== "this_expression" && at.type !== "this" && at.type !== "invocation_expression")) return null;
  const text = shortCodeText(node, MAX_CHAIN_TEXT);
  if (text === null || /=>|[{}?]/.test(text)) return null;
  // The text is short (`MAX_CHAIN_TEXT`): line breaks and the blanks around a `.` go, as a chain is written on one line.
  return `.${text.replace(/\s*\.\s*/g, ".").replace(/\s+/g, " ")}`;
}

/** One C# argument expression's kind (see `CallInfo.argKinds`). */
export function csharpArgKind(node: Node): string {
  switch (node.type) {
    case "string_literal":
    case "verbatim_string_literal":
    case "raw_string_literal":
    case "interpolated_string_expression":
      return "string";
    case "integer_literal":
      return /[uU]/.test(node.text) ? "?" : /[lL]$/.test(node.text) ? "long" : "int";
    case "real_literal":
      return /[fF]$/.test(node.text) ? "float" : /[mM]$/.test(node.text) ? "decimal" : "double";
    case "boolean_literal":
      return "boolean";
    case "character_literal":
      return "char";
    case "null_literal":
      return "null";
    case "object_creation_expression":
    case "cast_expression": {
      const type = node.childForFieldName("type");
      return type ? csharpOverloadTypeKey(type.text) : "?";
    }
    case "typeof_expression":
      return "Type";
    case "identifier":
      return `@${node.text.replace(/^@/, "")}`;
    case "member_access_expression":
      return node.childForFieldName("expression")?.type === "this_expression" || node.childForFieldName("expression")?.type === "this"
        ? `@${node.childForFieldName("name")?.text ?? ""}` : csharpChainKind(node) ?? "?";
    case "parenthesized_expression": {
      const inner = node.namedChildren[0];
      return inner ? csharpArgKind(inner) : "?";
    }
    case "invocation_expression":
      return node.childForFieldName("function")?.text === "nameof" ? "string" : csharpChainKind(node) ?? "?";
    case "lambda_expression": {
      const params = node.childForFieldName("parameters");
      const arity = !params ? 0 : params.type === "identifier" || params.type === "implicit_parameter" ? 1 : params.namedChildren.filter((c) => c.type === "parameter").length;
      const body = node.childForFieldName("body");
      if (!body) return `->${arity}`;
      if (body.type === "block") return `->${arity}:${blockReturnsValue(body) ? "value" : "void"}`;
      return STATEMENT_EXPRESSIONS.has(body.type) ? `->${arity}` : `->${arity}:value`;
    }
    default:
      return "?";
  }
}

/**
 * Each argument's kind, or null when the call passes none, none is known, or
 * an argument is named (named arguments may come in any order). A `ref` /
 * `out` / `in` argument is unknown.
 *
 * Overloads are chosen by argument kind (`CallInfo.argKinds`, `calls.argKindsOf` / `overloadTypeKey`), by arity
 * only when kinds are unknown.
 */
export function csharpArgKinds(node: Node): string[] | null {
  const args = node.childForFieldName("arguments") ?? node.children.find((c) => c.type === "argument_list");
  if (!args) return null;
  const kinds: string[] = [];
  for (const arg of args.namedChildren) {
    if (arg.type !== "argument") continue;
    if (arg.childForFieldName("name")) return null;
    // One pass over the argument's children: a name colon ends the list, a `ref` / `out` / `in` makes it unknown.
    let byRef = false;
    for (const c of arg.children) {
      const t = c.type;
      if (t === ":" || t === "name_colon") return null;
      if (t === "ref" || t === "out" || t === "in") byRef = true;
    }
    if (byRef) {
      kinds.push("?");
      continue;
    }
    const expr = arg.namedChildren[arg.namedChildCount - 1];
    kinds.push(expr ? csharpArgKind(expr) : "?");
  }
  return kinds.some((k) => k !== "?") ? kinds : null;
}

/**
 * Type the variable arguments (`@name`) of a member's calls by what the
 * member declares — its parameters and locals with a stated type or a
 * self-typed initializer, primitives and strings included. A lambda's untyped
 * parameter is unknown, so a field of that name never stands in for it. What
 * stays `@name` is left to the linker: a field, and a local initialized from a
 * call or a member read (`var last = await _scores.Latest()`), which `locals`
 * states with its source (`localTypes[].from`). Declared again any other way,
 * such a name is unknown.
 */
export function typeCsharpVariableArgs(calls: readonly CallInfo[], params: readonly ParamInfo[], body: Node | null, locals: FunctionInfo["localTypes"]): void {
  if (!body || !calls.some((c) => c.argKinds?.some((k) => k.startsWith("@")))) return;
  const known = new Map<string, string>();
  const linkerTyped = (name: string): boolean => {
    const own = locals?.filter((l) => l.name === name) ?? [];
    return own.length > 0 && own.every((l) => !!l.from && !l.type);
  };
  // An extension method's receiver (`this MatchHistory history`) is a parameter its body names like any other.
  for (const p of params) known.set(p.name, p.type ? csharpOverloadTypeKey(p.type) : "?");
  const declare = (written: string | undefined, type: string | undefined | null, init?: Node | null): void => {
    // A verbatim identifier (`@where`) is the name without its `@`.
    const name = written?.replace(/^@/, "");
    if (!name) return;
    const held = known.get(name);
    const initialized = (!type || type === "var") && !!init && linkerTyped(name);
    if (held !== undefined) {
      if (held === `@${name}` && !initialized) known.set(name, "?");
      return;
    }
    if (initialized) known.set(name, `@${name}`);
    else if (type && type !== "var") known.set(name, csharpOverloadTypeKey(type));
    else {
      const k = init ? csharpArgKind(init) : "?";
      // A variable initialized from a name or a chain (`var r = Load()`) is typed by neither here.
      known.set(name, k.startsWith("@") || k.startsWith(".") ? "?" : k);
    }
  };
  const visit = (n: Node): void => {
    switch (n.type) {
      case "variable_declaration": {
        const type = n.childForFieldName("type")?.text;
        for (const d of n.namedChildren) {
          if (d.type !== "variable_declarator") continue;
          const name = d.childForFieldName("name")?.text ?? d.namedChildren.find((c) => c.type === "identifier")?.text;
          const init = d.namedChildren[d.namedChildCount - 1];
          declare(name, type, init && init.text !== name ? init : null);
        }
        break;
      }
      case "foreach_statement":
        declare(n.childForFieldName("left")?.text, n.childForFieldName("type")?.text);
        break;
      case "catch_declaration":
        declare(n.childForFieldName("name")?.text, n.childForFieldName("type")?.text);
        break;
      case "lambda_expression": {
        const ps = n.childForFieldName("parameters");
        if (ps?.type === "identifier" || ps?.type === "implicit_parameter") declare(ps.text, null);
        else for (const p of ps?.namedChildren ?? []) {
          if (p.type === "parameter") declare(p.childForFieldName("name")?.text, p.childForFieldName("type")?.text);
        }
        break;
      }
    }
    for (const c of n.namedChildren) visit(c);
  };
  visit(body);
  for (const c of calls) {
    if (!c.argKinds?.some((k) => k.startsWith("@"))) continue;
    c.argKinds = c.argKinds.map((k) => (k.startsWith("@") ? known.get(k.slice(1)) ?? k : k));
  }
}
