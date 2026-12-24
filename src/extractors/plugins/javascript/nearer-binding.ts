import type { Node } from "web-tree-sitter";
import type { NearerReceiver } from "../../../types/language-plugin.js";
import { callChainText } from "../../shared/call-graph.js";
import { collectionElementText } from "../../shared/collection-element.js";
import { FUNCTION_BOUNDARIES, SYMBOL_BOUNDARIES, declarationAt, declaratorsIn, declaratorsOf, declaredIn, headBinds, parametersOnce, varsOf } from "./block-scope.js";
import { bareTypeName, expressionType, referenceTypeText } from "./di.js";
import { ELEMENT_CALLBACKS, KEEPS_ELEMENTS } from "./element-types.js";
import { memberChainText } from "./functions-classes.js";

/**
 * The binding nearest to a call on a name the function binds more than once: `tasks.forEach((task) => task.save())` inside
 * `run(task: Garage)` is a call on the callback's `task`. Read from the call upward, so only the scopes around it count.
 */

/** A scope that binds the name, and what it is: a callback's parameter, a declaration of a block or function, a loop head, a `catch`. */
interface Binder {
  kind: "param" | "declared" | "var" | "loop" | "catch";
  scope: Node;
}

const NAME = /^[A-Za-z_$][\w$]*$/;

/** The nearest binding of `name` around `site`, where another one of the same function (or of a function around it, up to the symbol the call belongs to) stands further out. */
function nearerBinder(site: Node, name: string): Binder | null {
  let nearest: Binder | null = null;
  for (let p = site.parent; p && p.type !== "program"; p = p.parent) {
    let kind: Binder["kind"] | null = null;
    let last = false;
    if (p.type === "statement_block" || p.type === "switch_body") {
      if (declaredIn(p).has(name)) kind = "declared";
    } else if (p.type === "for_statement" || p.type === "for_in_statement" || p.type === "catch_clause") {
      if (headBinds(p, name)) kind = p.type === "catch_clause" ? "catch" : "loop";
    } else if (FUNCTION_BOUNDARIES.has(p.type)) {
      last = SYMBOL_BOUNDARIES.has(p.type) || p.parent?.type === "variable_declarator";
      if (parametersOnce(p).has(name)) kind = "param";
      // A `var` of the function: one its own block declares was met on the way up.
      else if (varsOf(p).has(name) && !(nearest?.kind === "declared" && nearest.scope.parent?.id === p.id)) kind = "var";
    }
    if (kind) {
      if (nearest) return nearest;
      nearest = { kind, scope: p };
    }
    if (last) return null;
  }
  return null;
}

/** A written type without the `null` and `undefined` of its union; null where several members are left. */
function presentType(type: Node | null | undefined): Node | null {
  if (type?.type !== "union_type") return type ?? null;
  const members = type.namedChildren.filter((m) => m.type !== "comment" && m.text !== "null" && m.text !== "undefined");
  return members.length === 1 ? presentType(members[0]) : null;
}

/** The type `annotation` writes, where a member call can land on it. */
const statedType = (annotation: Node | null | undefined): NearerReceiver => {
  const written = presentType(annotation?.namedChild(0));
  const type = written ? referenceTypeText(written) : null;
  return type ? { type } : {};
};

/** The element of a collection the declaration of `name` states itself: `const signed = new Set<Club>()`, `let clubs: Club[]`. */
function declaredElement(site: Node, name: string): string | null {
  const declarator = declarationAt(site, name);
  if (declarator?.type !== "variable_declarator") return null;
  const written = presentType(declarator.childForFieldName("type")?.namedChild(0));
  if (written) return collectionElementText(written.text);
  const value = declarator.childForFieldName("value");
  const elements = value?.type === "new_expression" ? value.childForFieldName("type_arguments") : null;
  return elements ? collectionElementText(`${value!.childForFieldName("constructor")?.text}${elements.text}`) : null;
}

/** The collection `node` reads, as a source the linker types: a name, a member chain, a call; the steps that keep the elements left out. */
function collectionSource(node: Node | null): NearerReceiver {
  for (let hop = 0; node && hop < 6; hop++) {
    if (node.type === "parenthesized_expression" || node.type === "non_null_expression") {
      node = node.namedChild(0);
      continue;
    }
    const awaited: boolean = node.type === "await_expression";
    if (awaited) node = node.namedChild(0);
    if (node?.type === "call_expression" && !awaited) {
      const fn: Node | null = node.childForFieldName("function");
      const method = fn?.type === "member_expression" ? fn.childForFieldName("property")?.text : undefined;
      if (method && KEEPS_ELEMENTS.has(method)) {
        node = fn!.childForFieldName("object");
        continue;
      }
    }
    const element = node?.type === "identifier" && !awaited ? declaredElement(node, node.text) : null;
    if (element) return { type: element };
    const from = node && sourceText(node);
    return from ? { from, element: true, ...(awaited ? { awaited } : {}) } : {};
  }
  return {};
}

