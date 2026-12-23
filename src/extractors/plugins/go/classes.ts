import type { CallInfo, ClassInfo, FunctionInfo, ParamInfo, PropertyInfo } from "../../../types/analysis.js";
import { extractParamsFromDeclaration, findEndLine, type ParamParser } from "../shared/regex-base.js";
import { escapeRegex } from "../shared/path-utils.js";
import { goFuncVarParams, goInlineBodyColumn } from "./func-vars.js";
import { GO_PREDECLARED_TYPES, extractGoLocalTypes, goPackageVars, initializerType, type GoBodyReading, type GoConstructors } from "./locals.js";
import { addExpressionReceiverCalls, type GoTypeEnv } from "./element-types.js";
import { stripTypeModifiers } from "../../shared/type-parser.js";
import { applyEffects } from "../shared/member-effects-kit.js";
import { goMemberEffects } from "./member-effects.js";
import { goLiteralParams, typeLiteralParamCalls } from "./literal-params.js";
import { boundFromTags } from "./bound-tags.js";
import { goGenericSignature, goTypeParameterNames } from "./generic-signature.js";
import { libraryGenericResults } from "./library-generics.js";
import { withHeadPathNames } from "./head-paths.js";
import { bracketDelta, codeOfLine, goContainerResult, goResultTextAt, goResultTypes, splitGoStatements, splitGoTopLevel, stripGoComment } from "./syntax.js";
import { matchingParen } from "../shared/text-scan.js";
import { goPackageTables, typeTableRowCalls } from "./table-rows.js";

/** A call of `member` on the bare name `name` (`name.member(`, `name . member (`), never on a longer chain. */
function callSiteRegex(name: string, member: string): RegExp {
  return new RegExp(`(?<![\\w.])${escapeRegex(name)}\\s*\\.\\s*${escapeRegex(member)}\\s*\\(`);
}

/**
 * Go types as the linker needs them. Go declares methods OUTSIDE the type, in
 * any file of the package, so the generic class pass sees structs without
 * methods and methods as free functions — two types' `Load` collided in one
 * file, and `s.repo.Find()` had no class to start from. Here:
 *
 * - every method (`func (s *Svc) Run(…)`, pointer or value receiver) belongs
 *   to its receiver type: the struct's own ClassInfo when the file declares
 *   it, else a stub ClassInfo for the type carrying only this file's methods
 *   (core reads a type's stubs across one directory as one type);
 * - the receiver variable is a typed local of its method (`s` → `Svc`), so
 *   `s.validate()` reaches the type's own method;
 * - interfaces are `kind: "interface"`, `structural: true` (a Go type never
 *   names the interfaces it satisfies) with their method specs as methods and
 *   the interfaces they embed as `embeds` (`web.CRUDable` → `CRUDable`):
 *   core flattens those into the method set, and leaves the interface
 *   unmatched when one is not in the analysis. One with a type-set term
 *   (`~int | ~float64`) is never structural: no method set says it;
 * - struct fields cover embedded fields (`UserRepo`, `*Base`, named after the
 *   type, marked `embedded`), grouped names (`a, b *T`), one-line struct
 *   bodies and trailing comments;
 * - grouped parameters (`func f(a, b *Repo)`) give every name the type;
 * - locals initialised from a constructor declared in this file
 *   (`r := NewPgRepo()`) take its result type (see locals.ts).
 */
