import type { CallBaseRef, HttpClientRegistration } from "../../../types/analysis.js";
import { escapeRegex } from "../shared/path-utils.js";
import { blankStringAwareComments, callArgsAt, lineIndex, lineStarts, matchingBracket } from "../shared/text-scan.js";
import { dartUrlExpr } from "./request-wrappers.js";

/**
 * Dio clients a file builds with a base URL — `final Dio _dio = Dio(BaseOptions(baseUrl: 'http://league-api:8080/api/v2'))`,
 * in a field, a constructor, a top-level variable, a local or a getter; the options may sit in a variable of their own.
 * Dio puts the base in front of the path a request names, so `_dio.get('/clubs')` asks for `/api/v2/clubs`.
 *
 * Each client is keyed by what holds it: `ClubApi._dio` for a member of a class (two classes of one file each have
 * their own `_dio`), the bare name for a variable. The api-call row carries that key as its `client` only where the
 * name means that client: a member inside its class, a local in its block, and never where a parameter or another
 * declaration of the name is nearer. A getter handing the client on (`static Dio get dio => _dio;`) is the client
 * under its own name.
 *
 * Only a base the source states is recorded: a literal, a constant of the same file, or an environment value (with
 * the literal it falls back to). A client assigned twice, or whose `options` the file writes later, states none.
 */
export interface DioClients {
  /** Client key → the path of its base (`FileAnalysis.httpClientBases`). */
  bases: Record<string, string>;
  registrations: HttpClientRegistration[];
  /** The client a request at `row`/`col` (0-based) is made through, its receiver as written. */
  clientAt(row: number, col: number, receiver: string): string | undefined;
}

interface Block { open: number; close: number }
interface ClassBlock extends Block { name: string }
interface Client { key: string; name: string; cls?: ClassBlock; scope: Block }

const NONE: DioClients = { bases: {}, registrations: [], clientAt: () => undefined };
const memo = new WeakMap<string[], DioClients>();

export function dioClients(lines: string[]): DioClients {
  let found = memo.get(lines);
  if (!found) memo.set(lines, (found = lines.some((l) => l.includes("BaseOptions")) ? readClients(lines) : NONE));
  return found;
}

