import type { CallBaseRef, HttpClientRegistration } from "../../../types/analysis.js";
import { blankStringAwareComments, lineIndex } from "../shared/text-scan.js";
import { dartUrlExpr } from "./request-wrappers.js";
import { dartScopes, type DartChain, type DartClass, type DartDecl, type DartScopes } from "./scopes.js";

/**
 * Dio clients a file builds with a base URL — `final Dio _dio = Dio(BaseOptions(baseUrl: 'http://league-api:8080/api/v2'))`,
 * in a field, a constructor, a top-level variable, a local or a getter; the options may sit in a variable of their own.
 * Dio puts the base in front of the path a request names, so `_dio.get('/clubs')` asks for `/api/v2/clubs`.
 *
 * Each client is keyed by what holds it: `ClubApi._dio` for a member of a class (two classes of one file each have
 * their own `_dio`), the bare name for a variable. Every name is read by the file's scopes ([scopes.ts](scopes.ts)):
 * the api-call row carries the key as its `client` only where the nearest declaration of the name is that client. A
 * getter handing the client on (`static Dio get dio => _dio;`) is the client under its own name.
 *
 * Only a base the source states is recorded: a literal, a constant of the same file that is in scope (or named with
 * its class), or an environment value (with the literal it falls back to). A client given a value twice, or whose
 * options' base the file writes later — straight, in a cascade, through a getter or a variable holding it, or on an
 * object it cannot tell — states none. A write to a client of another file is stated as a `rebase`, and core drops
 * that client's base.
 */
export interface DioClients {
  /** Client key → the path of its base (`FileAnalysis.httpClientBases`). */
  bases: Record<string, string>;
  registrations: HttpClientRegistration[];
  /** Clients of other files this one gives another base (`FileAnalysis.httpClientRebases`). */
  rebases: string[];
  /** The client the request at `row`/`col` (0-based; its receiver, or the `.` of a verb on a line of its own) is made through. */
  clientAt(row: number, col: number, receiver: string): string | undefined;
}

const NONE: DioClients = { bases: {}, registrations: [], rebases: [], clientAt: () => undefined };
const memo = new WeakMap<string[], DioClients>();

export function dioClients(lines: string[]): DioClients {
  let found = memo.get(lines);
  if (!found) memo.set(lines, (found = lines.some(concernsClients) ? readClients(lines) : NONE));
  return found;
}

const CLIENT_NAME = /dio|client|http|api/i;
const MEMBER_WRITE = /\.\s*(\w+)\s*(?:\?\?)?=(?![=>])/g;
/** The line builds a client or its options, or writes a member that can be one. */
function concernsClients(line: string): boolean {
  if (line.includes("BaseOptions") || line.includes("Dio(")) return true;
  if (!line.includes("=")) return false;
  for (const m of line.matchAll(MEMBER_WRITE)) if (m[1] === "baseUrl" || m[1] === "options" || /dio/i.test(m[1]!)) return true;
  return false;
}

/** The file being read: its scopes, its text, and what is written to each name. */
interface Source {
  scopes: DartScopes;
  raw: string;
  /** Declaration → the first token of each value it is given after its declaration. */
  writes: Map<DartDecl, number[]>;
  /** Members a constructor takes from its caller. */
  formals: Set<DartDecl>;
}

