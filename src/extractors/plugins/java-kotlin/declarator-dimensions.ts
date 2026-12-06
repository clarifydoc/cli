import type { Node } from "web-tree-sitter";

/** The C-style brackets a Java declarator writes after the name (`int counts[]` → `[]`), spaces dropped; empty without them. */
export function declaratorDimensions(declarator: Node): string {
  return declarator.children.find((c) => c.type === "dimensions")?.text.replace(/\s+/g, "") ?? "";
}
