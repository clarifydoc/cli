import type { Node } from "web-tree-sitter";
import type { FunctionInfo } from "../../../types/analysis.js";
import { bindingScopeAt, parameterNames } from "./block-scope.js";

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
/** Per tree: each body's reads by name, and the answers of `handedOn` (a WeakMap, so a tree's entry goes with the tree). */
const memos = new WeakMap<object, { uses: Map<number, Map<string, Node[]>>; handed: Map<number, Map<string, boolean>> }>();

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
  if (!body || handedOn(body, name, wrapperOf(scope))) return undefined;
  return { line: scope.startPosition.row + 1, endLine: scope.endPosition.row + 1, column: scope.startPosition.column, endColumn: scope.endPosition.column };
}

/**
 * An arrow written in place as a call's argument, the shape a bundler wraps a module in (`o(((e, t) => { … }))`; a test
 * suite's `describe('x', () => { … })` and a hook's callback read the same way). Its functions are handed to the rest of the file as a module's value (`t.exports = n`, a getter in
 * `o(t, { default: () => n })`): they are named by the wrapper's own scope alone. Only a return, or a store into a global, an
 * outer name or a parameter's member (`window.referee = whistle`) makes one reachable by its name (`handsOut`), never every mention.
 */
function wrapperOf(scope: Node): Node | undefined {
  if (scope.type !== "arrow_function") return undefined;
  let p = scope.parent;
  while (p?.type === "parenthesized_expression") p = p.parent;
  return p?.type === "arguments" ? scope : undefined;
}

/** Node types a value passes through unchanged on its way to where it is returned or stored. */
const TRANSPARENT: ReadonlySet<string> = new Set(["parenthesized_expression", "object", "array", "spread_element", "sequence_expression", "as_expression", "non_null_expression"]);

/** The head of a member chain or name (`t.exports` -> `t`), when it is a plain name or `this`. */
function headOf(node: Node | null): Node | null {
  let n = node;
  while (n && (n.type === "member_expression" || n.type === "subscript_expression" || n.type === "parenthesized_expression")) n = n.childForFieldName("object") ?? n.namedChild(0);
  return n && (n.type === "identifier" || n.type === "this") ? n : null;
}

/** Whether a name `head` stands for something outside the wrapper: a name it neither declares nor takes as a parameter, `this`. */
function outsideWrapper(head: Node, wrapper: Node): boolean {
  if (head.type === "this") return true;
  return bindingScopeAt(head, head.text, wrapper) !== "inner" && !parameterNames(wrapper).has(head.text);
}

/**
 * Whether the read at `site` leaves the wrapper's scope by name: it is stored under a global, an outer name or a member of a
 * parameter the caller reads (`window.referee = n`, `Kt = n`, `$scope.load = n`), or is returned (`const { helper } = vi.hoisted(() => {
 * function helper() {} return { helper }; })` names it again), or sits in an argument list beside one. A getter and a store into a
 * module's own slot (`t.exports = n`, `e.default = n`) hand a value on, never the name.
 */
function handsOut(site: Node, wrapper: Node): boolean {
  let node = site;
  for (let p = node.parent; p && p.id !== wrapper.id; node = p, p = p.parent) {
    if (TRANSPARENT.has(p.type)) continue;
    switch (p.type) {
      case "pair": if (p.childForFieldName("value")?.id !== node.id) return false; continue;
      case "ternary_expression": if (p.childForFieldName("condition")?.id === node.id) return false; continue;
      case "binary_expression": if (!/^(?:\|\||&&|\?\?)$/.test(p.childForFieldName("operator")?.text ?? "")) return false; continue;
      case "arrow_function": if (p.childForFieldName("body")?.id !== node.id) return false; continue;
      case "return_statement": return true;
      case "assignment_expression": {
        if (p.childForFieldName("right")?.id !== node.id) return false;
        const left = p.childForFieldName("left");
        const head = headOf(left);
        if (head === null) return false;
        // A store into one of the wrapper's own parameters (`$scope.load = load`) is a name its caller reads, except the
        // bundler's own slots for a module's value (`t.exports = n`, `e.default = n`).
        if (head.type === "identifier" && parameterNames(wrapper).has(head.text)) return head.text !== "exports" && !/^[\w$]+\??\.(?:exports|default)(?![\w$])/.test(left?.text ?? "");
        return outsideWrapper(head, wrapper);
      }
      case "arguments": {
        const call = p.parent;
        const callee = call?.childForFieldName("function");
        if (call?.type !== "call_expression" || callee?.id === node.id) return false;
        return p.namedChildren.some((a) => a.id !== node.id && a.type === "identifier" && outsideWrapper(a, wrapper));
      }
      default: return false;
    }
  }
  return false;
}

/** Whether `body` reads `name` as a value that no binding inside the body (a parameter, a `var`, a loop variable) hides; a bundler wrapper's only where the read hands it out. */
function handedOn(body: Node, name: string, wrapper?: Node): boolean {
  let memo = memos.get(body.tree);
  if (!memo) memos.set(body.tree, (memo = { uses: new Map(), handed: new Map() }));
  let uses = memo.uses.get(body.id);
  if (!uses) {
    uses = new Map();
    collectUses(body, uses);
    memo.uses.set(body.id, uses);
  }
  // Twins of one name in one body (minified code declares dozens) share the answer.
  let answers = memo.handed.get(body.id);
  if (!answers) memo.handed.set(body.id, (answers = new Map()));
  let answer = answers.get(name);
  if (answer === undefined) {
    answer = uses.get(name)?.some((site) => bindingScopeAt(site, name, body) !== "inner" && (!wrapper || handsOut(site, wrapper))) ?? false;
    answers.set(name, answer);
  }
  return answer;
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
