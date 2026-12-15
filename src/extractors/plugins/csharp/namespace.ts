import type { Node, Tree } from "web-tree-sitter";
import type { PackageBlock } from "../../../types/analysis.js";

/**
 * The namespace a C# file declares its types in: `namespace League.Clubs;`
 * or the first `namespace League { namespace Clubs { … } }` block, nested
 * blocks joined. Null for the global namespace.
 */
export function extractCsharpNamespace(tree: Tree): string | null {
  const parts: string[] = [];
  let parent: Node = tree.rootNode;
  for (;;) {
    const ns = parent.namedChildren.find((n) => n?.type === "namespace_declaration" || n?.type === "file_scoped_namespace_declaration");
    const name = ns?.childForFieldName("name")?.text;
    if (!ns || !name) break;
    parts.push(name.replace(/\s+/g, ""));
    const body = ns.childForFieldName("body");
    if (!body) break;
    parent = body;
  }
  return parts.length > 0 ? parts.join(".") : null;
}

/**
 * Each namespace block of a file that declares more than one (`namespace League.Garage { … } namespace League.Core
 * { … }`, or `namespace League { … namespace Inner { … } }`), enclosing names joined, with its 1-based lines: a
 * class's namespace is the innermost block holding it, where `extractCsharpNamespace` names only the first chain.
 * Empty for a file of one namespace or none. Only namespace nodes are entered.
 */
export function extractCsharpPackageBlocks(tree: Tree): PackageBlock[] {
  const out: PackageBlock[] = [];
  const walk = (parent: Node, prefix: string): void => {
    for (const ns of parent.namedChildren) {
      if (ns?.type !== "namespace_declaration" && ns?.type !== "file_scoped_namespace_declaration") continue;
      const name = ns.childForFieldName("name")?.text.replace(/\s+/g, "");
      if (!name) continue;
      const full = prefix ? `${prefix}.${name}` : name;
      // A file-scoped namespace (`namespace League;`) holds the rest of the file.
      const end = ns.type === "file_scoped_namespace_declaration" ? tree.rootNode.endPosition.row : ns.endPosition.row;
      out.push({ name: full, line: ns.startPosition.row + 1, endLine: end + 1 });
      const body = ns.childForFieldName("body");
      if (body) walk(body, full);
    }
  };
  walk(tree.rootNode, "");
  return out.length > 1 ? out : [];
}
