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
 *
 * Of overloads left with one score, the ones declaring as many type parameters as the method are its own (`Get<T>(url)`
 * beside `Get(url)`), then the ones no other method of the name states more closely (`Upsert(T)` beside `Upsert(List<T>)`).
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
  const ifaceNames = ifaceTypeParams ?? [];
  const implNames = implTypeParams ?? [];
  const pairsOf = (r: Requirement, c: FunctionInfo, bound: Bindings = {}): number[] =>
    pairScores(ownParams(r.params), ownParams(c.params), lettersOf(ifaceNames, r.typeParameterNames), lettersOf(implNames, c.typeParameterNames), keyOf, bound);
  const scoreOf = (r: Requirement, c: FunctionInfo, bound: Bindings): number => typeScore(pairsOf(r, c, bound));
  // The bindings that say something of this method: it writes a parameter as a placeholder they bind.
  const binding = (req.bindings ? [req.bindings] : []).filter((b) => ownParams(iface.params).some((p) => boundLetter(p, lettersOf(ifaceNames, iface.typeParameterNames), b) !== undefined));
  const sameArity = (c: FunctionInfo): boolean => typeParameterCount(c) === typeParameterCount(iface);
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
  const shapeFits = (r: Requirement, c: FunctionInfo): boolean => {
    if (req.labelsBind && labelsOf(r.params) !== labelsOf(c.params)) return false;
    return takesCount(c, ownParams(r.params).length);
  };
  if (siblings.length > 0) {
    const own = candidates.filter((c) => {
      const shaped = shapeFits(iface, c);
      const mine = shaped ? pairsOf(iface, c) : null;
      if (mine && !mine.includes(-1)) {
        // Fitting both, an overload is the method's that declares as many type parameters (`Get<T>(url)`, never `Get(url)`).
        return sameArity(c) || !siblings.some((s) => typeParameterCount(s) === typeParameterCount(c) && shapeFits(s, c) && scoreOf(s, c, {}) >= scoreOf(iface, c, {}));
      }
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
  const arityTells = candidates.some(sameArity) && !candidates.every(sameArity);
  if (want.length === 0 && !arityTells && candidates.every((c) => ownParams(c.params).length === 0)) return told;
  let pool = candidates.filter((c) => ownParams(c.params).length === want.length);
  if (pool.length === 0) {
    pool = candidates.filter((c) => takesCount(c, want.length));
    // An interface method read with no parameters where every overload takes some: a signature-only member the reading
    // states none of (`abstract member Find: int -> Car option`), so its count tells nothing.
    if (pool.length === 0 && want.length === 0) return told;
  }
  // A private overload answers no interface.
  pool = keepIfAny(pool, (c) => c.visibility !== "private");
  /** Whether another method of the name states the overload more closely than this one does. */
  const claimed = (c: FunctionInfo, score: number, bound: Bindings): boolean => siblings.some((r) => shapeFits(r, c) && scoreOf(r, c, bound) > score);
  const rank = (bound: Bindings): FunctionInfo[] => {
    let best = -1;
    let out: FunctionInfo[] = [];
    for (const c of pool) {
      const score = scoreOf(iface, c, bound);
      if (score < 0) continue;
      if (score > best) {
        best = score;
        out = [c];
      } else if (score === best) out.push(c);
    }
    out = keepIfAny(out, sameArity);
    return keepIfAny(out, (c) => !claimed(c, best, bound));
  };
  const taken = new Set(binding.flatMap(rank));
  return taken.size > 0 ? pool.filter((c) => taken.has(c)) : rank({});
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
  const none = lettersOf([], undefined);
  return pairScores(want, have, none, none, typeKey ?? bareType).every((v, i) => v > 0 || (!!want[i]!.type && !!have[i]!.type && spelled(want[i]!.type!) === spelled(have[i]!.type!)));
}

/** The placeholders a method's parameters may be written as: its type's type parameters, and its own, which hide them. */
interface Letters { outer: ReadonlySet<string>; own: ReadonlySet<string> }

function lettersOf(outer: readonly string[], own: readonly string[] | undefined): Letters {
  return { outer: new Set(outer), own: new Set(own ?? []) };
}

/** Placeholder → the type it is bound to, as written. */
type Bindings = Readonly<Record<string, string>>;

/** The type an interface parameter written as exactly a placeholder of the interface (never one wrapping it, `[SwiftType]`) is bound to. */
function boundLetter(p: ParamInfo, letters: Letters, bound: Bindings): string | undefined {
  const name = p.typeParameter ?? (p.type ? spelled(p.type) : "");
  return letters.outer.has(name) && !letters.own.has(name) && Object.hasOwn(bound, name) ? bound[name] : undefined;
}

const typeParameterCount = (r: Requirement): number => r.typeParameterNames?.length ?? 0;

/** The items a test keeps, or all of them where it keeps none. */
function keepIfAny<T>(items: T[], test: (item: T) => boolean): T[] {
  const kept = items.length > 1 ? items.filter(test) : items;
  return kept.length > 0 ? kept : items;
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
 * bound (`Handle(TEvent e)` under `where TEvent : Event`), takes any: 0, and 1 where both sides write one. A placeholder
 * of the interface that `bound` binds reads as the bound type instead: a type parameter of the overload's class takes
 * that letter alone, and an overload writing the placeholder's own name as an alias of the type scores 3.
 */
function pairScores(want: readonly ParamInfo[], have: readonly ParamInfo[], wantLetters: Letters, haveLetters: Letters, keyOf: (t: string) => string, bound: Bindings = {}): number[] {
  return want.map((w, i) => {
    const b = have[i]?.type;
    if (!w.type || !b) return 0;
    const haveLetter = have[i]!.typeParameter ?? (isLetter(b, haveLetters) ? spelled(b) : undefined);
    const type = boundLetter(w, wantLetters, bound);
    if (type !== undefined) {
      const to = spelled(type);
      if ((haveLetter ?? spelled(b)) === to) return 2;
      // The witness written through the alias name itself (`typealias Pad = Data; fit(_ pad: Pad)`) is the bound type
      // in its closest spelling: it outranks an overload writing the bound type (`fit(spare: Data)`).
      if (haveLetter === undefined && spelled(b) === (w.typeParameter ?? spelled(w.type))) return 3;
      if (haveLetter !== undefined) return 0;
      return !haveLetters.outer.has(to) && keyOf(type) === keyOf(b) ? 1 : -1;
    }
    const wantLetter = w.typeParameter ?? (isLetter(w.type, wantLetters) ? spelled(w.type) : undefined);
    if (wantLetter !== undefined || haveLetter !== undefined) return wantLetter !== undefined && haveLetter !== undefined && wrapping(wantLetter) === wrapping(haveLetter) ? 1 : 0;
    if (spelled(w.type) === spelled(b)) return 2;
    return keyOf(w.type) === keyOf(b) ? 1 : -1;
  });
}

/** Whether a written type is a type parameter in scope, bare or marked as an array, a variadic or a reference of it (`T[]`). */
function isLetter(type: string, letters: Letters): boolean {
  const name = bareType(type);
  return letters.outer.has(name) || letters.own.has(name);
}

/** What a written type parameter carries around its name (`[]` of `T[]`). */
function wrapping(letter: string): string {
  return letter.replace(/^\w+/, "");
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
