/**
 * Choosing between overloads of one arity by what the call's arguments are
 * (`CallInfo.argKinds`) and what each overload's parameters are declared as.
 * Language-agnostic: the plugin writes the argument kinds and folds declared
 * types to the same keys (`calls.overloadTypeKey`); this module only compares
 * keys — exact over assignable over unknown, never a guess where nothing is
 * known.
 */

import { ownValue } from "../extractors/shared/own-value.js";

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
export type Ranking = boolean | { readonly convertsTo: Readonly<Record<string, readonly string[]>>; readonly convertsAmong?: readonly string[]; readonly signedTwin?: Readonly<Record<string, string>>; /** Internal: skip the conversions among `convertsAmong` (they stay primitives). */ readonly withoutNarrowing?: boolean };

/** The ranking a language's call manifest states (`conversionRanks`, `convertsTo`). */
export function rankingOf(calls: { conversionRanks?: boolean; convertsTo?: Readonly<Record<string, readonly string[]>>; convertsAmong?: readonly string[]; signedTwin?: Readonly<Record<string, string>> } | undefined): Ranking {
  if (!calls?.conversionRanks) return false;
  return calls.convertsTo || calls.convertsAmong
    ? { convertsTo: calls.convertsTo ?? {}, ...(calls.convertsAmong ? { convertsAmong: calls.convertsAmong } : {}), ...(calls.signedTwin ? { signedTwin: calls.signedTwin } : {}) }
    : true;
}

/** A braced list argument's kind (`{a, b}`): its type is what the parameter it initializes says, so it is never told from a class. */
export const BRACED_LIST = "{}";
/**
 * A library constant (`Type.LIMIT`, a plugin's `argKindsOf`): a value of a type nobody states, never an array. It fits every
 * parameter as unknown but one whose key is an array (ends in `[]`), so `open(path, Mode.READ_ONLY)` never takes the `String[]` overload.
 */
export const CONSTANT_KIND = "#";

/** A constant kind is `#Owner`: where the project declares `Owner`, the field's type is the project's to say (it may be an array), so it stays unknown. */
const isLibraryConstant = (arg: string, types: TypeHierarchy): boolean => arg.startsWith(CONSTANT_KIND) && !(arg.length > 1 && types.ancestors(arg.slice(1)));

/**
 * A number of a width the expression does not state (`a * 2`, `-n`: a plugin's `argKindsOf`), at least an `int`: it fits
 * `int`, `long`, `float` and `double` as unknown, an `Object` parameter as any argument does, and never a reference type, a
 * `boolean`, a string or a narrower number.
 */
export const NUMERIC_KIND = "0";

/** The keys a number of an unstated width may be passed as. */
const NUMERIC_TARGETS: ReadonlySet<string> = new Set(["int", "long", "float", "double"]);

/**
 * A collection spread over a variadic parameter (Scala `xs: _*`): it fits the variadic tail, whatever the elements are, and
 * never a fixed parameter, so `book(seats: _*)` beside `book(Seat*)` and `book(List[Seat])` is the first.
 */
export const SPREAD_KIND = "*";

/**
 * What separates the two types of a variable a type test holds for (`Player as Keeper`: declared a `Player`, tested to be a
 * `Keeper`): it is of both, so it goes wherever either does, first where the tested type does. `Player as Keeper|Winger`: one
 * of the two, so only what takes both. `Player as ?`: it may be any narrower type as well.
 */
export const CAST_KIND = " as ";

/** A parameter key no braced list reaches (a template parameter's own type: nothing deduces from the list): the overload pass refuses it. */
export const NOT_FROM_BRACED_LIST = "!{}";

/** A parameter key no closure or lambda argument fits (a project class that is no functional type): the overload pass refuses it. */
export const NOT_A_LAMBDA_TARGET = "!->";

/**
 * A parameter key the argument at its position cannot reach: a project class whose constructor taking a temporary of the
 * argument's type is deleted (`TypeHierarchy.refusesTemporary`), passed a temporary of that type. The overload pass refuses it.
 */
export const NOT_FROM_TEMPORARY = "!&&";

/**
 * Whether an argument kind, as the call states it, is a temporary the call makes: a literal (a value key), a cast the
 * call spells (`~key`), or a construction of a library value type the language converts (`Ranking.convertsTo`, a key or
 * a target: C++ `std::string(x)`). A class name is none: the plugin states it for a dereference (`*owner`, `*it`), an
 * lvalue. Neither is a variable `@name`, a member chain `.x`, a library constant, a braced list or an unknown `?`.
 */