export function extractGoClasses(lines: string[], fns: FunctionInfo[], parseParam: ParamParser): ClassInfo[] {
  const classes = scanTypeDeclarations(lines, parseParam);
  const constructors = sameFileConstructors(lines, fns);

  const structs = new Map<string, ClassInfo>();
  for (const cls of classes) if (cls.kind !== "interface" && !structs.has(cls.name)) structs.set(cls.name, cls);
  const stubs = new Map<string, ClassInfo>();
  const libraryGenerics = libraryGenericResults(lines);
  // What this file states about fields, package variables and results, for the types a body does not declare.
  const env: GoTypeEnv = {
    fields: new Map(classes.flatMap((c) => c.properties.filter((p) => p.type).map((p) => [`${c.name}.${p.name}`, p.type!] as const))),
    packageVars: new Map(goPackageVars(lines, constructors).filter((v) => v.type).map((v) => [v.name, v.type] as const)),
    results: constructors,
  };
  /** The file's typed package variables, read once (`env.packageVars`), for `pkg.Name = …` writes and reads. */
  const packageTyped: ReadonlySet<string> = new Set(env.packageVars.keys());
  /** The file's package-level tables of an anonymous struct (`var tests = []struct{…}{…}`), for the table-test loops over them. */
  const packageTables = goPackageTables(lines);

  for (const fn of fns) {
    const decl = lines[fn.line - 1] ?? "";
    // A package-level function variable takes its literal's parameters (func-vars.ts).
    if (/^\s*func\b/.test(decl)) regroupParams(fn, lines, parseParam);
    else fn.params = groupedParams(goFuncVarParams(lines, fn.line - 1, fn.name, (t) => ({ name: t.trim(), type: null, defaultValue: null })).map((p) => p.name), parseParam);
    const recv = RECEIVER_RE.exec(decl);
    const receiver = recv && recv[5] === fn.name ? { name: recv[1], type: recv[3]! } : null;
    // `func (s *Squad[Car]) Add(c Car)`: the receiver's list names the type parameters this method sees.
    const receiverParams = receiver && recv![4] ? goTypeParameterNames(recv![4]) : [];
    if (receiverParams.length > 0) fn.typeParameterNames = receiverParams;
    if (receiver && recv![2]) fn.pointerReceiver = true;

    const inline = goInlineBodyColumn(decl, decl.indexOf(fn.name) + fn.name.length);
    const body = lines.slice(fn.line, fn.endLine);
    if (inline >= 0) body.unshift(decl.slice(inline));
    const declared = new Set<string>();
    const reading: GoBodyReading = { env, libraryGenerics, receiver: receiver?.name ? { name: receiver.name, type: receiver.type } : null, paramTypes: rawParamTypes(lines, fn) };
    const locals = extractGoLocalTypes(body, fn.params, constructors, declared, reading);
    // A name a function literal of the body binds as well is that literal's parameter inside it.
    const literals = goLiteralParams(body);
    const literalLines = new Map<string, Set<number>>();
    for (const [name, spans] of literals.bound) {
      const outer = name === receiver?.name ? receiver.type : reading.paramTypes?.get(name) ?? fn.params.find((p) => p.name === name)?.type;
      const bare = (t: string | null | undefined): string | undefined => t?.replace(/^\*/, "");
      if (declared.has(name) || (outer && spans.some((s) => bare(s.type) !== bare(outer)))) literalLines.set(name, typeLiteralParamCalls(fn, literals, name, inline >= 0 ? fn.line : fn.line + 1));
    }
    const generic = goGenericSignature(decl, fn.name, fn, reading.paramTypes ?? new Map());
    if (generic) fn.generic = generic;
    else delete fn.generic;
    if (receiver?.name && receiver.name !== "_") {
      // A local of the receiver's name shadows it somewhere in the body: the
      // receiver is no local of the whole method, and each call on the name
      // states its type where the shadowing is known (see `typeShadowedCalls`).
      const shadow = locals.findIndex((l) => l.name === receiver.name);
      if (shadow >= 0) locals.splice(shadow, 1);
      if (shadow >= 0 || declared.has(receiver.name)) typeShadowedCalls(lines, fn, receiver.name!, receiver.type, constructors, literalLines.get(receiver.name!));
      else locals.unshift({ name: receiver.name, type: receiver.type });
    }
    // A parameter the body redeclares in an inner block (`club := &Club{}` beside a `club *Car` parameter): each
    // call on the name states the type of the declaration it sees, where that is read.
    for (const param of fn.params) {
      const written = reading.paramTypes?.get(param.name) ?? param.type;
      if (param.isReceiver || !written || param.name === "_" || !declared.has(param.name) || goContainerResult(written)) continue;
      typeShadowedCalls(lines, fn, param.name, written, constructors, literalLines.get(param.name));
    }
    // The parameters of function literals in the body (`run := func(g *Garage) { g.Open() }`): typed like locals unless
    // the function binds the name another way.
    for (const { name, type } of literals.typed) {
      if (name === receiver?.name || declared.has(name) || locals.some((l) => l.name === name) || fn.params.some((p) => p.name === name)) continue;
      locals.push({ name, type, soft: true });
    }
    // Every name the body binds: a package variable of the same name is not what a call on it reads.
    const bound = new Set([...declared, ...literals.names]);
    if (bound.size > 0) fn.boundNames = [...bound];
    else delete fn.boundNames;
    // A bare call of a name the body binds (`kickoff := func() {…}`, `for _, kickoff := range handlers`) runs that value,
    // never the package function of the name.
    // `pool := pool()` calls the package function: the new name is in scope after the statement.
    if (bound.size > 0) {
      const selfInit = (name: string): boolean => {
        const word = new RegExp(`(?<![\\w.])${escapeRegex(name)}(?![\\w])`);
        const call = new RegExp(`(?<![\\w.])${escapeRegex(name)}\\s*\\(`);
        return body.some((l) => {
          const m = /^(.*?)(?::=|(?<![=!<>:])=(?!=))(.*)$/.exec(l);
          return !!m && word.test(m[1]!) && call.test(m[2]!);
        });
      };
      for (const c of fn.calls) if (!c.passed && !c.name.includes(".") && bound.has(c.name) && !selfInit(c.name)) c.boundLocally = true;
    }
    if (locals.length > 0) fn.localTypes = locals;
    else delete fn.localTypes;
    applyEffects(fn, goMemberEffects(lines, fn, body, inline >= 0 ? fn.line : fn.line + 1, receiver?.name ?? null, bound, packageTyped));
    typeBlockLocalCalls(lines, fn, declared, locals, receiver?.name, constructors, literalLines);
    typeSwitchCalls(lines, fn);
    if (reading.typeOfName) addExpressionReceiverCalls(fn, lines, env, reading.typeOfName);
    withHeadPathNames(lines, fn, receiver?.name, declared);
    typeTableRowCalls(lines, fn, packageTables, receiver?.name);

    if (!receiver) continue;
    const owner = structs.get(receiver.type) ?? stubs.get(receiver.type) ?? newStub(receiver.type, fn, stubs);
    owner.methods.push(fn);
    if (stubs.get(receiver.type) === owner) owner.endLine = Math.max(owner.endLine, fn.endLine);
  }
  return [...classes, ...stubs.values()].sort((a, b) => a.line - b.line);
}

