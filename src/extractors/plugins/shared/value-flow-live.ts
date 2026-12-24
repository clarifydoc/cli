import type { Node } from "web-tree-sitter";
import type { ValueCell, ValueFlowFact } from "../../../types/analysis.js";

/**
 * The type name a `named:T` kind keeps: a declared type nothing in the file says is a function, left for the project
 * to judge (a function-type alias another file declares — Dart `typedef`, Swift `typealias`). Its `invoke` carries it
 * as `ifFnType`.
 */
export const namedType = (kind: string | undefined): string | undefined => (kind?.startsWith("named:") ? kind.slice(6) : undefined);

type Store = Extract<ValueFlowFact, { kind: "seed" | "copy" | "result" }>;
/** Whether a fact puts a value into a cell. */
const isStore = (f: ValueFlowFact): f is Store => f.kind === "seed" || f.kind === "copy" || f.kind === "result";
/** Whether it puts one into a variable, no member or element of it. */
const storesToName = (f: ValueFlowFact): f is Store => isStore(f) && f.to.member === undefined;
const namesStored = (facts: readonly ValueFlowFact[]): Set<string> => new Set(facts.flatMap((f) => (storesToName(f) ? [f.to.name] : [])));

/** The facts with every store to a bare name of `names` marked as one that outlives the run (`ValueCell.kept`) or goes into what the name refers to (`into`). */
export function markStores(facts: ValueFlowFact[], names: ReadonlySet<string>, mark: "kept" | "into"): ValueFlowFact[] {
  if (names.size === 0) return facts;
  return facts.map((f) => (storesToName(f) && names.has(f.to.name) ? { ...f, to: { ...f.to, [mark]: true } } : f));
}

/** The parameters a function stores to that its signature, matched by `reference(name)`, declares by reference. */
export function referenceParams(facts: readonly ValueFlowFact[], params: readonly { name: string }[], signature: () => string, reference: (name: string) => RegExp): Set<string> {
  const stored = namesStored(facts);
  const asked = params.filter((p) => stored.has(p.name) && /^\w+$/.test(p.name));
  if (asked.length === 0) return new Set();
  const text = signature();
  return new Set(asked.filter((p) => reference(p.name).test(text)).map((p) => p.name));
}

/**
 * `markStores` for the stores into what a parameter refers to, where the parser gave the parameters as nodes: `isReference`
 * says of one whether it is declared by reference. They are read only where the function stores to a variable.
 */
export function markReferenceStores(facts: ValueFlowFact[], params: () => readonly Node[], isReference: (param: Node) => boolean): ValueFlowFact[] {
  const stored = namesStored(facts);
  if (stored.size === 0) return facts;
  const references = params().flatMap((p) => {
    const name = p.childForFieldName("name")?.text.replace(/^\$/, "");
    return name && stored.has(name) && isReference(p) ? [name] : [];
  });
  return markStores(facts, new Set(references), "into");
}

/** The parameter nodes of the function around `body`. */
export const paramNodesOf = (body: Node): readonly Node[] => body.parent?.childForFieldName("parameters")?.namedChildren ?? [];

/** The most call statements one closure states: only bounds the output, core counts the project functions among them. */
export const MAX_CLOSURE_NAMES = 16;

/** Whether a field or property of this kind holds a function: one that exists and is no plain value, collection or unknown. */
export const isFunctionHeldField = (kind: string | undefined): boolean => kind !== undefined && kind !== "other" && kind !== "may" && kind !== "coll" && kind !== "named";

/** The plain type name a declaration's type text states: `cut` ends it (`[<?]`, `[?!<]`); null when it is no single name. */
export function plainTypeName(typeText: string | undefined, cut: RegExp): string | null {
  const type = typeText?.replace(cut, "").trim();
  return type && /^[A-Za-z_]\w*$/.test(type) ? type : null;
}

/**
 * The calls a closure of several statements makes, each read by `one` (which appends facts), under one `lambda` id: past
 * `MAX_CLOSURE_NAMES` statements that added a fact the whole closure is dropped; else each seed or copy it stated carries `lambda`.
 */
export function readClosureStatements<T>(facts: ValueFlowFact[], statements: readonly T[], lambda: string, one: (statement: T) => void): void {
  const before = facts.length;
  let names = 0;
  for (const st of statements) {
    const had = facts.length;
    one(st);
    if (facts.length > had && ++names > MAX_CLOSURE_NAMES) { facts.length = before; return; }
  }
  for (let i = before; i < facts.length; i++) {
    const f = facts[i]!;
    if (f.kind === "seed" || f.kind === "copy") facts[i] = { ...f, lambda };
  }
}

const keyOf = (c: ValueCell): string => `${c.name}\0${c.member ?? ""}`;
const elementOf = (c: ValueCell): ValueCell => ({ name: c.name, member: "[]" });
const RECEIVERS = new Set(["this", "self"]);