export function isTemporaryKind(kind: string | undefined, ranked: Ranking | undefined): boolean {
  if (!kind) return false;
  if (kind.startsWith("~") || isValueKind(kind, typeof ranked === "object" ? ranked.convertsAmong : undefined)) return true;
  if (typeof ranked !== "object") return false;
  return Object.hasOwn(ranked.convertsTo, kind) || Object.values(ranked.convertsTo).some((to) => to.includes(kind));
}

/** A kind the linker has not typed (`@name` a variable, `.chain` a member access, `+Name` an instance of a class: an application `Referee(…)`, a `this`): it says nothing about the overload. */
export function isDeferredKind(kind: string): boolean {
  return kind.startsWith("@") || kind.startsWith(".") || kind.startsWith("+");
}

/** A type passed as a value (`X.Type`, Swift's `String.self`), which the parameter's language may refuse (`calls.refusesArgument`). */
export function isTypeArgumentKind(kind: string): boolean {
  return kind.endsWith(".Type") && !isDeferredKind(kind);
}

/** A key no class can stand for: a primitive or the string type. */
export function isValueKey(key: string, extra?: readonly string[]): boolean {
  return Object.hasOwn(WIDENS_TO, key) || key === "string" || !!extra?.includes(key);
}

/** An argument kind that is a value (`isValueKey`, or a number of an unstated width): never an array, never a class of the project. */
export function isValueKind(kind: string, extra?: readonly string[]): boolean {
  return kind === NUMERIC_KIND || isValueKey(kind, extra);
}

/** `->N:void` / `->N:value` / `->N` / `->` as arity (null = open) and result (null = either); `->N!` a function type that may throw. */
function lambdaShape(key: string): { arity: number | null; result: "void" | "value" | null; throws: boolean } | null {
  const m = /^->(?:(\d+)(!)?)?(?::(void|value))?$/.exec(key);
  if (!m) return null;
  return { arity: m[1] != null ? Number(m[1]) : null, result: (m[3] as "void" | "value" | undefined) ?? null, throws: !!m[2] };
}

/** Whether two keys are function types that take the same stated number of parameters. */
export function functionAritiesMatch(a: string, b: string): boolean {
  const count = lambdaShape(a)?.arity;
  return count != null && count === lambdaShape(b)?.arity;
}

/** Whether two keys are function types that take a different number of parameters (`->0` and `->1`); an open count (`->`) says nothing. */
export function functionAritiesDiffer(a: string, b: string): boolean {
  const [x, y] = [lambdaShape(a)?.arity, lambdaShape(b)?.arity];
  return x != null && y != null && x !== y;
}

/** What the scorer knows of the project's classes: the supertypes of a type by simple name. */
export interface TypeHierarchy {
  /**
   * The type's supertypes (transitively), and whether every one of them is a project type (`closed`); null for a type the project
   * does not declare. `libraryReached`: one of them the project never declares, or only extends (`ClassInfo.extension`,
   * `ClassInfo.addsMethods`: a library type given members), so it is a library's, whatever `closed` says.
   */
  ancestors(type: string): { names: ReadonlySet<string>; closed: boolean; libraryReached?: boolean } | null;
  /**
   * The library types a value key may be passed as (the language's `calls.valueSupertypes`); undefined where the language does
   * not say, so a value argument beside a library-typed parameter stays unknown.
   */
  valueSupertypes?(valueKey: string): readonly string[] | undefined;
  /**
   * The keys of the library supertypes of a library class the language knows (the language's `calls.libraryAncestors`:
   * Java `IOException` → `Exception`, `Throwable`, …); undefined for a class it does not state, which stays unknown.
   */
  libraryAncestors?(typeKey: string): readonly string[] | undefined;
  /**
   * Whether the project class `type` has a constructor taking one argument of the key `arg` (the language's
   * `calls.convertingConstructors`): the argument then builds the class, so it fits the class as unknown, never impossible.
   */
  buildsFrom?(type: string, arg: string): boolean;
  /**
   * Whether the project class `type` refuses to be built from a temporary of the key `arg`: a constructor taking it by
   * rvalue reference is deleted (`ClassInfo.refusesTemporaryOf`), so only a named value of the type builds the class. `of`: the
   * type as the parameter writes it and the namespace of its function, which tell several classes of one name apart.
   */
  refusesTemporary?(type: string, arg: string, of?: { type: string; namespace: string }): boolean;
}