/**
 * The type a declaration of `name` on one line states: `name := &Club{}`, `name := new(Club)`, `var name Club`, or a
 * type assertion's value (`name, ok := x.(*Car)`). Null where it is not stated (a call's result, an index, a second
 * variable of a pair).
 */
function statedDeclarationType(code: string, name: string, constructors?: GoConstructors): string | null {
  // A declaration is a `var` or a `:=`: a line with neither states no type, and no pattern is built for it.
  const hasVar = code.includes("var");
  if (!hasVar && !code.includes(":=")) return null;
  const v = hasVar ? new RegExp(`\\bvar\\s+${name}\\s+([*\\[\\]\\w.]+)\\s*(?:=|$)`).exec(code) : null;
  if (v) return v[1]!;
  if (!code.includes(":=")) return null;
  const d = new RegExp(`(?:^|[\\s(;])((?:[A-Za-z_]\\w*\\s*,\\s*)*${name}(?:\\s*,\\s*[A-Za-z_]\\w*)*)\\s*:=\\s*([^;]+)`).exec(code);
  if (!d) return null;
  const names = d[1]!.split(",").map((n) => n.trim());
  const rhs = d[2]!.trim();
  const assertion = /^[A-Za-z_][\w.]*\.\(\s*(\*?[A-Za-z_][\w.]*)\s*\)$/.exec(rhs);
  if (assertion) return names[0] === name ? assertion[1]! : null;
  return names.length === 1 ? initializerType(rhs, 0, 1, constructors) : null;
}

/** `type Match struct{…}` / `type Match interface{…}` / `type Match int` / `type Match = X` declared inside a function body. */
const BLOCK_TYPE_DECL_RE = /(?:^|[;{])\s*type\s+([A-Za-z_]\w*)(?:\[[^\]]*\])?\s+(?:=\s*)?[\w*\[\]]/g;

/**
 * A type the body declares itself (`func Shadow() { type Match struct{ n int }; m := Match{}; m.Play() }`) hides the
 * package type of that name: the locals it types and the constructions of it are of the block's own type, which no
 * project class stands for. They are dropped, and the locals listed as untyped so no namesake is guessed for their calls.
 *
 * A `type X` declared in a function body hides the package's `X` from that line on; runs after the struct-literal
 * pass on both front ends.
 */
