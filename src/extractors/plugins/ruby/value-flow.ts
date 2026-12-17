import { BLOCK_ARG, type ClassInfo, type FunctionInfo, type ValueCell, type ValueFlowFact } from "../../../types/analysis.js";
import { MAX_CLOSURE_NAMES, liveValueFlow } from "../shared/value-flow-live.js";
import { splitBracketedArgs } from "../shared/regex-base.js";
import { rubyBlockEndsOf } from "./blocks.js";
import { splitTopLevel as splitTopLevelWith } from "../../shared/split-top-level.js";

/**
 * Ruby value-flow facts (see `ValueFlowFact`) read from a method's code lines (strings kept, comments and
 * heredocs blanked): `method(:save)` is the value a function has here; it moves through locals, instance
 * variables, hash and array literals, constants, arguments (`run(f)`, `run(&method(:save))`), returns (`return f`,
 * the last expression) and block variables (`handlers.each { |h| … }`), and runs through `f.call(…)` / `f.(…)` /
 * `block.call(…)`.
 *
 * A bare identifier is a call, never a value: only a name the method binds (a parameter or an assignment) is a
 * cell. A brace lambda or proc held in a value (`cb = -> { save }`, `@on_done = lambda { refresh_table }`,
 * `{ a: -> { Club.close } }`, `return proc { kick_off }`) stands for the project functions its body calls, at most
 * four, spelled as `method(:x)` is (`self.save`, `Club.close`); one that runs a held value (`-> { on_done.call }`)
 * copies that value's cell. It is no function of its own — its calls already belong to the method that writes it
 * — and a call on its parameters, a stdlib or kernel method, or a receiver that is a variable states nothing. A
 * `do … end` closure written as the value (`cb = lambda do |x| … end`, `h = -> do … end`) reads the same way, its
 * lines joined into one statement; a block handed to a method (`each do |x|`, `transaction do`) or a loop's `do`
 * is no value here. `.call` on a receiver whose type is stated (`@runner = Runner.new`) is a method call the type decides,
 * never an invoke; `x[…]` runs a value only when `x` was assigned a function in the same method.
 *
 * A closure written as an argument (`schedule(callback: -> { on_full_time })`) stands for the project functions its body
 * calls and reaches the callee's invoke. A keyword argument `schedule(callback: method(:f))` is an `arg` with `name`
 * (index -1); core binds the formal whose `ParamInfo.argumentLabel ?? name` it names, and Ruby marks a positional
 * formal `_` (`def schedule(callback = nil)`, `opts = {}`), so only a keyword formal takes a keyword argument. A `&x`
 * block argument is an `arg` named `&` that binds the `&blk` formal (`argumentLabel` `&`) and, on `each`/`map`/…, also
 * an `invoke`; `&:sym` states nothing. A `yield` is an `invoke` of the block formal, or of the implicit cell `&` where the
 * method declares none (core binds a block argument to that cell). A list or map handed to a parameter passes its elements (`arg` `elements: true`;
 * core joins the caller's `<arg>.[]` to the formal's). Constants go through `moduleValueFlow`, and a one-line `def`
 * states its flow from the body after its signature.
 */

const KEYWORDS = new Set(["if", "unless", "while", "until", "case", "when", "return", "yield", "puts", "print", "raise", "rescue", "ensure", "else", "elsif", "then", "do", "end", "def", "class", "module", "begin", "and", "or", "not", "in", "for", "break", "next", "self", "nil", "true", "false", "require", "require_relative", "include", "extend", "attr_reader", "attr_writer", "attr_accessor", "private", "public", "protected", "super", "lambda", "proc", "method"]);

/** Kernel methods and standard classes a closure body may call: no project function. */
const KERNEL_CALLS = new Set(["puts", "print", "p", "pp", "raise", "fail", "sleep", "rand", "srand", "sprintf", "printf", "loop", "block_given?", "binding", "catch", "throw", "Integer", "Float", "String", "Array", "Hash", "Rational", "gets", "exit", "abort", "at_exit", "lambda", "proc", "caller", "warn", "require_relative", "yield", "freeze", "dup", "clone", "tap", "then", "itself"]);
const STDLIB_CONSTS = new Set(["Time", "File", "Dir", "JSON", "Math", "Kernel", "Rails", "Array", "Hash", "String", "Integer", "Float", "Struct", "Set", "Date", "DateTime", "Process", "Thread", "Mutex", "ENV", "ARGV", "IO", "Object", "Comparable", "Enumerable", "Regexp", "Random", "SecureRandom", "YAML", "Logger", "Digest", "Base64", "URI", "Net", "ObjectSpace", "Signal", "Marshal", "Rational", "Complex", "Symbol", "Proc", "Method", "Class", "Module", "Fiber", "Queue", "STDOUT", "STDERR", "STDIN", "Benchmark", "Open3", "FileUtils", "Pathname", "ERB", "CGI", "Timeout", "Forwardable"]);
const CLOSURE_HEAD = /^(?:->\s*(?:\(([^)]*)\)|([A-Za-z_][\w\s,*&=]*?))?\s*\{|(?:lambda|proc|Proc\.new)\s*\{)/;
/** A `do … end` closure's head, the block's own `do` ending the line: `lambda do |x|`, `-> do`, `->(club) do`. */
const DO_LINE = /(?:\b(?:lambda|proc|Proc\.new)|->\s*(?:\([^)]*\))?)\s+do\b(?:\s*\|[^|]*\|)?\s*$/;
/** A character the statement reader counts: a quote or a bracket. */
const BRACKETY = /["'()\[\]{}]/;
const DO_HEAD = /^(?:->\s*(?:\(([^)]*)\))?|(?:lambda|proc|Proc\.new))\s+do\b/;

