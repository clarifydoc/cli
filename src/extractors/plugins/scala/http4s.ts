import type { CallInfo, FileAnalysis, RouteFact, RouteInfo, RouteParamInfo } from "../../../types/analysis.js";
import type { RouteResolver } from "../../route-resolvers/base.js";
import { applyRouteMeta, inferredParam } from "../../shared/route-metadata.js";
import { SCALA_CODE } from "./blocks.js";
import { ROUTER_CALL, joinRoutePrefix, resolveRouterFunctions, type RouterCall } from "../shared/router-functions.js";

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

const VERBS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);
const ROUTES_OF_RE = /\b(?:HttpRoutes|AuthedRoutes|ContextRoutes)\.of\b(?:\s*\[[^\]\n]*\])?\s*([{(])/g;
const ROUTER_RE = /\bRouter\s*(?:\[[^\]\n]*\])?\s*\(/g;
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

/** The text up to the first `until` at bracket depth 0 (strings of `kept` are skipped over), and where it stopped. */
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

/** `(Root / "version")` → `Root / "version"`: one pair of parentheses that encloses the whole text. */
function stripParens(text: string): string {
  let t = text.trim();
  while (t.startsWith("(") && closeOfText(t, 0) === t.length - 1) t = t.slice(1, -1).trim();
  return t;
}

interface PathPart {
  path: string;
  params: Array<{ name: string; type: string | null }>;
}

/** `Root / "clubs" / IntVar(id) / rest @ _*` → `/clubs/:id/:rest`; null for a pattern that is not a `Root`-headed path. */
function parsePath(raw: string, constants: ReadonlyMap<string, string>): PathPart | null {
  const text = stripParens(raw);
  if (text === "_") return { path: "/:path", params: [{ name: "path", type: null }] };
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
  const variable = (name: string, type: string | null): string => {
    const n = /^[A-Za-z_]\w*$/.test(name) ? name : "param";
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
    else if ((m = /^`(\w+)`$/.exec(tok))) segments.push(constants.get(m[1]!) ?? variable(m[1]!, null));
    else if ((m = /^(\w+)\s*@\s*_\*$/.exec(tok))) segments.push(variable(m[1]!, null));
    else if ((m = /^[\w.]+\s*\(\s*(\w+)\s*(?::[^)]*)?\)$/.exec(tok))) segments.push(variable(m[1]!, PATH_VARS[/^\w+/.exec(tok)![0]] ?? null));
    else if ((m = /^(\w+)\s*~\s*(?:"[^"]*"|\w+)$/.exec(tok))) segments.push(variable(m[1]!, null));
    else if (/^[A-Za-z_]\w*$/.test(tok) && !/^[A-Z]/.test(tok)) segments.push(variable(tok, null));
    else if (tok === "_") segments.push(variable("param", null));
    else if ((m = /^\(\s*(\w+)\s*:/.exec(tok))) segments.push(variable(m[1]!, null));
    else return null;
  }
  return { path: "/" + segments.join("/"), params };
}

/** The `CallInfo`s of a body: the plugin states how calls are read. */
export type BodyCalls = (startIdx: number, endIdx: number, inline: { line: number; column: number }) => CallInfo[];

/** A body that is exactly one call, as a handler: `showClub(req)` → `showClub`, `ClubHandler.add(req)` → `ClubHandler.add`. */
function handlerOf(body: string): string | null {
  const m = /^(?:this\.)?(?:([A-Z]\w*)\.)?([a-z]\w*)\s*(?:\[[^\]\n]*\])?\s*\(([^()]*)\)$/.exec(body.trim());
  if (!m || NOT_A_MOUNT.has(m[2]!)) return null;
  return m[1] ? `${m[1]}.${m[2]}` : m[2]!;
}

/** The call names inside a router argument's right-hand side: `Guard(a) { t => secured(t) }` → `Guard`, `secured`; `new Club(x).routes` → `Club.routes`. */
function mountCallees(rhs: string): string[] {
  const out: string[] = [];
  // A constructor is no router function: only its member (`new Club(x).routes`, below) is.
  const text = rhs.replace(/\bnew\s+[A-Z]\w*\s*(?:\[[^\]\n]*\])?\s*\(/g, "(");
  for (const m of text.matchAll(/([A-Za-z_][\w.]*)\s*(?:\[[^\]\n]*\])?\s*[({]/g)) {
    const name = m[1]!.replace(/\.apply$/, "");
    const leaf = name.slice(name.lastIndexOf(".") + 1);
    // A method called on a value (`backend.item.get(id)`) is no router function; a plain path (`templates.doc`) may be.
    const onValue = name.includes(".") && /^[a-z]/.test(name) && /^[a-z]/.test(leaf);
    if (!NOT_A_MOUNT.has(leaf) && !onValue) out.push(name);
  }
  // `new Club(x).routes`: the member after the constructor.
  for (const m of rhs.matchAll(/\bnew\s+([A-Z]\w*)\s*(?:\[[^\]\n]*\])?\s*\(/g)) {
    const close = closeOfText(rhs, rhs.indexOf("(", m.index!));
    const member = close === null ? null : /^\s*\.\s*(\w+)/.exec(rhs.slice(close + 1))?.[1];
    if (member) out.push(`${m[1]}.${member}`);
  }
  // A wrapper whose one argument is a plain path (`EnvMiddleware(templates.app)`), or a middleware function's one argument
  // a plain name (`authMiddleware(httpRoutes)`); a capitalized call on a bare name is a constructor or an apply on data.
  for (const m of rhs.matchAll(/\b([A-Za-z]\w*)\s*\(\s*([a-z]\w*(?:\.\w+)*)\s*\)/g)) {
    if (m[2]!.includes(".") || /^[a-z]/.test(m[1]!)) out.push(m[2]!);
  }
  // A wrapper's block that is only a name: `AdminAuth(cfg) { adminRoutes }`.
  for (const m of rhs.matchAll(/\{\s*([A-Za-z_][\w.]*)\s*\}/g)) out.push(m[1]!);
  const plain = /^\s*([A-Za-z_][\w.]*)\s*$/.exec(rhs);
  if (plain) out.push(plain[1]!);
  return [...new Set(out)];
}

export function extractHttp4sRoutes(lines: string[], facts: RouteFact[] | undefined, bodyCalls: BodyCalls): RouteInfo[] {
  const code = SCALA_CODE.codeLines(lines);
  const kept = SCALA_CODE.commentFreeLines(lines);
  // Fast gate over the file's lines, never a multiline whole-text scan.
  if (!lines.some((l) => l.includes("org.http4s"))) return [];
  const hasRoutes = code.some((l) => l.includes(".of"));
  const hasRouter = code.some((l) => l.includes("Router"));
  if (!hasRoutes && !hasRouter) return [];

  const decls: Decl[] = [];
  const ends = SCALA_CODE.blockEnds(lines);
  for (let i = 0; i < code.length; i++) {
    const m = DECL_RE.exec(code[i]!);
    if (m) decls.push({ kind: m[1]!, name: m[2]!, start: i, end: ends.get(i) ?? i + 1 });
  }
  /** Where line `i` is written: the type and the function around it, as the owner name the router calls use. */
  const ownerAt = (i: number): string | null => {
    let fn: Decl | null = null;
    let valMember: Decl | null = null;
    let type: Decl | null = null;
    for (const d of decls) {
      if (d.start > i || d.end <= i) continue;
      if (d.kind === "def") fn = d;
      else if (d.kind === "val") valMember = d;
      else type = d;
    }
    const member = fn ?? valMember;
    if (!member) return null;
    if (member.name === "apply" && type) return type.name;
    return type ? `${type.name}.${member.name}` : member.name;
  };

  const text = kept.join("\n");
  const constants = new Map<string, string>();
  // The first declaration is the default; a later `name = "…"` is an argument elsewhere.
  for (const m of text.matchAll(CONST_RE)) if (!constants.has(m[1]!)) constants.set(m[1]!, m[2]!);
  const queryKeys = new Map<string, { key: string; type: string | null }>();
  for (const m of text.matchAll(QUERY_KEY_RE)) queryKeys.set(m[1]!, { key: m[3]!, type: m[2]?.trim() || null });

  const routes: RouteInfo[] = [];
  if (hasRoutes) {
    for (let i = 0; i < code.length; i++) {
      if (!code[i]!.includes(".of")) continue;
      ROUTES_OF_RE.lastIndex = 0;
      for (let m: RegExpExecArray | null; (m = ROUTES_OF_RE.exec(code[i]!)); ) {
        if (m[1] !== "{") continue;
        const open = m.index + m[0].length - 1;
        const close = closeOf(code, i, open);
        if (!close) continue;
        const owner = ownerAt(i);
        routes.push(...casesOf(code, kept, i, open, close, constants, queryKeys, bodyCalls).map((r) => (owner ? { ...r, owner: `fn:${owner}` } : r)));
      }
    }
  }
  if (facts) {
    if (hasRouter) readRouterMounts(code, kept, ownerAt, constants, facts);
    readRelays(code, kept, decls, ownerAt, facts);
  }
  return routes;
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
    const pathText = (queryAt === undefined ? m[2]! : m[2]!.slice(0, queryAt)).replace(/\s+as\s+\w+\s*$/, "");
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
    for (const verb of verbs) {
      const route: RouteInfo = { path: path.path, httpMethod: verb, kind: "api", handler, calls, middleware: [], line: s.line + 1 };
      applyRouteMeta(route, { params: params.map((p) => ({ ...p })) });
      routes.push(route);
    }
  }
  return routes;
}

/**
 * `Router("/clubs" -> ClubRoutes(x), "matches" -> routes)`: one `router-call` per call the right-hand side names, at the
 * mount's prefix; a `Router(…)` written inside a pair mounts under that pair's prefix.
 */
function readRouterMounts(code: readonly string[], kept: readonly string[], ownerAt: (i: number) => string | null, constants: ReadonlyMap<string, string>, facts: RouteFact[]): void {
  const handled = new Set<string>();
  const mount = (line: number, open: number, outer: string): void => {
    const close = closeOf(code, line, open);
    if (!close) return;
    const owner = ownerAt(line);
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
      const arrow = /^\s*(?:"([^"\n]*)"|`?([A-Za-z_]\w*)`?)\s*(?:->|→)\s*([\s\S]+)$/.exec(pair);
      const rhsAt = from + (arrow ? pair.length - arrow[3]!.length : 0);
      from = cut + 1;
      // The key is a literal or a `val` naming one (`prefixPath -> routes`); any other expression mounts nowhere known.
      const key = arrow ? arrow[1] ?? constants.get(arrow[2]!) : undefined;
      if (!arrow || key === undefined) continue;
      const prefix = outer ? joinRoutePrefix(outer, key) : key;
      for (const callee of mountCallees(arrow[3]!)) {
        const call: RouterCall = { callee, prefix, relative: owner !== null, guards: [] };
        facts.push({ kind: ROUTER_CALL, line: line + 1, ...(owner ? { owner } : {}), data: call });
      }
      for (const n of arrow[3]!.matchAll(ROUTER_RE)) {
        const at = locate(rhsAt + n.index!);
        const key = `${at.line}:${at.col}`;
        if (handled.has(key)) continue;
        handled.add(key);
        mount(at.line, at.col + n[0].length - 1, prefix);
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
function readRelays(code: readonly string[], kept: readonly string[], decls: readonly Decl[], ownerAt: (i: number) => string | null, facts: RouteFact[]): void {
  for (const d of decls) {
    if (d.kind !== "def") continue;
    const head = code.slice(d.start, Math.min(d.end, d.start + 8)).join("\n");
    const eq = head.search(/=(?!>)/);
    if (!/\b(?:HttpRoutes|AuthedRoutes)\s*\[/.test(eq < 0 ? head : head.slice(0, eq))) continue;
    const body = kept.slice(d.start, Math.min(d.end, d.start + 12)).join("\n");
    if (/\b(?:HttpRoutes|AuthedRoutes|ContextRoutes)\.of\b|\bRouter\b/.test(body)) continue;
    const rhs = body.slice(body.search(/=(?!>)/) + 1);
    const owner = ownerAt(d.start);
    if (!owner) continue;
    for (const callee of mountCallees(rhs)) {
      if (callee === owner) continue;
      const call: RouterCall = { callee, prefix: "", relative: true, guards: [] };
      facts.push({ kind: ROUTER_CALL, line: d.start + 1, owner, data: call });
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
  consumes: [ROUTER_CALL],
  resolve(analyses: FileAnalysis[]): void {
    const project = new Map(analyses.map((a) => [a.filePath, a.projectId]));
    resolveRouterFunctions(analyses, {
      unitOf: (f) => f,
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
