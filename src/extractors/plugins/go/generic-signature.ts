import type { FunctionInfo } from "../../../types/analysis.js";
import { splitTopLevel } from "../../shared/split-top-level.js";
import { stripTypeModifiers } from "../../shared/type-parser.js";
import { goComposedType } from "./composed-type.js";
import { goStatedResult, type GoSignature } from "./signature.js";
import { goContainerResult } from "./syntax.js";

/**
 * The type parameters a function or a method declares itself and each parameter's type as written: `func Pick[T any](xs []T) T`
 * → `{ typeParams: ["T"], params: ["[]T"] }`. `paramTypes` maps a parameter name to its written type. Null for one with no
 * type parameter list of its own.
 *
 * A type parameter that stands for a type made of others is written as that type (`[S ~[]Car, Car any](cars S) Car` →
 * `["[]Car"]`), so an argument binds what it is made of, unless the result names it: then the argument's own type is the answer.
 */
export function goGenericSignature(
  signature: GoSignature | null,
  fn: Pick<FunctionInfo, "params">,
  paramTypes: ReadonlyMap<string, string>,
): FunctionInfo["generic"] | null {
  if (!signature?.typeParams) return null;
  const typeParams = goTypeParameterNames(signature.typeParams);
  if (typeParams.length === 0) return null;
  const composed = composedConstraints(signature.typeParams);
  for (const name of goStatedResult(signature.results)?.match(/\w+/g) ?? []) composed.delete(name);
  const written = (type: string | undefined): string | null => (type && composed.get(type)) ?? type ?? null;
  return { typeParams, params: fn.params.map((p) => written(paramTypes.get(p.name))) };
}

/** The type parameters of a list whose constraint is one type made of others (`S ~[]Car`, `M interface{ ~map[K]V }`), with that type. */
function composedConstraints(list: string): Map<string, string> {
  const out = new Map<string, string>();
  let constraint: string | null = null;
  // `A, B ~[]Car`: a bare name shares the constraint written after it.
  for (const part of splitTopLevel(list, { trim: true, dropBlank: true }).reverse()) {
    const name = /^[A-Za-z_]\w*/.exec(part)?.[0];
    if (!name) continue;
    const text = part.slice(name.length).replace(/\s+/g, "");
    if (text) {
      const type = (/^interface\{(.*)\}$/.exec(text)?.[1] ?? text).replace(/^~/, "");
      constraint = /[|;]/.test(type) || !goComposedType(type) ? null : type;
    }
    if (constraint) out.set(name, constraint);
  }
  return out;
}

/**
 * `FunctionInfo.declaredReturnType` of a function: a container as written, and a result that is a type parameter of one of
 * `placeholders` (the function's own list, its receiver's). Neither is the class `returnType` reads as.
 */
export function goDeclaredReturn(results: readonly string[], ...placeholders: string[]): string | null {
  const result = goStatedResult(results);
  const container = goContainerResult(result);
  if (container || !result) return container;
  return placeholders.map((list) => typeParameterOf(result, list)).find((name) => name !== null) ?? null;
}

/** The type parameter of `list` that a type is, or holds (`*T`, `[]T`); null for one that is a type of its own (`Squad[T]`). */
export function typeParameterOf(type: string, list: string): string | null {
  const bare = list && stripTypeModifiers(type, "go");
  return bare && goTypeParameterNames(list).includes(bare) ? bare : null;
}

/** The names a type-parameter list binds (the text between the brackets): `K comparable, V any` and `K, V any` → `["K", "V"]`. */
export function goTypeParameterNames(list: string): string[] {
  // Each element starts with the parameter's name.
  return splitTopLevel(list, { trim: true, dropBlank: true })
    .map((part) => /^[A-Za-z_]\w*/.exec(part)?.[0])
    .filter((n): n is string => !!n);
}
