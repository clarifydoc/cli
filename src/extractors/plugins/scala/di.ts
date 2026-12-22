import type { DiBinding, FunctionInfo } from "../../../types/analysis.js";
import type { CallPattern } from "../shared/regex-base.js";
import { codeOf, closeOf, window, continuedBelow, statementsWithLine } from "../shared/code-lines.js";
import { generatorChain, initializerChain } from "./value-chains.js";
export { codeOf, closeOf, window, continuedBelow };

/**
 * Dependency injection as Scala code spells it — Guice / scala-guice / Play
 * module bindings, `@ImplementedBy`, `@Provides` methods, MacWire `wire[…]`,
 * and the injector lookups that type a local or a chained call. Facts only:
 * the linker decides which implementation a call reaches (see `DiBinding`).
 */

// ─── Text helpers ──────────────────────────────────────────────────────────

/** `services.Repo[User]` → `Repo`. */
function bareType(t: string): string {
  return t.trim().replace(/\[.*$/s, "").split(".").pop()!.trim();
}

/** A string literal's contents, or the expression as written. */
function keyValue(raw: string): string {
  const t = raw.trim();
  const str = t.match(/^"([^"]*)"$/);
  return str ? str[1]! : t.replace(/\s+/g, " ");
}

/** A type as written in `[…]` / `classOf[…]`: a (possibly qualified, possibly generic) name. */
const TYPE = String.raw`[A-Za-z_][\w.]*(?:\[[^\[\]]*(?:\[[^\[\]]*\][^\[\]]*)*\])?`;

// ─── Constructor parameter lists ───────────────────────────────────────────

/**
 * The primary constructor's parameter lists, as raw text: everything in the
 * `(…)` groups after the class name — past type parameters, annotations
 * (`@Inject()`) and an access modifier (`private[app]`). An `implicit` /
 * `using` list holds context, not members, and ends the scan.
 */
export function constructorParamLists(lines: string[], startIdx: number, name: string): string[] {
  const { raw, code } = window(lines, startIdx, 30);
  const at = code.search(new RegExp(String.raw`\b${name}\b`));
  if (at < 0) return [];
  let k = at + name.length;
  const skipSpace = (): void => {
    while (k < code.length && /\s/.test(code[k]!)) k++;
  };
  skipSpace();
  if (code[k] === "[") {
    const end = closeOf(code, k);
    if (end < 0) return [];
    k = end;
    skipSpace();
  }
  for (;;) {
    const ann = code.slice(k).match(/^@[\w.]+/);
    if (ann) {
      k += ann[0].length;
      // An annotation's arguments follow its name directly: `@Inject()`.
      if (code[k] === "(") {
        const end = closeOf(code, k);
        if (end < 0) return [];
        k = end;
      }
      skipSpace();
      continue;
    }
    const access = code.slice(k).match(/^(?:private|protected)(?:\s*\[[^\]]*\])?\s*/);
    if (access) {
      k += access[0].length;
      continue;
    }
    break;
  }
  const lists: string[] = [];
  while (code[k] === "(") {
    const end = closeOf(code, k);
    if (end < 0) break;
    const inner = raw.slice(k + 1, end - 1);
    if (/^\s*(?:implicit|using)\b/.test(inner)) break;
    lists.push(inner);
    k = end;
    skipSpace();
  }
  return lists;
}

/** `@Named("stripe")` / `@Named(value = "x")` among a member's annotations → `stripe`. */
export function namedQualifier(decorators: readonly string[] | undefined): string | undefined {
  for (const d of decorators ?? []) {
    const m = d.match(/^(?:[\w.]*\.)?Named\s*\(\s*(?:value\s*=\s*)?([^)]*)\)\s*$/);
    if (m) return keyValue(m[1]!);
  }
  return undefined;
}

// ─── Initializers ──────────────────────────────────────────────────────────

const LOOKUP_RE = new RegExp(
  String.raw`^[A-Za-z_][\w.]*\s*\.\s*(?:instanceOf\s*\[\s*(${TYPE})\s*\]\s*(?:\(\s*\))?|(?:instanceOf|getInstance)\s*\(\s*classOf\s*\[\s*(${TYPE})\s*\]\s*\)|getInstance\s*\(\s*Key\s*\.\s*get\s*\(\s*classOf\s*\[\s*(${TYPE})\s*\]\s*,\s*Names\s*\.\s*named\s*\(([^()]*)\)\s*\)\s*\))$`,
);

