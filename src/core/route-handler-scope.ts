import type { ClassInfo, Confidence, FileAnalysis, FunctionInfo } from "../types/analysis.js";
import { callableNesting, freeFunctionsByName, innermost, spanHolds, type ScopeNode } from "./callable-nesting.js";
import { hasScopedImports, importsAtLine, listsOriginal } from "./import-scope.js";

// Which function of its own file a route's bare handler name can mean, where the file nests a function of that name.
// Read from the file's facts alone, so the linker and every pass that looks a handler up by name agree.

/** The function a route's bare handler name stands for in the route's file. */
export interface HandlerInFile {
  fn: FunctionInfo;
  /** EXTRACTED: in scope, or bound to the result of the function declaring it. INFERRED: a value of that name holds it. AMBIGUOUS: it, or a twin. */
  confidence: Confidence;
}

interface FileScopes {
  nodes: ScopeNode[];
  byName: Map<string, ScopeNode[]>;
  setup: FunctionInfo | undefined;
  /** The last part of every name the file calls, and the lines it calls from. */
  called: Set<string>;
  callLines: Set<number>;
}

const scopesOf = new WeakMap<FunctionInfo[], FileScopes>();

function scopes(analysis: FileAnalysis): FileScopes {
  let entry = scopesOf.get(analysis.functions);
  if (!entry) {
    const byFunction = callableNesting(analysis);
    const called = new Set<string>();
    const callLines = new Set<number>();
    for (const fn of [...analysis.functions, ...analysis.classes.flatMap((c) => c.methods)]) {
      for (const c of fn.calls ?? []) {
        called.add(leafOf(c.name));
        callLines.add(c.line);
      }
    }
    entry = {
      called,
      callLines,
      nodes: [...byFunction.values()],
      byName: freeFunctionsByName(analysis, byFunction),
      setup: analysis.functions.find((f) => f.name === "<setup>"),
    };
    scopesOf.set(analysis.functions, entry);
  }
  return entry;
}

const leafOf = (name: string): string => name.slice(Math.max(name.lastIndexOf("."), name.lastIndexOf(":"), name.lastIndexOf("\\")) + 1);

/**
 * The function holding `n` by its span. A second row of one function (a component file's script read twice) is no holder, nor is
 * one that may be a sibling: where columns are unknown, one starting on the line `n` ends on. Sharing only the last line is
 * holding: a function that starts inside another and ends with it closes its body, as where indentation ends one.
 */
function holderOf(n: ScopeNode): ScopeNode | null {
  let p = n.parent;
  while (p && p.name === n.name && p.line === n.line && p.endLine === n.endLine) p = p.parent;
  if (!p) return null;
  return n.endLine === p.line && (p.fn.column === undefined || n.fn.column === undefined) ? null : p;
}

const holdsLine = (span: { line: number; endLine: number }, line: number): boolean => span.line <= line && line <= span.endLine;

/** Whether code at `line` sees the name of `n`: it is written inside the function, the anonymous function and the block declaring it. */
function seenFrom(n: ScopeNode, line: number): boolean {
  const holder = holderOf(n);
  return (!holder || holdsLine(holder, line)) && (!n.fn.localTo || spanHolds(n.fn.localTo, { line })) && (!n.fn.blockScope || holdsLine(n.fn.blockScope, line));
}

/** The names of the functions declaring `n`, innermost first. */
function declarers(n: ScopeNode): string[] {
  const out: string[] = [];
  for (let p = holderOf(n); p; p = p.parent) out.push(leafOf(p.name));
  return out;
}

/** The method a route's bare handler name stands for in the class around the route. */
export interface MethodAtRoute {
  cls: ClassInfo;
  fn: FunctionInfo;
  /** The route is written on this very method (an annotation, an attribute, a decorator), so none of its overloads and no namesake in another class of the file is meant. */
  declared: boolean;
  /** The class declares the name again, in any of its parts in the file. */
  overloaded: boolean;
}

/**
 * The method of `name` a route at `line` stands for in the innermost class around it that declares one. Of several (overloads)
 * the one whose lines hold the route's, or, where the language puts what is written above a method on lines of its own, the
 * decorated one that follows with no other method between. The first of them, undeclared, where the line tells none: a route
 * stated for the whole class, one a method registers, two methods on one line.
 */
