/**
 * Callable value flow (the solver behind the `value-flow` link strategy).
 *
 * A function is often not called by its name: it is stored in a local, handed on as an argument, kept in a
 * field or a list, returned from a factory, and run later through whatever holds it. Plugins state the
 * steps as neutral facts (`FunctionInfo.valueFlow`, `FileAnalysis.moduleValueFlow`: seed, copy, arg, result,
 * return, invoke); this module joins them, language-agnostically, into the functions each invoke site runs.
 *
 * Inclusion-based (Andersen style), flow- and context-insensitive: every cell holds a set of functions, a copy
 * makes the source's set part of the destination's, and a worklist runs until nothing changes. What a wrapper hands
 * back is then read per call (`arrivals`): an invoke runs those its cell can hold through matched calls. Which functions
 * a call reaches (needed to bind its arguments to formals and its result to a cell) comes from the ordinary
 * links at that call site plus what the solver itself finds the call's cell holding, so both grow together.
 *
 * A cell that would hold more than `MAX_TARGETS` functions is poisoned: it stands for nothing and passes that
 * on to every cell, argument and invoke it feeds, so a catch-all holder never fabricates edges. A cell that overflows drops its
 * written-in-place pseudo-targets (`<onTap@10>`) first and is poisoned only when the named functions alone overflow. A work budget
 * bounds the whole run; past it nothing is emitted.
 *
 * Cells: a formal when `params` list it, a local when its facts or `localTypes` bind it, the file's module cell
 * (`ValueCell.module`; a global written from a function is `{ name: X, module: true }`) or the exporting file's
 * when imported; a member is the class's field (own, then bases) for `this` or a typed local, the module
 * holder's otherwise. A project class name names its own members; a dotted name walks property types first;
 * sibling scopes of one member declaring one local are two cells (`h@<first line of the scope>`), and same-named
 * functions of one line keep the cells and invoke sites of their own (`LineTwins`, `e#9:120`). Seeds resolve
 * through `resolvePassedName` (never a name guess); one held lambda's seeds and copies share a `lambda` id
 * standing for at most four project functions (over four, a seed whose `within` call resolves to a project function is
 * left to that call and the rest counted again). Arguments bind to formals by written index (a leading
 * `self`/`this`/`cls` skipped) or by `name` against `ParamInfo.argumentLabel ?? name`. Once every link of that is made, what
 * a call hands an interface's or abstract method goes on to the methods it fans out to (`ValueFlowHost.implementersOf`).
 *
 * Every invoke site links to each function its cell holds: relation `calls`, INFERRED for 1 to 4 targets,
 * AMBIGUOUS for 5 to 32, nothing above 32 (counted before what an interface's callers hand on, so that turns no
 * link of a method's own callers into a guess); never EXTRACTED, never production to test file, never a function
 * written in place to itself (real recursion keeps its link). Name tiers: a call with an `invoke` fact skips them
 * (`LinkContext.invokeSites`, `valueFlowInvokeSites`) when its cell is a parameter or a seed or copy writes it; one
 * of a typed receiver's field only other classes write in themselves keeps a link to that field alone. A
 * name only a call's result writes (`const reload = debounce(load)`, `useCallback(…)`) keeps a link into its own
 * file only, and where the fact names the declaration (`declared`) only onto what is written there; a member nothing
 * writes (`this.model.apply()`) and a dotted path rooted at an imported name (`kit.Bench.label()`) keep ordinary resolution; `boundLocally` counts as an invoke of its cell; `CallInfo.via`
 * still runs the tiers.
 *
 * `ifFnType`: an `invoke` (or a C `copy` of a parameter into a field) may carry a type name the file cannot
 * judge; `scopesOf` drops it unless the host says it runs a function (`ValueFlowHost.isFunctionType(file, type)`;
 * `callableOwner({ file, symbol, receiver, member })` for `fieldInvokes`). The linker answers
 * (`functionTypeQuestion`) from `FileAnalysis.functionTypeAliases` and the class index through the nearest scope
 * declaring the name: the file, its imports, the packages it imports by name, its sub-project, the sub-projects
 * it imports, those its build references (`SubProject.references`), or a shared include closure. An alias alone
 * is a function type, a class (alone or beside an alias) is not; names are never pooled across sub-projects. A
 * dropped invoke neither links nor keeps the name tiers off the call. `fieldInvokes` derives an `invoke` for
 * `x.m()` through a field a class declares callable (`PropertyInfo.callable`, names in
 * `CallableQuestions.callableFieldNames`) when no plugin invoke is stated at the line and `callableOwnerQuestion`
 * finds one: the receiver typed by `receiverDeclaredType`, the class by `locateClass` from the caller's file, then
 * its bases (`parentClassOf`, three hops).
 */
import { BLOCK_ARG, type ClassInfo, type DeclarationSpan, type FileAnalysis, type FunctionInfo, type HandedNeed, type PropertyInfo, type SymbolLink, type ValueCell, type ValueFlowFact } from "../types/analysis.js";
import { overloadsFitting, type FitDef } from "./overload-fit.js";
import { resolveImportSource } from "./import-index.js";
import { ownValue } from "../extractors/shared/own-value.js";
import { destructuredProps } from "../extractors/shared/destructuring.js";
import { importBinding } from "./import-scope.js";
import { LineTwins } from "./line-twins.js";
import { arrivals, type FlowGraph, type FlowStep } from "./value-flow-arrivals.js";
import { handedNeeds, handedSite } from "./handed-calls.js";
import { countTwinName } from "./twin-classes.js";

/** At most this many functions a cell may hold before it is poisoned. */
const MAX_TARGETS = 32;
/** The symbol of a function written in place: `<onTap@10>`, `Club.build.<onTap@10>`. */
const PSEUDO_SYMBOL = /<[^<>]*@\d+>$/;
/** A requirement implemented by more methods than this hands its callers' functions to none of them: which one a call runs is anyone's guess. */
const MAX_IMPLEMENTERS = 8;
/** Up to this many targets an invoke is INFERRED; above it, AMBIGUOUS. */
const INFERRED_TARGETS = 4;
/** A lambda held in a value stands for at most this many project functions (and held values it runs); more, and it stands for none. */
const LAMBDA_TARGETS = 4;
/** Propagation steps allowed per run (plus a share per fact). */
const BASE_BUDGET = 2_000_000;
const BUDGET_PER_FACT = 200;

const RECEIVER_NAMES = new Set(["this", "self"]);
const CONSTRUCTOR_NAMES = ["constructor", "__init__", "__construct", "init", "new"];

/**
 * The questions the linker answers for the solver. `FunctionTypeQuestion` (`ifFnType`): is a held value typed by
 * `type` — a name `file` cannot judge — a function type there? `CallableOwnerQuestion`: from the scope (`file`,
 * `symbol`) that holds the call, which class — the one of `receiver` (a local, a parameter or `this`) or a base —
 * declares `member` a callable field? Core asks it of the calls it already holds (`fieldInvokes`). The
 * linker answers through its own import resolution, receiver typing and class lookup, never a name pooled across
 * sub-projects.
 */
export type FunctionTypeQuestion = (file: string, type: string) => boolean;
export type CallableOwnerQuestion = (query: { file: string; symbol: string; receiver: string; member: string }) => ClassRef | null;
/** A class by the file that declares it. */
export interface ClassRef { file: string; name: string }
/** What a call says of the value it runs a requirement on; the host's own, the solver only hands it back. */
export type RequirementReceiver = object;
/** The host's answers to both questions; a missing one answers no. */
export interface CallableQuestions {
  isFunctionType: FunctionTypeQuestion;
  callableOwner: CallableOwnerQuestion;
  /** The names some class declares a `PropertyInfo.callable` member under: only a call of one is ever asked. */
  callableFieldNames?: ReadonlySet<string>;
}
const NOTHING_CALLABLE: CallableQuestions = { isFunctionType: () => false, callableOwner: () => null };

/** A fact stating that a cell holds a named function. */
export type SeedFact = Extract<ValueFlowFact, { kind: "seed" }>;
/** A function a lambda's call reaches: one of several overloads (`overload`), whether the call settles on it (`chosen`) or its arguments leave others too (`tied`). */
export interface HeldTarget { file: string; symbol: string; line: number; column?: number; overload?: true; chosen?: true; tied?: true }

/** What the solver asks of the linker (callbacks, so this module imports nothing of it). */
export interface ValueFlowHost {
  analyses: readonly FileAnalysis[];
  /** The links the name tiers produced; their call sites say what each call reaches. */
  links: readonly SymbolLink[];
  /** The same-named functions of `analyses` that share lines, where the host has them already (built here otherwise). */
  twins?: LineTwins;
  /**
   * A function named as written, resolved from `symbol`'s scope without guessing: null when it is none. `within`: the
   * function of that symbol the name is written in, where it states its columns.
   */
  resolveSeed(file: string, symbol: string, name: string, line: number, within?: FunctionInfo): { file: string; symbol: string; line: number; column?: number } | null;
  /**
   * The overloads a lambda's calls of `target`'s name reach (`calls` of the seed), each call read as the linker reads it: `tied` where
   * its arguments leave several. Undefined where no call is known, so `target` stands; empty where no overload takes them.
   */
  heldCallTargets?(seed: SeedFact, target: { file: string; symbol: string; line: number }): readonly HeldTarget[] | undefined;
  /** The project class a declared type names (as seen from `file`), or null. */
  classOfType(file: string, type: string): { file: string; name: string } | null;
  /** The class `name` of `file` extends, located in the project. */
  parentOf(file: string, name: string): { file: string; name: string } | null;
  /** The lines of the overloads of its target a tied link fits (`overloadsFit`), in the target's file. Undefined where they are not known. */
  tiedOverloads?(link: SymbolLink): readonly number[] | undefined;
  /**
   * The methods a call resting on `requirement` (an interface's method, an abstract one) may run: those its `interface-fanout` links
   * name, and those of an abstract one among them, each with its own line; with `receiver`, only the ones a value of it can have.
   * Empty where the function is no requirement.
   */
  implementersOf?(requirement: { file: string; symbol: string; line: number }, receiver?: RequirementReceiver): ReadonlyArray<{ file: string; symbol: string; line: number }>;
  /** What the call of `link` says of the value it runs a requirement on: one object for each different answer, undefined where it says nothing. */
  receiverOf?(link: SymbolLink): RequirementReceiver | undefined;
  /** The declarations a class is written in (an extension, a partial class), `cls` itself among them. */
  classParts?(file: string, cls: ClassInfo): readonly ClassInfo[];
  /** Whether a named argument written in `file` names a parameter of the method as the receiver's type declares it, not of the one that runs. */
  namedByDeclaredType?(file: string): boolean;
  /** Whether `body`, written outside the interface that declares `requirement` in the same file, may be the default a call of it runs. */
  mayBeDefault?(file: string, requirement: FunctionInfo, body: FunctionInfo): boolean;
  /** The class `name` declares in `file`. */
  classAt(file: string, name: string): ClassInfo | undefined;
  /** The file (and the name it exports) an imported local name leads to; `namespace` for `import * as x`. */
  importedBinding(file: string, name: string): { file: string; name: string; namespace: boolean } | null;
  /** The other files whose module-level names `file` sees by their bare names (a Go package: the files of its directory); omitted when the language has none. */
  sharedModuleFiles?(file: string): readonly string[];
  /** Whether a type name an `ifFnType` invoke is held under is a function type in `file` (an alias of one, no class of the name nearer). */
  isFunctionType?: FunctionTypeQuestion;
  /** The class that declares the member a call `x.m()` names a callable field, the receiver's own or a base. */
  callableOwner?: CallableOwnerQuestion;
  /** The names some class declares a callable member under. */
  callableFieldNames?: ReadonlySet<string>;
  /** A test file, or a test double's. */
  isTest(file: string): boolean;
  /** One line of progress, shown in verbose runs. */
  note?(message: string): void;
}

