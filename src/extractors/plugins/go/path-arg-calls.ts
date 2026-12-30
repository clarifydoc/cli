import type { DataSourceInfo, PathArgCall } from "../../../types/analysis.js";
import { callArgs } from "./mq-destinations.js";
import { extractGoImports } from "./imports.js";
import { goSignature, groupedParams, parseGoParam } from "./signature.js";
import { braceDelta, terms as plusTerms } from "./module-values.js";

/**
 * Go request factories and the calls that name their endpoint.
 *
 *     func NewClientRequest(method, url string) *ClientRequest {
 *         return &ClientRequest{url: url, req: &http.Request{Method: method}}   ← a request of `${url}`
 *     }
 *     func NewInternalRequest(ctx context.Context, url, method string) *ClientRequest {
 *         return httplib.NewClientRequest(method, url)                          ← hands its parameters on
 *     }
 *     func Shutdown(ctx context.Context) {
 *         reqURL := setting.LocalURL + "api/internal/manager/shutdown"
 *         req := NewInternalRequest(ctx, reqURL, "POST")                        ← names the endpoint
 *     }
 *
 * The factory's own row carries `${url}` (`goRequestFactoryRows`); each call
 * handing a URL — a literal, a local built from literals and names, or the
 * caller's own URL-named parameter — is a `PathArgCall` the project pass
 * (`expandRequestFactories`) joins to the factory, level by level.
 */

interface GoFunction {
  name: string;
  /** A method (`func (r *T) Name(…)`): reached through its receiver, never by a bare call. */
  method: boolean;
  params: string[];
  /** The parameter list as written, between its parentheses (over lines when the signature spans several). */
  paramText: string;
  start: number;
  end: number;
  /** Takes a `*testing.T`/`testing.TB`: a test helper, whose requests are a test's. */
  testHelper: boolean;
}