export function methodAtRoute(analysis: FileAnalysis, name: string, line: number): MethodAtRoute | null {
  let cls: ClassInfo | undefined;
  for (const c of analysis.classes ?? []) {
    if (!holdsLine(c, line) || !c.methods.some((m) => m.name === name)) continue;
    if (!cls || c.endLine - c.line < cls.endLine - cls.line) cls = c;
  }
  if (!cls) return null;
  const around = cls.methods.filter((m) => holdsLine(m, line));
  let at: FunctionInfo[];
  if (around.length > 0) {
    const size = Math.min(...around.map((m) => m.endLine - m.line));
    at = around.filter((m) => m.endLine - m.line === size);
  } else {
    const next = Math.min(...cls.methods.filter((m) => m.line > line).map((m) => m.line));
    at = line > cls.line ? cls.methods.filter((m) => m.line === next) : [];
  }
  // Below its first line only what is written above a method declares a route on it: `show() { app.get("/clubs", show) }` registers one.
  // So does one written on a single line, which hands its own name on there.
  const registers = (m: FunctionInfo): boolean => m.calls?.some((c) => c.passed && c.name === name && c.line === line) ?? false;
  const named = at.filter((m) => m.name === name && (!!m.decorators?.length || (m.line === line && !registers(m))));
  const fn = named[0] ?? cls.methods.find((m) => m.name === name)!;
  const overloaded = analysis.classes.some((c) => c.name === cls.name && c.methods.some((m) => m !== fn && m.name === name));
  return { cls, fn, declared: named.length === 1, overloaded };
}

