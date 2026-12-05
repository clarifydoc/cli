/**
 * Choosing between overloads of one arity by what the call's arguments are
 * (`CallInfo.argKinds`) and what each overload's parameters are declared as.
 * Language-agnostic: the plugin writes the argument kinds and folds declared
 * types to the same keys (`calls.overloadTypeKey`); this module only compares
 * keys — exact over assignable over unknown, never a guess where nothing is
 * known.
 */

/** Primitive keys, each with the keys it widens to (`int` passes where a `long` is declared). */
const WIDENS_TO: Readonly<Record<string, readonly string[]>> = {
  byte: ["short", "int", "long", "float", "double"],
  short: ["int", "long", "float", "double"],
  char: ["int", "long", "float", "double"],
  int: ["long", "float", "double"],
  long: ["float", "double"],
  float: ["double"],
  double: [],
  boolean: [],
};

/**
 * The widenings that are promotions where a language ranks them above conversions (C++: `char`/`short`/`bool` to `int`,
 * `float` to `double`); every other entry of `WIDENS_TO` is then a conversion (`int` to `long`, `int` to `double` — so
 * `f(5)` beside `f(long)` and `f(double)` is a tie, as the compiler calls it ambiguous).
 */
const PROMOTES_TO: Readonly<Record<string, readonly string[]>> = {
  byte: ["int"],
  short: ["int"],
  char: ["int"],
  boolean: ["int"],
  float: ["double"],
};

/**
 * How a language ranks an argument's conversions to a parameter: `false` (every widening equal), `true` (exact >
 * promotion > conversion), or that plus the keys a plugin states one converts to (`convertsTo`, ranked assignable).
 */
export type Ranking = boolean | { readonly convertsTo: Readonly<Record<string, readonly string[]>> };

/** The ranking a language's call manifest states (`conversionRanks`, `convertsTo`). */
export function rankingOf(calls: { conversionRanks?: boolean; convertsTo?: Readonly<Record<string, readonly string[]>> } | undefined): Ranking {
  if (!calls?.conversionRanks) return false;
  return calls.convertsTo ? { convertsTo: calls.convertsTo } : true;
}

/** A key no class can stand for: a primitive or the string type. */
function isValueKey(key: string): boolean {
  return key in WIDENS_TO || key === "string";
}

/** `->N:void` / `->N:value` / `->N` / `->` as arity (null = open) and result (null = either). */
function lambdaShape(key: string): { arity: number | null; result: "void" | "value" | null } | null {
  const m = /^->(\d+)?(?::(void|value))?$/.exec(key);
  if (!m) return null;
  return { arity: m[1] != null ? Number(m[1]) : null, result: (m[2] as "void" | "value" | undefined) ?? null };
}

/** What the scorer knows of the project's classes: the supertypes of a type by simple name. */
export interface TypeHierarchy {
  /** The type's supertypes (transitively), and whether every one of them is a project type (`closed`); null for a type the project does not declare. */
  ancestors(type: string): { names: ReadonlySet<string>; closed: boolean } | null;
}

/**
 * How well one argument fits one parameter: 3 exact, 2 assignable (widening,
 * a subtype, a lambda of the right shape), 1 unknown (either side unknown, or
 * the parameter is the top type), 0 impossible. With `ranked` (the language ranks conversions: C++), the scale is one
 * wider — 4 exact, 3 assignable or a promotion, 2 a conversion between primitives (`int` to `double`), 1 unknown.
 */
export function argFit(arg: string, param: string | null, types: TypeHierarchy, ranked: Ranking = false): number {
  const fit = plainFit(arg, param, types);
  if (!ranked) return fit;
  if (fit === 3) return 4;
  // A key the plugin states converts to the parameter's (`convertsTo`): assignable, below an exact match.
  if (typeof ranked === "object" && param && ranked.convertsTo[arg]?.includes(param)) return 3;
  if (fit !== 2) return fit;
  // A value kind assignable to another value kind: a promotion, else a conversion.
  return isValueKey(arg) && isValueKey(param!) && !PROMOTES_TO[arg]?.includes(param!) ? 2 : 3;
}

