import type { Node } from "web-tree-sitter";

/** What a CommonJS assignment exports: `name` is the member, null for the module itself (`module.exports = …`). */
export interface CommonJsExport { name: string | null; value: Node }

/**
 * The export an assignment states: `module.exports = value` (the module itself, also through a chain:
 * `exports = module.exports = value`, `module.exports = exports = value`), `exports.kickOff = value` and
 * `module.exports.kickOff = value` (its member). Null for any other assignment, and for a chain of members only. The
 * caller asks at module level only: inside a bundle's wrapper `exports` is another module's.
 */
export function commonJsExport(assign: Node | null | undefined): CommonJsExport | null {
  let node: Node | null | undefined = assign;
  const targets: string[] = [];
  while (node?.type === "assignment_expression") {
    targets.push(node.childForFieldName("left")?.text.replace(/\s+/g, "") ?? "");
    node = node.childForFieldName("right");
  }
  if (!node || targets.length === 0) return null;
  if (targets.includes("module.exports")) return { name: null, value: node };
  const member = targets.length === 1 ? /^(?:module\.)?exports\.([A-Za-z_$][\w$]*)$/.exec(targets[0]!)?.[1] : undefined;
  return member ? { name: member, value: node } : null;
}
