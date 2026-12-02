import type { DataSourceInfo } from "../../../types/analysis.js";

/**
 * The HTTP requests an Elm file makes. A request is a record with a `url` field and an `expect` (or `resolver`) field,
 * handed to `Http.get`, `Http.request`, or a project helper that wraps `Http` (`Api.getCar { url = …, expect = … }`,
 * or a record bound by name and handed over: `params = { … }` then `postCar params`). The verb is the record's
 * `method` field when it is a literal, else the verb word in the helper's name (`postTrackedCar` → POST). A record with
 * no `expect`/`resolver` (a link, a menu item) is no request, and a string no such record holds is no URL.
 *
 * The URL is read as `++` parts: a literal is text, a name before the first literal is the base (`flags.apiRoot`)
 * and dropped, a name after it is `{name}`; a name bound in the same declaration (`path = "/api/v1/clubs/" ++ id`) or a
 * function of the file whose body is such an expression (`clubsUrl flags`) is resolved; `Url.Builder.absolute [ "api",
 * "clubs" ] []` is the path of its segments. A URL that is not a path or an `http(s)` URL after that is not stated.
 */

const VERBS = new Set(["get", "post", "put", "patch", "delete", "head", "options"]);
const REQUEST_NAMES = new Set(["request", "task", "riskyRequest", "riskyTask"]);

/** The verb a helper's name spells: `getCar` → GET, `Http.post` → POST, `postTrackedCar` → POST. */
function verbOfCallee(callee: string): string | null {
  const last = callee.slice(callee.lastIndexOf(".") + 1);
  if (REQUEST_NAMES.has(last)) return null;
  for (const word of last.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(" ")) if (VERBS.has(word)) return word.toUpperCase();
  return null;
}

/** The text with the contents of every string blanked (quotes kept): offsets equal `code`'s, brackets inside a string never count. */
function shapeOf(code: string): string {
  return code.replace(/"""[\s\S]*?"""|"(?:\\.|[^"\\\n])*"/g, (s) => s[0] + s.slice(1, -1).replace(/[^\n]/g, " ") + s[s.length - 1]);
}

/** Splits at depth-0 occurrences of `sep` in `shape`; returns the [from, to) offsets. */
function splitAt(shape: string, from: number, to: number, sep: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let depth = 0;
  let start = from;
  for (let i = from; i < to; i++) {
    const c = shape[i]!;
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
    else if (depth === 0 && shape.startsWith(sep, i)) {
      out.push([start, i]);
      start = i + sep.length;
      i += sep.length - 1;
    }
  }
  out.push([start, to]);
  return out;
}

const STRING = /^"((?:\\.|[^"\\])*)"$/;

interface Source {
  code: string;
  shape: string;
  /** The names bound in the declaration holding the request, with the offsets of what each holds. */
  bindings: ReadonlyMap<string, [number, number]>;
  /** The file's functions by name: parameters' names and the expression they return, for a URL helper. */
  helpers: ReadonlyMap<string, { params: string[]; body: [number, number] }>;
  /** The aliases `Url.Builder` is imported under, and whether `absolute` is imported bare. */
  builder: ReadonlySet<string>;
  builderBare: boolean;
}

const placeholder = (expr: string): string => {
  const words = expr.match(/[A-Za-z_]\w*/g);
  return `{${words?.[words.length - 1] ?? "param"}}`;
};

