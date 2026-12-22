import type { CallInfo, FileAnalysis, FunctionInfo } from "../../../types/analysis.js";
import { closeOf } from "../shared/code-lines.js";
import { escapeRegex } from "../shared/path-utils.js";

/**
 * A parameterless `def` (`def total: Int`, `def name = "x"`) is called without parentheses — `club.total`, a bare
 * `total` inside the class — which the call scan, reading only an argument list, cannot tell from a field read. This
 * marks each such def the file declares (`FunctionInfo.getter`) and records the reads that may run one as
 * `CallInfo.read: "getter"`: the linker keeps one only where it resolves, through the receiver's declared type or the
 * enclosing class and its bases, to a function marked as a getter. A `val`, a field, a parameter or a def that takes
 * a parameter list is a value, so it draws no edge. Read off the text, so both front ends state the same shapes
 * (run from `extractValueFlow`). Reads recognised: `club.total`, a bare `total` in the class or its subclass,
 * `this.total` and `${club.total}` in an interpolated string. A receiver-chain hop through such a def takes its declared
 * return type (`getterResult`), so `repo.find(1).rival.total` links.
 */
export function addScalaGetterReads(lines: readonly string[], analysis: FileAnalysis): void {
  const code = codeView(lines);
  const owned: Array<{ fn: FunctionInfo; fields: ReadonlySet<string> }> = [];
  const none: ReadonlySet<string> = new Set();
  for (const fn of analysis.functions) owned.push({ fn, fields: none });
  for (const cls of analysis.classes) {
    const fields = new Set(cls.properties.map((p) => p.name));
    for (const m of cls.methods) owned.push({ fn: m, fields });
  }
  for (const { fn } of owned) if (fn.line > 0 && isParameterless(code.lines[fn.line - 1] ?? "", fn.name)) fn.getter = true;
  const starts = lineStarts(code);
  const instances = anonymousInstances(code, starts);
  if (instances.length > 0) scopeInstanceMembers(analysis, code, starts, instances);
  const valued = instances.filter((x) => x.values.size > 0);
  const boundAround = bindersAround(code, starts, owned.map((o) => o.fn));
  for (const { fn, fields: classFields } of owned) {
    const fields = valued.length > 0 ? withInstanceFields(code, starts, valued, fn, classFields) : classFields;
    if (fn.name === "<setup>" || fn.line < 1 || fn.synthetic) continue;
    const slice = code.lines.slice(fn.line - 1, fn.endLine).join("\n");
    const start = bodyStart(slice, fn.name);
    if (start < 0) continue;
    const text = slice.slice(start);
    const own = new Set([...declaredNames(text), ...fn.params.map((p) => p.name)]);
    const have = new Set(fn.calls.map((c) => c.name));
    const found: Array<{ name: string; at: number }> = [];
    for (const m of text.matchAll(PATH_READ)) {
      const at = m.index!;
      const names = m[1]!.split(/\s*\.\s*/);
      if (!isRead(text, at + m[0].length, text.slice(0, at))) continue;
      const [head, ...members] = names;
      if (KEYWORDS.has(head!) && head !== "this") continue;
      if (head === "this" && fields.has(members[0]!)) continue;
      // `io.map { … }`, `club.rival.filter { … }`: the last member is handed a block, so it is called (a call the reader names
      // itself, or holds back as noise and restores once the receiver is typed), never a second row of that site read as a
      // getter; the members before it are still read.
      const called = /^[ \t]*\{/.test(text.slice(at + m[0].length, at + m[0].length + 20)) && !/\b(?:extends|with|new)\s+$/.test(text.slice(0, at));
      // Every prefix is a read: `club.league.total` reads `club.league`, then `.total` off its result.
      for (let n = 2; n <= names.length - (called ? 1 : 0); n++) found.push({ name: names.slice(0, n).join("."), at });
    }
    for (const m of text.matchAll(CHAIN_READ)) {
      const at = m.index!;
      if (!isRead(text, at + m[0].length, text.slice(0, at))) continue;
      if (isInfixOperand(text, at + m[0].length)) continue;
      const head = m[1]!;
      if (KEYWORDS.has(head) && head !== "this") continue;
      const steps = [...m[2]!.matchAll(CHAIN_STEP)].map((s) => ({ name: s[1]!, called: s[2] !== undefined }));
      if (!steps.some((s) => s.called)) continue;
      // Every member read along the way (`repo.find().rival`, then `.total` off it): a prefix ending in a call is the call scan's.
      for (let n = 1; n <= steps.length; n++) {
        if (steps[n - 1]!.called) continue;
        found.push({ name: `${head}${steps.slice(0, n).map((s) => `.${s.name}${s.called ? "()" : ""}`).join("")}`, at });
      }
    }
    for (const m of text.matchAll(BARE_READ)) {
      const name = m[1]!;
      if (KEYWORDS.has(name) || own.has(name) || fields.has(name) || boundAround(fn, name)) continue;
      const before = text.slice(0, m.index!);
      if (!isRead(text, m.index! + name.length, before)) continue;
      // `xs map f`, `repo.find(1) foreach g`: an infix call, the name sits between two operands.
      if (/[\w)\]}]\s+$/.test(before) && !/\b(?:return|yield|if|else|case|match|throw|new|then|do|with|extends|in|val|var|def)\s+$/.test(before) && isInfixOperand(text, m.index! + name.length)) continue;
      found.push({ name, at: m.index! });
    }
    for (const { name, at } of found.sort((a, b) => a.at - b.at)) {
      if (have.has(name)) continue;
      have.add(name);
      const lead = slice.slice(0, start + at);
      const line = fn.line + lead.split("\n").length - 1;
      const column = start + at - (lead.lastIndexOf("\n") + 1);
      const call: CallInfo = { name, kind: "internal", target: null, line, column, read: "getter" };
      fn.calls.push(call);
    }
  }
}

