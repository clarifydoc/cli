import type { Node, Tree } from "web-tree-sitter";
import type { CallInfo, FileAnalysis } from "../../../types/analysis.js";
import { getNameFromNode } from "../../shared/node-helpers.js";

/** What gives a Kotlin name a meaning nearer than a package: every form that declares or imports one. */
const BINDERS = [
  "parameter", "class_parameter", "parameter_with_optional_type", "variable_declaration", "catch_block", "enum_entry",
  "class_declaration", "object_declaration", "companion_object", "type_parameter", "import_header",
];
const PATH = /^[a-z_]\w*(?:\.\w+)+$/;
const PACKAGE_NAME = /^[a-z_]\w*$/;

/** The simple name a binder declares: its first direct name child, or an import's alias or last name. */
function boundName(node: Node): string | null {
  if (node.type === "import_header") {
    const alias = node.namedChildren.find((c) => c.type === "import_alias");
    if (alias) return alias.namedChildren[0]?.text ?? null;
    return node.namedChildren.some((c) => c.type === "wildcard_import") ? null : node.namedChildren.find((c) => c.type === "identifier")?.text.split(".").pop() ?? null;
  }
  return node.namedChildren.find((c) => c.type === "simple_identifier" || c.type === "type_identifier")?.text ?? getNameFromNode(node);
}

/**
 * `FileAnalysis.packageHeads` of a Kotlin file: the first names of the dotted paths it calls through (`com.example.league.whistle(1)`,
 * `league.Kit(3)`) that nothing in the file binds — no parameter, local, lambda or catch name, property, class or import. A path of
 * two names (`clubs.save()`) is mostly a member call on an inherited value, so its head counts only as the root of the file's own package.
 */
export function kotlinPackageHeads(tree: Tree, analysis: FileAnalysis): string[] {
  const root = analysis.packageName?.split(".")[0];
  const heads = new Set<string>();
  const note = (calls: readonly CallInfo[]): void => {
    for (const { name } of calls) {
      if (!PATH.test(name)) continue;
      const parts = name.split(".");
      if (parts[0] === root || (parts.length > 2 && parts.slice(0, -1).every((p) => PACKAGE_NAME.test(p)))) heads.add(parts[0]!);
    }
  };
  for (const fn of analysis.functions) note(fn.calls);
  for (const cls of analysis.classes) for (const m of cls.methods) note(m.calls);
  // `it` is what a lambda without a named parameter is handed.
  for (const own of ["this", "super", "it"]) heads.delete(own);
  if (heads.size === 0) return [];
  for (const node of tree.rootNode.descendantsOfType(BINDERS)) {
    const name = boundName(node!);
    if (name) heads.delete(name.replace(/`/g, ""));
  }
  return [...heads].sort();
}
