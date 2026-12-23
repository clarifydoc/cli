import type { FunctionInfo, ParamInfo } from "../types/analysis.js";
import { arityOf } from "./overload-fit.js";

/** What else decides which overloads implement one interface method. */
export interface RequirementContext {
  /** The language's argument labels bind (manifest `bindingLabels`): an overload answers a method of its own labels only. */
  labelsBind?: boolean;
  /** The interface's other methods of the name: an overload that answers one of them, and not this one, is that one's. */
  siblings?: readonly Pick<FunctionInfo, "params" | "typeParameterNames">[];
  /** The implementing class's member aliases (`ClassInfo.memberTypeAliases`): the types it binds placeholders to. */
  bindings?: Readonly<Record<string, string>>;
}

type Requirement = Pick<FunctionInfo, "params" | "typeParameterNames">;

/**
 * Which of an implementing class's overloads of a name implement one interface
 * (or abstract) method: the class keys `Class.method` once, so a fan-out by name
 * reached the last overload declared for every overload of the interface
 * (`Scorer.add(Goal)` and `Scorer.add(Card)` both onto `ClubScorer.add(Card)`).
 *
 * Where labels bind (`RequirementContext.labelsBind`), an overload whose labels in order differ from the method's is
 * ruled out first (`pass(to:)` implements no `pass(from:)`); the one overload left of the method's labels, where no
 * other method of the name writes them, is the method's whatever its types spell (a type alias on one side). An
 * overload this method does not fit (its labels, an argument count its arity refuses or a stated type keyed apart)
 * that another method of the name fits (`RequirementContext.siblings`) is that one's: `blow(referee:)` implements
 * `blow(referee:)`, never `blow(referee:seconds:)`, also where the class declares nothing else of the name. Where
 * this method misfits by a stated type alone (a type alias, an associated type or `Self` keys apart from the
 * implementation's spelling), the other method claims the overload only by matching a stated type at each position
 * this one keys apart, never through a type parameter taking any there (`save<S: Sequence>(_ items: S)` claims no
 * `save(_ item: Club)`). Every overload ruled out so: an empty list. Of several overloads, the ones left are compared as below.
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
 * `RequirementContext.bindings` are the implementing class's member aliases (`ClassInfo.memberTypeAliases`): a parameter
 * written as an interface type parameter the class binds by one (`typealias SwiftType = Data`) takes the bound type only,
 * and an overload writing the placeholder name itself (the class's alias) takes it closest of all. Where no overload takes
 * it (the alias spells the type otherwise), the placeholder takes any again.
 */
