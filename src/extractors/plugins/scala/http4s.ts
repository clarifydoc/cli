import type { CallInfo, FileAnalysis, RouteFact, RouteInfo, RouteParamInfo } from "../../../types/analysis.js";
import type { RouteResolver } from "../../route-resolvers/base.js";
import { applyRouteMeta, inferredParam } from "../../shared/route-metadata.js";
import { SCALA_CODE } from "./blocks.js";
import { escapeRegex } from "../shared/path-utils.js";
import { ROUTER_CALL, joinRoutePrefix, resolveRouterFunctions, type RouterCall } from "../shared/router-functions.js";
import { cutText } from "../../../core/cut-text.js";
import { ownValue } from "../../shared/own-value.js";

/**
 * http4s routes: a partial function over `Method -> Path`.
 *
 *   object ClubRoutes {
 *     def apply[F[_]: Async](service: ClubService[F]): HttpRoutes[F] = {
 *       HttpRoutes.of[F] {
 *         case GET -> Root / "clubs" / IntVar(id) :? Verbose(v) => Ok(service.find(id))
 *         case req @ POST -> Root / "clubs"                    => service.add(req)
 *       }
 *     }
 *   }
 *   Router("/api" -> ClubRoutes(service), "/admin" -> adminRoutes)
 *
 * Each top-level `case` of a `HttpRoutes.of` / `AuthedRoutes.of` / `ContextRoutes.of` block is a route: the verb, the
 * path (a literal segment, `IntVar(id)` / `ClubId(id)` / a bare name as `:id`, `rest @ _*` and a `/:` tail as a
 * wildcard, a backticked constant read from its `val`), the query extractors the file declares by their key, and the
 * calls of its body. A body that is one call `handler(req)` or `Club.add(req)` names its handler.
 *
 * A route belongs to the function it is written in (`Class.def`, `Class` for `apply`): `Router("/clubs" -> ClubRoutes(x))`
 * is a `router-call` fact with the mount prefix, owned by the function that writes it, and the shared router-function
 * kit places every function's rows under the prefixes the calls reach it by. A `def … : HttpRoutes[F] = new Club(…).routes`
 * is a relay: it hands the class's own function on at no prefix.
 */

/** A router function's call that built its router with a constructor (`ClubRoutes(a, b)`): the class and how many arguments it was given. */
export interface Http4sRouterCall extends RouterCall {
  constructed?: { cls: string; arity: number };
}
/** `object ClubRoutes { def apply(…) = new ClubRoutes(…, path = "x") }`: the values an `apply` of that many parameters gives its class. */
export const ROUTER_CONSTRUCTION = "router-construction";
/** A row's path segment that is a backticked constant (`Root / `searchPath``): by position, for a call's named overrides. */
export const PATH_CONSTANT = "path-constant";
interface ConstructionFact {
  cls: string;
  arity: number;
  named: Record<string, string>;
}
/** A router a binding's right side names (`Cls(args).routes`), with the construction it was built from. */
interface BoundRouter {
  callee: string;
  made?: ConstructionFact;
}
/** The arguments of the call opened at `text[open]`: how many, and the string literals given by name. */
function argumentsOf(text: string, open: number): { arity: number; named: Record<string, string> } | null {
  const close = closeOfText(text, open);
  if (close === null) return null;
  const args = topLevelSplit(text.slice(open + 1, close), ",").map((a) => a.trim()).filter(Boolean);
  const named: Record<string, string> = {};
  for (const a of args) {
    const m = /^(\w+)\s*=\s*"([^"\n]*)"$/.exec(a);
    if (m) named[m[1]!] = m[2]!;
  }
  return { arity: args.length, named };
}

const VERBS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);
/** An optional type-argument list: flat (`[F]`), or with one level of nested brackets (`[F, Map[K, V]]`). */
const TYPE_ARGS = String.raw`(?:\s*\[[^\]\n]*\])?`;
const TYPE_ARGS_NESTED = String.raw`(?:\s*\[(?:[^[\]\n]|\[[^\]\n]*\])*\])?`;
const ROUTES_OF_RE = new RegExp(String.raw`\b(?:(?:HttpRoutes|AuthedRoutes|ContextRoutes)\.of|TSecAuthService)\b${TYPE_ARGS_NESTED}\s*([{(])`, "g");
/** A value or block that holds a routes block of its own. */
const HOLDS_ROUTES_RE = /\b(?:HttpRoutes|AuthedRoutes|ContextRoutes)\.of\b|\bTSecAuthService\b/;
const EQUALS_RE = /(?<![<>!=])=(?![>=])/;
const ROUTER_RE = new RegExp(String.raw`\bRouter${TYPE_ARGS}\s*\(`, "g");
const CALL_WITH_ARGS_RE = new RegExp(String.raw`^(?:this\.)?(?:([A-Z]\w*)\.)?([a-z]\w*)${TYPE_ARGS}\s*\(([^()]*)\)$`);
const NEW_NESTED_RE = new RegExp(String.raw`\bnew\s+([A-Z]\w*)${TYPE_ARGS_NESTED}(?=\s*\.)`, "g");
const NEW_CALL_HEAD_RE = new RegExp(String.raw`\bnew\s+[A-Z]\w*${TYPE_ARGS}\s*\(`, "g");
const CALLEE_HEAD_RE = new RegExp(String.raw`([A-Za-z_][\w.]*)${TYPE_ARGS}\s*[({]`, "g");
const NEW_CLASS_RE = new RegExp(String.raw`\bnew\s+([A-Z]\w*)${TYPE_ARGS}\s*\(`, "g");
const ROUTER_TEST_RE = new RegExp(ROUTER_RE.source);
const MADE_LOCAL_RE = new RegExp(String.raw`^\s*(?:new\s+)?([A-Z]\w*)${TYPE_ARGS}\s*\(`);
const MADE_BOUND_RE = new RegExp(String.raw`^(?:new\s+)?([A-Z]\w*)${TYPE_ARGS_NESTED}\s*\(`);
const DECL_RE = /^\s*(?:@[\w.]+(?:\([^)]*\))?\s+)*(?:(?:private|protected|override|final|lazy|implicit|sealed|abstract|case)(?:\[\w+\])?\s+)*(def|val|object|class|trait)\s+(\w+)/;
const CONST_RE = /\b(?:(?:val|def)\s+)?(\w+)\s*(?::\s*String\s*)?=\s*"([^"\n]*)"/g;
const QUERY_KEY_RE = /\bobject\s+(\w+)\s+extends\s+\w*QueryParam\w*(?:\[([^\]\n]*)\])?\s*\(\s*"([^"\n]+)"/g;
const PATH_VARS: Record<string, string> = { IntVar: "Int", LongVar: "Long", UUIDVar: "UUID" };
/** What a router argument's right-hand side may call: not a response builder, not a keyword. */
const NOT_A_MOUNT = new Set(["Router", "new", "case", "if", "else", "match", "Ok", "NotFound", "BadRequest", "Created", "NoContent", "Accepted", "Forbidden", "Unauthorized", "Conflict", "Response", "Some", "None", "Right", "Left"]);

interface Decl {
  kind: string;
  name: string;
  start: number;
  end: number;
}

/** The close of the bracket opened at `code[line][col]`, over code. */
function closeOf(code: readonly string[], line: number, col: number): { line: number; col: number } | null {
  let depth = 0;
  for (let i = line; i < code.length; i++) {
    const text = code[i]!;
    for (let c = i === line ? col : 0; c < text.length; c++) {
      const ch = text[c]!;
      if (ch === "(" || ch === "{" || ch === "[") depth++;
      else if (ch === ")" || ch === "}" || ch === "]") {
        depth--;
        if (depth === 0) return { line: i, col: c };
      }
    }
  }
  return null;
}