const URL_PARAM = /url|uri|path|endpoint|link/i;
const VERB_LITERAL = /^"(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)"$|^http\.Method(Get|Post|Put|Patch|Delete|Head|Options)$/;
const STRING_LIT = /^"((?:[^"\\]|\\.)*)"$|^`([^`]*)`$/;
const NAME = /^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?$/;
/** A path or URL: `/x`, `api/x`, `${base}/x`, `https://…`. */
const URLISH = /^(?:\/|\$\{|https?:\/\/|[\w.-]+\/)\S*$/;
const MIME = /^[a-z]+\/[a-z0-9.+-]+$/i;
/** Packages whose calls never take a project factory's endpoint. */
const STDLIB = new Set(["fmt", "strings", "strconv", "errors", "log", "slog", "url", "json", "time", "os", "filepath", "path", "context", "bytes", "io", "sort", "sync", "http", "regexp", "utf8", "unicode", "math", "reflect", "base64", "hex", "atomic", "runtime", "httptest", "assert", "require", "util"]);
const KEYWORDS = new Set(["if", "for", "switch", "func", "return", "go", "defer", "select", "case", "make", "new", "len", "cap", "append", "panic", "recover", "copy", "delete", "string", "int", "int64", "byte", "rune", "float64", "error", "bool", "any"]);

/** Top-level functions with their parameter names and line span (0-based, inclusive). */
export function goFunctions(lines: readonly string[]): GoFunction[] {
  const out: GoFunction[] = [];
  for (let i = 0; i < lines.length; i++) {
    const signature = lines[i]!.startsWith("func") ? goSignature(lines, i) : null;
    if (!signature) continue;
    // As `FunctionInfo.params` has them, a blank `_` in its place: an argument's origin names a parameter by its position.
    const params = groupedParams(signature.params, parseGoParam).map((p) => p.name);
    let depth = 0;
    for (let k = i; k <= signature.endLine; k++) depth += braceDelta(lines[k]!);
    let k = signature.endLine;
    while (depth > 0 && k + 1 < lines.length) depth += braceDelta(lines[++k]!);
    out.push({ name: signature.name, method: signature.method, params, paramText: signature.paramText, start: i, end: k, testHelper: /\btesting\.(?:T|TB|B)\b/.test(signature.paramText) });
    i = k;
  }
  return out;
}

/**
 * Whether the request built on line `at` (`req := httptest.NewRequest(…)`) is handed to a
 * router later in its function (`e.ServeHTTP(rec, req)`): the app routes it to a handler. A
 * request handed to a context (`e.NewContext(req, rec)`) and a function called with it runs
 * that function, not the route.
 */
export function servedInProcess(lines: readonly string[], at: number, fns: readonly GoFunction[]): boolean {
  const name = /\b([A-Za-z_]\w*)\s*(?:,\s*[A-Za-z_]\w*\s*)?:?=\s*(?:http|httptest)\.NewRequest/.exec(lines[at] ?? "")?.[1];
  const fn = fns.find((f) => f.start <= at && at <= f.end);
  if (!name || !fn) return false;
  const served = new RegExp(String.raw`\.ServeHTTP\s*\(\s*(?:[^,()]|\([^()]*\))+,\s*${name}\s*\)`);
  for (let k = at + 1; k <= fn.end; k++) if (served.test(lines[k]!)) return true;
  return false;
}

/** The text between the quotes of a string literal, as written. Null for any other expression. */
export function stringLiteral(expr: string): string | null {
  const lit = STRING_LIT.exec(expr);
  return lit ? lit[1] ?? lit[2] ?? "" : null;
}

/** A verb of a format, with its flags, its widths and the number of its argument: `%s`, `%05d`, `%*d`, `%[2]s`; `%%` is a percent sign. */
const FORMAT_VERB = /%(?:%|((?:[-+# 0-9.*]|\[\d+\])*)[A-Za-z])/g;

/**
 * The text of `fmt.Sprintf("a/%s/%d", x, f(y))`, each verb the `text` of its argument, or `{}` where the call has none for
 * it. A format put together (`base+"/a/%s"`) has the `text` of each part that is no literal. Null for anything else and for
 * a format without a literal.
 */
export function sprintfText(expr: string, text: (arg: string) => string): string | null {
  const sprintf = /^fmt\.Sprintf\s*\(/.exec(expr);
  if (!sprintf) return null;
  const args = callArgs(expr.split("\n"), 0, sprintf[0].length - 1);
  const format = plusTerms(args[0] ?? "");
  if (!format.some((part) => stringLiteral(part) !== null)) return null;
  let k = 1;
  return format.map((part) => stringLiteral(part)?.replace(FORMAT_VERB, (verb, flags?: string) => {
    if (verb === "%%") return "%";
    // `*` is a width that takes an argument of its own; `[2]` says which argument comes next.
    for (const [flag, at] of (flags ?? "").matchAll(/\*|\[(\d+)\]/g)) k = flag === "*" ? k + 1 : Number(at);
    const arg = args[k++];
    return arg ? text(arg) : "{}";
  }) ?? text(part)).join("");
}

/** The longest address that is put together from what one local is given again and again. */
export const LONGEST_ADDRESS = 2000;

/**
 * A URL expression as a string with `${…}` holes: literals as written, names
 * as holes, a `fmt.Sprintf` with each verb its argument (a name as a hole,
 * anything else `{}`). Null for anything else.
 */
function renderUrl(expr: string, locals: ReadonlyMap<string, string>): string | null {
  let out = "";
  for (const t of plusTerms(expr.trim())) {
    const text = stringLiteral(t) ?? sprintfText(t, (arg) => (/^[A-Za-z_]\w*$/.test(arg) ? `\${${arg}}` : "{}"));
    if (text !== null) {
      out += text;
      continue;
    }
    if (NAME.test(t)) {
      out += locals.get(t) ?? `\${${t}}`;
      continue;
    }
    return null;
  }
  return out;
}

export function extractGoPathArgCalls(lines: string[]): PathArgCall[] {
  const text = lines.join("\n");
  if (!/\(/.test(text)) return [];
  const packages = new Set(extractGoImports(lines).flatMap((i) => i.specifiers));
  const out: PathArgCall[] = [];
  const fns = goFunctions(lines);
  for (const fn of fns) {
    const params = new Set(fn.params);
    const locals = new Map<string, string>();
    for (let i = fn.start + 1; i <= fn.end; i++) {
      const line = lines[i]!.replace(/\/\/.*$/, "");
      // `reqURL := setting.LocalURL + "api/x"`: what a later call hands on.
      const assign = /^\s*(?:var\s+)?([A-Za-z_]\w*)\s*:?=\s*(.+?)\s*$/.exec(line);
      if (assign && !params.has(assign[1]!)) {
        const v = renderUrl(assign[2]!, locals);
        if (v !== null && v.includes("/") && v.length <= LONGEST_ADDRESS) locals.set(assign[1]!, v);
        else locals.delete(assign[1]!);
      }
      for (const m of line.matchAll(/(?<![\w.])(?:([A-Za-z_]\w*)\.)?([A-Za-z_]\w*)\s*\(/g)) {
        const receiver = m[1];
        const callee = m[2]!;
        if (KEYWORDS.has(callee) || (receiver && (STDLIB.has(receiver) || !packages.has(receiver)))) continue;
        const raw = callArgs(lines, i, m.index! + m[0].length - 1);
        if (raw.length === 0) continue;
        const args: Array<string | null> = [];
        const argNames: Array<string | null> = [];
        let method: string | undefined;
        let urlish = false;
        for (const a of raw) {
          const verb = VERB_LITERAL.exec(a);
          if (verb) method = (verb[1] ?? verb[2]!).toUpperCase();
          const bare = /^[A-Za-z_]\w*$/.test(a) ? a : null;
          const value = verb ? (verb[1] ?? verb[2]!.toUpperCase()) : bare && !locals.has(bare) ? null : renderUrl(a, locals);
          args.push(value);
          argNames.push(value === null && bare ? bare : null);
          if ((value !== null && URLISH.test(value) && !MIME.test(value) && value.replace(/\$\{[^}]*\}/g, "").includes("/")) || (value === null && bare && params.has(bare) && URL_PARAM.test(bare))) urlish = true;
        }
        if (!urlish) continue;
        out.push({
          callee,
          ...(receiver ? { receiver } : {}),
          args,
          ...(argNames.some((n) => n !== null) ? { argNames } : {}),
          ...(method ? { method } : {}),
          line: i + 1,
        });
      }
    }
  }
  return [...out, ...literalFactorySites(lines, fns, out)];
}

/**
 * Calls of a function of this file that builds a URL from a parameter
 * (`newInternalRequestAPIForHooks(ctx, hookName, …)` handing on
 * `fmt.Sprintf("api/internal/hook/%s", hookName)`), with a string literal in
 * that parameter's place (`"pre-receive"`): a site whose literal fills the
 * hole, though it is no path itself.
 */
function literalFactorySites(lines: string[], fns: readonly GoFunction[], sites: readonly PathArgCall[]): PathArgCall[] {
  const feeding = new Map<string, Set<number>>();
  for (const fn of fns) {
    if (fn.method) continue;
    for (const s of sites) {
      if (s.line - 1 < fn.start || s.line - 1 > fn.end) continue;
      for (const a of s.args) {
        for (const m of (a ?? "").matchAll(/\$\{([A-Za-z_]\w*)\}/g)) {
          const i = fn.params.indexOf(m[1]!);
          if (i >= 0) (feeding.get(fn.name) ?? feeding.set(fn.name, new Set()).get(fn.name)!).add(i);
        }
      }
    }
  }
  if (feeding.size === 0) return [];
  const seen = new Set(sites.map((s) => `${s.line}:${s.callee}`));
  const out: PathArgCall[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.replace(/\/\/.*$/, "");
    for (const m of line.matchAll(/(?<![\w.])([A-Za-z_]\w*)\s*\(/g)) {
      const at = feeding.get(m[1]!);
      if (!at || seen.has(`${i + 1}:${m[1]}`) || /^\s*func\b/.test(line)) continue;
      const raw = callArgs(lines, i, m.index! + m[0].length - 1);
      const args = raw.map((a) => stringLiteral(a.trim()));
      if (![...at].some((k) => args[k] !== null && args[k] !== undefined)) continue;
      out.push({ callee: m[1]!, args, line: i + 1 });
    }
  }
  return out;
}

/**
 * The request a factory builds from its parameters: `http.NewRequest(method, url, …)`
 * with the URL a parameter, or an `http.Request{Method: method}` in a function
 * taking a URL-named parameter — an api-call of `${url}`, whose verb each call
 * site names. A test helper's request (and any `httptest.NewRequest`) is a
 * test's, and counts only when the helper hands it to a router's `ServeHTTP`
 * (`servedInProcess`): `leagueRequest(t, e, http.MethodGet, "/api/v2/clubs")`
 * names the endpoint the app then routes.
 */
export function goRequestFactoryRows(lines: string[]): DataSourceInfo[] {
  if (!/http(?:test)?\.(?:NewRequest|Request\s*\{)/.test(lines.join("\n"))) return [];
  const out: DataSourceInfo[] = [];
  const fns = goFunctions(lines);
  for (const fn of fns) {
    const params = new Set(fn.params);
    for (let i = fn.start; i <= fn.end; i++) {
      const line = lines[i]!;
      const req = /\b(http|httptest)\.NewRequest(?:WithContext)?\s*\(/.exec(line);
      if (req) {
        if ((fn.testHelper || req[1] === "httptest") && !servedInProcess(lines, i, fns)) continue;
        const args = callArgs(lines, i, req.index + req[0].length - 1);
        const [m, u] = /WithContext/.test(req[0]) ? args.slice(1) : args;
        if (m && u && params.has(u) && !VERB_LITERAL.test(m)) out.push({ kind: "api-call", name: `${req[1]}.NewRequest`, target: `\${${u}}`, calls: [], line: i + 1, column: req.index });
        continue;
      }
      if (fn.testHelper) continue;
      const built = /http\.Request\s*\{[^}]*\bMethod\s*:\s*([A-Za-z_]\w*)/.exec(line);
      const url = fn.params.find((p) => URL_PARAM.test(p));
      if (built && params.has(built[1]!) && url) out.push({ kind: "api-call", name: "http.Request", target: `\${${url}}`, calls: [], line: i + 1, column: built.index });
    }
  }
  return out;
}