function readClients(lines: string[]): DioClients {
  const raw = lines.join("\n");
  // Comments and strings (triple-quoted too) blanked, so a bracket or a name in either is none; offsets still hold.
  const code = blankStringAwareComments(
    raw.replace(/'''[\s\S]*?'''|"""[\s\S]*?"""/g, (m) => m.replace(/[^\n]/g, " ")),
    { quotes: "\"'", strings: "blank", stringsEndAtLine: true },
  );
  const scopes = dartScopes(code);
  const { text } = scopes;
  const src: Source = { scopes, raw, writes: new Map(), formals: new Set() };
  for (const f of scopes.formals) {
    const d = scopes.member(f.cls, f.name);
    if (d) src.formals.add(d);
  }

  // Each `Dio(…)` with the declaration holding it. A name the class inherits is a member of its own.
  const inherited = new Map<DartClass, Map<string, DartDecl>>();
  const inheritedOf = (tok: number, name: string) => {
    const cls = scopes.classAt(tok);
    return cls && inherited.get(cls)?.get(name);
  };
  const built: Array<{ tok: number; decl: DartDecl }> = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== "Dio" || text[i + 1] !== "(" || text[i - 1] === ".") continue;
    const j = text[i - 1] === "new" ? i - 2 : i - 1;
    let decl: DartDecl | undefined;
    if (text[j] === "=>") {
      decl = scopes.declaredAt(j - 1);
      if (!decl?.getter) continue;
    } else if (text[j] === "=" || text[j] === "??=") {
      const { names, start } = scopes.chainBefore(j);
      const name = names[names.length - 1]!;
      const own = names.length === 2 && names[0] === "this";
      if (names.length !== 1 && !own) continue;
      const cls = scopes.classAt(i);
      decl = scopes.declaredAt(start) ?? (own ? cls && scopes.member(cls, name) : scopes.lookup(name, i));
      if (!decl && cls && (own || !scopes.declares(name, i))) {
        const members = inherited.get(cls) ?? inherited.set(cls, new Map()).get(cls)!;
        decl = members.get(name) ?? { name, tok: -1, kind: "member", from: cls.open, to: cls.close, cls, fixed: false, getter: false };
        members.set(name, decl);
      }
    }
    if (decl && decl.kind !== "param") built.push({ tok: i, decl });
  }

  // What is written to which name, anywhere in the file.
  const rebased = new Set<DartDecl>();
  /** `Dio(…)` and `BaseOptions(…)` calls a cascade on them re-bases. */
  const rebasedCalls = new Set<number>();
  const optionWrites = new Set<DartDecl>();
  /** Names of no declaration here that are re-based or replaced: `ClubApi.dio`, a variable's bare name, `.dio` of an object nobody can tell. */
  const elsewhere = new Set<string>();
  const exported = new Set<string>();
  const resolve = (names: readonly string[], tok: number) => resolveChain(scopes, inheritedOf, names, tok);
  for (let i = 1; i < text.length; i++) {
    const plain = text[i] === "=" || text[i] === "??=";
    if (!plain && text[i] !== "+=") continue;
    const chain = scopes.chainBefore(i);
    if (chain.names.length === 1 && scopes.declaredAt(chain.start)) continue;
    const names = followed(scopes, chain);
    const last = names.list[names.list.length - 1]!;
    const optionsAt = last === "baseUrl" && names.list[names.list.length - 2] === "options" ? names.list.length - 2
      : last === "options" ? names.list.length - 1 : -1;
    if (last === "baseUrl") {
      if (chain.call !== undefined && chain.names.length === 2) rebasedCalls.add(chain.call);
      for (const d of resolve(names.list.slice(0, -1), names.tok).decls) optionWrites.add(d);
    }
    if (optionsAt > 0) {
      if (chain.call !== undefined && optionsAt === 1) rebasedCalls.add(chain.call);
      const target = resolve(names.list.slice(0, optionsAt), names.tok);
      for (const d of target.decls) rebased.add(d);
      for (const k of target.keys) {
        elsewhere.add(k);
        if (last === "baseUrl" || text[i + 1] === "BaseOptions" || CLIENT_NAME.test(k.slice(k.lastIndexOf(".") + 1))) exported.add(k);
      }
      continue;
    }
    if (!plain) continue;
    const target = resolve(chain.names, i);
    for (const d of target.decls) (src.writes.get(d) ?? src.writes.set(d, []).get(d)!).push(i + 1);
    for (const k of target.keys) {
      elsewhere.add(k);
      if (CLIENT_NAME.test(last) || text[i + 1] === "Dio") exported.add(k);
    }
  }
  const rebases = [...exported].sort();
  if (built.length === 0) return rebases.length ? { ...NONE, rebases } : NONE;

  const aliases = new Map<DartDecl, DartDecl[]>();
  for (const g of scopes.getters) {
    const to = handsOn(scopes, g);
    for (const d of to ? resolve(to.list, to.tok).decls : []) if (d !== g) (aliases.get(d) ?? aliases.set(d, []).get(d)!).push(g);
  }

  const lineAt = lineIndex(code);
  const clients: Array<{ decl: DartDecl; key: string; path?: string; registration?: HttpClientRegistration }> = [];
  for (const { tok, decl } of built) {
    const options = optionsOf(src, tok, optionWrites);
    if (options === null || rebasedCalls.has(tok) || rebasedCalls.has(options)) continue;
    // Given a value once, and neither its options nor their base are written anywhere.
    if (valuesOf(src, decl).length > 1 || rebased.has(decl) || src.formals.has(decl)) continue;
    const held = [decl, ...(aliases.get(decl) ?? [])].map((d) => ({ decl: d, key: d.cls ? `${d.cls.name}.${d.name}` : d.name }));
    if (held.some((h) => elsewhere.has(h.key) || (h.decl.cls && elsewhere.has(`.${h.decl.name}`)))) continue;
    const base = baseUrlOf(src, options);
    if (!base) continue;
    for (const h of held) {
      clients.push({
        ...h,
        ...(base.path !== undefined ? { path: base.path } : {}),
        ...(base.ref ? { registration: { client: h.key, scope: "file", base: base.ref, line: lineAt(scopes.at[tok]!) } } : {}),
      });
    }
  }
  // One key, two clients (a local of the same name in two functions): the key names neither.
  const count = new Map<string, number>();
  for (const c of clients) count.set(c.key, (count.get(c.key) ?? 0) + 1);
  const sole = clients.filter((c) => count.get(c.key) === 1);
  const keyOf = new Map(sole.map((c) => [c.decl, c.key]));
  const starts: number[] = [];
  for (let i = 0, at = 0; i < lines.length; at += lines[i]!.length + 1, i++) starts.push(at);

  return {
    bases: Object.fromEntries(sole.flatMap((c) => (c.path !== undefined ? [[c.key, c.path]] : []))),
    registrations: sole.flatMap((c) => (c.registration ? [c.registration] : [])),
    rebases,
    clientAt(row, col, receiver) {
      let i = scopes.tokenAt(starts[row]! + col);
      if (text[i] === "." || text[i] === "?.") i--;
      const own = text[i] === "this" || (text[i - 1] === "." && text[i - 2] === "this");
      if (text[i] === "this") i += 2;
      if (text[i] !== receiver || (text[i - 1] === "." && !own)) return undefined;
      const cls = own ? scopes.classAt(i) : undefined;
      const decl = (own ? cls && scopes.member(cls, receiver) : scopes.lookup(receiver, i)) ??
        (own || !scopes.declares(receiver, i) ? inheritedOf(i, receiver) : undefined);
      return decl && keyOf.get(decl);
    },
  };
}

