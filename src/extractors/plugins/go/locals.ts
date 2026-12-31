import type { FunctionInfo, ParamInfo } from "../../../types/analysis.js";
import { splitTopLevel } from "../../shared/split-top-level.js";
import { blankStringLiterals } from "../shared/regex-base.js";
import { GO_CODE, wholeStatement } from "./code-lines.js";
import { bracketDelta, GO_TYPE_KEYWORDS, matchingClose, stripGoComment } from "./syntax.js";
import { callbackTakes, type LibraryGenericResult } from "./library-generics.js";
import { collectionBuilt, elementHolderType, goCollection, goElementInit, goExprType, namedGoType, namesGoType, structLiteralType, type GoTypeEnv } from "./element-types.js";

type LocalTypes = NonNullable<FunctionInfo["localTypes"]>;

/**
 * Result types of the constructors declared in the same file — `NewPgRepo` →
 * [`*PgRepo`], `NewRepo` → [`*PgRepo`, `error`]. A local initialised from one
 * (`r := NewPgRepo()`, `r, err := NewRepo()`) takes the result at its
 * position. A constructor declared in another file is not visible per file,
 * and its local stays untyped. A result that is a type parameter is null: each call has its own.
 */
export type GoConstructors = ReadonlyMap<string, ReadonlyArray<string | null>>;

/** What a body's reading is given beyond the parameters, and hands back for the passes that follow it. */
export interface GoBodyReading {
  env: GoTypeEnv;
  /** The receiver's name and type, when the function is a method: a field chain starts from it. */
  receiver?: { name: string; type: string } | null;
  /** Parameter types as written (`[]Club`, `map[string]*Club`), which the parsed parameters bare. */
  paramTypes?: ReadonlyMap<string, string>;
  /** The library generic calls the file can write (`lo.ErrorsAs`) → what gives the type of the call's first result (`libraryGenericResults`). */
  libraryGenerics?: ReadonlyMap<string, LibraryGenericResult>;
  /** Set by the reading: the type of a bare name as the body states it. */
  typeOfName?: (name: string) => string | null;
}