/**
 * Whether a function written around `fn` binds `name` where `fn` stands, as a parameter, a value, a lambda's parameter, a
 * pattern or a generator (`.map(squad => new Bench { def size = squad.count })`): inside `fn` the bare name is that value,
 * no getter of the class. A binder whose scope closed above `fn` (`rows.map(name => name.trim)`) binds nothing there.
 * Each enclosing function's binders are read once, and each one's scope once.
 */
function bindersAround(code: CodeView, starts: readonly number[], fns: readonly FunctionInfo[]): (fn: FunctionInfo, name: string) => boolean {
  const around = new Map<FunctionInfo, FunctionInfo>();
  const open: FunctionInfo[] = [];
  for (const fn of fns.filter((f) => f.line > 0 && f.name !== "<setup>" && !f.synthetic).sort((a, b) => a.line - b.line || b.endLine - a.endLine)) {
    while (open.length > 0 && open[open.length - 1]!.endLine < fn.endLine) open.pop();
    const outer = open[open.length - 1];
    if (outer && outer.line < fn.line) around.set(fn, outer);
    open.push(fn);
  }
  let text: string | undefined;
  const binders = new Map<FunctionInfo, Map<string, Binder[]>>();
  const bindersOf = (fn: FunctionInfo): Map<string, Binder[]> => {
    let byName = binders.get(fn);
    if (byName) return byName;
    binders.set(fn, (byName = new Map()));
    for (let line = fn.line; line <= Math.min(fn.endLine, code.lines.length); line++) {
      for (const m of code.lines[line - 1]!.matchAll(BINDING_MARK)) {
        const at = starts[line - 1]! + m.index!;
        const kind = m[1] ? "value" : m[0] === "<-" ? "generator" : "lambda";
        for (const name of m[1] ? [m[1]] : boundNames(code.lines[line - 1]!.slice(Math.max(0, m.index! - MAX_PATTERN), m.index!))) {
          const same = byName.get(name);
          if (same) same.push({ at, kind });
          else byName.set(name, [{ at, kind }]);
        }
      }
    }
    return byName;
  };
  return (fn, name) => {
    const at = starts[fn.line - 1]!;
    for (let outer = around.get(fn); outer; outer = around.get(outer)) {
      if (outer.params.some((p) => p.name === name)) return true;
      for (const binder of bindersOf(outer).get(name) ?? []) {
        if (binder.at >= at) break;
        const limit = starts[outer.endLine] ?? Infinity;
        if ((binder.end ??= scopeEnd((text ??= code.lines.join("\n")), binder, limit)) > at) return true;
      }
    }
    return false;
  };
}