/**
 * How well one argument fits one parameter: 3 exact, 2 assignable (widening,
 * a subtype, a lambda of the right shape), 1 unknown (either side unknown, or
 * the parameter is the top type), 0 impossible. With `ranked` (the language ranks conversions: C++), the scale is one
 * wider — 4 exact, 3 assignable or a promotion, 2 a conversion between primitives (`int` to `double`), 1 unknown.
 */
export function argFit(arg: string, param: string | null, types: TypeHierarchy, ranked: Ranking = false): number {
  const opts = typeof ranked === "object" ? ranked : undefined;
  const extra = opts?.convertsAmong;
  const fit = plainFit(arg, param, types, extra);
  if (!ranked) return fit;
  // An unsigned key (C++ `uint`, `ulong`) fits as its signed twin does, a conversion at best where the keys differ: what a
  // width-only key gave `int` to `unsigned` before the sign was part of it.
  const argTwin = ownValue(opts?.signedTwin, arg);
  const paramTwin = param ? ownValue(opts?.signedTwin, param) : undefined;
  if (param && arg !== param && (argTwin || paramTwin) && fit === 0) {
    const base = plainFit(argTwin ?? arg, paramTwin ?? param, types, extra);
    if (base === 3) return 2;
    if (base === 2) return promoteOrConvert(argTwin ?? arg, paramTwin ?? param);
    if (base !== 0) return base;
  }
  if (fit === 3) return 4;
  // A key the plugin states converts to the parameter's (`convertsTo`): assignable, below an exact match.
  if (opts && param && ownValue(opts.convertsTo, arg)?.includes(param)) return 3;
  // Primitives the plugin lets convert to one another (C++ `int` to `uint8_t`): a conversion, the lowest rank that fits (a promotion, `bool` to `int`, is higher).
  if (fit === 0 && opts && !opts.withoutNarrowing && param && extra?.includes(arg) && extra.includes(param)) return promoteOrConvert(arg, param);
  if (fit !== 2) return fit;
  // A value kind assignable to another value kind: a promotion, else a conversion.
  return isValueKey(arg, extra) && isValueKey(param!, extra) ? promoteOrConvert(arg, param!) : 3;
}

/** 3 where `arg` promotes to `param` (`bool` to `int`), else 2: a conversion. */
const promoteOrConvert = (arg: string, param: string): number => (ownValue(PROMOTES_TO, arg)?.includes(param) ? 3 : 2);