/** Every offset where `until` matches at bracket depth 0 (strings of `kept` are skipped over), in order. */
function topLevel(text: string, until: (s: string, i: number) => number): number[] {
  const cuts: number[] = [];
  let depth = 0;
  let quote = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === '"') quote = false;
      continue;
    }
    if (ch === '"') quote = true;
    else if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") depth--;
    else if (depth === 0) {
      const width = until(text, i);
      if (width > 0) {
        cuts.push(i);
        i += width - 1;
      }
    }
  }
  return cuts;
}

/** A member written on the next line (`UserRoutes\n  .routes(x)`) joins the line before it. */
function joinChains(text: string): string {
  if (!text.includes("\n")) return text;
  let out = "";
  for (const [k, line] of text.split("\n").entries()) {
    const t = line.trimStart();
    out = k === 0 ? line : t.startsWith(".") ? out.trimEnd() + t : out + "\n" + line;
  }
  return out;
}

/** `text` cut at every `sep` outside brackets. */
function topLevelSplit(text: string, sep: string): string[] {
  const cuts = topLevel(text, (t, i) => (t.startsWith(sep, i) ? sep.length : 0));
  return [...cuts, text.length].map((cut, k) => text.slice(k === 0 ? 0 : cuts[k - 1]! + sep.length, cut));
}

/** `(Root / "version")` → `Root / "version"`: one pair of parentheses that encloses the whole text. */
function stripParens(text: string): string {
  let t = text.trim();
  while (t.startsWith("(") && closeOfText(t, 0) === t.length - 1) t = t.slice(1, -1).trim();
  return t;
}

interface PathPart {
  path: string;
  params: Array<{ name: string; type: string | null }>;
  /** The segments that are a constant's value, by position in `path`. */
  consts: Array<{ name: string; index: number }>;
}

