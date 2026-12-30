import type { FunctionInfo } from "../../../types/analysis.js";
import { splitTopLevel } from "../../shared/split-top-level.js";
import type { GoSignature } from "./signature.js";

/**
 * A generic function's type parameters and each parameter's type as written: `func Pick[T any](xs []T) T` →
 * `{ typeParams: ["T"], params: ["[]T"] }`. `paramTypes` maps a parameter name to its written type. Null for a method
 * and for a function with no type parameter list.
 */
export function goGenericSignature(
  signature: GoSignature | null,
  fn: Pick<FunctionInfo, "params">,
  paramTypes: ReadonlyMap<string, string>,
): FunctionInfo["generic"] | null {
  if (!signature || signature.method || !signature.typeParams) return null;
  const typeParams = goTypeParameterNames(signature.typeParams);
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
