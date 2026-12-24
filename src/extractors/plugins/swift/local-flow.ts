import type { CallInfo, FunctionInfo } from "../../../types/analysis.js";
import { splitTypeArgs } from "../shared/element-chain.js";
import { blankStringLiterals } from "../shared/regex-base.js";
import { lineOfOffset, lineStarts } from "../shared/text-scan.js";
import { elementType } from "./collection-types.js";

/**
 * What a Swift body states about a binding without declaring its type: the declared return type of a function
 * (`-> Engine`), a local bound to a call (`let e = car.engine()`), a loop or closure variable over a typed
 * collection, and a name a pattern narrows (`if let`, `guard let`, `as? Club`, `case let c as Club`). Facts only:
 * the linker types a `from` chain through declared return types; an element or narrowed type is stated here.
 */

type Local = NonNullable<FunctionInfo["localTypes"]>[number];

/**
 * One entry per name; a name declared again with a different type or key
 * (`let r = PgRepo()` in one branch, `let r = MemRepo()` in another) is
 * dropped — which declaration a call sees is a scoping question a line scan
 * cannot answer.
 */
export function uniqueLocals(entries: NonNullable<FunctionInfo["localTypes"]>): NonNullable<FunctionInfo["localTypes"]> {
  type Entry = NonNullable<FunctionInfo["localTypes"]>[number];
  const byName = new Map<string, Entry | null>();
  for (const e of entries) {
    const prev = byName.get(e.name);
    if (prev === undefined) byName.set(e.name, e);
    else if (prev && (prev.type !== e.type || prev.qualifier !== e.qualifier || prev.from !== e.from || prev.fromIndex !== e.fromIndex || prev.aliasOf !== e.aliasOf || prev.element !== e.element)) byName.set(e.name, null);
    else if (prev) byName.set(e.name, mergedScope(prev, e));
  }
  return [...byName.values()].filter((e): e is Entry => e !== null);
}

/** One entry for a name bound twice alike: visible wherever either binding was; unscoped as soon as one is. */
function mergedScope(a: Local, b: Local): Local {
  const { line: _l, endLine: _e, ...rest } = a;
  if (a.line === undefined || b.line === undefined) return rest;
  const line = Math.min(a.line, b.line);
  return a.endLine === undefined || b.endLine === undefined ? { ...rest, line } : { ...rest, line, endLine: Math.max(a.endLine, b.endLine) };
}

/**
 * Where a binding sits in a body: its line and the line closing the block it is visible in. `next` is the block a
 * statement opens (`if let c = club {`, `for p in squad {`), `enclosing` the one around it (`let`, `guard let`),
 * `case` the body of the `case` label the position sits in (up to the next `case`/`default` at the same depth or the
 * switch's closing brace).
 * The block of a body past 200 000 characters is not read: no scope is stated.
 */
export type Scoper = (pos: number, kind: "next" | "enclosing" | "case") => { line?: number; endLine?: number };

export function blockScoper(code: string, firstLine: number): Scoper {
  if (code.length > 200_000) return () => ({});
  const clean = code.replace(/\/\/[^\n]*/g, (m) => " ".repeat(m.length));
  const starts = lineStarts(clean);
  const lineAt = (pos: number): number => firstLine - 1 + lineOfOffset(starts, pos);
  /** The line closing the block opened at each `{` asked for so far, or -1 when it never closes. */
  const closeLines = new Map<number, number>();
  const closeLineOf = (open: number): number => {
    let close = closeLines.get(open);
    if (close !== undefined) return close;
    close = -1;
    let depth = 0;
    for (let i = open; i < clean.length; i++) {
      if (clean[i] === "{") depth++;
      else if (clean[i] === "}" && --depth === 0) {
        close = lineAt(i);
        break;
      }
    }
    closeLines.set(open, close);
    return close;
  };
  /** A `case`/`default` word opens a label only at a statement start; `if case`, `guard case`, `while case`, `for case` do not. */
  const isLabelStart = (i: number): boolean => /(?:^|;)\s*(?:@unknown\s+)?$/.test(clean.slice(clean.lastIndexOf("\n", i - 1) + 1, i));
  /** The last line of the case body whose label holds `pos`; none when the label's colon is not found. */
  const caseBodyEnd = (pos: number): { endLine?: number } => {
    let depth = 0;
    let i = pos;
    for (; i < clean.length; i++) {
      const c = clean[i];
      if (c === "(" || c === "[") depth++;
      else if (c === ")" || c === "]") depth--;
      else if (c === ":" && depth <= 0) break;
      else if (c === "{" || c === "}") return {};
    }
    depth = 0;
    for (i++; i < clean.length; i++) {
      const c = clean[i];
      if (c === "{") depth++;
      else if (c === "}") {
        if (depth === 0) return { endLine: lineAt(i) };
        depth--;
      } else if (depth === 0 && (c === "c" || c === "d") && !/[\w$.]/.test(clean[i - 1] ?? " ") && /^(?:case|default)\b/.test(clean.slice(i, i + 8)) && isLabelStart(i)) return { endLine: Math.max(lineAt(pos), lineAt(i) - 1) };
    }
    return {};
  };
  return (pos, kind) => {
    let open = -1;
    if (kind === "case") return { line: lineAt(pos), ...caseBodyEnd(pos) };
    if (kind === "next") {
      let depth = 0;
      for (let i = pos; i < clean.length; i++) {
        const c = clean[i];
        if (c === "(" || c === "[") depth++;
        else if (c === ")" || c === "]") depth--;
        else if (c === "{" && depth <= 0) {
          open = i;
          break;
        }
      }
    } else {
      let depth = 0;
      for (let i = pos - 1; i >= 0; i--) {
        const c = clean[i];
        if (c === "}") depth++;
        else if (c === "{") {
          if (depth === 0) {
            open = i;
            break;
          }
          depth--;
        }
      }
    }
    const line = lineAt(pos);
    const endLine = open < 0 ? -1 : closeLineOf(open);
    return endLine < 0 ? { line } : { line, endLine };
  };
}

