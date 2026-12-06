import type { Tree } from "web-tree-sitter";

/**
 * The names of the classes a Kotlin file declares inside a function body or lambda (`test("x") { data class Config(..) }`):
 * each is the type its own file's bare name means within that body, and no other file's class of the name is.
 * Sorted, empty when the file declares none.
 */
export function kotlinLocalTypeNames(tree: Tree): string[] {
  const names = new Set<string>();
  for (const decl of tree.rootNode.descendantsOfType(["class_declaration", "object_declaration"])) {
    const scope = decl.parent?.type;
    if (scope !== "statements" && scope !== "lambda_literal" && scope !== "function_body") continue;
    const name = decl.childForFieldName("name")?.text ?? decl.children.find((c) => c.type === "type_identifier" || c.type === "simple_identifier")?.text;
    if (name && /^[A-Za-z_]\w*$/.test(name)) names.add(name);
  }
  return [...names].sort();
}
