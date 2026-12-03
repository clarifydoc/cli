import type { Node, Tree } from "web-tree-sitter";
import type { TypeReference } from "../../../types/analysis.js";
import { dropShadowed, emitParsed, lineOf, withTypeParameters } from "../../shared/type-ref-helpers.js";

/**
 * AST-level type-reference walker for Python: annotated assignments
 * (`x: User = ...`).
 */
export function extractPythonTypeReferences(
  tree: Tree,
  filePath: string,
): TypeReference[] {
  const refs: TypeReference[] = [];
  if (!tree || !tree.rootNode) return refs;
  walkPython(tree.rootNode, filePath, "(top-level)", undefined, refs, undefined);
  return refs;
}

function walkPython(
  node: Node,
  filePath: string,
  enclosing: string,
  enclosingClass: string | undefined,
  out: TypeReference[],
  /** PEP 695 type parameters the enclosing definitions bind: placeholders, not project classes. */
  shadowed: ReadonlySet<string> | undefined,
): void {
  const t = node.type;
  if (t === "function_definition" || t === "class_definition") shadowed = withTypeParameters(shadowed, node);
  const mark = out.length;

  let here = enclosing;
  let hereClass = enclosingClass;
  if (t === "function_definition") {
    const name = node.childForFieldName("name")?.text;
    if (name) here = name;
  } else if (t === "class_definition") {
    const name = node.childForFieldName("name")?.text;
    if (name) { here = name; hereClass = name; }
  }

  if (t === "assignment") {
    const typeNode = node.childForFieldName("type");
    if (typeNode) {
      const nameNode = node.childForFieldName("left");
      emitParsed(typeNode.text, "python", "variable", filePath, lineOf(node),
        nameNode ? (enclosing === "(top-level)" ? nameNode.text : `${enclosing}.${nameNode.text}`) : enclosing,
        enclosingClass, out);
    }
  }

  dropShadowed(out, mark, shadowed);

  for (const child of node.children) {
    if (child) walkPython(child, filePath, here, hereClass, out, shadowed);
  }
}
