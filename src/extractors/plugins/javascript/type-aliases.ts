import type { Node, Tree } from "web-tree-sitter";
import type { NameAliasInfo, TypeAliasInfo } from "../../../types/analysis.js";
import { SKIP, walkNamedNodes } from "../../shared/tree-walk.js";

const NAMED_TYPES = new Set(["type_identifier", "nested_type_identifier", "generic_type"]);
/** Generic wrappers that keep the members of their first argument (`Readonly<{ read(): number }>`). */
export const MEMBER_PRESERVING_WRAPPERS: ReadonlySet<string> = new Set(["Readonly", "Partial", "Required"]);

const EMPTY_TYPES = new Set(["null", "undefined"]);

/**
 * Top-level `type Repo = ClubRepository` (exported or not) that names one
 * type — `Garage<T>`, `league.Club`, `Club | null` — never an object, function
 * or union of several types; and `type Kind = 'clubs' | 'players'`, a union of
 * string literals, as written (a closed set of values a URL hole may take).
 */
export function extractTsTypeAliases(tree: Tree): TypeAliasInfo[] {
  const out: TypeAliasInfo[] = [];
  for (const top of tree.rootNode.namedChildren) {
    const decl = top.type === "export_statement" ? top.childForFieldName("declaration") : top;
    if (decl?.type !== "type_alias_declaration") continue;
    const name = decl.childForFieldName("name")?.text;
    const value = decl.childForFieldName("value");
    const named = value ? namedType(value) : null;
    if (name && named) out.push({ name, type: named.text, line: decl.startPosition.row + 1 });
    else if (name && value && isNamedUnion(value)) out.push({ name, type: value.text.replace(/\s+/g, " ").replace(/^\|\s*/, ""), line: decl.startPosition.row + 1 });
    else if (name && value && isStringLiteralUnion(value)) out.push({ name, type: value.text.replace(/\s+/g, " ").replace(/^\|\s*/, ""), line: decl.startPosition.row + 1 });
  }
  return out;
}

/**
 * Top-level `const s = attrs` / `export const s = attrs` (one name bound to
 * another): a call of `s` is a call of `attrs`. `let`/`var` may be
 * reassigned, so only `const` counts.
 */
export function extractJsNameAliases(tree: Tree): NameAliasInfo[] {
  const out: NameAliasInfo[] = [];
  for (const top of tree.rootNode.namedChildren) {
    const decl = top.type === "export_statement" ? top.childForFieldName("declaration") : top;
    if (decl?.type !== "lexical_declaration" || decl.child(0)?.type !== "const") continue;
    for (const d of decl.namedChildren) {
      if (d.type !== "variable_declarator") continue;
      const name = d.childForFieldName("name");
      const value = d.childForFieldName("value");
      if (name?.type === "identifier" && value?.type === "identifier" && value.text !== "undefined") {
        out.push({ name: name.text, target: value.text, line: d.startPosition.row + 1 });
      }
    }
  }
  return out;
}

/** What a union joins, the members of a union in it among them: `A | B | C` is a union of `A | B` and `C`. */
export function unionMembers(union: Node): Node[] {
  const members: Node[] = [];
  walkNamedNodes(union, (n) => {
    if (n.type === "union_type") return;
    members.push(n);
    return SKIP;
  });
  return members;
}

function namedType(node: Node): Node | null {
  if (NAMED_TYPES.has(node.type)) return node;
  if (node.type !== "union_type") return null;
  const parts = unionMembers(node).filter((n) => !(n.type === "literal_type" && EMPTY_TYPES.has(n.namedChild(0)?.type ?? "")) && !(n.type === "predefined_type" && EMPTY_TYPES.has(n.text)));
  return parts.length === 1 && NAMED_TYPES.has(parts[0]!.type) ? parts[0]! : null;
}

/** `Club | Player` (null and undefined allowed beside them): at least two named types and nothing else. */
function isNamedUnion(node: Node): boolean {
  if (node.type !== "union_type") return false;
  let named = 0;
  const isOne = (n: Node): boolean => {
    if (n.type === "predefined_type" && EMPTY_TYPES.has(n.text)) return true;
    if (n.type === "literal_type" && EMPTY_TYPES.has(n.namedChild(0)?.type ?? "")) return true;
    if (!NAMED_TYPES.has(n.type)) return false;
    named++;
    return true;
  };
  return unionMembers(node).every(isOne) && named >= 2;
}

/** `'clubs' | 'players'` (null and undefined allowed beside them): at least two string literals and nothing else. */
function isStringLiteralUnion(node: Node): boolean {
  if (node.type !== "union_type") return false;
  let strings = 0;
  const isOne = (n: Node): boolean => {
    if (n.type === "predefined_type" && EMPTY_TYPES.has(n.text)) return true;
    const lit = n.type === "literal_type" ? n.namedChild(0) : null;
    if (lit && EMPTY_TYPES.has(lit.type)) return true;
    if (lit?.type !== "string") return false;
    strings++;
    return true;
  };
  return unionMembers(node).every(isOne) && strings >= 2;
}
