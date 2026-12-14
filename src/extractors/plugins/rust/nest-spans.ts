import { matchingBracket } from "../shared/text-scan.js";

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
  /** The callee is a name not called (`.nest("/p", players)`, `players.clone()`): a router value, such as a `let` binding. */
  value: boolean;
}

const NEST_OPEN_RE = /\.[^\S\r\n]*nest(?:_service)?[^\S\r\n]*\(\s*"((?:[^"\\\r\n]|\\.)*)"\s*,/g;
const CALLEE_RE = /^\s*((?:\w+::)*\w+)\s*(\(|\)|,|\.|$)/;
const INLINE_ROUTER_RE = /^Router(?:::<.*>)?::new$/;

export function nestSpans(text: string): NestSpan[] {
  const out: NestSpan[] = [];
  NEST_OPEN_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = NEST_OPEN_RE.exec(text)) !== null) {
    const open = text.indexOf("(", m.index);
    // The text arrives with comments blanked (`commentFreeLines`); strings are kept, so they are skipped here.
    const close = matchingBracket(text, open, { quotes: '"' });
    if (close < 0) continue;
    const end = close + 1;
    const argStart = m.index + m[0].length;
    const c = CALLEE_RE.exec(text.slice(argStart, Math.min(end, argStart + 200)));
    const callee = c && !INLINE_ROUTER_RE.test(c[1]!) ? c[1]! : null;
    out.push({ at: m.index, prefix: m[1]!, argStart, end, callee, value: callee !== null && c![2] !== "(" });
  }
  return out;
}

/** The literal prefixes of the inline routers an offset sits in, outermost first, joined. */
export function enclosingPrefix(spans: readonly NestSpan[], offset: number): string {
  let out = "";
  for (const s of spans) if (s.argStart <= offset && offset < s.end) out += "/" + s.prefix;
  return out;
}