/** One place a name is bound: the offset of its `val`, `=>` or `<-`, and where its scope ends once asked for. */
interface Binder {
  at: number;
  kind: "value" | "lambda" | "generator";
  end?: number;
}

/** What binds names on a line: `val squad`, `… =>`, `… <-`. */
const BINDING_MARK = /\b(?:val|var)\s+([A-Za-z_]\w*)|=>|<-/g;

/** How far before its arrow a pattern or a parameter list is read (characters). */
const MAX_PATTERN = 300;

/** The names the pattern or the parameters ending `before` an arrow bind: `squad`, `(a, b: Int)`, `case Some(squad) if …`. */
function boundNames(before: string): string[] {
  const clause = before.lastIndexOf("case ");
  const list = /\(([^()]*)\)\s*$/.exec(before);
  const written = clause >= 0 && !before.includes("=>", clause) ? before.slice(clause + 5).split(/\sif\s/, 1)[0]!
    : list ? list[1]!
    : /[A-Za-z_]\w*\s*$/.exec(before)?.[0] ?? "";
  return [...written.matchAll(/(?<![\w$.])([a-z_]\w*)(?![\w$.(])/g)].map((m) => m[1]!);
}

/**
 * The offset a binder's scope ends at, at most `limit`: a value's and a block's or argument's lambda with the bracket around
 * it, a `case` clause's with the next clause, a generator's with the body of its comprehension.
 */
function scopeEnd(text: string, binder: Binder, limit: number): number {
  if (binder.kind !== "generator") return closingFrom(text, binder.at, limit, binder.kind === "lambda");
  // Past the generators' own bracket, `yield`, then the body: one expression.
  let k = closingFrom(text, binder.at, limit, false) + 1;
  while (k < limit && /\s/.test(text[k] ?? "x")) k++;
  if (text.startsWith("yield", k)) k += 5;
  while (k < limit && /\s/.test(text[k] ?? "x")) k++;
  let depth = 0;
  for (; k < limit && k < text.length; k++) {
    const c = text[k]!;
    if (c === "{" || c === "(" || c === "[") depth++;
    else if (c === "}" || c === ")" || c === "]") {
      if (--depth < 0) return k;
    } else if (c === "\n" && depth === 0 && !/^\s*\./.test(text.slice(k, k + 200))) return k;
  }
  return Math.min(k, limit);
}

/** The offset of the bracket closing around `at`, or with `clauses` of the next `case` beside it, at most `limit`. */
function closingFrom(text: string, at: number, limit: number, clauses: boolean): number {
  let depth = 0;
  for (let k = at; k < limit && k < text.length; k++) {
    const c = text[k]!;
    if (c === "{" || c === "(" || c === "[") depth++;
    else if (c === "}" || c === ")" || c === "]") {
      if (--depth < 0) return k;
    } else if (clauses && depth === 0 && c === "c" && text.startsWith("case ", k) && /\s/.test(text[k - 1] ?? "")) return k;
  }
  return Math.min(limit, text.length);
}

/**
 * An anonymous instance's body (`new Referee[Int] { … }`): offsets of its `{` and past its `}` in the joined code, the
 * values it declares and the `def`s that start one of its own members (at its top level), by 0-based line and name.
 */
interface AnonymousInstance {
  open: number;
  close: number;
  values: ReadonlySet<string>;
  defs: ReadonlyArray<{ line: number; name: string }>;
}

/** `new Name`, a type path, with type arguments, constructor arguments and `with` mixins to follow before the body's `{`. */
const NEW_TYPE = /(?<![\w$.])new\s+[A-Z][\w.]*/g;

/**
 * The anonymous instances of the file and the `val`/`var`/`object` members each declares in its own body (at its top
 * level, not inside a member): inside the instance a bare name it declares is that member, so a value of it is no getter
 * of the class around it.
 */
function anonymousInstances(code: CodeView, starts: readonly number[]): AnonymousInstance[] {
  const text = code.lines.join("\n");
  if (!text.includes("new ")) return [];
  const out: AnonymousInstance[] = [];
  for (const m of text.matchAll(NEW_TYPE)) {
    const open = bodyOpen(text, m.index! + m[0].length);
    const close = open < 0 ? -1 : closeOf(text, open);
    if (close < 0) continue;
    const values = new Set<string>();
    const defs: Array<{ line: number; name: string }> = [];
    let line = lineOf(starts, open);
    let depth = 0;
    let lineStart = true;
    for (let k = open + 1; k < close - 1; k++) {
      const c = text[k]!;
      if (c === "{" || c === "(" || c === "[") depth++;
      else if (c === "}" || c === ")" || c === "]") depth--;
      if (c === "\n") {
        lineStart = true;
        line++;
      } else if (lineStart && c !== " " && c !== "\t") {
        lineStart = false;
        if (depth === 0) {
          const head = text.slice(k, k + 200);
          const d = MEMBER_VALUE.exec(head);
          if (d) values.add(d[1]!);
          else {
            const f = MEMBER_DEF.exec(head);
            if (f) defs.push({ line, name: f[1]! });
          }
        }
      }
    }
    if (values.size > 0 || defs.length > 0) out.push({ open, close, values, defs });
  }
  return out;
}

/** A member value at the start of a line: `val deputy = …`, `private lazy val cache: Cache = …`, `object Codec`. */
const MEMBER_VALUE = /^(?:(?:private|protected)(?:\[[^\]\n]*\])?[ \t]+|(?:override|final|lazy|implicit)[ \t]+)*(?:val|var|object)[ \t]+([A-Za-z_]\w*)/;

