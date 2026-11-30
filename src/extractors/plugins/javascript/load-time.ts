import type { Node } from "web-tree-sitter";
import { loadTimeNames, type LoadTimeSpec } from "../../shared/load-time-reads.js";

const FUNCTIONS: ReadonlySet<string> = new Set([
  "function_declaration", "generator_function_declaration", "function_expression", "function", "generator_function", "arrow_function",
]);
const CLASSES: ReadonlySet<string> = new Set(["class_declaration", "class", "abstract_class_declaration"]);
/** Syntax that names types only: nothing in it is read at run time. */
const TYPE_ONLY: ReadonlySet<string> = new Set([
  "import_statement", "type_alias_declaration", "interface_declaration", "type_annotation", "type_arguments",
  "type_parameters", "type_query", "implements_clause", "ambient_declaration",
]);
const FIELDS: ReadonlySet<string> = new Set(["public_field_definition", "field_definition"]);

/**
 * A function written where it may run at once: `(() => …)()`, `(function () { … })()`, `new Promise((resolve) => …)`, and
 * any argument of a call (`names.map((n) => makePlayer(n))`, `register(() => …)`). The callee is not told apart — an iterator
 * runs its callback right away, a registrar may not — because a wrong "late" verdict hides a cycle that fails at load,
 * while a wrong "load-time" one only keeps it listed. The walk reaches such a function only when the call around it is read at load.
 */
function runsAtOnce(fn: Node): boolean {
  let outer: Node = fn;
  while (outer.parent?.type === "parenthesized_expression") outer = outer.parent;
  const parent = outer.parent;
  if (!parent) return false;
  if (parent.type === "call_expression" && parent.childForFieldName("function")?.id === outer.id) return true;
  return parent.type === "arguments" && (parent.parent?.type === "new_expression" || parent.parent?.type === "call_expression");
}

function declaredValue(top: Node): Array<{ name: string; node: Node }> {
  const out: Array<{ name: string; node: Node }> = [];
  const add = (name: string | undefined, node: Node | null | undefined): void => {
    if (name && node) out.push({ name, node });
  };
  const decl = top.type === "export_statement" ? top.childForFieldName("declaration") ?? top : top;
  if (FUNCTIONS.has(decl.type) || CLASSES.has(decl.type)) add(decl.childForFieldName("name")?.text, decl);
  else if (decl.type === "lexical_declaration" || decl.type === "variable_declaration") {
    for (const d of decl.namedChildren) {
      if (d.type !== "variable_declarator") continue;
      const value = d.childForFieldName("value");
      const name = d.childForFieldName("name");
      // An object literal is a namespace of functions: `api.load()` at the top level runs `load`'s body, so reading `api` reads them all.
      if (value && name?.type === "identifier" && (FUNCTIONS.has(value.type) || CLASSES.has(value.type) || value.type === "object")) add(name.text, value);
    }
  }
  return out;
}

const SPEC: LoadTimeSpec = {
  children(node) {
    const t = node.type;
    if (TYPE_ONLY.has(t)) return [];
    if (FUNCTIONS.has(t)) return runsAtOnce(node) ? undefined : [];
    if (t === "method_definition") {
      // Decorators and a computed key run when the class is defined; the parameters and body run when it is called.
      const name = node.childForFieldName("name");
      return node.namedChildren.filter((c) => c.type === "decorator" || (name && c.id === name.id && c.type === "computed_property_name"));
    }
    if (FIELDS.has(t)) {
      // An instance field's initializer runs per instance; a static one runs when the class is defined.
      if (node.children.some((c) => c.type === "static")) return node.namedChildren.filter((c) => c.type !== "type_annotation");
      return node.namedChildren.filter((c) => c.type === "decorator");
    }
    if (CLASSES.has(t)) {
      const name = node.childForFieldName("name");
      return node.namedChildren.filter((c) => !name || c.id !== name.id);
    }
    if (t === "variable_declarator") {
      const name = node.childForFieldName("name");
      return name?.type === "identifier" ? node.namedChildren.filter((c) => c.id !== name.id && c.type !== "type_annotation") : undefined;
    }
    return undefined;
  },
  declarations: declaredValue,
  isName: (n) => n.type === "identifier" || n.type === "shorthand_property_identifier",
};

/** The names a script-family module reads while it loads (`loadTimeNames`): what its static imports are checked against. */
export function jsLoadTimeNames(root: Node): Set<string> {
  return loadTimeNames(root, SPEC);
}
