import type { CallInfo, ClassInfo, FileAnalysis, FunctionInfo } from "../../../types/analysis.js";
import { closeOf } from "../shared/code-lines.js";
import { escapeRegex } from "../shared/path-utils.js";
import { bindersAround, captureTypes, type Binders, type CodeView } from "./enclosing-binders.js";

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
  const owned: Array<{ fn: FunctionInfo; fields: ReadonlySet<string>; owner?: ClassInfo }> = [];
  const none: ReadonlySet<string> = new Set();
  for (const fn of analysis.functions) owned.push({ fn, fields: none });
  for (const cls of analysis.classes) {
    const fields = new Set(cls.properties.map((p) => p.name));
    for (const m of cls.methods) owned.push({ fn: m, fields, owner: cls });
  }
  for (const { fn } of owned) if (fn.line > 0 && isParameterless(code.lines[fn.line - 1] ?? "", fn.name)) fn.getter = true;
  const starts = lineStarts(code);
  const instances = anonymousInstances(code, starts);
  if (instances.length > 0) scopeInstanceMembers(analysis, code, starts, instances);
  const valued = instances.filter((x) => x.values.size > 0);
  const around = bindersAround(code, starts, owned.map((o) => o.fn));
  if (instances.length > 0) handOnMembers(analysis, code, around);
  const methodsAt = new Map(analysis.classes.flatMap((c) => c.methods).map((m) => [`${m.line}\u0000${m.name}`, m]));
  for (const { fn, fields: classFields } of owned) {
    const fields = valued.length > 0 ? withInstanceFields(code, starts, valued, fn, classFields) : classFields;
    if (fn.name === "<setup>" || fn.line < 1 || fn.synthetic) continue;
    const slice = withoutHandedMembers(code, fn, methodsAt).join("\n");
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
    const declared = parameterLists(text);
    for (const m of text.matchAll(BARE_READ)) {
      const name = m[1]!;
      if (KEYWORDS.has(name) || own.has(name) || fields.has(name) || around.binding(fn, name)) continue;
      const before = text.slice(0, m.index!);
      if (!isRead(text, m.index! + name.length, before)) continue;
      if (/^[ \t]*:(?!:)/.test(text.slice(m.index! + name.length, m.index! + name.length + 40)) && declared.some(([open, close]) => open < m.index! && m.index! < close)) continue;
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
  for (const { fn, owner } of owned) captureTypes(fn, owner, around, valued.length > 0 ? withInstanceFields(code, starts, valued, fn, none) : none);
}

/**
 * States each member of an anonymous instance (`scopeInstanceMembers`) on the function building it as a name handed on
 * (`handedMember`), where the front end did not: the patterns, which read a file the grammar refuses, see no instance. As
 * the parser does, it leaves out a member whose line cannot tell it from another `def`.
 */
function handOnMembers(analysis: FileAnalysis, code: CodeView, around: Binders): void {
  for (const cls of analysis.classes) {
    for (const fn of cls.methods) {
      const builder = fn.localTo && around.outer(fn);
      if (!builder || builder.name === fn.name || fn.localTo!.line < builder.line) continue;
      if (builder.calls.some((c) => c.passed && c.line === fn.line && c.name === fn.name)) continue;
      const first = /(?<![\w$.])def[ \t]+(\w+)/.exec(code.lines[fn.line - 1]!);
      if (first?.[1] === fn.name) builder.calls.push(handedMember(fn.name, fn.line, first.index + first[0].length - fn.name.length));
    }
  }
}

/**
 * The row of an anonymous instance's member on the function building the instance, which hands it on (`CallInfo.passed`): it
 * runs later, on whoever holds the instance. The name binds the `def` written there (`declaredAt`: the name's own place).
 */
export function handedMember(name: string, line: number, column: number): CallInfo {
  return { name, kind: "internal", target: null, line, column, passed: "argument", declaredAt: { line, column, endLine: line, endColumn: column + name.length } };
}

/**
 * The code lines of `fn`, the members of an anonymous instance it hands on (a call row with `passed` at the member's own
 * line) blanked: what they read is theirs, as what they call is. From the `def` on, but for a `}` starting the last line.
 */
function withoutHandedMembers(code: CodeView, fn: FunctionInfo, methodsAt: ReadonlyMap<string, FunctionInfo>): string[] {
  const out = code.lines.slice(fn.line - 1, fn.endLine);
  for (const c of fn.calls) {
    const member = c.passed && methodsAt.get(`${c.line}\u0000${c.name}`);
    if (!member || member === fn) continue;
    for (let line = member.line; line <= Math.min(member.endLine, fn.endLine); line++) {
      const text = out[line - fn.line]!;
      if (line === member.line) {
        const at = text.search(new RegExp(String.raw`(?<![\w$])def\s+${escapeRegex(member.name)}(?![\w$])`));
        out[line - fn.line] = text.slice(0, Math.max(at, 0)).padEnd(text.length);
      } else if (line < member.endLine || !text.trimStart().startsWith("}")) out[line - fn.line] = " ".repeat(text.length);
    }
  }
  return out;
}

/**
 * An anonymous instance's body (`new Referee[Int] { … }`): offsets of its `{` and past its `}` in the joined code, the
 * values it declares and the `def`s that start one of its own members (at its top level, on a line or after a `;`), by 0-based line and name.
 */
interface AnonymousInstance {
  open: number;
  close: number;
  values: ReadonlySet<string>;
  defs: ReadonlyArray<{ line: number; name: string }>;
  /** The types it is built from (`FunctionInfo.instanceOf`). */
  types: readonly string[];
}

/** `new Name`, a type path, with type arguments, constructor arguments and `with` mixins to follow before the body's `{`. */
const NEW_TYPE = /(?<![\w$.])new\s+(?:[a-z]\w*\.)*[A-Z][\w.]*/g;

/** The type as written after `new` or `with`: `infra.Gate`, `Audited`. */
const writtenType = (clause: string): string => clause.slice(clause.search(/\s/)).trim();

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
    const types = [writtenType(m[0])];
    const open = bodyOpen(text, m.index! + m[0].length, types);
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
      } else if (c === ";" && depth === 0) {
        lineStart = true;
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
    if (values.size > 0 || defs.length > 0) out.push({ open, close, values, defs, types });
  }
  return out;
}