/** A member `def` at the start of a line, and its name: `def convert(…)`, `override def close(): Unit`, `@inline def open`. */
const MEMBER_DEF = /^(?:(?:private|protected)(?:\[[^\]\n]*\])?[ \t]+|(?:override|final|implicit|abstract|inline)[ \t]+|@[A-Za-z_][\w.]*(?:\([^()\n]*\))?[ \t]+)*def[ \t]+([A-Za-z_]\w*)/;

/**
 * States `FunctionInfo.localTo` on each method whose `def` starts a top-level member of an anonymous instance (the
 * innermost holding it): a bare call reaches it only from inside that instance's body, never from the rest of the method
 * building the instance. A `def` nested in a member is that member's local, which its own span places. A method is
 * matched by line and name, and only where every `def` of that name on its line is such a member: in
 * `def ticket(): Gate = new Gate { def close() … }` the `ticket` before the `{` is no member of its own instance.
 */
function scopeInstanceMembers(analysis: FileAnalysis, code: CodeView, starts: readonly number[], instances: readonly AnonymousInstance[]): void {
  const byDef = new Map<string, { inner: AnonymousInstance; count: number }>();
  for (const x of instances) {
    for (const { line, name } of x.defs) {
      const key = `${line}\u0000${name}`;
      const seen = byDef.get(key);
      if (!seen) byDef.set(key, { inner: x, count: 1 });
      else {
        seen.count++;
        if (seen.inner.open < x.open) seen.inner = x;
      }
    }
  }
  for (const cls of analysis.classes) {
    for (const fn of cls.methods) {
      const member = byDef.get(`${fn.line - 1}\u0000${fn.name}`);
      if (!member) continue;
      const named = new RegExp(`\\bdef[ \\t]+${escapeRegex(fn.name)}(?![\\w$])`, "g");
      if ((code.lines[fn.line - 1] ?? "").match(named)?.length !== member.count) continue;
      const inner = member.inner;
      const line = lineOf(starts, inner.open);
      const endLine = lineOf(starts, inner.close - 1);
      fn.localTo = { line: line + 1, endLine: endLine + 1, column: inner.open - starts[line]!, endColumn: inner.close - starts[endLine]! };
    }
  }
}

