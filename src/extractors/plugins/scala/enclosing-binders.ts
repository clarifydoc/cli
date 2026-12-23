import type { CallInfo, ClassInfo, FunctionInfo } from "../../../types/analysis.js";

/** The file's lines, comments and the literal parts of strings blanked. */
export interface CodeView {
  lines: string[];
}

/**
 * What the functions written around a function bind where it stands, as a parameter, a value, a lambda's parameter, a
 * pattern or a generator (`.map(squad => new Bench { def size = squad.count })`): inside it the bare name is that value,
 * no getter of the class. A binder whose scope closed above `fn` (`rows.map(name => name.trim)`) binds nothing there.
 * Each enclosing function's binders are read once, and each one's scope once; the innermost one counts.
 */
export function bindersAround(code: CodeView, starts: readonly number[], fns: readonly FunctionInfo[]): Binders {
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
        const kind = m[1] || m[2] ? "value" : m[0] === "<-" ? "generator" : "lambda";
        for (const name of m[1] ? [m[1]] : m[2] ? patternNames(m[2]) : boundNames(code.lines[line - 1]!.slice(Math.max(0, m.index! - MAX_PATTERN), m.index!))) {
          const same = byName.get(name);
          if (same) same.push({ at, kind });
          else byName.set(name, [{ at, kind }]);
        }
      }
    }
    return byName;
  };
  /** The nearest binder of `name` in `fn` whose scope holds a place between `from` and `to`. */
  const nearestIn = (fn: FunctionInfo, name: string, from: number, to: number): Binder | undefined => {
    const limit = starts[fn.endLine] ?? Infinity;
    let nearest: Binder | undefined;
    for (const binder of bindersOf(fn).get(name) ?? []) {
      if (binder.at >= to) break;
      if ((binder.end ??= scopeEnd((text ??= code.lines.join("\n")), binder, limit)) > from) nearest = binder;
    }
    return nearest;
  };
  const binding = (fn: FunctionInfo, name: string): Binding | undefined => {
    const at = starts[fn.line - 1]!;
    for (let outer = around.get(fn); outer; outer = around.get(outer)) {
      const nearest = nearestIn(outer, name, at, at);
      if (nearest) return { by: outer, kind: nearest.kind };
      if (outer.params.some((p) => p.name === name)) return { by: outer, kind: "parameter" };
    }
    return undefined;
  };
  const bindsAt = (fn: FunctionInfo, name: string, call: CallInfo): boolean => {
    const line = starts[call.line - 1];
    if (line === undefined) return false;
    // A call without a column stands somewhere on its line.
    const from = line + (call.column ?? 0);
    return nearestIn(fn, name, from, call.column === undefined ? line + code.lines[call.line - 1]!.length : from) !== undefined;
  };
  return { outer: (fn) => around.get(fn), binding, bindsAt };
}

/** The functions around each function of a file, and what they bind where it stands. */
export interface Binders {
  outer(fn: FunctionInfo): FunctionInfo | undefined;
  /** The nearest binding of `name` a function around `fn` makes, seen from `fn`. */
  binding(fn: FunctionInfo, name: string): Binding | undefined;
  /** Whether `fn` binds `name` itself, as a value, a lambda's parameter, a pattern or a generator, where it makes `call`. */
  bindsAt(fn: FunctionInfo, name: string, call: CallInfo): boolean;
}

interface Binding {
  by: FunctionInfo;
  kind: Binder["kind"] | "parameter";
}

/**
 * States on `fn`, as locals of its own (`FunctionInfo.localTypes`), the typed parameters and values of the functions around
 * it that its calls are made on: in `def apply(store: Store) = new Ledger { def total() = store.sum() }` the instance's
 * `total` closes over `store`. Nearer is a name `fn` binds itself where it makes a call on it (`Binders.bindsAt`), a value the
 * instance around it declares (`members`, typed with the locals of the function building it) or a field of a class written
 * inside the binding function; a name a lambda or a pattern binds, or typed by a type parameter, states nothing.
 */