/** Builtin iterators that run the block handed to them (`items.each(&handler)`). */
const BLOCK_RUNNERS = new Set(["each", "map", "flat_map", "select", "filter", "filter_map", "reject", "each_value", "each_with_index", "tap", "then", "find", "detect", "any?", "all?", "none?"]);

/** Names in a parameter list text (`a, b = 1, *rest, &blk, k:`). */
const paramNames = (text: string): string[] => text.split(",").map((x) => /^\s*[*&]*([a-z_]\w*)/.exec(x)?.[1]).filter((x): x is string => !!x);
/** A line with its string literals emptied, so what is inside one is no call. */
export const blankStrings = (text: string): string => text.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '""');

/** `lambda` names the held closure each seed (`s<index>`) and cell (`c<index>`) came from, for core's cap. */
interface Values { cells: ValueCell[]; seeds: string[]; results: Array<{ call: string; line: number }>; lambda?: Map<string, string> }

const stripSigil = (name: string): string => name.replace(/^[&*]+/, "");

/** Statements of the lines `from..to` (0-based, exclusive end): a bracket left open, a trailing comma or a `\` continues one. */
function statementsOf(code: readonly string[], from: number, to: number): Array<{ text: string; line: number; offsets: number[] }> {
  const out: Array<{ text: string; line: number; offsets: number[] }> = [];
  let cur: { text: string; line: number; offsets: number[] } | null = null;
  let depth = 0;
  // The block ends are read only for a `lambda do` / `-> do` closure: most files hold none, and the scan is a whole file's.
  let ends: ReturnType<typeof rubyBlockEndsOf> | undefined;
  for (let i = from; i < to && i < code.length; i++) {
    // Comments are already blanked in the code lines; a `#` left is inside a string (`"#{id}"`).
    const head = code[i] ?? "";
    if (!cur && head.trim() === "") continue;
    if (!cur) cur = { text: "", line: i + 1, offsets: [] };
    // A `lambda do |x|` / `-> do` closure carries the statement through its `end`, its body lines joined with `; `.
    const blockEnd = head.includes("do") && DO_LINE.test(blankStrings(head.trim())) ? (ends ??= rubyBlockEndsOf(code)).get(i) : undefined;
    const last = blockEnd !== undefined && blockEnd - 1 > i && blockEnd - 1 < to ? blockEnd - 1 : i;
    for (let k = i; k <= last; k++) {
      const raw = code[k] ?? "";
      cur.offsets.push(cur.text.length);
      if (raw.trim() !== "") cur.text += (cur.text ? (k <= i + 1 ? " " : "; ") : "") + raw.trim();
      let quote: string | null = null;
      // A line with no quote or bracket moves neither the depth nor a quote.
      if (BRACKETY.test(raw)) for (const ch of raw) {
        if (quote) { if (ch === quote) quote = null; continue; }
        if (ch === '"' || ch === "'") quote = ch;
        else if ("([{".includes(ch)) depth++;
        else if (")]}".includes(ch)) depth = Math.max(0, depth - 1);
      }
    }
    i = last;
    const raw = code[last] ?? "";
    if (depth > 0 || /[,\\]$|\|\|$|&&$/.test(raw.trim())) continue;
    out.push(cur);
    cur = null;
  }
  if (cur) out.push(cur);
  return out;
}

/** The text from `start` (just after an opening bracket) to its matching close, or null. */
function balanced(text: string, start: number, open: string, close: string): { inner: string; end: number } | null {
  let depth = 1;
  let quote: string | null = null;
  for (let i = start; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) { if (ch === quote) quote = null; continue; }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === open) depth++;
    else if (ch === close && --depth === 0) return { inner: text.slice(start, i), end: i };
  }
  return null;
}

class Reader {
  facts: ValueFlowFact[] = [];
  /** Names the method binds: parameters, then assignments read so far. */
  readonly locals = new Set<string>();
  /** Locals assigned a function value directly (`f = method(:save)`). */
  private readonly seeded = new Set<string>();
  private readonly paramNames = new Map<string, string>();
  private temp = 0;
  private lambdas = 0;
  /** Receiver names whose type the method or class states: `.call` on them is an ordinary method call. */
  private readonly typed = new Set<string>();

  selfName = "self";
  /** The block formal (`&blk`) the method declares, or null: a `yield` runs what it holds. */
  private readonly blockFormal: string | null;
  /** Whether a `yield` was read where the method has no block formal: the block is the implicit cell `&`. */
  usesImplicitBlock = false;