/** `file\0symbol\0line\0call`: how a call site is named across passes. */
export function callSiteKey(file: string, symbol: string, line: number, call: string): string {
  return `${file}\0${symbol}\0${line}\0${call}`;
}

/** Where a function's own facts live: a top-level function, a method (`Class.method`) or a file's `<setup>`. */
interface Scope {
  file: string;
  symbol: string;
  analysis: FileAnalysis;
  fn: FunctionInfo | null;
  cls: ClassInfo | null;
  facts: readonly ValueFlowFact[];
  /**
   * `symbol#line` when the file holds more than one function of this symbol (overloads): their formals, locals and returns are each their own.
   * `symbol#line:column` for two that share lines (`LineTwins`).
   */
  cellSym?: string;
}

/** The symbol a scope's cells are keyed by. */
const cellSymOf = (s: Scope): string => s.cellSym ?? s.symbol;

/** The name the fields of a scope's class go by: the class's own key where its number of type parameters tells it from a namesake of the file. */
function classNameOf({ analysis, cls }: Scope): string | undefined {
  return cls ? countTwinName(analysis, cls) : undefined;
}

/** The class a closure's pseudo-function is written in (`FunctionInfo.enclosingClass`), else null. */
function closureClassOf(analysis: FileAnalysis, fn: FunctionInfo): ClassInfo | null {
  return fn.enclosingClass ? analysis.classes.find((c) => c.name === fn.enclosingClass) ?? null : null;
}

/**
 * The facts a scope states: a conditional `invoke` or `copy` — a value typed by a name the file cannot judge (`ifFnType`) — is kept
 * only when the host says it runs a function.
 */
function gated(facts: readonly ValueFlowFact[], scope: { file: string; symbol: string }, ask: CallableQuestions): readonly ValueFlowFact[] {
  const conditional = (f: ValueFlowFact): string | undefined => (f.kind === "invoke" || f.kind === "copy" ? f.ifFnType : undefined);
  if (!facts.some((f) => conditional(f) !== undefined)) return facts;
  return facts.filter((f) => conditional(f) === undefined || ask.isFunctionType(scope.file, conditional(f)!));
}

/**
 * The invokes core derives from the calls a function holds: `x.m()` — `x` a local, a parameter or `this` — where the
 * receiver's class (found by the linker through the caller's imports or include closure, then its bases) declares `m` a
 * callable field runs whatever another statement stored there. Only a call whose leaf some class declares callable is
 * asked, and a call a plugin already states an invoke for is left to that fact.
 */
function fieldInvokes(facts: readonly ValueFlowFact[], fn: FunctionInfo | null, scope: { file: string; symbol: string }, ask: CallableQuestions): readonly ValueFlowFact[] {
  const names = ask.callableFieldNames;
  if (!names || names.size === 0 || !fn?.calls) return facts;
  let out = facts;
  for (const c of fn.calls) {
    if (c.boundLocally || c.passed || c.read) continue;
    // `x.m()`, and `x.m.call()` / `x.m?.call()` (a call spelled through the function's own `call`).
    const dot = c.name.indexOf(".");
    if (dot <= 0) continue;
    const rest = c.name.slice(dot + 1);
    const through = rest.endsWith(".call") ? rest.slice(0, -5) : rest;
    if (through.includes(".") || through === "") continue;
    const receiver = c.name.slice(0, dot);
    const member = through;
    if (!names.has(member) || !/^\w+$/.test(receiver)) continue;
    if (out.some((f) => f.kind === "invoke" && f.call === c.name && f.line === c.line)) continue;
    if (!ask.callableOwner({ ...scope, receiver, member })) continue;
    if (out === facts) out = [...facts];
    (out as ValueFlowFact[]).push({ kind: "invoke", cell: { name: receiver, member }, call: c.name, line: c.line });
  }
  return out;
}

function* scopesOf(analysis: FileAnalysis, ask: CallableQuestions): Generator<Scope> {
  const setup = analysis.functions.find((f) => f.name === "<setup>") ?? null;
  const moduleFacts = analysis.moduleValueFlow ?? [];
  for (const fn of analysis.functions) {
    const facts = fn === setup ? [...(fn.valueFlow ?? []), ...moduleFacts] : fn.valueFlow ?? [];
    const cls = closureClassOf(analysis, fn);
    const at = { file: analysis.filePath, symbol: fn.name };
    yield { file: analysis.filePath, symbol: fn.name, analysis, fn, cls, facts: fieldInvokes(gated(facts, at, ask), fn, at, ask) };
  }
  for (const cls of analysis.classes) {
    for (const m of cls.methods) {
      const symbol = `${cls.name}.${m.name}`;
      const at = { file: analysis.filePath, symbol };
      yield { file: analysis.filePath, symbol, analysis, fn: m, cls, facts: fieldInvokes(gated(m.valueFlow ?? [], at, ask), m, at, ask) };
    }
  }
  if (!setup && moduleFacts.length > 0) yield { file: analysis.filePath, symbol: "<setup>", analysis, fn: null, cls: null, facts: gated(moduleFacts, { file: analysis.filePath, symbol: "<setup>" }, ask) };
}

/** The field a call may run, in the class that declares it. */
export interface FieldVerdict { field: string; of: ClassRef }

/** How far the name tiers may resolve one call site (`valueFlowInvokeSites`). */
export type InvokeVerdict = "suppress" | "same-file" | FieldVerdict | readonly DeclarationSpan[];

/** Whether a verdict holds the call to one field. */
export function isFieldVerdict(v: InvokeVerdict): v is FieldVerdict {
  return typeof v === "object" && "field" in v;
}

/** Two facts of one site: `suppress` wins, a field bounds the call only where both name the same, a declaration only where both name one (then either's), else the file does. */
export function mergedVerdict(a: InvokeVerdict | undefined, b: InvokeVerdict | undefined): InvokeVerdict | undefined {
  if (a === undefined || b === undefined) return a ?? b;
  if (a === "suppress" || b === "suppress") return "suppress";
  if (isFieldVerdict(a) || isFieldVerdict(b)) {
    return isFieldVerdict(a) && isFieldVerdict(b) && a.field === b.field && a.of.file === b.of.file && a.of.name === b.of.name ? a : "suppress";
  }
  return a === "same-file" || b === "same-file" ? "same-file" : [...a, ...b];
}

/**
 * The call sites plugins marked as invoking a held value (`invoke` facts), and how far the name tiers may still
 * resolve each: `suppress` — never, so a global namesake cannot claim a call that runs whatever a cell holds (the
 * cell is a parameter, or a seed or copy writes it); `same-file` — a plain name only a call's result writes, or
 * nothing (`const f = debounce(g)`, `useCallback(…)`: a value the facts do not follow), keeps a link into its own
 * file only, and where the plugin states the declaration the name is bound to, only onto what is written there (the spans). A member no seed or copy writes anywhere (`this.model.apply()` on an object field) is left to the name tiers entirely.
 * A field only classes that declare it write, each in itself, says nothing of another class's: a call through a receiver
 * whose class is known, no namesake of theirs, reaches that class's own member (`FieldVerdict`), never a namesake elsewhere.
 * A site is keyed by the function that holds it (`LineTwins.idOf`): what one `e` of a minified line states says nothing of another's calls.
 */
export function valueFlowInvokeSites(analyses: readonly FileAnalysis[], ask: CallableQuestions = NOTHING_CALLABLE, twins = new LineTwins(analyses)): Map<string, InvokeVerdict> {
  const out = new Map<string, InvokeVerdict>();
  const say = (key: string, verdict: InvokeVerdict): void => void out.set(key, mergedVerdict(out.get(key), verdict)!);
  // Per member written: the names of the classes that declare it and write it in themselves (`self.onTap = …`), or null
  // once some writer's class is not known.
  const memberWriters = new Map<string, Set<string> | null>();
  // Only a seed or a copy says what a cell holds; a call's result (`debounce(load)`) is a value the facts do not follow.
  const writes = (f: ValueFlowFact): ValueCell | null => (f.kind === "seed" || f.kind === "copy" ? f.to : null);
  // The (object, member) pairs written, for a call on a module-level object: `clubKeys.one()` is held only when some
  // statement writes `clubKeys.one` itself, never because another object anywhere has a member named `one`.
  // Keyed per writing file: another file's namesake object (`IFrameHelper` declared twice) is not this one.
  const writtenPairs = new Map<string, string[]>();
  for (const a of analyses) for (const s of scopesOf(a, ask)) for (const f of s.facts) {
    const to = writes(f);
    if (to?.member === undefined) continue;
    const own = RECEIVER_NAMES.has(to.name) && s.cls?.properties.some((p) => p.name === to.member) ? s.cls.name : null;
    const writers = memberWriters.get(to.member);
    if (own === null) memberWriters.set(to.member, null);
    else if (writers === undefined) memberWriters.set(to.member, new Set([own]));
    else writers?.add(own);
    const pair = `${to.name}\0${to.member.split(".")[0]}`;
    const files = writtenPairs.get(pair);
    if (!files) writtenPairs.set(pair, [a.filePath]);
    else if (!files.includes(a.filePath)) files.push(a.filePath);
  }
  const knownFiles = new Set(analyses.map((a) => a.filePath));
  /** `name.member` written in the caller's own file, or — under the name it exports — in the file its import of `name` resolves to. */
  const heldWritten = (a: FileAnalysis, name: string, member: string): boolean => {
    const key = member.split(".")[0];
    if (writtenPairs.get(`${name}\0${key}`)?.includes(a.filePath)) return true;
    const from = importBinding(a, name, (i) => !i.isType);
    const target = from ? resolveImportSource(a.filePath, from.source, knownFiles) : null;
    return !!target && !!writtenPairs.get(`${ownValue(from!.aliases, name) ?? name}\0${key}`)?.includes(target);
  };
  for (const a of analyses) {
    // A path through an imported name (`kit.Bench.label()`, `Garage.methods.park()`) names a declaration the
    // name tiers resolve exactly; a member key written in some object literal elsewhere must not take it from them.
    const imported = new Set<string>();
    for (const i of a.imports ?? []) {
      if (i.isType || i.executes) continue;
      for (const n of i.specifiers) imported.add(n);
      for (const n of Object.keys(i.aliases ?? {})) imported.add(n);
    }
    const moduleWritten = new Set<string>();
    for (const s of scopesOf(a, ask)) for (const f of s.facts) {
      const to = writes(f);
      if (!to) continue;
      if (to.module || s.fn === null || s.fn.name === "<setup>") moduleWritten.add(to.name);
    }
    for (const s of scopesOf(a, ask)) {
      let local: Set<string> | null = null;
      for (const f of s.facts) {
        // A name a sibling file's package variable may be: a function of that name keeps the name tiers.
        if (f.kind !== "invoke" || f.cell.package) continue;
        const key = callSiteKey(s.file, twins.idOf(s.symbol, s.fn), f.line, f.call);
        if (f.unresolved) { say(key, "suppress"); continue; }
        const { name, member } = f.cell;
        if (member !== undefined) {
          const dot = name.indexOf(".");
          if (dot > 0 && imported.has(name.slice(0, dot))) continue;
          if (f.held === "module") {
            if (heldWritten(a, name, member)) say(key, "suppress");
            continue;
          }
          const writers = memberWriters.get(member);
          if (writers === undefined) continue;
          const of = writers && ask.callableOwner({ file: s.file, symbol: s.symbol, receiver: RECEIVER_NAMES.has(name) ? "this" : name, member });
          say(key, of && !writers.has(of.name) ? { field: member, of } : "suppress");
          continue;
        }
        // A nearer declaration is what the call runs, whatever the module's cell holds.
        if (f.nearer && f.declared) { say(key, [f.declared]); continue; }
        if (!local) {
          local = new Set();
          for (const g of s.facts) { const to = writes(g); if (to && to.member === undefined) local.add(to.name); }
        }
        const isParam = s.fn?.params.some((p) => p.name === name) ?? false;
        say(key, isParam || local.has(name) || moduleWritten.has(name) ? "suppress" : f.declared ? [f.declared] : "same-file");
      }
    }
  }
  return out;
}

