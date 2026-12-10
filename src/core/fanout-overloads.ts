import type { FunctionInfo, ParamInfo } from "../types/analysis.js";
import { arityOf } from "./overload-fit.js";

/**
 * Which of an implementing class's overloads of a name implement one interface
 * (or abstract) method: the class keys `Class.method` once, so a fan-out by name
 * reached the last overload declared for every overload of the interface
 * (`Scorer.add(Goal)` and `Scorer.add(Card)` both onto `ClubScorer.add(Card)`).
 *
 * The overloads taking as many arguments as the interface method are compared
 * parameter by parameter: a pair whose types the plugin keys apart
 * (`overloadTypeKey`) rules the overload out, unless either side is a type
 * parameter (`Repo<T>.save(T)` is implemented by `save(Club)`, also where the reading typed the letter as its bound,
 * `ParamInfo.typeParameter`); the same key
 * scores 1, the same spelling with its type arguments (`List<Goal>` against
 * `List<Card>`) scores 2. The best scored are returned. With no overload of the
 * count, the ones whose arity accepts it (defaults) are compared alike.
 *
 * Null where nothing can tell: the class declares one overload of the name, no
 * side states parameters, or the interface method states none and every
 * overload takes some. An empty list: no overload of the class implements
 * the method (its implementation is elsewhere, or the reading missed it).
 *
 * `bindings` are the implementing class's member aliases (`ClassInfo.memberTypeAliases`): a parameter written as an
 * interface type parameter the class binds by one (`typealias SwiftType = Data`) takes the bound type only, and an overload
 * writing the placeholder name itself (the class's alias) takes it closest of all. Where no overload takes it (the alias
 * spells the type otherwise), the placeholder takes any again.
 */
export function implementingOverloads(
  iface: Pick<FunctionInfo, "params" | "typeParameterNames"> | undefined,
  ifaceTypeParams: readonly string[] | undefined,
  candidates: readonly FunctionInfo[],
  implTypeParams: readonly string[] | undefined,
  typeKey: ((t: string) => string) | undefined,
  bindings?: Readonly<Record<string, string>>,
): FunctionInfo[] | null {
  if (!iface || candidates.length < 2) return null;
  const want = ownParams(iface.params);
  if (want.length === 0 && candidates.every((c) => ownParams(c.params).length === 0)) return null;
  let pool = candidates.filter((c) => ownParams(c.params).length === want.length);
  if (pool.length === 0) {
    pool = candidates.filter((c) => {
      const { min, max } = arityOf(ownParams(c.params), c.variadic);
      return want.length >= min && want.length <= max;
    });
    // An interface method read with no parameters where every overload takes some: a signature-only member the reading
    // states none of (`abstract member Find: int -> Car option`), so its count tells nothing.
    if (pool.length === 0 && want.length === 0) return null;
  }
  const ifaceGenerics = new Set([...(ifaceTypeParams ?? []), ...(iface.typeParameterNames ?? [])]);
  const keyOf = (t: string): string => (typeKey ? typeKey(t) : bareType(t));
  // A parameter written as exactly a placeholder the class binds (never one wrapping it, `[SwiftType]`) reads as the bound type.
  const bound = (t: string): string | undefined => {
    const name = spelled(t);
    return ifaceGenerics.has(name) && bindings && Object.hasOwn(bindings, name) ? bindings[name] : undefined;
  };
  const rank = (bind: boolean): FunctionInfo[] => {
    let best = -1;
    let out: FunctionInfo[] = [];
    for (const c of pool) {
      const have = ownParams(c.params);
      const implGenerics = new Set([...(implTypeParams ?? []), ...(c.typeParameterNames ?? [])]);
      let score = 0;
      let fits = true;
      for (let i = 0; i < want.length && fits; i++) {
        const b = have[i]?.type;
        const w = want[i]!.type;
        const a = (bind && w ? bound(w) : undefined) ?? w;
        if (!a || !b) continue;
        // The witness written through the alias name itself (`typealias Pad = Data; fit(_ pad: Pad)`) is the bound type
        // in its closest spelling: it outranks an overload writing the bound type (`fit(spare: Data)`).
        if (a !== w && spelled(b) === spelled(w!)) {
          score += 3;
          continue;
        }
        const placeholder = a === w && (ifaceGenerics.has(bareType(a)) || want[i]!.typeParameter);
        // A type parameter on either side, bare or read as its bound (`Handle(TEvent e)` under `where TEvent : Event`), takes any.
        if (placeholder || implGenerics.has(bareType(b)) || have[i]!.typeParameter) continue;
        if (spelled(a) === spelled(b)) score += 2;
        else if (keyOf(a) === keyOf(b)) score += 1;
        else fits = false;
      }
      if (!fits) continue;
      if (score > best) {
        best = score;
        out = [c];
      } else if (score === best) out.push(c);
    }
    return out;
  };
  const binds = !!bindings && want.some((p) => p.type && bound(p.type) !== undefined);
  const fit = rank(binds);
  return binds && fit.length === 0 ? rank(false) : fit;
}

/** The parameters a call passes: no receiver, no phantom constraint. */
function ownParams(params: readonly ParamInfo[]): ParamInfo[] {
  return params.filter((p) => !p.isReceiver && !p.phantom);
}

/** A written type without blanks, a nullable mark, parameter modifiers, annotations or package qualifiers. */
function spelled(t: string): string {
  return t
    .replace(/@[\w.]+(?:\([^()]*\))?/g, "")
    .replace(/\b(?:final|const|params|this|ref|in|out|scoped|vararg|inout)\s+/g, "")
    .replace(/\s+/g, "")
    .replace(/\?/g, "")
    .replace(/\b(?:[a-z_]\w*\.)+(?=[A-Za-z_])/g, "");
}

/** The simple name a written type starts with, without its type arguments, array marks or qualifier. */
function bareType(t: string): string {
  const s = spelled(t).replace(/[<[(].*$/, "").replace(/(?:\[\]|\.\.\.|\*|&)+$/, "");
  return s.slice(s.lastIndexOf(".") + 1);
}
