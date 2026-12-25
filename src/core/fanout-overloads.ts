import type { ClassInfo, FunctionInfo, ParamInfo } from "../types/analysis.js";
import { functionAritiesDiffer, isValueKey } from "./overload-args.js";
import { arityOf } from "./overload-fit.js";

/** What else decides which overloads implement one interface method. */
export interface RequirementContext {
  /** The language's argument labels bind (manifest `bindingLabels`): an overload answers a method of its own labels only. */
  labelsBind?: boolean;
  /**
   * Both sides are of one language, which tells a type's methods of one name apart by their parameters (manifest
   * `overloadedMembers`): one that cannot take as many arguments as the method states is an overload of its own, also where
   * the class declares no other. Two languages may count one method differently (a Kotlin extension function's receiver is
   * the first parameter of the Java method implementing it).
   */
  countBinds?: boolean;
  /** The interface's other methods of the name: an overload that answers one of them, and not this one, is that one's. */
  siblings?: readonly Pick<FunctionInfo, "params" | "typeParameterNames">[];
  /** The implementing class's member aliases (`ClassInfo.memberTypeAliases`): the types it binds placeholders to. */
  bindings?: Readonly<Record<string, string>>;
  /**
   * What the implementing class closes the interface's type parameters over, one entry per way it does (`Referee :
   * IOfficiate<GoalEvent>, IOfficiate<CardEvent>`; `Repo<T> : IRepo<T>` binds `T` to its own). Empty where nothing states it.
   */
  typeArguments?: ReadonlyArray<Readonly<Record<string, string>>>;
  /** The overloads of the name the class's other parts declare (a C# `partial` one): a type argument one of them takes is answered there. */
  elsewhere?: readonly FunctionInfo[];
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
 * Where the number of arguments binds (`RequirementContext.countBinds`), a method that cannot take the interface method's
 * is ruled out, a class's only one too: `save(boolean flush)` implements no `save()`, which its base class answers.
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
 * side states parameters, or the interface method states none, every
 * overload takes some and the count does not bind. An empty list: no overload of the class implements
 * the method (its implementation is elsewhere, or the reading missed it).
 *
 * `RequirementContext.bindings` are the implementing class's member aliases (`ClassInfo.memberTypeAliases`): a parameter
 * written as an interface type parameter the class binds by one (`typealias SwiftType = Data`) takes the bound type only,
 * and an overload writing the placeholder name itself (the class's alias) takes it closest of all. Where no overload takes
 * it (the alias spells the type otherwise), the placeholder takes any again. `RequirementContext.typeArguments` bind the
 * interface's type parameters the same way: each list keeps its own best (`Remove(T)` of `IRepo<Club>` is `Remove(Club)`,
 * never `Remove(QueryText)`), and a letter bound to a type parameter of the class takes that letter only. A list no
 * overload takes lets the placeholder take any, whatever the other lists found, unless another part of the class holds
 * its overload (`RequirementContext.elsewhere`).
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
  // Each method is read once: the pairing below compares every overload with every method of the name.
  const read = new Map<Requirement, ReadParam[]>();
  const sideOf = (r: Requirement, names: readonly string[]): ReadParam[] => {
    let side = read.get(r);
    if (!side) read.set(r, (side = readParams(r, names, keyOf)));
    return side;
  };
  const pairsOf = (r: Requirement, c: FunctionInfo, bound: Bindings = {}): number[] => pairScores(sideOf(r, ifaceNames), sideOf(c, implNames), implNames, bound);
  const scoreOf = (r: Requirement, c: FunctionInfo, bound: Bindings): number => typeScore(pairsOf(r, c, bound));
  const closed = req.typeArguments?.length ? req.typeArguments.map((args) => readBindings({ ...req.bindings, ...args }, keyOf)) : [readBindings(req.bindings ?? {}, keyOf)];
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
  const arities = new Map<FunctionInfo, ReturnType<typeof arityOf>>();
  const arityFor = (c: FunctionInfo): ReturnType<typeof arityOf> => {
    let arity = arities.get(c);
    if (!arity) arities.set(c, (arity = arityOf(ownParams(c.params), c.variadic)));
    return arity;
  };
  const takes = (c: FunctionInfo, n: number): boolean => n >= arityFor(c).min && n <= arityFor(c).max;
  const shapeFits = (r: Requirement, c: FunctionInfo): boolean => {
    if (req.labelsBind && labelsOf(r.params) !== labelsOf(c.params)) return false;
    return takes(c, sideOf(r, ifaceNames).length);
  };
  if (req.countBinds) {
    const taking = candidates.filter((c) => takes(c, sideOf(iface, ifaceNames).length));
    if (taking.length === 0) return [];
    narrowed ||= taking.length < candidates.length;
    candidates = taking;
  }
  if (siblings.length > 0) {
    const bounds: Bindings[] = req.typeArguments?.length ? closed : [{}];
    const own = candidates.filter((c) => {
      const readings = shapeFits(iface, c) ? bounds.map((b) => pairsOf(iface, c, b)) : [];
      if (readings.some((pairs) => !pairs.includes(-1))) {
        // Fitting both, an overload is the method's that declares as many type parameters (`Get<T>(url)`, never `Get(url)`).
        return sameArity(c) || !siblings.some((s) => typeParameterCount(s) === typeParameterCount(c) && shapeFits(s, c) && bounds.every((b, i) => scoreOf(s, c, b) >= typeScore(readings[i]!)));
      }
      const mine = readings[0];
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
    pool = candidates.filter((c) => takes(c, want.length));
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
  const answeredElsewhere = (bound: Bindings): boolean => !!req.elsewhere?.some((c) => shapeFits(iface, c) && scoreOf(iface, c, bound) > 0);
  const taken = new Set(closed.flatMap((bound) => {
    const own = rank(bound);
    return own.length > 0 || answeredElsewhere(bound) ? own : rank({});
  }));
  return pool.filter((c) => taken.has(c));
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

/**
 * Whether an implementation's method takes a requirement's arguments as far as the types tell: its labels where labels
 * bind, its number of arguments, and no pair of stated types keyed apart. A type parameter on either side takes any.
 */
export function fitsRequirement(
  requirement: Requirement,
  requirementTypeParams: readonly string[],
  body: FunctionInfo,
  bodyTypeParams: readonly string[],
  typeKey: ((t: string) => string) | undefined,
  { labelsBind, bindings }: Pick<RequirementContext, "labelsBind" | "bindings"> = {},
): boolean {
  if (!mayBeDefaultOf(requirement, body, undefined, labelsBind)) return false;
  const keyOf = typeKey ?? bareType;
  return !pairScores(readParams(requirement, requirementTypeParams, keyOf), readParams(body, bodyTypeParams, keyOf), bodyTypeParams, readBindings(bindings ?? {}, keyOf)).includes(-1);
}

/**
 * Whether a body in another part of the requirement's type (a protocol extension) may be the default a call of the
 * requirement runs: it takes the requirement's arguments, under its labels where labels bind, no function type at a
 * position takes another number of parameters (`((T) -> Void)?` is no default for `(() -> Void)?`), and no value type stands
 * where the requirement writes another (`String` for `Int`). Any other type decides nothing: an alias, an associated type
 * or a type parameter may spell one type in two ways.
 */
export function mayBeDefaultOf(requirement: Requirement, body: FunctionInfo, typeKey: ((t: string) => string) | undefined, labelsBind = false): boolean {
  const want = ownParams(requirement.params);
  const have = ownParams(body.params);
  if (!takesCount(body, want.length) || (labelsBind && labelsOf(want) !== labelsOf(have))) return false;
  if (!typeKey) return true;
  return want.every((w, i) => {
    const h = have[i];
    if (!w.type || !h?.type) return true;
    const [wanted, had] = [typeKey(w.type), typeKey(h.type)];
    return !functionAritiesDiffer(wanted, had) && (wanted === had || !isValueKey(wanted) || !isValueKey(had));
  });
}

/** One parameter as the pairing reads it. */
interface ReadParam {
  /** The written type, blank where none is stated. */
  spelled: string;
  key: string;
  /** The type parameter it is written as, bare or marked as an array, a variadic or a reference of it (`T[]`). */
  letter?: string;
  /** The type parameter is the method's own, which hides one of its type's of the name. */
  own?: boolean;
  /** Its type's type parameter it is written as exactly (never one wrapping it, `[SwiftType]`): what the class's bindings name. */
  placeholder?: string;
}

/** The parameters a call passes of a method whose type declares the type parameters `outer`. */
function readParams(r: Requirement, outer: readonly string[], keyOf: (t: string) => string): ReadParam[] {
  return ownParams(r.params).map((p) => {
    if (!p.type) return { spelled: "", key: "" };
    const written = spelled(p.type);
    const letter = p.typeParameter ?? written;
    const isOwn = (name: string): boolean => !!r.typeParameterNames?.includes(name);
    const name = bareType(letter);
    return {
      spelled: written, key: keyOf(p.type),
      ...(p.typeParameter !== undefined || outer.includes(name) || isOwn(name) ? { letter, own: isOwn(name) } : {}),
      ...(outer.includes(letter) && !isOwn(letter) ? { placeholder: letter } : {}),
    };
  });
}

/** Placeholder → the type it is bound to. */
type Bindings = Readonly<Record<string, { spelled: string; key: string }>>;

const readBindings = (types: Readonly<Record<string, string>>, keyOf: (t: string) => string): Bindings =>
  Object.fromEntries(Object.entries(types).map(([name, type]) => [name, { spelled: spelled(type), key: keyOf(type) }]));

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
 * bound (`Handle(TEvent e)` under `where TEvent : Event`), takes any: 0, and 1 where both sides write one of the method's
 * own (`<T> send(T)`); a class's letter facing the interface's says nothing, as the two are other placeholders
 * (`ListBoard<T> : Board<List<T>>`), nor does a method's own facing it. A placeholder
 * of the interface that `bound` binds reads as the bound type instead: a type parameter of the overload's class takes
 * that letter alone, and an overload writing the placeholder's own name as an alias of the type scores 3.
 */
function pairScores(want: readonly ReadParam[], have: readonly ReadParam[], implNames: readonly string[], bound: Bindings): number[] {
  return want.map((w, i) => {
    const h = have[i];
    if (!w.spelled || !h?.spelled) return 0;
    if (w.placeholder !== undefined && Object.hasOwn(bound, w.placeholder)) {
      const to = bound[w.placeholder]!;
      if ((h.letter ?? h.spelled) === to.spelled) return 2;
      // The witness written through the alias name itself (`typealias Pad = Data; fit(_ pad: Pad)`) is the bound type
      // in its closest spelling: it outranks an overload writing the bound type (`fit(spare: Data)`).
      if (h.letter === undefined && h.spelled === w.placeholder) return 3;
      if (h.letter !== undefined) return 0;
      return !implNames.includes(to.spelled) && to.key === h.key ? 1 : -1;
    }
    if (w.letter !== undefined || h.letter !== undefined) return w.own && h.own && wrapping(w.letter!) === wrapping(h.letter!) ? 1 : 0;
    if (w.spelled === h.spelled) return 2;
    return w.key === h.key ? 1 : -1;
  });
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
export function ownParams(params: readonly ParamInfo[]): ParamInfo[] {
  return params.filter((p) => !p.isReceiver && !p.phantom);
}

/** Whether a declaration can be called with as many arguments as a requirement states. */
export function takesCountOf(requirement: Requirement, body: FunctionInfo): boolean {
  return takesCount(body, ownParams(requirement.params).length);
}

/**
 * Whether an interface's method is a static it writes a body for (Java `static Rules of()`, a Kotlin companion's function):
 * no implementing class answers it.
 */
export function isOwnStatic(requirement: Pick<FunctionInfo, "seesOuterTypeParameters">): boolean {
  return requirement.seesOuterTypeParameters === false;
}

/** Whether a method is called on its type, not on an instance, whichever field its plugin states that in. */
export function calledOnType(fn: Pick<FunctionInfo, "isStatic" | "classLevel" | "seesOuterTypeParameters">): boolean {
  return !!fn.isStatic || !!fn.classLevel || fn.seesOuterTypeParameters === false;
}

/** A class's own type parameters in order, whichever field its plugin states them in. */
export function classTypeParameters(cls: ClassInfo): readonly string[] {
  return cls.typeParameterNames ?? cls.typeParameters ?? [];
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