/** A chain of names whose head is a variable or a getter standing for another chain (`final dio = ClubApi.dio;`), written out. */
function followed(scopes: DartScopes, chain: DartChain): { list: readonly string[]; tok: number } {
  let list: readonly string[] = chain.names;
  let tok = chain.start;
  for (let hop = 0; hop < 3 && list.length > 1; hop++) {
    const head = scopes.lookup(list[0]!, tok);
    const to = head && handsOn(scopes, head);
    if (!to) break;
    list = [...to.list, ...list.slice(1)];
    tok = to.tok;
  }
  return { list, tok };
}

/** The chain of names a getter returns or a variable is declared with (`=> _dio;`, `{ return _dio; }`, `= ClubApi.dio;`), or null. */
function handsOn(scopes: DartScopes, d: DartDecl): { list: string[]; tok: number } | null {
  const { text } = scopes;
  let from = d.kind === "param" ? undefined : d.value;
  if (d.getter) from = text[d.tok + 1] === "=>" ? d.tok + 2 : text[d.tok + 1] === "{" && text[d.tok + 2] === "return" ? d.tok + 3 : undefined;
  if (from === undefined) return null;
  const list: string[] = [];
  let i = from;
  for (;; i += 2) {
    if (!/^[A-Za-z_$]/.test(text[i] ?? "") || text[i] === "null") return null;
    list.push(text[i]!);
    if (text[i + 1] === "!") i++;
    if (text[i + 1] !== "." && text[i + 1] !== "?.") break;
  }
  return text[i + 1] === ";" || text[i + 1] === "," ? { list, tok: from } : null;
}

/**
 * The declarations a chain of names means (the variable and, through a getter or an alias, what that stands for), and
 * the keys of what this file does not declare: `ClubApi.dio`, a bare name, `.dio` for a member of an unknown object.
 */
