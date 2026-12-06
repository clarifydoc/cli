import type { Node, Tree } from "web-tree-sitter";
import type { TypeAliasInfo } from "../../../types/analysis.js";
import { isBuiltinType } from "../../shared/builtin-types.js";

/** `^TCar`, `^Garage.TCar`: a pointer to a named type. */
const POINTER_TO = /^\^\s*([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)$/;
/** `TCar`, `Garage.TCar`: a named type (generic instantiations and every other type shape are left out). */
const NAMED = /^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/;

/**
 * The type aliases a unit declares: `PCar = ^TCar;` and `TMotor = TEngine;` (also `TMotor = type TEngine;`) in a
 * `type` section. A member access through a pointer to a record or object dereferences it (`Node.Parent.Park` with
 * `Node: PCar`), so a pointer type names its target type's members, and the alias is stated as that type. A builtin
 * target (`PInt = ^Integer`) and any other type shape (`array of`, `set of`, a procedure type) are left out.
 */
export function pascalTypeAliases(tree: Tree): TypeAliasInfo[] {
  const out: TypeAliasInfo[] = [];
  const visit = (node: Node): void => {
    for (const child of node.namedChildren) {
      if (child.type === "declTypes") {
        for (const decl of child.namedChildren) if (decl.type === "declType") addAlias(decl, out);
        continue;
      }
      // Type sections sit in a unit's sections and in a program's or a routine's declarations.
      if (child.type === "defProc" || child.type === "declClass") continue;
      if (child.namedChildCount > 0) visit(child);
    }
  };
  visit(tree.rootNode);
  return out;
}

function addAlias(decl: Node, out: TypeAliasInfo[]): void {
  const name = decl.namedChildren.find((c) => c.type === "identifier");
  const type = decl.namedChildren.find((c) => c.type === "type");
  const ref = type?.namedChildren.find((c) => c.type === "typeref");
  if (!name || !type || !ref || type.namedChildren.some((c) => c !== ref && c.type !== "comment")) return;
  const written = ref.text.trim();
  const target = POINTER_TO.exec(written)?.[1] ?? (NAMED.test(written) ? written : null);
  if (!target || target === name.text) return;
  if (isBuiltinType(target.slice(target.lastIndexOf(".") + 1), "pascal")) return;
  out.push({ name: name.text, type: target, line: name.startPosition.row + 1 });
}