export function captureTypes(fn: FunctionInfo, owner: ClassInfo | undefined, around: Binders, members: ReadonlySet<string>): void {
  if (!around.outer(fn)) return;
  const own: ReadonlySet<string> = new Set([...fn.params.map((p) => p.name), ...(fn.localTypes ?? []).map((l) => l.name)]);
  // Bound nearer at one call, the name is typed for none: the type would be read at each.
  const nearer = new Set(fn.calls.map((c) => ({ c, head: headOf(c.name) })).filter(({ c, head }) => c.name !== head && around.bindsAt(fn, head, c)).map((x) => x.head));
  const seen = new Set([...own, ...nearer]);
  const heads = fn.calls.flatMap((c) => (c.name.includes(".") ? [headOf(c.name)] : []));
  const captured: NonNullable<FunctionInfo["localTypes"]> = [];
  // The list grows: a value typed by its initializer (`val pool = store.pool()`) needs what heads that.
  for (const name of heads) {
    if (seen.has(name)) continue;
    seen.add(name);
    const bound: Binding | undefined = members.has(name) ? { by: around.outer(fn)!, kind: "value" } : around.binding(fn, name);
    if (!bound || (owner && owner.line > bound.by.line && owner.properties.some((p) => p.name === name))) continue;
    if (bound.kind === "parameter") {
      const type = bound.by.params.find((p) => p.name === name)?.type;
      if (type && !bound.by.typeParameterNames?.includes(type)) captured.push({ name, type });
    } else if (bound.kind !== "lambda") {
      const local = bound.by.localTypes?.find((l) => l.name === name);
      const from = local?.from && headOf(local.from);
      // The initializer is read where the value is bound: a name `fn` binds nearer means something else there.
      if (!local || (from && (own.has(from) || nearer.has(from) || (around.binding(fn, from)?.by.line ?? 0) > bound.by.line))) continue;
      captured.push({ ...local });
      if (from) heads.push(from);
    }
  }
  if (captured.length > 0) fn.localTypes = [...(fn.localTypes ?? []), ...captured];
}

/** The first name of a path or a chain: `store` of `store.transact`, `repo` of `repo.find().save`. */
const headOf = (name: string): string => /^\w*/.exec(name)![0];

/** One place a name is bound: the offset of its `val`, `=>` or `<-`, and where its scope ends once asked for. */
interface Binder {
  at: number;
  kind: "value" | "lambda" | "generator";
  end?: number;
}

/** What binds names on a line: `val squad`, a pattern (`val (squad, n) =`, `val Some(squad) =`), `… =>`, `… <-`. */
const BINDING_MARK = /\b(?:val|var)\s+(?:([A-Za-z_]\w*)(?![\w.]*\()|([\w.]*\([^=\n]*))|=>|<-/g;

/** How far before its arrow a pattern or a parameter list is read (characters). */
const MAX_PATTERN = 300;

/** The names a pattern binds: `squad` and `n` of `(squad, n: Int)`, `squad` of `Some(squad)`. */
const patternNames = (written: string): string[] => [...written.matchAll(/(?<![\w$.])([a-z_]\w*)(?![\w$.(])/g)].map((m) => m[1]!);

/** One typed parameter without parentheses, up to its arrow: `{ squad: Squad =>`, `{ implicit request: Request[Json] =>`. */
const TYPED_PARAMETER = /(?:[{(]\s*|\bimplicit\s+)([a-z_]\w*)\s*:\s*[A-Za-z_][\w.]*(?:\[[^{}()]*\])?\s*$/;

/** The names the pattern or the parameters ending `before` an arrow bind: `squad`, `(a, b: Int)`, `squad: Squad`, `case Some(squad) if …`. */
function boundNames(before: string): string[] {
  const clause = before.lastIndexOf("case ");
  const list = /\(([^()]*)\)\s*$/.exec(before);
  const written = clause >= 0 && !before.includes("=>", clause) ? before.slice(clause + 5).split(/\sif\s/, 1)[0]!
    : list ? list[1]!
    : (TYPED_PARAMETER.exec(before)?.[1] ?? /[A-Za-z_]\w*\s*$/.exec(before)?.[0]) ?? "";
  return patternNames(written);
}

/**
 * The offset a binder's scope ends at, at most `limit`: a value's and a block's or argument's lambda with the bracket around
 * it, a `case` clause's with the next clause, a generator's with the body of its comprehension.
 */
function scopeEnd(text: string, binder: Binder, limit: number): number {
  if (binder.kind !== "generator") return closingFrom(text, binder.at, limit, binder.kind === "lambda" ? (k) => clauseAt(text, k) : undefined);
  // Past the generators' own bracket, `yield`, then the body: one expression.
  let k = closingFrom(text, binder.at, limit) + 1;
  while (k < limit && /\s/.test(text[k] ?? "x")) k++;
  if (text.startsWith("yield", k)) k += 5;
  while (k < limit && /\s/.test(text[k] ?? "x")) k++;
  return closingFrom(text, k, limit, (at) => text[at] === "\n" && !/^\s*\./.test(text.slice(at, at + 200)));
}

/** Whether a `case` clause starts at `k`. */
function clauseAt(text: string, k: number): boolean {
  return text[k] === "c" && text.startsWith("case ", k) && /\s/.test(text[k - 1] ?? "");
}

/** The offset of the bracket closing around `at`, or of the first place beside it (in no bracket opened since) that `stops` the walk, at most `limit`. */
function closingFrom(text: string, at: number, limit: number, stops?: (k: number) => boolean): number {
  let depth = 0;
  for (let k = at; k < limit && k < text.length; k++) {
    const c = text[k]!;
    if (c === "{" || c === "(" || c === "[") depth++;
    else if (c === "}" || c === ")" || c === "]") {
      if (--depth < 0) return k;
    } else if (depth === 0 && stops?.(k)) return k;
  }
  return Math.min(limit, text.length);
}
