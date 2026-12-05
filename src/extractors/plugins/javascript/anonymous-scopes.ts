import type { Node } from "web-tree-sitter";
import type { FunctionInfo } from "../../../types/analysis.js";
import { bindingScopeAt } from "./block-scope.js";

/**
 * `FunctionInfo.localTo`: a function declared in the body of an anonymous function (an AMD `define(function () {…})`,
 * a ready handler, an IIFE) is a name of that body alone. The anonymous function is no function of the file, so by
 * its span the declaration reads as file-level, and a bare `lap()` anywhere else could reach it. This states the
 * span a bare name is visible in.
 */

/** The callables a declaration can sit in; the nearest one is its scope. */
const FUNCTIONS: ReadonlySet<string> = new Set([
  "function_declaration", "generator_function_declaration", "function_expression", "function", "generator_function",
  "arrow_function", "method_definition", "class_static_block",
]);
/** An anonymous function value. */
const EXPRESSIONS: ReadonlySet<string> = new Set(["function_expression", "function", "generator_function", "arrow_function"]);
let memo: { tree: unknown; uses: Map<number, Map<string, Node[]>> } | null = null;

/**
 * The span of the anonymous function whose body declares `decl` (a `function` declaration, or the declarator binding
 * `name` to a function value), unless that body hands the function on: a name it reads as a value
 * (`return Club`, `{ lap: lap }`, `Club.prototype = …`, `register(lap)`) may reach the outside through what receives it,
 * so the function stays reachable by name. Undefined for a function declared in a named function, a method or at the
 * top level: their spans place it.
 */
export function anonymousHolder(decl: Node, name: string): FunctionInfo["localTo"] | undefined {
  if (decl.type !== "function_declaration" && decl.type !== "generator_function_declaration" && decl.type !== "variable_declarator") return undefined;
  let scope = decl.parent;
  while (scope && !FUNCTIONS.has(scope.type)) scope = scope.parent;
  if (!scope || !EXPRESSIONS.has(scope.type)) return undefined;
  const body = scope.childForFieldName("body");
  if (!body || handedOn(body, name)) return undefined;
  return { line: scope.startPosition.row + 1, endLine: scope.endPosition.row + 1, column: scope.startPosition.column, endColumn: scope.endPosition.column };
}

/** Whether `body` reads `name` as a value that no binding inside the body (a parameter, a `var`, a loop variable) hides. */
function handedOn(body: Node, name: string): boolean {
  if (memo?.tree !== body.tree) memo = { tree: body.tree, uses: new Map() };
  let uses = memo.uses.get(body.id);
  if (!uses) {
    uses = new Map();
    collectUses(body, uses);
    memo.uses.set(body.id, uses);
  }
  return uses.get(name)?.some((site) => bindingScopeAt(site, name, body) !== "inner") ?? false;
}

/** Every identifier of the body that is read as a value, by name; each node is visited once. */
function collectUses(root: Node, into: Map<string, Node[]>): void {
  const stack: Node[] = [root];
  for (let node = stack.pop(); node; node = stack.pop()) {
    for (let i = node.namedChildCount - 1; i >= 0; i--) stack.push(node.namedChild(i)!);
    if (node.type === "shorthand_property_identifier") {
      add(into, node);
      continue;
    }
    if (node.type !== "identifier" || isNaming(node)) continue;
    add(into, node);
  }
}

function add(into: Map<string, Node[]>, node: Node): void {
  const list = into.get(node.text);
  if (list) list.push(node);
  else into.set(node.text, [node]);
}

/** Whether an identifier is a callee (`lap()`), a declared or assigned name, a parameter or a label. */
function isNaming(node: Node): boolean {
  const parent = node.parent;
  if (!parent) return true;
  const field = (name: string): boolean => parent.childForFieldName(name)?.id === node.id;
  switch (parent.type) {
    case "call_expression": return field("function");
    case "variable_declarator": return field("name");
    case "assignment_expression": case "augmented_assignment_expression": case "assignment_pattern": case "object_assignment_pattern": return field("left");
    case "function_declaration": case "generator_function_declaration": case "function_expression": case "generator_function":
    case "class_declaration": case "class": case "method_definition": return field("name");
    case "arrow_function": return field("parameter");
    case "required_parameter": case "optional_parameter": return field("pattern");
    case "pair_pattern": return field("value");
    case "update_expression": case "formal_parameters": case "rest_pattern": case "array_pattern": case "object_pattern":
    case "catch_clause": case "labeled_statement": case "import_specifier": case "namespace_import": case "import_clause": return true;
    default: return false;
  }
}
