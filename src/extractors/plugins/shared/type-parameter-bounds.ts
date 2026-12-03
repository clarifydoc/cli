import type { Node } from "web-tree-sitter";

/**
 * The bound a type written as a bare type-parameter letter stands for, else the type unchanged.
 * `bounds` maps each letter in scope to its (first) bound, or `null` for an unbounded letter.
 */
export function boundedType(type: string | null | undefined, bounds: ReadonlyMap<string, string | null>): string | null | undefined {
  if (!type || bounds.size === 0) return type;
  const key = type.trim().replace(/\?$/, "");
  return bounds.has(key) ? (bounds.get(key) ?? type) : type;
}

/** A bound that is itself another type parameter of the member names no class: the letter stays untyped. */
export function dropLetterBounds(bounds: Map<string, string | null>): void {
  for (const [name, bound] of bounds) if (bound !== null && bounds.has(bound.replace(/\?$/, ""))) bounds.set(name, null);
}

const TYPE_PARAMETER_LISTS: ReadonlySet<string> = new Set(["type_parameters", "type_parameter_list"]);
const NAME_NODE = /(?:^|_)identifier$/;

/**
 * The names the type-parameter list a declaration node carries binds (`function pick<Player>`, `class Squad[Car]`,
 * Java `<Player> void pick`, C# `Pick<Player>`), for `FunctionInfo.typeParameterNames` / `ClassInfo.typeParameterNames`.
 * Undefined when the declaration has no list. Reads the list as the tree-sitter grammars of TypeScript, Python,
 * Java, Kotlin and C# shape it: a `type_parameters` / `type_parameter_list` child holding `type_parameter` entries
 * (Python: `type` entries, each an identifier, a `constrained_type` or a `splat_type`).
 */
export function typeParameterNamesOf(decl: Node): string[] | undefined {
  const list = decl.childForFieldName("type_parameters") ?? decl.namedChildren.find((c) => TYPE_PARAMETER_LISTS.has(c.type));
  if (!list) return undefined;
  const names: string[] = [];
  for (const entry of list.namedChildren) {
    if (entry.type !== "type_parameter" && entry.type !== "type") continue;
    let node: Node | null | undefined = entry.childForFieldName("name");
    if (!node) {
      const inner = entry.type === "type" ? entry.namedChild(0) : entry;
      node = inner?.type === "constrained_type" || inner?.type === "splat_type" ? inner.namedChild(0)
        : inner === entry ? entry.namedChildren.find((c) => NAME_NODE.test(c.type)) ?? entry.namedChild(0) : inner;
    }
    const name = node?.text.replace(/^\*+/, "").trim();
    if (name && /^[A-Za-z_$][\w$]*$/.test(name)) names.push(name);
  }
  return names.length > 0 ? names : undefined;
}

/** `typeParameterNamesOf` as the optional field a `FunctionInfo` / `ClassInfo` literal spreads in. */
export function typeParameterNamesField(decl: Node): { typeParameterNames?: string[] } {
  const typeParameterNames = typeParameterNamesOf(decl);
  return typeParameterNames ? { typeParameterNames } : {};
}