function plainFit(arg: string, param: string | null, types: TypeHierarchy, extra?: readonly string[]): number {
  if (param === NOT_FROM_TEMPORARY || arg === SPREAD_KIND) return 0;
  if (!param || param === "?" || arg === "?" || isDeferredKind(arg)) return 1;
  // A braced list fits no parameter a template parameter types; any other (the list type, a class it may construct) as far as anyone can tell.
  if (arg === BRACED_LIST) return param === NOT_FROM_BRACED_LIST ? 0 : 1;
  const cast = declaredOfCast(arg);
  if (cast !== null) return castFit(cast, arg.slice(cast.length + CAST_KIND.length), param, types, extra);
  if (arg.startsWith(CONSTANT_KIND)) return param.endsWith("[]") && isLibraryConstant(arg, types) ? 0 : 1;
  // `~key`: a type a template parameter decides, known only by its spelling; a parameter spelled the same takes it exactly.
  if (arg.startsWith("~")) return arg.slice(1) === param ? 3 : 1;
  if (arg === NUMERIC_KIND) return numericFit(param, types, extra);
  const pLambda = lambdaShape(param);
  const aLambda = lambdaShape(arg);
  if (param === NOT_A_LAMBDA_TARGET) return aLambda ? 0 : 1;
  if (aLambda) {
    if (!pLambda) return isValueKey(param, extra) ? 0 : 1;
    if (aLambda.arity != null && pLambda.arity != null && aLambda.arity !== pLambda.arity) return 0;
    // A function that may throw is never one that may not; a parameter of no stated arity (an alias) says neither.
    if (aLambda.throws && !pLambda.throws && pLambda.arity != null) return 0;
    if (aLambda.result && pLambda.result && aLambda.result !== pLambda.result) return 0;
    return aLambda.arity != null && aLambda.result && pLambda.result ? 3 : 2;
  }
  if (arg === param) return 3;
  if (param === "object") return 1;
  if (arg === "null") return isValueKey(param, extra) && param !== "string" ? 0 : 1;
  const pointed = pointerFit(arg, param, types, extra);
  if (pointed !== null) return pointed;
  if (isValueKey(arg, extra)) {
    if (ownValue(WIDENS_TO, arg)?.includes(param)) return 2;
    if (isValueKey(param, extra) || pLambda) return 0;
    // A value never is a project class; an external type may be one of its supertypes (`CharSequence`, `Number`), unless the
    // language lists the ones it may be (`valueSupertypes`).
    if (types.ancestors(param)) return converts(param, arg, types);
    // A library class the language states the supertypes of is none a value converts to (`Throwable`, `Exception`).
    if (types.libraryAncestors?.(param)) return 0;
    const takes = types.valueSupertypes?.(arg);
    return takes && !takes.includes(param) ? 0 : 1;
  }
  // The argument is a class type.
  if (isValueKey(param, extra)) return 0;
  // An array, where the language lists what one may be passed as (`valueSupertypes`): no library class besides those, nor a function.
  if (arg.endsWith("[]") && !param.endsWith("[]") && !types.ancestors(param)) {
    const takes = types.valueSupertypes?.("[]");
    if (takes) return takes.includes(param) ? 1 : 0;
  }
  if (pLambda) return 1;
  const up = types.ancestors(arg);
  // A supertype's ancestors are listed by simple name (`buffer`): a parameter that writes its template arguments (`buffer<Char>`) is that supertype.
  if (up) {
    if (up.names.has(param) || up.names.has(param.replace(/<.*$/s, ""))) return 2;
    if (up.closed) return converts(param, arg, types);
    return reachesThroughLibrary(up.names, param, types) ? 2 : 1;
  }
  // A type the project does not declare cannot extend one it does, only build one by its constructor.
  if (types.ancestors(param)) return converts(param, arg, types);
  // A library class whose supertypes the language states (`calls.libraryAncestors`) is a subtype of each of them.
  return types.libraryAncestors?.(arg)?.includes(param) ? 2 : 1;
}

/** What a kind says its variable is declared as, where a type test of it holds or may (`CAST_KIND`); null for any other kind. */
export function declaredOfCast(kind: string): string | null {
  const at = kind.indexOf(CAST_KIND);
  return at > 0 ? kind.slice(0, at) : null;
}

/**
 * How well a variable declared as `declared` and tested to be a `tested` one fits a parameter (`CAST_KIND`). The more specific
 * overload is called: the tested type's own (3), one of a type between the two (2.75), the declared type's own (2.5), then any
 * other that takes either.
 */
function castFit(declared: string, tested: string, param: string, types: TypeHierarchy, extra?: readonly string[]): number {
  if (tested.includes("|")) return Math.min(...tested.split("|").map((one) => castFit(declared, one, param, types, extra)));
  const own = plainFit(declared, param, types, extra);
  const between = !!types.ancestors(param)?.names.has(declared);
  // It may be any narrower type: the overload of one ties with the declared type's.
  if (tested === "?") return own >= 2 && declared !== "object" || between ? 2 : isValueKey(param, extra) && types.ancestors(declared) ? 0 : 1;
  // A test for a supertype of the declared type says nothing new.
  if (types.ancestors(declared)?.names.has(tested)) return own;
  const fit = plainFit(tested, param, types, extra);
  // The top type's own overload is no better than one nobody can place the tested type against.
  if (declared === "object" || fit === 3) return fit;
  if (own === 3) return 2.5;
  return fit === 2 && between ? 2.75 : Math.max(fit, own);
}

/**
 * Whether one of a project class's supertypes the project does not declare is a library class whose stated supertypes
 * (`TypeHierarchy.libraryAncestors`) hold the library parameter type `param`: a class extending `RuntimeException` is a
 * `Throwable`. Never a project class's parameter: a library class cannot extend one.
 */
function reachesThroughLibrary(names: ReadonlySet<string>, param: string, types: TypeHierarchy): boolean {
  if (!types.libraryAncestors || types.ancestors(param)) return false;
  for (const n of names) if (!types.ancestors(n) && types.libraryAncestors(n)?.includes(param)) return true;
  return false;
}