function plainFit(arg: string, param: string | null, types: TypeHierarchy): number {
  if (!param || param === "?" || arg === "?" || arg.startsWith("@")) return 1;
  const pLambda = lambdaShape(param);
  const aLambda = lambdaShape(arg);
  if (aLambda) {
    if (!pLambda) return isValueKey(param) ? 0 : 1;
    if (aLambda.arity != null && pLambda.arity != null && aLambda.arity !== pLambda.arity) return 0;
    if (aLambda.result && pLambda.result && aLambda.result !== pLambda.result) return 0;
    return aLambda.arity != null && aLambda.result && pLambda.result ? 3 : 2;
  }
  if (arg === param) return 3;
  if (param === "object") return 1;
  if (arg === "null") return isValueKey(param) && param !== "string" ? 0 : 1;
  if (isValueKey(arg)) {
    if (WIDENS_TO[arg]?.includes(param)) return 2;
    if (isValueKey(param) || pLambda) return 0;
    // A value never is a project class; an external type may be one of its supertypes (`CharSequence`, `Number`).
    return types.ancestors(param) ? 0 : 1;
  }
  // The argument is a class type.
  if (isValueKey(param)) return 0;
  if (pLambda) return 1;
  const up = types.ancestors(arg);
  if (up) return up.names.has(param) ? 2 : up.closed ? 0 : 1;
  // A type the project does not declare cannot extend one it does.
  return types.ancestors(param) ? 0 : 1;
}

/** One overload's parameters, folded to keys (receivers left out), and whether the last takes any number. */
export interface OverloadParams {
  types: readonly (string | null)[];
  variadic: boolean;
  /**
   * Where the arguments no parameter types begin, when the function is variadic: the variadic parameter's own
   * position (Java `String... lines` — its default, the last parameter) or past every parameter (C's `...`, which is
   * no parameter: `log(int, const char*, ...)` still compares its format argument).
   */
  restFrom?: number;
}

/**
 * The overload the arguments fit best, by index into `candidates` (all of
 * which accept the call's arity), or -1 when the kinds cannot tell: every
 * argument unknown, no overload possible, or a tie at the top.
 */
export function bestOverload(argKinds: readonly string[], candidates: readonly OverloadParams[], types: TypeHierarchy, ranked: Ranking = false): number {
  return rank(argKinds, candidates, types, ranked).best;
}

/**
 * The overloads (indexes into `candidates`) none of the arguments is known to misfit: where `bestOverload` finds a tie, the
 * family the call can mean. Every candidate when no argument's kind is known.
 */
export function possibleOverloads(argKinds: readonly string[], candidates: readonly OverloadParams[], types: TypeHierarchy, ranked: Ranking = false): number[] {
  return rank(argKinds, candidates, types, ranked).possible;
}

function rank(argKinds: readonly string[], candidates: readonly OverloadParams[], types: TypeHierarchy, ranked: Ranking): { best: number; possible: number[] } {
  const all = candidates.map((_, i) => i);
  if (!argKinds.some((k) => k !== "?" && !k.startsWith("@"))) return { best: -1, possible: all };
  let best = -1;
  let bestScore = -1;
  let tie = false;
  const possible: number[] = [];
  candidates.forEach((o, i) => {
    let score = 0;
    for (let a = 0; a < argKinds.length; a++) {
      // Arguments past a variadic parameter's position are not compared.
      const fit = o.variadic && a >= (o.restFrom ?? o.types.length - 1) ? 1 : argFit(argKinds[a]!, o.types[a] ?? null, types, ranked);
      if (fit === 0) return;
      score += fit;
    }
    possible.push(i);
    if (score > bestScore) {
      best = i;
      bestScore = score;
      tie = false;
    } else if (score === bestScore) tie = true;
  });
  return { best: tie ? -1 : best, possible };
}