export function hideShadowedTypes(lines: readonly string[], fn: FunctionInfo): void {
  const hidden = new Map<string, number>();
  for (let ln = fn.line; ln <= fn.endLine; ln++) {
    const code = stripGoComment(lines[ln - 1] ?? "");
    for (const m of (ln === fn.line ? code.slice(code.indexOf("{") + 1 || code.length) : code).matchAll(BLOCK_TYPE_DECL_RE)) {
      if (!hidden.has(m[1]!)) hidden.set(m[1]!, ln);
    }
  }
  if (hidden.size === 0) return;
  const bare = (t: string): string => t.replace(/^[*&\[\]]+/, "").replace(/\[.*$/, "");
  const untyped = new Set(fn.untypedLocals);
  const kept = (fn.localTypes ?? []).filter((l) => {
    const type = bare(l.type);
    // Locals carry no line: a type the function also built before declaring its own keeps its locals typed.
    if (!hidden.has(type) || fn.calls.some((c) => c.name === type && c.line < hidden.get(type)!)) return true;
    untyped.add(l.name);
    return false;
  });
  if (kept.length !== (fn.localTypes ?? []).length) {
    if (kept.length > 0) fn.localTypes = kept;
    else delete fn.localTypes;
    fn.untypedLocals = [...untyped];
  }
  // A use of the package type before the declaration keeps its link.
  const hides = (name: string, line: number): boolean => line >= (hidden.get(name) ?? Infinity);
  fn.calls = fn.calls.filter((c) => !hides(c.name, c.line) && !hides(bare(c.receiverType ?? ""), c.line));
}

const QUOTE_CHAR_RE = /["`']/;
const BODY_TOKEN_RE = /(?<![\w.])[A-Za-z_]\w*/g;

/**
 * A name the body declares in several blocks with different stated types (`s := NewClub()` in one `if`, `s :=
 * NewPlayer()` in the next): Go scopes each to its block, and the function-wide reading leaves the name untyped
 * because the declarations disagree. Each call on it states the type of the declaration it sees; a call in a block
 * whose declaration states no type stays as it was.
 *
 * A body-only local declared in several blocks with different stated types (`s := NewClub()` in one `if`, `s :=
 * NewPlayer()` in the next) is untyped function-wide; each call on it gets the `receiverType` of the declaration its
 * block sees, a block stating none leaving its call as it was. The body's identifiers are indexed once.
 */
function typeBlockLocalCalls(lines: readonly string[], fn: FunctionInfo, declared: ReadonlySet<string>, locals: ReadonlyArray<{ name: string }>, receiverName: string | undefined, constructors?: GoConstructors, literalLines?: ReadonlyMap<string, ReadonlySet<number>>): void {
  let codeLines: string[] | undefined;
  // Each identifier of the body (not one after a `.`) → the lines it stands on, read once for every declared name.
  let tokenLines: Map<string, number[]> | undefined;
  for (const name of declared) {
    if (name === "_" || name === receiverName || fn.params.some((p) => p.name === name) || locals.some((l) => l.name === name)) continue;
    codeLines ??= lines.slice(fn.line, fn.endLine).map((l) => {
      const c = stripGoComment(l);
      return QUOTE_CHAR_RE.test(c) ? c.replace(/"(?:[^"\\]|\\.)*"|`[^`]*`|'(?:[^'\\]|\\.)*'/g, '""') : c;
    });
    if (!tokenLines) {
      tokenLines = new Map();
      for (let k = 0; k < codeLines.length; k++) {
        for (const m of codeLines[k]!.matchAll(BODY_TOKEN_RE)) {
          const rows = tokenLines.get(m[0]);
          if (!rows) tokenLines.set(m[0], [k]);
          else if (rows[rows.length - 1] !== k) rows.push(k);
        }
      }
    }
    const types = new Set<string>();
    for (const k of tokenLines.get(name) ?? []) {
      const type = statedDeclarationType(codeLines[k]!, name, constructors);
      if (type) types.add(type.replace(/^[*&]/, ""));
    }
    if (types.size >= 2) typeShadowedCalls(lines, fn, name, null, constructors, literalLines?.get(name));
  }
}

/**
 * A method whose body declares a local of its receiver's name (`for _, c :=
 * range parts { c.Fit() }` in `func (c *Car) Service(parts []Part)`): Go
 * scopes that local to its block. A call `c.m()` outside every such block is
 * on the receiver, one inside a `range` over a parameter of slice type on its
 * element (`Part`); each states that type as its `receiverType`. A call in a
 * block whose local's type is not read here stays untyped, and the lines of `literalLines` are a function literal's
 * parameter's (`typeLiteralParamCalls`).
 */
function typeShadowedCalls(lines: readonly string[], fn: FunctionInfo, name: string, receiverType: string | null, constructors?: GoConstructors, literalLines?: ReadonlySet<number>): void {
  const spans: Array<{ from: number; to: number; type: string | null }> = [];
  const open: Array<{ depth: number; from: number; type: string | null }> = [];
  const decl = new RegExp(`(?:^|[\\s,(;])${name}\\s*(?:,\\s*[A-Za-z_]\\w*\\s*)*:=|\\bvar\\s+${name}\\b|,\\s*${name}\\s*:=`);
  const signature = lines.slice(fn.line - 1, fn.line + 2).join(" ");
  let depth = 0;
  for (let ln = fn.line; ln <= fn.endLine; ln++) {
    const code = codeOfLine(lines, ln);
    const start = depth;
    if (ln > fn.line && decl.test(code)) {
      const header = /^\s*(?:for|if|switch|select)\b/.test(code);
      const range = header ? new RegExp(`^\\s*for\\s+[A-Za-z_]\\w*\\s*,\\s*${name}\\s*:=\\s*range\\s+([A-Za-z_]\\w*)\\s*\\{`).exec(code) : null;
      const element = range ? new RegExp(`\\b${range[1]}\\s+\\[\\]\\*?([A-Za-z_][\\w.]*)`).exec(signature)?.[1] ?? null : null;
      const stated = range ? null : statedDeclarationType(code, name, constructors);
      // A header's local lives in the block it opens; any other in the block it stands in.
      open.push({ depth: header ? start : start - 1, from: ln, type: element ?? stated });
    }
    for (const c of code) {
      if (c === "{") depth++;
      else if (c === "}") {
        depth--;
        while (open.length > 0 && depth <= open[open.length - 1]!.depth) {
          const o = open.pop()!;
          spans.push({ from: o.from, to: ln, type: o.type });
        }
      }
    }
  }
  for (const o of open) spans.push({ from: o.from, to: fn.endLine, type: o.type });
  // What a call on `name` at a line sees: the written type outside every shadowing block, the innermost block's
  // declared type, or null where that block's declaration states none (a call result).
  const seenAt = (line: number): string | null => {
    const inside = spans.filter((s) => line >= s.from && line <= s.to);
    if (inside.length === 0) return receiverType;
    return inside.reduce((a, b) => (b.from >= a.from ? b : a)).type;
  };
  const added: CallInfo[] = [];
  for (const call of fn.calls) {
    const parts = call.name.split(".");
    if (parts.length !== 2 || parts[0] !== name || call.receiverType) continue;
    const apply = (c: CallInfo, type: string | null): void => {
      if (type) c.receiverType = type;
      // With no written type outside the blocks (a body-only local), a block stating none leaves its calls alone.
      else if (receiverType !== null) c.boundLocally = true;
    };
    apply(call, seenAt(call.line));
    // One row stands for every call of the name in the function, but the sites do not all see one declaration: a
    // call outside the shadowing block and one inside it are two rows, each with the type it sees.
    const site = callSiteRegex(name, parts[1]!);
    const have = new Set<string | null>([seenAt(call.line)]);
    for (let ln = fn.line + 1; ln <= fn.endLine; ln++) {
      if (ln === call.line || literalLines?.has(ln)) continue;
      const code = codeOfLine(lines, ln);
      const m = site.exec(code);
      if (!m) continue;
      const type = seenAt(ln);
      if (have.has(type)) continue;
      have.add(type);
      const extra: CallInfo = { ...call, line: ln, column: m.index };
      delete extra.receiverType;
      delete extra.boundLocally;
      apply(extra, type);
      added.push(extra);
    }
  }
  fn.calls.push(...added);
}

/** `func (s *Svc) Run(` / `func (Svc) Name(` / `func (s *Stack[T]) Push(` → receiver var, type, method. */
const RECEIVER_RE = /^func\s*\(\s*(?:([A-Za-z_]\w*)\s+)?(\*?)\s*([A-Za-z_]\w*)(?:\s*\[([^\]]*)\])?\s*\)\s*([A-Za-z_]\w*)/;