/**
 * What an initializer evaluates to, when the source states it: a
 * construction (`new PgRepo(db)`, `new Runnable { … }`), an injector lookup
 * (`injector.instanceOf[Repo]`, `injector.getInstance(classOf[Repo])`, a
 * `Key.get(classOf[Repo], Names.named("x"))` lookup — keyed), MacWire
 * `wire[PgRepo]`, scaldi `inject[Repo]`, `implicitly[Repo]` / `summon[Repo]`,
 * or a cast (`x.asInstanceOf[Repo]`). `Repo(…)` is not read: an `apply` may
 * return anything.
 */
export function scalaInitializerType(rhs: string): { type: string; qualifier?: string } | null {
  const text = rhs.replace(/\/\/.*$/, "").trim();
  const lookup = text.match(LOOKUP_RE);
  if (lookup) {
    const out: { type: string; qualifier?: string } = { type: (lookup[1] ?? lookup[2] ?? lookup[3])! };
    if (lookup[4] !== undefined) out.qualifier = keyValue(lookup[4]);
    return out;
  }
  const typed = text.match(new RegExp(String.raw`^(?:wire|inject|implicitly|summon)\s*\[\s*(${TYPE})\s*\]\s*$`));
  if (typed) return { type: typed[1]! };
  const cast = text.match(new RegExp(String.raw`\.asInstanceOf\s*\[\s*(${TYPE})\s*\]\s*$`));
  if (cast) return { type: cast[1]! };
  const built = text.match(new RegExp(String.raw`^new\s+(${TYPE})`));
  if (built) {
    const code = codeOf(text);
    let k = built[0].length;
    // Argument lists, then an optional anonymous body (left open on this line).
    for (;;) {
      while (/\s/.test(code[k] ?? "")) k++;
      if (code[k] !== "(") break;
      const end = closeOf(code, k);
      if (end < 0) return null;
      k = end;
    }
    const rest = code.slice(k).trim();
    if (rest === "" || rest.startsWith("{") || /^with\b/.test(rest)) return { type: built[1]! };
  }
  return null;
}

/**
 * One entry per name; a name declared again with a different type, key or initializer call is dropped. Generators
 * (`awaited`) keep the first of a name a function binds again: a handler's `result <- …` is read per route.
 */
export function uniqueLocals(entries: NonNullable<FunctionInfo["localTypes"]>): NonNullable<FunctionInfo["localTypes"]> {
  const byName = new Map<string, NonNullable<FunctionInfo["localTypes"]>[number] | null>();
  for (const e of entries) {
    const prev = byName.get(e.name);
    if (prev === undefined) byName.set(e.name, e);
    else if (prev && (prev.type !== e.type || prev.qualifier !== e.qualifier || !!prev.awaited !== !!e.awaited || (!e.awaited && prev.from !== e.from))) byName.set(e.name, null);
  }
  return [...byName.values()].filter((e): e is NonNullable<FunctionInfo["localTypes"]>[number] => e !== null);
}

const LOCAL_RE = /^\s*(?:(?:lazy|implicit|final)\s+)*(?:val|var)\s+([a-zA-Z_]\w*)\s*(?::\s*([^=\s](?:[^=]*[^=\s])?))?\s*(?:=\s*(.*))?$/;

/**
 * Locals whose type the body states — `val r: Repo = …`, `val r = new
 * PgRepo()`, `val r = injector.instanceOf[Repo]` → `FunctionInfo.localTypes`.
 */
