import type { Node } from "web-tree-sitter";
import type { ParamInfo } from "../../../types/analysis.js";

/**
 * The bound a type written as a bare type-parameter letter stands for, else the type unchanged.
 * `bounds` maps each letter in scope to its (first) bound, or `null` for an unbounded letter.
 */
export function boundedType(type: string | null | undefined, bounds: ReadonlyMap<string, string | null>): string | null | undefined {
  if (!type || bounds.size === 0) return type;
  const key = type.trim().replace(/\?$/, "");
  return bounds.has(key) ? (bounds.get(key) ?? type) : type;
}

/**
 * `boundedType` over a member's parameters, in place: one written as a bounded letter takes the bound as its `type` and
 * keeps the letter in `typeParameter`, so an override taking a subtype of the bound is still read as its implementation.
 */
export function boundParameters(params: readonly ParamInfo[], bounds: ReadonlyMap<string, string | null>): void {
  if (bounds.size === 0) return;
  for (const p of params) {
    if (!p.type) continue;
    const bound = boundedType(p.type, bounds);
    if (!bound || bound === p.type) continue;
    p.typeParameter = p.type.trim().replace(/\?$/, "");
    p.type = bound;
  }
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
