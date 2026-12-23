/**
 * Which definitions of one name a call's arguments can reach: the one fit test the linker and the value-flow solver share,
 * so a call binds every definition that fits it by one rule and not by a pick plus special cases.
 *
 * The linker (`pickOverloads`) tests the arguments' count. The solver tests the labels its arguments write: their count was
 * the linker's to judge, and a function value is the definition itself.
 */

import type { ParamInfo } from "../types/analysis.js";

/** A parameter as the fit test reads it. */
interface FitParam { name: string; argumentLabel?: string | null; type?: string | null; variadic?: boolean; optional?: boolean; phantom?: boolean; defaultValue?: unknown; isReceiver?: boolean }

/** A definition of the group; `min` / `max` are the arity bounds when the caller has them already. */
export interface FitDef {
  line: number;
  params: readonly FitParam[];
  variadic?: boolean;
  min?: number;
  max?: number;
  /** A declaration other definitions implement (a protocol requirement): it fits whatever they fit. */
  requirement?: boolean;
}

/**
 * What a call states: its argument count where known and the labels it writes. Where the language's labels bind
 * (`bound`), the labels are in order (`[]` for a call writing none) and `trailing` says whether a trailing closure is among
 * its arguments; elsewhere they are keyword arguments, which name parameters in any order after positional ones.
 */
export interface FitCall { count?: number; labels?: readonly string[]; trailing?: boolean; bound?: boolean }

/** The fewest and most arguments a definition accepts (any number past a variadic parameter; a `phantom` parameter counts for neither). */
export function arityOf(params: readonly FitParam[], variadic: boolean | undefined): { min: number; max: number } {
  let rest = !!variadic;
  let min = 0;
  let real = 0;
  for (const p of params) {
    if (p.variadic) rest = true;
    // A phantom parameter (a constraint a call never passes) is no part of the arity.
    if (p.phantom) continue;
    real++;
    if (!p.variadic && !p.optional && p.defaultValue == null) min++;
  }
  return { min, max: rest ? Number.POSITIVE_INFINITY : real };
}

/** The parameters a call's arguments fill: no receiver, no left operand of an operator (`ParamInfo.isOperand`). */
export function passedParams(params: readonly ParamInfo[]): ParamInfo[] {
  return params.filter((p) => !p.isReceiver && !p.isOperand);
}

/** What tells two definitions apart: their parameter types in order; null when one is untyped (nothing then says two definitions agree). */
function typeSignature(def: FitDef): string | null {
  return def.params.some((p) => !p.type) ? null : def.params.map((p) => p.type).join("\u0001");
}

function accepts(def: FitDef, call: FitCall): boolean {
  const own = def.min === undefined || def.max === undefined ? arityOf(def.params, def.variadic) : { min: def.min, max: def.max };
  if (call.count !== undefined && (call.count < own.min || call.count > own.max)) return false;
  return !call.labels || labelsFit(def, call.labels, call);
}

/** Whether the call's labels name the definition's parameters: in order where they bind (`labelsInOrder`), else each one anywhere. */
function labelsFit(def: FitDef, labels: readonly string[], call: FitCall): boolean {
  return call.bound ? labelsInOrder(def, labels, call) : labels.every((l) => def.params.some((p) => (p.argumentLabel ?? p.name) === l));
}

/**
 * Whether the labels a call writes are the definition's, in order (`move(by:)` is no call of `move(to:by:)`, nor
 * `sign(fee:player:)` of `sign(player:fee:)`): each label names a later parameter (`argumentLabel ?? name`) than the one
 * before. A parameter passed over is one a call may leave out or fill without a label: `_`, a default, an optional, a
 * variadic or a phantom one; past the last label also any one a trailing argument fills — with `trailing` stated, only
 * where the call ends in a trailing closure, else wherever it passes more arguments than labels.
 */
function labelsInOrder(def: FitDef, labels: readonly string[], call: FitCall): boolean {
  const trailing = call.trailing ?? (call.count === undefined || call.count > labels.length);
  let next = 0;
  for (const p of def.params) {
    if (p.phantom || p.isReceiver) continue;
    const label = p.argumentLabel ?? p.name;
    if (next < labels.length && label === labels[next]) {
      next++;
      continue;
    }
    if (label === "_" || p.variadic || p.optional || p.defaultValue != null) continue;
    if (next < labels.length || !trailing) return false;
  }
  return next === labels.length;
}

/** The definitions of `group` the call's labels fit (`labelsFit`), whatever its argument count. */
export function overloadsLabelsFit<D extends FitDef>(group: readonly D[], call: FitCall): D[] {
  return call.labels ? group.filter((d) => labelsFit(d, call.labels!, call)) : [...group];
}

/**
 * The definitions of `group` whose parameters accept the call (its count where stated, each label it writes).
 * With `picked` (the definition the arguments' kinds chose): the pick joins the result only when it accepts the call; then
 * so does every definition that cannot be told from it — the same parameter types (the twins of one name under `#ifdef`),
 * or any accepting definition when the pick is a requirement others implement. A pick that does not accept the call is
 * dropped. Empty when none fits: a caller reads the whole group then (the reading that merges them).
 */
export function overloadsFitting<D extends FitDef>(group: readonly D[], call: FitCall, picked?: D): D[] {
  const fit = group.filter((d) => accepts(d, call));
  if (!picked || !fit.includes(picked)) return fit;
  const signature = typeSignature(picked);
  return fit.filter((d) => d === picked || picked.requirement || (signature !== null && typeSignature(d) === signature));
}