function resolveChain(
  scopes: DartScopes,
  inheritedOf: (tok: number, name: string) => DartDecl | undefined,
  names: readonly string[],
  tok: number,
  depth = 0,
): { decls: DartDecl[]; keys: string[] } {
  const name = names[names.length - 1]!;
  const head = names[0]!;
  if (name === "?" || name.endsWith("()") || name === "this" || name === "super") return { decls: [], keys: [] };
  const own = names.length === 2 && (head === "this" || head === "super");
  const cls = scopes.classAt(tok);
  let decl: DartDecl | undefined;
  const keys: string[] = [];
  if (names.length === 1 || own) {
    decl = own ? cls && head === "this" ? scopes.member(cls, name) : undefined : scopes.lookup(name, tok);
    if (!decl && (own || !scopes.declares(name, tok))) {
      decl = head === "super" ? undefined : inheritedOf(tok, name);
      if (names.length === 1) keys.push(name);
      for (const s of cls?.supers ?? []) keys.push(`${s}.${name}`);
    }
  } else if (names.length === 2 || (names.length === 3 && head === "this")) {
    const holder = names.length === 3 ? cls && scopes.member(cls, names[1]!) : scopes.lookup(head, tok);
    const owner = holder ? typeOf(scopes, holder) : /^[A-Z]/.test(head) ? head.replace(/\(\)$/, "") : undefined;
    if (!owner) {
      // An import's prefix (`api.leagueDio`) is no object: the variable itself may be meant.
      return { decls: [], keys: [`.${name}`, ...(/^[a-z_$][\w$]*$/.test(head) && !scopes.declares(head, tok) ? [name] : [])] };
    }
    const declaring = scopes.classNamed(owner);
    decl = declaring && (scopes.member(declaring, name) ?? inheritedOf(declaring.open + 1, name));
    if (!decl) keys.push(`${owner}.${name}`);
  } else keys.push(`.${name}`);
  if (!decl) return { decls: [], keys };
  const to = depth < 3 ? handsOn(scopes, decl) : null;
  const further = to ? resolveChain(scopes, inheritedOf, to.list, to.tok, depth + 1) : { decls: [], keys: [] };
  return { decls: [decl, ...further.decls], keys: [...keys, ...further.keys] };
}

/** The class a variable is declared with or built as (`ClubRepo repo`, `final repo = ClubRepo()`), or undefined. */
function typeOf(scopes: DartScopes, d: DartDecl): string | undefined {
  const { text } = scopes;
  const declared = text[d.tok - 1] === "?" ? text[d.tok - 2] : text[d.tok - 1];
  if (declared && /^_*[A-Z]/.test(declared)) return declared;
  return d.value !== undefined && /^_*[A-Z]/.test(text[d.value] ?? "") && text[d.value + 1] === "(" ? text[d.value] : undefined;
}

/** The values a declaration is given, `null` aside: the first token of each. */
function valuesOf(src: Source, d: DartDecl): number[] {
  return [...(d.value !== undefined ? [d.value] : []), ...(src.writes.get(d) ?? [])].filter((v) => src.scopes.text[v] !== "null");
}

/** The `BaseOptions` the `Dio(` at `tok` is given, written there or in a variable given them once; null for any other. */
function optionsOf(src: Source, tok: number, optionWrites: ReadonlySet<DartDecl>): number | null {
  const { scopes } = src;
  const { text } = scopes;
  const made = (i: number): number | null => {
    const at = text[i] === "const" || text[i] === "new" ? i + 1 : i;
    return text[at] === "BaseOptions" && text[at + 1] === "(" ? at : null;
  };
  const first = tok + 2;
  if (!/^[A-Za-z_$]/.test(text[first] ?? "") || (text[first + 1] !== "," && text[first + 1] !== ")")) return made(first);
  const held = scopes.lookup(text[first]!, first);
  if (!held || held.kind === "param" || optionWrites.has(held) || src.formals.has(held)) return null;
  const values = valuesOf(src, held);
  return values.length === 1 ? made(values[0]!) : null;
}

/** What the `baseUrl:` of the `BaseOptions(` at `tok` states. */
function baseUrlOf(src: Source, tok: number): Base | null {
  const { text, close, expressionEnd } = src.scopes;
  const end = close[tok + 1]!;
  for (let i = tok + 2; i < end; i = expressionEnd(i) + 1) {
    if (text[i] === "baseUrl" && text[i + 1] === ":") return baseOf(src, written(src, i + 2), i + 2, 0);
  }
  return null;
}