/** A member value at the start of a line: `val deputy = …`, `private lazy val cache: Cache = …`, `object Codec`. */
const MEMBER_VALUE = /^(?:(?:private|protected)(?:\[[^\]\n]*\])?[ \t]+|(?:override|final|lazy|implicit)[ \t]+)*(?:val|var|object)[ \t]+([A-Za-z_]\w*)/;

/** A member `def` at the start of a line, and its name: `def convert(…)`, `override def close(): Unit`, `@inline def open`. */
const MEMBER_DEF = /^(?:(?:private|protected)(?:\[[^\]\n]*\])?[ \t]+|(?:override|final|implicit|abstract|inline)[ \t]+|@[A-Za-z_][\w.]*(?:\([^()\n]*\))?[ \t]+)*def[ \t]+([A-Za-z_]\w*)/;

/**
 * States `FunctionInfo.localTo` and `instanceOf` on each method whose `def` starts a top-level member of an anonymous instance (the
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
      fn.instanceOf = [...inner.types];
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
 * `with` mixins (their names onto `types`), the `{` that follows on the same statement; -1 when none does (`new Club(1)` builds no anonymous class).
 */
function bodyOpen(text: string, from: number, types: string[]): number {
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
    const mixin = /^with\s+(?:[a-z]\w*\.)*[A-Z][\w.]*/.exec(text.slice(k, k + 200));
    if (!mixin) return -1;
    types.push(writtenType(mixin[0]));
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

/** The parameter lists of the `def`s and classes written in a body, as offsets: `(points: Int)` declares `points`, whatever getter has the name. */
function parameterLists(text: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const m of text.matchAll(/(?<![\w$.])(?:def|class)[ \t]+\w+/g)) {
    let k = m.index! + m[0].length;
    for (;;) {
      while (text[k] === " " || text[k] === "\t") k++;
      if (text[k] !== "(" && text[k] !== "[") break;
      const close = closeOf(text, k);
      if (close < 0) break;
      out.push([k, close]);
      k = close;
    }
  }
  return out;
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
