import type { Node } from "web-tree-sitter";
import { declaredBefore } from "../../shared/nearer-binder.js";

/** The names a Java local, field or constant declares; none for any other node. */
export const javaDeclaredNames = (node: Node): string[] =>
  node.type === "local_variable_declaration" || node.type === "field_declaration" || node.type === "constant_declaration"
    ? node.namedChildren.flatMap((c) => (c.type === "variable_declarator" ? [c.childForFieldName("name")?.text ?? ""] : [])) : [];

/** The node that declares the parameter `name` in the parameters of a method or a lambda, an `identifier` where it has no type; null where none has the name. */
function javaParameter(list: Node | null, name: string): Node | null {
  if (list?.type === "identifier") return list.text === name ? list : null;
  return list?.namedChildren.find((p) => {
    switch (p.type) {
      case "identifier":
        return p.text === name;
      case "formal_parameter":
        return p.childForFieldName("name")?.text === name;
      case "spread_parameter":
        return p.namedChildren.some((c) => c.type === "variable_declarator" && c.childForFieldName("name")?.text === name);
    }
    return false;
  }) ?? null;
}

/**
 * The node by which `scope` itself declares `name` for code inside its child `from`: a statement of the block before it, a loop,
 * `catch` or resource variable, a parameter; null where it does not. Members and pattern variables are the caller's to read.
 */
export function javaDeclarationAt(scope: Node, from: Node, name: string): Node | null {
  switch (scope.type) {
    case "block":
    case "constructor_body":
    case "switch_block_statement_group":
      return declaredBefore(scope, from, name, javaDeclaredNames);
    case "for_statement": {
      const init = scope.childForFieldName("init");
      return init && init.id !== from.id && javaDeclaredNames(init).includes(name) ? init : null;
    }
    case "enhanced_for_statement":
      return from.id === scope.childForFieldName("body")?.id && scope.childForFieldName("name")?.text === name ? scope : null;
    case "lambda_expression":
    case "method_declaration":
    case "constructor_declaration":
      return javaParameter(scope.childForFieldName("parameters"), name);
    case "catch_clause": {
      const caught = scope.namedChildren.find((c) => c.type === "catch_formal_parameter");
      return caught?.childForFieldName("name")?.text === name ? caught : null;
    }
    case "try_with_resources_statement":
      return from.id === scope.childForFieldName("body")?.id ? javaResource(scope, name) : null;
  }
  return null;
}

/** The resource `name` a `try` opens. */
export const javaResource = (statement: Node, name: string): Node | null =>
  statement.childForFieldName("resources")?.namedChildren.find((r) => r.childForFieldName("name")?.text === name) ?? null;
