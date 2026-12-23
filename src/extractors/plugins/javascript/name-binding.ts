import type { Node } from "web-tree-sitter";
import type { DeclarationSpan } from "../../../types/analysis.js";
import { bindingAt, spanOf } from "./block-scope.js";

/**
 * `CallInfo.declaredAt`: where the one declaration a called name is bound to stands, stated only where the file declares a
 * function of that name elsewhere too. Line spans and wrapper shapes guess which of several namesakes a call means; the scopes
 * of the syntax tree say it. A minified bundle, whose every scope reuses the same few letters, is where it matters most.
 */

/** Values that make the name they are bound to a function of the file: written in place, or through a call that wraps one (`useCallback(() => …)`). */
const FUNCTION_VALUES: ReadonlySet<string> = new Set(["arrow_function", "function_expression", "generator_function", "class"]);
const CALLABLE_VALUES: ReadonlySet<string> = new Set([...FUNCTION_VALUES, "call_expression"]);
const IMPORTED: ReadonlySet<string> = new Set(["import_specifier", "import_clause", "namespace_import"]);
const DECLARATIONS = [...IMPORTED, "function_declaration", "generator_function_declaration", "class_declaration", "abstract_class_declaration", "variable_declarator", "assignment_expression", "export_specifier"];

interface TreeNames {
  /** Per name, the declarations that may be listed as a function or class of it (node ids); an import and an export's new name (`export { lap as race }`) too. */
  declared: Map<string, Set<number>>;
  /** Per name, the assignments that give it a function written in place (`lap = function () {}`): it stands apart from the declaration. */
  assigned: Map<string, Node[]>;
  /** Per name, the assignments that load a module into it (`Card = require("card").Card`). */
  loaded: Map<string, Node[]>;
  /** `assigned` and `loaded` by the binding each writes (its node id), per name: read on the first call of the name, as a bundle has as many calls as writes. */
  writes: Map<string, Map<number, { functions: Node[]; module: boolean }>>;
}
/** Per tree, dropped with it. */
const memos = new WeakMap<object, TreeNames>();

function fileNames(node: Node): TreeNames {
  const known = memos.get(node.tree);
  if (known) return known;
  const out: TreeNames = { declared: new Map(), assigned: new Map(), loaded: new Map(), writes: new Map() };
  memos.set(node.tree, out);
  for (const d of node.tree.rootNode.descendantsOfType(DECLARATIONS)) {
    if (d.type === "assignment_expression") {
      const left = d.childForFieldName("left");
      const right = d.childForFieldName("right");
      const into = left?.type !== "identifier" || !right ? null : FUNCTION_VALUES.has(right.type) ? out.assigned : loads(right) ? out.loaded : null;
      if (!into) continue;
      const list = into.get(left!.text);
      if (list) list.push(d);
      else into.set(left!.text, [d]);
      continue;
    }
    if (d.type === "variable_declarator" && !CALLABLE_VALUES.has(d.childForFieldName("value")?.type ?? "")) continue;
    // An import declares its local name: `t` of `{ lap as t }`, else `lap`, and the clause's own (`import kit from …`).
    const name = IMPORTED.has(d.type) ? d.childForFieldName("alias") ?? d.childForFieldName("name") ?? d.namedChildren.find((c) => c.type === "identifier") : d.childForFieldName(d.type === "export_specifier" ? "alias" : "name");
    if (!name || (name.type !== "identifier" && name.type !== "type_identifier")) continue;
    const ids = out.declared.get(name.text);
    if (ids) ids.add(d.id);
    else out.declared.set(name.text, new Set([d.id]));
  }
  return out;
}

/** What the statements that write `name` give each binding of it. */
function writesOf(names: TreeNames, name: string): Map<number, { functions: Node[]; module: boolean }> {
  const known = names.writes.get(name);
  if (known) return known;
  const out = new Map<number, { functions: Node[]; module: boolean }>();
  names.writes.set(name, out);
  for (const [list, module] of [[names.assigned.get(name), false], [names.loaded.get(name), true]] as const) {
    for (const a of list ?? []) {
      const bound = bindingAt(a, name);
      if (!bound) continue;
      const to = out.get(bound.id) ?? { functions: [], module: false };
      if (module) to.module = true;
      else to.functions.push(a);
      out.set(bound.id, to);
    }
  }
  return out;
}

/** What a module loaded in place is bound through: `require("./club").Club`, `await import("./club")`, `lazy(() => import("./club"))`. */
const LOADERS: ReadonlySet<string> = new Set(["call_expression", "member_expression", "await_expression"]);
/**
 * A loader's call: by its name, any bare function a bundle names it (`_dereq_("./club")`, `e("../club")`) given a relative path, or a
 * test runner's member of the name (`jest.requireActual("./club")`, `await importOriginal()`).
 */
const LOADS = /(?:^|[^\w$.])(?:(?:require|import|_dereq_|__\w+_require__)\(|[\w$]+\(["'`]\.\.?\/)|\.(?:require|import)(?:Actual|Mock)[<(]|(?:^|[^\w$.])importOriginal[<(]/;

/** Whether a value is what a module exports: another file's function, or in a bundle one of this very file. */
function loads(value: Node | null): boolean {
  return !!value && LOADERS.has(value.type) && LOADS.test(value.text.slice(0, 200));
}

/**
 * The hook `CallExtractionHooks.declaredAt`: the span of the declaration (or parameter) `name` is bound to at `site`, or of
 * the one assignment that gives that binding a function. Null where the file has no other function or import of that name, no one
 * declaration binds it, it is a loaded module's, or several assignments write it.
 */
export function declaredAt(site: Node, name: string): DeclarationSpan | null {
  if (!/^[\w$]+$/.test(name)) return null;
  const names = fileNames(site);
  const ids = names.declared.get(name);
  const written = names.assigned.get(name);
  if (!ids && !written) return null;
  const bound = bindingAt(site, name);
  if (!bound || (bound.type === "variable_declarator" && loads(bound.childForFieldName("value")))) return null;
  const writes = writesOf(names, name).get(bound.id);
  if (writes?.module) return null;
  const mine = writes?.functions ?? [];
  if (mine.length > 1 || (mine.length === 1 && ids?.has(bound.id))) return null;
  const others = (ids?.size ?? 0) - (ids?.has(bound.id) ? 1 : 0) + (written?.length ?? 0) - mine.length;
  return others > 0 ? spanOf(mine[0] ?? bound) : null;
}

/** `declaredAt` as the field of a call row a reader builds itself (`mutationFn: save`, `{ save }`). */
export function declaredField(site: Node, name: string): { declaredAt?: DeclarationSpan } {
  const at = declaredAt(site, name);
  return at ? { declaredAt: at } : {};
}
