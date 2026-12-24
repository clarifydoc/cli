import type { Node } from "web-tree-sitter";

/** `$this->players`, `$club->roster->players`: a property chain off a variable, spelled for `localTypes[].from`. */
export function propertyChainText(node: Node): string | null {
  const parts: string[] = [];
  let cur: Node | null = node;
  while (cur?.type === "member_access_expression" || cur?.type === "nullsafe_member_access_expression") {
    const name = cur.childForFieldName("name");
    if (name?.type !== "name") return null;
    parts.unshift(name.text);
    cur = cur.childForFieldName("object");
  }
  if (cur?.type !== "variable_name") return null;
  parts.unshift(cur.text.replace(/^\$/, ""));
  return parts.length >= 2 ? parts.join(".") : null;
}