/** Whether any file states value-flow facts (the pass costs nothing when none does). */
export function hasValueFlowFacts(analyses: readonly FileAnalysis[]): boolean {
  for (const a of analyses) {
    if (a.moduleValueFlow?.length) return true;
    for (const fn of a.functions) if (fn.valueFlow?.length) return true;
    for (const c of a.classes) for (const m of c.methods) if (m.valueFlow?.length) return true;
  }
  return false;
}

/** `column`: where the function starts, stated when another of its name starts on the line. */
type Target = HeldTarget;
/** `nearer`: the call runs a nearer binding of the name, never what the cell holds (`ValueFlowFact` "invoke"): it gets no link. */
interface InvokeSite { scope: Scope; call: string; line: number; key: string; column?: number; nearer?: true }
interface ArgUse { index: number; cell: number; name?: string; elements?: boolean }

/**
 * Solve the value flow and return one `value-flow` link per (invoke site, target). A later call of a callee already
 * called in the same function (no row of its own) is bound in a second solve only when the first met one: a cell that
 * outgrows `MAX_TARGETS` with those extra arguments is poisoned and loses every target, so what the plain solve found stays.
 * `needs` takes what `SymbolLink.handed` numbers, of every solve.
 */
export function solveValueFlow(host: ValueFlowHost, needs: HandedNeed[] = []): SymbolLink[] {
  const twins = host.twins ?? new LineTwins(host.analyses);
  const { links, again } = solve(host, twins, needs, false);
  if (!again) return links;
  const seen = new Map(links.map((l) => [linkKey(l), l]));
  // Who hands a function over is read where every call of a holder is bound: the second solve says it of its links.
  const told = new Set<SymbolLink>();
  const more = solve(host, twins, needs, true).links.filter((l) => {
    const known = seen.get(linkKey(l));
    if (known) { known.handed = l.handed; told.add(known); }
    return !known;
  });
  // A link only the plain solve made keeps what that one says, which it left out: the same solve again, asked for it.
  if (told.size < links.length) {
    solve({ ...host, note: undefined }, twins, needs, false, true).links.forEach((l, i) => { if (l.handed !== undefined && !told.has(links[i]!)) links[i]!.handed = l.handed; });
  }
  return more.length > 0 ? [...links, ...more] : links;
}

/** One link of a solve: its invoke site and its target; what the two solves are merged by. */
function linkKey(l: SymbolLink): string {
  return `${callSiteKey(l.sourceFile, l.sourceSymbol, l.sourceLine, l.callName)}\0${l.sourceColumn ?? ""}\0${l.targetFile}\0${l.targetSymbol}\0${l.targetLine}\0${l.targetColumn ?? ""}`;
}

/**
 * `again` (the plain solve only): a second solve with the repeated calls' arguments could add a link. The links then say
 * nothing of who hands their function over (`SymbolLink.handed`, costly to read), as the second solve does, unless `sayHanded`.
 */