/**
 * Whether the parameter key `sub` is a subtype of the library class `sup` by what the language states of library classes
 * (`TypeHierarchy.libraryAncestors`): a library class listing `sup`, or a project class naming `sup` or reaching it through
 * a library supertype it names. Never by the project's own hierarchy alone, which this does not order.
 */
function libraryNarrower(sub: string, sup: string, types: TypeHierarchy): boolean {
  if (!types.libraryAncestors || types.ancestors(sup)) return false;
  const up = types.ancestors(sub);
  if (up) return up.names.has(sup) || reachesThroughLibrary(up.names, sup, types);
  return !!types.libraryAncestors(sub)?.includes(sup);
}

/** A primitive, the box of one, or neither (undefined), in a language that tells them apart when it chooses (`calls.valueForm`). */
export type ValueForm = "primitive" | "boxed" | undefined;

/**
 * How one argument is passed to one parameter where the language looks for an overload taking the arguments as they are
 * before one that boxes or unboxes any (`calls.valueForm`).
 */
export interface Passing {
  /** `boxing`: only by boxing or unboxing it, if at all; `strict`: as it is, if at all. */
  by: "strict" | "boxing" | "unknown";
  /** Whether the parameter takes it; undefined where that is not known. */
  taken: boolean | undefined;
  /** The parameter is declared with the argument's own type. */
  exact?: true;
}

/**
 * How an argument of `kind` and `form` is passed to a parameter of the key `param`, written with the form `declared`;
 * `typeParameter`: the parameter is typed by a type parameter, the method's own (which takes any reference) or its class's.
 */
export function passingOf(kind: string, form: ValueForm, param: string | null, declared: ValueForm, types: TypeHierarchy, typeParameter?: "method" | "class"): Passing {
  const unknown: Passing = { by: "unknown", taken: undefined };
  if (kind === "?" || kind.startsWith("~") || kind.startsWith(CONSTANT_KIND) || isDeferredKind(kind)) return unknown;
  const by = form === "primitive" && declared !== "primitive" || form === "boxed" && declared === "primitive" ? "boxing" : "strict";
  if (typeParameter) return { by, taken: typeParameter === "method" && lambdaShape(kind) === null ? true : undefined };
  const fit = argFit(kind, param, types);
  if (param === null) return unknown;
  // A box is boxed to nothing else, and a primitive only to its own box: neither widens past it (`Long` never takes an `int`).
  if (fit === 0 || (form && declared === "boxed" && fit === 2)) return { by, taken: false };
  if (fit === 3) return { by, taken: true, ...(by === "strict" && !lambdaShape(kind) ? { exact: true as const } : {}) };
  // The top type takes whatever is known, a value the library types the language lists.
  const value = kind === NUMERIC_KIND ? "int" : kind;
  const sure = fit === 2 ? lambdaShape(kind) === null
    : param === "object" || kind === "null" || (isValueKind(kind) && !!types.valueSupertypes?.(value)?.includes(param)) || (kind === NUMERIC_KIND && param === "double");
  return { by, taken: sure ? true : undefined };
}

/** The key the argument at `a` is scored against: its parameter's, or the variadic tail's element (null: untyped). */
function keyAt(o: OverloadParams, a: number): string | null {
  if (o.variadic && a >= (o.restFrom ?? o.types.length - 1)) return o.tail ?? null;
  return o.types[a] ?? null;
}

/**
 * Whether overload `x` is more specific than `y` for the arguments `argKinds` by the library classes' stated supertypes: at
 * every argument the two keys are the same, or `x`'s is a stated subtype of `y`'s (`libraryNarrower`) that the argument is
 * known to fit (assignable or exact, never unknown), and they differ somewhere. Java and C# then call `x`: `wave(Exception)`
 * over `wave(Throwable)` for an exception the project derives from `Exception`. An argument of a library class the table
 * does not hold fits both keys as unknown and may be neither's subtype, so such a tie stays.
 */
function moreSpecific(x: OverloadParams, y: OverloadParams, argKinds: readonly string[], types: TypeHierarchy, ranked: Ranking): boolean {
  let narrower = false;
  for (let a = 0; a < argKinds.length; a++) {
    const kx = keyAt(x, a);
    const ky = keyAt(y, a);
    if (kx === ky) continue;
    if (kx === null || ky === null || !libraryNarrower(kx, ky, types) || argFit(argKinds[a]!, kx, types, ranked) < 2) return false;
    narrower = true;
  }
  return narrower;
}