export function extractScalaLocalTypes(bodyLines: string[], _fn: { name: string }): NonNullable<FunctionInfo["localTypes"]> {
  const out: NonNullable<FunctionInfo["localTypes"]> = [];
  let called: Set<string> | undefined;
  let code: string[] | undefined;
  for (const [i, statement, last] of statementsWithLine(bodyLines, ["val", "var"])) {
    const m = statement.trimEnd().match(LOCAL_RE);
    if (!m) continue;
    const chained = last && !m[2] && initializerMayChain(m[3])
      ? initializerChain([codeOf(m[3]!), ...(code ??= bodyLines.map(codeOf)).slice(i + 1, i + INITIALIZER_LINES)].join("\n"))
      : null;
    if (chained) {
      if (!(called ??= bareCalled(bodyLines)).has(m[1]!)) out.push({ name: m[1]!, type: "", from: chained });
      continue;
    }
    if (m[3] === "" || (last && m[3] && continuedBelow(bodyLines, i))) continue;
    const declared = m[2]?.trim();
    if (declared) {
      const entry: { name: string; type: string; qualifier?: string } = { name: m[1]!, type: declared };
      const q = m[3] ? scalaInitializerType(m[3])?.qualifier : undefined;
      if (q) entry.qualifier = q;
      out.push(entry);
      continue;
    }
    const inferred = m[3] ? scalaInitializerType(m[3]) : null;
    if (inferred) out.push({ name: m[1]!, ...inferred });
    else if (m[3] && last) {
      const from = initializerCall(m[3]);
      // A name the body also calls bare (`pick(x)` beside `val pick = …` in another branch) is not one local: the
      // function's locals are flat, so the value would hide the function the other call reaches.
      if (from && !(called ??= bareCalled(bodyLines)).has(m[1]!)) out.push({ name: m[1]!, type: "", from });
      else if (!from) {
        const read = initializerRead(m[3]);
        if (read && !(called ??= bareCalled(bodyLines)).has(m[1]!)) out.push({ name: m[1]!, type: "", from: read, member: true });
      }
    }
  }
  for (let i = 0; i < bodyLines.length; i++) {
    if (!bodyLines[i]!.includes("<-")) continue;
    const generated = generatorLocal(code ??= bodyLines.map(codeOf), i);
    if (generated) out.push(generated);
  }
  return uniqueLocals(out);
}

/** How many lines a local's initializer is read over (`initializerChain`). */
const INITIALIZER_LINES = 60;

/** Whether an initializer's first line (empty: it starts on the next) may open a chain of calls or a for-comprehension. */
function initializerMayChain(first: string | undefined): boolean {
  return first === "" || (!!first && /^(?!(?:new|if|try|throw|while|do)\b)[A-Za-z_]/.test(first));
}

/**
 * The class a field's initializer applies: `Stat[String]("id")`, `Club(1)` → `Stat`, `Club` — the one call of a
 * capitalised name, nothing after it. The type of a case class's or companion's `apply`, which this reading takes for the class.
 */
export function scalaAppliedType(rhs: string): string | null {
  return wholeCall(rhs, /^([A-Z]\w*)\s*(?:\[(?:[^\[\]]|\[[^\]]*\])*\])?\s*\(/)?.[1] ?? null;
}

/**
 * The type a factory call's head states: `NonEmptyList.of[Column[_]](` → `NonEmptyList[Column[_]]`, `Chain.of(` → `Chain`. By
 * convention `Type.of[A](…)` builds a `Type[A]`; the call may wrap over lines, and a chain after it is the caller's check
 * (`continuedBelow`). Core keeps the type for an overload's argument only, as any member's declared type.
 */
export function scalaFactoryType(rhs: string): string | null {
  const m = /^([A-Z]\w*)\s*\.\s*of\s*(?:\[((?:[^\[\]]|\[(?:[^\[\]]|\[[^\]]*\])*\])*)\])?\s*\(/.exec(rhs.replace(/\/\/.*$/, "").trim());
  return m ? (m[2] ? `${m[1]}[${m[2]}]` : m[1]!) : null;
}

/** The head match of `rhs` (comment stripped) when the whole text is exactly one call opened by `head`'s last character; else null. */
function wholeCall(rhs: string, head: RegExp): RegExpExecArray | null {
  const text = rhs.replace(/\/\/.*$/, "").trim();
  const m = head.exec(text);
  if (!m) return null;
  return closeOf(codeOf(text), m[0].length - 1) === text.length ? m : null;
}