/** A short variable declaration at the start of a statement: `a, b := rhs`. */
const SHORT_DECL_RE = /^\s*([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*:=\s*(.*)$/;
/** `for k, v := range expr {` / `for v := range expr {`. */
const RANGE_RE = /^\s*for\s+([A-Za-z_]\w*)\s*(?:,\s*([A-Za-z_]\w*)\s*)?:=\s*range\s+(.+?)\s*\{?\s*$/;
/** The init statement of an `if` or `switch` (`if c, ok := m[k]` before its `;`), after an `else` too. */
const IF_INIT_RE = /^\s*(?:else\s+)?(?:if|switch)\s+([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*:=\s*(.+)$/;
/** A call of a (qualified) name written with type arguments: `pkg.Pick[*Club](xs)`. */
const GENERIC_CALL_RE = /^\s*[A-Za-z_][\w.]*\s*\[/;
/** A type switch's guard (`switch v := x.(type) {`): the name is one thing per clause, never a stated type. */
const TYPE_SWITCH_GUARD_RE = /\.\(\s*type\s*\)\s*\{?\s*$/;
/** A use of the bare name `err` that needs its type: a member read (`err.Error()`), a copy (`e := err`, `e = err`) or its address. */
const ERR_USE_RE = /(?<![\w.])err\s*\.|(?::=|[^=!<>:]=)\s*&?err\b(?!\s*[.(])|&err\b/;
/** `var a, b T`, `var a T = rhs`, `var a = rhs`. */
const VAR_DECL_RE = /^\s*var\s+([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*(.*)$/;
/** A statement that declares names by a value, which may go on over the lines behind it. */
const VALUE_DECL_RE = /^\s*(?:(?:(?:else\s+)?(?:if|switch|for)\s+)?[A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*\s*:=|var\s[^=(]*=)/;
/** Any other `:=` on the line — `if v, ok := …;`, `for _, u := range …`, `switch x := v.(type)`. */
const ANY_SHORT_DECL_RE = /([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*:=/g;

/**
 * Locals whose type the body states, per Go's declaration forms:
 *
 *   r := &PgRepo{…}   r := PgRepo{…}   r := new(PgRepo)   → *PgRepo / PgRepo / *PgRepo
 *   var r UserRepo    var r UserRepo = …                  → UserRepo (the declared type wins)
 *   var r = &PgRepo{…}                                    → *PgRepo
 *   r := NewPgRepo()  r, err := NewRepo(cfg)              → the same-file constructor's result
 *   u, err := repo.Find(id)   r := store.NewRepo()        → `from` that call: core types it by
 *                                                          the callee's declared (first) result
 *   c := s.ordersClient                                   → `from` that field
 *
 * Types are kept as written (`*PgRepo`, `repo.UserRepo`); the linker bares
 * them. A name declared more than once with different or unknown types
 * (`if r := other(); …` shadowing it), or shadowing a parameter of another
 * type, is left out — which declaration a call sees cannot be told here.
 * `declared` collects every name the body declares, typed or not, so the
 * caller can tell when the receiver variable is shadowed.
 */
export function extractGoLocalTypes(
  bodyLines: string[],
  params: readonly ParamInfo[],
  constructors?: GoConstructors,
  declared?: Set<string>,
  reading?: GoBodyReading,
): LocalTypes {
  const env = reading?.env;
  const receiver = reading?.receiver;
  const seen = new Map<string, Set<string>>();
  const unknown = new Set<string>();
  // Names bound to a value of a type this reading cannot state (everything `unknown` holds except a collection built
  // in place, which is typed as a collection and only left out of the emitted locals).
  const opaque = new Set<string>();
  const shapes = new Map<string, Set<string>>();
  const typeOfName = (name: string): string | null => {
    if (opaque.has(name)) return null;
    const stated = new Set([...(seen.get(name) ?? []), ...(shapes.get(name) ?? [])]);
    if (new Set([...stated].map(bareType)).size > 1) return null;
    if (stated.size >= 1) return [...stated][0]!;
    if (unknown.has(name)) return null;
    const param = reading?.paramTypes?.get(name) ?? params.find((p) => p.name === name)?.type;
    if (param) return param;
    if (receiver && name === receiver.name) return receiver.type;
    return env?.packageVars.get(name) ?? null;
  };
  if (reading) reading.typeOfName = typeOfName;
  // A name this function or file binds as a value: a qualifier that is one is no package.
  const isValueName = (name: string): boolean =>
    unknown.has(name) || seen.has(name) || shapes.has(name) || params.some((p) => p.name === name) || name === receiver?.name || !!env?.packageVars.has(name);
  // `lo.ErrorsAs[*Foul](err)`, `lo.Find(clubs, func(c Club) bool {`: a library generic call whose first result is a type argument
  // it writes, or what its callback takes. A package name the body binds as a value (`lo := …`) is no package.
  const libraryGenericType = (rhs: string): string | null => {
    const generics = reading?.libraryGenerics;
    if (!generics || generics.size === 0) return null;
    const head = /^\s*([A-Za-z_]\w*)\.([A-Za-z_]\w*)\s*([[(])/.exec(rhs);
    const at = head ? generics.get(`${head[1]}.${head[2]}`) : undefined;
    if (!head || at === undefined || (head[3] === "[") !== (typeof at === "number") || isBound(head[1]!)) return null;
    if (typeof at === "number") {
      const written = genericCall(rhs, typed, typeOfName, isValueName)?.typeArgs?.[at];
      return written && namesGoType(written) ? written : null;
    }
    const taken = callbackTakes(rhs);
    return taken && namesGoType(taken) ? at + taken : null;
  };
  const isBound = (name: string): boolean => isValueName(name) || fromCalls.has(name) || aliasFroms.has(name) || holderTypes.has(name) || elementFroms.has(name);
  const typed = env ?? { fields: new Map(), packageVars: new Map(), results: new Map() };
  const fromCalls = new Map<string, Set<string>>();
  // A `range` over a field, package variable or call result the body does not type (another file of the package
  // declares it): the name is the element of what that expression DECLARES, which the linker reads.
  const unknownCount = new Map<string, number>();
  const elementFroms = new Map<string, Set<string>>();
  const elementBinds = new Map<string, number>();
  // `q := p` (or `&p`): the name another name was assigned from, kept for the linker to type.
  const aliasFroms = new Map<string, Set<string>>();
  const aliasBinds = new Map<string, number>();
  // A range, an index or a receive over a value of a named type (`type Clubs []*Club`): the name is the element of what
  // that type is declared as, in this file or another of its package, which the linker reads.
  const holderTypes = new Map<string, Set<string>>();
  const holderBinds = new Map<string, number>();
  // The bindings that are a one-variable `range`: an index or a key over a slice, a map or an array, the payload over a
  // channel, which only the declaration tells apart.
  const receivedBinds = new Map<string, number>();
  const bindElementOf = (name: string, holder: string, received = false): void => {
    (holderTypes.get(name) ?? holderTypes.set(name, new Set()).get(name)!).add(holder);
    holderBinds.set(name, (holderBinds.get(name) ?? 0) + 1);
    if (received) receivedBinds.set(name, (receivedBinds.get(name) ?? 0) + 1);
    record(name, null);
  };
  // `first := Pick[*Club](xs)`: what a generic call's result is bound from, per name and call.
  const genericCalls = new Map<string, GenericCall | null>();
  // `for _, p := range Pick[[]*Club](x)`: the same, for the element of a generic call's result.
  const elementGenerics = new Map<string, GenericCall | null>();
  const record = (name: string, type: string | null): void => {
    if (name === "_") return;
    declared?.add(name);
    if (type === null) { unknown.add(name); opaque.add(name); unknownCount.set(name, (unknownCount.get(name) ?? 0) + 1); return; }
    let set = seen.get(name);
    if (!set) seen.set(name, (set = new Set()));
    set.add(type.replace(/\s+/g, ""));
  };
  /** A stated type, else — for the first variable — the one call it is initialised from. */
  const recordInit = (name: string, rhs: string, index: number, count: number): void => {
    let type = initializerType(rhs, index, count, constructors) ?? (index === 0 ? libraryGenericType(rhs) : null);
    if (type === null && index === 0 && name !== "_") {
      // A collection built in place: typed as one for the loops over it, never emitted as a local's type.
      const built = collectionBuilt(rhs);
      if (built) {
        declared?.add(name);
        unknown.add(name);
        let set = shapes.get(name);
        if (!set) shapes.set(name, (set = new Set()));
        set.add(built.replace(/\s+/g, ""));
        return;
      }
      // The element of a collection, a channel's payload, a type assertion: the type the right side states.
      type = goElementInit(rhs, typed, typeOfName);
      const holder = type === null ? elementHolderType(rhs, typed, typeOfName) : null;
      if (holder) { bindElementOf(name, holder); return; }
    }
    const alias = type === null && index === 0 && count === 1 && name !== "_" ? /^\s*&?\s*([A-Za-z_]\w*)\s*;?\s*$/.exec(rhs)?.[1] : undefined;
    if (alias && alias !== name && !GO_TYPE_KEYWORDS.has(alias) && alias !== "nil" && alias !== "true" && alias !== "false" && alias !== "iota") {
      (aliasFroms.get(name) ?? aliasFroms.set(name, new Set()).get(name)!).add(alias);
      aliasBinds.set(name, (aliasBinds.get(name) ?? 0) + 1);
      record(name, null);
      return;
    }
    const call = type === null && index === 0 ? singleCall(rhs) ?? fieldAlias(rhs) : null;
    if (call === null || name === "_") { record(name, type); return; }
    declared?.add(name);
    const generic = genericCall(rhs, typed, typeOfName, isValueName);
    // Every call-initialised name writes its entry, an unreadable call too: a null poisons the name, so a
    // second, typed binding of it cannot type the first.
    const at = `${name}\0${call}`;
    const prev = genericCalls.get(at);
    // Two calls of the name agreeing on what they bind say it; any other pair says nothing.
    genericCalls.set(at, genericCalls.has(at) && JSON.stringify(prev) !== JSON.stringify(generic) ? null : generic);
    let set = fromCalls.get(name);
    if (!set) fromCalls.set(name, (set = new Set()));
    set.add(call);
  };

  for (const [at, raw] of bodyLines.entries()) {
    if (!raw.includes("=") && !raw.includes("var")) continue;
    for (const own of statements(blankStringLiterals(stripGoComment(raw)))) {
      // The value of a declaration may go on over the next lines, which are read for the names they declare in their turn.
      const statement = VALUE_DECL_RE.test(own) ? wholeStatement(own, (n) => codeLine(GO_CODE.commentFreeLines(bodyLines)[at + 1 + n])) : own;
      // What is left to scan for declarations whose type is not read.
      let rest = own;
      // `for _, c := range clubs {` — the variable is the collection's element.
      const range = RANGE_RE.exec(statement);
      if (range) {
        // `range model.Clubs{…}`: a literal of a named type is that type.
        const ranged = goExprType(range[3]!, typed, typeOfName) ?? (/^[A-Za-z_][\w.]*\{/.test(range[3]!) ? structLiteralType(range[3]!) : null) ?? libraryGenericType(range[3]!);
        const coll = goCollection(ranged);
        const holder = coll ? null : namedGoType(ranged);
        const [first, second] = [range[1]!, range[2]];
        if (second) {
          record(first, null);
          if (holder && second !== "_") bindElementOf(second, holder);
          else record(second, coll && coll.kind !== "chan" ? coll.value : null);
          const from = !coll && !holder && second !== "_" ? rangeSource(range[3]!) : null;
          if (from) {
            const set = elementFroms.get(second) ?? elementFroms.set(second, new Set()).get(second)!;
            set.add(from);
            elementBinds.set(second, (elementBinds.get(second) ?? 0) + 1);
            const at = `${second}\0${from}`;
            const generic = genericCall(range[3]!, typed, typeOfName, isValueName);
            elementGenerics.set(at, elementGenerics.has(at) && JSON.stringify(elementGenerics.get(at)) !== JSON.stringify(generic) ? null : generic);
          }
        } else if (holder && first !== "_") bindElementOf(first, holder, true);
        else record(first, coll?.kind === "chan" ? coll.value : null);
        continue;
      }
      // `if c, ok := m[k]; ok {` — an element or an assertion in an if's init statement.
      const init = IF_INIT_RE.exec(statement);
      if (init) {
        const names = splitNames(init[1]!);
        const elem = goElementInit(init[2]!, typed, typeOfName);
        if (elem) {
          names.forEach((n, i) => record(n, i === 0 ? elem : null));
          continue;
        }
        // `if p := c.Captain; p != nil {`, `switch q := NewPlayer(); {`: typed like a short declaration, unless the name is
        // bound already (the initializer then shadows it: left untyped) or the header is a type switch's.
        // A generic call with written type arguments stays as read unless the library's signature gives the result
        // (`lo.ErrorsAs[Foul](err)`, `libraryGenericResults`). The tail of a chain through a member named like the
        // initializer (`desc.exp.Ok()` beside `if exp := …`) is a member, never this local (`ctx.tailHead` in core).
        // A name bound already does not stop it where this binding gives it no declared type (a second `ok` or `err`), or
        // the one type every binding of it states (`if foul, ok := lo.ErrorsAs[Foul](err)` twice).
        const known = libraryGenericType(init[2]!);
        const free = (n: string, i: number): boolean => {
          if (!isBound(n)) return true;
          const type = initializerType(init[2]!, i, names.length, constructors) ?? (i === 0 ? known : null);
          if (i > 0 && !namesGoType(type)) return true;
          const stated = seen.get(n);
          return !!type && !unknown.has(n) && stated?.size === 1 && stated.has(type.replace(/\s+/g, ""));
        };
        if (!TYPE_SWITCH_GUARD_RE.test(init[2]!) && (!GENERIC_CALL_RE.test(init[2]!) || known) && names.every(free)) {
          names.forEach((n, i) => recordInit(n, init[2]!, i, names.length));
          continue;
        }
      }
      const short = SHORT_DECL_RE.exec(statement);
      if (short && !/^\s*(?:if|for|switch|select|go|defer|return|case)\b/.test(statement)) {
        const names = splitNames(short[1]!);
        names.forEach((n, i) => recordInit(n, short[2]!, i, names.length));
        rest = own.slice(own.indexOf(":=") + 2);
      } else {
        const v = VAR_DECL_RE.exec(statement);
        if (v) {
          const names = splitNames(v[1]!);
          const tail = v[2]!.trim();
          if (tail.startsWith("=")) {
            names.forEach((n, i) => recordInit(n, tail.slice(1), i, names.length));
          } else {
            const type = tail.split("=")[0]!.trim();
            for (const n of names) record(n, type && !type.startsWith("(") ? type : null);
          }
          continue;
        }
      }
      // Declarations inside `if`/`for`/`switch` headers, or in a func literal:
      // their types are not read, but they shadow.
      ANY_SHORT_DECL_RE.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = ANY_SHORT_DECL_RE.exec(rest)) !== null) {
        for (const n of splitNames(m[1]!)) record(n, null);
      }
    }
  }

  const out: LocalTypes = [];
  for (const [name, types] of seen) {
    if (unknown.has(name) || new Set([...types].map(bareType)).size !== 1 || fromCalls.has(name)) continue;
    const type = [...types][0]!;
    const param = params.find((p) => p.name === name);
    if (param && (param.type ?? "").replace(/^\*/, "") !== type.replace(/^[*&]/, "")) continue;
    out.push({ name, type });
  }
  // The error a call returns (`if err := f(); err != nil`) is compared, wrapped and returned, and no link reads its type: a
  // member written on it (`err.Error()`), a copy of it or its address is the only use a row serves.
  const errorRead = (): boolean => bodyLines.some((l) => ERR_USE_RE.test(blankStringLiterals(stripGoComment(l))));
  for (const [name, calls] of fromCalls) {
    if (unknown.has(name) || seen.has(name) || params.some((p) => p.name === name)) continue;
    if (name === "err" && !errorRead()) continue;
    for (const from of calls) {
      // `r := s.repo`: a field read, typed by the field's declared type (`member`); a name written again may hold
      // something else, so it keeps only the plain alias the passes that follow a field's client read.
      const field = FIELD_ALIAS_RE.test(from) &&
        !bodyLines.some((l) => !/^\s*var\s/.test(l) && statements(blankStringLiterals(stripGoComment(l))).some((st) => assignsTo(st, name)));
      const generic = genericCalls.get(`${name}\0${from}`);
      out.push({ name, type: "", from, ...(field ? { member: true as const } : {}), ...(generic?.typeArgs ? { typeArgs: generic.typeArgs } : {}), ...(generic?.argTypes ? { argTypes: generic.argTypes } : {}) });
    }
  }
  for (const [name, froms] of elementFroms) {
    if (seen.has(name) || fromCalls.has(name) || params.some((p) => p.name === name) || name === receiver?.name) continue;
    // Every other binding of the name was an element read too (a name rebound to anything else says nothing).
    if ((unknownCount.get(name) ?? 0) !== (elementBinds.get(name) ?? 0)) continue;
    for (const from of froms) {
      const generic = elementGenerics.get(`${name}\0${from}`);
      out.push({ name, type: "", from, element: true, ...(generic?.typeArgs ? { typeArgs: generic.typeArgs } : {}), ...(generic?.argTypes ? { argTypes: generic.argTypes } : {}) });
    }
  }
  for (const [name, holders] of holderTypes) {
    if (holders.size !== 1 || seen.has(name) || fromCalls.has(name) || elementFroms.has(name) || params.some((p) => p.name === name) || name === receiver?.name) continue;
    // Every other binding of the name was an element read of that type too.
    if ((unknownCount.get(name) ?? 0) !== (holderBinds.get(name) ?? 0)) continue;
    const received = receivedBinds.get(name) ?? 0;
    // A name bound by a one-variable range and by anything else that reads an element says two things.
    if (received !== 0 && received !== holderBinds.get(name)) continue;
    out.push({ name, type: "", elementOfType: [...holders][0]!, ...(received !== 0 ? { received: true as const } : {}) });
  }
  for (const [name, aliases] of aliasFroms) {
    if (aliases.size !== 1 || seen.has(name) || fromCalls.has(name) || elementFroms.has(name) || params.some((p) => p.name === name) || name === receiver?.name) continue;
    // Every other binding of the name was this alias too, and nothing assigns it again.
    if ((unknownCount.get(name) ?? 0) !== (aliasBinds.get(name) ?? 0)) continue;
    if (bodyLines.some((l) => !/^\s*var\s/.test(l) && statements(blankStringLiterals(stripGoComment(l))).some((st) => assignsTo(st, name)))) continue;
    out.push({ name, type: "", aliasOf: [...aliases][0]! });
  }
  return out;
}

/** What a generic call states of the type parameters its result is declared with: explicit type arguments, or the argument types. */
interface GenericCall {
  typeArgs?: string[];
  argTypes?: Array<string | null>;
}

/**
 * `Pick[*Club](raw)` / `Pick(raw)`: a call of one bare name, the explicit type arguments it writes and the type of each
 * argument as far as the body states it. Null for any other call, or when it states neither (the linker then types the
 * result by the callee's declared one alone).
 */
function genericCall(rhs: string, env: GoTypeEnv, typeOfName: (name: string) => string | null, isValueName: (name: string) => boolean): GenericCall | null {
  const text = rhs.trim().replace(/;\s*$/, "");
  const head = /^([A-Za-z_]\w*)(?:\.([A-Za-z_]\w*))?\s*(\[)?/.exec(text);
  if (!head || GO_TYPE_KEYWORDS.has(head[1]!)) return null;
  // `model.Pick(cs)`: the qualifier is a package, so it is no name the body (or the file) binds as a value.
  if (head[2] && isValueName(head[1]!)) return null;
  let rest = text.slice(head[0].length - (head[3] ? 1 : 0)).trimStart();
  let typeArgs: string[] | undefined;
  if (rest.startsWith("[")) {
    const close = matchingClose(rest, 0);
    if (close < 0) return null;
    const parts = splitTopLevel(rest.slice(1, close), { trim: true, dropBlank: true });
    if (parts.length === 0 || !parts.every(writtenAsType)) return null;
    typeArgs = parts.map((t) => t.replace(/\s+/g, ""));
    rest = rest.slice(close + 1).trimStart();
  }
  if (!rest.startsWith("(") || matchingClose(rest, 0) !== rest.length - 1) return null;
  const args = splitTopLevel(rest.slice(1, -1), { trim: true });
  // Behind the comma that ends a list stands none; another empty one is a string of several lines.
  if (args.at(-1) === "") args.pop();
  const argTypes = args.map((a) => {
    const lit = /^&/.test(a) ? structLiteralType(a) : null;
    const type = lit ? `*${lit}` : (structLiteralType(a) ?? goExprType(a, env, typeOfName));
    return type ? type.replace(/\s+/g, "") : null;
  });
  const known = argTypes.some((t) => t !== null);
  if (!typeArgs && !known) return null;
  return { ...(typeArgs ? { typeArgs } : {}), ...(known ? { argTypes } : {}) };
}

/**
 * What a `range` iterates, as a receiver chain the linker reads the declared type of: `r.Clubs`, `Clubs` (a package
 * variable), `Load()`, `r.repo.All()`. Null for a literal, an index, a conversion or a chain of calls.
 */
function rangeSource(expr: string): string | null {
  const text = dropTypeArguments(expr.trim().replace(/^&/, ""));
  if (/^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/.test(text)) return text;
  // A chain of calls and fields off a name — `league.Players()`, `league.Club(id).Players()`, `r.repo.All()` — each
  // call spelled without its arguments, as a call chain is written for the linker.
  const head = /^[A-Za-z_]\w*/.exec(text);
  if (!head) return null;
  let rest = text.slice(head[0].length);
  let out = head[0];
  let calls = 0;
  let first = true;
  while (rest !== "") {
    // `Load()`: the head is itself the call.
    const step = first && rest.startsWith("(") ? ["", ""] : /^\.([A-Za-z_]\w*)/.exec(rest);
    if (!step) return null;
    if (step[1]) out += `.${step[1]}`;
    rest = rest.slice(step[0].length);
    first = false;
    if (rest.startsWith("(")) {
      const close = matchingClose(rest, 0);
      if (close < 0) return null;
      out += "()";
      calls++;
      rest = rest.slice(close + 1);
    }
  }
  return calls > 0 ? out : null;
}

/** A line without comments (`commentFreeLines`) with what its strings hold blanked. */
const codeLine = (line: string | undefined): string | undefined => (line === undefined ? undefined : blankStringLiterals(line));

/** A type without its pointer: `*Club` and `Club` are one for a member call. */
const bareType = (type: string): string => type.replace(/^[*&]/, "");

/** A plain assignment (`q = x`, `a, q = f()`, `q += 1`) of `name` on this line; a `:=` declaration is not one. */
function assignsTo(line: string, name: string): boolean {
  const lhs = /^[\s{};]*([\w\s,.*[\]]+?)\s*(?:[-+*/%&|^]|<<|>>|&\^)?=(?!=)/.exec(line);
  return !!lhs && lhs[1]!.split(",").some((part) => part.trim() === name);
}

/** `s.ordersClient`, `s.deps.repo` — a local standing for a field (or a chain of fields) of a value, which a pass may type through the field. */
const FIELD_ALIAS_RE = /^[a-z_]\w*(?:\.[A-Za-z_]\w*)+$/;
function fieldAlias(rhs: string): string | null {
  const m = /^\s*([a-z_]\w*(?:\.[A-Za-z_]\w*)+)\s*;?\s*$/.exec(rhs);
  return m ? m[1]! : null;
}

/** `repo.Find(id)` / `store.NewRepo()` — the whole expression is ONE call: its chain as a call names it, `repo.Find()`. */
/** Go's predeclared type names. */
export const GO_PREDECLARED_TYPES: ReadonlySet<string> = new Set([
  "any", "bool", "byte", "comparable", "complex64", "complex128", "error", "float32", "float64", "int", "int8", "int16", "int32",
  "int64", "rune", "string", "uint", "uint8", "uint16", "uint32", "uint64", "uintptr",
]);

/** Whether one bracketed element is written as a type (`int`, `*Club`, `[]string`, `pkg.Club`, `map[string]int`), not as an index value. */
function writtenAsType(part: string): boolean {
  const bare = part.trim().replace(/^(?:\*|\[\d*\])+/, "");
  if (/^map\[/.test(bare) || /^[A-Za-z_]\w*\.[A-Za-z_]\w*/.test(bare)) return true;
  return GO_PREDECLARED_TYPES.has(bare) || /^[A-Z][\w]*(?:\[.*\])?$/.test(bare);
}

/**
 * An explicit type-argument list after the callee dropped (`NewBox[int](x)` → `NewBox(x)`, `pkg.New[Club, *Player]()`),
 * only where every element is written as a type; an index expression (`handlers[k]()`, `fns[0]()`) stays as written.
 *
 * A local from a generic constructor written with type arguments (`NewBox[int]()`) drops the list when every element
 * is written as a type; `handlers[k]()` stays an index call.
 */
export function dropTypeArguments(text: string): string {
  const m = /^([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\[/.exec(text);
  if (!m) return text;
  const open = m[0].length - 1;
  const close = matchingClose(text, open);
  if (close < 0 || !/^\s*\(/.test(text.slice(close + 1))) return text;
  const inner = text.slice(open + 1, close);
  const parts = splitTopLevel(inner, { trim: true, dropBlank: true });
  if (parts.length === 0 || !parts.every(writtenAsType)) return text;
  return m[1] + text.slice(close + 1);
}

export function singleCall(rhs: string): string | null {
  // A dereferenced receiver calls the same method: `(*c).Response()` → `c.Response()`.
  const text = dropTypeArguments(rhs.trim().replace(/;\s*$/, "").replace(/^\(\s*\*\s*([A-Za-z_]\w*)\s*\)\./, "$1."));
  const m = /^([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\s*\(/.exec(text);
  if (!m || GO_TYPE_KEYWORDS.has(m[1]!) || /^(?:make|new|len|cap|append|string|int|float64|byte|rune)$/.test(m[1]!)) return null;
  const close = matchingClose(text, m[0].length - 1);
  if (close === text.length - 1) return `${m[1]}()`;
  // A chain of calls — `club.Address().City()`: each further `.name(…)` (or a field read) is a hop the linker types.
  let chain = `${m[1]}()`;
  let at = close + 1;
  while (at < text.length) {
    const hop = /^\.([A-Za-z_]\w*)(\s*\()?/.exec(text.slice(at));
    if (!hop) return null;
    at += hop[0].length;
    if (hop[2]) {
      const end = matchingClose(text, at - 1);
      if (end < 0) return null;
      at = end + 1;
      chain += `.${hop[1]}()`;
    } else chain += `.${hop[1]}`;
  }
  return chain;
}

/**
 * A line's statements: split at `;` outside brackets, and cut at a `}` that
 * closes a block the line did not open (a one-line body's end).
 */
function statements(line: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") {
      if (depth === 0) { out.push(line.slice(start, i)); start = i + 1; continue; }
      depth--;
    } else if (c === ";" && depth === 0) {
      out.push(line.slice(start, i));
      start = i + 1;
    }
  }
  out.push(line.slice(start));
  return out.filter((s) => s.trim());
}

function splitNames(text: string): string[] {
  return text.split(",").map((s) => s.trim()).filter(Boolean);
}

/**
 * The type the expression `rhs` gives the `index`-th of `count` variables it
 * initialises, or null when the expression does not state it.
 */
export function initializerType(rhs: string, index: number, count: number, constructors?: GoConstructors): string | null {
  const text = dropTypeArguments(rhs.trim().replace(/;\s*$/, ""));
  if (count === 1) {
    // `&T{…}` / `T{…}` / `pkg.T{…}` — a composite literal of a named type.
    const lit = /^(&?)\s*([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?)\s*\{/.exec(text);
    if (lit && !GO_TYPE_KEYWORDS.has(lit[2]!.split(".").pop()!)) return `${lit[1] ? "*" : ""}${lit[2]}`;
    const made = /^new\(\s*([A-Za-z_][\w.]*)\s*\)$/.exec(text);
    if (made && !GO_TYPE_KEYWORDS.has(made[1]!)) return `*${made[1]}`;
  }
  // `NewT(args)` — the whole expression is one call of a same-file constructor.
  const call = /^([A-Za-z_]\w*)\s*\(/.exec(text);
  if (call && constructors?.has(call[1]!)) {
    const close = matchingClose(text, call[0].length - 1);
    if (close === text.length - 1) {
      const results = constructors.get(call[1]!)!;
      if (results.length === count) return results[index] ?? null;
    }
  }
  return null;
}

/**
 * The package-level variables of a file whose type it states or its initializer gives: `var squad []Club`,
 * `var first = &Club{}`, `var registry = map[string]*Club{}`, `var home = NewClub()` (a same-file constructor), also
 * inside a `var ( … )` block. Name → type as written, with the line. A name declared twice is left out. What stands in
 * the brackets of a value of several lines (the fields of a literal) declares nothing.
 */
export function goPackageVars(lines: readonly string[], constructors?: GoConstructors): Array<{ name: string; type: string; line: number; from?: string }> {
  const out = new Map<string, { type: string; line: number; from?: string } | null>();
  const add = (name: string, type: string | null, line: number, from?: string): void => {
    if (name === "_") return;
    if (out.has(name) || (type === null && from === undefined)) { out.set(name, null); return; }
    out.set(name, { type: (type ?? "").replace(/\s+/g, ""), line, ...(from !== undefined ? { from } : {}) });
  };
  const read = (names: string[], tail: string, line: number): void => {
    const t = tail.trim();
    if (t.startsWith("=")) {
      const rhs = t.slice(1);
      names.forEach((n, i) => {
        const type = initializerType(rhs, i, names.length, constructors) ?? (names.length === 1 ? collectionBuilt(rhs) : null);
        // `var store = NewStore()`: no type is written; the call that initialises it is, for the linker to type.
        const from = type === null && i === 0 ? singleCall(rhs) : null;
        add(n, type, line, from ?? undefined);
      });
    } else {
      const type = t.split("=")[0]!.trim();
      for (const n of names) add(n, type && !type.startsWith("(") ? type : null, line);
    }
  };
  const code = GO_CODE.commentFreeLines(lines);
  let inBlock = false;
  let depth = 0;
  const readAt = (i: number, line: string, pattern: RegExp): void => {
    const m = pattern.exec(wholeStatement(line, (n) => codeLine(code[i + 1 + n])));
    if (m) read(splitNames(m[1]!), m[2]!, i + 1);
  };
  for (let i = 0; i < code.length; i++) {
    if (!inBlock && !code[i]!.startsWith("var")) continue;
    const line = blankStringLiterals(code[i]!);
    if (inBlock) {
      if (depth === 0) {
        if (/^\s*\)/.test(line)) { inBlock = false; continue; }
        readAt(i, line, /^\s+([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*(.*)$/);
      }
      depth += bracketDelta(line);
    } else if (/^var\s*\(\s*$/.test(line)) {
      inBlock = true;
      depth = 0;
    } else readAt(i, line, /^var\s+([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*(.*)$/);
  }
  return [...out].filter((e): e is [string, { type: string; line: number }] => e[1] !== null).map(([name, v]) => ({ name, ...v }));
}