/** The 0-based line holding offset `at` of the joined code (`starts`: each line's first offset). */
function lineOf(starts: readonly number[], at: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid]! <= at) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/**
 * Where the body of the instance whose type name ends at `from` opens: past type arguments, constructor arguments and
 * `with` mixins, the `{` that follows on the same statement; -1 when none does (`new Club(1)` builds no anonymous class).
 */
function bodyOpen(text: string, from: number): number {
  let k = from;
  for (;;) {
    while (text[k] === " " || text[k] === "\t") k++;
    const c = text[k];
    if (c === "[" || c === "(") {
      const end = closeOf(text, k);
      if (end < 0) return -1;
      k = end;
      continue;
    }
    if (c === "{") return k;
    const mixin = /^with\s+[A-Z][\w.]*/.exec(text.slice(k, k + 200));
    if (!mixin) return -1;
    k += mixin[0].length;
  }
}

/** `fields` and the values of every anonymous instance whose body holds the `def` of `fn`. */
function withInstanceFields(code: CodeView, starts: readonly number[], instances: readonly AnonymousInstance[], fn: FunctionInfo, fields: ReadonlySet<string>): ReadonlySet<string> {
  const line = code.lines[fn.line - 1];
  if (fn.line < 1 || line === undefined) return fields;
  const col = line.search(new RegExp(String.raw`(?<![\w$])def\s+${escapeRegex(fn.name)}(?![\w$])`));
  if (col < 0) return fields;
  const at = starts[fn.line - 1]! + col;
  const holding = instances.filter((x) => x.open < at && at < x.close);
  if (holding.length === 0) return fields;
  return new Set([...fields, ...holding.flatMap((x) => [...x.values])]);
}

/** The offset each line starts at in the joined code. */
function lineStarts(code: CodeView): number[] {
  const out: number[] = [];
  let at = 0;
  for (const line of code.lines) {
    out.push(at);
    at += line.length + 1;
  }
  return out;
}

/** A `def` of this name on the line with no parameter list: `def total: Int`, `def name = …`, `def all[T]: Seq[T]`. */
function isParameterless(line: string, name: string): boolean {
  const m = new RegExp(String.raw`(?<![\w$])def\s+${escapeRegex(name)}\s*(\[[^\]]*\])?\s*([:={(]|$)`).exec(line);
  return !!m && m[2] !== "(";
}