function readClients(lines: string[]): DioClients {
  const raw = lines.join("\n");
  // Comments and strings (triple-quoted too) blanked, so a bracket or a name in either is none; offsets still hold.
  const code = blankStringAwareComments(
    raw.replace(/'''[\s\S]*?'''|"""[\s\S]*?"""/g, (m) => m.replace(/[^\n]/g, " ")),
    { quotes: "\"'", strings: "blank", stringsEndAtLine: true },
  );
  const file: Block = { open: -1, close: code.length };
  const blocks = blocksOf(code);
  const classes = classesOf(code);
  const classAt = (at: number) => classes.find((c) => c.open < at && at < c.close);
  const lineAt = lineIndex(code);

  const clients: Client[] = [];
  const bases: Record<string, string> = {};
  const registrations: HttpClientRegistration[] = [];
  for (const m of code.matchAll(/(?<![\w.$])Dio\s*\(/g)) {
    const bound = binderOf(code, m.index);
    const option = bound && baseUrlArg(code, raw, m.index + m[0].length - 1);
    const base = option && baseOf(option, code, raw, 0);
    if (!bound || !base) continue;
    const cls = classAt(m.index);
    const block = innermost(blocks, m.index) ?? file;
    // A declaration inside a body is that block's local; any other name in a class is the class's member.
    const local = bound.declared && block !== file && block.open !== cls?.open;
    if (!local && !cls && !bound.declared) continue;
    const scope = local ? block : cls ?? file;
    if (!settled(code, bound.name, scope)) continue;
    const member = local ? undefined : cls;
    const client: Client = { key: member ? `${member.name}.${bound.name}` : bound.name, name: bound.name, ...(member ? { cls: member } : {}), scope };
    for (const c of [client, ...(member ? gettersOf(code, member, client.name) : [])]) {
      clients.push(c);
      if (base.path !== undefined) bases[c.key] = base.path;
      if (base.ref) registrations.push({ client: c.key, scope: "file", base: base.ref, line: lineAt(m.index) });
    }
  }
  if (clients.length === 0) return NONE;
  // One key, two clients (a local of the same name in two functions): the key names neither.
  const count = new Map<string, number>();
  for (const c of clients) count.set(c.key, (count.get(c.key) ?? 0) + 1);
  const sole = clients.filter((c) => count.get(c.key) === 1);
  for (const key of Object.keys(bases)) if (count.get(key) !== 1) delete bases[key];
  const starts = lineStarts(code);

  return {
    bases,
    registrations: registrations.filter((r) => count.get(r.client) === 1),
    clientAt(row, col, receiver) {
      const at = starts[row]! + col;
      const near = sole.filter((c) => c.name === receiver && c.scope.open < at && at < c.scope.close)
        .sort((a, b) => b.scope.open - a.scope.open)[0];
      if (!near) return undefined;
      if (!near.cls && near.scope !== file) return near.key;
      // A local or a parameter of the member, or a field of the class where the client is a variable of the file, hides it.
      const own = classAt(at);
      if (declares(code.slice(memberStart(code, blocks, own, at), at), receiver)) return undefined;
      if (!near.cls && own && declares(code.slice(own.open, own.close), receiver)) return undefined;
      return near.key;
    },
  };
}

/** Every `{…}` of the code, in order of its opening. */
function blocksOf(code: string): Block[] {
  const out: Block[] = [];
  const open: Block[] = [];
  for (let i = 0; i < code.length; i++) {
    if (code[i] === "{") {
      const b = { open: i, close: code.length };
      out.push(b);
      open.push(b);
    } else if (code[i] === "}") {
      const b = open.pop();
      if (b) b.close = i;
    }
  }
  return out;
}

function innermost(blocks: Block[], at: number): Block | undefined {
  let hit: Block | undefined;
  for (const b of blocks) {
    if (b.open >= at) break;
    if (b.close > at) hit = b;
  }
  return hit;
}

function classesOf(code: string): ClassBlock[] {
  const out: ClassBlock[] = [];
  for (const m of code.matchAll(/(?<![\w.$])(?:class|mixin)\s+([A-Za-z_$][\w$]*)/g)) {
    const open = code.indexOf("{", m.index);
    const close = open < 0 ? -1 : matchingBracket(code, open, { pair: "{}" });
    if (close > 0) out.push({ name: m[1]!, open, close });
  }
  return out;
}

/** The name the expression at `at` is bound to: `… _dio = `, `this._dio = `, `_dio ??= `, `Dio get dio => `. */
function binderOf(code: string, at: number): { name: string; declared: boolean } | null {
  const head = code.slice(Math.max(0, at - 200), at).trimEnd();
  const statement = head.slice(Math.max(...[";", "{", "}", "(", ")", ",", ":"].map((c) => head.lastIndexOf(c))) + 1);
  const getter = /\bget\s+([A-Za-z_$][\w$]*)\s*=>$/.exec(statement);
  if (getter) return { name: getter[1]!, declared: true };
  const m = /(?<![\w$])(this\s*\.\s*)?([A-Za-z_$][\w$]*)\s*(?:\?\?)?=$/.exec(statement);
  if (!m) return null;
  return { name: m[2]!, declared: !m[1] && /\b(?:final|var|late|const|Dio)\b/.test(statement.slice(0, m.index)) };
}

/** The `baseUrl:` value of the options the `Dio(` at `open` is given, written there or in a variable of the file. */
function baseUrlArg(code: string, raw: string, open: number): string | null {
  const first = callArgsAt(code, open)[0];
  if (!first) return null;
  let at = first.at + first.text.length - first.text.trimStart().length;
  const held = /^[A-Za-z_$][\w$]*$/.exec(first.text.trim())?.[0];
  if (held) {
    const made = [...code.matchAll(new RegExp(String.raw`(?<![\w.$])${escapeRegex(held)}\s*=(?!=)\s*`, "g"))];
    if (made.length !== 1) return null;
    at = made[0]!.index + made[0]![0].length;
  }
  const options = /^(?:(?:const|new)\s+)?BaseOptions\s*\(/.exec(code.slice(at, at + 60));
  if (!options) return null;
  for (const arg of callArgsAt(code, at + options[0].length - 1)) {
    const label = /^\s*baseUrl\s*:/.exec(arg.text);
    if (label) return raw.slice(arg.at + label[0].length, arg.at + arg.text.length).trim();
  }
  return null;
}

/** The name is given a value once in the scope, and neither its options nor their base are written there. */
function settled(code: string, name: string, scope: Block): boolean {
  const text = code.slice(scope.open + 1, scope.close);
  const n = String.raw`(?<![\w$])${escapeRegex(name)}`;
  if ([...text.matchAll(new RegExp(String.raw`${n}\s*(?:\?\?)?=(?![=>])`, "g"))].length > 1) return false;
  const written = String.raw`\s*options\s*(?:=(?!=)|\.\s*baseUrl\s*=(?!=))`;
  return !new RegExp(String.raw`(?:${n}\s*[!?]?\.|\.\.)${written}`).test(text);
}

/** Getters of the class that hand the client on: `static Dio get dio => _dio;`, `Dio get dio { return _dio; }`. */
function gettersOf(code: string, cls: ClassBlock, name: string): Client[] {
  return [...code.slice(cls.open, cls.close).matchAll(/\bget\s+([A-Za-z_$][\w$]*)\s*(?:=>|\{\s*return\b)\s*([A-Za-z_$][\w$]*)\s*;/g)]
    .filter((m) => m[2] === name && m[1] !== name)
    .map((m) => ({ key: `${cls.name}.${m[1]}`, name: m[1]!, cls, scope: cls }));
}

/** Where the member (or top-level function) holding `at` starts, its parameters included. */
function memberStart(code: string, blocks: Block[], cls: ClassBlock | undefined, at: number): number {
  const floor = cls?.open ?? -1;
  const outer = blocks.find((b) => b.open > floor && b.open < at && b.close > at);
  let depth = 0;
  let i = (outer?.open ?? at) - 1;
  for (; i > floor; i--) {
    const c = code[i]!;
    if (c === ")" || c === "]") depth++;
    else if (c === "(" || c === "[") depth--;
    else if (depth <= 0 && (c === ";" || c === "{" || c === "}")) break;
  }
  return i + 1;
}

/** The code declares the name as a variable or a parameter. */
const declares = (code: string, name: string): boolean =>
  new RegExp(String.raw`(?<![\w$])(?:Dio\??\s+|final\s+|var\s+|late\s+|this\s*\.\s*)${escapeRegex(name)}\s*[=;,)}]`).test(code);

const HOST = /^https?:\/\/[^/\s$]+/i;
const ENV = [
  /^dotenv\s*\.\s*env\s*\[\s*(['"])(\w+)\1\s*\]\s*!?$/,
  /^Platform\s*\.\s*environment\s*\[\s*(['"])(\w+)\1\s*\]\s*!?$/,
  /^(?:const\s+)?String\s*\.\s*fromEnvironment\s*\(\s*(['"])(\w+)\1\s*(?:,\s*defaultValue\s*:([^]*))?\)$/,
  /^dotenv\s*\.\s*(?:get|maybeGet)\s*\(\s*(['"])(\w+)\1\s*(?:,\s*fallback\s*:([^]*))?\)$/,
];

/** What a base expression states: the path in front of every request, and the host or the variable it is read from. */
function baseOf(expr: string, code: string, raw: string, depth: number): { path?: string; ref?: CallBaseRef } | null {
  const text = expr.trim();
  if (depth > 3 || !text) return null;
  const or = text.lastIndexOf("??");
  const env = envOf(or > 0 ? text.slice(0, or).trim() : text);
  if (env) {
    const fallback = baseText(or > 0 ? text.slice(or + 2) : env.fallback ?? "", code, raw, depth + 1);
    const path = fallback === null ? null : pathOf(fallback);
    const hosted = fallback !== null && HOST.test(fallback) && !fallback.includes("${");
    return { ...(path !== null ? { path } : {}), ref: { kind: "env", key: env.key, ...(hosted ? { fallback } : {}) } };
  }
  const constant = constantOf(text, code, raw);
  if (constant !== null) return baseOf(constant, code, raw, depth + 1);
  const url = baseText(text, code, raw, depth);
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
function baseText(expr: string, code: string, raw: string, depth: number): string | null {
  const url = expr.trim() ? dartUrlExpr(expr) : null;
  if (url === null || depth > 3) return null;
  return url.replace(/\$\{([\w.$]+)\}/g, (hole, name: string) => {
    const value = constantOf(name, code, raw);
    return (value === null ? null : baseText(value, code, raw, depth + 1)) ?? hole;
  });
}

/** The value of a constant the file declares once, by its name or as `ClubConfig.base`. */
function constantOf(name: string, code: string, raw: string): string | null {
  const leaf = /^(?:[A-Z][\w$]*\.)?([A-Za-z_$][\w$]*)$/.exec(name)?.[1];
  if (!leaf) return null;
  const made = [...code.matchAll(new RegExp(String.raw`\b(?:const|final)\s+(?:String\??\s+)?${escapeRegex(leaf)}\s*=(?!=)`, "g"))];
  if (made.length !== 1) return null;
  const from = made[0]!.index + made[0]![0].length;
  const end = code.indexOf(";", from);
  return end < 0 ? null : raw.slice(from, end).trim();
}

/** The path of a base, without its trailing slash; null when part of it is unknown. A leading hole is a host nobody states. */
function pathOf(url: string): string | null {
  const path = url.replace(/^(?:[a-z][a-z0-9+.-]*:\/\/[^/]*|\$\{[^}]*\}(?=\/))/i, "");
  if (path.includes("${") || (path !== "" && !path.startsWith("/"))) return null;
  return path.endsWith("/") ? path.slice(0, -1) : path;
}
