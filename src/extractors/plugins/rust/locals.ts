import type { FunctionInfo, ParamInfo } from "../../../types/analysis.js";
import { rustBodyLines } from "./lexicon.js";
import { AliasFlow } from "../shared/alias-flow.js";

type LocalTypes = NonNullable<FunctionInfo["localTypes"]>;

/** Lowercase words a `let` may be assigned that name no value of ours. */
const RUST_VALUE_WORDS: ReadonlySet<string> = new Set(["self", "true", "false", "super", "crate"]);

/** A write to a name that starts a statement or follows a brace: `p = Garage::new()`, `p += 1`. */
const WRITE = /(?:^|[{}])\s*([a-z_]\w*)\s*((?:[-+*/%&|^]|<<|>>)?)=(?![=>])\s*(.*)$/;
const WRITE_LINE = /(?:^|[{}])\s*[a-z_]\w*\s*(?:[-+*/%&|^]|<<|>>)?=(?![=>])/;

/** `let [mut] name[: Type] = rhs` — the rest after `=` is read separately. */
const LET_RE = /\blet\s+(?:mut\s+)?([A-Za-z_]\w*)\s*(?::\s*([^=;]+?))?\s*(?:=\s*(.*))?$/;
/** Any other binding the body makes: `let (a, b)`, `if let Some(x)`, `for x in`, `|x, y|`. */
const PATTERN_BINDINGS: RegExp[] = [
  /\blet\s+(?:mut\s+)?([(\[{&][^=]*|[A-Z]\w*(?:::\w+)*\s*[({][^=]*)=/g,
  /\bfor\s+(.+?)\s+in\b/g,
  /\|([^|]*)\|/g,
];
/** An initializer that is another name's value: the name, a reference to it, its clone or its handle (`Arc::clone(&club)`). */
const ALIASED = /^(?:(?:&\s*(?:mut\s+)?)?([a-z_]\w*)(?:\.clone\(\))?|(?:std::(?:sync|rc)::)?(?:Arc|Rc)::(?:clone|downgrade)\(\s*&?\s*([a-z_]\w*)\s*\))\s*$/;
/** A value of the type its place asks for (`Default::default()`, in a wrapper or borrowed as well): it says none. */
const TYPED_BY_PLACE = /^(?:&\s*(?:mut\s+)?)?(?:(?:std::(?:sync|rc|boxed)::)?(?:Arc|Rc|Box)::new\(\s*)?(?:(?:std|core)::default::)?Default::default\s*\(/;
/** Wrappers whose `::new(x)` is a value of x's type as far as member calls go (auto-deref). */
const DEREF_WRAPPERS = /^(?:std::(?:sync|rc)::|std::boxed::)?(?:Arc|Rc|Box)::new\((.*)\)$/s;

/**
 * Locals whose type the body states:
 *
 *   let r: Arc<dyn UserRepo> = …            → Arc<dyn UserRepo> (the declared type wins)
 *   let r = PgRepo::new(…) / ::default()    → PgRepo (`?`, `.unwrap()`, `.expect(…)` allowed after)
 *   let r = PgRepo { dsn };                 → PgRepo
 *   let r = Arc::new(PgRepo::new(…));       → PgRepo (Arc/Rc/Box deref to it)
 *
 * Types are kept as written (`Arc<dyn UserRepo>`, `crate::repo::PgRepo`,
 * `Self` — the impl pass resolves `Self` and generic parameters). A name
 * bound again with another or an unknown type (`let r = r.inner();`, a
 * `for`/`if let`/closure binding of the same name), or shadowing a parameter
 * of another type, is left out — which binding a call sees cannot be told.
 */
export function extractRustLocalTypes(bodyLines: string[], params: readonly ParamInfo[]): LocalTypes {
  const seen = new Map<string, Set<string>>();
  const unknown = new Set<string>();
  // `let m = upgrade_manager(x)?;` — typed later through the callee's declared return type.
  const fromCalls = new Map<string, Map<string, { from: string; awaited: boolean }>>();
  // `let q = &p;`: the name another name was assigned from, for the linker to type.
  const aliasFroms = new Map<string, Set<string>>();
  const aliasBinds = new Map<string, number>();
  // The bindings of every name in text order, so an alias of a name bound more than once takes the one before it.
  const flow = new AliasFlow();
  for (const p of params) if (p.type) flow.bind(p.name, p.type);
  const record = (name: string, type: string | null, scoped = false): void => {
    if (name === "_" || name === "self") return;
    flow.bind(name, type === null ? null : type.replace(/\s+/g, " ").trim(), false, scoped);
    if (type === null) { unknown.add(name); return; }
    let set = seen.get(name);
    if (!set) seen.set(name, (set = new Set()));
    set.add(type.replace(/\s+/g, " ").trim());
  };

  const code = rustBodyLines(bodyLines);
  for (const line of code) {
    if (!line.includes("let") && !line.includes("for") && !line.includes("|") && !WRITE_LINE.test(line)) {
      // Binds nothing, but may open or close a block the alias flow follows.
      if (line.includes("{") || line.includes("}")) flow.advance(line);
      continue;
    }
    const statements = line.split(";");
    for (const [at, statement] of statements.entries()) {
      // A `;` ends it on this line; the last piece may go on below (`let club = league` / `.clubs.first()`).
      const ended = at < statements.length - 1;
      const m = LET_RE.exec(statement);
      // A write at the statement's start or after `{` / `}`: `p = Garage::new()`, `if c { p = Garage::new()`.
      const write = WRITE.exec(statement);
      let advanced = 0;
      const upto = (i: number): void => { flow.advance(statement.slice(advanced, i)); advanced = i; };
      if (m) upto(m.index);
      if (m && !/\b(?:if|while)\s+let\b/.test(statement.slice(0, m.index + 3))) {
        const value = m[3] !== undefined && !TYPED_BY_PLACE.test(m[3]) ? m[3] : undefined;
        const stated = m[2] ? m[2].trim() : value !== undefined ? initializerType(value) : null;
        const call = !stated && value !== undefined ? initializerCall(value) : null;
        const alias = ended && !stated && value !== undefined ? ALIASED.exec(value)?.slice(1).find(Boolean) : undefined;
        if (alias && alias !== m[1] && !RUST_VALUE_WORDS.has(alias)) {
          (aliasFroms.get(m[1]!) ?? aliasFroms.set(m[1]!, new Set()).get(m[1]!)!).add(alias);
          aliasBinds.set(m[1]!, (aliasBinds.get(m[1]!) ?? 0) + 1);
          flow.alias(m[1]!, alias);
          flow.bind(m[1]!, null, false, true);
        } else if (call) {
          flow.bind(m[1]!, null, false, true);
          const calls = fromCalls.get(m[1]!) ?? fromCalls.set(m[1]!, new Map()).get(m[1]!)!;
          calls.set(`${call.awaited ? "?" : ""}${call.from}`, call);
        } else record(m[1]!, stated, true);
      }
      for (const re of PATTERN_BINDINGS) {
        re.lastIndex = 0;
        let b: RegExpExecArray | null;
        while ((b = re.exec(statement)) !== null) {
          for (const id of b[1]!.matchAll(/\b([a-z_]\w*)\b/g)) {
            if (id[1] !== "mut" && id[1] !== "ref") record(id[1]!, null);
          }
        }
      }
      if (write) {
        upto(write.index + write[0].indexOf(write[1]!));
        flow.bind(write[1]!, write[2] || TYPED_BY_PLACE.test(write[3]!) ? null : initializerType(write[3]!));
      }
      upto(statement.length);
      if (ended) flow.terminate();
      const iflet = /\b(?:if|while)\s+let\s+(.+?)=/.exec(statement);
      if (iflet) for (const id of iflet[1]!.matchAll(/\b([a-z_]\w*)\b/g)) if (id[1] !== "mut" && id[1] !== "ref") record(id[1]!, null);
    }
  }

  const out: LocalTypes = [];
  for (const [name, calls] of fromCalls) {
    // A stated type wins; a binding the walk could not type hides them all. A
    // parameter it shadows does not (`let m = upgrade(m)?;` is how Rust rebinds
    // a value to use it: the calls on the name come after).
    if (seen.has(name) || unknown.has(name)) continue;
    for (const c of calls.values()) out.push(c.awaited ? { name, type: "", from: c.from, awaited: true } : { name, type: "", from: c.from });
  }
  const text = code.join("\n");
  for (const [name, heads] of aliasFroms) {
    if (heads.size !== 1 || seen.has(name) || unknown.has(name) || fromCalls.has(name) || params.some((p) => p.name === name)) continue;
    // Nothing assigns the name again (`q = other;`, `q += 1`); the only `name =` is its own `let`.
    const assigned = text.match(new RegExp(`(?<![\\w.>!<=])${name}\\s*(?:[-+*/%&|^]|<<|>>)?=(?!=)`, "g"))?.length ?? 0;
    if (assigned !== aliasBinds.get(name)) continue;
    // A head bound more than once: the binding before the alias, when it states a type.
    const head = [...heads][0]!;
    const flowed = flow.typeOf(name);
    const besideParameter = flow.bindings(head) === 2 && params.some((p) => p.name === head && p.type);
    if (flowed || (flowed === null && !besideParameter)) {
      if (flowed) out.push({ name, type: flowed });
      continue;
    }
    out.push({ name, type: "", aliasOf: head });
  }
  for (const [name, types] of seen) {
    // Bound again by a call: which binding a later call sees cannot be told.
    if (unknown.has(name) || types.size !== 1 || fromCalls.has(name)) continue;
    const type = [...types][0]!;
    const param = params.find((p) => p.name === name);
    if (param && param.type !== type) continue;
    out.push({ name, type });
  }
  return out;
}

/** An initializer without the `;` that ends it. A blanked string is a run of spaces, so no pattern may retry inside one. */
function statementText(rhs: string): string {
  const text = rhs.trim();
  return text.endsWith(";") ? text.slice(0, -1).trimEnd() : text;
}

/** The type a `let` initializer constructs, or null when it does not plainly construct one. */
export function initializerType(rhs: string): string | null {
  let text = statementText(rhs);
  // Unwrapping a constructor's Result/Option keeps the constructed type.
  text = text.replace(/(?:\?|\.unwrap\(\)|\.expect\([^()]*\))$/, "").trim();
  const wrapped = DEREF_WRAPPERS.exec(text);
  if (wrapped) text = wrapped[1]!.trim();
  const ctor = /^((?:[A-Za-z_]\w*::)*[A-Z]\w*)(?:::<[^>]*>)?::(?:new|default)\s*\((.*)$/s.exec(text);
  // The whole initializer is the call — its argument list closes at the end,
  // or continues on the next lines.
  if (ctor && closesAtEndOrNever(ctor[2]!, "(", ")")) return ctor[1]!;
  const lit = /^((?:[A-Za-z_]\w*::)*[A-Z]\w*)\s*\{(.*)$/s.exec(text);
  if (lit && closesAtEndOrNever(lit[2]!, "{", "}")) return lit[1]!;
  // A tuple struct built by its name (`Html(body)`), a unit struct (`Squad`), an enum variant (`Status::Active`
  // is a `Status`).
  const tuple = /^((?:[a-z_]\w*::)*[A-Z]\w*)\s*\((.*)$/s.exec(text);
  if (tuple && closesAtEndOrNever(tuple[2]!, "(", ")")) return tuple[1]!;
  const unit = /^((?:[a-z_]\w*::)*[A-Z]\w*)(?:::[A-Z]\w*)?$/.exec(text);
  if (unit) return unit[1]!;
  return null;
}

/** `text` follows an opening bracket: true when that bracket closes at its very end, or not on this line. */
function closesAtEndOrNever(text: string, open: string, close: string): boolean {
  let depth = 1;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === open) depth++;
    else if (text[i] === close && --depth === 0) return text.slice(i + 1).trim() === "";
  }
  return true;
}

/**
 * An initializer that is a call, for `localTypes[].from`: `upgrade_manager(x)?`,
 * `repo.find(id).await?`, `Store::open(&path).unwrap()`. The call is spelled
 * with its arguments (core reads it as a receiver chain); `awaited` when `?`,
 * `.unwrap()` or `.expect(…)` takes the `Ok`/`Some` value out. A borrow of the
 * result (`&mut open_garage()`) answers as the result.
 */
export function initializerCall(rhs: string): { from: string; awaited: boolean } | null {
  let text = statementText(rhs).replace(/^&\s*(?:mut\s+)?/, "");
  const unwrap = /(?:\?|\.unwrap\(\)|\.expect\([^()]*\))$/.exec(text);
  if (unwrap) text = text.slice(0, unwrap.index).trim();
  text = text.replace(/\.await$/, "").trim();
  const m = /^((?:[A-Za-z_]\w*(?:::<[^>]*>)?(?:::|\.))*[A-Za-z_]\w*)\s*\((.*)\)$/s.exec(text);
  if (!m || !closesAtEndOrNever(m[2]! + ")", "(", ")")) return null;
  // A constructor is `initializerType`'s; a macro or a closure call is no initializer to type.
  if (/^[A-Z]/.test(m[1]!) && !m[1]!.includes("::") && !m[1]!.includes(".")) return null;
  // String literals arrive blanked (`"   "`): written as empty, not as runs of spaces.
  return { from: `${m[1]}(${m[2]!.replace(/"\s*"/g, '""')})`, awaited: unwrap !== null };
}