export function implementingOverloads(
  iface: Requirement | undefined,
  ifaceTypeParams: readonly string[] | undefined,
  candidates: readonly FunctionInfo[],
  implTypeParams: readonly string[] | undefined,
  typeKey: ((t: string) => string) | undefined,
  req: RequirementContext = {},
): FunctionInfo[] | null {
  if (!iface || candidates.length === 0) return null;
  const keyOf = (t: string): string => (typeKey ? typeKey(t) : bareType(t));
  const ifaceGenerics: ReadonlySet<string> = new Set(ifaceTypeParams ?? []);
  const implGenerics: ReadonlySet<string> = new Set(implTypeParams ?? []);
  const pairsOf = (r: Requirement, c: FunctionInfo, bound?: (t: string) => string | undefined): number[] =>
    pairScores(ownParams(r.params), ownParams(c.params), withOwn(ifaceGenerics, r.typeParameterNames), withOwn(implGenerics, c.typeParameterNames), keyOf, bound);
  const scoreOf = (r: Requirement, c: FunctionInfo, bound?: (t: string) => string | undefined): number => typeScore(pairsOf(r, c, bound));
  // A class declaring one overload of the name keeps it unless the labels or another method rule it out; of several, the
  // ones left are compared below.
  const lone = candidates.length === 1;
  let narrowed = false;
  if (req.labelsBind) {
    const want = labelsOf(iface.params);
    const labelled = candidates.filter((c) => labelsOf(c.params) === want);
    if (labelled.length === 0) return [];
    // The one overload of the method's labels, where no other method of the name writes them, is the method's whatever
    // its types spell (`TicketDone` beside the function type it names).
    if (labelled.length === 1 && !req.siblings?.some((s) => labelsOf(s.params) === want)) return lone ? null : labelled;
    narrowed = labelled.length < candidates.length;
    candidates = labelled;
  }
  const siblings = req.siblings ?? [];
  if (siblings.length > 0) {
    const shapeFits = (r: Requirement, c: FunctionInfo): boolean => {
      if (req.labelsBind && labelsOf(r.params) !== labelsOf(c.params)) return false;
      return takesCount(c, ownParams(r.params).length);
    };
    const own = candidates.filter((c) => {
      const shaped = shapeFits(iface, c);
      const mine = shaped ? pairsOf(iface, c) : null;
      if (mine && !mine.includes(-1)) return true;
      // A misfit by stated types alone may be a spelling the key cannot join (an alias, an associated type, `Self`): a
      // sibling claims the overload then only by matching a stated type everywhere this method's keyed apart, never
      // through a type parameter taking any there.
      return !siblings.some((s) => {
        if (!shapeFits(s, c)) return false;
        const theirs = pairsOf(s, c);
        return !theirs.includes(-1) && (!mine || mine.every((v, i) => v !== -1 || theirs[i]! > 0));
      });
    });
    if (own.length === 0) return [];
    narrowed ||= own.length < candidates.length;
    candidates = own;
  }
  if (lone) return null;
  const told = narrowed ? [...candidates] : null;
  const want = ownParams(iface.params);
  if (want.length === 0 && candidates.every((c) => ownParams(c.params).length === 0)) return told;
  let pool = candidates.filter((c) => ownParams(c.params).length === want.length);
  if (pool.length === 0) {
    pool = candidates.filter((c) => takesCount(c, want.length));
    // An interface method read with no parameters where every overload takes some: a signature-only member the reading
    // states none of (`abstract member Find: int -> Car option`), so its count tells nothing.
    if (pool.length === 0 && want.length === 0) return told;
  }
  const methodGenerics = withOwn(ifaceGenerics, iface.typeParameterNames);
  const bindings = req.bindings;
  // A parameter written as exactly a placeholder the class binds (never one wrapping it, `[SwiftType]`) reads as the bound type.
  const bound = (t: string): string | undefined => {
    const name = spelled(t);
    return methodGenerics.has(name) && bindings && Object.hasOwn(bindings, name) ? bindings[name] : undefined;
  };
  const rank = (bind: boolean): FunctionInfo[] => {
    let best = -1;
    let out: FunctionInfo[] = [];
    for (const c of pool) {
      const score = scoreOf(iface, c, bind ? bound : undefined);
      if (score < 0) continue;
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

/**
 * Of a class's declarations of one name in a language with no overloads, the body that answers an interface (or abstract)
 * method: every signature the interface writes has that one body, whatever parameters it lists. The name alone may still
 * declare two members, a static beside an instance method or the two accessors of a property, so the ones of the method's
 * own kind are read, and of them the last one its argument count fits (a later definition replaces an earlier one, and a
 * typing stub stands above its body; a property's getter and setter that state no `accessor` differ by count), else the last.
 */
export function bodyAnswering(iface: FunctionInfo, declarations: readonly FunctionInfo[]): FunctionInfo | undefined {
  const sameKind = declarations.filter((d) => !!d.isStatic === !!iface.isStatic && d.accessor === iface.accessor);
  const pool = sameKind.length > 0 ? sameKind : declarations;
  const n = ownParams(iface.params).length;
  const taking = pool.filter((d) => takesCount(d, n));
  return (taking.length > 0 ? taking : pool).at(-1);
}

/**
 * Whether an implementation's parameters say it is this interface method's: as many of them, under the same labels where
 * labels bind, and at each position the type the method writes (one spelling or one key). A type parameter answered by any
 * other type (`Archive<K>.find(K)` against `find(List<K>)`) says nothing.
 */
export function statesParametersOf(
  requirement: Requirement,
  body: Requirement,
  typeKey: ((t: string) => string) | undefined,
  labelsBind = false,
): boolean {
  const want = ownParams(requirement.params);
  const have = ownParams(body.params);
  if (want.length !== have.length || (labelsBind && labelsOf(want) !== labelsOf(have))) return false;
  const keyOf = typeKey ?? bareType;
  return want.every((w, i) => {
    const h = have[i]!;
    if (!w.type || !h.type) return false;
    return spelled(w.type) === spelled(h.type) || (!w.typeParameter && !h.typeParameter && keyOf(w.type) === keyOf(h.type));
  });
}

/** The type parameters in scope of a method: its type's, with its own where it declares any. */
function withOwn(outer: ReadonlySet<string>, own: readonly string[] | undefined): ReadonlySet<string> {
  return own && own.length > 0 ? new Set([...outer, ...own]) : outer;
}

/** How well an overload's parameters take an interface method's (`pairScores`): -1 where a pair is keyed apart, else their sum. */
function typeScore(pairs: readonly number[]): number {
  let score = 0;
  for (const v of pairs) {
    if (v < 0) return -1;
    score += v;
  }
  return score;
}

/**
 * An interface method's parameters against an overload's, position by position: -1 where a stated pair is keyed apart,
 * 2 for one spelling, 1 for one key, 0 where a side states none. A type parameter on either side, bare or read as its
 * bound (`Handle(TEvent e)` under `where TEvent : Event`), takes any: 0. With `bound`, a placeholder the class binds
 * reads as the bound type, and an overload writing the placeholder's own name there scores 3.
 */
function pairScores(
  want: readonly ParamInfo[],
  have: readonly ParamInfo[],
  ifaceGenerics: ReadonlySet<string>,
  implGenerics: ReadonlySet<string>,
  keyOf: (t: string) => string,
  bound?: (t: string) => string | undefined,
): number[] {
  const out: number[] = [];
  for (let i = 0; i < want.length; i++) {
    const b = have[i]?.type;
    const w = want[i]!.type;
    const a = (bound && w ? bound(w) : undefined) ?? w;
    // The witness written through the alias name itself (`typealias Pad = Data; fit(_ pad: Pad)`) is the bound type
    // in its closest spelling: it outranks an overload writing the bound type (`fit(spare: Data)`).
    if (a && b && a !== w && spelled(b) === spelled(w!)) out.push(3);
    else if (!a || !b || (a === w && (ifaceGenerics.has(bareType(a)) || want[i]!.typeParameter)) || implGenerics.has(bareType(b)) || have[i]!.typeParameter) out.push(0);
    else if (spelled(a) === spelled(b)) out.push(2);
    else if (keyOf(a) === keyOf(b)) out.push(1);
    else out.push(-1);
  }
  return out;
}

/** The labels a call writes for the parameters, in order (`argumentLabel ?? name`). */
function labelsOf(params: readonly ParamInfo[]): string {
  return ownParams(params).map((p) => p.argumentLabel ?? p.name).join(":");
}

/** The parameters a call passes: no receiver, no phantom constraint. */
function ownParams(params: readonly ParamInfo[]): ParamInfo[] {
  return params.filter((p) => !p.isReceiver && !p.phantom);
}

/** Whether a declaration can be called with `n` arguments (defaults, a variable-arity tail). */
function takesCount(fn: FunctionInfo, n: number): boolean {
  const { min, max } = arityOf(ownParams(fn.params), fn.variadic);
  return n >= min && n <= max;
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