const binds = (pattern: string, name: string): boolean => pattern === name || (/^[{[(]/.test(pattern) && new Set(pattern.match(/[\p{L}_$][\p{L}\p{N}_$]*/gu)).has(name));

/** What binds `name` as a value inside `fn` (or the module's own code) at `line`: the initializer where one is stated, null where none is, undefined where nothing binds it. */
function localBinding(fn: FunctionInfo, name: string, line: number): string | null | undefined {
  const typed = (fn.localTypes ?? []).filter((l) => l.name === name && (l.line === undefined || l.line <= line) && (l.endLine === undefined || line <= l.endLine));
  if (typed.length > 0) return typed.length === 1 ? typed[0]!.from ?? null : null;
  return fn.untypedLocals?.includes(name) || fn.valueFlow?.some((f) => (f.kind === "copy" || f.kind === "result" || f.kind === "seed") && f.to.name === name && f.to.member === undefined) ? null : undefined;
}

const oneOf = (hits: ScopeNode[], confidence: Confidence): HandlerInFile | null =>
  hits.length === 0 ? null : { fn: hits.at(-1)!.fn, confidence: hits.length === 1 ? confidence : "AMBIGUOUS" };

/** The callee an initializer starts with: `buildGarage` of `await buildGarage().showCar`. */
const calleeOf = (from: string | null): string | undefined => from === null ? undefined : /^(?:await\s+|new\s+|\()*([\p{L}\p{N}_$.:\\]+)\s*\(/u.exec(from)?.[1];

/** Those of `named` that the function an initializer calls declares itself: `const { showCar } = buildGarage()`. */
function returnedBy(named: ScopeNode[], from: string | null): HandlerInFile | null {
  const callee = calleeOf(from);
  const direct = callee ? named.filter((n) => declarers(n)[0] === leafOf(callee)) : [];
  // `const { car: showCar } = buildGarage()` reads another member of what the function returns.
  const member = /\)\.([\p{L}\p{N}_$]+)$/u.exec(from ?? "")?.[1];
  return oneOf(direct, member && member !== direct[0]?.name ? "INFERRED" : "EXTRACTED");
}

/**
 * Of the functions `named` that no scope of the route reaches, those a value of their name can hold: what the function
 * declaring one hands back, called by the initializer `from` itself, or anywhere in the file where the way from that call
 * to the name is not stated (an argument, a wrapper, a value in between).
 */
function handedBack(at: FileScopes, analysis: FileAnalysis, named: ScopeNode[], binder: FunctionInfo | undefined, from: string | null, line: number): HandlerInFile | null {
  const direct = returnedBy(named, from);
  if (direct) return direct;
  const root = from === null || calleeOf(from) ? undefined : /^[\p{L}_$][\p{L}\p{N}_$]*/u.exec(from)?.[0];
  // A member of an imported module or value is another file's; one of a parameter comes from code unseen.
  if (root && importOf(analysis, root, line)) return null;
  if (root && binder?.params.some((p) => binds(p.name, root))) return oneOf(named, "INFERRED");
  return oneOf(named.filter((n) => mayHandBack(at, n, line)), "INFERRED");
}

/**
 * Whether the file calls a function declaring `n`: one it never calls hands nothing back to it. Where no row holds a call on
 * the route's line, the code around the route is unread (the body of an anonymous function no row states) and may call anything.
 */
const mayHandBack = (at: FileScopes, n: ScopeNode, line: number): boolean => !at.callLines.has(line) || declarers(n).some((d) => at.called.has(d));

const importOf = (analysis: FileAnalysis, name: string, line: number) =>
  importsAtLine(analysis, line).find((i) => !i.isType && i.specifiers.includes(name) && !listsOriginal(i, name));

/**
 * The function of the route's file a bare handler name stands for, where the file nests a function of that name or an import
 * inside a function binds it.
 *
 * The nearest binding of the name decides. A function the route's line sees is it. Else a parameter or local of a function
 * around the route, an import, then a name the module binds: a value holds a nested function only where the file calls the
 * function declaring it, which hands it back, or where a parameter brings it from code unseen; an import names another file,
 * unless the module binds the name again to what the declaring function returns.
 *
 * @returns undefined where nothing of the name nests, so nesting says nothing; null where the name is no function of this
 *   file: it is imported, or declared only inside functions the route does not reach.
 */
export function handlerInFile(analysis: FileAnalysis, name: string, line: number): HandlerInFile | null | undefined {
  if (!name || /[^\p{L}\p{N}_$]/u.test(name)) return undefined;
  const at = scopes(analysis);
  const named = at.byName.get(name);
  const nests = named?.some((n) => holderOf(n) || n.fn.localTo);
  const scoped = analysis.imports !== undefined && hasScopedImports(analysis);
  if (!named || (!nests && !scoped)) return undefined;
  const seen = named.filter((n) => seenFrom(n, line));
  const within = scoped ? importOf(analysis, name, line)?.scope : undefined;
  // An import written in the function around the route is nearer than a function outside of it.
  if (within && !seen.some((n) => holdsLine(within, n.line))) return null;
  if (!nests) return undefined;
  if (seen.length > 0) return { fn: seen.reduce(innermost).fn, confidence: "EXTRACTED" };
  // The body of an anonymous function that never lets the name out, or a function that only calls it, hands it to nobody.
  const free = named.filter((n) => !n.fn.localTo && !n.fn.onlyCalled);
  const around = at.nodes.filter((n) => holdsLine(n, line)).sort((a, b) => b.depth - a.depth);
  for (const { fn } of around) {
    if (fn.params.some((p) => binds(p.name, name))) return oneOf(free, "INFERRED");
    const from = localBinding(fn, name, line);
    if (from !== undefined) return handedBack(at, analysis, free, fn, from, line);
  }
  const from = at.setup && localBinding(at.setup, name, line);
  if (importOf(analysis, name, line)) {
    // Two bindings of one name, and no fact says which the route reads: `show = build(show)` after `from views import show`.
    const again = returnedBy(free, from ?? null);
    return again?.confidence === "EXTRACTED" ? { ...again, confidence: "INFERRED" } : again;
  }
  if (from !== undefined || analysis.moduleNames?.some((m) => m.name === name)) return handedBack(at, analysis, free, at.setup, from ?? null, line);
  return oneOf(free.filter((n) => mayHandBack(at, n, line)), "INFERRED");
}

/**
 * The rows of `spans` (the callables of `analysis`) a route's handler name can mean: the method the route is written on
 * (`methodAtRoute`), else every match of the name, or where the file nests a function of it only what `handlerInFile` says,
 * nothing for a tie. `null`: the name is no function of this file.
 */
export function handlerMatches<T extends { symbol: string; line: number }>(analysis: FileAnalysis | undefined, matches: T[], route: { handler?: string | null; line: number }): T[] | null {
  const on = analysis && route.handler ? methodAtRoute(analysis, route.handler, route.line) : null;
  if (on?.declared) {
    const method = matches.filter((m) => m.line === on.fn.line && m.symbol === `${on.cls.name}.${on.fn.name}`);
    if (method.length > 0) return method;
  }
  const own = analysis && route.handler ? handlerInFile(analysis, route.handler, route.line) : undefined;
  if (own === undefined) return matches;
  if (own === null || own.confidence === "AMBIGUOUS") return null;
  return matches.filter((m) => m.line === own.fn.line && m.symbol === own.fn.name);
}
