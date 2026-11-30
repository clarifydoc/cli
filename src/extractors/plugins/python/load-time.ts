import type { Node } from "web-tree-sitter";
import { loadTimeNames, type LoadTimeSpec } from "../../shared/load-time-reads.js";

const SPEC: LoadTimeSpec = {
  children(node) {
    switch (node.type) {
      case "import_statement":
      case "import_from_statement":
      case "future_import_statement":
        return [];
      case "function_definition":
        // Default values and annotations run when `def` does; the body runs when the function is called.
        return [node.childForFieldName("parameters"), node.childForFieldName("return_type")].filter((n): n is Node => !!n);
      case "lambda":
        return [node.childForFieldName("parameters")].filter((n): n is Node => !!n);
      case "class_definition": {
        const name = node.childForFieldName("name");
        return node.namedChildren.filter((c) => !name || c.id !== name.id);
      }
      case "attribute": {
        const object = node.childForFieldName("object");
        return object ? [object] : [];
      }
      case "keyword_argument": {
        const value = node.childForFieldName("value");
        return value ? [value] : [];
      }
      case "assignment": {
        const left = node.childForFieldName("left");
        const plain = left && (left.type === "identifier" || left.type === "pattern_list" || left.type === "tuple_pattern");
        return node.namedChildren.filter((c) => !(plain && left && c.id === left.id));
      }
      default:
        return undefined;
    }
  },
  declarations(top) {
    const def = top.type === "decorated_definition" ? top.childForFieldName("definition") ?? top : top;
    const name = def.childForFieldName("name")?.text;
    return name && (def.type === "function_definition" || def.type === "class_definition") ? [{ name, node: def }] : [];
  },
  isName: (n) => n.type === "identifier",
};

/** The names a Python module reads while it loads (`loadTimeNames`): what its plain `import m` statements are checked against. */
export function pythonLoadTimeNames(root: Node): Set<string> {
  return loadTimeNames(root, SPEC);
}

/** Whether a `try` statement has an `except` clause for `ImportError` or `ModuleNotFoundError` (alone or in a tuple). */
export function catchesImportError(tryStatement: Node): boolean {
  return tryStatement.namedChildren.some((c) =>
    (c.type === "except_clause" || c.type === "except_group_clause") &&
    /(?<![\w.])(?:ImportError|ModuleNotFoundError)(?![\w])/.test(c.namedChildren.filter((k) => k.type !== "block").map((k) => k.text).join(" ")));
}