/** The names the lines call bare (`name(`, `name[`; not `.name(`), read once. */
function bareCalled(lines: readonly string[]): Set<string> {
  const names = new Set<string>();
  for (const line of lines) for (const m of line.matchAll(/(?<![\w.])([A-Za-z_]\w*)\s*[([]/g)) names.add(m[1]!);
  return names;
}

/**
 * A local initialized by one method call (`val c = RClub.as("c")`, `val n = league.size(x)`): the call, spelled as a chain
 * with empty arguments (`RClub.as()`), for the linker to type the local by the callee's declared result. A capitalised
 * callee is no read (`Club(1)` is a construction or an `apply`, which may return anything), nor is anything after the call.
 */
function initializerCall(rhs: string): string | null {
  const m = wholeCall(rhs, /^((?:[A-Za-z_]\w*\s*\.\s*)*[a-z_]\w*)\s*\(/);
  return m ? `${m[1]!.replace(/\s+/g, "")}()` : null;
}

/**
 * A local initialized by a member read and nothing else (`val c = RClub.T`, `val l = club.league`): the path as written,
 * for the linker to type the local by the declared type of the member it ends on (`localTypes[].member`). A name alone
 * is no read; a path the project does not declare (`scala.math.Pi`) types nothing.
 */
function initializerRead(rhs: string): string | null {
  const text = rhs.replace(/\/\/.*$/, "").trim();
  if (!/^[A-Za-z_]\w*(?:[^\S\r\n]*\.[^\S\r\n]*[A-Za-z_]\w*)+$/.test(text)) return null;
  const path = text.replace(/\s+/g, "");
  return LITERAL_HEADS.has(path.slice(0, path.indexOf("."))) ? null : path;
}

/** Heads a member-read initializer never starts with: `super` and the literals are no value the project declares. */
const LITERAL_HEADS: ReadonlySet<string> = new Set(["super", "null", "true", "false"]);

const GENERATOR_RE = /^[^\S\r\n]*(?:for\s*[({]\s*)?([a-z]\w*)[^\S\r\n]*<-/;

/** How many lines a generator's call may run over: its arguments wrap, a body does not. */
const GENERATOR_LINES = 12;

/**
 * A local a for-comprehension generator over one call binds (`res <- league.update(club)`, the call or its arguments on
 * following lines too): the name is bound to what the call's effect holds, so the local is stated as that call,
 * awaited (`F[TransferResult]` → `TransferResult`, per `asyncResultTypes`). A generator over anything else (a collection,
 * a chain of calls no `attempt` ends, a pattern) states nothing (`generatorChain`).
 */
function generatorLocal(code: readonly string[], at: number): NonNullable<FunctionInfo["localTypes"]>[number] | null {
  const m = GENERATOR_RE.exec(code[at]!);
  const from = m && generatorChain(code.slice(at, at + GENERATOR_LINES).join("\n").slice(m[0].length));
  return from ? { name: m[1]!, type: "", from, awaited: true } : null;
}

// ─── Registrations ─────────────────────────────────────────────────────────

interface ChainCall {
  name: string;
  typeArg: string | null;
  args: { code: string; raw: string } | null;
}

/** The `.method[T](args)` chain starting at `k`. */
function chainFrom(code: string, raw: string, k: number): ChainCall[] {
  const out: ChainCall[] = [];
  for (;;) {
    const m = code.slice(k).match(/^\s*\.\s*([a-zA-Z_]\w*)\s*/);
    if (!m) return out;
    k += m[0].length;
    const call: ChainCall = { name: m[1]!, typeArg: null, args: null };
    if (code[k] === "[") {
      const end = closeOf(code, k);
      if (end < 0) return out;
      call.typeArg = code.slice(k + 1, end - 1).trim();
      k = end;
      while (/[ \t]/.test(code[k] ?? "")) k++;
    }
    if (code[k] === "(") {
      const end = closeOf(code, k);
      if (end < 0) return out;
      call.args = { code: code.slice(k + 1, end - 1), raw: raw.slice(k + 1, end - 1) };
      k = end;
    }
    out.push(call);
  }
}

/** `classOf[Impl]` → Impl. */
function classOfArg(args: string): string | null {
  const m = args.match(new RegExp(String.raw`^\s*classOf\s*\[\s*(${TYPE})\s*\]\s*$`));
  return m ? bareType(m[1]!) : null;
}

/** `new Impl(…)` as a whole argument → Impl. */
function constructedArg(args: string): string | null {
  const t = scalaInitializerType(args);
  return t && /^\s*new\b/.test(args) ? bareType(t.type) : null;
}

/**
 * Guice `bind(classOf[I]).to(classOf[Impl])`, scala-guice / Play
 * `bind[I].to[Impl]`, `.toInstance(new Impl(…))`; `annotatedWith(Names.named
 * ("x"))` / `annotatedWithName("x")` / `qualifiedWith("x")` key it.
 */
function guiceBind(lines: string[], i: number, at: number): DiBinding | null {
  const { raw, code } = window(lines, i, 12);
  const head = code.slice(at).match(new RegExp(String.raw`^bind\s*(?:\[\s*(${TYPE})\s*\]|\(\s*classOf\s*\[\s*(${TYPE})\s*\]\s*\))`));
  if (!head) return null;
  const service = bareType((head[1] ?? head[2])!);
  let impl: string | null = null;
  let qualifier: string | undefined;
  for (const c of chainFrom(code, raw, at + head[0].length)) {
    if (c.name === "to") impl = c.typeArg ? bareType(c.typeArg) : c.args ? classOfArg(c.args.code) ?? constructedArg(c.args.raw) : null;
    else if (c.name === "toInstance" && c.args) impl = constructedArg(c.args.raw);
    else if (c.name === "annotatedWithName" || (c.name === "qualifiedWith" && !c.typeArg)) {
      if (c.args) qualifier = keyValue(c.args.raw);
    } else if (c.name === "annotatedWith" && c.args) {
      const named = c.args.raw.match(/Names\s*\.\s*named\s*\(([^()]*)\)/);
      qualifier = named ? keyValue(named[1]!) : c.args.raw.trim();
    }
  }
  if (!impl || (impl === service && !qualifier)) return null;
  const b: DiBinding = { service, implementation: impl, line: i + 1, via: "bind" };
  if (qualifier) {
    b.qualifier = qualifier;
    b.keyedOnly = true;
  }
  return b;
}

/** The annotations on the lines directly above `i` and leading line `i`, joined. */
function annotationsAt(lines: string[], i: number): string {
  const parts: string[] = [];
  for (let j = i - 1; j >= 0 && i - j <= 6; j--) {
    const t = lines[j]!.trim();
    if (t.startsWith("//") || t.startsWith("*") || t.startsWith("/*")) continue;
    if (!t.startsWith("@")) break;
    parts.unshift(t);
  }
  parts.push(lines[i]!.match(/^\s*((?:@[\w.]+(?:\([^)]*\))?\s*)*)/)?.[1] ?? "");
  return parts.join(" ");
}

/** `@ImplementedBy(classOf[Impl]) trait I` → {I → Impl}, a default any real binding overrides. */
function implementedBy(lines: string[], i: number, name: string): DiBinding | null {
  const m = annotationsAt(lines, i).match(new RegExp(String.raw`@(?:[\w.]*\.)?ImplementedBy\s*\(\s*classOf\s*\[\s*(${TYPE})\s*\]\s*\)`));
  if (!m) return null;
  const impl = bareType(m[1]!);
  return impl === name ? null : { service: name, implementation: impl, line: i + 1, via: "@ImplementedBy", ifAbsent: true };
}

/**
 * A Guice provider method `@Provides def repo(db: Db): UserRepo = new
 * PgRepo(db)` → {UserRepo → PgRepo} (keyed by its `@Named`), and a MacWire
 * binding `lazy val repo: UserRepo = wire[PgRepo]` → {UserRepo → PgRepo}.
 */
function declaredFactory(lines: string[], i: number): DiBinding | null {
  const code = codeOf(lines[i]!);
  const wire = code.match(new RegExp(String.raw`^\s*(?:(?:private|protected|override|lazy|final|implicit)\s+)*val\s+\w+\s*:\s*(${TYPE})\s*=\s*wire\s*\[\s*(${TYPE})\s*\]\s*$`));
  if (wire) {
    const service = bareType(wire[1]!);
    const impl = bareType(wire[2]!);
    return service === impl ? null : { service, implementation: impl, line: i + 1, via: "wire" };
  }
  const annotations = annotationsAt(lines, i);
  if (!/@(?:[\w.]*\.)?Provides\b/.test(annotations)) return null;
  const def = code.match(new RegExp(String.raw`\bdef\s+\w+\s*(?:\[[^\]]*\])?\s*(?:\([^)]*\)\s*)*:\s*(${TYPE})\s*=\s*(.*)$`));
  if (!def) return null;
  // The body: the rest of the line, or the next line for `= {` / a wrapped `=`.
  let body = lines[i]!.slice(def.index! + def[0].length - def[2]!.length).trim();
  if (body === "" || body === "{") body = (lines[i + 1] ?? "").trim();
  const impl = /^new\b/.test(body) ? constructedArg(body.replace(/\s*}\s*$/, "")) : null;
  const service = bareType(def[1]!);
  if (!impl) return null;
  const qualifier = namedQualifier([...annotations.matchAll(/@([\w.]+(?:\([^)]*\))?)/g)].map((a) => a[1]!));
  if (impl === service && !qualifier) return null;
  const b: DiBinding = { service, implementation: impl, line: i + 1, via: "@Provides" };
  if (qualifier) {
    b.qualifier = qualifier;
    b.keyedOnly = true;
  }
  return b;
}

const TRAIT_OR_CLASS_RE = /^\s*(?:@[\w.]+(?:\([^)]*\))?\s*)*(?:(?:sealed|abstract|private|protected|final)\s+)*(?:trait|class)\s+([A-Z]\w*)/;

/** Every container registration in a Scala file → `FileAnalysis.diBindings`. */
export function extractScalaDiBindings(lines: string[]): DiBinding[] {
  const out: DiBinding[] = [];
  const push = (b: DiBinding | null): void => {
    if (b) out.push(b);
  };
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    if (raw.trimStart().startsWith("//")) continue;
    const code = codeOf(raw);
    if (code.includes("bind")) {
      for (const m of code.matchAll(/(?<![\w.])bind\s*[[(]/g)) push(guiceBind(lines, i, m.index!));
    }
    if (code.includes("wire") || code.includes("def ")) push(declaredFactory(lines, i));
    const decl = code.match(TRAIT_OR_CLASS_RE);
    if (decl && (code.includes("ImplementedBy") || (lines[i - 1] ?? "").includes("ImplementedBy") || (lines[i - 2] ?? "").includes("ImplementedBy"))) {
      push(implementedBy(lines, i, decl[1]!));
    }
  }
  return out;
}

// ─── Lookups chained into a call ───────────────────────────────────────────

/**
 * `injector.instanceOf[Repo].find(…)`, `injector.instanceOf(classOf[Repo])
 * .find(…)`, `injector.getInstance(classOf[Repo]).find(…)` — the receiver is
 * what the lookup names. A paren-less call (`….loadAll`) is invisible to the
 * call scan and stays so.
 */
export const scalaDiCallPatterns: CallPattern[] = [
  {
    pattern: new RegExp(String.raw`\b([A-Za-z_]\w*)\s*\.\s*instanceOf\s*\[\s*(${TYPE})\s*\]\s*(?:\(\s*\))?\s*\.\s*([a-zA-Z_]\w*)\s*\(`),
    buildName: (m) => ({ name: `${m[1]}.instanceOf[${m[2]}].${m[3]}`, leafName: m[3]!, receiverType: m[2]! }),
  },
  {
    pattern: new RegExp(String.raw`\b([A-Za-z_]\w*)\s*\.\s*(instanceOf|getInstance)\s*\(\s*classOf\s*\[\s*(${TYPE})\s*\]\s*\)\s*\.\s*([a-zA-Z_]\w*)\s*\(`),
    buildName: (m) => ({ name: `${m[1]}.${m[2]}(classOf[${m[3]}]).${m[4]}`, leafName: m[4]!, receiverType: m[3]! }),
  },
];
