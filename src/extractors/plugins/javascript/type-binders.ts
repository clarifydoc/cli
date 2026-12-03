import type { Node } from "web-tree-sitter";
import { typeParameterNamesOf } from "../shared/type-parameter-bounds.js";

/**
 * The names a TypeScript type binds inside itself: `infer Player` in a conditional type and the key of a mapped
 * type (`[K in keyof T]`). Each is a placeholder in the type around it, like a type parameter's name.
 */
export function typeBinderNames(type: Node | null | undefined): string[] {
  if (!type) return [];
  const names: string[] = [];
  for (const n of type.descendantsOfType(["infer_type", "mapped_type_clause"])) {
    const name = n.type === "infer_type" ? n.namedChild(0)?.text : n.childForFieldName("name")?.text;
    if (name && /^[A-Za-z_$][\w$]*$/.test(name)) names.push(name);
  }
  return names;
}

/**
 * What a function declaration binds for the types it writes: its own type-parameter list and the binders inside
 * its parameter and return types.
 */
export function functionTypeNames(decl: Node): string[] | undefined {
  const names = [
    ...(typeParameterNamesOf(decl) ?? []),
    ...typeBinderNames(decl.childForFieldName("parameters")),
    ...typeBinderNames(decl.childForFieldName("return_type")),
  ];
  return names.length > 0 ? [...new Set(names)] : undefined;
}

/** A type alias's own list plus the binders anywhere in its value. */
export function aliasTypeNames(decl: Node): string[] | undefined {
  const names = [...(typeParameterNamesOf(decl) ?? []), ...typeBinderNames(decl.childForFieldName("value"))];
  return names.length > 0 ? [...new Set(names)] : undefined;
}