/**
 * Keep only the facts that can matter to a link. A plugin states every statement shape it reads (each `x = f()`,
 * each `run(x)`); most name a cell nothing ever runs or hands on, and would only grow the per-file output. A
 * fact stays when
 *  - it fills a cell (seed, copy, result) that something reads — an invoke, an argument, a return, a field store
 *    on the receiver, or a copy into such a cell;
 *  - it reads a cell (arg, invoke, return) that a kept fact fills, a parameter holds, or the receiver's field
 *    stands for (stored by another method).
 * `params` are the function's formals, which callers fill. With `bindBases` (a language whose every variable is a
 * local of the function), a kept fact on a member or element of a plain variable (`m['a']`, `o.h`) is preceded by a
 * self-copy of that variable, which binds it as the function's own — a store to `m.a` alone binds nothing.
 */
export function liveValueFlow(facts: readonly ValueFlowFact[], params: readonly string[], options: { bindBases?: boolean; localName?: (name: string) => boolean; external?: (name: string) => boolean } = {}): ValueFlowFact[] {
  if (facts.length === 0) return [];
  // An `arg` of a plain variable may hand on its elements (`foo($list)` runs `$list[…]`).
  const elementArg = (f: ValueFlowFact): f is Extract<ValueFlowFact, { kind: "arg" }> => f.kind === "arg" && f.from.member === undefined;
  const read = new Set<string>();
  for (const f of facts) {
    if (f.kind === "invoke") read.add(keyOf(f.cell));
    else if (f.kind === "arg" || f.kind === "return") {
      read.add(keyOf(f.from));
      if (elementArg(f)) read.add(keyOf(elementOf(f.from)));
    }
    else if (isStore(f) && f.to.member !== undefined && RECEIVERS.has(f.to.name)) read.add(keyOf(f.to));
  }
  for (let changed = true; changed;) {
    changed = false;
    for (const f of facts) {
      if (f.kind !== "copy" || !read.has(keyOf(f.to)) || read.has(keyOf(f.from))) continue;
      read.add(keyOf(f.from));
      changed = true;
    }
  }
  const kept = new Set<ValueFlowFact>();
  const filled = new Set<string>();
  for (const f of facts) {
    if (isStore(f) && read.has(keyOf(f.to))) {
      kept.add(f);
      filled.add(keyOf(f.to));
    }
  }
  const sourced = (c: ValueCell, field: boolean): boolean =>
    filled.has(keyOf(c)) || options.external?.(c.name) === true || (c.member === undefined && params.includes(c.name)) || (field && c.member !== undefined && RECEIVERS.has(c.name));
  // A field read means something only where it is run (an invoke): handing a field on or returning it states
  // nothing a function value could ride on that the field's own stores do not already reach.
  for (const f of facts) {
    if (f.kind === "arg" || f.kind === "return") {
      if (sourced(f.from, false) || (elementArg(f) && filled.has(keyOf(elementOf(f.from))))) kept.add(f);
    }
    else if (f.kind === "invoke") { if (sourced(f.cell, true)) kept.add(f); }
  }
  // A function with no function value of its own (a seed), no run of one and no parameter handed on states nothing.
  const kind = (k: string): boolean => facts.some((f) => kept.has(f) && f.kind === k);
  const paramFlow = facts.some((f) => kept.has(f) && (f.kind === "arg" || f.kind === "return" || f.kind === "copy") && "from" in f && f.from.member === undefined && params.includes(f.from.name));
  if (!kind("seed") && !kind("invoke") && !paramFlow) return [];
  // Keep the statement order the extractor read them in.
  const out = facts.filter((f) => kept.has(f)).map((f) =>
    elementArg(f) && (filled.has(keyOf(elementOf(f.from))) || params.includes(f.from.name)) ? { ...f, elements: true as const } : f);
  if (!options.bindBases) return out;
  const bound = new Set<string>(params);
  for (const f of out) if (storesToName(f)) bound.add(f.to.name);
  const binders: ValueFlowFact[] = [];
  const bind = (c: ValueCell, line: number): void => {
    if (c.member === undefined || RECEIVERS.has(c.name) || bound.has(c.name) || c.name.startsWith("%") || options.localName?.(c.name) === false) return;
    bound.add(c.name);
    binders.push({ kind: "copy", from: { name: c.name }, to: { name: c.name }, line });
  };
  for (const f of out) {
    if (f.kind === "seed" || f.kind === "result") bind(f.to, f.line);
    else if (f.kind === "copy") { bind(f.to, f.line); bind(f.from, f.line); }
    else if (f.kind === "arg" || f.kind === "return") bind(f.from, f.line);
    else bind(f.cell, f.line);
  }
  return [...binders, ...out];
}