/** How an argument that is no kind of the project class `param` fits it: unknown where a constructor of the class takes it (`TypeHierarchy.buildsFrom`), else impossible. */
const converts = (param: string, arg: string, types: TypeHierarchy): number => (types.buildsFrom?.(param, arg) ? 1 : 0);

/** How a number of an unstated width (`NUMERIC_KIND`) fits a parameter: 1 for a numeric key at least `int` wide or the top type, else as a value does. */
function numericFit(param: string, types: TypeHierarchy, extra?: readonly string[]): number {
  if (NUMERIC_TARGETS.has(param) || param === "object") return 1;
  if (isValueKey(param, extra) || lambdaShape(param) || pointerParts(param) || types.ancestors(param) || types.libraryAncestors?.(param)) return 0;
  const takes = types.valueSupertypes?.("int");
  return takes && !takes.includes(param) ? 0 : 1;
}

/** `int*` → `{ element: "int", stars: 1 }`: a key a plugin gives a pointer to a type that is no class of the project (`calls.overloadTypeKey`); null for any other key. */
export function pointerParts(key: string): { element: string; stars: number } | null {
  let stars = 0;
  while (key.charCodeAt(key.length - 1 - stars) === 42) stars++;
  return stars > 0 && stars < key.length ? { element: key.slice(0, key.length - stars), stars } : null;
}

/**
 * How a pointer key fits (null where neither key is one): two pointers by what they point at (the same depth, the element
 * as any two keys fit), a value or a string — a known non-pointer — never a pointer, a pointer never a value (a `bool` takes
 * one), and a class unknown at best (the key of a member chain may have lost its pointer).
 */
function pointerFit(arg: string, param: string, types: TypeHierarchy, extra?: readonly string[]): number | null {
  const a = pointerParts(arg);
  const p = pointerParts(param);
  if (!a && !p) return null;
  if (a && p) return a.stars === p.stars ? plainFit(a.element, p.element, types, extra) : 0;
  if (a) return param === "boolean" ? 1 : isValueKey(param, extra) ? 0 : 1;
  if (isValueKey(arg, extra)) return 0;
  // A class: the key may have lost a pointer (a member chain's type), so it never fits exactly, and what no pointer to it could take stays impossible.
  return Math.min(plainFit(arg, p!.element, types, extra), 1);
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
  /**
   * With a variadic parameter the language types (Java `Object... args`): the key of its element type, or null when unknown
   * (a type parameter). The arguments from `restFrom` on are scored against it, as against a fixed parameter (an array
   * passed whole, alone in the tail, matches `tailArray`). Undefined (C's `...`, an untyped pack): those arguments are not compared.
   */
  tail?: string | null;
  /** With `tail`: the key of the array type itself (what the language's type key makes of `String[]`), the one an array argument passed whole matches. */
  tailArray?: string;
}

/**
 * The overload the arguments fit best, by index into `candidates` (all of
 * which accept the call's arity), or -1 when the kinds cannot tell: every
 * argument unknown, no overload possible, or a tie at the top that the library classes' stated supertypes do not break
 * (one tied overload more specific than every other: `moreSpecific`).
 */
export function bestOverload(argKinds: readonly string[], candidates: readonly OverloadParams[], types: TypeHierarchy, ranked: Ranking = false): number {
  return rank(argKinds, candidates, types, ranked, false).best;
}

/**
 * The overloads (indexes into `candidates`) none of the arguments is known to misfit: where `bestOverload` finds a tie, the
 * family the call can mean. Every candidate when no argument's kind is known. With `ranked` (C++), an overload another one
 * outranks (`outranks`) is the less specialized and no part of it: `dribble(s, ball, cone, ec)` with a `char cone` beside
 * `dribble(S&, B&&, char, error_code&)` and `dribble(S&, B, Rule, error_code&)` is a tie among the `char` overloads alone.
 */
export function possibleOverloads(argKinds: readonly string[], candidates: readonly OverloadParams[], types: TypeHierarchy, ranked: Ranking = false): number[] {
  return rank(argKinds, candidates, types, ranked, true).possible;
}

/**
 * How well an argument in a variadic tail fits the element type: 1 where the tail is not typed, else the element's fit. The
 * array of the element counts too where the argument is the only one in the tail (an array passed whole); a value is never an array.
 */