  constructor(fn: FunctionInfo | null, cls: ClassInfo | null, private readonly module: boolean) {
    this.blockFormal = fn?.params.find((p) => p.argumentLabel === BLOCK_ARG)?.name ?? null;
    for (const p of fn?.params ?? []) {
      this.paramNames.set(stripSigil(p.name), p.name);
      if (!p.name.startsWith("*")) this.locals.add(stripSigil(p.name));
      if (p.type) this.typed.add(stripSigil(p.name));
    }
    for (const l of fn?.localTypes ?? []) if (l.type && !l.field) this.typed.add(l.name);
    for (const l of fn?.localTypes ?? []) if (l.type && l.field) this.typed.add(`@${l.name}`);
    for (const p of cls?.properties ?? []) if (p.type) this.typed.add(`@${p.name}`);
  }

  private cellOfName(name: string): ValueCell | null {
    if (name.startsWith("@@")) return null;
    if (name.startsWith("@")) return this.module ? null : { name: "self", member: name.slice(1) };
    if (/^[A-Z_][A-Z0-9_]*$/.test(name)) return { name };
    if (!this.locals.has(name)) return null;
    return { name: this.paramNames.get(name) ?? name };
  }

  /** The cell a variable, ivar, constant or an element of one names (`h[:k]`, `@h[i]`). */
  cellOf(text: string): ValueCell | null {
    const t = text.trim();
    const el = /^(@?@?[A-Za-z_]\w*)\s*\[([^\[\]]*)\]$/.exec(t);
    if (el) return this.element(el[1]!, el[2]!);
    const self = /^self\.([a-z_]\w*)$/.exec(t);
    if (self) return this.module ? null : { name: "self", member: self[1]! };
    if (/^@{0,2}[A-Za-z_]\w*$/.test(t)) return this.cellOfName(t);
    return null;
  }

  private element(base: string, index: string): ValueCell | null {
    const b = this.cellOfName(base);
    if (!b) return null;
    const key = this.keyOf(index);
    return elementOf(b, key);
  }