/** `a.b`, `this.a.b`, `Club.name`: a head, then lowercase members, none called, indexed or given type arguments. */
const PATH_READ = /(?<![\w$.@])([A-Za-z_]\w*(?:\s*\.\s*[a-z_]\w*)+)(?![\w$])(?!\s*[(\[])/g;
/**
 * `repo.find(1).total`, `Repo.find(1).rival.total`: a head, steps of which at least one is a call with arguments, the
 * last a member read (not called, indexed or given type arguments). One nested level of arguments is read.
 */
const CALL_ARGS = String.raw`\((?:[^()]|\([^()]*\))*\)`;
const CHAIN_READ = new RegExp(String.raw`(?<![\w$.@])([A-Za-z_]\w*)((?:\s*\.\s*[a-z_]\w*(?:\s*${CALL_ARGS})?)*\s*\.\s*[a-z_]\w*)(?![\w$])(?!\s*[(\[])`, "g");
const CHAIN_STEP = new RegExp(String.raw`\.\s*([a-z_]\w*)(\s*${CALL_ARGS})?`, "g");
/**
 * Whether what follows the member on its line is an argument written without parentheses — a block (`.map { x => … }`),
 * an infix operand (`xs map f`, `.map _`, `.foreach "x"`) — so the member is a method called, not a getter read.
 */
function isInfixOperand(text: string, end: number): boolean {
  const m = /^[ \t]*([{_"'(]|\w+)/.exec(text.slice(end, end + 40));
  if (!m) return false;
  if (m[1] === "(") return true;
  return !/^(?:if|else|match|then|yield|with|extends|do|forSome|catch|finally|and|or)$/.test(m[1]!);
}

/** A lowercase name not after a dot and not called. */
const BARE_READ = /(?<![\w$.@])([a-z_]\w*)(?![\w$])(?!\s*[(\[])/g;

const KEYWORDS: ReadonlySet<string> = new Set([
  "abstract", "case", "catch", "class", "def", "do", "else", "enum", "export", "extends", "extension", "false", "final", "finally", "for", "forSome",
  "given", "if", "implicit", "import", "lazy", "match", "new", "null", "object", "override", "package", "private", "protected", "return", "sealed",
  "super", "then", "this", "throw", "trait", "true", "try", "type", "using", "val", "var", "while", "with", "yield", "_", "end", "derives", "inline",
  "opaque", "transparent", "open", "macro", "scala", "java", "javax", "println", "print", "assert", "require", "sys", "implicitly", "classOf",
]);

/** Where the body begins in `slice` (the def's text): past its parameter lists and result type, after the `=` (or the `{`). */
function bodyStart(slice: string, name: string): number {
  const at = slice.search(new RegExp(String.raw`(?<![\w$])def\s+${escapeRegex(name)}(?![\w$])`));
  if (at < 0) return -1;
  let depth = 0;
  for (let k = slice.indexOf(name, at) + name.length; k < slice.length; k++) {
    const c = slice[k]!;
    if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    else if (depth === 0 && c === "{") return k + 1;
    else if (depth === 0 && c === "=" && slice[k + 1] !== "=" && slice[k + 1] !== ">" && !"=!<>".includes(slice[k - 1] ?? "")) return k + 1;
    else if (depth === 0 && c === ";") return -1;
  }
  return -1;
}

/**
 * Whether the name ending at `end` is read: not an assignment target (`x.m = v`, `m += 1`) nor a named argument
 * (`f(m = 1)`), not part of a pattern's or a declaration's name list.
 */
function isRead(text: string, end: number, before: string): boolean {
  const rest = text.slice(end).trimStart();
  if (/^(?:[-+*\/%&|^]|<<|>>>?)?=(?![=>])/.test(rest)) return false;
  // A declaration's name, a type ascription's, an import's.
  if (/\b(?:val|var|def|lazy val|type|import|package|class|object|trait|case)\s+$/.test(before)) return false;
  if (/\bnew\s+$/.test(before)) return false;
  // A pattern binder or a lambda parameter: `x =>`, `x <-`.
  if (/^(?:=>|<-)/.test(rest)) return false;
  return true;
}

/** Names the body binds: vals, vars, local defs, pattern and lambda binders, generator variables. */
function declaredNames(text: string): Set<string> {
  const out = new Set<string>();
  const add = (list: string | undefined): void => {
    for (const n of (list ?? "").split(",")) {
      const name = /([A-Za-z_]\w*)\s*(?::[^,]*)?$/.exec(n.trim())?.[1];
      if (name) out.add(name);
    }
  };
  for (const m of text.matchAll(/\b(?:val|var|def)\s+([A-Za-z_]\w*)/g)) out.add(m[1]!);
  for (const m of text.matchAll(/\b(?:val|var)\s*\(([^)]*)\)/g)) add(m[1]);
  for (const m of text.matchAll(/\bcase\s+([A-Za-z_]\w*)\s*(?:@|:|=>|if\b)/g)) out.add(m[1]!);
  for (const m of text.matchAll(/\bcase\s+[A-Z][\w.]*\(([^)]*)\)/g)) add(m[1]);
  for (const m of text.matchAll(/\bcase\s+\(([^)]*)\)/g)) add(m[1]);
  for (const m of text.matchAll(/(?<![\w$.])([A-Za-z_]\w*)\s*(?:<-|=>)/g)) out.add(m[1]!);
  for (const m of text.matchAll(/\(([\w\s,:\[\]]*)\)\s*=>/g)) add(m[1]);
  for (const m of text.matchAll(/\(([\w\s,]*)\)\s*<-/g)) add(m[1]);
  return out;
}

interface CodeView {
  lines: string[];
}

/**
 * The file as code: comments and the literal parts of strings blanked (same length), the names an interpolated
 * string reads (`s"$total"`, `s"${club.name}"`) kept.
 */
function codeView(lines: readonly string[]): CodeView {
  const source = lines.join("\n");
  const out = source.split("");
  const n = source.length;
  const blank = (a: number, b: number): void => {
    for (let k = a; k < b && k < n; k++) if (out[k] !== "\n") out[k] = " ";
  };
  let i = 0;
  while (i < n) {
    const c = source[i]!;
    if (c === "/" && source[i + 1] === "/") {
      const e = source.indexOf("\n", i);
      const end = e < 0 ? n : e;
      blank(i, end);
      i = end;
    } else if (c === "/" && source[i + 1] === "*") {
      let depth = 1;
      let k = i + 2;
      while (k < n && depth > 0) {
        if (source[k] === "/" && source[k + 1] === "*") { depth++; k += 2; }
        else if (source[k] === "*" && source[k + 1] === "/") { depth--; k += 2; }
        else k++;
      }
      blank(i, k);
      i = k;
    } else if (c === '"') {
      const triple = source.startsWith('"""', i);
      const interpolated = /[A-Za-z]/.test(source[i - 1] ?? "") && !/[\w$]/.test(source[i - 2] ?? " ");
      const close = triple ? '"""' : '"';
      let k = i + close.length;
      blank(i, k);
      while (k < n) {
        const d = source[k]!;
        if (d === "\\" && !triple && !interpolated) { blank(k, k + 2); k += 2; continue; }
        if (source.startsWith(close, k)) {
          // `"""` closes at the last quote of a run.
          let e = k + close.length;
          while (triple && source[e] === '"') e++;
          blank(k, e);
          k = e;
          break;
        }
        if (!triple && d === "\n") break;
        if (interpolated && d === "$" && source[k + 1] === "{") {
          let depth = 1;
          let e = k + 2;
          for (; e < n && depth > 0; e++) { if (source[e] === "{") depth++; else if (source[e] === "}") depth--; }
          blank(k, k + 2);
          blank(e - 1, e);
          k = e;
          continue;
        }
        if (interpolated && d === "$" && /[A-Za-z_]/.test(source[k + 1] ?? "")) {
          blank(k, k + 1);
          k++;
          while (k < n && /\w/.test(source[k]!)) k++;
          continue;
        }
        blank(k, k + 1);
        k++;
      }
      i = k;
    } else if (c === "'" && /^'(?:\\.[^']*|[^\\'])'/.test(source.slice(i, i + 8))) {
      const e = source.indexOf("'", i + (source[i + 1] === "\\" ? 3 : 2));
      blank(i, e + 1);
      i = e + 1;
    } else i++;
  }
  return { lines: out.join("").split("\n") };
}
