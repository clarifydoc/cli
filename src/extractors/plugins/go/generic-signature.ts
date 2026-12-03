import type { FunctionInfo } from "../../../types/analysis.js";
import { splitTopLevel } from "../../shared/split-top-level.js";
import { matchingClose } from "./syntax.js";

/** `func Pick[`: a function (no receiver) whose name a type parameter list follows. */
const GENERIC_HEAD = /^\s*func\s+([A-Za-z_]\w*)\s*\[/;

/**
 * A generic function's type parameters and each parameter's type as written: `func Pick[T any](xs []T) T` →
 * `{ typeParams: ["T"], params: ["[]T"] }`. `paramTypes` maps a parameter name to its written type. Null for a function
 * with no type parameter list.
 */
export function goGenericSignature(
  decl: string,
  name: string,
  fn: Pick<FunctionInfo, "params">,
  paramTypes: ReadonlyMap<string, string>,
): FunctionInfo["generic"] | null {
  if (!decl.includes("[")) return null;
  const head = GENERIC_HEAD.exec(decl);
  if (!head || head[1] !== name) return null;
  const open = head[0].length - 1;
  const close = matchingClose(decl, open);
  if (close < 0) return null;
  const typeParams = goTypeParameterNames(decl.slice(open + 1, close));
  if (typeParams.length === 0) return null;
  return { typeParams, params: fn.params.map((p) => paramTypes.get(p.name) ?? null) };
}

/** The names a type-parameter list binds (the text between the brackets): `K comparable, V any` and `K, V any` → `["K", "V"]`. */
export function goTypeParameterNames(list: string): string[] {
  // Each element starts with the parameter's name.
  return splitTopLevel(list, { trim: true, dropBlank: true })
    .map((part) => /^[A-Za-z_]\w*/.exec(part)?.[0])
    .filter((n): n is string => !!n);
}
