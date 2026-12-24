import type { TSNode } from "../../../parsers/parser-manager.js";
import type { NearerReceiver } from "../../../types/language-plugin.js";
import { bindsTwice, declaredBefore, nearerBinder, receiverHead, type BinderRules } from "../../shared/nearer-binder.js";
import type { PatternCallName } from "../shared/antlr-calls.js";
import { namedChildren } from "../shared/ts-nodes.js";
import { objcType } from "./receivers.js";

/**
 * The binding nearest to a send on a name the method binds more than once: a block's parameter, a `for … in` variable, what a
 * `@catch` takes, a local. Each writes its type; `id` and `__auto_type` state none.
 */

const FUNCTIONS: ReadonlySet<string> = new Set(["method_definition", "function_definition", "block_literal"]);
/** The nodes that write a type and the names of it: a parameter, a local's declaration, a `for` head, a `@catch`'s type. */
const DECLARING: ReadonlySet<string> = new Set(["parameter_declaration", "declaration", "for_statement", "type_name"]);

/** The identifier a declarator declares (`*club`, `club = nil`); null for a function's or a block variable's. */
function declared(node: TSNode): TSNode | null {
  let at: TSNode | null = node;
  while (at && at.type !== "identifier") at = at.type === "pointer_declarator" || at.type === "init_declarator" ? at.namedChild(0) : null;
  return at;
}

/** The identifiers `node` declares by the type it writes first. */
function declaredBy(node: TSNode): TSNode[] {
  if (!DECLARING.has(node.type)) return [];
  const children = namedChildren(node);
  // `for (club in clubs)` and `for (i = 0; …)` declare nothing: a type comes first.
  const type = children.findIndex((c) => /(?:_specifier|^type_identifier|^primitive_type)$/.test(c.type) && c.type !== "storage_class_specifier");
  const names = type < 0 ? [] : children.slice(type + 1);
  return (node.type === "for_statement" ? names.slice(0, 1) : names).flatMap((c) => declared(c) ?? []);
}

const namesOf = (node: TSNode): string[] =>
  node.type === "method_parameter" ? namedChildren(node).filter((c) => c.type === "identifier").map((c) => c.text) : declaredBy(node).map((n) => n.text);

/** What `declaration` states of `name`: the type written before its first name. */
function stated(declaration: TSNode, name: string): NearerReceiver | null {
  const names = declaredBy(declaration);
  if (!names.some((n) => n.text === name)) return null;
  const type = objcType(declaration.text.slice(0, names[0]!.startIndex - declaration.startIndex).replace(/^for\s*\(/, ""));
  return type ? { type } : {};
}

const BINDERS: BinderRules<NearerReceiver> = {
  functions: FUNCTIONS,
  bindsAgain: (scope, name) => bindsTwice(scope, name, namesOf),
  bindingAt(scope, from, name) {
    switch (scope.type) {
      case "method_definition": {
        const parameter = namedChildren(scope).find((c) => c.type === "method_parameter" && namesOf(c).includes(name));
        const type = parameter && objcType(namedChildren(parameter).find((c) => c.type === "method_type")?.text.replace(/^\(|\)$/g, ""));
        return parameter ? (type ? { type } : {}) : null;
      }
      case "function_definition":
      case "block_literal": {
        const list = (scope.type === "block_literal" ? scope : scope.childForFieldName("declarator"))?.descendantsOfType("parameter_list")[0];
        for (const parameter of list && list.endIndex <= from.startIndex ? namedChildren(list) : []) {
          const found = stated(parameter, name);
          if (found) return found;
        }
        return null;
      }
      case "for_statement": {
        if (from.type === "declaration") return null;
        const head = namedChildren(scope).find((c) => c.type === "declaration");
        return head ? stated(head, name) : from.id === scope.namedChild(scope.namedChildCount - 1)?.id ? stated(scope, name) : null;
      }
      case "catch_clause": {
        const caught = namedChildren(scope).find((c) => c.type === "type_name");
        return caught ? stated(caught, name) : null;
      }
      case "compound_statement": {
        const local = declaredBefore(scope, from, name, (statement) => (statement.type === "declaration" ? namesOf(statement) : []));
        return local && stated(local, name);
      }
    }
    return null;
  },
};

/** What the nearest binding of the name a send's receiver starts with states, where it is not the method's only one. */
export function objcNearerReceiver(site: TSNode, call: PatternCallName): NearerReceiver | null {
  if (call.receiverType || call.receiverCut) return null;
  const head = call.name.includes(".") ? receiverHead(call.name) : null;
  if (!head) return null;
  // `[self.club sign]` is named `club.sign`, a property's own send.
  let receiver: TSNode | null = site;
  while (receiver?.type === "message_expression") receiver = receiver.childForFieldName("receiver");
  return receiver?.type === "identifier" && receiver.text === head ? nearerBinder(site, head, BINDERS) : null;
}
