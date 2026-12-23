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
  /** On a declaration without a body of its own (a protocol requirement): whether a call that picks it may run `other`, a default written for it. */
  mayRun?(other: FitDef): boolean;
}

/**
 * What a call states: its argument count where known and the labels it writes. Where the language's labels bind
 * (`bound`), the labels are in order (`[]` for a call writing none) and `trailing` says whether a trailing closure is among
 * its arguments; elsewhere they are keyword arguments, which name parameters in any order after positional ones.
 */
export interface FitCall {
  count?: number;
  labels?: readonly string[];
  trailing?: boolean;
  /** The labels of the trailing closures after the first (`CallInfo.trailingLabels`). */
  trailingLabels?: readonly string[];
  /** The arguments in the parentheses that write no label. Stated with `bound`, every argument is known and each fills a parameter (`filledParams`). */
  positional?: number;
  bound?: boolean;
  /**
   * The call is another language's, which writes the labels the definition is exported under: they refuse nothing. It passes
   * every parameter, a defaulted one too, and at most one argument more (the error or the completion handler a definition
   * that throws or suspends is exported with).
   */
  exported?: boolean;
}

/** What a call whose labels bind states, read off its `CallInfo`: `positional` only where the reading counted its arguments. */
export function boundCall(call: { argCount?: number; argLabels?: readonly string[]; trailingClosure?: true; trailingLabels?: readonly string[] }): FitCall {
  const labels = call.argLabels ?? [];
  const closures = call.trailingClosure ? 1 + (call.trailingLabels?.length ?? 0) : 0;
  return {
    labels,
    trailing: closures > 0,
    bound: true,
    ...(call.trailingLabels ? { trailingLabels: call.trailingLabels } : {}),
    ...(call.argCount === undefined ? {} : { positional: Math.max(0, call.argCount - labels.length - closures) }),
  };
}

/** A parameter a call may leave without an argument. */
const mayBeLeft = (p: FitParam): boolean => !!p.variadic || !!p.optional || p.defaultValue != null;

/** The parameters an argument may fill: no receiver, no phantom. */
const fillable = <P extends FitParam>(params: readonly P[]): P[] => params.filter((p) => !p.phantom && !p.isReceiver);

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
    if (!mayBeLeft(p)) min++;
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
  if (call.bound && call.positional !== undefined) return filledParams(def, call) !== null || (!!call.exported && passesEveryParameter(def, labels, call));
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
  for (const p of fillable(def.params)) {
    const label = p.argumentLabel ?? p.name;
    if (next < labels.length && label === labels[next]) {
      next++;
      continue;
    }
    if (label === "_" || mayBeLeft(p)) continue;
    if (next < labels.length || !trailing) return false;
  }
  return next === labels.length;
}

/**
 * The parameter each argument of a call fills, in the arguments' order, where the labels bind and every argument is known
 * (`FitCall.positional`); null when the call is none of the definition's. An argument in the parentheses fills the
 * parameter of its label, or a `_` one; a variadic parameter takes the unlabeled ones after its first. The first trailing
 * closure fills one parameter after those, whatever its label, and each later one its own label's
 * (`load(id) { } failed: { }`). What is left takes a default; a parameter that has none refuses the call.
 * The call does not say where its unlabeled arguments stand among the labelled ones, so more than one filling is tried;
 * a state that led nowhere is not tried again, which keeps a long list of defaults or variadic parameters cheap.
 * `isFunctionType` (`calls.isFunctionType`) decides which parameter a trailing closure fills, never whether the call fits.
 */
