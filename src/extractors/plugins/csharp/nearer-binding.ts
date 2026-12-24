import type { Node } from "web-tree-sitter";
import type { NearerReceiver } from "../../../types/language-plugin.js";
import { declaredBefore, nearerBinder, receiverHead, type BinderRules } from "../../shared/nearer-binder.js";
import { RULES, calleeOf, keptSource, lambdaParameters, parameterName } from "./element-types.js";
import { declaredLocals, iterationSource } from "./local-types.js";

/**
 * The binding nearest to a call on a name the member binds more than once: the parameter of a lambda, a `delegate` or a local
 * function, and what a block inside one declares. A lambda's parameter also hides a field or property of the class.
 */

const FUNCTIONS: ReadonlySet<string> = new Set(["method_declaration", "constructor_declaration", "local_function_statement", "operator_declaration", "lambda_expression", "anonymous_method_expression"]);
const LAMBDAS: ReadonlySet<string> = new Set(["lambda_expression", "anonymous_method_expression"]);

/** The source `node` spells, as the linker reads it; `{}` for one that starts with a name a nearer binding holds. */
function sourced(node: Node, element: boolean): NearerReceiver {
  const source = node.type === "identifier" ? { from: node.text } : iterationSource(node);
  const head = source ? /^\w+/.exec(source.from)?.[0] : undefined;
  if (!source || !head || (head !== "this" && nearerBinder(node, head, BINDERS))) return {};
  return { ...source, ...(element ? { element: true as const } : {}) };
}

/** What the lambda parameter at `at` is handed: the element of the collection its operator is called on. */
function handedTo(lambda: Node, at: number): NearerReceiver {
  const callee = calleeOf(lambda.parent);
  return callee && RULES.callbacks.get(callee.method)?.includes(at) ? sourced(keptSource(callee.receiver), true) : {};
}

/** The constructs whose own part, outside the statements in them, binds names for the whole of them. */
const HOLDERS: ReadonlySet<string> = new Set([
  "if_statement", "while_statement", "do_statement", "for_statement", "using_statement", "catch_clause", "switch_expression_arm",
  "expression_statement", "local_declaration_statement", "return_statement", "throw_statement", "yield_statement", "arrow_expression_clause",
]);
/** The statements of a block whose bindings go on after them: `if (x is not Club club) return; club.Rest();`. */
const LEAVES_BOUND: ReadonlySet<string> = new Set(["local_declaration_statement", "expression_statement", "if_statement"]);
/** Nodes with a scope of their own. */
const CLOSED: ReadonlySet<string> = new Set([...FUNCTIONS, "block", "switch_body", "switch_expression_arm", "catch_clause", "finally_clause"]);

/** The nodes that bind a name in the part of `node` that is no nested statement, by name: a declarator, `is T x`, `out T x`, `catch (T x)`. */
function ownBindings(node: Node): Map<string, Node> {
  const out = new Map<string, Node>();
  const stack = [node];
  while (stack.length > 0) {
    const at = stack.pop()!;
    if (at.type === "variable_declarator" || at.type === "declaration_pattern" || at.type === "declaration_expression" || at.type === "catch_declaration") {
      const name = at.childForFieldName("name");
      if (name?.type === "identifier") out.set(name.text, at);
    }
    stack.push(...at.namedChildren.filter((child) => !CLOSED.has(child.type) && !child.type.endsWith("_statement")));
  }
  return out;
}

const boundNames = (child: Node): Iterable<string> => (CLOSED.has(child.type) || child.type.endsWith("_statement") ? [] : ownBindings(child).keys());
const leftBound = (child: Node): Iterable<string> => (LEAVES_BOUND.has(child.type) ? ownBindings(child).keys() : boundNames(child));

/** What the node `binding` states of `name`: the type written there, or what the initializer reads. */
function statedBy(binding: Node, name: string): NearerReceiver {
  if (binding.type !== "variable_declarator") {
    const type = binding.childForFieldName("type");
    return type && type.type !== "implicit_type" ? { type: type.text } : {};
  }
  const statement = binding.parent!.parent!;
  const facts = declaredLocals(statement).filter((l) => l.name === name);
  const fact = facts.length === 1 ? facts[0]! : null;
  if (!fact || fact.fromIndex !== undefined || fact.qualifier) return {};
  if (fact.type) return { type: fact.type };
  const head = /^\w+/.exec(fact.from ?? "")?.[0];
  if (!fact.from || !head || (head !== "this" && nearerBinder(statement, head, BINDERS))) return {};
  return { from: fact.from, ...(fact.awaited ? { awaited: true as const } : {}), ...(fact.member ? { member: true as const } : {}) };
}

const BINDERS: BinderRules<NearerReceiver> = {
  functions: FUNCTIONS,
  hidesMembers: LAMBDAS,
  declaresMember(scope, name) {
    return scope.type === "declaration_list" && !!declaredBefore(scope, null, name, (m) => {
      if (m.type === "property_declaration") return [m.childForFieldName("name")?.text ?? ""];
      const declaration = m.type === "field_declaration" ? m.namedChildren.find((c) => c.type === "variable_declaration") : null;
      return declaration?.namedChildren.flatMap((d) => (d.type === "variable_declarator" ? [d.childForFieldName("name")?.text ?? ""] : [])) ?? [];
    });
  },
  bindingAt(scope, from, name) {
    if (FUNCTIONS.has(scope.type)) {
      const parameters = LAMBDAS.has(scope.type) ? lambdaParameters(scope) : scope.childForFieldName("parameters")?.namedChildren ?? [];
      const at = parameters.findIndex((p) => parameterName(p) === name);
      if (at < 0) {
        // `club => club is Winner winner && winner.Rest()`: a lambda's expression binds for the lambda.
        const body = LAMBDAS.has(scope.type) ? scope.childForFieldName("body") : null;
        const binding = body && !CLOSED.has(body.type) ? declaredBefore(scope, null, name, boundNames) : null;
        return binding && statedBy(ownBindings(binding).get(name)!, name);
      }
      const type = parameters[at]!.childForFieldName("type");
      return type ? (type.text === "dynamic" ? {} : { type: type.text }) : LAMBDAS.has(scope.type) ? handedTo(scope, at) : {};
    }
    if (scope.type === "foreach_statement") {
      const left = scope.childForFieldName("left");
      if (left?.type !== "identifier" || left.text !== name || from.id !== scope.childForFieldName("body")?.id) return null;
      const type = scope.childForFieldName("type");
      const right = scope.childForFieldName("right");
      return type && type.type !== "implicit_type" ? { type: type.text } : right ? sourced(right, true) : {};
    }
    const statements = scope.type === "block" || scope.type === "switch_section";
    if (!statements && !HOLDERS.has(scope.type)) return null;
    const holder = declaredBefore(scope, statements ? from : null, name, statements ? leftBound : boundNames);
    return holder && statedBy(ownBindings(holder).get(name)!, name);
  },
};

/** The hook `CallExtractionHooks.nearerReceiver`. */
export function csharpNearerReceiver(site: Node, name: string): NearerReceiver | null {
  const head = receiverHead(name);
  return head ? nearerBinder(site, head, BINDERS) : null;
}