const codeOf = (line: string): string => {
  const code = blankStringLiterals(line);
  const comment = code.indexOf("//");
  return comment < 0 ? code : code.slice(0, comment);
};

/** Index just past the bracket closing the one at `open` (`(` or `<`), or -1. */
function closeOf(code: string, open: number): number {
  const [o, c] = code[open] === "<" ? ["<", ">"] : ["(", ")"];
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    if (code[i] === "-" && code[i + 1] === ">") {
      i++;
      continue;
    }
    if (code[i] === o) depth++;
    else if (code[i] === c && --depth === 0) return i + 1;
  }
  return -1;
}

/**
 * The declared return type of the function whose name starts at `nameColumn` on `line`:
 * `func engine() -> Engine`, `func clubs() async throws -> [Club] {`. Null for no arrow, `Void`, `()`, or a
 * parameter list that wraps onto the next line.
 */
export function parseSwiftReturnType(line: string, nameColumn?: number): string | null {
  const head = codeOf(nameColumn !== undefined && nameColumn >= 0 ? line.slice(nameColumn) : line);
  // A computed or observed property (`var title: String {`): the function made for it returns its declared type.
  const accessor = /^[A-Za-z_]\w*`?\s*:\s*([^={]+?)\s*(?:=[^{]*)?\{/.exec(head);
  if (accessor) {
    const t = accessor[1]!.replace(/^(?:some|any)\s+/, "").trim();
    return !t || t === "Void" || t === "()" ? null : t;
  }
  // A closure handed to what a property is given (`var board = Board { () -> Kit in`) says nothing of the property.
  if (/^\w+`?\s*=(?!\s*\{)/.test(head)) return null;
  let i = head.search(/[<(]/);
  if (i < 0) return null;
  if (head[i] === "<") {
    i = closeOf(head, i);
    if (i < 0) return null;
    while (head[i] === " ") i++;
  }
  if (head[i] !== "(" || /^[\w]+\s*:/.test(head)) return null;
  const close = closeOf(head, i);
  if (close < 0) return null;
  const m = /^\s*(?:async\s+)?(?:(?:re)?throws(?:\s*\([^)]*\))?\s*)?(?:async\s+)?->\s*([^{]+?)\s*(?:\bwhere\b.*|\{.*)?$/.exec(head.slice(close));
  if (!m) return null;
  // A closure's head ends at its `in`: `let board = { () -> Board in`.
  const type = m[1]!.replace(/^(?:some|any)\s+/, "").replace(/\sin(?:\s.*)?$/, "").trim();
  return !type || type === "Void" || type === "()" ? null : type;
}

/**
 * A local's initializer that is one call chain — `car.engine()`, `try await self.repo.find(id)`, `League.load()`
 * — as the `from` the linker types it by (`car.engine()`; `self.` and optional chaining dropped); null for
 * anything else (a literal, an operator, a closure, a construction, a bare function). With `bare`, one call is read
 * too (`makeBoard()`; `self.board(for: c)` kept as `self.board()`: a member, never a local of the name), never a
 * capitalized one (`XCTUnwrap(x)`, a construction).
 */
export function callFrom(rhs: string, bare = false): { from: string; awaited?: boolean } | null {
  let text = codeOf(rhs).trim();
  const awaited = /\bawait\s/.test(text.match(/^(?:try[?!]?\s+)?(?:await\s+)?/)![0]);
  text = text.replace(/^(?:try[?!]?\s+)?(?:await\s+)?(?:try[?!]?\s+)?/, "");
  const onSelf = /^self\s*\./.exec(text);
  if (onSelf) text = text.slice(onSelf[0].length);
  // A path of hops, each `name` or `name(…)`, joined by `.` (optional chaining dropped): `car.engine().cylinders()`.
  const head = /^[A-Za-z_]\w*/.exec(text);
  if (!head) return null;
  const names = [head[0]];
  let chain = head[0];
  let at = head[0].length;
  let lastCall = false;
  let calls = 0;
  for (;;) {
    while (text[at] === " ") at++;
    if (text[at] === "(") {
      const close = closeOf(text, at);
      if (close < 0) return null;
      chain += "()";
      at = close;
      lastCall = true;
      calls++;
    } else lastCall = false;
    const tail = /^\s*[?!]?\s*(?:\.\s*([A-Za-z_]\w*))/.exec(text.slice(at));
    if (!tail) break;
    // A name before a hop is a member; the hop after a call-less head still extends the path.
    names.push(tail[1]!);
    chain += `.${tail[1]!}`;
    at += tail[0].length;
  }
  // A trailing `!`/`?` unwraps the result; anything else (an operator, a closure) is another expression.
  if (!lastCall || !/^\s*[?!]?\s*$/.test(text.slice(at))) return null;
  if (!bare && names.length < 2) return null;
  // A capitalized hop is a construction or a nested type, never a method; `init` is a construction.
  if (names.slice(1).some((n) => /^[A-Z]/.test(n) || n === "init")) return null;
  if (calls === 0) return null;
  if (names.length === 1 && /^[A-Z]/.test(names[0]!)) return null;
  return { from: names.length === 1 && onSelf ? `self.${chain}` : chain, ...(awaited ? { awaited: true } : {}) };
}

export { elementType } from "./collection-types.js";

/** The type an optional declares (`Club?`, `Optional<Club>`), or the type itself when it is plainly one name. */
function plainType(type: string | null | undefined): string | null {
  const m = /^\s*(?:Optional\s*<\s*([A-Z][\w.]*)\s*>|([A-Z][\w.]*))\s*[?!]?\s*$/.exec(type ?? "");
  return m?.[1] ?? m?.[2] ?? null;
}

/** Calls on a collection that hand each element to their closure; those that keep the collection's element type. */
export const ELEMENT_CALLBACKS = "forEach|map|compactMap|filter|first|last|contains|allSatisfy|firstIndex|lastIndex|drop|prefix|min|max|sorted|sort|removeAll|reduce|flatMap";
export const KEEPS_ELEMENTS: ReadonlySet<string> = new Set(["filter", "sorted", "reversed", "dropFirst", "dropLast", "prefix", "suffix", "shuffled", "lazy", "drop"]);
/** A body with none of those calls has no element closure. */
const CALLBACK_GATE = new RegExp(String.raw`\.\s*(?:${ELEMENT_CALLBACKS})\b`);

/** The head of a closure that writes its parameters in parentheses, up to its `in`: the list (1), which holds no nested parenthesis. */
const TYPED_CLOSURE = /\{[ \t\n]*(?:\[[^\][{}]*\][ \t\n]*)?\(([^(){}]*)\)[ \t]*(?:async[ \t]+)?(?:throws[ \t]+)?(?:->[^\n{}]*?[ \t])?in\b/g;

interface Known {
  /** Names whose declared type is stated: parameters and typed locals. */
  types: Map<string, string>;
  /** `code`'s block scoper, where the line it starts on is known: each narrowing and loop variable then states its line and block. */
  scoper?: Scoper | null;
}

/**
 * The locals a Swift body's bindings state: loop and closure variables over a typed collection, and names
 * narrowed by `if let x = y`, `guard let`, `as? T`, `case let c as T` and `case let .some(c) = y`.
 */
export function swiftFlowLocals(code: string, known: Known): Local[] {
  const out: Local[] = [];
  const { scoper } = known;
  const scope = (pos: number | undefined, kind: "next" | "enclosing" | "case"): Partial<Local> => (scoper && pos !== undefined ? scoper(pos, kind) : {});
  const typeOfExpr = (expr: string): string | null => {
    const e = expr.trim();
    const cast = /\bas[?!]\s*([A-Z][\w.]*)\s*$/.exec(e);
    if (cast) return cast[1]!;
    const bare = /^(?:self\s*\.\s*)?([a-z_]\w*)\s*[?!]?$/.exec(e);
    return bare ? plainType(known.types.get(bare[1]!)) : null;
  };
  // `if let a = x, let b = y`, `guard let a = x else`, `while let a = x`.
  for (const stmt of code.matchAll(/\b(?:if|guard|while)\b([^{]*)/g)) {
    const clause = stmt[1]!.replace(/\belse\s*$/, "");
    const at = scope(stmt.index, stmt[0].startsWith("guard") ? "enclosing" : "next");
    for (const m of clause.matchAll(/\b(?:let|var)\s+([a-z_]\w*)\s*=\s*((?:[^,(]|\([^)]*\))+)/g)) {
      const type = typeOfExpr(m[2]!);
      if (type) out.push({ name: m[1]!, type, ...at });
    }
    // `if case let .some(c) = maybeClub`, `if case .some(let c) = maybeClub`.
    for (const m of clause.matchAll(/\bcase\s+(?:let\s+)?\.some\s*\(\s*(?:let\s+)?([a-z_]\w*)\s*\)\s*=\s*([^,]+)/g)) {
      const type = typeOfExpr(m[2]!);
      if (type) out.push({ name: m[1]!, type, ...at });
    }
  }
  // `case let c as Club:`, `case .a(let c as Club)`: the pattern states the type.
  // A binding in a `switch` label is visible in its case body only.
  for (const m of code.matchAll(/\b(?:let|var)\s+([a-z_]\w*)\s+as\s+([A-Z][\w.]*)/g)) {
    const before = code.slice(code.lastIndexOf("\n", m.index) + 1, m.index);
    const label = /^\s*(?:@unknown\s+)?case\b[^:]*$/.exec(before);
    out.push({ name: m[1]!, type: m[2]!, ...(label ? scope(m.index - before.length + before.indexOf("case"), "case") : {}) });
  }
  // `eachClub { (club: Club, _) in … }`: a closure's parameter states its type, over the closure's lines.
  for (const m of code.matchAll(TYPED_CLOSURE)) {
    for (const entry of splitTypeArgs(m[1]!)) {
      const p = /^\s*(?:_\s+)?([a-z_]\w*)\s*:\s*(.+)$/s.exec(entry);
      const type = plainType(p?.[2]);
      if (type) out.push({ name: p![1]!, type, ...scope(m.index, "next") });
    }
  }
  // `for p in squad.list()`, `for p in self.repo.players()`: the element of the collection the call is declared to return.
  for (const f of code.matchAll(/\bfor\s+(?:case\s+)?(?:let\s+)?([a-z_]\w*)\s+in\s+([^{\n]+?)\s*(?:\{|$|\bwhere\b)/gm)) {
    const call = callFrom(f[2]!, true);
    if (call) out.push({ name: f[1]!, type: "", ...call, element: true as const, ...scope(f.index, "next") });
  }
  // `for c in clubs`, `for (i, c) in clubs.enumerated()`, `for c in clubs.filter { … }`.
  // Each collection has patterns of its own: a body with no loop or no callback at all is not read for them.
  const loops = /\bfor\s/.test(code);
  const enumerated = loops && code.includes(".enumerated()");
  const handed = CALLBACK_GATE.test(code);
  for (const [name, element] of loops || handed ? elementsOf(known) : []) {
    const base = String.raw`(?<![\w$.])(?:self\s*\.\s*)?${name}\b`;
    const chain = String.raw`${base}(?:\s*[?!]?\.\s*(?:${[...KEEPS_ELEMENTS].join("|")}|reversed)\b(?:\s*\([^()]*\))?)*`;
    if (loops) for (const f of code.matchAll(new RegExp(String.raw`\bfor\s+(?:case\s+)?(?:let\s+)?([a-z_]\w*)\s+in\s+${chain}\s*(?:\{|$|where\b)`, "g"))) out.push({ name: f[1]!, type: element, ...scope(f.index, "next") });
    if (enumerated) for (const f of code.matchAll(new RegExp(String.raw`\bfor\s+\(\s*[a-z_]\w*\s*,\s*([a-z_]\w*)\s*\)\s+in\s+${chain}\.enumerated\(\)`, "g"))) out.push({ name: f[1]!, type: element, ...scope(f.index, "next") });
    if (!handed) continue;
    // `clubs.forEach { c in … }`, `clubs.filter { $0.a }.map { $0.promote() }`.
    const callbacks = new RegExp(String.raw`${chain}(?:\s*[?!]?\.\s*(${ELEMENT_CALLBACKS})\b)\s*(?:\([^()]*\))?\s*\{\s*(?:\[[^\]]*\]\s*)?(?:\(?\s*([a-z_]\w*)\s*(?:,\s*([a-z_]\w*))?\s*(?::\s*[\w.?]+)?\s*\)?\s+in\b)?`, "g");
    for (const c of code.matchAll(callbacks)) {
      const method = c[1]!;
      // `reduce`/`sorted(by:)` hand two arguments; `reduce` leads with its accumulator.
      if (method === "reduce") {
        if (c[3]) out.push({ name: c[3], type: element });
        else if (!c[2]) out.push({ name: "$1", type: element });
        continue;
      }
      if (c[2]) {
        out.push({ name: c[2], type: element });
        if (c[3] && (method === "sorted" || method === "sort")) out.push({ name: c[3], type: element });
      } else {
        out.push({ name: "$0", type: element });
        if (method === "sorted" || method === "sort") out.push({ name: "$1", type: element });
      }
    }
  }
  return out;
}

function elementsOf(known: Known): Map<string, string> {
  const out = new Map<string, string>();
  for (const [name, type] of known.types) {
    const element = elementType(type);
    if (element) out.set(name, element);
  }
  return out;
}

/** A body's own declarations of a stated type, for `swiftFlowLocals`: `let clubs: [Club] = …`. */
export function declaredTypes(code: string, params: ReadonlyArray<{ name: string; type: string | null }> | undefined): Known {
  const types = new Map<string, string>();
  for (const p of params ?? []) if (p.type) types.set(p.name, p.type);
  for (const m of code.matchAll(/\b(?:let|var)\s+([a-z_]\w*)\s*:\s*([^=\n{]+?)\s*(?:=|$|\n)/gm)) types.set(m[1]!, m[2]!.trim());
  return { types };
}

/**
 * A closure's `$0` is typed only when a typed collection hands it its element; any other `$0.m(` goes back to
 * the bare method, as the call scan reads a receiver no name spells.
 */
export function settleAnonymousReceivers(calls: CallInfo[] | undefined, locals: readonly Local[]): void {
  if (!calls) return;
  const typed = new Set(locals.filter((l) => l.name.startsWith("$")).map((l) => l.name));
  for (const call of calls) {
    const m = /^(\$\d+)\.(.+)$/.exec(call.name);
    if (!m || typed.has(m[1]!)) continue;
    call.name = m[2]!;
    if (!call.name.includes(".")) call.receiverCut = true;
  }
}

/**
 * The loops, narrowings and closures of a method over the typed members of its own class (`for p in self.players`,
 * `if let c = captain`): `swiftFlowLocals` with the class's properties as the declared names — those the method
 * does not declare again — merged into the method's own locals.
 */
export function addMemberFlowLocals(lines: readonly string[], properties: ReadonlyArray<{ name: string; type: string | null }>, method: FunctionInfo): void {
  if (method.endLine < method.line || !properties.some((p) => p.type && elementOrPlain(p.type))) return;
  const code = lines.slice(method.line - 1, method.endLine).map(codeOf).join("\n");
  const declared = new Set<string>(method.params.map((p) => p.name));
  for (const m of code.matchAll(/\b(?:let|var)\s+([a-z_]\w*)/g)) declared.add(m[1]!);
  for (const m of code.matchAll(/\bfor\s+(?:case\s+)?(?:let\s+)?([a-z_]\w*)\b/g)) declared.add(m[1]!);
  const types = new Map<string, string>();
  for (const p of properties) if (p.type && !declared.has(p.name)) types.set(p.name, p.type);
  if (types.size === 0) return;
  const found = swiftFlowLocals(code, { types, scoper: blockScoper(code, method.line) }).filter((l) => !(method.localTypes ?? []).some((e) => e.name === l.name && e.type === l.type && e.from === l.from && e.line === l.line));
  if (found.length === 0) return;
  method.localTypes = uniqueLocals([...(method.localTypes ?? []), ...found]);
}

const elementOrPlain = (type: string): boolean => elementType(type) !== null || plainType(type) !== null;