export function filledParams<P extends FitParam>(def: { params: readonly P[]; variadic?: boolean }, call: FitCall, isFunctionType?: (type: string) => boolean): P[] | null {
  const params = fillable(def.params);
  const labels = call.labels ?? [];
  const later = call.trailingLabels ?? [];
  const label = (p: P): string => p.argumentLabel ?? p.name;
  const deadEnds = new Set<string>();
  /** `fill()`, unless this state was already found to lead nowhere. */
  const once = (state: string, fill: () => P[] | null): P[] | null => {
    if (deadEnds.has(state)) return null;
    const filled = fill();
    if (!filled) deadEnds.add(state);
    return filled;
  };
  /** The trailing closures over the parameters from `i` on; `k` later ones are placed, or none yet (-1). */
  const closures = (i: number, k: number): P[] | null => once(`c${i},${k}`, () => {
    if (i === params.length) return k === later.length ? [] : null;
    const p = params[i]!;
    const filled = (next: number): P[] | null => {
      const rest = closures(i + 1, next);
      return rest && [p, ...rest];
    };
    if (k >= 0) return k < later.length && label(p) === later[k] ? filled(k + 1) : mayBeLeft(p) ? closures(i + 1, k) : null;
    // A parameter written as a function is the closure's before one after it; another with a default gives way.
    if (!mayBeLeft(p)) return filled(0);
    return p.type && isFunctionType?.(p.type) ? filled(0) ?? closures(i + 1, -1) : closures(i + 1, -1) ?? filled(0);
  });
  const written = (i: number, named: number, unnamed: number): P[] | null => once(`${i},${named},${unnamed}`, () => {
    if (named === labels.length && unnamed === 0) return closures(i, call.trailing ? -1 : later.length);
    if (i === params.length) return def.variadic && named === labels.length ? [] : null;
    const p = params[i]!;
    const filled = (n: number, u: number): P[] | null => {
      // Most arguments first: the parameter after a variadic one is labelled, so none of its own is unlabeled.
      for (let taken = p.variadic ? u : 0; taken >= 0; taken--) {
        const rest = written(i + 1, n, u - taken);
        if (rest) return [...Array<P>(taken + 1).fill(p), ...rest];
      }
      return null;
    };
    if (named < labels.length && label(p) === labels[named]) return filled(named + 1, unnamed);
    const own = label(p) === "_" && unnamed > 0 ? filled(named, unnamed - 1) : null;
    return own ?? (mayBeLeft(p) ? written(i + 1, named, unnamed) : null);
  });
  return written(0, 0, call.positional ?? 0);
}

/** Whether a call from another language passes as many arguments as the definition has parameters, or one more (`FitCall.exported`). */
function passesEveryParameter(def: FitDef, labels: readonly string[], call: FitCall): boolean {
  const passed = (call.positional ?? 0) + labels.length;
  const taken = fillable(def.params).length;
  return passed === taken || (passed === taken + 1 && passed > 1);
}

/** The definitions of `group` the call's labels fit (`labelsFit`), whatever its argument count. */
export function overloadsLabelsFit<D extends FitDef>(group: readonly D[], call: FitCall): D[] {
  return call.labels ? group.filter((d) => labelsFit(d, call.labels!, call)) : [...group];
}

/**
 * The definitions of `group` whose parameters accept the call (its count where stated, each label it writes).
 * With `picked` (the definitions the arguments' kinds left: one, or several of a tie): a pick joins the result only when it
 * accepts the call; then so does every definition that cannot be told from it — the same parameter types (the twins of one
 * name under `#ifdef`), or a default the pick is the requirement of (`FitDef.mayRun`). A pick that does not accept the call
 * is dropped, and where none does the call's labels alone choose. Empty when none fits: a caller reads the whole group then
 * (the reading that merges them).
 */
export function overloadsFitting<D extends FitDef>(group: readonly D[], call: FitCall, picked: readonly D[] = []): D[] {
  const fit = group.filter((d) => accepts(d, call));
  const picks = picked.filter((d) => fit.includes(d));
  if (picks.length === 0) return fit;
  const signatures = new Set(picks.map(typeSignature));
  signatures.delete(null);
  return fit.filter((d) => picks.includes(d) || picks.some((p) => p.mayRun?.(d)) || signatures.has(typeSignature(d)));
}