  private keyOf(index: string): string | undefined {
    const m = /^\s*(?::([A-Za-z_]\w*)|'([^']*)'|"([^"]*)")\s*$/.exec(index);
    const k = m ? (m[1] ?? m[2] ?? m[3]) : undefined;
    return k !== undefined && /^\w+$/.test(k) ? k : undefined;
  }

  /** `x.call` label: the name a call extractor gives (`@runner.run` is `runner.run`). */
  private label(text: string): string {
    return text.replace(/@/g, "").replace(/\s+/g, "");
  }

  /** What an expression holds. */
  valuesOf(expr: string, line: number, into: Values = { cells: [], seeds: [], results: [] }): Values {
    let e = expr.trim();
    const closure = this.closureOf(e);
    if (closure) { this.closureValues(closure, into, line); return into; }
    // A trailing `if`/`unless` modifier, never one inside a string literal.
    if (!/["']/.test(e)) e = e.replace(/\s+(?:if|unless)\s+.*$/, "");
    if (e === "") return into;
    // `flag ? a : b` holds either branch.
    const tern = /^[^?]+?\s\?\s+(.+?)\s+:\s+(.+)$/.exec(e);
    if (tern && !/["']/.test(e.split("?")[0]!)) {
      this.valuesOf(tern[1]!, line, into);
      this.valuesOf(tern[2]!, line, into);
      return into;
    }
    const alternatives = e.includes("||") ? splitTop(e, "||") : [e];
    if (alternatives.length > 1) {
      for (const part of alternatives) this.valuesOf(part, line, into);
      return into;
    }
    if (e.startsWith("(") && e.endsWith(")")) return this.valuesOf(e.slice(1, -1), line, into);
    const m = /^(?:(self|[A-Z][\w:]*|@?[a-z_]\w*)\.)?method\(\s*:([A-Za-z_]\w*[?!]?)\s*\)$/.exec(e);
    if (m) {
      const recv = m[1];
      into.seeds.push(!recv || recv === "self" ? `${this.selfName ? `${this.selfName}.` : ""}${m[2]}` : `${recv.replace(/^@/, "")}.${m[2]}`);
      return into;
    }
    const cell = this.cellOf(e);
    if (cell) { into.cells.push(cell); return into; }
    // `Foo.make(1)`, `obj.make`, `make(1)`: what the call returns.
    const call = /^((?:@?[A-Za-z_]\w*(?:::\w+)*\.)?[a-z_]\w*[?!]?)\s*(\(.*\))?$/.exec(e);
    // The parenthesis must close at the very end: `f(a) + g(b)` is no call result.
    const closed = !call?.[2] || balanced(e, e.indexOf("(") + 1, "(", ")")?.end === e.length - 1;
    if (call && closed && !KEYWORDS.has(call[1]!) && !(this.locals.has(call[1]!) && !call[1]!.includes("."))) {
      into.results.push({ call: this.label(call[1]!), line });
    }
    return into;
  }

  /** `-> { … }`, `->(a) { … }`, `lambda { |a| … }`, `proc { … }`, `Proc.new { … }` written whole: its parameters and body. */
  private closureOf(e: string): { params: Set<string>; body: string } | null {
    const m = CLOSURE_HEAD.exec(e);
    const d = m ? null : DO_HEAD.exec(e);
    if (!m && !d) return null;
    let body: string;
    if (m) {
      const close = balanced(e, m[0].length, "{", "}");
      if (!close || close.end !== e.length - 1) return null;
      body = close.inner;
    } else {
      // `do … end` written whole: the final `end` closes it.
      const tail = /(?:^|[\s;])end$/.exec(e);
      if (!tail) return null;
      body = e.slice(d![0].length, e.length - 3);
    }
    const params = new Set(paramNames((m ? m[1] ?? m[2] : d![1]) ?? ""));
    const block = /^\s*\|([^|]*)\|/.exec(body);
    if (block) { for (const n of paramNames(block[1]!)) params.add(n); body = body.slice(block[0].length); }
    return { params, body };
  }

  /** What a closure held in a value runs: the project functions its body calls, or the values it runs (core keeps a closure standing for at most four). */
  private closureValues(closure: { params: Set<string>; body: string }, into: Values, line: number): void {
    const body = blankStrings(closure.body);
    const hidden = new Set(closure.params);
    for (const m of body.matchAll(/(?:\{|\bdo)\s*\|([^|]*)\|/g)) for (const n of paramNames(m[1]!)) hidden.add(n);
    for (const m of body.matchAll(/(?<![\w@$.:])([a-z_]\w*)\s*(?:\|\||&&)?=(?![=~>])/g)) hidden.add(m[1]!);
    const seeds = new Set<string>();
    const cells = new Map<string, ValueCell>();
    for (const m of body.matchAll(/(?<![\w@$.:])(@?[a-z_]\w*)\.(?:call\b|\()/g)) {
      const head = m[1]!;
      if (hidden.has(head) || this.typed.has(head)) continue;
      const cell = this.cellOf(head);
      if (cell) cells.set(`${cell.name}.${cell.member ?? ""}`, cell);
    }
    const heldHeads = new Set([...cells.values()].map((c) => (c.member ?? c.name)));
    for (const m of body.matchAll(/(?<![\w@$.:])(@{0,2}[A-Za-z_]\w*(?:::[A-Za-z_]\w*)*[?!]?)((?:\.[a-z_]\w*[?!]?)*)/g)) {
      const head = m[1]!;
      const tail = m[2]!;
      const after = body.slice((m.index ?? 0) + m[0].length);
      if (head.startsWith("@") || /^:(?!:)/.test(after) || /^\s*(?:\|\||&&)?=(?![=~>])/.test(after)) continue;
      if (/^[a-z_]/.test(head)) {
        if (tail !== "" || KEYWORDS.has(head) || KERNEL_CALLS.has(head) || hidden.has(head) || this.locals.has(head) || heldHeads.has(head)) continue;
        seeds.add(`self.${head}`);
      } else if (head === "self") {
        const one = /^\.([a-z_]\w*[?!]?)$/.exec(tail);
        if (one && one[1] !== "call") seeds.add(`self.${one[1]}`);
      } else if (/^[A-Z]/.test(head)) {
        const one = /^\.([a-z_]\w*[?!]?)$/.exec(tail);
        if (one && one[1] !== "new" && !STDLIB_CONSTS.has(head.split("::")[0]!)) seeds.add(`${head}.${one[1]}`);
      }
    }
    // Core counts the project functions among them and drops the group above four; this only bounds the output.
    if (seeds.size + cells.size > MAX_CLOSURE_NAMES) return;
    const id = `${line}:${this.lambdas++}`;
    const tags = (into.lambda ??= new Map());
    for (const fn of seeds) { tags.set(`s${into.seeds.length}`, id); into.seeds.push(fn); }
    for (const cell of cells.values()) { tags.set(`c${into.cells.length}`, id); into.cells.push(cell); }
  }

  private tempCell(line: number): ValueCell {
    return { name: `%v${line}.${this.temp++}` };
  }

  private fill(to: ValueCell, v: Values, line: number): void {
    v.cells.forEach((from, i) => {
      const lambda = v.lambda?.get(`c${i}`);
      const tag = lambda === undefined ? {} : { lambda };
      this.facts.push({ kind: "copy", from, to, line, ...tag });
      this.facts.push({ kind: "copy", from: elementOf(from), to: elementOf(to), line });
    });
    v.seeds.forEach((fn, i) => {
      const lambda = v.lambda?.get(`s${i}`);
      this.facts.push(lambda === undefined ? { kind: "seed", to, fn, line } : { kind: "seed", to, fn, line, lambda });
    });
    for (const r of v.results) this.facts.push({ kind: "result", call: r.call, line: r.line, to });
  }

  private cellFor(expr: string, line: number): ValueCell | null {
    const v = this.valuesOf(expr, line);
    if (v.seeds.length === 0 && v.results.length === 0) return v.cells.length === 1 ? v.cells[0]! : null;
    const to = this.tempCell(line);
    this.fill(to, v, line);
    return to;
  }

  /** Targets of a store to `lhs`: a literal key also fills the whole-collection cell a dynamic read meets. */
  targetsOf(lhs: string): ValueCell[] {
    const t = lhs.trim();
    const el = /^(@?@?[A-Za-z_]\w*)\s*\[([^\[\]]*)\]$/.exec(t);
    if (el) {
      const base = this.cellOfName(el[1]!);
      if (!base) return [];
      const key = this.keyOf(el[2]!);
      return key === undefined ? [elementOf(base)] : [elementOf(base, key), elementOf(base)];
    }
    const c = this.cellOf(t);
    return c ? [c] : [];
  }

  /** `target = value`, a hash or array literal read element by element. */
  assign(targets: ValueCell[], value: string, line: number, depth = 0): void {
    if (targets.length === 0) return;
    const v = value.trim();
    const literal = v.startsWith("{") && v.endsWith("}") ? "hash" : v.startsWith("[") && v.endsWith("]") ? "array" : null;
    if (literal) {
      if (depth > 2) return;
      for (const item of splitBracketedArgs(v.slice(1, -1))) {
        const text = item.trim();
        let key: string | undefined;
        let element = text;
        if (literal === "hash") {
          const kv = /^(?:([A-Za-z_]\w*):(?!:)|:([A-Za-z_]\w*)\s*=>|'([^']*)'\s*=>|"([^"]*)"\s*=>)\s*([\s\S]*)$/.exec(text);
          if (!kv) { if (/^\*\*/.test(text)) continue; element = text; }
          else { key = kv[1] ?? kv[2] ?? kv[3] ?? kv[4]; element = kv[5]!; }
        }
        const to: ValueCell[] = [];
        for (const t of targets) {
          to.push(elementOf(t));
          if (key !== undefined && /^\w+$/.test(key)) to.push(elementOf(t, key));
        }
        this.assign(to, element, line, depth + 1);
      }
      return;
    }
    const values = this.valuesOf(v, line);
    for (const t of targets) this.fill(t, values, line);
  }

  private bindLocal(name: string): void {
    if (/^[a-z_]\w*$/.test(name)) this.locals.add(name);
  }

  /** The call label a call extractor gives `recv.name`. */
  private invoke(recvText: string, line: number, call: string, argsText: string | null): void {
    const t = recvText.trim();
    const cell = this.cellOf(t);
    if (!cell) return;
    // An element read (`handlers[:save].call`) states which handler runs; a plain value needs a binding of its own.
    const head = /^(@?[A-Za-z_]\w*)/.exec(t)?.[1] ?? "";
    if (/^[A-Z]/.test(head) && !/^[A-Z_][A-Z0-9_]*$/.test(head)) return;
    if (this.typed.has(head) || this.typed.has(t)) return;
    this.facts.push({ kind: "invoke", cell, call, line });
    if (argsText !== null) this.argFacts(argsText, call, line);
  }

  private argFacts(argsText: string, call: string, line: number): void {
    splitBracketedArgs(argsText).forEach((raw, index) => {
      const text = raw.trim();
      // A block argument (`&m`, `&method(:save)`) binds the callee's `&blk` formal, which carries the label `&`
      // (`parseRubyParam`); on a builtin that iterates it is the call that runs the value. `&:name` and `&&` state nothing.
      if (/^&[^&:\s]/.test(text)) {
        const from = this.cellFor(text.slice(1).trim(), line);
        if (!from) return;
        this.facts.push({ kind: "arg", call, line, index: -1, name: BLOCK_ARG, from });
        if (BLOCK_RUNNERS.has(call.slice(call.lastIndexOf(".") + 1))) this.facts.push({ kind: "invoke", cell: from, call, line });
        return;
      }
      if (text === "" || text.startsWith("*") || text.startsWith("&") || /=>/.test(text) || /^["'][^"']*["']:\s/.test(text)) return;
      // `schedule(callback: method(:on_full_time))`: the value binds the keyword formal of that name (a positional
      // formal of the same name is not one, `ParamInfo.argumentLabel`), never one by position.
      const kw = /^([a-z_]\w*):\s+([\s\S]+)$/.exec(text);
      const from = this.cellFor(kw ? kw[2]!.trim() : text, line);
      if (!from) return;
      this.facts.push(kw ? { kind: "arg", call, line, index: -1, name: kw[1]!, from } : { kind: "arg", call, line, index, from });
    });
  }

  /** One statement's facts. */
  statement(s: { text: string; line: number; offsets: number[] }): void {
    const text = s.text.trim();
    const line = s.line;
    // Block variables: `handlers.each { |h| … }` / `… do |h|`.
    const each = /^(@?[a-z_]\w*)(?:\.values)?\.(each|map|each_value|flat_map|select|reject|each_with_index|each_with_object)\b[^|]*\|\s*([^|]*)\|/.exec(text);
    if (each) {
      const params = each[3]!.split(",").map((p) => p.trim().replace(/^[*(]+|(?<![)])[)]+$/g, "")).filter(Boolean);
      const pick = each[2] === "each_with_index" || each[2] === "each_with_object" ? params[0] : (params.length > 1 && each[2] === "each" ? params[params.length - 1] : params[0]);
      const src = this.cellOf(each[1]!);
      if (src && pick && /^[a-z_]\w*$/.test(pick)) {
        this.bindLocal(pick);
        this.facts.push({ kind: "copy", from: elementOf(src), to: { name: this.paramNames.get(pick) ?? pick }, line });
      }
    }
    // `return x` and `x = …`.
    const ret = /^return\s+(.*)$/.exec(text);
    if (ret) { this.returnFact(ret[1]!, line); }
    const asg = findAssignment(text);
    if (asg) {
      const targets = this.targetsOf(asg.lhs);
      if (/^[a-z_]\w*$/.test(asg.lhs.trim())) this.bindLocal(asg.lhs.trim());
      const v = asg.rhs.trim();
      this.assign(targets.length > 0 ? targets : /^[a-z_]\w*$/.test(asg.lhs.trim()) ? [{ name: this.paramNames.get(asg.lhs.trim()) ?? asg.lhs.trim() }] : [], v, line);
      if (/^[a-z_]\w*$/.test(asg.lhs.trim()) && (/^(?:(?:self|[A-Z][\w:]*|@?[a-z_]\w*)\.)?method\(/.test(v) || this.closureOf(v))) this.seeded.add(asg.lhs.trim());
    }
    if (text.includes("yield") && !this.module) this.yieldFacts(s);
    this.callFacts(text, line, s);
  }

  /**
   * `yield` runs the block the call was written with: the `&blk` formal when the method declares one, else the
   * implicit block cell `&` that core fills from a literal block or `&x` argument whose callee has no such formal.
   */
  private yieldFacts(s: { text: string; line: number; offsets: number[] }): void {
    const text = blankStrings(s.text);
    for (const m of text.matchAll(/(?<![\w.@:$])yield(?![\w?!:])/g)) {
      let line = s.line;
      for (let i = 0; i < s.offsets.length; i++) if (s.offsets[i]! <= (m.index ?? 0)) line = s.line + i;
      if (this.blockFormal === null) this.usesImplicitBlock = true;
      this.facts.push({ kind: "invoke", cell: { name: this.blockFormal ?? BLOCK_ARG }, call: "yield", line });
    }
  }

  private returnFact(expr: string, line: number): void {
    const v = this.valuesOf(expr, line);
    if (v.cells.length === 0 && v.seeds.length === 0) return;
    const from = v.seeds.length === 0 && v.cells.length === 1 ? v.cells[0]! : this.tempCell(line);
    if (v.seeds.length > 0 || v.cells.length > 1) this.fill(from, { cells: v.cells, seeds: v.seeds, results: [], lambda: v.lambda }, line);
    this.facts.push({ kind: "return", from, line });
  }

  /** The value of a method's last expression, when it is one of ours. */
  implicitReturn(text: string, line: number): void {
    if (/^(?:return|if|unless|while|until|case|begin|end|else|elsif|when|puts|raise)\b/.test(text)) return;
    if (/^(?:(?:self|[A-Z][\w:]*|@?[a-z_]\w*)\.)?method\(\s*:\w+[?!]?\s*\)$/.test(text) || (/^@?[a-z_]\w*$/.test(text) && (text.startsWith("@") || this.locals.has(text))) || /^@?[a-z_]\w*\[[^\[\]]*\]$/.test(text) || this.closureOf(text)) this.returnFact(text, line);
  }

  /**
   * A literal block handed to a method (`run_drill { kickoff }`, `run_drill(3) do kickoff end`) is the value its
   * `&blk` formal holds: it stands for the project functions its body calls, as a held brace closure does (core keeps
   * one that calls more than four as nothing). A builtin iterator, `lambda`/`proc` and a keyword state nothing.
   */
  literalBlock(text: string, line: number): void {
    const tail = text.trimEnd();
    if (!tail.endsWith("}") && !tail.endsWith("end")) return;
    const head = /^((?:@?[A-Za-z_]\w*(?:::\w+)*\.)?[a-z_]\w*[?!]?)/.exec(text);
    if (!head) return;
    const name = head[1]!;
    const base = name.slice(name.lastIndexOf(".") + 1);
    if (KEYWORDS.has(name) || KERNEL_CALLS.has(name) || BLOCK_RUNNERS.has(base) || /^(?:lambda|proc|loop|new)$/.test(base) || (!name.includes(".") && this.locals.has(name))) return;
    let at = head[0].length;
    if (text[at] === "(") {
      const open = balanced(text, at + 1, "(", ")");
      if (!open) return;
      at = open.end + 1;
    }
    const rest = text.slice(at);
    let body: string;
    const brace = /^\s*\{/.exec(rest);
    const doBlock = brace ? null : /^\s+do\b/.exec(rest);
    if (brace) {
      const close = balanced(rest, brace[0].length, "{", "}");
      if (!close || rest.slice(close.end + 1).trim() !== "") return;
      body = close.inner;
    } else if (doBlock) {
      if (!/(?:^|[\s;])end$/.test(rest)) return;
      body = rest.slice(doBlock[0].length, rest.length - 3);
    } else return;
    const params = new Set<string>();
    const bar = /^\s*\|([^|]*)\|/.exec(body);
    if (bar) { for (const n of paramNames(bar[1]!)) params.add(n); body = body.slice(bar[0].length); }
    const values: Values = { cells: [], seeds: [], results: [] };
    this.closureValues({ params, body }, values, line);
    if (values.seeds.length === 0 && values.cells.length === 0) return;
    const from = this.tempCell(line);
    this.fill(from, values, line);
    this.facts.push({ kind: "arg", call: this.label(name), line, index: -1, name: BLOCK_ARG, from });
  }

  private callFacts(text: string, line: number, s: { text: string; line: number; offsets: number[] }): void {
    // The line a call token is on, for a statement spanning lines.
    const lineAt = (index: number): number => {
      let l = s.line;
      for (let i = 0; i < s.offsets.length; i++) if (s.offsets[i]! <= index) l = s.line + i;
      return l;
    };
    void line;
    // `x.call(…)` / `x.(…)`: a held value runs.
    if (text.includes(".call") || text.includes(".(")) for (const m of text.matchAll(/(@?[A-Za-z_]\w*(?:\s*\[[^\[\]]*\])?)\.(call\b|\()/g)) {
      const at = lineAt(m.index ?? 0);
      const recv = m[1]!;
      const isCall = m[2] === "call";
      const rest = text.slice((m.index ?? 0) + m[0].length - (isCall ? 0 : 1));
      const open = rest.startsWith("(") ? balanced(rest, 1, "(", ")") : null;
      this.invoke(recv, at, this.label(`${recv}.call`), open ? open.inner : null);
    }
    // `x[…]` runs a value this method put in `x`.
    if (this.seeded.size > 0) for (const m of text.matchAll(/(?<![\w.@:])([a-z_]\w*)\[([^\[\]]*)\]/g)) {
      if (!this.seeded.has(m[1]!) || /^\s*[:'"]/.test(m[2]!)) continue;
      this.invoke(m[1]!, lineAt(m.index ?? 0), `${m[1]}[]`, m[2]!);
    }
    // Arguments of a call: `run(g)`, `@runner.run(f, 3)`, `Club.make(&method(:x))`.
    if (text.includes("(")) for (const m of text.matchAll(/(?<![\w@:$])((?:@?[A-Za-z_]\w*(?:::\w+)*\.)?[a-z_]\w*[?!]?)\(/g)) {
      const name = m[1]!;
      if (KEYWORDS.has(name) || /\.(?:call|method)$/.test(name)) continue;
      const open = balanced(text, (m.index ?? 0) + m[0].length, "(", ")");
      if (!open) continue;
      this.argFacts(open.inner, this.label(name), lineAt(m.index ?? 0));
    }
    this.literalBlock(text.replace(/^[a-z_]\w*\s*=\s*/, ""), line);
    // A command call: `run f, 4` / `@runner.run f`.
    const cmd = /^((?:@?[A-Za-z_]\w*(?:::\w+)*\.)?[a-z_]\w*[?!]?)\s+((?:[@&:\w][^=]*))$/.exec(text.replace(/^[a-z_]\w*\s*=\s*/, ""));
    if (cmd && !KEYWORDS.has(cmd[1]!) && !this.locals.has(cmd[1]!) && !/^(?:do|if|unless|and|or|then|\{)\b/.test(cmd[2]!) && !/[(){}]/.test(cmd[1]!) && !/^\w+:\s/.test(cmd[2]!)) {
      this.argFacts(cmd[2]!.replace(/\s+(?:do|if|unless)\b.*$/, ""), this.label(cmd[1]!), line);
    }
  }
}

/** Split on a separator outside brackets and quotes. */
function splitTop(text: string, sep: string): string[] {
  return splitTopLevelWith(text, { sep, quotes: "\"'", clamp: true, trim: true, dropBlank: true });
}

/** `lhs = rhs` / `lhs ||= rhs` at the statement's top level (not `==`, `=~`, `=>`, a keyword argument). */
function findAssignment(text: string): { lhs: string; rhs: string } | null {
  const m = /^(@{0,2}[A-Za-z_]\w*(?:\s*\[[^\[\]]*\])?|self\.[a-z_]\w*)\s*(?:\|\|)?=(?![=~>])\s*([\s\S]+)$/.exec(text);
  return m ? { lhs: m[1]!, rhs: m[2]! } : null;
}

/** The element cell of `cell`: a collection's `[]`, or the one a literal key names (a field's elements are `x[]` / `x[k]`). */
function elementOf(cell: ValueCell, key?: string): ValueCell {
  if (cell.member === undefined) return { name: cell.name, member: key === undefined ? "[]" : key };
  return { name: cell.name, member: `${cell.member}${key === undefined ? "[]" : `[${key}]`}` };
}

/** A call line ending in its block's `do` (`run_drill do`, `x = run_drill(3) do |n|`). */
const CALL_DO_END = /\bdo(?:\s*\|[^|]*\|)?$/;

/**
 * A `do … end` block of exactly one body line handed to a call is read as the one statement `head { body }`: the
 * statements above join only a lambda's `do`, and a block of several lines is left as it is.
 */
function doBlockStatements(code: readonly string[], fn: FunctionInfo, reader: Reader): void {
  let ends: ReturnType<typeof rubyBlockEndsOf> | undefined;
  for (let i = fn.line; i < fn.endLine - 3 && i < code.length; i++) {
    const raw = code[i] ?? "";
    // The cheap shape first: a call line ending in `do` or a `|…|` list, one body line, then `end`.
    const trimmed = raw.trim();
    if (!trimmed.endsWith("do") && !trimmed.endsWith("|")) continue;
    const body = (code[i + 1] ?? "").trim();
    if (body === "" || (code[i + 2] ?? "").trim() !== "end") continue;
    const text = blankStrings(trimmed);
    const m = CALL_DO_END.exec(text);
    if (!m || m.index === 0 || DO_LINE.test(text)) continue;
    const head = text.slice(0, m.index).trimEnd();
    if ((ends ??= rubyBlockEndsOf(code)).get(i) !== i + 3) continue;
    const params = /\|[^|]*\|\s*$/.exec(raw.trim())?.[0] ?? "";
    reader.literalBlock(`${head.replace(/^[a-z_]\w*\s*=\s*/, "")} do ${params} ${body} end`.replace(/\s+/g, " "), i + 1);
  }
}

/** The value-flow facts of one method (or top-level function), or undefined when it states none. */
export function extractRubyValueFlow(code: readonly string[], fn: FunctionInfo, cls: ClassInfo | null, inlineBody?: string): ValueFlowFact[] | undefined {
  // A method written on its `def` line (`def run(cb:) = cb.call`, `def run(cb); cb.call; end`) has the body the caller cut out.
  const oneLine = fn.endLine <= fn.line;
  if (oneLine && inlineBody === undefined) return undefined;
  const reader = new Reader(fn, cls, false);
  const statements = oneLine
    ? splitTop(inlineBody!, ";").map((text) => ({ text, line: fn.line, offsets: [0] }))
    : statementsOf(code, fn.line, fn.endLine - 1);
  if (statements.length === 0) return undefined;
  for (const s of statements) reader.statement(s);
  if (!oneLine) doBlockStatements(code, fn, reader);
  const last = statements[statements.length - 1]!;
  reader.implicitReturn(last.text.trim(), last.line);
  const facts = liveValueFlow(reader.facts, [...fn.params.filter((p) => !p.type).map((p) => p.name), ...(reader.usesImplicitBlock ? [BLOCK_ARG] : [])], { bindBases: true, localName: (n) => /^[a-z_]/.test(n), external: (n) => /^[A-Z]/.test(n) });
  return facts.length > 0 ? facts : undefined;
}

/**
 * The module-level constants that hold function values — `HANDLERS = { save: method(:save) }`, `ON_SAVE = method(:save)`
 * — read from the lines outside every method: they are the file's `moduleValueFlow`, which any method of the file
 * (or of a file requiring it) reads by the constant's name.
 */
export function extractRubyModuleValueFlow(code: readonly string[], methods: ReadonlyArray<{ line: number; endLine: number }>): ValueFlowFact[] {
  const inside = new Set<number>();
  for (const m of methods) for (let i = m.line - 1; i < m.endLine && i < code.length; i++) inside.add(i);
  const outside = code.map((l, i) => (inside.has(i) ? "" : l));
  if (!outside.some((l) => /^\s*[A-Z_][A-Z0-9_]*\s*(?:\[[^\]]*\]\s*)?(?:\|\|)?=(?![=~>])/.test(l))) return [];
  const reader = new Reader(null, null, true);
  // The class a statement is written in: `method(:save)` there names its own class method.
  const classAt: Array<string | undefined> = [];
  const stack: Array<{ indent: number; name: string }> = [];
  for (let i = 0; i < outside.length; i++) {
    const line = outside[i] ?? "";
    const open = /^(\s*)(?:class|module)\s+(?:<<\s*\w+|((?:::)?[A-Z]\w*(?:::[A-Z]\w*)*))/.exec(line);
    if (open) stack.push({ indent: open[1]!.length, name: open[2]?.replace(/^.*::/, "") ?? "self" });
    else {
      const end = /^(\s*)end\b/.exec(line);
      if (end && stack.length > 0 && stack[stack.length - 1]!.indent === end[1]!.length) stack.pop();
    }
    classAt[i] = stack.length > 0 ? stack[stack.length - 1]!.name : undefined;
  }
  for (const s of statementsOf(outside, 0, outside.length)) {
    const asg = findAssignment(s.text.trim());
    if (!asg || !/^[A-Z_][A-Z0-9_]*(?:\s*\[|$)/.test(asg.lhs.trim())) continue;
    reader.selfName = classAt[s.line - 1] ?? "";
    reader.assign(reader.targetsOf(asg.lhs), asg.rhs, s.line);
  }
  // A constant's elements are read by its name: bind it as the file's own, then keep what fills a constant.
  const filled = reader.facts.filter((f) => (f.kind === "seed" || f.kind === "copy") && /^[A-Z_]/.test(f.to.name) && !f.to.name.startsWith("%"));
  const binders = new Set<string>();
  const out: ValueFlowFact[] = [];
  for (const f of filled) {
    if (f.kind !== "seed" && f.kind !== "copy") continue;
    if (!binders.has(f.to.name)) { binders.add(f.to.name); out.push({ kind: "copy", from: { name: f.to.name }, to: { name: f.to.name }, line: f.line }); }
    out.push(f);
  }
  return out;
}