function solve(host: ValueFlowHost, twins: LineTwins, needs: HandedNeed[], withRepeated: boolean, sayHanded = false): { links: SymbolLink[]; again: boolean } {
  const { analyses } = host;
  if (!hasValueFlowFacts(analyses)) return { links: [], again: false };
  const firstNeed = needs.length;

  const ask: CallableQuestions = { isFunctionType: host.isFunctionType ?? NOTHING_CALLABLE.isFunctionType, callableOwner: host.callableOwner ?? NOTHING_CALLABLE.callableOwner, callableFieldNames: host.callableFieldNames };
  const scopes: Scope[] = [];
  let factCount = 0;
  for (const a of analyses) for (const s of scopesOf(a, ask)) { scopes.push(s); factCount += s.facts.length; }
  const budget = BASE_BUDGET + factCount * BUDGET_PER_FACT;

  const analysisAt = new Map(analyses.map((a) => [a.filePath, a]));
  /** The key of a call site inside a scope's function. */
  const siteOf = (s: Scope, line: number, call: string): string => callSiteKey(s.file, twins.idOf(s.symbol, s.fn), line, call);
  /** `file\0symbol` → its scope, for formals and returns. */
  const scopeAt = new Map<string, Scope>();
  for (const s of scopes) scopeAt.set(`${s.file}\0${s.symbol}`, s);
  // Functions and methods without facts own formals and returns too.
  const allScopes: Scope[] = [...scopes];
  const hasScope = new Set<FunctionInfo>();
  for (const s of scopes) if (s.fn) hasScope.add(s.fn);
  for (const a of analyses) {
    for (const c of a.classes) for (const m of c.methods) {
      if (hasScope.has(m)) continue;
      const own: Scope = { file: a.filePath, symbol: `${c.name}.${m.name}`, analysis: a, fn: m, cls: c, facts: [] };
      allScopes.push(own);
      const key = `${a.filePath}\0${own.symbol}`;
      if (!scopeAt.has(key)) scopeAt.set(key, own);
    }
    for (const f of a.functions) {
      if (hasScope.has(f)) continue;
      const own: Scope = { file: a.filePath, symbol: f.name, analysis: a, fn: f, cls: closureClassOf(a, f), facts: [] };
      allScopes.push(own);
      const key = `${a.filePath}\0${f.name}`;
      if (!scopeAt.has(key)) scopeAt.set(key, own);
    }
  }
  // Overloads of one name in one file share a symbol; each keeps cells of its own, told apart by its line.
  const overloadGroups = new Map<string, Scope[]>();
  /** The scope of one function itself, never a same-named sibling's. */
  const scopeOfFn = new Map<FunctionInfo, Scope>();
  for (const s of allScopes) {
    if (!s.fn) continue;
    scopeOfFn.set(s.fn, s);
    const key = `${s.file}\0${s.symbol}`;
    const group = overloadGroups.get(key);
    if (group) group.push(s); else overloadGroups.set(key, [s]);
  }
  for (const [key, group] of overloadGroups) {
    if (group.length < 2) { overloadGroups.delete(key); continue; }
    for (const s of group) s.cellSym = twins.isTwin(s.fn) ? twins.idOf(s.symbol, s.fn) : `${s.symbol}#${s.fn!.line}`;
  }
  /**
   * A callee: `file\0symbol`, with the `lines` of the overloads the linker left (one, or those of a tie), or the `scope` of
   * the one function meant where twins share a line; one object each, so a Set holds each once. `receiver`: what the
   * call of a requirement says of the value it runs on (`onReceiver`).
   */
  interface Callee { key: string; lines?: readonly number[]; scope?: Scope; receiver?: RequirementReceiver }
  const calleeObjects = new Map<string, Map<string | Scope | undefined, Callee>>();
  const calleeOf = (key: string, lines?: readonly number[], scope?: Scope): Callee => {
    let known = calleeObjects.get(key);
    if (!known) calleeObjects.set(key, (known = new Map()));
    const id = scope ?? lines?.join();
    let callee = known.get(id);
    if (!callee) known.set(id, (callee = scope ? { key, scope } : lines === undefined ? { key } : { key, lines }));
    return callee;
  };
  /**
   * The callee of `file\0symbol` with the lines of its overloads that start at one of `lines` (those the linker left for a
   * call, or the definition a function value is); with none of them it binds each definition.
   * `addCallee` binds the definitions that fit the call's arguments (`overloadsFitting`), the picks among them.
   * Without lines, a target `at` a member of one of two classes of the name (`classNameOf`) binds that class's members only.
   */
  const calleeAt = (key: string, lines: readonly number[] | undefined, at?: number): Callee => {
    const inTwin = lines ? undefined : overloadGroups.get(key)?.find((g) => g.fn!.line === at && g.cls && classNameOf(g) !== g.cls.name);
    if (inTwin) return calleeOf(key, overloadGroups.get(key)!.filter((g) => g.cls === inTwin.cls).map((g) => g.fn!.line));
    const own = lines && overloadGroups.get(key)?.map((g) => g.fn!.line).filter((l) => lines.includes(l));
    return own?.length ? calleeOf(key, own) : calleeOf(key);
  };
  /** The one function starting at `line` and `column` that a scope chose among twins (never an overload's pick), or null. */
  const twinAt = (key: string, line: number, column: number | undefined): Callee | null => {
    if (column === undefined) return null;
    const scope = overloadGroups.get(key)?.find((g) => g.fn!.line === line && g.fn!.column === column);
    return scope && twins.isTwin(scope.fn) ? calleeOf(key, undefined, scope) : null;
  };
  const receiverCallees = new Map<Callee, Map<RequirementReceiver, Callee>>();
  /** `callee` as a call on the value `receiver` reaches it, one object each. */
  const onReceiver = (callee: Callee, receiver: RequirementReceiver | undefined): Callee => {
    if (!receiver) return callee;
    const known = receiverCallees.get(callee) ?? receiverCallees.set(callee, new Map()).get(callee)!;
    return known.get(receiver) ?? known.set(receiver, { ...callee, receiver }).get(receiver)!;
  };
  type ScopeDef = FitDef & { scope: Scope };
  /** A scope as the fit test reads it. An interface's method runs a default written in another part of its type, never another method of the interface. */
  const fitDef = (s: Scope): ScopeDef => ({
    scope: s, line: s.fn!.line, params: s.fn!.params.filter((p) => !p.isReceiver), variadic: s.fn!.variadic,
    ...(s.cls?.kind === "interface" ? { mayRun: (other: ScopeDef) => other.scope.cls !== s.cls && (host.mayBeDefault?.(s.file, s.fn!, other.scope.fn!) ?? true) } : {}),
  });

  // ── Cells ────────────────────────────────────────────────────────────────
  const cellIds = new Map<string, number>();
  const cellKeys: string[] = [];
  const cellOfKey = (key: string): number => {
    let id = cellIds.get(key);
    if (id === undefined) { id = cellIds.size; cellIds.set(key, id); cellKeys.push(key); }
    return id;
  };

  /** Names a scope binds itself: parameters (the locals a destructuring one binds included), typed locals and the destination of its own facts. */
  const boundCache = new Map<Scope, Set<string>>();
  const boundNames = (s: Scope): Set<string> => {
    let set = boundCache.get(s);
    if (set) return set;
    set = new Set();
    // A file's `<setup>` binds module names, never locals: its facts feed `moduleBound` below.
    if (s.symbol !== "<setup>") {
      for (const p of s.fn?.params ?? []) {
        set.add(p.name);
        // A destructuring formal binds its locals (`{ report, onSave: save }`): never an enclosing, module or imported namesake.
        for (const local of destructuredProps(p.name).values()) if (local) set.add(local);
      }
      // The implicit block cell a `yield` runs (a name no source spells).
      set.add(BLOCK_ARG);
      for (const l of s.fn?.localTypes ?? []) set.add(l.name);
      for (const f of s.facts) {
        if ((f.kind === "seed" || f.kind === "copy" || f.kind === "result") && f.to.member === undefined && !f.to.module && !f.to.package) set.add(f.to.name);
      }
    }
    boundCache.set(s, set);
    return set;
  };
  /** Names the file's module facts bind. */
  const moduleBound = new Map<string, Set<string>>();
  /** Names a file's module facts give a value of their own (a call's result, another name's value), not only functions stored into them. */
  const moduleRebound = new Map<string, Set<string>>();
  for (const s of scopes) {
    if (s.symbol !== "<setup>") continue;
    const set = new Set<string>();
    const rebound = new Set<string>();
    for (const f of s.facts) {
      if ((f.kind === "seed" || f.kind === "copy" || f.kind === "result") && f.to.member === undefined) {
        set.add(f.to.name);
        if (f.kind === "result" || (f.kind === "copy" && f.from.name !== f.to.name)) rebound.add(f.to.name);
      }
    }
    moduleBound.set(s.file, set);
    moduleRebound.set(s.file, rebound);
  }
  // A function's write to a module name it does not declare (`ValueCell.module`) binds that name for the whole file.
  for (const s of scopes) {
    for (const f of s.facts) {
      if ((f.kind !== "seed" && f.kind !== "copy" && f.kind !== "result") || !f.to.module) continue;
      let set = moduleBound.get(s.file);
      if (!set) moduleBound.set(s.file, (set = new Set()));
      set.add(f.to.name);
    }
  }

  /** Every name a function or method of the file binds: one that none does has no enclosing binder to search for. */
  const fileBindings = new Map<FileAnalysis, Set<string>>();
  const boundInFile = (a: FileAnalysis): Set<string> => {
    let names = fileBindings.get(a);
    if (names) return names;
    fileBindings.set(a, (names = new Set()));
    const add = (g: FunctionInfo, symbol: string): void => {
      const gs = scopeOfFn.get(g) ?? scopeAt.get(`${a.filePath}\0${symbol}`);
      if (gs) for (const n of boundNames(gs)) names!.add(n);
    };
    for (const g of a.functions) add(g, g.name);
    for (const c of a.classes) for (const m of c.methods) add(m, `${c.name}.${m.name}`);
    return names;
  };

  /** The innermost enclosing top-level function that binds `name` (a closure reads its parent's locals). */
  /** The innermost enclosing top-level function that binds `name` (a closure reads its parent's locals). */
  const enclosingBinder = (s: Scope, name: string): Scope | null => {
    if (!s.fn || (s.cls && !s.fn.enclosingClass) || s.symbol === "<setup>" || !boundInFile(s.analysis).has(name)) return null;
    let best: Scope | null = null;
    const me = s.fn;
    // On a line a function shares with others (a minified file) the columns say who holds whom: a function that starts after
    // `me` does, or ends before it does, on their shared line, is a sibling, never an enclosing scope.
    const outside = (g: FunctionInfo): boolean =>
      g.line > me.line || g.endLine < me.endLine
      || (g.line === me.line && g.column !== undefined && me.column !== undefined && g.column > me.column)
      || (g.endLine === me.endLine && g.endColumn !== undefined && me.endColumn !== undefined && g.endColumn < me.endColumn);
    /** How much of the file `g` spans: lines first, then (on a one-line function) columns. */
    const size = (g: FunctionInfo): number => (g.endLine - g.line) * 1e7 + (g.endLine === g.line && g.column !== undefined && g.endColumn !== undefined ? g.endColumn - g.column : 0);
    const consider = (g: FunctionInfo, symbol: string): void => {
      if (g === me || g.name === "<setup>" || outside(g)) return;
      const gs = scopeOfFn.get(g) ?? scopeAt.get(`${s.file}\0${symbol}`);
      if (!gs || !boundNames(gs).has(name)) return;
      if (!best || size(g) < size(best.fn!)) best = gs;
    };
    // A closure reads the locals of the function (or method) it is written in.
    for (const g of s.analysis.functions) consider(g, g.name);
    for (const c of s.analysis.classes) for (const m of c.methods) consider(m, `${c.name}.${m.name}`);
    return best;
  };

  const typeOfName = (s: Scope, name: string): string | null => {
    const p = s.fn?.params.find((x) => x.name === name);
    if (p?.type) return p.type;
    const typed = s.fn?.localTypes?.filter((x) => x.name === name && x.type && !x.aliasOf) ?? [];
    // Declared again in a sibling block with another type: one cell stands for both, so neither class owns its members.
    if (typed.some((x) => x.type !== typed[0]!.type) && typed.some((x) => x.line !== undefined)) return null;
    return typed[0]?.type ?? null;
  };

  // The types a file's module-level code declares its names with, indexed on first use (`ownerOf` asks per fact).
  const moduleTypes = new Map<string, Map<string, string>>();
  /** The declared type of a module-level name of `file` (a top-level `const board: Board = …`), from the file's `<setup>`. */
  const moduleTypeOf = (file: string, name: string): string | null => {
    let types = moduleTypes.get(file);
    if (!types) {
      types = new Map();
      const setup = analysisAt.get(file)?.functions.find((f) => f.name === "<setup>");
      for (const x of setup?.localTypes ?? []) if (x.type && !x.aliasOf && !types.has(x.name)) types.set(x.name, x.type);
      moduleTypes.set(file, types);
    }
    return types.get(name) ?? null;
  };

  const fieldCell = (file: string, cls: string, member: string): number => {
    // The class (own, then bases) that declares the member keeps it; else the named class.
    let cur: { file: string; name: string } | null = { file, name: cls };
    for (let depth = 0; cur && depth < 16; depth++) {
      const info = host.classAt(cur.file, cur.name);
      if (info?.properties.some((p) => p.name === member)) return cellOfKey(`F\0${cur.file}\0${cur.name}\0${member}`);
      if (info?.events?.includes(member)) {
        // A declared event: the cell of the nearest declarer, which also holds what was subscribed through a type
        // above it that declares the event too (an interface's, redeclared by its implementer).
        const own = cellOfKey(`F\0${cur.file}\0${cur.name}\0${member}`);
        let up = host.parentOf(cur.file, cur.name);
        for (let hops = 0; up && hops < 16; hops++) {
          if (host.classAt(up.file, up.name)?.events?.includes(member)) addEdge(cellOfKey(`F\0${up.file}\0${up.name}\0${member}`), own);
          up = host.parentOf(up.file, up.name);
        }
        return own;
      }
      cur = host.parentOf(cur.file, cur.name);
    }
    return cellOfKey(`F\0${file}\0${cls}\0${member}`);
  };

  /** The declared type of the property `name` of class `cls` or the class it extends, or null. */
  const propertyTypeOf = (file: string, cls: string, name: string): string | null => {
    let cur: { file: string; name: string } | null = { file, name: cls };
    for (let depth = 0; cur && depth < 16; depth++) {
      const prop = host.classAt(cur.file, cur.name)?.properties.find((p) => p.name === name);
      if (prop) return prop.type ?? null;
      cur = host.parentOf(cur.file, cur.name);
    }
    return null;
  };

  /** The base a name stands for: a local/param, a module name, or an imported one. */
  type Base = { kind: "local"; key: string } | { kind: "module"; file: string; name: string; namespace?: boolean };
  const baseOf = (s: Scope, name: string): Base | null => {
    if (boundNames(s).has(name)) return { kind: "local", key: `L\0${s.file}\0${cellSymOf(s)}\0${name}` };
    const outer = enclosingBinder(s, name);
    if (outer) return { kind: "local", key: `L\0${outer.file}\0${cellSymOf(outer)}\0${name}` };
    const imported = host.importedBinding(s.file, name);
    // A name the file imports is the exporting file's when this file's module facts only store functions into it
    // (a static set from another module); one it gives a value of its own (`handler = wrap(handler)`) is rebound here.
    if ((!imported || moduleRebound.get(s.file)?.has(name)) && moduleBound.get(s.file)?.has(name)) return { kind: "module", file: s.file, name };
    if (imported) return { kind: "module", file: imported.file, name: imported.name, namespace: imported.namespace };
    return null;
  };

  /** The class a root of a field path stands for: the receiver's, a typed local's or parameter's, a module name's declared type, or a class named as written. */
  const ownerOf = (s: Scope, root: string): { file: string; name: string } | null => {
    if (RECEIVER_NAMES.has(root)) return s.cls ? { file: s.file, name: countTwinName(s.analysis, s.cls) } : null;
    const base = baseOf(s, root);
    if (base) {
      const type = typeOfName(s, root);
      if (type) return host.classOfType(s.file, type);
      if (base.kind !== "module") return null;
      const declared = moduleTypeOf(base.file, base.name);
      return declared ? host.classOfType(base.file, declared) : null;
    }
    const declared = moduleTypeOf(s.file, root);
    if (declared) return host.classOfType(s.file, declared);
    return host.classOfType(s.file, root);
  };
  /** The class a property of `owner` (or its bases) is declared to hold. */
  const propertyOwner = (owner: { file: string; name: string }, property: string): { file: string; name: string } | null => {
    let cur: { file: string; name: string } | null = owner;
    for (let depth = 0; cur && depth < 16; depth++) {
      const found: PropertyInfo | undefined = host.classAt(cur.file, cur.name)?.properties.find((p) => p.name === property);
      if (found) return found.type ? host.classOfType(cur.file, found.type) : null;
      cur = host.parentOf(cur.file, cur.name);
    }
    return null;
  };

  /**
   * The cell of a member written as a path (`action.onClick`) of a value of class `owner`: each step is the declared
   * type of the property before it, and a property typed inline (`action?: { onClick: () => void }`) keeps the rest of
   * the path as one member of the class that declares it. Every reader and writer of a typed member lands on the same cell.
   */
  const typedMember = (owner: { file: string; name: string }, steps: readonly string[], member: string): number | null => {
    let cur = owner;
    for (let i = 0; i < steps.length; i++) {
      const next = propertyOwner(cur, steps[i]!);
      if (next) { cur = next; continue; }
      return propertyTypeOf(cur.file, cur.name, steps[i]!) !== null ? fieldCell(cur.file, cur.name, [...steps.slice(i), member].join(".")) : null;
    }
    return fieldCell(cur.file, cur.name, member);
  };
  /** A member of a value typed `owner`: a plain name, or a dotted path through declared property types (an element `[]` stays as written). */
  const memberCell = (owner: { file: string; name: string }, member: string): number => {
    if (member.includes(".") && !member.includes("[")) {
      const parts = member.split(".");
      const cell = typedMember(owner, parts.slice(0, -1), parts[parts.length - 1]!);
      if (cell !== null) return cell;
    }
    return fieldCell(owner.file, owner.name, member);
  };
  /** The members each untyped local object (`L…` base key) is given: an object literal handed to a typed formal passes them on. */
  const membersOfBase = new Map<string, Array<{ member: string; cell: number }>>();

  /** The one sibling file of a file's package that binds a name, per file and name (two settle nothing). */
  const packageOwners = new Map<string, string | null>();
  const packageOwner = (file: string, name: string): string | null => {
    const key = `${file}\0${name}`;
    let owner = packageOwners.get(key);
    if (owner === undefined) {
      const owners = (host.sharedModuleFiles?.(file) ?? []).filter((f) => moduleBound.get(f)?.has(name));
      owner = owners.length === 1 ? owners[0]! : null;
      packageOwners.set(key, owner);
    }
    return owner;
  };

  /** The cells of a function that are storage outliving its run (`FlowGraph.outlives`). */
  const lasting = new Map<number, "yes" | "maybe">();
  /** Whether a function takes the local `name` of `s` as a parameter, so what it refers to is the caller's. */
  const isParameter = (s: Scope, name: string): boolean =>
    !!(boundNames(s).has(name) ? s : enclosingBinder(s, name))?.fn?.params.some((p) => p.name === name || [...destructuredProps(p.name).values()].includes(name));
  /** What a store into `cell` (its cell `to`) says of the storage: a member's was noted by `cellOf`. */
  const noteStore = (s: Scope, cell: ValueCell, to: number): void => {
    if (cell.kept) lasting.set(to, "yes");
    else if (cell.into && cell.member === undefined && !lasting.has(to)) lasting.set(to, isParameter(s, cell.name) ? "yes" : "maybe");
  };

  const cellOf = (s: Scope, cell: ValueCell): number | null => {
    const { name, member } = cell;
    if (cell.package) {
      // A package variable of another file: the one sibling of this file's package that declares it.
      const owner = packageOwner(s.file, name);
      return owner !== null ? cellOfKey(`M\0${owner}\0${name}${member === undefined ? "" : `.${member}`}`) : null;
    }
    if (cell.module) {
      // The file's own module binding (never an imported one), whatever the function binds.
      const suffix = member === undefined ? "" : `.${member}`;
      return moduleBound.get(s.file)?.has(name) ? cellOfKey(`M\0${s.file}\0${name}${suffix}`) : null;
    }
    if (member === undefined) {
      const base = baseOf(s, name);
      if (!base) return null;
      return cellOfKey(base.kind === "local" ? base.key : `M\0${base.file}\0${base.name}`);
    }
    if (cell.positional) {
      // The field a positional initializer element fills: by the struct's declared order, never past its last field.
      if (baseOf(s, name)) return null;
      const owner = host.classOfType(s.file, name);
      const cls = owner ? host.classAt(owner.file, owner.name) : undefined;
      const field = cls?.fieldOrder ? cls.properties[cell.positional.index] : undefined;
      return owner && field && cell.positional.count <= cls!.properties.length ? fieldCell(owner.file, owner.name, field.name) : null;
    }
    if (RECEIVER_NAMES.has(name)) {
      if (s.cls) {
        // A method defined outside its class (`void Car::run() { this->on_fire(); }`) sits on a stub of the class: its fields are the declaring class's.
        const declaring = s.cls.extension ? host.classOfType(s.file, s.cls.name) : null;
        return fieldCell(declaring?.file ?? s.file, declaring?.name ?? classNameOf(s)!, member);
      }
      const own = cellOfKey(`L\0${s.file}\0${cellSymOf(s)}\0${name}.${member}`);
      lasting.set(own, "yes");
      return own;
    }
    // A field path (`c.ops` + member `sign`): each step is the declared type of the property before it.
    if (name.includes(".")) {
      const [root, ...path] = name.split(".");
      const owner = ownerOf(s, root!);
      if (!owner) return null;
      return typedMember(owner, path, member);
    }
    const base = baseOf(s, name);
    if (!base) {
      // A property of the enclosing class (or a base's) the plugin says is read by its bare name (`widget.onSave`): its type owns the member;
      // otherwise an unbound name that is a project class: the member is that class's own (`Club.handler`, a struct type's table).
      const type = cell.field && s.cls ? propertyTypeOf(s.file, countTwinName(s.analysis, s.cls), name) : null;
      const owner = type ? host.classOfType(s.file, type) : cell.field ? null : host.classOfType(s.file, name);
      return owner ? fieldCell(owner.file, owner.name, member) : null;
    }
    if (base.kind === "module") {
      return cellOfKey(base.namespace ? `M\0${base.file}\0${member}` : `M\0${base.file}\0${base.name}.${member}`);
    }
    const type = typeOfName(s, name);
    const owner = type ? host.classOfType(s.file, type) : null;
    if (owner) return memberCell(owner, member);
    // Untyped local: the member is this function's own.
    const own = cellOfKey(`${base.key}.${member}`);
    if (!lasting.has(own)) lasting.set(own, isParameter(s, name) ? "yes" : "maybe");
    if (base.kind === "local" && !member.includes("[")) {
      const list = membersOfBase.get(base.key) ?? membersOfBase.set(base.key, []).get(base.key)!;
      if (!list.some((m) => m.cell === own)) list.push({ member, cell: own });
    }
    return own;
  };

  const resultCellOf = (file: string, symbol: string): number => cellOfKey(`R\0${file}\0${symbol}`);

  // ── Static call-site knowledge ───────────────────────────────────────────
  const staticCallees = new Map<string, Set<Callee>>();
  /** The same by the caller and the call's name, with the site of the first of those links: the one a repeated call's result is read at. */
  const staticCalleesByName = new Map<string, { site: string; callees: Set<Callee> }>();
  for (const l of host.links) {
    if (l.relation !== "calls" && l.relation !== "instantiates" && l.relation !== "dispatch") continue;
    if (l.navigational) continue;
    // A call whose overload the linker told carries that overload's line, one it left with a tie the lines of the tied ones:
    // its arguments bind the formals of those only.
    const target = `${l.targetFile}\0${l.targetSymbol}`;
    const bare = twinAt(target, l.targetLine, l.targetColumn) ?? calleeAt(target, l.overloadsFit !== undefined ? host.tiedOverloads?.(l) : l.overload === true ? [l.targetLine] : undefined, l.targetLine);
    const callee = onReceiver(bare, host.receiverOf?.(l));
    for (const caller of twins.idsAt(l.sourceFile, l.sourceSymbol, l.sourceLine, l.sourceColumn, l.callName)) {
      const key = callSiteKey(l.sourceFile, caller, l.sourceLine, l.callName);
      let set = staticCallees.get(key);
      if (!set) staticCallees.set(key, (set = new Set()));
      set.add(callee);
      // A function's call list holds one row per callee name, so a later call of the same name has no link at its own line.
      const byName = `${l.sourceFile}\0${caller}\0${l.callName}`;
      let named = staticCalleesByName.get(byName);
      if (!named) staticCalleesByName.set(byName, (named = { site: key, callees: new Set() }));
      named.callees.add(callee);
    }
  }

  // ── Graph state ──────────────────────────────────────────────────────────
  const targets: Target[] = [];
  const targetIds = new Map<string, number>();
  const pts: Array<Set<number> | undefined> = [];
  const poisoned = new Set<number>();
  const succ = new Map<number, Set<number>>();
  /** The edges with the call that makes each, and the functions written into a cell: what `arrivals` walks. */
  const flowSteps: FlowStep[] = [];
  const seedsAt = new Map<number, number[]>();
  const invokesAt = new Map<number, InvokeSite[]>();
  const argsOfSite = new Map<string, ArgUse[]>();
  /** The function each call of `argsOfSite` is written in. */
  const callerOfSite = new Map<string, Scope>();
  const resultsOfSite = new Map<string, number[]>();
  const calleesOfSite = new Map<string, Set<Callee>>();
  const queue: number[] = [];
  const queued = new Set<number>();
  let head = 0;
  let steps = 0;

  const enqueue = (c: number): void => { if (!queued.has(c)) { queued.add(c); queue.push(c); } };
  const poison = (c: number): void => {
    if (poisoned.has(c)) return;
    poisoned.add(c);
    pts[c] = undefined;
    enqueue(c);
  };
  // A function written in place (`<onTap@10>`) is a pseudo-target. A cell that would overflow gives up its pseudo-targets
  // first and keeps the named ones when they fit: a closure written at each of many call sites never costs the cell the
  // named function another site passes. The cell then holds no pseudo-target at all (a part of them would be an arbitrary
  // pick), and every cell it flows into drops theirs too.
  const pseudoDropped = new Set<number>();
  const isPseudo = (t: number): boolean => PSEUDO_SYMBOL.test(targets[t]!.symbol);
  const dropPseudos = (c: number): void => {
    if (pseudoDropped.has(c)) return;
    pseudoDropped.add(c);
    const set = pts[c];
    if (!set) return;
    let removed = false;
    for (const t of [...set]) if (isPseudo(t)) { set.delete(t); removed = true; }
    if (removed) enqueue(c);
  };
  const addTarget = (c: number, t: number): void => {
    if (poisoned.has(c)) return;
    const pseudo = isPseudo(t);
    if (pseudo && pseudoDropped.has(c)) return;
    const set = (pts[c] ??= new Set());
    if (set.has(t)) return;
    if (set.size >= MAX_TARGETS) {
      dropPseudos(c);
      if (pseudo) return;
      if (set.size >= MAX_TARGETS) { poison(c); return; }
    }
    set.add(t);
    enqueue(c);
  };
  const flow = (from: number, to: number): void => {
    if (from === to) return;
    steps++;
    if (poisoned.has(to)) return;
    if (poisoned.has(from)) { poison(to); return; }
    const src = pts[from];
    if (pseudoDropped.has(from)) dropPseudos(to);
    if (!src) return;
    for (const t of src) { addTarget(to, t); if (poisoned.has(to)) return; }
  };
  const addEdge = (from: number, to: number, call?: { callee: string; site: string; result?: true }): void => {
    if (call) flowSteps.push({ from, to, ...call });
    if (from === to) return;
    let set = succ.get(from);
    if (!set) succ.set(from, (set = new Set()));
    if (!call && !set.has(to)) flowSteps.push({ from, to });
    if (set.has(to)) return;
    set.add(to);
    flow(from, to);
  };

  /** The function a callee symbol means (a class symbol stands for its constructor). */
  const calleeScope = (key: string, lines?: readonly number[], one?: Scope): Array<{ scope: Scope; offset: number }> => {
    const offsetOf = (s: Scope): number => {
      const first = s.fn!.params[0];
      return s.cls && first && (RECEIVER_NAMES.has(first.name) || first.name === "cls" || first.isReceiver) ? 1 : 0;
    };
    if (one) return [{ scope: one, offset: offsetOf(one) }];
    // Overloads: the ones that fit the call, or — when none is told — each of them, the reading that merges their formals.
    const group = overloadGroups.get(key);
    if (group) {
      const chosen = lines === undefined ? group : group.filter((g) => lines.includes(g.fn!.line));
      return (chosen.length > 0 ? chosen : group).map((scope) => ({ scope, offset: offsetOf(scope) }));
    }
    let s = scopeAt.get(key);
    if (!s) {
      const at = key.indexOf("\0");
      const file = key.slice(0, at);
      const symbol = key.slice(at + 1);
      const cls = analysisAt.get(file)?.classes.find((c) => c.name === symbol);
      const ctor = cls?.methods.find((m) => CONSTRUCTOR_NAMES.includes(m.name) || m.name === cls.name);
      if (!cls || !ctor) return [];
      s = scopeAt.get(`${file}\0${cls.name}.${ctor.name}`);
    }
    if (!s?.fn) return [];
    return [{ scope: s, offset: offsetOf(s) }];
  };

  /** The place in `scope`'s parameters an argument fills (`offset`: a leading receiver is none); -1 where no parameter has its name. */
  const placeOf = (scope: Scope, offset: number, a: ArgUse): number =>
    a.name !== undefined ? scope.fn!.params.findIndex((x) => (x.argumentLabel ?? x.name) === a.name) : a.index + offset;
  /** An argument handed to the parameter of `scope` at `place` in the call `call`. */
  const bindFormal = (a: ArgUse, scope: Scope, place: number, call: { callee: string; site: string }): void => {
    const formal = scope.fn!.params[place];
    // A block argument (`&`) of a callee with no block formal reaches the implicit block cell its `yield` runs.
    if (!formal && a.name === BLOCK_ARG) { addEdge(a.cell, cellOfKey(`L\0${call.callee}\0${BLOCK_ARG}`), call); return; }
    if (!formal || formal.variadic) return;
    const formalKey = `L\0${call.callee}\0${formal.name}`;
    addEdge(a.cell, cellOfKey(formalKey), call);
    // A list or map handed over (a local or parameter of the caller): the formal's elements are the argument's.
    if (a.elements && cellKeys[a.cell]!.startsWith("L\0")) addEdge(cellOfKey(`${cellKeys[a.cell]}.[]`), cellOfKey(`${formalKey}.[]`), call);
    // An object handed to a formal declared as a class or interface: its members are the members of that type, for every reader of it.
    const members = membersOfBase.get(cellKeys[a.cell] ?? "");
    const owner = members && formal.type ? host.classOfType(scope.file, formal.type) : null;
    if (owner) for (const m of members!) addEdge(m.cell, memberCell(owner, m.member));
  };

  /** A call whose arguments a requirement's parameters take; `caller`: the function it is written in. */
  interface RequirementCall { site: string; caller: Scope; requirement: Scope; offset: number; args: readonly ArgUse[]; receiver?: RequirementReceiver }
  /** Those the first fixpoint met, bound once it is through (`handToImplementers`); null from then on, when each is bound as it is met. */
  let requirementCalls: RequirementCall[] | null = [];
  /** Whether two functions are members of one class, which may be written in several places. */
  const ofOneClass = (a: Scope, b: Scope): boolean =>
    !!a.cls && !!b.cls && ((a.file === b.file && a.cls.name === b.cls.name) || !!host.classParts?.(a.file, a.cls).includes(b.cls));
  /**
   * What a call hands a requirement's parameter reaches that parameter of each method implementing it. An argument goes by
   * its place in the requirement; a named one by the method's own parameter of the name where the language binds it at run
   * time. Never of the class the call is written in: a value of the interface it holds is another one (a decorator's
   * `inner.wash(car, () => { note(); done(); })`), whose function would else run itself.
   */
  const handToImplementers = ({ site, caller, requirement, offset, args, receiver }: RequirementCall): void => {
    const bodies = host.implementersOf!({ file: requirement.file, symbol: requirement.symbol, line: requirement.fn!.line }, receiver);
    if (bodies.length > MAX_IMPLEMENTERS) return;
    const byPlace = !!host.namedByDeclaredType?.(caller.file);
    for (const body of bodies) {
      for (const { scope, offset: skipped } of calleeScope(`${body.file}\0${body.symbol}`, [body.line])) {
        if (ofOneClass(caller, scope)) continue;
        const call = { callee: `${scope.file}\0${cellSymOf(scope)}`, site };
        for (const a of args) {
          const asked = a.name === undefined || byPlace ? placeOf(requirement, offset, a) : -1;
          bindFormal(a, scope, asked < 0 ? placeOf(scope, skipped, a) : asked - offset + skipped, call);
        }
      }
    }
  };

  /** The fit view of each overload group, built once. */
  const fitDefsOf = new Map<Scope[], ScopeDef[]>();
  /** `resultSite`: a repeated call binds its arguments only; its result is read at that earlier site of the same callee. */
  const addCallee = (site: string, callee: Callee, resultSite?: string): void => {
    let set = calleesOfSite.get(site);
    if (!set) calleesOfSite.set(site, (set = new Set()));
    if (set.has(callee)) return;
    set.add(callee);
    const args = argsOfSite.get(site);
    const results = resultSite === undefined ? resultsOfSite.get(site) : undefined;
    if (!args && !results) return;
    const { key: bare, lines: chosen, receiver } = callee;
    // The picked overloads and every definition that fits the call as well; where none fits, each (the merged reading).
    let fitting: number[] | undefined;
    const group = chosen && overloadGroups.get(bare);
    if (group) {
      const all = fitDefsOf.get(group) ?? fitDefsOf.set(group, group.map(fitDef)).get(group)!;
      const picks = all.filter((d) => chosen.includes(d.line));
      // `new Outcome<T>(…)` never binds a constructor of `Outcome`: the classes share the symbol, not their members.
      const defs = all.filter((d) => picks.some((p) => classNameOf(p.scope) === classNameOf(d.scope)));
      const labels = (args ?? []).flatMap((a) => (a.name !== undefined && a.name !== BLOCK_ARG ? [a.name] : []));
      fitting = overloadsFitting(defs, { labels }, picks).map((d) => d.line);
      if (fitting.length === 0) fitting = undefined;
      // Every definition fits: the call reaches the group as a whole, the one callee a call that told no overload has.
      else if (fitting.length === group.length) { addCallee(site, onReceiver(calleeOf(bare), receiver), resultSite); return; }
    }
    const targets = calleeScope(bare, fitting, callee.scope);
    if (targets.length === 0) {
      // A class with no initializer of its own (a Swift struct's memberwise one): a labelled argument is the property of that name.
      const at = bare.indexOf("\0");
      const file = bare.slice(0, at);
      const owner = analysisAt.get(file)?.classes.find((c) => c.name === bare.slice(at + 1));
      if (!owner || owner.extension) return;
      for (const a of args ?? []) {
        if (a.name !== undefined && owner.properties.some((p) => p.name === a.name && !p.isStatic)) addEdge(a.cell, fieldCell(file, owner.name, a.name));
      }
      return;
    }
    for (const { scope, offset } of targets) {
      const call = { callee: `${scope.file}\0${cellSymOf(scope)}`, site: resultSite ?? site };
      for (const a of args ?? []) {
        bindFormal(a, scope, placeOf(scope, offset, a), call);
      }
      if (args && host.implementersOf?.({ file: scope.file, symbol: scope.symbol, line: scope.fn!.line }).length) {
        const made = { site: call.site, caller: callerOfSite.get(site)!, requirement: scope, offset, args, receiver };
        if (requirementCalls) requirementCalls.push(made);
        else handToImplementers(made);
      }
      for (const r of results ?? []) addEdge(resultCellOf(scope.file, cellSymOf(scope)), r, { ...call, result: true });
    }
  };

  // Keyed by line (and column, for twins of a line) too: two nested functions of one name in a file (`_handler` in two factories) are two targets.
  const targetKey = (t: Target): string => `${t.file}\0${t.symbol}\0${t.line}${t.column === undefined ? "" : `:${t.column}`}${t.tied ? "\0tied" : ""}`;
  const targetId = (t: Target): number => {
    const key = targetKey(t);
    let id = targetIds.get(key);
    if (id === undefined) { id = targets.length; targetIds.set(key, id); targets.push(t); }
    // The target of a method reference and of a lambda's call may be one: the call says it is one of several.
    else {
      if (t.overload && !targets[id]!.overload) targets[id] = { ...targets[id]!, overload: true };
      if (!t.chosen && targets[id]!.chosen) targets[id] = { ...targets[id]!, chosen: undefined };
    }
    return id;
  };

  // ── Facts → graph ────────────────────────────────────────────────────────
  const sitesWithFacts = new Set<string>();
  const invokeKeys = new Set<string>();
  const addInvoke = (cell: number, inv: InvokeSite): void => {
    const id = `${cell}\0${inv.key}`;
    if (invokeKeys.has(id)) return;
    invokeKeys.add(id);
    (invokesAt.get(cell) ?? invokesAt.set(cell, []).get(cell)!).push(inv);
  };
  // A held lambda's facts share a `lambda` id: it stands for the project functions its body calls, counted here once
  // resolved (a library's name resolves to nothing and never counts), and for none when they and the held values it
  // runs are more than LAMBDA_TARGETS. Over that, a seed written inside a lambda the body hands to a project function
  // (`within`) is that function's to run: it leaves the group, and the rest are counted again.
  const seedTargets = new Map<ValueFlowFact, Target | null>();
  /** A target with its column kept only where another of its name shares its lines. */
  const placed = ({ column, ...plain }: Target): Target => (twinAt(`${plain.file}\0${plain.symbol}`, plain.line, column) ? { ...plain, column } : plain);
  /** The function a name written in a scope means; its column only where another of its name shares its lines. A scope's columns place the name. */
  const seedOf = (s: Scope, name: string, line: number): Target | null => {
    const t = host.resolveSeed(s.file, s.symbol, name, line, s.fn?.column !== undefined && s.fn.endColumn !== undefined ? s.fn : undefined);
    return t && placed(t);
  };
  /** What a cell holds of a seed whose name means `target`: the overloads the lambda's own calls reach where they are known. */
  const heldTargets = (s: Scope, f: SeedFact, target: Target): readonly Target[] => {
    const own = f.calls ? host.heldCallTargets?.(f, target) : undefined;
    return own ? own.map(placed) : [target];
  };
  const droppedLambdas = new Set<string>();
  const handedOn = new Set<ValueFlowFact>();
  const unresolvedSeeds = new Set<ValueFlowFact>();
  for (const s of scopes) {
    const groups = new Map<string, { targets: Set<string>; own: Set<string>; copies: Set<string>; within: SeedFact[] }>();
    for (const f of s.facts) {
      if ((f.kind !== "seed" && f.kind !== "copy") || f.lambda === undefined) continue;
      const g = groups.get(f.lambda) ?? groups.set(f.lambda, { targets: new Set(), own: new Set(), copies: new Set(), within: [] }).get(f.lambda)!;
      // A held value counts once, however many facts copy it (a cell and its elements, a lambda read twice).
      if (f.kind === "copy") { g.copies.add(JSON.stringify(f.from)); continue; }
      const t = seedOf(s, f.fn, f.line);
      seedTargets.set(f, t);
      if (!t) continue;
      // A target the body calls itself (`own`) never leaves the group.
      const key = targetKey(t);
      g.targets.add(key);
      if (f.within) g.within.push(f);
      else g.own.add(key);
    }
    for (const [id, g] of groups) {
      if (g.targets.size + g.copies.size <= LAMBDA_TARGETS) continue;
      const left = new Set(g.own);
      const leaving: SeedFact[] = [];
      for (const f of g.within) {
        if (f.within!.some((name) => seedOf(s, name, f.line) !== null)) leaving.push(f);
        else { const t = seedTargets.get(f)!; left.add(targetKey(t)); }
      }
      if (leaving.length > 0 && left.size + g.copies.size <= LAMBDA_TARGETS) for (const f of leaving) handedOn.add(f);
      else droppedLambdas.add(`${s.file}\0${s.symbol}\0${id}`);
    }
  }
  /** A place on `line` inside a twin's own columns, for the link of a call it makes: the call's, else where the function begins there. */
  const columnOf = (s: Scope, line: number, call: string): { column?: number } => {
    if (!s.fn || !twins.isTwin(s.fn)) return {};
    return { column: s.fn.calls.find((c) => c.line === line && c.name === call)?.column ?? (line === s.fn.line ? s.fn.column! : 0) };
  };
  const dropped = (s: Scope, f: ValueFlowFact): boolean =>
    handedOn.has(f) || ((f.kind === "seed" || f.kind === "copy") && f.lambda !== undefined && droppedLambdas.has(`${s.file}\0${s.symbol}\0${f.lambda}`));
  for (const s of scopes) {
    for (const f of s.facts) {
      if (dropped(s, f)) continue;
      switch (f.kind) {
        case "seed": {
          const to = cellOf(s, f.to);
          if (to === null) break;
          noteStore(s, f.to, to);
          const t = seedTargets.has(f) ? seedTargets.get(f)! : seedOf(s, f.fn, f.line);
          if (!t) unresolvedSeeds.add(f);
          else for (const held of heldTargets(s, f, t)) {
            const id = targetId(held);
            (seedsAt.get(to) ?? seedsAt.set(to, []).get(to)!).push(id);
            addTarget(to, id);
          }
          break;
        }
        case "copy": {
          const from = cellOf(s, f.from);
          const to = cellOf(s, f.to);
          if (to !== null) noteStore(s, f.to, to);
          if (from !== null && to !== null) addEdge(from, to);
          break;
        }
        case "arg": {
          const from = cellOf(s, f.from);
          if (from === null) break;
          const site = siteOf(s, f.line, f.call);
          callerOfSite.set(site, s);
          (argsOfSite.get(site) ?? argsOfSite.set(site, []).get(site)!).push({ index: f.index, cell: from, ...(f.name !== undefined ? { name: f.name } : {}), ...(f.elements ? { elements: true } : {}) });
          sitesWithFacts.add(site);
          break;
        }
        case "result": {
          const to = cellOf(s, f.to);
          if (to === null) break;
          noteStore(s, f.to, to);
          const site = siteOf(s, f.line, f.call);
          (resultsOfSite.get(site) ?? resultsOfSite.set(site, []).get(site)!).push(to);
          sitesWithFacts.add(site);
          break;
        }
        case "return": {
          const from = cellOf(s, f.from);
          if (from !== null) addEdge(from, resultCellOf(s.file, cellSymOf(s)));
          break;
        }
        case "invoke": {
          if (f.unresolved) break;
          const cell = cellOf(s, f.cell);
          if (cell !== null) addInvoke(cell, { scope: s, call: f.call, line: f.line, key: siteOf(s, f.line, f.call), ...columnOf(s, f.line, f.call), ...(f.nearer ? { nearer: true as const } : {}) });
          break;
        }
      }
    }
    // A bare call of a local or parameter (`boundLocally`) runs what that name holds.
    for (const call of s.fn?.calls ?? []) {
      // A parameter of a callback written in place (`CallInfo.callbackParam`) is no cell of this scope, an enclosing one or the module.
      if (!call.boundLocally || call.callbackParam || call.passed || call.read) continue;
      const parts = call.name.split(".");
      if (parts.length > 2) continue;
      const cell = cellOf(s, parts.length === 1 ? { name: call.name } : { name: parts[0]!, member: parts[1]! });
      if (cell !== null) addInvoke(cell, { scope: s, call: call.name, line: call.line, key: siteOf(s, call.line, call.name), ...columnOf(s, call.line, call.name) });
    }
  }
  // The callees the name tiers found bind their formals and result cells.
  /** The callee base names of each file with more than one function or method of that name, per file, built once. */
  const overloadedNames = new Map<string, Set<string>>();
  /** Whether the callee shares its name with another function or method of its file: a later call may select another one. */
  const overloaded = ({ key }: Callee): boolean => {
    const at = key.indexOf("\0");
    const file = key.slice(0, at);
    let names = overloadedNames.get(file);
    if (!names) {
      names = new Set();
      const a = analysisAt.get(file);
      if (a) {
        const seenNames = new Set<string>();
        const note = (name: string): void => {
          const base = name.replace(/\(.*$/s, "");
          if (seenNames.has(base)) names!.add(base); else seenNames.add(base);
        };
        for (const f of a.functions) note(f.name);
        for (const c of a.classes) for (const m of c.methods) note(`${c.name}.${m.name}`);
      }
      overloadedNames.set(file, names);
    }
    return names.has(key.slice(at + 1).replace(/\(.*$/s, ""));
  };
  // A call whose arguments are stated at a line of its own that carries no link (a repeated call of one callee in a function)
  // binds the formals of the callee the function's call of that name resolved to.
  const repeatedUses: ArgUse[] = [];
  /** The sites that stand for a later call of the same name too, whose arguments this solve does not bind. */
  const unreadSites = new Set<string>();
  for (const site of sitesWithFacts) {
    const own = staticCallees.get(site);
    if (own) { for (const callee of own) addCallee(site, callee); continue; }
    const args = argsOfSite.get(site);
    if (!args) continue;
    // Only a name the function's call resolved to one callee: with several (overloads) the later call's own arguments
    // pick one and this solver does not, so it binds none. Its results are never bound here.
    const [file, symbol, , call] = site.split("\0");
    const named = staticCalleesByName.get(`${file}\0${symbol}\0${call}`);
    if (!named) continue;
    const [callee] = named.callees;
    const bindable = named.callees.size === 1 && !overloaded(callee!);
    if (!bindable || !withRepeated) unreadSites.add(named.site);
    if (!bindable) continue;
    repeatedUses.push(...args);
    if (!withRepeated) continue;
    if (!callerOfSite.has(named.site)) callerOfSite.set(named.site, callerOfSite.get(site)!);
    addCallee(site, callee!, named.site);
  }

  // ── Fixpoint ─────────────────────────────────────────────────────────────
  /** Work the queue off; false where the budget ran out first. */
  const settle = (): boolean => {
    while (head < queue.length) {
      if (steps > budget) return false;
      const c = queue[head++]!;
      queued.delete(c);
      steps++;
      for (const to of succ.get(c) ?? []) flow(c, to);
      const held = pts[c];
      if (poisoned.has(c) || !held) continue;
      for (const inv of invokesAt.get(c) ?? []) {
        for (const t of held) {
          const target = targets[t]!;
          const callee = `${target.file}\0${target.symbol}`;
          addCallee(inv.key, twinAt(callee, target.line, target.column) ?? calleeAt(callee, [target.line]));
        }
      }
      if (head > 4096 && head * 2 > queue.length) { queue.splice(0, head); head = 0; }
    }
    return true;
  };
  for (let c = 0; c < pts.length; c++) if (pts[c]) enqueue(c);
  if (!settle()) {
    host.note?.(`value-flow: work budget of ${budget} steps exhausted; no value-flow links emitted`);
    return { links: [], again: repeatedUses.length > 0 };
  }

  // The repeated calls' extra edges start at an argument's cell, its elements or its members: from cells that hold nothing
  // when the plain fixpoint ends they add nothing (a cell only fills through an edge whose source already holds something).
  const holds = (c: number | undefined): boolean => c !== undefined && (poisoned.has(c) || pseudoDropped.has(c) || !!pts[c]?.size);
  const again = !withRepeated && repeatedUses.some((a) => {
    if (holds(a.cell)) return true;
    const key = cellKeys[a.cell]!;
    return (a.elements === true && holds(cellIds.get(`${key}.[]`))) || !!membersOfBase.get(key)?.some((m) => holds(m.cell));
  });

  // ── Links ────────────────────────────────────────────────────────────────
  const ownerKey = (s: Scope): string => `${s.file}\0${cellSymOf(s)}`;
  const scopeOfOwner = new Map(allScopes.map((s) => [ownerKey(s), s]));
  /** Whether a method handed over as `heldId` may run as `targetId`: its override in a class below, or another overload of it. */
  const mayRun = (heldId: number, targetId: number): boolean => {
    const [a, b] = [targets[heldId]!, targets[targetId]!];
    if (a.file === b.file && a.symbol === b.symbol) return true;
    const [dotA, dotB] = [a.symbol.lastIndexOf("."), b.symbol.lastIndexOf(".")];
    if (dotA < 0 || dotB < 0 || a.symbol.slice(dotA) !== b.symbol.slice(dotB)) return false;
    const above = { file: a.file, name: a.symbol.slice(0, dotA) };
    if (host.classAt(above.file, above.name)?.kind === "interface") return true;
    let cur: { file: string; name: string } | null = { file: b.file, name: b.symbol.slice(0, dotB) };
    for (let hops = 0; cur && hops < 16; hops++) {
      if (cur.file === above.file && cur.name === above.name) return true;
      cur = host.parentOf(cur.file, cur.name);
    }
    return false;
  };
  /**
   * What the facts write into each cell, as far as the state of the solve decides whether that is known: `open` whatever it
   * says, `results` by the callees of the call at `site`, `values` by what the cells of `from` hold (any of them is enough).
   */
  const readWritten = (): { open: readonly number[]; results: ReadonlyArray<{ to: number; site: string }>; values: ReadonlyArray<{ to: number; from: readonly number[] }> } => {
    const open: number[] = [];
    const results: Array<{ to: number; site: string }> = [];
    const values: Array<{ to: number; from: number[] }> = [];
    // One written value may state a seed and a copy (a name that is a function or a variable): either is enough.
    const written = new Map<string, { to: number; known: boolean; from: number[] }>();
    const writtenAs = (to: number, line: number, name: string): { known: boolean; from: number[] } => {
      const key = `${to}\0${line}\0${/^(?:<.*|[^.:([]+)/s.exec(name)?.[0] ?? name}`;
      return written.get(key) ?? written.set(key, { to, known: false, from: [] }).get(key)!;
    };
    for (const s of scopes) for (const f of s.facts) {
      if (handedOn.has(f) || f.kind === "arg" || f.kind === "invoke") continue;
      const to = f.kind === "return" ? resultCellOf(s.file, cellSymOf(s)) : cellOf(s, f.to);
      if (to === null) continue;
      if (f.kind === "result") { results.push({ to, site: siteOf(s, f.line, f.call) }); continue; }
      if (f.kind !== "return" && f.lambda !== undefined) { if (dropped(s, f)) open.push(to); continue; }
      if (f.kind === "seed") { writtenAs(to, f.line, f.fn).known ||= !unresolvedSeeds.has(f); continue; }
      if (f.from.name === "<literal>") continue;
      const from = cellOf(s, f.from);
      if (f.kind === "return") values.push({ to, from: from === null ? [] : [from] });
      else { const value = writtenAs(to, f.line, f.from.name); if (from !== null) value.from.push(from); }
    }
    for (const { to, known, from } of written.values()) if (!known) values.push({ to, from });
    return { open, results, values };
  };
  let factsWritten: ReturnType<typeof readWritten> | undefined;
  /**
   * The cells some value may be in that no fact names: a written name that means nothing here, the result of a call nobody
   * resolved, a branch the plugin could not follow, and all they flow into. Read once the solve ended, and only when asked.
   */
  const partlyKnown = (): ReadonlySet<number> => {
    const facts = (factsWritten ??= readWritten());
    const empty = (c: number): boolean => !pts[c]?.size && !poisoned.has(c) && !pseudoDropped.has(c);
    const open = new Set(facts.open);
    for (const { to, site } of facts.results) if (!calleesOfSite.get(site)?.size) open.add(to);
    for (const { to, from } of facts.values) if (from.every(empty)) open.add(to);
    const out = new Map<number, number[]>();
    for (const step of flowSteps) {
      (out.get(step.from) ?? out.set(step.from, []).get(step.from)!).push(step.to);
      if (step.callee !== undefined && empty(step.from)) open.add(step.to);
    }
    // A set grows while it is walked, so each cell is visited once.
    for (const c of open) for (const to of out.get(c) ?? []) open.add(to);
    return open;
  };
  /** The sites the linked calls of each function stand at, those whose arguments state no fact included. */
  const callsByCallee = (): ReadonlyMap<string, ReadonlySet<string>> => {
    const calls = new Map<string, Set<string>>();
    const owners = new Map<Callee, readonly string[]>();
    for (const [site, callees] of staticCallees) for (const callee of callees) {
      const own = owners.get(callee) ?? owners.set(callee, calleeScope(callee.key, callee.lines, callee.scope).map((c) => ownerKey(c.scope))).get(callee)!;
      for (const owner of own) (calls.get(owner) ?? calls.set(owner, new Set()).get(owner)!).add(site);
    }
    return calls;
  };
  let callsOf: ReadonlyMap<string, ReadonlySet<string>> | undefined;
  const out: SymbolLink[] = [];
  /** The cell and the function of it each link of `out` came from, in the same order. */
  const cameFrom: Array<{ cell: number; target: number; holder: string }> = [];
  const emitted = new Set<string>();
  /** How many functions each cell held when its links were made. */
  const heldThen = new Map<number, number>();
  const graph: FlowGraph = {
    steps: flowSteps,
    seeds: seedsAt,
    held: (c) => pts[c],
    ownerOf: (c) => /^[LR]\0([^\0]*\0[^\0]*)/.exec(cellKeys[c]!)?.[1],
    outlives: (c) => lasting.get(c),
    fileOf: (c) => cellKeys[c]!.split("\0", 2)[1]!,
  };
  /** The links of every cell that holds other functions than when its links were last made. */
  const emit = (): void => {
    const arriving = arrivals(graph);
    for (const [cell, sites] of invokesAt) {
      if (poisoned.has(cell)) continue;
      const held = pts[cell];
      if (!held || held.size === 0 || heldThen.get(cell) === held.size) continue;
      heldThen.set(cell, held.size);
      // The overloads of one name a lambda calls count as one name. A call that settles on an overload goes before a tie resting on it.
      // What a wrapper's result holds of another call's argument is not what this one runs. A walk too long to say drops nothing, and is a guess.
      // What reaches it only if a local's object is older than the run is a guess too.
      const sure = arriving(cell, held);
      const arrived = sure && sure.size < held.size ? arriving(cell, held, true) : sure;
      const reached = [...held].filter((t) => arrived?.has(t) ?? true).sort((a, b) => Number(targets[a]!.tied ?? false) - Number(targets[b]!.tied ?? false));
      const few = reached.length <= INFERRED_TARGETS || new Set(reached.map((t) => (targets[t]!.overload ? `${targets[t]!.file}\0${targets[t]!.symbol}` : t))).size <= INFERRED_TARGETS;
      for (const inv of sites) {
        // Only the link is withheld; the solve above read the site as any other, so no other cell holds more or less for it.
        if (inv.nearer) continue;
        const productionSource = !host.isTest(inv.scope.file);
        for (const t of reached) {
          const target = targets[t]!;
          if (productionSource && host.isTest(target.file)) continue;
          // The solver ignores order, so a wrapper written in place that reads a member and then replaces it
          // (`const old = x.f; x.f = () => old()`) would call itself. A named function handing itself on
          // (`array_map($this->walk(...), $nodes)` inside `walk`) is real recursion and keeps its link.
          if (target.file === inv.scope.file && target.symbol === inv.scope.symbol && target.symbol.startsWith("<")) continue;
          const key = `${inv.key}\0${target.file}\0${target.symbol}\0${target.line}\0${target.column ?? ""}`;
          if (emitted.has(key)) continue;
          emitted.add(key);
          cameFrom.push({ cell, target: t, holder: ownerKey(inv.scope) });
          out.push({
            sourceFile: inv.scope.file, sourceSymbol: inv.scope.symbol, sourceLine: inv.line, callName: inv.call,
            targetFile: target.file, targetSymbol: target.symbol, targetLine: target.line,
            confidence: few && sure?.has(t) && !target.tied ? "INFERRED" : "AMBIGUOUS", strategy: "value-flow", relation: "calls", resolvedBy: "text",
            ...(target.overload ? { overload: true as const } : {}), ...(target.chosen ? { chosen: true as const } : {}),
            ...(inv.column !== undefined ? { sourceColumn: inv.column } : {}), ...(target.column !== undefined ? { targetColumn: target.column } : {}),
          });
        }
      }
    }
  };
  /**
   * What the callers must hand over for each link, read off the graph as it stands: it says of every call bound by then, so it
   * is asked again when an interface's callers have been. A cell overflowing since keeps the answer it had.
   */
  const stateNeeds = (): void => {
    if (again && !sayHanded) return;
    let partly: ReadonlySet<number> | undefined;
    const handedTo = handedNeeds({
      ...graph,
      mayRun,
      told: (c) => !poisoned.has(c) && !pseudoDropped.has(c) && !!pts[c]?.size && !(partly ??= partlyKnown()).has(c),
      within: (inner, outer) => {
        if (inner === outer) return true;
        const [a, b] = [scopeOfOwner.get(inner), scopeOfOwner.get(outer)];
        return !!a?.fn && !!b?.fn && a.file === b.file && b.fn.line <= a.fn.line && a.fn.endLine <= b.fn.endLine;
      },
      callerOf: (site) => ownerKey(callerOfSite.get(site)!),
      placeOf: (site) => { const [file, , line, call] = site.split("\0"); return handedSite(file!, Number(line), call!); },
      symbolOf: (owner) => { const s = scopeOfOwner.get(owner)!; return { file: s.file, symbol: s.symbol, line: s.fn?.line ?? 0 }; },
      unread: (site) => unreadSites.has(site),
      everyCall: (owner, sites) => [...((callsOf ??= callsByCallee()).get(owner) ?? [])].every((site) => sites.has(site)),
    }, needs, firstNeed);
    out.forEach((link, i) => {
      const { cell, target, holder } = cameFrom[i]!;
      const handed = handedTo(cell, target, holder);
      if (handed) link.handed = handed.id;
    });
  };
  emit();
  stateNeeds();

  // ── Requirements ─────────────────────────────────────────────────────────
  // Last, once the links above stand: a parameter that overflows with what the callers of an interface hand it
  // keeps those its own callers gave it.
  if (requirementCalls!.length > 0) {
    const met = requirementCalls!;
    requirementCalls = null;
    for (const call of met) handToImplementers(call);
    if (queue.length > head) {
      if (settle()) { emit(); stateNeeds(); }
      else host.note?.(`value-flow: work budget of ${budget} steps exhausted; no function handed to an interface's method is followed`);
    }
  }
  return { links: out, again };
}