function tailFit(arg: string, o: OverloadParams, argCount: number, types: TypeHierarchy, ranked: Ranking): number {
  if (!o.tail || arg === SPREAD_KIND) return 1;
  const own = argFit(arg, o.tail, types, ranked);
  const alone = argCount === (o.restFrom ?? o.types.length - 1) + 1;
  return isValueKind(arg) || !alone ? own : Math.max(own, argFit(arg, o.tailArray ?? `${o.tail}[]`, types, ranked));
}

/** `family`: whether the caller reads `possible` past a tie (`bestOverload` reads only `best`, -1 on any tie). */
function rank(argKinds: readonly string[], candidates: readonly OverloadParams[], types: TypeHierarchy, ranked: Ranking, family: boolean): { best: number; possible: number[] } {
  const all = candidates.map((_, i) => i);
  if (!argKinds.some((k) => k !== "?" && !isDeferredKind(k))) return { best: -1, possible: all };
  // The ranking without the plugin's narrowing conversions: an overload that fits only through one (`int` to `uint8_t`)
  // counts when no overload fits without, so a legal call is never left with nothing and a choice already made stays.
  const strict: Ranking = typeof ranked === "object" && ranked.convertsAmong ? { ...ranked, withoutNarrowing: true } : ranked;
  const among = typeof ranked === "object" ? ranked.convertsAmong : undefined;
  const tiers: Array<{ best: number; bestScore: number; bestTail: number; tie: boolean; possible: number[]; scores: Array<[number, number]> }> = [
    { best: -1, bestScore: -1, bestTail: -1, tie: false, possible: [], scores: [] },
    { best: -1, bestScore: -1, bestTail: -1, tie: false, possible: [], scores: [] },
  ];
  // Per candidate of a fixed arity, how each argument fits it (`leastSpecializedOut` reads them on a tie).
  const fitsOf = new Map<number, number[]>();
  candidates.forEach((o, i) => {
    let score = 0;
    const each: number[] | undefined = ranked ? [] : undefined;
    // What the tail's element type adds beyond one point per argument: it tells variadic overloads apart, never lifts one above a fixed overload.
    let tail = 0;
    let narrowed = false;
    for (let a = 0; a < argKinds.length; a++) {
      const param = o.types[a] ?? null;
      // An argument past a variadic parameter's position counts one point, as an unknown one does, unless the element type rules it out.
      if (o.variadic && a >= (o.restFrom ?? o.types.length - 1)) {
        const inTail = tailFit(argKinds[a]!, o, argKinds.length, types, ranked);
        if (inTail === 0) return;
        score += 1;
        // Only what the element type says beyond an unknown argument (fit 1) counts, so a longer tail never outweighs a shorter one.
        tail += Math.max(0, inTail - 1);
        continue;
      }
      const fit = argFit(argKinds[a]!, param, types, ranked);
      if (fit === 0) return;
      if (among && param && among.includes(argKinds[a]!) && among.includes(param) && argFit(argKinds[a]!, param, types, strict) === 0) narrowed = true;
      score += fit;
      each?.push(fit);
    }
    if (each && !o.variadic) fitsOf.set(i, each);
    const tier = tiers[narrowed ? 1 : 0]!;
    tier.possible.push(i);
    tier.scores.push([score, tail]);
    if (score > tier.bestScore || (score === tier.bestScore && tail > tier.bestTail)) {
      tier.best = i;
      tier.bestScore = score;
      tier.bestTail = tail;
      tier.tie = false;
    } else if (score === tier.bestScore && tail === tier.bestTail) tier.tie = true;
  });
  const used = tiers[0]!.possible.length > 0 ? tiers[0]! : tiers[1]!;
  if (!used.tie) return { best: used.best, possible: used.possible };
  let best = -1;
  if (types.libraryAncestors) {
    // A tie the library classes' stated supertypes may break: the one overload more specific than every other at the top.
    const top = used.possible.filter((_, n) => used.scores[n]![0] === used.bestScore && used.scores[n]![1] === used.bestTail);
    const specific = top.filter((i) => top.every((j) => j === i || moreSpecific(candidates[i]!, candidates[j]!, argKinds, types, ranked)));
    if (specific.length === 1) best = specific[0]!;
  }
  if (!ranked || !family) return { best, possible: used.possible };
  return { best, possible: leastSpecializedOut(used.possible, fitsOf, candidates) };
}