/** A URL path template from an expression, or null. */
function urlOf(src: Source, from: number, to: number, depth: number): string | null {
  const { code, shape } = src;
  const text = code.slice(from, to).trim();
  if (!text || depth > 3) return null;
  const built = builderPath(src, from, to);
  if (built !== null) return built;
  let out = "";
  let started = false;
  for (const [a, b] of splitAt(shape, from, to, "++")) {
    const part = code.slice(a, b).trim();
    const lit = STRING.exec(part);
    if (lit) {
      out += lit[1]!.replace(/\\(.)/g, "$1");
      started = true;
      continue;
    }
    const resolved = resolvePart(src, a, b, depth);
    if (resolved !== null) { out += resolved; started = true; }
    else if (started) {
      // A name appended to text that does not end in `/` is a suffix or a query value, not a path segment: the path ends.
      if (!out.endsWith("/")) break;
      out += placeholder(part.replace(/[()]/g, " "));
    }
  }
  if (!started) return null;
  const url = out.replace(/[?#].*$/, "");
  return /^(?:\/|https?:\/\/)/.test(url) && url.length > 1 ? url : null;
}

/** A part that is a name bound in the declaration or a helper function of the file, resolved to its URL text. */
function resolvePart(src: Source, from: number, to: number, depth: number): string | null {
  const text = src.code.slice(from, to).trim().replace(/^\((.*)\)$/s, "$1").trim();
  const head = /^([a-z][\w']*)(?=\s|$)/.exec(text);
  if (!head) return null;
  const name = head[1]!;
  const local = src.bindings.get(name) ?? null;
  if (local && /^[a-z][\w']*$/.test(text)) return urlOf(src, local[0], local[1], depth + 1);
  const helper = src.helpers.get(name);
  if (helper && !local) return urlOf(src, helper.body[0], helper.body[1], depth + 1);
  return null;
}

/**
 * The names bound by indented `name = …` lines of a declaration, first binding of a name wins, with the offsets of what
 * each holds (to the line before the next line indented no deeper). One pass over the declaration's lines, with a stack
 * of the bindings still open.
 */
function bindingsOf(codeLines: readonly string[], lineStarts: readonly number[], first: number, last: number, textEnd: number): Map<string, [number, number]> {
  const out = new Map<string, [number, number]>();
  const open: Array<{ indent: number; name: string; from: number }> = [];
  const close = (to: number, keep: number) => {
    while (open.length && open[open.length - 1]!.indent >= keep) {
      const b = open.pop()!;
      if (!out.has(b.name)) out.set(b.name, [b.from, to]);
    }
  };
  for (let i = first; i < last; i++) {
    const line = codeLines[i]!;
    const lead = /^[ \t]*/.exec(line)![0].length;
    if (lead === line.length) continue;
    close(lineStarts[i]! - 1, lead);
    const m = /^[ \t]+([a-z][\w']*)[ \t]*=(?![=>])/.exec(line);
    if (m && lead > 0) open.push({ indent: lead, name: m[1]!, from: lineStarts[i]! + m[0].length });
  }
  close(textEnd, 0);
  return out;
}

/** `Url.Builder.absolute [ "api", "clubs", clubId ] []` → `/api/clubs/{clubId}`. */
function builderPath(src: Source, from: number, to: number): string | null {
  const m = /^\s*(?:([A-Z][\w.]*)\.)?(absolute|crossOrigin)\b\s*/.exec(src.code.slice(from, to));
  if (!m || (m[1] ? !src.builder.has(m[1]) : !src.builderBare)) return null;
  let open = from + m[0].length;
  if (m[2] === "crossOrigin") {
    const skip = /^(?:"[^"]*"|\([^)]*\)|[\w.]+)\s*/.exec(src.code.slice(open, to));
    if (!skip) return null;
    open += skip[0].length;
  }
  if (src.shape[open] !== "[") return null;
  const items = bracketItems(src.shape, open);
  if (!items) return null;
  const segments = items.map(([a, b]) => {
    const part = src.code.slice(a, b).trim();
    const lit = STRING.exec(part);
    return lit ? lit[1]! : placeholder(part);
  }).filter((s) => s !== "");
  return segments.length ? `/${segments.join("/")}` : null;
}

function bracketItems(shape: string, open: number): Array<[number, number]> | null {
  let depth = 0;
  for (let i = open; i < shape.length; i++) {
    const c = shape[i]!;
    if (c === "[" || c === "(" || c === "{") depth++;
    else if (c === "]" || c === ")" || c === "}") {
      if (--depth === 0) return splitAt(shape, open + 1, i, ",");
    }
  }
  return null;
}

/**
 * One pass over the shape: for each offset of `wanted` the `{` of the innermost bracket open there (when it is a brace),
 * and the `}` of every brace that closes. Brackets never carry past a column-0 line, so an unclosed one stays local.
 */
function bracketPass(shape: string, wanted: readonly number[]): { enclosing: Map<number, number>; close: Map<number, number> } {
  const enclosing = new Map<number, number>();
  const close = new Map<number, number>();
  const stack: number[] = [];
  let w = 0;
  for (let i = 0; i < shape.length; i++) {
    if (w < wanted.length && i === wanted[w]) { const top = stack[stack.length - 1]; if (top !== undefined && shape[top] === "{") enclosing.set(i, top); w++; }
    const c = shape[i]!;
    if (c === "\n" && i + 1 < shape.length && /\S/.test(shape[i + 1]!)) stack.length = 0;
    else if (c === "{" || c === "(" || c === "[") stack.push(i);
    else if (c === "}" || c === ")" || c === "]") { const o = stack.pop(); if (o !== undefined && shape[o] === "{") close.set(o, i); }
  }
  return { enclosing, close };
}

/** The HTTP request rows of a file whose comments are blanked. */
export function extractElmHttpCalls(codeLines: readonly string[]): DataSourceInfo[] {
  const code = codeLines.join("\n");
  if (!/\burl\s*=/.test(code)) return [];
  const shape = shapeOf(code);
  const lineStarts: number[] = [];
  let off = 0;
  for (const l of codeLines) { lineStarts.push(off); off += l.length + 1; }
  const lineOf = (at: number): number => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid]! <= at) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };

  // A declaration is a column-0 line and the lines under it: its first line and the next column-0 line, per line.
  const n = codeLines.length;
  const declFirst: number[] = new Array(n);
  const declNext: number[] = new Array(n);
  for (let i = 0, cur = 0; i < n; i++) { if (/^\S/.test(codeLines[i]!)) cur = i; declFirst[i] = cur; }
  for (let i = n - 1, nx = n; i >= 0; i--) { declNext[i] = nx; if (/^\S/.test(codeLines[i]!)) nx = i; }
  const declEnd = (line: number): number => (declNext[line]! < n ? lineStarts[declNext[line]!]! : code.length);
  const bindingCache = new Map<number, Map<string, [number, number]>>();
  const bindingsAt = (line: number) => {
    const first = declFirst[line]!;
    let b = bindingCache.get(first);
    if (!b) bindingCache.set(first, (b = bindingsOf(codeLines, lineStarts, first, declNext[line]!, declEnd(line))));
    return b;
  };

  // The file's functions: what a URL helper returns, by name.
  const helpers = new Map<string, { params: string[]; body: [number, number] }>();
  codeLines.forEach((line, i) => {
    const m = /^([a-z][\w']*)(?=[\s=])([^=:\n]*)=(?![=>])/.exec(line);
    if (!m) return;
    helpers.set(m[1]!, { params: m[2]!.trim().split(/\s+/).filter(Boolean), body: [lineStarts[i]! + m[0].length, declEnd(i)] });
  });
  const aliases = new Set<string>();
  for (const m of code.matchAll(/^import[ \t]+Url\.Builder(?:[ \t]+as[ \t]+([A-Z]\w*))?/gm)) { aliases.add("Url.Builder"); if (m[1]) aliases.add(m[1]); }
  const builderBare = /^import[ \t]+Url\.Builder[ \t\n]+exposing[ \t\n]*\([^)]*\babsolute\b/m.test(code);

  const out: DataSourceInfo[] = [];
  const seen = new Set<number>();
  const urls = [...shape.matchAll(/(?<![\w.'])url[ \t]*=(?![=>])/g)].map((m) => m.index!);
  const { enclosing, close } = bracketPass(shape, urls);
  for (const at of urls) {
    const line = lineOf(at);
    const decl: [number, number] = [lineStarts[declFirst[line]!]!, declEnd(line)];
    const open = enclosing.get(at);
    const closed = open === undefined ? undefined : close.get(open);
    const record: [number, number] | null = open !== undefined && closed !== undefined ? [open, closed] : null;
    if (!record || seen.has(record[0])) continue;
    seen.add(record[0]);
    if (/^\{\s*[a-z][\w']*\s*\|/.test(shape.slice(record[0], record[1]))) continue; // `{ model | url = x }`: an update
    const fields = new Map<string, [number, number]>();
    for (const [a, b] of splitAt(shape, record[0] + 1, record[1], ",")) {
      const f = /^\s*([a-z][\w']*)\s*=(?![=>])/.exec(shape.slice(a, b));
      if (f) fields.set(f[1]!, [a + f[0].length, b]);
    }
    const url = fields.get("url");
    if (!url || !(fields.has("expect") || fields.has("resolver"))) continue;
    const src: Source = { code, shape, bindings: bindingsAt(line), helpers, builder: aliases, builderBare: builderBare };
    const target = urlOf(src, url[0], url[1], 0);
    if (!target) continue;
    const methodField = fields.get("method");
    const methodLit = methodField ? STRING.exec(code.slice(methodField[0], methodField[1]).trim()) : null;
    const push = (method: string, callAt: number) => {
      const row = lineOf(callAt);
      out.push({ kind: "api-call", name: `${method} ${target}`, httpMethod: method, target, calls: [], line: row + 1, column: callAt - lineStarts[row]! });
    };
    // The callee is the name written just before the record (`Net.getCar\n    { url = …`), past a `<|`.
    let stop = record[0];
    while (stop > decl[0] && /\s/.test(shape[stop - 1]!)) stop--;
    const from = Math.max(decl[0], stop - 120);
    const lead = shape.slice(from, stop);
    const before = /([A-Za-z_][\w.']*)(?:[ \t\n]*<\|)?$/.exec(lead);
    if (before && !/^(?:in|then|else|of)$/.test(before[1]!)) {
      const method = methodLit ? methodLit[1]!.toUpperCase() : verbOfCallee(before[1]!);
      if (method) push(method, from + before.index);
      continue;
    }
    // A record bound to a name (`params = { … }`): each use of the name as a helper's argument is one request.
    const bound = /([a-z][\w']*)[ \t]*=$/.exec(lead);
    if (!bound) continue;
    const use = new RegExp(String.raw`(?<![\w.'])((?:[A-Z][\w']*\.)*[a-z][\w']*)[ \t]+${bound[1]!}(?![\w'])`, "g");
    for (const u of shape.slice(record[1], decl[1]).matchAll(use)) {
      const method = methodLit ? methodLit[1]!.toUpperCase() : verbOfCallee(u[1]!);
      if (method) push(method, record[1] + u.index!);
    }
  }
  return out;
}
