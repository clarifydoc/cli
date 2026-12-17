import type { Node } from "web-tree-sitter";
import type { FunctionInfo } from "../../../types/analysis.js";

/**
 * `FunctionInfo.onlyCalled`: an inner function its declarer does nothing with but call. The linker reads a call of a
 * parameter named like an inner function as that function where it may be handed there; one that is never a value is
 * handed nowhere. The statement is an allow-list: every mention of the name in the declaring function is read, and one
 * that is anything but a plain call of its own body (a value, a store, a second binding, a call in a nested callback
 * that may be handed on in its place, `report={() => report()}`) leaves the function unmarked.
 */

const FUNCTIONS: ReadonlySet<string> = new Set([
  "function_declaration", "generator_function_declaration", "function_expression", "function", "generator_function",
  "arrow_function", "method_definition", "class_static_block",
]);
const DECLARATIONS: ReadonlySet<string> = new Set(["function_declaration", "generator_function_declaration"]);
const MENTIONS = ["identifier", "shorthand_property_identifier", "shorthand_property_identifier_pattern"];

/** The nearest function, method or static block `node` is written in. */
function functionAround(node: Node): Node | null {
  let p = node.parent;
  while (p && !FUNCTIONS.has(p.type)) p = p.parent;
  return p;
}

/** The function a mention declares: a `function` declaration's name, or a declarator's binding of an unnamed function written in place. */
function declaredBy(mention: Node): Node | null {
  const parent = mention.parent;
  if (!parent || parent.childForFieldName("name")?.id !== mention.id) return null;
  if (DECLARATIONS.has(parent.type)) return parent;
  const value = parent.type === "variable_declarator" ? parent.childForFieldName("value") : null;
  return value && FUNCTIONS.has(value.type) && !value.childForFieldName("name") ? value : null;
}

/** The functions written inside another by their lines, whose name a parameter of the file binds. */
function handedNames(functions: readonly FunctionInfo[]): FunctionInfo[] {
  const bound = new Set<string>();
  for (const f of functions) for (const p of f.params) for (const name of p.name.match(/[A-Za-z_$][\w$]*/g) ?? []) bound.add(name);
  if (bound.size === 0) return [];
  const inner: FunctionInfo[] = [];
  let end = 0;
  for (const f of [...functions].sort((a, b) => a.line - b.line || b.endLine - a.endLine || (a.column ?? 0) - (b.column ?? 0))) {
    if (f.endLine <= end && bound.has(f.name)) inner.push(f);
    end = Math.max(end, f.endLine);
  }
  return inner;
}

/** Marks the inner functions of a file that are only ever called (`FunctionInfo.onlyCalled`); none in a file that does not parse whole. */
export function markOnlyCalled(root: Node, functions: readonly FunctionInfo[]): void {
  const inner = handedNames(functions);
  if (inner.length === 0 || root.hasError) return;
  const mentions = new Map<string, Node[]>(inner.map((f) => [f.name, []]));
  for (const node of root.descendantsOfType(MENTIONS)) if (node) mentions.get(node.text)?.push(node);
  const key = (name: string, line: number, column: number | undefined): string => `${name}\0${line}\0${column}`;
  const only = new Set<string>();
  for (const [name, sites] of mentions) {
    for (let at = 0; at < sites.length; at++) {
      const fn = declaredBy(sites[at]!);
      const around = fn && functionAround(fn);
      if (!fn || !around) continue;
      const called = (site: Node): boolean => {
        const call = site.parent;
        if (call?.type !== "call_expression" || call.childForFieldName("function")?.id !== site.id) return false;
        const by = functionAround(site)?.id;
        return by === around.id || by === fn.id;
      };
      // The mentions are in source order: those of the declaring function stand around this one.
      let held = true;
      for (let i = at - 1; held && i >= 0 && sites[i]!.startIndex >= around.startIndex; i--) held = called(sites[i]!);
      for (let i = at + 1; held && i < sites.length && sites[i]!.endIndex <= around.endIndex; i++) held = called(sites[i]!);
      if (held) only.add(key(name, fn.startPosition.row + 1, fn.startPosition.column));
    }
  }
  for (const f of inner) if (only.has(key(f.name, f.line, f.column))) f.onlyCalled = true;
}
