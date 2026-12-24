import type { Node } from "web-tree-sitter";
import type { NearerReceiver } from "../../../types/language-plugin.js";
import { callChainText } from "../../shared/call-graph.js";
import { declaredBefore, nearerBinder, receiverHead, type BinderRules } from "../../shared/nearer-binder.js";
import { phpCollectionElement } from "./collection-element.js";
import { docblockAbove, parseDocblock, phpLocatorType, simpleClassName } from "./di.js";
import { propertyChainText } from "./property-chain.js";

/**
 * The binding nearest to a call on a variable the function binds more than once: the parameter of a closure or an arrow
 * function, the variable of a `foreach` (which holds after the loop too) or a `catch`, a destructuring. A plain assignment in
 * the function's own body is the reading of its typed locals (`extractLocalTypes`), which keeps a parameter's declared type
 * where the assigned call states none.
 */

const CLOSURES: ReadonlySet<string> = new Set(["anonymous_function", "anonymous_function_creation_expression", "arrow_function"]);
const FUNCTIONS: ReadonlySet<string> = new Set(["method_declaration", "function_definition", ...CLOSURES]);

/** A binding the typed locals of the function answer for. */
const OWN_LOCAL = "local";
type Binding = NearerReceiver | typeof OWN_LOCAL;

const nameOf = (variable: Node | null | undefined): string | null =>
  variable?.type === "variable_name" ? variable.text.replace(/^\$/, "") : variable?.type === "by_ref" ? nameOf(variable.namedChildren[0]) : null;

/** The variables a target binds itself: never the head of a member or an index it writes (`[$club->rank, $x] = …`). */
function boundIn(target: Node | null | undefined): string[] {
  if (!target) return [];
  const name = nameOf(target);
  if (name !== null) return [name];
  return target.type === "list_literal" || target.type === "array_creation_expression" || target.type === "array_element_initializer" || target.type === "pair" || target.type === "by_ref"
    ? target.namedChildren.flatMap(boundIn) : [];
}

/** The function a node stands in, closures included. */
function functionAround(node: Node): Node | null {
  let fn = node.parent;
  while (fn && !FUNCTIONS.has(fn.type)) fn = fn.parent;
  return fn;
}

const inClosure = (node: Node): boolean => CLOSURES.has(functionAround(node)?.type ?? "");

/** Whether `value` may be the very value `$name` held: the variable itself, an arm of a choice or an operand of `??`. */
function mayKeep(value: Node | null | undefined, name: string): boolean {
  if (!value) return false;
  if (value.type === "variable_name") return nameOf(value) === name;
  return (value.type === "parenthesized_expression" || value.type === "conditional_expression" || value.type === "binary_expression") && value.namedChildren.some((c) => mayKeep(c, name));
}

/** `from` as a source the linker types, unless the variable it starts with is one a nearer binding holds. */
function sourced(at: Node, from: string | null, rest: Omit<NearerReceiver, "from"> = {}): NearerReceiver {
  const head = /^\w+/.exec(from ?? "")?.[0];
  if (!from || !head) return {};
  const nearer = head === "this" ? null : nearerBinder(at, head, BINDERS);
  return nearer && nearer !== OWN_LOCAL ? {} : { from, ...rest };
}

/** The type a docblock states of `$name` (`/** @var Player $player *\/`). */
function documentedType(docblock: string | null, name: string): NearerReceiver | null {
  const type = docblock ? parseDocblock(docblock).named.get(name)?.replace(/^\?/, "") : undefined;
  return type ? { type } : null;
}

/** What a `foreach` states of `$name`: the element of what it walks. */
function loopStated(loop: Node, name: string): NearerReceiver {
  const [source, target] = loop.namedChildren.filter((c) => c.type !== "comment");
  const value = target?.type === "pair" ? target.namedChildren[1] : target;
  if (!source || nameOf(value) !== name) return {};
  // `/** @var Player $player */ foreach ($squad['list'] as $player)`: what the author states of the variable.
  const stated = documentedType(docblockAbove(loop), name);
  if (stated) return stated;
  const variable = nameOf(source);
  if (variable !== null) {
    const element = sourced(source, variable, { element: true });
    // A native `array` says nothing of its elements; the docblock's `@param Player[] $players` does.
    const fn = element.from ? functionAround(loop) : null;
    const doc = fn && !CLOSURES.has(fn.type) ? docblockAbove(fn) : null;
    const documented = doc ? phpCollectionElement(parseDocblock(doc).named.get(variable)) : null;
    return documented ? { type: simpleClassName(documented) } : element;
  }
  if (source.type.endsWith("member_access_expression")) return sourced(source, propertyChainText(source), { element: true });
  return source.type.endsWith("_call_expression") ? sourced(source, callChainText(source, "php"), { element: true }) : {};
}