function newStub(name: string, first: FunctionInfo, stubs: Map<string, ClassInfo>): ClassInfo {
  const stub: ClassInfo = {
    name,
    extends: null,
    implements: [],
    decorators: [],
    methods: [],
    properties: [],
    isExported: /^[A-Z]/.test(name),
    memberSpanOnly: true,
    line: first.line,
    endLine: first.endLine,
  };
  stubs.set(name, stub);
  return stub;
}

/**
 * `type X struct {` / `type X[T any] interface {`, or the same inside a `type ( … )` group. A type-parameter list holds one
 * level of brackets in a constraint (`type Config[C Like[C, B], B any] struct {`).
 */
const TYPE_DECL_RE = /^(?:type\s+|\s+)([A-Za-z_]\w*)(?:\[((?:[^[\]]|\[[^[\]]*\])*)\])?\s+(struct|interface)\s*\{/;

/** A type-parameter list: names, then a constraint that starts like a type (`[T any]`, `[K, V ~int]`); `[N + 1]` is a length. */
const TYPE_PARAMETER_LIST_RE = /^\s*[A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*\s+[A-Za-z_~[]/;

const NAMED_TYPE_RE = /^(?:type\s+|\s+)([A-Za-z_]\w*)(?:\[((?:[^[\]]|\[[^[\]]*\])*)\])?\s+(=\s*)?(\S.*)$/;

/**
 * `type Status int`, `type Clubs []Club`, `type Handler func(c Club) error`, `type Level pkg.Base`: a defined type over
 * something that is neither a struct nor an interface, as a class of kind `type` whose methods are the ones declared on
 * it. An alias (`type A = B`) is no new type and a bracket that is no type-parameter list (`type Grid [3]Club`) is the
 * type's own text. The declaration ends where its brackets close (a func type's parameters may wrap lines). An alias
 * whose body spans lines (`type ( A = struct { … } )`) answers where it ends, so its fields are not read as declarations.
 */
function namedTypeDeclaration(lines: string[], i: number, line: string): ClassInfo | { skipTo: number } | null {
  const m = NAMED_TYPE_RE.exec(line);
  if (!m) return null;
  const alias = m[3] !== undefined;
  if (!alias && /^(?:struct|interface)\b/.test(m[4]!)) return null;
  let endLine = i + 1;
  let depth = bracketDelta(line);
  while (depth > 0 && endLine < lines.length) depth += bracketDelta(stripGoComment(lines[endLine++]!));
  if (alias) return { skipTo: endLine };
  const arrayLength = m[2] !== undefined && !TYPE_PARAMETER_LIST_RE.test(m[2]);
  const cls: ClassInfo = {
    name: m[1]!,
    extends: null,
    implements: [],
    decorators: [],
    methods: [],
    properties: [],
    isExported: /^[A-Z]/.test(m[1]!),
    kind: "type",
    line: i + 1,
    endLine,
  };
  const typeParameterNames = m[2] !== undefined && !arrayLength ? goTypeParameterNames(m[2]) : [];
  if (typeParameterNames.length > 0) cls.typeParameterNames = typeParameterNames;
  const over = !arrayLength ? NAMED_UNDERLYING_RE.exec(m[4]!.trim()) : null;
  if (over && !GO_PREDECLARED_TYPES.has(over[1]!)) cls.definedOver = over[1]!;
  return cls;
}

/** The one named type a defined type is written over: `Whistle[Match]`, `pkg.Base`, `base` (its bare name is the group). */
const NAMED_UNDERLYING_RE = /^(?:[A-Za-z_]\w*\.)?([A-Za-z_]\w*)(?:\[[^\]]*\])?$/;

/** Struct and interface declarations, top-level and in `type ( … )` groups. */
function scanTypeDeclarations(lines: string[], parseParam: ParamParser): ClassInfo[] {
  const out: ClassInfo[] = [];
  let inGroup = false;
  for (let i = 0; i < lines.length; i++) {
    const line = stripGoComment(lines[i]!);
    if (/^type\s*\(\s*$/.test(line)) { inGroup = true; continue; }
    if (inGroup && /^\)/.test(line)) { inGroup = false; continue; }
    // Outside a group only column-0 `type` declarations count: a function's
    // local types and a struct's inline-struct fields are not package types.
    if (!inGroup && !line.startsWith("type")) continue;
    const m = TYPE_DECL_RE.exec(line);
    if (!m) {
      const named = namedTypeDeclaration(lines, i, line);
      if (named) {
        const endLine = "endLine" in named ? named.endLine : named.skipTo;
        if ("endLine" in named) out.push(named);
        i = Math.max(i, endLine - 1);
      }
      continue;
    }
    const endLine = findEndLine(lines, i, "brace");
    const open = line.indexOf("{", m.index + m[0].length - 1);
    const cls: ClassInfo = {
      name: m[1]!,
      extends: null,
      implements: [],
      decorators: [],
      methods: [],
      properties: [],
      isExported: /^[A-Z]/.test(m[1]!),
      line: i + 1,
      endLine,
    };
    const segments = bodySegments(lines, i, open, endLine);
    const typeParameterNames = m[2] ? goTypeParameterNames(m[2]) : [];
    if (typeParameterNames.length > 0) cls.typeParameterNames = typeParameterNames;
    if (m[3] === "struct") {
      for (const seg of segments) cls.properties.push(...parseGoFields(seg.text));
      // Embedded fields promote their type's methods (the entity pass drops them as columns).
      const embeds = cls.properties.filter((p) => p.markers?.includes("embedded")).map((p) => p.name);
      if (embeds.length > 0) cls.embeds = embeds;
    } else {
      cls.kind = "interface";
      let complete = true;
      for (const seg of segments) {
        const spec = /^([A-Za-z_]\w*)\s*\(/.exec(seg.text);
        if (spec) cls.methods.push(methodSpec(spec[1]!, seg, parseParam));
        else if (/^[A-Za-z_][\w.]*$/.test(seg.text.trim())) (cls.embeds ??= []).push(seg.text.trim().split(".").pop()!); // embedded interface
        else complete = false; // type-set term
      }
      if (complete) cls.structural = true;
    }
    out.push(cls);
    i = Math.max(i, endLine - 1);
  }
  return out;
}

interface Segment { text: string; line: number; endLine: number }

/**
 * The members of a struct/interface body at its own depth, one per field or
 * method spec, comments stripped. A one-line body (`struct{ a int; b string }`)
 * splits on `;`; a member wrapped over several lines is joined.
 */
function bodySegments(lines: string[], declIdx: number, open: number, endLine: number): Segment[] {
  const decl = stripGoComment(lines[declIdx]!);
  const out: Segment[] = [];
  const push = (text: string, line: number, end: number) => {
    for (const part of splitGoStatements(text)) {
      const t = part.trim();
      if (t) out.push({ text: t, line, endLine: end });
    }
  };
  if (endLine === declIdx + 1) {
    const close = decl.lastIndexOf("}");
    if (open >= 0 && close > open) push(decl.slice(open + 1, close), declIdx + 1, declIdx + 1);
    return out;
  }
  if (open >= 0) push(decl.slice(open + 1), declIdx + 1, declIdx + 1);
  let pending: Segment | null = null;
  let depth = 0;
  for (let i = declIdx + 1; i < Math.min(endLine - 1, lines.length); i++) {
    const text = stripGoComment(lines[i]!);
    const delta = bracketDelta(text);
    if (pending) {
      pending.text += " " + text.trim();
      pending.endLine = i + 1;
      depth += delta;
      if (depth <= 0) { push(pending.text, pending.line, pending.endLine); pending = null; depth = 0; }
      continue;
    }
    if (delta > 0) {
      pending = { text: text.trim(), line: i + 1, endLine: i + 1 };
      depth = delta;
      continue;
    }
    push(text, i + 1, i + 1);
  }
  // The closing line may carry a last member (`  Name string }`).
  const last = stripGoComment(lines[endLine - 1] ?? "");
  const closeAt = last.lastIndexOf("}");
  if (endLine - 1 > declIdx && closeAt > 0) push(last.slice(0, closeAt), endLine, endLine);
  return out;
}

function methodSpec(name: string, seg: Segment, parseParam: ParamParser): FunctionInfo {
  const open = seg.text.indexOf("(");
  const close = matchingParen(seg.text, open);
  const params = close > open ? groupedParams(splitGoTopLevel(seg.text.slice(open + 1, close)), parseParam) : [];
  const results = close > open ? goResultTypes(seg.text.slice(close + 1)) : [];
  const ret = results.find((r) => r !== "error") ?? results[0] ?? null;
  const declared = goContainerResult(ret);
  return {
    name,
    params,
    returnType: ret ? stripTypeModifiers(ret, "go") : null,
    ...(declared ? { declaredReturnType: declared } : {}),
    isAsync: false,
    isExported: /^[A-Z]/.test(name),
    decorators: [],
    calls: [],
    line: seg.line,
    endLine: seg.endLine,
  };
}

/**
 * One struct member → its fields:
 *   `Name string \`json:"name"\``  → Name (tags as decorators)
 *   `a, b *PgRepo`                 → a, b
 *   `UserRepo` / `*Base` / `pkg.T` → UserRepo / Base / T, type as written, `embedded`
 * Func-typed and inline-struct fields are skipped (`interface{}`/`struct{}` kept).
 */
export function parseGoFields(member: string): PropertyInfo[] {
  let text = member.trim();
  if (!text) return [];
  let tags: string[] = [];
  const tag = /`([^`]*)`\s*$/.exec(text);
  if (tag) {
    tags = [...tag[1]!.matchAll(/(\w+):"((?:[^"\\]|\\.)*)"/g)].map((t) => `${t[1]}:"${t[2]}"`);
    text = text.slice(0, tag.index).trim();
  }
  const field = (name: string, type: string, embedded = false): PropertyInfo => {
    const prop: PropertyInfo = {
      name,
      type,
      visibility: /^[A-Z]/.test(name) ? "public" : "private",
      isStatic: false,
      isReadonly: false,
    };
    if (tags.length > 0) prop.decorators = tags;
    if (embedded) prop.markers = ["embedded"];
    const bound = boundFromTags(tags);
    if (bound) prop.boundFrom = bound;
    return prop;
  };

  const embedded = /^\*?\s*([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?)(?:\[[^\]]*\])?$/.exec(text);
  if (embedded) return [field(embedded[1]!.split(".").pop()!, text, true)];

  const named = /^([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s+(\S.*)$/.exec(text);
  if (!named) return [];
  const type = named[2]!.trim().replace(/\s+/g, " ");
  // Skip func-shaped and inline-struct fields, but keep `interface{}` / `struct{}`.
  if (/[{(]/.test(type.replace(/interface\s?\{\}|struct\s?\{\}/g, ""))) return [];
  return named[1]!.split(",").map((n) => n.trim()).filter((n) => n && n !== "_").map((n) => field(n, type));
}

/**
 * Re-read a function's parameter list with Go's grouping rule: in
 * `(a, b *Repo, id int)` the bare `a` shares the type written after it. The
 * per-parameter parser cannot see that, and took `a` for an anonymous
 * parameter of type `a`.
 */
function regroupParams(fn: FunctionInfo, lines: string[], parseParam: ParamParser): void {
  if (!fn.params.some((p) => p.name === "_")) return;
  const raw = extractParamsFromDeclaration(lines, fn.line - 1, fn.name, (t) => ({ name: t.trim(), type: null, defaultValue: null }));
  if (raw.length !== fn.params.length) return;
  fn.params = groupedParams(raw.map((p) => p.name), parseParam);
}

function groupedParams(raw: string[], parseParam: ParamParser): ParamInfo[] {
  const parsed = raw.map((r) => parseParam(r)).filter((p): p is ParamInfo => p !== null);
  if (parsed.length !== raw.length) return parsed;
  const named = raw.some((r) => /^[A-Za-z_]\w*\s+\S/.test(r.trim()));
  if (!named) return parsed;
  let pendingType: string | null = null;
  for (let i = raw.length - 1; i >= 0; i--) {
    const token = raw[i]!.trim();
    if (/^[A-Za-z_]\w*$/.test(token)) {
      parsed[i] = { name: token, type: pendingType, defaultValue: null };
    } else {
      pendingType = parsed[i]!.type;
    }
  }
  return parsed;
}

/**
 * Functions (not methods) declared in this file with their result types —
 * what `r := NewPgRepo()` initialises a local with.
 */
function sameFileConstructors(lines: string[], fns: FunctionInfo[]): GoConstructors {
  const out = new Map<string, string[]>();
  for (const fn of fns) {
    const decl = stripGoComment(lines[fn.line - 1] ?? "");
    const head = new RegExp(`^func\\s+${fn.name}\\s*(?:\\[[^\\]]*\\]\\s*)?\\(`).exec(decl);
    if (!head) continue;
    const results = goResultTextAt(decl, head[0].length - 1);
    const types = results ? goResultTypes(results.text) : [];
    if (types.length > 0) out.set(fn.name, types);
  }
  return out;
}

/**
 * `switch v := x.(type) { case *Club: v.Promote() }`: inside a clause naming ONE type the switch variable is that
 * type, so a call on it states it as its `receiverType`; a clause naming several, `default`, and anything outside a
 * clause stay untyped. The clause ends at the next `case`/`default` of the switch or its closing brace.
 */
function typeSwitchCalls(lines: readonly string[], fn: FunctionInfo): void {
  for (let ln = fn.line; ln <= fn.endLine; ln++) {
    const head = /^\s*switch\s+([A-Za-z_]\w*)\s*:=\s*.+\.\(\s*type\s*\)\s*\{\s*$/.exec(stripGoComment(lines[ln - 1] ?? ""));
    if (!head) continue;
    const name = head[1]!;
    let depth = 1;
    let clause: { from: number; type: string | null } | null = null;
    const spans: Array<{ from: number; to: number; type: string }> = [];
    const close = (to: number): void => {
      if (clause?.type) spans.push({ from: clause.from, to, type: clause.type });
      clause = null;
    };
    let end = fn.endLine;
    for (let i = ln + 1; i <= fn.endLine; i++) {
      const code = stripGoComment(lines[i - 1] ?? "").replace(/"(?:[^"\\]|\\.)*"|`[^`]*`|'(?:[^'\\]|\\.)*'/g, '""');
      const arm = depth === 1 ? /^\s*(?:case\s+(.+?)\s*:|default\s*:)/.exec(code) : null;
      if (arm) {
        close(i - 1);
        const one = arm[1] !== undefined && !arm[1].includes(",") ? arm[1].trim() : null;
        clause = { from: i, type: one && /^\*?[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?$/.test(one) && one !== "nil" ? one : null };
      }
      for (const c of code) {
        if (c === "{") depth++;
        else if (c === "}") depth--;
      }
      if (depth <= 0) { end = i; break; }
    }
    close(end);
    // One row stands for every call of the name in the function, but the clauses do not all bind one type: the row types
    // the site it was read at, and each other clause that names a type gets a row of its own (a call in a clause naming
    // several types or none keeps the untyped row it had).
    const typeAt = (line: number): string | null => spans.find((s) => line >= s.from && line <= s.to)?.type ?? null;
    const added: CallInfo[] = [];
    // The clause lines are read once per switch, and one site pattern per member.
    const sites = new Map<string, RegExp>();
    const cleaned = new Map<number, string>();
    const cleanLine = (at: number): string => {
      let code = cleaned.get(at);
      if (code === undefined) cleaned.set(at, (code = codeOfLine(lines, at)));
      return code;
    };
    for (const call of fn.calls) {
      const parts = call.name.split(".");
      if (parts.length !== 2 || parts[0] !== name || call.receiverType || call.line <= ln || call.line > end) continue;
      const own = typeAt(call.line);
      if (own) call.receiverType = own;
      let site = sites.get(parts[1]!);
      if (!site) sites.set(parts[1]!, (site = callSiteRegex(name, parts[1]!)));
      const have = new Set<string>(own ? [own] : []);
      for (const span of spans) {
        if (have.has(span.type)) continue;
        for (let at = span.from; at <= span.to; at++) {
          const m = site.exec(cleanLine(at));
          if (!m) continue;
          have.add(span.type);
          const extra: CallInfo = { ...call, line: at, column: m.index, receiverType: span.type };
          delete extra.boundLocally;
          added.push(extra);
          break;
        }
      }
    }
    fn.calls.push(...added);
  }
}

/** A function's parameter types as written (`clubs []Club`, `a, b map[string]*Club`), by name; grouped names share one. */
function rawParamTypes(lines: string[], fn: FunctionInfo): Map<string, string> {
  const out = new Map<string, string>();
  const decl = lines[fn.line - 1] ?? "";
  if (!/^\s*func\b/.test(decl)) return out;
  const raw = extractParamsFromDeclaration(lines, fn.line - 1, fn.name, (t) => ({ name: t.trim(), type: null, defaultValue: null })).map((p) => p.name.trim());
  let pending: string | null = null;
  for (let i = raw.length - 1; i >= 0; i--) {
    const named = /^([A-Za-z_]\w*)\s+(\S.*)$/.exec(raw[i]!);
    if (named) {
      pending = named[2]!.replace(/^\.\.\./, "[]");
      out.set(named[1]!, pending);
    } else if (/^[A-Za-z_]\w*$/.test(raw[i]!) && pending) out.set(raw[i]!, pending);
    else pending = null;
  }
  return out;
}