/** `Root / "clubs" / IntVar(id) / rest @ _*` → `/clubs/:id/:rest`; null for a pattern that is not a `Root`-headed path. */
function parsePath(raw: string, constants: ReadonlyMap<string, string>): PathPart | null {
  const text = stripParens(raw);
  if (text === "_") return { path: "/:path", params: [{ name: "path", type: null }], consts: [] };
  const slashes = topLevel(text, (s, i) => (s[i] === "/" ? (s[i + 1] === ":" ? 2 : 1) : 0));
  // Split on both forms, keeping which separator preceded each token.
  const tokens: string[] = [];
  let from = 0;
  for (const cut of slashes) {
    tokens.push(text.slice(from, cut));
    from = cut + (text[cut + 1] === ":" ? 2 : 1);
  }
  tokens.push(text.slice(from));
  const parts = tokens.map((t) => t.trim());
  const segments: string[] = [];
  const params: PathPart["params"] = [];
  const consts: PathPart["consts"] = [];
  const variable = (name: string, type: string | null): string => {
    const n = /^(?:[A-Za-z]|_\w)\w*$/.test(name) ? name : "param";
    params.push({ name: n, type });
    return `:${n}`;
  };
  for (let i = 0; i < parts.length; i++) {
    const tok = parts[i]!;
    if (i === 0) {
      if (tok === "Root") continue;
      // `"clubs" /: rest` — a prefix pattern with no `Root`.
      if (!slashes.some((c) => text[c + 1] === ":") && !/^"/.test(tok)) return null;
    }
    let m: RegExpExecArray | null;
    if ((m = /^"([^"]*)"$/.exec(tok))) segments.push(m[1]!);
    else if ((m = /^`(\w+)`$/.exec(tok))) {
      const value = constants.get(m[1]!);
      if (value !== undefined) consts.push({ name: m[1]!, index: segments.join("/").split("/").filter(Boolean).length });
      segments.push(value ?? variable(m[1]!, null));
    }
    else if ((m = /^(\w+)\s*@\s*_\*$/.exec(tok))) segments.push(variable(m[1]!, null));
    else if ((m = /^[\w.]+\s*\(\s*(\w+)\s*(?::[^)]*)?\)$/.exec(tok))) segments.push(variable(m[1]!, ownValue(PATH_VARS, /^\w*/.exec(tok)![0]) ?? null));
    else if ((m = /^(\w+)\s*~\s*(?:"[^"]*"|\w+)$/.exec(tok))) segments.push(variable(m[1]!, null));
    else if (/^[A-Za-z_]\w*$/.test(tok) && !/^[A-Z]/.test(tok)) segments.push(variable(tok, null));
    else if (tok === "_") segments.push(variable("param", null));
    else if ((m = /^\(\s*(\w+)\s*:/.exec(tok))) segments.push(variable(m[1]!, null));
    else return null;
  }
  return { path: "/" + segments.join("/"), params, consts };
}

/** The `CallInfo`s of a body: the plugin states how calls are read. */
export type BodyCalls = (startIdx: number, endIdx: number, inline: { line: number; column: number }) => CallInfo[];

/** The locals a route body's lines declare (`RouteInfo.localTypes`): the plugin states how they are read. */
export type BodyLocals = (bodyLines: string[]) => NonNullable<RouteInfo["localTypes"]>;

/** A body that is exactly one call, as a handler: `showClub(req)` → `showClub`, `ClubHandler.add(req)` → `ClubHandler.add`. */
function handlerOf(body: string): string | null {
  const m = CALL_WITH_ARGS_RE.exec(body.trim());
  if (!m || NOT_A_MOUNT.has(m[2]!)) return null;
  return m[1] ? `${m[1]}.${m[2]}` : m[2]!;
}

/** The call names inside a router argument's right-hand side: `Guard(a) { t => secured(t) }` → `Guard`, `secured`; `new Club(x).routes` → `Club.routes`. */
function mountCallees(written: string): string[] {
  const out: string[] = [];
  // A member chain broken over lines (`UserRoutes\n  .routes(x)`) reads as one path.
  // A whitespace run is read once: the patterns below never see two blanks in a row.
  const rhs = joinChains(written).replace(/\s{2,}/g, " ").replace(NEW_NESTED_RE, "$1");
  // `a <+> b`: each side on its own.
  const sides = topLevelSplit(stripParens(rhs), "<+>");
  if (sides.length > 1) return [...new Set(sides.flatMap((side) => mountCallees(stripParens(side))))];
  // A constructor is no router function: only its member (`new Club(x).routes`, below) is.
  const text = rhs.replace(NEW_CALL_HEAD_RE, "(");
  for (const m of text.matchAll(CALLEE_HEAD_RE)) {
    const name = m[1]!.replace(/\.apply$/, "");
    const leaf = name.slice(name.lastIndexOf(".") + 1);
    // A method called on a value (`backend.item.get(id)`) is no router function; a plain path (`templates.doc`) may be.
    const onValue = name.includes(".") && /^[a-z]/.test(name) && /^[a-z]/.test(leaf);
    if (!NOT_A_MOUNT.has(leaf) && !onValue) out.push(name);
  }
  // `new Club(x).routes`: the member after the constructor.
  for (const m of rhs.matchAll(NEW_CLASS_RE)) {
    const close = closeOfText(rhs, rhs.indexOf("(", m.index!));
    const member = close === null ? null : /^\s*\.\s*(\w+)/.exec(rhs.slice(close + 1))?.[1];
    if (member) out.push(`${m[1]}.${member}`);
  }
  // A wrapper whose one argument is a plain path (`EnvMiddleware(templates.app)`), or a middleware function's one argument
  // a plain name (`authMiddleware(httpRoutes)`); a capitalized call on a bare name is a constructor or an apply on data.
  for (const m of rhs.matchAll(/\b([A-Za-z]\w*)\s*\(\s*([a-z]\w*(?:\.\w+)*)\s*\)/g)) {
    if (m[2]!.includes(".") || /^[a-z]/.test(m[1]!)) out.push(m[2]!);
  }
  // A router combined through a method: `clubs.orElse(matches)`, `clubs.combineK(matches)`.
  for (const m of rhs.matchAll(/\b([a-z]\w*)\s*\.\s*(?:orElse|combineK)\s*\(/g)) out.push(m[1]!);
  // A wrapper's block that is only a name: `AdminAuth(cfg) { adminRoutes }`.
  for (const m of rhs.matchAll(/\{\s*([A-Za-z_][\w.]*)\s*\}/g)) out.push(m[1]!);
  const plain = /^\s*([A-Za-z_][\w.]*)\s*$/.exec(rhs);
  if (plain) out.push(plain[1]!);
  return [...new Set(out)];
}

/** The longest operand of a `<+>` read: a routes block runs to some tens of kilobytes. */
const OPERAND_LIMIT = 200_000;

/** Where the operand around a `<+>` starts and ends in `s` (code with strings blanked); null when it is not a plain expression. */
function operandBounds(s: string, op: number): { left: [number, number]; right: [number, number] } | null {
  const isId = (c: string | undefined): boolean => c !== undefined && /[\w.$]/.test(c);
  const openerOf = (at: number): number => {
    let depth = 0;
    for (let i = at; i >= 0 && at - i < OPERAND_LIMIT; i--) {
      const ch = s[i]!;
      if (ch === ")" || ch === "]" || ch === "}") depth++;
      else if (ch === "(" || ch === "[" || ch === "{") {
        depth--;
        if (depth === 0) return i;
      }
    }
    return -1;
  };
  const skipBack = (at: number): number => {
    while (at > 0 && /\s/.test(s[at - 1]!)) at--;
    return at;
  };
  let p = skipBack(op);
  const leftEnd = p;
  for (let guard = 0; guard < 64 && p > 0; guard++) {
    const c = s[p - 1]!;
    if (c === ")" || c === "]" || c === "}") {
      const q = openerOf(p - 1);
      if (q < 0) return null;
      p = q;
      const before = q > 0 ? s[q - 1]! : "";
      // `f(x)`, `f[A](x)`, `f { … }`: the callee is written right before, or after blanks for a block.
      if (isId(before) || before === "]" || before === ")") continue;
      if (s[q] === "{") {
        const w = skipBack(q);
        if (w < q && (isId(s[w - 1]) || s[w - 1] === "]" || s[w - 1] === ")")) {
          p = w;
          continue;
        }
      }
      break;
    }
    if (!isId(c)) break;
    let q = p;
    while (q > 0 && isId(s[q - 1])) q--;
    const dotted = s[q] === ".";
    p = q;
    const w = skipBack(p);
    if (/\bnew$/.test(s.slice(Math.max(0, w - 4), w))) {
      p = w - 3;
      break;
    }
    if (dotted && w > 0 && (isId(s[w - 1]) || s[w - 1] === ")" || s[w - 1] === "]")) {
      p = w;
      continue;
    }
    if (p > 0 && (s[p - 1] === ")" || s[p - 1] === "]")) continue;
    break;
  }
  // Right: after the operator.
  let r = op + 3;
  while (r < s.length && /\s/.test(s[r]!)) r++;
  const rightStart = r;
  for (let guard = 0; guard < 64 && r < s.length; guard++) {
    const c = s[r]!;
    if (c === "(" || c === "[" || c === "{") {
      const close = closeOfText(s, r);
      if (close === null || close - r > OPERAND_LIMIT) return null;
      r = close + 1;
    } else if (isId(c)) {
      while (r < s.length && isId(s[r])) r++;
    } else break;
    // Blanks may precede a block argument or a chained member written on the next line.
    let w = r;
    while (w < s.length && /\s/.test(s[w]!)) w++;
    if (s[w] === "{" || (s[w] === "." && /[A-Za-z_]/.test(s[w + 1] ?? ""))) r = w;
  }
  if (p >= leftEnd || r <= rightStart) return null;
  return { left: [p, leftEnd], right: [rightStart, r] };
}

export function extractHttp4sRoutes(lines: string[], facts: RouteFact[] | undefined, bodyCalls: BodyCalls, bodyLocals?: BodyLocals): RouteInfo[] {
  // Fast gate over the file's lines, never a multiline whole-text scan.
  if (!lines.some((l) => l.includes("org.http4s"))) return [];
  const code = SCALA_CODE.codeLines(lines);
  const kept = SCALA_CODE.commentFreeLines(lines);
  const hasRoutes = code.some((l) => l.includes(".of") || l.includes("TSecAuthService") || l.includes("asAuthed"));
  // A relay (`def routes: HttpRoutes[F] = …`) mounts or composes nothing itself, so the file need not name a router.
  const hasRouter = code.some((l) => l.includes("Router") || l.includes("<+>") || l.includes("HttpRoutes[") || l.includes("AuthedRoutes["));
  if (!hasRoutes && !hasRouter) return [];

  const decls: Decl[] = [];
  const ends = SCALA_CODE.blockEnds(lines);
  for (let i = 0; i < code.length; i++) {
    const m = DECL_RE.exec(code[i]!);
    if (m) decls.push({ kind: m[1]!, name: m[2]!, start: i, end: ends.get(i) ?? i + 1 });
  }
  /** The innermost declaration of `kind` around line `i`. */
  const innermost = (kind: string, i: number): Decl | null => {
    let found: Decl | null = null;
    for (const d of decls) if (d.kind === kind && d.start <= i && d.end > i) found = d;
    return found;
  };
  /** Where line `i` is written: the type and the function around it, as the owner name the router calls use. */
  const ownerOf = (i: number, member: Decl | null): string | null => {
    let type: Decl | null = null;
    for (const d of decls) if (d.kind !== "def" && d.kind !== "val" && d.start <= i && d.end > i) type = d;
    if (!member) return null;
    if (member.name === "apply" && type) return type.name;
    return type ? `${type.name}.${member.name}` : member.name;
  };
  const ownerAt = (i: number): string | null => ownerOf(i, innermost("def", i) ?? valMemberAt(i));
  const valMemberAt = (i: number): Decl | null => {
    const v = innermost("val", i);
    return v && !innermost("def", i) ? v : null;
  };
  /** The `val x = …` declared inside the function `def`, by name, with the text right of its `=`. */
  const localVals = new Map<Decl, Map<string, { decl: Decl; rhs: string }>>();
  const valsOf = (fn: Decl): Map<string, { decl: Decl; rhs: string }> => {
    let known = localVals.get(fn);
    if (known) return known;
    known = new Map();
    for (const d of decls) {
      if (d.kind !== "val" || d.start <= fn.start || d.start >= fn.end || innermost("def", d.start) !== fn) continue;
      const body = kept.slice(d.start, Math.min(d.end, d.start + 40)).join("\n");
      const eq = body.search(EQUALS_RE);
      if (eq >= 0 && !known.has(d.name)) known.set(d.name, { decl: d, rhs: body.slice(eq + 1) });
    }
    localVals.set(fn, known);
    return known;
  };
  /** The owner name of a local `val routes = HttpRoutes.of …`: its rows are the function's, one per val. */
  const routesValOwner = (fn: Decl, name: string): string => `${ownerAt(fn.start) ?? fn.name}.${name}`;

  /** The declared type of each parameter of the function `fn` that has a capitalized one (`club: ClubRoutes[F]` → `ClubRoutes`). */
  const paramLists = new Map<Decl, Map<string, string>>();
  const paramTypes = (fn: Decl): Map<string, string> => {
    let known = paramLists.get(fn);
    if (known) return known;
    known = new Map();
    const head = code.slice(fn.start, Math.min(fn.end, fn.start + 12)).join("\n");
    const open = head.indexOf("(");
    // A def with no parameter list has the first bracket in its body.
    const close = open < 0 || head.slice(0, open).search(EQUALS_RE) >= 0 ? null : closeOfText(head, open);
    if (open >= 0 && close !== null) {
      for (const m of head.slice(open + 1, close).matchAll(/\b([a-z]\w*)\s*:\s*([A-Z]\w*)/g)) if (!known.has(m[1]!)) known.set(m[1]!, m[2]!);
    }
    paramLists.set(fn, known);
    return known;
  };

  const text = kept.join("\n");
  const constants = new Map<string, string>();
  // The first declaration is the default; a later `name = "…"` is an argument elsewhere.
  for (const m of text.matchAll(CONST_RE)) if (!constants.has(m[1]!)) constants.set(m[1]!, m[2]!);
  const queryKeys = new Map<string, { key: string; type: string | null }>();
  for (const m of text.matchAll(QUERY_KEY_RE)) queryKeys.set(m[1]!, { key: m[3]!, type: m[2]?.trim() || null });

  const routes: RouteInfo[] = [];
  /** Routes values of functions (`Owner.val` → the function that holds it). */
  const routesVals = new Map<string, { fn: Decl; owner: string }>();
  /** The rows of each routes block, by the position of its `{`. */
  const blocks = new Map<string, RouteInfo[]>();
  const collect = (i: number, open: number, owner: string | null): void => {
    const close = closeOf(code, i, open);
    if (!close) return;
    const used = facts ? new Map<RouteInfo, Array<{ name: string; index: number }>>() : undefined;
    const rows = casesOf(code, kept, i, open, close, constants, queryKeys, bodyCalls, bodyLocals, used).map((r) => (owner ? { ...r, owner: `fn:${owner}` } : r));
    // The rows were copied above: a row is known by its line, verb and path.
    for (const [row, consts] of used ?? []) for (const c of consts) facts!.push({ kind: PATH_CONSTANT, line: row.line, data: { method: row.httpMethod, path: row.path, ...c } });
    blocks.set(`${i}:${open}`, rows);
    routes.push(...rows);
  };
  if (hasRoutes) {
    for (let i = 0; i < code.length; i++) {
      if (!code[i]!.includes(".of") && !code[i]!.includes("TSecAuthService")) continue;
      ROUTES_OF_RE.lastIndex = 0;
      for (let m: RegExpExecArray | null; (m = ROUTES_OF_RE.exec(code[i]!)); ) {
        if (m[1] !== "{") continue;
        const fn = innermost("def", i);
        const val = fn ? innermost("val", i) : null;
        let owner = ownerAt(i);
        // A local `val routes = HttpRoutes.of { … }` is a router function of its own, mounted by name in the same def.
        if (fn && val && val.start > fn.start && innermost("def", val.start) === fn && /^[a-z]/.test(val.name) && valsOf(fn).get(val.name)?.decl === val) {
          owner = routesValOwner(fn, val.name);
          routesVals.set(owner, { fn, owner: ownerAt(fn.start) ?? fn.name });
        }
        collect(i, m.index + m[0].length - 1, owner);
      }
    }
    // A function that is itself a partial function: `def clubEndpoint(…): AuthEndpoint[F] = { case req @ GET -> Root asAuthed _ => … }`.
    for (const d of decls) {
      if (d.kind !== "def" || !code[d.start]!.includes("=")) continue;
      const at = partialFunctionBody(code, d);
      if (at) collect(at.line, at.col, ownerAt(d.start));
    }
  }
  if (facts) {
    const file = readImports(kept);
    const declared = new Set(decls.map((d) => d.name));
    const sent = new Set<string>();
    /** The callees a name stands for in the function at `line`: a local val is its right-hand side's callees; an imported function its object's. */
    const calleesOf = (callee: string, line: number, seen: Set<string>): string[] => {
      const fn = innermost("def", line);
      const dot = callee.indexOf(".");
      const head = dot < 0 ? callee : callee.slice(0, dot);
      const local = fn && /^[a-z]/.test(head) ? valsOf(fn).get(head) : undefined;
      if (local && fn) {
        if (dot < 0) {
          const owner = routesValOwner(fn, head);
          const out: string[] = [];
          if (routesVals.has(owner)) out.push(owner);
          // A router written in the val mounts its own pairs where it is written.
          if (ROUTER_TEST_RE.test(local.rhs) || HOLDS_ROUTES_RE.test(local.rhs)) return out;
          if (!seen.has(owner) && seen.size < 4) {
            seen.add(owner);
            for (const inner of mountCallees(local.rhs)) if (!/\.of$/.test(inner)) out.push(...calleesOf(inner, local.decl.start, seen));
          }
          return out;
        }
        // `club.routes` where `val club = new ClubRoutes(x)`: the type's member.
        const made = MADE_LOCAL_RE.exec(local.rhs);
        if (made) return [`${made[1]}.${callee.slice(dot + 1)}`];
        return [callee];
      }
      // `club.routes` where `club: ClubRoutes[F]` is a parameter: the type's member.
      const typed = fn && dot > 0 && /^[a-z]/.test(head) ? paramTypes(fn).get(head) : undefined;
      if (typed) return [`${typed}.${callee.slice(dot + 1)}`];
      if (dot < 0 && /^[a-z]/.test(callee) && !declared.has(callee)) {
        const from = file.named.get(callee);
        if (from) return [`${from}.${callee}`];
        if (file.wildcards.length > 0 && file.wildcards.length <= 4) return file.wildcards.map((o) => `${o}.${callee}`);
      }
      return [callee];
    };
    /** The names a function's mounts and compositions use, by function: a composition val none of them names is what the function hands on. */
    const mentioned = new Set<string>();
    const emit = (line: number, callee: string, prefix: string, unresolved?: string, made?: ConstructionFact): void => {
      const owner = ownerAt(line);
      const around = innermost("def", line);
      if (around) mentioned.add(`${around.start}:${callee}`);
      for (const target of calleesOf(callee, line, new Set())) {
        // A function never mounts itself, nor the bare name of its own method (`endpoints` in `Club.endpoints`).
        if (target === owner || (owner !== null && target === owner.slice(owner.lastIndexOf(".") + 1))) continue;
        const key = `${owner ?? ""}|${target}|${prefix}${unresolved === undefined ? "" : `|${unresolved}`}`;
        if (sent.has(key)) continue;
        sent.add(key);
        const call: Http4sRouterCall = {
          callee: target, prefix, relative: owner !== null, guards: [], ...(unresolved !== undefined ? { unresolved } : {}),
          ...(made ? { constructed: { cls: made.cls, arity: made.arity }, ...(Object.keys(made.named).length > 0 ? { overrides: made.named } : {}) } : {}),
        };
        facts.push({ kind: ROUTER_CALL, line: line + 1, ...(owner ? { owner } : {}), data: call });
      }
    };
    if (hasRouter) {
      readRouterMounts(code, kept, constants, emit, (line, open, prefix, unresolved) => {
        const rows = blocks.get(`${line}:${open}`);
        const owner = ownerAt(line);
        if (!rows?.length || !owner || rows[0]!.owner !== `fn:${owner}`) return;
        // The block is a router function of its own, mounted at its pair's prefix.
        const own = `${owner}.of@${line + 1}`;
        for (const r of rows) r.owner = `fn:${own}`;
        emit(line, own, prefix, unresolved);
      });
    }
    // A `val all = a <+> b` waits for the function to say what it does with `all`.
    const localValAt = (line: number): string | null => {
      const fn = innermost("def", line);
      const val = fn ? innermost("val", line) : null;
      return fn && val && val.start > fn.start && valsOf(fn).get(val.name)?.decl === val ? `${fn.start}:${val.name}` : null;
    };
    const waiting = readCompositions(code, kept, emit, localValAt);
    readRelays(code, kept, decls, ownerAt, emit);
    readConstructions(code, kept, decls, facts);
    for (const [key, calls] of waiting) if (!mentioned.has(key)) for (const c of calls) emit(c.line, c.callee, "");
    // A local routes val nothing in its function mounts is what the function hands on.
    for (const [valOwner, { fn, owner }] of routesVals) {
      if ([...sent].some((k) => k.includes(`|${valOwner}|`))) continue;
      const key = `${owner}|${valOwner}|`;
      if (sent.has(key)) continue;
      sent.add(key);
      facts.push({ kind: ROUTER_CALL, line: fn.start + 1, owner, data: { callee: valOwner, prefix: "", relative: true, guards: [] } satisfies RouterCall });
    }
  }
  return routes;
}

/** The `{` that opens a function body made of `case` rows: `def f(x: Int): AuthEndpoint[F] = { case … }`. */
function partialFunctionBody(code: readonly string[], d: Decl): { line: number; col: number } | null {
  let depth = 0;
  let eq: { line: number; col: number } | null = null;
  for (let i = d.start; i < Math.min(d.end, d.start + 12, code.length) && !eq; i++) {
    const line = code[i]!;
    for (let c = 0; c < line.length; c++) {
      const ch = line[c]!;
      if (ch === "(" || ch === "[" || ch === "{") {
        if (ch === "{" && depth === 0) return null;
        depth++;
      } else if (ch === ")" || ch === "]" || ch === "}") depth--;
      else if (depth === 0 && ch === "=" && line[c + 1] !== ">" && line[c + 1] !== "=" && !"<>!=".includes(line[c - 1] ?? " ")) {
        eq = { line: i, col: c + 1 };
        break;
      }
    }
  }
  if (!eq) return null;
  for (let i = eq.line; i < Math.min(code.length, eq.line + 3); i++) {
    const rest = code[i]!.slice(i === eq.line ? eq.col : 0);
    if (/^\s*$/.test(rest)) continue;
    const m = /^\s*\{/.exec(rest);
    if (!m) return null;
    const col = (i === eq.line ? eq.col : 0) + m[0].length - 1;
    const after = rest.slice(m[0].length);
    if (/^\s*case\s/.test(after)) return { line: i, col };
    if (!/^\s*$/.test(after)) return null;
    for (let j = i + 1; j < Math.min(code.length, i + 4); j++) {
      if (/^\s*$/.test(code[j]!)) continue;
      return /^\s*case\s/.test(code[j]!) ? { line: i, col } : null;
    }
    return null;
  }
  return null;
}

/** The functions a file imports by name (`import league.routes.ClubRoutes.clubRoutes` → `clubRoutes` from `ClubRoutes`) and the objects it imports everything from. */
function readImports(kept: readonly string[]): { named: Map<string, string>; wildcards: string[] } {
  const named = new Map<string, string>();
  const wildcards: string[] = [];
  for (let i = 0; i < kept.length; i++) {
    if (!kept[i]!.startsWith("import ")) continue;
    let stmt = kept[i]!;
    for (let j = i + 1; j < Math.min(kept.length, i + 8) && (stmt.split("{").length > stmt.split("}").length); j++) stmt += " " + kept[j]!.trim();
    const m = /^import\s+([\w.]+)\.(?:\{([^}]*)\}|(\w+))\s*$/.exec(stmt.trim());
    if (!m) continue;
    const obj = m[1]!.slice(m[1]!.lastIndexOf(".") + 1);
    if (!/^[A-Z]/.test(obj)) continue;
    const names = m[2] !== undefined ? m[2].split(",") : [m[3]!];
    for (const n of names) {
      const sel = /^\s*(\w+)(?:\s*=>\s*(\w+))?\s*$/.exec(n);
      if (!sel) continue;
      if (sel[1] === "_") wildcards.push(obj);
      else if (/^[a-z]/.test(sel[1]!)) named.set(sel[2] ?? sel[1]!, obj);
    }
  }
  return { named, wildcards };
}

/** `a <+> b <+> c`: every operand that is a plain name or call hands its routes on at no prefix; the routes blocks written inline are the function's own. */
function readCompositions(
  code: readonly string[],
  kept: readonly string[],
  emit: (line: number, callee: string, prefix: string) => void,
  localValAt: (line: number) => string | null,
): Map<string, Array<{ line: number; callee: string }>> {
  const waiting = new Map<string, Array<{ line: number; callee: string }>>();
  if (!code.some((l) => l.includes("<+>"))) return waiting;
  const flat = code.join("\n");
  const flatKept = kept.join("\n");
  const lineAt: number[] = [];
  for (let i = 0, off = 0; i < code.length; i++) {
    lineAt.push(off);
    off += code[i]!.length + 1;
  }
  const lineOf = (at: number): number => {
    let lo = 0;
    let hi = lineAt.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineAt[mid]! <= at) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  // A `<+>` inside a `Router(…)` pair is part of that pair's mount, at the pair's prefix.
  const routerSpans: Array<[number, number]> = [];
  if (flat.includes("Router")) {
    for (const m of flat.matchAll(ROUTER_RE)) {
      const open = m.index! + m[0].length - 1;
      const close = closeOfText(flat, open);
      if (close !== null) routerSpans.push([open, close]);
    }
  }
  const seen = new Set<number>();
  for (let at = flat.indexOf("<+>"); at >= 0; at = flat.indexOf("<+>", at + 3)) {
    if (routerSpans.some(([open, close]) => at > open && at < close)) continue;
    const bounds = operandBounds(flat, at);
    if (!bounds) continue;
    for (const [from, to] of [bounds.left, bounds.right]) {
      if (seen.has(from)) continue;
      seen.add(from);
      const operand = flatKept.slice(from, to);
      if (HOLDS_ROUTES_RE.test(operand) || /\bRouter\b|\bcase\s/.test(operand)) continue;
      const line = lineOf(from);
      const val = localValAt(line);
      for (const callee of mountCallees(operand)) {
        if (val) (waiting.get(val) ?? waiting.set(val, []).get(val)!).push({ line, callee });
        else emit(line, callee, "");
      }
    }
  }
  return waiting;
}

/** The `case Method -> Path =>` rows of one `HttpRoutes.of { … }` block. */
function casesOf(
  code: readonly string[],
  kept: readonly string[],
  openLine: number,
  openCol: number,
  close: { line: number; col: number },
  constants: ReadonlyMap<string, string>,
  queryKeys: ReadonlyMap<string, { key: string; type: string | null }>,
  bodyCalls: BodyCalls,
  bodyLocals?: BodyLocals,
  /** Filled with the constant segments of each row's path, by row. */
  constantsOf?: Map<RouteInfo, PathPart["consts"]>,
): RouteInfo[] {
  // The top-level `case` lines: depth 1 at the line start (the block's own brace is depth 0 after it).
  const starts: Array<{ line: number; col: number }> = [];
  let depth = 0;
  for (let i = openLine; i <= close.line; i++) {
    const line = code[i]!;
    const from = i === openLine ? openCol : 0;
    const limit = i === close.line ? close.col : line.length;
    if (depth === 1 || i === openLine) {
      const tail = i === openLine ? line.slice(openCol + 1, limit) : line.slice(0, limit);
      const c = /^\s*case\s/.exec(tail);
      if (c && (i === openLine || depth === 1)) starts.push({ line: i, col: (i === openLine ? openCol + 1 : 0) + c[0].length });
    }
    for (let c = from; c < limit; c++) {
      const ch = line[c]!;
      if (ch === "(" || ch === "{" || ch === "[") depth++;
      else if (ch === ")" || ch === "}" || ch === "]") depth--;
    }
  }
  const routes: RouteInfo[] = [];
  for (let k = 0; k < starts.length; k++) {
    const s = starts[k]!;
    const stop = starts[k + 1]?.line ?? close.line + 1;
    // The header runs to the `=>` outside brackets, over at most a few lines.
    let header = "";
    let arrow: { line: number; col: number } | null = null;
    let d = 0;
    scan: for (let i = s.line; i < Math.min(stop + 1, s.line + 8, code.length); i++) {
      const c = code[i]!;
      const kc = kept[i]!;
      for (let col = i === s.line ? s.col : 0; col < c.length; col++) {
        const ch = c[col]!;
        if (ch === "(" || ch === "[" || ch === "{") d++;
        else if (ch === ")" || ch === "]" || ch === "}") d--;
        else if (d === 0 && ch === "=" && c[col + 1] === ">") {
          header += kc.slice(i === s.line ? s.col : 0, col);
          arrow = { line: i, col: col + 2 };
          break scan;
        }
      }
      header += kc.slice(i === s.line ? s.col : 0) + " ";
    }
    if (!arrow) continue;
    const guardAt = topLevel(header, (t, i) => (/^\s+if\s/.test(t.slice(i, i + 5)) ? 1 : 0))[0];
    const pattern = (guardAt === undefined ? header : header.slice(0, guardAt)).replace(/\s+/g, " ").trim();
    const m = /^(?:\w+\s*@\s*)?(\(?\s*[A-Z]+(?:\s*\|\s*[A-Z]+)*\s*\)?)\s*->\s*([\s\S]*)$/.exec(pattern);
    if (!m) continue;
    const verbs = m[1]!.replace(/[()\s]/g, "").split("|");
    if (verbs.some((v) => !VERBS.has(v))) continue;
    const queryAt = topLevel(m[2]!, (t, i) => (t.startsWith(":?", i) ? 2 : 0))[0];
    const pathText = (queryAt === undefined ? m[2]! : m[2]!.slice(0, queryAt)).replace(/\s+as(?:Authed)?\s+\w+\s*$/, "");
    const path = parsePath(pathText, constants);
    if (!path) continue;
    const params: RouteParamInfo[] = path.params.map((p) => inferredParam(p.name, p.type, path.path, "route"));
    if (queryAt !== undefined) {
      for (const q of m[2]!.slice(queryAt).matchAll(/([\w.]+)\s*\(/g)) {
        const known = queryKeys.get(q[1]!.slice(q[1]!.lastIndexOf(".") + 1));
        if (known) params.push(inferredParam(known.key, known.type, path.path, "query"));
      }
    }
    const bodyEnd = starts[k + 1]?.line ?? close.line;
    const bodyText = kept[arrow.line]!.slice(arrow.col).trim();
    const oneLine = /^\s*$/.test(code.slice(arrow.line + 1, bodyEnd).join(""));
    const handler = oneLine ? handlerOf(bodyText) : null;
    const calls = bodyCalls(arrow.line + 1, Math.min(bodyEnd, code.length), { line: arrow.line, column: arrow.col });
    // The body's own bindings (`res <- club.add(c)`), from the arrow on: a name several cases of one handler bind is each case's own.
    const localTypes = bodyLocals?.([bodyText, ...kept.slice(arrow.line + 1, Math.min(bodyEnd, kept.length))]);
    for (const verb of verbs) {
      const route: RouteInfo = { path: path.path, httpMethod: verb, kind: "api", handler, calls, middleware: [], line: s.line + 1, ...(localTypes?.length ? { localTypes } : {}) };
      applyRouteMeta(route, { params: params.map((p) => ({ ...p })) });
      if (path.consts.length > 0) constantsOf?.set(route, path.consts);
      routes.push(route);
    }
  }
  return routes;
}

/**
 * A router key written as a string template: its leading segments, a segment with a value in it as `:name`. A key whose
 * first segment is not known (`cfg.base + "/clubs"`, a value or a call) keeps the segments after it as the tail of a
 * mount that says so (`unresolved`); a key that is no string expression at all is that unknown head alone.
 */
function keyTemplate(expr: string, constants: ReadonlyMap<string, string>): { path: string; unresolved: boolean } {
  let template = "";
  for (const term of topLevelSplit(expr, "+")) {
    const t = term.trim();
    let m: RegExpExecArray | null;
    if ((m = /^"([^"\n]*)"$/.exec(t))) template += m[1];
    else if ((m = /^s"([^"\n]*)"$/.exec(t))) template += m[1]!.replace(/\$\{([^}]*)\}|\$(\w+)/g, (_x, a: string | undefined, b: string | undefined) => `{${/(\w+)\W*$/.exec(a ?? b ?? "")?.[1] ?? "value"}}`);
    else if (/^[A-Za-z_]\w*$/.test(t) && constants.has(t)) template += constants.get(t)!;
    else if ((m = /(\w+)\s*$/.exec(t))) template += `{${m[1]}}`;
    else template += "{value}";
  }
  const segments = template.split("/").filter(Boolean);
  const named = (seg: string): string => {
    // A brace that names no value is the key's own text (`"/api/{club-id}"`).
    const value = /\{(\w+)\}/.exec(seg)?.[1];
    return value ? `:${value}` : seg;
  };
  if (segments.length === 0) return { path: template, unresolved: template.includes("{") };
  if (segments[0]!.includes("{")) return { path: segments.slice(1).map(named).join("/"), unresolved: true };
  return { path: segments.map(named).join("/"), unresolved: false };
}

/**
 * `Router("/clubs" -> ClubRoutes(x), "matches" -> routes)`: one `router-call` per call the right-hand side names, at the
 * mount's prefix; a `Router(…)` written inside a pair mounts under that pair's prefix.
 */
function readRouterMounts(
  code: readonly string[],
  kept: readonly string[],
  constants: ReadonlyMap<string, string>,
  emit: (line: number, callee: string, prefix: string, unresolved?: string) => void,
  inline: (line: number, col: number, prefix: string, unresolved?: string) => void,
): void {
  const handled = new Set<string>();
  const mount = (line: number, open: number, outer: string, outerUnresolved?: string): void => {
    const close = closeOf(code, line, open);
    if (!close) return;
    const rows: string[] = [];
    for (let l = line; l <= close.line; l++) {
      const from = l === line ? open + 1 : 0;
      const to = l === close.line ? close.col : kept[l]!.length;
      rows.push(kept[l]!.slice(from, to));
    }
    const body = rows.join("\n");
    /** The line and column of `body[at]` in the file. */
    const locate = (at: number): { line: number; col: number } => {
      const before = body.slice(0, at);
      const nl = before.lastIndexOf("\n");
      return nl < 0 ? { line, col: open + 1 + at } : { line: line + before.split("\n").length - 1, col: at - nl - 1 };
    };
    const cuts = topLevel(body, (t, k) => (t[k] === "," ? 1 : 0));
    let from = 0;
    for (const cut of [...cuts, body.length]) {
      const pair = body.slice(from, cut);
      const tuple = /^\s*\(\s*("[^"\n]*")\s*,\s*([\s\S]+?)\s*\)\s*$/.exec(pair);
      const keyed = tuple ? null : topLevel(pair, (t, k) => (t.startsWith("->", k) ? 2 : t.startsWith("→", k) ? 1 : 0))[0];
      const arrow = tuple ? { key: tuple[1]!, rhs: tuple[2]! } : keyed === undefined || keyed === null ? null : { key: pair.slice(0, keyed).trim(), rhs: pair.slice(keyed + (pair[keyed] === "→" ? 1 : 2)).trim() };
      const rhsAt = from + (arrow ? pair.lastIndexOf(arrow.rhs) : 0);
      const pairLine = locate(from).line;
      from = cut + 1;
      if (!arrow) continue;
      // The key is a literal, a `val` naming one, or a template whose leading segments are literal; one whose head is not
      // known mounts its tail unplaced.
      const key = keyTemplate(arrow.key.replace(/^`(\w+)`$/, "$1"), constants);
      const prefix = outer ? joinRoutePrefix(outer, key.path) : key.path;
      const unresolved = outerUnresolved ?? (key.unresolved ? `mount:${cutText(arrow.key.replace(/\s+/g, " "), 60)}` : undefined);
      for (const callee of mountCallees(arrow.rhs)) emit(pairLine, callee, prefix, unresolved);
      const nested: Array<[number, number]> = [];
      for (const n of arrow.rhs.matchAll(ROUTER_RE)) {
        nested.push([n.index!, closeOfText(arrow.rhs, n.index! + n[0].length - 1) ?? arrow.rhs.length]);
        const at = locate(rhsAt + n.index!);
        const key = `${at.line}:${at.col}`;
        if (handled.has(key)) continue;
        handled.add(key);
        mount(at.line, at.col + n[0].length - 1, prefix, unresolved);
      }
      // A routes block written in the pair itself (`"/api" -> HttpRoutes.of { … }`) is served at the pair's prefix; one inside a nested `Router` is that pair's.
      for (const n of arrow.rhs.matchAll(ROUTES_OF_RE)) {
        if (n[1] !== "{" || nested.some(([a, z]) => a < n.index! && n.index! < z)) continue;
        const at = locate(rhsAt + n.index!);
        inline(at.line, at.col + n[0].length - 1, prefix, unresolved);
      }
    }
  };
  for (let i = 0; i < code.length; i++) {
    if (!code[i]!.includes("Router")) continue;
    for (const m of code[i]!.matchAll(ROUTER_RE)) {
      if (handled.has(`${i}:${m.index}`)) continue;
      handled.add(`${i}:${m.index}`);
      mount(i, m.index! + m[0].length - 1, "");
    }
  }
}

/** `def apply(...): HttpRoutes[F] = new ClubRoutes[F](...).routes`, `def matches: HttpRoutes[F] = MatchRoutes(x)` — a function that only hands another's router on. */
function readRelays(code: readonly string[], kept: readonly string[], decls: readonly Decl[], ownerAt: (i: number) => string | null, emit: (line: number, callee: string, prefix: string, unresolved?: string, made?: ConstructionFact) => void): void {
  for (const d of decls) {
    if (d.kind !== "def") continue;
    const head = code.slice(d.start, Math.min(d.end, d.start + 8)).join("\n");
    const eq = head.search(/=(?!>)/);
    if (!/\b(?:HttpRoutes|AuthedRoutes)\s*\[/.test(eq < 0 ? head : head.slice(0, eq))) continue;
    const body = kept.slice(d.start, Math.min(d.end, d.start + 60)).join("\n");
    if (HOLDS_ROUTES_RE.test(body) || /\bRouter\b/.test(body)) continue;
    const rhs = body.slice(body.search(/=(?!>)/) + 1);
    if (!ownerAt(d.start)) continue;
    // The router the relay's right side builds and takes a member of (`new ClubRoutes(x, path = "q").routes`): the
    // construction it was built from goes with the call, which the plain mount below would drop as the same key.
    const direct = builtRouter(rhs) ?? blockRouter(rhs);
    if (direct) emit(d.start, direct.callee, "", undefined, direct.made);
    for (const callee of mountCallees(rhs)) emit(d.start, callee, "");
    for (const b of boundRouters(rhs)) emit(d.start, b.callee, "", undefined, b.made);
  }
}

/** A relay's right side that is `new Cls(args).member` (or `Cls(args).member`): the member, with the construction's arguments. */
function builtRouter(rhs: string): BoundRouter | null {
  const text = rhs.trim();
  const made = MADE_BOUND_RE.exec(text);
  if (!made) return null;
  const open = made[0].length - 1;
  const close = closeOfText(text, open);
  const member = close === null ? null : /^\s*\.(\w+)/.exec(text.slice(close + 1));
  const args = member ? argumentsOf(text, open) : null;
  return member && args ? { callee: `${made[1]}.${member[1]}`, made: { cls: made[1]!, ...args } } : null;
}

/** The `name = value` bindings of a block or for-comprehension, one per line, the first of a name. */
function bindingsOf(rhs: string): Map<string, string> {
  const bound = new Map<string, string>();
  for (const line of rhs.split("\n")) {
    const m = /^\s*(?:val\s+)?([a-z]\w*)\s*=(?![=>])(.+)$/.exec(line);
    if (m && !bound.has(m[1]!)) bound.set(m[1]!, m[2]!.trim());
  }
  return bound;
}

/**
 * A relay written as a block whose last expression takes a member of a router the block built (`{ val part = new
 * ClubRoutes(x, path = "q"); part.routes }`), or builds and takes it itself: the member with the construction it came
 * from, as `builtRouter` reads the one-expression form.
 */
function blockRouter(rhs: string): BoundRouter | null {
  const text = rhs.trim();
  if (!text.startsWith("{") || closeOfText(text, 0) !== text.length - 1) return null;
  const inner = text.slice(1, -1);
  const tail = inner.split("\n").map((l) => l.trim()).filter((l) => l !== "").at(-1) ?? "";
  const member = /^([a-z]\w*)\.(\w+)$/.exec(tail);
  if (!member) return builtRouter(tail);
  const value = bindingsOf(inner).get(member[1]!) ?? "";
  const made = MADE_BOUND_RE.exec(value);
  if (!made) return null;
  const args = argumentsOf(value, made[0].length - 1);
  return { callee: `${made[1]}.${member[2]}`, ...(args ? { made: { cls: made[1]!, ...args } } : {}) };
}

/**
 * The routers a relay builds in a for-comprehension or a block and applies to the request: `part = new ClubRoutes(x)`,
 * `routes = part.routes`, `resp <- routes(req)` hands `ClubRoutes.routes` on; a binding is a type's member or a call's result.
 */
function boundRouters(rhs: string): BoundRouter[] {
  const bound = bindingsOf(rhs);
  if (bound.size === 0) return [];
  const typeOf = (name: string): string | null => {
    const made = MADE_BOUND_RE.exec(bound.get(name) ?? "");
    return made ? made[1]! : null;
  };
  /** What the binding's constructor call gives: its class, argument count and named literals. */
  const madeOf = (name: string): ConstructionFact | undefined => {
    const text = bound.get(name) ?? "";
    const made = MADE_BOUND_RE.exec(text);
    const args = made ? argumentsOf(text, made[0].length - 1) : null;
    return made && args ? { cls: made[1]!, ...args } : undefined;
  };
  const out: BoundRouter[] = [];
  for (const [name, value] of bound) {
    // Only a binding the relay applies to a request is a router it hands on.
    if (!new RegExp(`\\b${escapeRegex(name)}\\s*(?:\\.run\\s*)?\\(\\s*\\w+\\s*\\)`).test(rhs)) continue;
    const member = /^([a-z]\w*)\.(\w+)$/.exec(value);
    const type = member ? typeOf(member[1]!) : null;
    if (member && type) {
      const made = madeOf(member[1]!);
      out.push({ callee: `${type}.${member[2]}`, ...(made ? { made } : {}) });
    } else out.push(...mountCallees(value).map((callee) => ({ callee })));
  }
  return out;
}

/** Each `def apply(…)` of an `object X` that builds `new X(…)` states the named literals it gives (none, too) for its parameter count: two of one count decide nothing. */
function readConstructions(code: readonly string[], kept: readonly string[], decls: readonly Decl[], facts: RouteFact[]): void {
  for (const d of decls) {
    if (d.kind !== "def" || d.name !== "apply") continue;
    let owner: Decl | null = null;
    for (const o of decls) if (o.kind === "object" && o.start < d.start && o.end >= d.end) owner = o;
    if (!owner) continue;
    const head = kept.slice(d.start, Math.min(d.end, d.start + 12)).join("\n");
    const open = head.indexOf("(");
    const closeParams = open < 0 ? null : closeOfText(head, open);
    if (open < 0 || closeParams === null) continue;
    const params = topLevelSplit(head.slice(open + 1, closeParams), ",").filter((p) => p.trim()).length;
    const body = kept.slice(d.start, Math.min(d.end, d.start + 60)).join("\n").slice(closeParams + 1);
    // `matchAll` scans a copy: the shared pattern's `lastIndex` stays 0 for its other readers, whatever the file order.
    for (const m of body.matchAll(NEW_CLASS_RE)) {
      if (m[1] !== owner.name) continue;
      const args = argumentsOf(body, m.index + m[0].length - 1);
      if (!args) continue;
      facts.push({ kind: ROUTER_CONSTRUCTION, line: d.start + 1, data: { cls: owner.name, arity: params, named: args.named } satisfies ConstructionFact });
      break;
    }
  }
}

function closeOfText(text: string, open: number): number | null {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return null;
}

/**
 * A router built through a companion `apply` takes the named values that `apply` gives its constructor: the call that
 * names the class with as many arguments as exactly one `apply` has. A value the call itself names wins.
 */
function giveConstructionOverrides(analyses: readonly FileAnalysis[]): void {
  const byClass = new Map<string, ConstructionFact[]>();
  for (const a of analyses) {
    for (const f of a.routeFacts ?? []) {
      if (f.kind !== ROUTER_CONSTRUCTION) continue;
      const c = f.data as ConstructionFact;
      (byClass.get(c.cls) ?? byClass.set(c.cls, []).get(c.cls)!).push(c);
    }
  }
  if (byClass.size === 0) return;
  for (const a of analyses) {
    for (const f of a.routeFacts ?? []) {
      if (f.kind !== ROUTER_CALL) continue;
      const call = f.data as Http4sRouterCall;
      const made = call.constructed;
      if (!made) continue;
      const same = (byClass.get(made.cls) ?? []).filter((c) => c.arity === made.arity);
      if (same.length === 1) call.overrides = { ...same[0]!.named, ...call.overrides };
    }
  }
}

const commonDirs = (a: string, b: string): number => {
  const x = a.split("/");
  const y = b.split("/");
  let n = 0;
  while (n < x.length - 1 && n < y.length - 1 && x[n] === y[n]) n++;
  return n;
};

/**
 * The function a callee names, among the router functions the scan knows: `Club.routes` as written, then with leading
 * package or value qualifiers dropped (`league.ClubRoutes(x)`, `templates.doc`); a capitalized qualifier is never
 * dropped. Several of that name: the caller's own file, else its sub-project; still several joins none.
 */
export const http4sRouterResolver: RouteResolver = {
  id: "http4s-router-functions",
  languages: ["scala"],
  priority: 45,
  consumes: [ROUTER_CALL, ROUTER_CONSTRUCTION, PATH_CONSTANT],
  resolve(analyses: FileAnalysis[]): void {
    giveConstructionOverrides(analyses);
    const constantsByRow = new Map<FileAnalysis, Map<string, Array<{ name: string; index: number }>>>();
    for (const a of analyses) {
      for (const f of a.routeFacts ?? []) {
        if (f.kind !== PATH_CONSTANT) continue;
        const { method, path, name, index } = f.data as { method: string | null; path: string; name: string; index: number };
        const rows = constantsByRow.get(a) ?? constantsByRow.set(a, new Map()).get(a)!;
        const key = `${f.line}|${method}|${path}`;
        (rows.get(key) ?? rows.set(key, []).get(key)!).push({ name, index });
      }
    }
    const project = new Map(analyses.map((a) => [a.filePath, a.projectId]));
    resolveRouterFunctions(analyses, {
      unitOf: (f) => f,
      pathConstants: (file, row) => constantsByRow.get(file)?.get(`${row.line}|${row.httpMethod}|${row.path}`),
      target(callee, caller, keysNamed) {
        const segs = callee.split(".");
        for (let k = 0; k < segs.length; k++) {
          if (k > 0 && /^[A-Z]/.test(segs[k - 1]!)) break;
          let keys = keysNamed(segs.slice(k).join("."));
          if (keys.length === 0) continue;
          // An unqualified lowercase name is a local val or def: only the caller's own file declares it.
          if (segs.length === 1 && /^[a-z]/.test(callee)) {
            keys = keys.filter((key) => key.startsWith(`${caller.filePath}#`));
            return keys.length === 1 ? keys[0]! : null;
          }
          // A dropped package qualifier narrows to the files whose path holds it.
          if (k > 0) {
            const quals = segs.slice(0, k);
            const byPath = keys.filter((key) => {
              const dirs = key.slice(0, key.indexOf("#")).split("/").slice(0, -1);
              return quals.some((q) => dirs.includes(q));
            });
            if (byPath.length > 0) keys = byPath;
          }
          const own = keys.filter((key) => key.startsWith(`${caller.filePath}#`));
          if (own.length === 1) return own[0]!;
          const same = keys.filter((key) => project.get(key.slice(0, key.indexOf("#"))) === caller.projectId);
          if (same.length === 1) return same[0]!;
          if (keys.length === 1) return keys[0]!;
          // Several in one sub-project: the nearest folder to the caller, when one is strictly nearest.
          const near = (key: string): number => commonDirs(key.slice(0, key.indexOf("#")), caller.filePath);
          const pool = same.length > 0 ? same : keys;
          const best = Math.max(...pool.map(near));
          const nearest = pool.filter((key) => near(key) === best);
          return nearest.length === 1 ? nearest[0]! : null;
        }
        return null;
      },
    });
  },
};