/** The expression starting at a token, as written. */
function written(src: Source, tok: number): string {
  const { text, at, expressionEnd } = src.scopes;
  const last = expressionEnd(tok) - 1;
  return last < tok ? "" : src.raw.slice(at[tok], at[last]! + text[last]!.length);
}

interface Base { path?: string; ref?: CallBaseRef }

const HOST = /^https?:\/\/[^/\s$]+/i;
const ENV = [
  /^dotenv\s*\.\s*env\s*\[\s*(['"])(\w+)\1\s*\]\s*!?$/,
  /^Platform\s*\.\s*environment\s*\[\s*(['"])(\w+)\1\s*\]\s*!?$/,
  /^(?:const\s+)?String\s*\.\s*fromEnvironment\s*\(\s*(['"])(\w+)\1\s*(?:,\s*defaultValue\s*:([^]*))?\)$/,
  /^dotenv\s*\.\s*(?:get|maybeGet)\s*\(\s*(['"])(\w+)\1\s*(?:,\s*fallback\s*:([^]*))?\)$/,
];

/** What a base expression at `tok` states: the path in front of every request, and the host or the variable it is read from. */
function baseOf(src: Source, expr: string, tok: number, depth: number): Base | null {
  const text = expr.trim();
  if (depth > 3 || !text) return null;
  const or = text.lastIndexOf("??");
  const env = envOf(or > 0 ? text.slice(0, or).trim() : text);
  if (env) {
    const fallback = baseText(src, or > 0 ? text.slice(or + 2) : env.fallback ?? "", tok, depth + 1);
    const path = fallback === null ? null : pathOf(fallback);
    const hosted = fallback !== null && HOST.test(fallback) && !fallback.includes("${");
    return { ...(path !== null ? { path } : {}), ref: { kind: "env", key: env.key, ...(hosted ? { fallback } : {}) } };
  }
  const constant = constantAt(src, text, tok);
  if (constant !== null) return baseOf(src, written(src, constant), constant, depth + 1);
  const url = baseText(src, text, tok, depth);
  const path = url === null ? null : pathOf(url);
  if (url === null || path === null) return null;
  return { path, ...(HOST.test(url) && !url.includes("${") ? { ref: { kind: "literal", key: url } } : {}) };
}

function envOf(text: string): { key: string; fallback?: string } | null {
  for (const re of ENV) {
    const m = re.exec(text);
    if (m) return { key: m[2]!, ...(m[3] ? { fallback: m[3].trim().replace(/,$/, "") } : {}) };
  }
  return null;
}

/** A string expression with the constants this file states put in; what is left unknown stays a `${…}` hole. */
function baseText(src: Source, expr: string, tok: number, depth: number): string | null {
  const url = expr.trim() ? dartUrlExpr(expr) : null;
  if (url === null || depth > 3) return null;
  return url.replace(/\$\{([\w.$]+)\}/g, (hole, name: string) => {
    const value = constantAt(src, name, tok);
    return (value === null ? null : baseText(src, written(src, value), value, depth + 1)) ?? hole;
  });
}

/**
 * Where the value of a constant starts, the name read as the code at `tok` means it: the nearest declaration of a bare
 * name, `ClubConfig.base` only of a `ClubConfig` in this file. Null for a parameter, or a member its constructor fills.
 */
function constantAt(src: Source, name: string, tok: number): number | null {
  const { scopes } = src;
  const m = /^(?:(this|[A-Z][\w$]*)\.)?([A-Za-z_$][\w$]*)$/.exec(name);
  if (!m) return null;
  const cls = m[1] === "this" ? scopes.classAt(tok) : m[1] ? scopes.classNamed(m[1]) : undefined;
  const d = m[1] ? cls && scopes.member(cls, m[2]!) : scopes.lookup(m[2]!, tok);
  if (!d || d.kind === "param" || !d.fixed || d.value === undefined) return null;
  return src.formals.has(d) || src.writes.has(d) ? null : d.value;
}

/** The path of a base, without its trailing slash; null when part of it is unknown. A leading hole is a host nobody states. */
function pathOf(url: string): string | null {
  const path = url.replace(/^(?:[a-z][a-z0-9+.-]*:\/\/[^/]*|\$\{[^}]*\}(?=\/))/i, "");
  if (path.includes("${") || (path !== "" && !path.startsWith("/"))) return null;
  return path.endsWith("/") ? path.slice(0, -1) : path;
}
