/**
 * axum `.nest("/p", <router>)` read over the whole text, not a line at a time: the call may span lines
 * (`.nest(\n "/p",\n api::routes()\n)`), and a router written inline in its argument
 * (`.nest("/league/{id}", Router::new().route("/x", …).nest("/y", y::routes()))`) mounts everything inside it under that
 * prefix. Only a string literal is a prefix: a constant or a `format!` leaves the nest, and what sits in its
 * argument, unprefixed.
 */
export interface NestSpan {
  /** Offset of the `.` of `.nest(`. */
  at: number;
  /** The literal prefix, as written. */
  prefix: string;
  /** Where the router argument starts (after the comma) and where the call's `)` is. */
  argStart: number;
  end: number;
  /** The router argument's callee as written (`api::routes`), or null when it is an inline router, a block or anything else. */
  callee: string | null;
}

const NEST_OPEN_RE = /\.[^\S\r\n]*nest(?:_service)?[^\S\r\n]*\(\s*"((?:[^"\\\r\n]|\\.)*)"\s*,/g;
const CALLEE_RE = /^\s*((?:\w+::)*\w+)\s*(\(|\)|,|\.|$)/;
const INLINE_ROUTER_RE = /^Router(?:::<.*>)?::new$/;

/** The offset just after the `)` closing the paren at `open`, skipping strings, comments and char literals; -1 when unclosed. */
function closeOf(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '"') {
      for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === "\\") i++;
    } else if (ch === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
    } else if (ch === "/" && text[i + 1] === "*") {
      const e = text.indexOf("*/", i + 2);
      if (e < 0) return -1;
      i = e + 1;
    } else if (ch === "'") {
      // A char literal ('(' or '\n'); a lifetime ('a) has no closing quote two or three characters on.
      if (text[i + 1] === "\\") i += text[i + 2] === "u" ? text.indexOf("'", i + 3) - i : 3;
      else if (text[i + 2] === "'") i += 2;
    } else if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

export function nestSpans(text: string): NestSpan[] {
  const out: NestSpan[] = [];
  NEST_OPEN_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = NEST_OPEN_RE.exec(text)) !== null) {
    const open = text.indexOf("(", m.index);
    const end = closeOf(text, open);
    if (end < 0) continue;
    const argStart = m.index + m[0].length;
    const c = CALLEE_RE.exec(text.slice(argStart, Math.min(end, argStart + 200)));
    const callee = c && !INLINE_ROUTER_RE.test(c[1]!) ? c[1]! : null;
    out.push({ at: m.index, prefix: m[1]!, argStart, end, callee });
  }
  return out;
}

/** The literal prefixes of the inline routers an offset sits in, outermost first, joined. */
export function enclosingPrefix(spans: readonly NestSpan[], offset: number): string {
  let out = "";
  for (const s of spans) if (s.argStart <= offset && offset < s.end) out += "/" + s.prefix;
  return out;
}
