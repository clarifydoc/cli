import type { FunctionInfo } from "../types/analysis.js";
import { overloadsFitting, type FitDef } from "./overload-fit.js";

/** One declaration a member lookup reached: the method, the class declaring it and that class's file. */
export interface DeclaredMember {
  file: string;
  className: string;
  method: FunctionInfo;
}

/**
 * The symbol linker's member lookup, for a dispatch resolver that names a member by string (a frontend's contract
 * call, an event name): the class's own members, else the nearest base's along `extends` then `implements`, by the
 * linker's own class resolution (imports, sub-project, same-named classes). A resolver keeps only what its pattern
 * decides, which class and which name; where a member is declared and which overload a call means are the linker's.
 */
export interface MemberLookup {
  /** Every declaration of `name` that `className` (declared in `classFile`) answers to: the overloads of one class's member, none when the class and its bases lack it. */
  declared(className: string, classFile: string, name: string): DeclaredMember[];
  /** The definitions of `group` that accept a call of `argCount` arguments (the linker's overload fit: optional and variadic parameters count); every definition when none does. */
  fitting<D extends FitDef>(group: readonly D[], argCount: number): D[];
}

/** The arity half of the lookup, which needs no class context. */
export function fittingByCount<D extends FitDef>(group: readonly D[], argCount: number): D[] {
  const fit = overloadsFitting(group, { count: argCount });
  return fit.length > 0 ? fit : [...group];
}
