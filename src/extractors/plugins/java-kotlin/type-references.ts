import type { Node, Tree } from "web-tree-sitter";
import type { Language, TypeReference } from "../../../types/analysis.js";
import { seesOuterTypeParameters } from "./type-bounds.js";
import { dropShadowed, emitParsed, lineOf, withTypeParameters } from "../../shared/type-ref-helpers.js";

/**
 * AST-level type-reference walker for Java / Kotlin: local variable
 * declarations, casts, object creation, and typed lambda parameters.
 */
export function extractJavaKotlinTypeReferences(
  tree: Tree,
  language: Language,
  filePath: string,
): TypeReference[] {
  const refs: TypeReference[] = [];
  if (!tree || !tree.rootNode) return refs;
  walkJavaLike(tree.rootNode, language, filePath, "(top-level)", undefined, refs, undefined);
  return refs;
}

function walkJavaLike(
  node: Node,
  language: Language,
  filePath: string,
  enclosing: string,
  enclosingClass: string | undefined,
  out: TypeReference[],
  /** Type parameters the enclosing declarations bind: placeholders, not project classes. */
  shadowed: ReadonlySet<string> | undefined,
): void {
  const t = node.type;
  // A nested class that is `static` (or implicitly so) sees none of its outer classes' type parameters.
  if (shadowed && CLASS_LIKE.has(t)) {
    let owner = node.parent;
    while (owner && !CLASS_LIKE.has(owner.type)) owner = owner.parent;
    if (owner && !seesOuterTypeParameters(node, owner, language === "kotlin" ? "kotlin" : "java")) shadowed = undefined;
  }
  if (GENERIC_SCOPES.has(t)) shadowed = withTypeParameters(shadowed, node);
  const mark = out.length;

  let here = enclosing;
  let hereClass = enclosingClass;
  if (t === "method_declaration" || t === "constructor_declaration") {
    const name = node.childForFieldName("name")?.text;
    if (name) here = name;
  } else if (t === "class_declaration" || t === "interface_declaration"
             || t === "enum_declaration" || t === "record_declaration") {
    const name = node.childForFieldName("name")?.text;
    if (name) { here = name; hereClass = name; }
  }

  if (t === "local_variable_declaration") {
    const typeNode = node.childForFieldName("type") ?? node.child(0);
    if (typeNode) {
      emitParsed(typeNode.text, language, "variable", filePath, lineOf(node), enclosing, enclosingClass, out);
    }
  }

  if (t === "cast_expression") {
    const typeNode = node.childForFieldName("type") ?? node.child(1);
    if (typeNode) {
      emitParsed(typeNode.text, language, "cast", filePath, lineOf(node), enclosing, enclosingClass, out);
    }
  }

  // Kotlin `x as com.example.Club` / `x as? Club`: the type after the `as` operator (a type written through its package counts as visible).
  if (t === "as_expression" && language === "kotlin") {
    const typeNode = node.namedChildren[node.namedChildren.length - 1];
    if (typeNode && node.namedChildCount > 1 && /type$/.test(typeNode.type)) {
      emitParsed(typeNode.text, language, "cast", filePath, lineOf(node), enclosing, enclosingClass, out);
    }
  }

  if (t === "object_creation_expression") {
    const typeNode = node.childForFieldName("type") ?? node.childForFieldName("constructor");
    if (typeNode) {
      emitParsed(typeNode.text, language, "instantiation", filePath, lineOf(node), enclosing, enclosingClass, out, "INFERRED");
    }
  }

  if (t === "lambda_expression") {
    const params = node.childForFieldName("parameters");
    if (params) {
      for (const p of params.children) {
        if (!p) continue;
        if (p.type === "formal_parameter" || p.type === "inferred_parameters") {
          const typeNode = p.childForFieldName("type");
          if (typeNode) {
            emitParsed(typeNode.text, language, "parameter", filePath, lineOf(p), enclosing, enclosingClass, out);
          }
        }
      }
    }
  }

  dropShadowed(out, mark, shadowed);

  for (const child of node.children) {
    if (child) walkJavaLike(child, language, filePath, here, hereClass, out, shadowed);
  }
}

const CLASS_LIKE: ReadonlySet<string> = new Set(["class_declaration", "interface_declaration", "enum_declaration", "record_declaration", "object_declaration"]);

const GENERIC_SCOPES: ReadonlySet<string> = new Set([
  "method_declaration", "constructor_declaration", "class_declaration", "interface_declaration", "record_declaration",
  "function_declaration", "object_declaration",
]);