/** `node` as the linker reads a source (`localTypes[].from`), or null: one whose own first name a nearer binding holds is typed by no declaration it finds. */
function sourceText(node: Node): string | null {
  const text = node.type === "identifier" ? node.text
    : node.type === "member_expression" ? memberChainText(node)
      : node.type === "call_expression" ? callChainText(node, "typescript") : null;
  if (!text) return null;
  const head = text.split(/[.(]/)[0]!;
  return head !== "this" && NAME.test(head) && nearerBinder(node, head) ? null : text;
}

/** What the callback parameter `name` of `fn` is typed as: its annotation, or the element of the collection that hands it over. */
function parameterStated(fn: Node, name: string): NearerReceiver {
  const list = fn.childForFieldName("parameters") ?? fn.childForFieldName("parameter");
  const params = !list ? [] : list.type === "identifier" ? [list] : list.namedChildren.filter((c) => c.type !== "comment");
  const at = params.findIndex((p) => (p.childForFieldName("pattern") ?? p).text === name);
  if (at < 0) return {};
  const annotation = params[at]!.childForFieldName("type");
  if (annotation) return statedType(annotation);
  const call = fn.parent?.type === "arguments" && fn.parent.namedChildren.find((c) => c.type !== "comment")?.id === fn.id ? fn.parent.parent : null;
  const callee = call?.type === "call_expression" ? call.childForFieldName("function") : null;
  const method = callee?.type === "member_expression" ? callee.childForFieldName("property")?.text : undefined;
  if (!method || !ELEMENT_CALLBACKS.has(method) || at > (method === "sort" || method === "toSorted" ? 1 : 0)) return {};
  return collectionSource(callee!.childForFieldName("object"));
}

/** What the declaration of `name` states: its annotation, the class it constructs, a cast, or the call it is initialized from. */
function declarationStated(decls: readonly Node[], name: string): NearerReceiver {
  const own = decls.filter((d) => d.childForFieldName("name")?.text === name);
  if (own.length !== 1) return {};
  const annotation = own[0]!.childForFieldName("type");
  if (annotation) return statedType(annotation);
  let value = own[0]!.childForFieldName("value");
  if (value?.type === "new_expression") {
    const ctor = value.childForFieldName("constructor");
    const type = ctor ? bareTypeName(ctor.text) : "";
    return /^(?:[A-Za-z_$][\w$]*\.)*[A-Z][\w$]*$/.test(type) ? { type } : {};
  }
  const cast = expressionType(value);
  if (cast?.type) return cast.qualifier ? {} : { type: cast.type };
  const awaited = value?.type === "await_expression";
  if (awaited) value = value!.namedChild(0);
  const from = value?.type === "call_expression" ? sourceText(value) : null;
  return from ? { from, ...(awaited ? { awaited } : {}) } : {};
}

/** What a `for` head states of the variable `name` it binds. */
function loopStated(loop: Node, name: string): NearerReceiver {
  if (loop.type === "for_statement") {
    const init = loop.childForFieldName("initializer");
    return init ? declarationStated(init.namedChildren.filter((d) => d.type === "variable_declarator"), name) : {};
  }
  if (loop.childForFieldName("left")?.text !== name || loop.childForFieldName("operator")?.text !== "of") return {};
  return collectionSource(loop.childForFieldName("right"));
}

/** The hook `CallExtractionHooks.nearerReceiver`. */
export function nearerReceiver(site: Node, name: string): NearerReceiver | null {
  const head = name.slice(0, name.indexOf(".")).replace(/[?!]$/, "");
  if (head === "this" || !NAME.test(head)) return null;
  const binder = nearerBinder(site, head);
  if (!binder) return null;
  if (binder.kind === "param") return parameterStated(binder.scope, head);
  if (binder.kind === "loop") return loopStated(binder.scope, head);
  if (binder.kind === "catch") return {};
  return declarationStated(binder.kind === "var" ? declaratorsOf(binder.scope, true) : declaratorsIn(binder.scope), head);
}