/**
 * The tied overloads no other one outranks (`outranks`). Each overload of a fixed arity reads as one token per argument:
 * `E` where it fits exactly, else its fit and its parameter's key (a template parameter's none); its mask is the set of
 * its `E` positions. One outranks another exactly where its mask holds the other's and more, and its tokens off its mask
 * are the other's there. So only overloads of a mask that holds another are indexed, by their tokens off it, and each
 * overload of a mask some other holds is one lookup per such mask: a tied family of thousands (one overload per model,
 * an argument of no known kind, at one score or several) is no scan of every pair.
 */
function leastSpecializedOut(possible: readonly number[], fitsOf: ReadonlyMap<number, number[]>, candidates: readonly OverloadParams[]): number[] {
  const tokenAt = (i: number, a: number): string => {
    const fit = fitsOf.get(i)![a]!;
    const param = candidates[i]!.types[a];
    return fit === 4 ? "E" : `${fit}${param && param !== "?" ? param : ""}`;
  };
  const ofMask = new Map<string, number[]>();
  for (const i of possible) {
    const fits = fitsOf.get(i);
    if (!fits) continue;
    let mask = "";
    for (const fit of fits) mask += fit === 4 ? "1" : "0";
    const members = ofMask.get(mask);
    if (members) members.push(i);
    else ofMask.set(mask, [i]);
  }
  // Per mask, the masks that hold it and more: the only ones an overload outranking one of it can have.
  const holds = (outer: string, inner: string): boolean => {
    for (let a = 0; a < inner.length; a++) if (inner[a] === "1" && outer[a] !== "1") return false;
    return true;
  };
  const above = new Map<string, string[]>();
  for (const inner of ofMask.keys()) {
    for (const outer of ofMask.keys()) {
      if (outer === inner || !holds(outer, inner)) continue;
      const list = above.get(inner);
      if (list) list.push(outer);
      else above.set(inner, [outer]);
    }
  }
  if (above.size === 0) return [...possible];
  // An overload's tokens with those at a mask's positions blanked.
  const offMask = (i: number, mask: string): string => {
    let key = "";
    for (let a = 0; a < mask.length; a++) key += mask[a] === "1" ? "\u0001" : `${tokenAt(i, a)}\u0001`;
    return key;
  };
  // Per mask that holds another, each overload of it by its tokens off the mask.
  const index = new Map<string, Map<string, number>>();
  for (const outers of above.values()) {
    for (const outer of outers) {
      if (index.has(outer)) continue;
      const byKey = new Map<string, number>();
      for (const i of ofMask.get(outer)!) {
        const key = offMask(i, outer);
        if (!byKey.has(key)) byKey.set(key, i);
      }
      index.set(outer, byKey);
    }
  }
  const tokens = (i: number): string[] => fitsOf.get(i)!.map((_, a) => tokenAt(i, a));
  const outranked = new Set<number>();
  for (const [inner, outers] of above) {
    for (const under of ofMask.get(inner)!) {
      for (const outer of outers) {
        const over = index.get(outer)!.get(offMask(under, outer));
        if (over !== undefined && outranks(tokens(over), tokens(under))) {
          outranked.add(under);
          break;
        }
      }
    }
  }
  return possible.filter((i) => !outranked.has(i));
}

/**
 * Where conversions are ranked (C++): whether the overload whose arguments read as `over` is more specialized than the one
 * they read as `under` (`leastSpecializedOut`'s tokens, both of a fixed arity) — an exact fit (`E`) wherever they differ,
 * at least once. An exact fit is never beaten at its position: a parameter a template parameter types (`Rule rule`,
 * unknown) deduces the argument's type exactly too, and partial ordering then takes the one that names it (`char cone`);
 * a better fit that is no exact one (a promotion) proves nothing beside an unknown parameter, which may deduce the
 * argument exactly. Where neither fits exactly, the two are alike only over the same parameter type: an argument of no
 * known kind may be a `long`, which `kick(F, long)` takes better than `kick(char, int)` does.
 */
function outranks(over: readonly string[], under: readonly string[]): boolean {
  let better = false;
  for (let a = 0; a < over.length; a++) {
    if (over[a] === under[a]) continue;
    if (over[a] !== "E") return false;
    better = true;
  }
  return better;
}