/** What the expression assigned to `$name` states. */
function valueStated(value: Node): NearerReceiver {
  const made = phpLocatorType(value);
  return made ? (made.type && !made.qualifier ? { type: made.type } : {}) : sourced(value, callChainText(value, "php"));
}

/** The assignment a statement is, by its target and value; null for any other. */
function assignmentOf(statement: Node): { left: Node; right: Node } | null {
  const expression = statement.type === "expression_statement" ? statement.namedChildren.find((c) => c.type !== "comment") : null;
  const left = expression?.type === "assignment_expression" ? expression.childForFieldName("left") : null;
  const right = expression?.childForFieldName("right");
  return left && right ? { left, right } : null;
}

/** The variables a statement binds whichever way control took, for the code after it; a docblock of its own states a variable's type from there on. */
function bindsAfter(statement: Node): string[] {
  if (statement.type === "comment") {
    if (!statement.text.startsWith("/**") || !statement.text.includes("@var")) return [];
    // Above the statement that binds the variable it speaks of what is bound there.
    const next = statement.nextNamedSibling;
    const bound = next && next.type !== "comment" ? bindsAfter(next) : [];
    return [...parseDocblock(statement.text).named.keys()].filter((n) => !bound.includes(n));
  }
  if (statement.type === "foreach_statement") return boundIn(statement.namedChildren.filter((c) => c.type !== "comment")[1]);
  const assigned = assignmentOf(statement);
  return assigned ? boundIn(assigned.left).filter((n) => !mayKeep(assigned.right, n)) : [];
}

const BINDERS: BinderRules<Binding> = {
  functions: FUNCTIONS,
  bindingAt(scope, from, name) {
    if (FUNCTIONS.has(scope.type)) {
      const parameter = scope.childForFieldName("parameters")?.namedChildren.find((p) => p.namedChildren.some((c) => nameOf(c) === name));
      if (!parameter) return null;
      const written = parameter.type === "variadic_parameter" ? null : parameter.childForFieldName("type")?.text.replace(/^\?/, "");
      return written ? { type: /[|&]/.test(written) ? written : simpleClassName(written) } : {};
    }
    switch (scope.type) {
      case "foreach_statement": {
        const [source, target] = scope.namedChildren.filter((c) => c.type !== "comment");
        return from.id !== source?.id && from.id !== target?.id && boundIn(target).includes(name) ? loopStated(scope, name) : null;
      }
      case "catch_clause": {
        if (!scope.namedChildren.some((c) => nameOf(c) === name)) return null;
        const types = scope.namedChildren.find((c) => c.type === "type_list")?.namedChildren ?? [];
        return types.length === 1 ? { type: simpleClassName(types[0]!.text) } : {};
      }
      case "compound_statement":
      case "colon_block": {
        const binder = declaredBefore(scope, from, name, bindsAfter);
        if (!binder) return null;
        if (binder.type === "comment") return documentedType(binder.text, name);
        if (binder.type === "foreach_statement") return loopStated(binder, name);
        const { left, right } = assignmentOf(binder)!;
        if (nameOf(left) !== name) return {};
        return inClosure(binder) ? documentedType(docblockAbove(binder), name) ?? valueStated(right) : OWN_LOCAL;
      }
    }
    return null;
  },
};

/** The hook `CallExtractionHooks.nearerReceiver`. */
export function phpNearerReceiver(site: Node, name: string): NearerReceiver | null {
  const head = receiverHead(name);
  const nearer = head ? nearerBinder(site, head, BINDERS) : null;
  return nearer === OWN_LOCAL ? null : nearer;
}
