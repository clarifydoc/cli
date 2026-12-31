import type { DataSourceInfo } from "../../../types/analysis.js";
import { extractSqlStringDataSources } from "../shared/sql-string-sources.js";
import { fnAt, readRustCode, rustClientRequests, type RustCode } from "./request-wrappers.js";
import { RUST_CODE } from "./lexicon.js";
import { blockCommentEnd } from "./source.js";
import { splitTopLevel as splitTopLevelWith } from "../../shared/split-top-level.js";
import { escapeRegex } from "../shared/path-utils.js";

/**
 * Rust data sources — sqlx/raw SQL, Diesel tables, reqwest HTTP calls, env
 * reads and lapin (AMQP) queues. Rust previously had no data-source
 * extraction at all.
 *
 * Raw SQL rides the shared SQL-in-strings scanner. Rust's multi-line SQL
 * usually sits in `r#"..."#` (or `r"..."`) raw strings — {@link normalizeRawStrings}
 * rewrites each raw-string span into per-line double-quoted fragments so the
 * scanner's adjacent-literal concatenation picks the statement up whole.
 */

/**
 * Rewrite `r#"..."#` / `r"..."` raw strings, and ordinary `"..."` strings that
 * run over several lines, into per-line `"..."` fragments
 * (`"DELETE FROM x⏎ WHERE …"` → `"DELETE FROM x"⏎"WHERE …"`). A quote in a
 * char literal opens nothing, and the text of a comment is dropped: a query
 * written there is not run. Lines keep their numbers.
 */
export function normalizeRawStrings(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    const raw = c === "r" && !/[\w]/.test(text[i - 1] ?? "") || (c === "b" && text[i + 1] === "r" && !/[\w]/.test(text[i - 1] ?? ""))
      ? /^b?r(#*)"/.exec(text.slice(i, i + 40))
      : null;
    if (raw) {
      const close = '"' + raw[1]!;
      const end = text.indexOf(close, i + raw[0].length);
      const stop = end < 0 ? text.length : end;
      const body = text.slice(i + raw[0].length, stop).replace(/[\\"]/g, "\\$&");
      out += '"' + body.replace(/\n/g, '"\n"') + '"';
      i = stop + close.length - 1;
    } else if (c === "/" && text[i + 1] === "/") {
      const end = text.indexOf("\n", i);
      out += "//";
      i = (end < 0 ? text.length : end) - 1;
    } else if (c === "/" && text[i + 1] === "*") {
      const end = blockCommentEnd(text, i);
      const newlines = text.slice(i, end).split("\n").length - 1;
      // A line without code stays a comment, which the scanner steps over inside a statement.
      out += "//\n".repeat(newlines) + (/^[^\S\n]*(?:\n|$)/.test(text.slice(end)) ? "//" : " ");
      i = end - 1;
    } else if (c === "'") {
      const lit = /^'(?:\\.|[^\\'\n])'/u.exec(text.slice(i, i + 4))?.[0] ?? c;
      out += lit;
      i += lit.length - 1;
    } else if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      const body = text.slice(i + 1, j);
      out += '"' + (body.includes("\n") ? body.replace(/\\?\n(\s*)/g, '"\n$1"') : body) + '"';
      i = j;
    } else out += c;
  }
  return out;
}

/** Diesel: `users::table` — the module IS the table. */
const DIESEL_TABLE_RE = /\b([a-z][a-z0-9_]*)::table\b(?!\s*!)/;
/** `schema::users::dsl::users`, `…::dsl::{id, users}`, `…::dsl::*` inside a `use`. */
const DIESEL_DSL_RE = /\b([a-z][a-z0-9_]*)::dsl::(\*|\{[^}]*\}|[a-z]\w*(?:\s+as\s+\w+)?)/g;
/** A statement that writes the table its argument names. */
const DIESEL_WRITE_RE = /\b(insert_into|replace_into|update|delete)\s*\(\s*$/;

/**
 * The names a file's `use` statements bind to a Diesel table through its `dsl`
 * module: `use schema::match_report::dsl::{id, match_report}` binds
 * `match_report`; `dsl::*` binds the table's own name. Columns are not tables.
 */
function dieselDslTables(lines: readonly string[]): { tables: Map<string, string>; modules: Set<string> } {
  const out = new Map<string, string>();
  const modules = new Set<string>();
  const text = lines.join("\n");
  for (const use of text.matchAll(/^[^\S\r\n\u2028\u2029]*(?:pub(?:\([^)]*\))?\s+)?use\b[^;]*;/gm)) {
    for (const m of use[0].matchAll(/\b([a-z][a-z0-9_]*)::dsl\s*(?=[;,}])/g)) modules.add(m[1]!);
    for (const m of use[0].matchAll(DIESEL_DSL_RE)) {
      const table = m[1]!;
      const items = m[2] === "*" ? [table] : m[2]!.replace(/[{}]/g, "").split(",");
      for (const item of items) {
        const [name, alias] = item.trim().split(/\s+as\s+/);
        if (name === table && /^\w+$/.test(alias ?? name)) out.set(alias ?? name, table);
      }
    }
  }
  return { tables: out, modules };
}

/**
 * The table modules a file imports from its Diesel `schema` module:
 * `use crate::schema::{club, match_report};`, `use db::schema::club;` — each a
 * table whose column paths (`club::name.eq(x)`) the file's queries use.
 */
function dieselSchemaModules(lines: readonly string[]): Map<string, string> {
  // The name each module is used by → the table it is: `club` → club, `community::dsl as c` → community.
  const out = new Map<string, string>();
  const text = lines.join("\n");
  if (!/\bschema::/.test(text)) return out;
  for (const use of text.matchAll(/^[^\S\r\n\u2028\u2029]*(?:pub(?:\([^)]*\))?\s+)?use\b[^;]*;/gm)) {
    for (const m of use[0].matchAll(/\bschema::(\{[^}]*\}|[a-z][a-z0-9_]*(?:::dsl)?(?:\s+as\s+[a-z]\w*)?)/g)) {
      for (const item of m[1]!.replace(/[{}]/g, "").split(",")) {
        const [path = "", alias] = item.trim().split(/\s+as\s+/);
        const table = path.trim().split("::")[0]!;
        const name = (alias ?? table).trim();
        if (/^[a-z][a-z0-9_]*$/.test(name) && /^[a-z][a-z0-9_]*$/.test(table) && table !== "dsl" && table !== "self" && name !== "dsl") out.set(name, table);
      }
    }
  }
  return out;
}

/** `dsl::match_report` under `use schema::match_report::dsl`, or `match_report::dsl::match_report` written out. */
const DIESEL_QUALIFIED_DSL_RE = /\b(?:([a-z][a-z0-9_]*)::)?dsl::([a-z][a-z0-9_]*)\b(?!\s*::)/g;

/** The first Diesel table a line names, and where. */
function dieselTableOn(line: string, dsl: { tables: Map<string, string>; modules: Set<string> }, dslRe: RegExp | null, declaration: boolean): { table: string; at: number } | null {
  const hits: { table: string; at: number }[] = [];
  const own = DIESEL_TABLE_RE.exec(line);
  if (own) hits.push({ table: own[1]!, at: own.index });
  if (!declaration) {
    const local = dslRe?.exec(line);
    if (local) hits.push({ table: dsl.tables.get(local[1]!)!, at: local.index });
    for (const m of line.matchAll(DIESEL_QUALIFIED_DSL_RE)) {
      if (m[1] ? m[1] === m[2] : dsl.modules.has(m[2]!)) { hits.push({ table: m[2]!, at: m.index }); break; }
    }
  }
  return hits.sort((a, b) => a.at - b.at)[0] ?? null;
}

/** Whether the table named at `at` on line `i` is what an `insert_into(`/`update(`/`delete(` writes. */
function dieselWrite(lines: readonly string[], i: number, at: number): string | undefined {
  const before = lines[i]!.slice(0, at);
  const own = DIESEL_WRITE_RE.exec(before);
  if (own) return own[1];
  if (before.trim()) return undefined;
  let j = i - 1;
  while (j >= 0 && !lines[j]!.trim()) j--;
  return j >= 0 ? DIESEL_WRITE_RE.exec(lines[j]!)?.[1] : undefined;
}
/** reqwest, ureq, surf: `client.get("url")` / `reqwest::get("url")` / `context.client().get(url)`, up to the verb's bracket. */
const REQWEST_RE = /\b(?:\w*client(?:\s*\(\s*\))?|reqwest|ureq|surf)(?:::|\.)\s*(get|post|put|patch|delete|head)\s*\(/i;
const ENV_RE = /\benv::var(?:_os)?\s*\(/;
/** lapin (AMQP): channel.basic_publish(exchange, routing_key, ...) / basic_consume(queue, ...). */
const AMQP_PUB_RE = /\.\s*basic_publish\s*\(/;
const AMQP_CON_RE = /\.\s*basic_consume\s*\(/;

/** The string written first in the call a match of the line's code opens. */
const firstText = (line: string, call: RegExpMatchArray): string | undefined => /^\s*"([^"]*)"/.exec(line.slice(call.index! + call[0].length))?.[1] || undefined;

/** `client` on one line, `.post(url)` on the next: the verb a client's chain starts with. */
function chainedClientCall(lines: readonly string[], i: number): RegExpMatchArray | null {
  const m = /^\s*\.\s*(get|post|put|patch|delete|head)\s*\(/.exec(lines[i]!);
  if (!m) return null;
  let j = i - 1;
  while (j >= 0 && !lines[j]!.trim()) j--;
  return j >= 0 && /\b\w*client(?:\s*\(\s*\))?\s*$/i.test(lines[j]!) ? m : null;
}

/**
 * The URL a local holds, from its `let` above the call: a literal, or a
 * `format!` rendered with its literal arguments in place and every other one
 * a `${…}` hole (`format!("{}{}", base, "/getquote")` → `${base}/getquote`).
 */
function urlOfLocal(lines: readonly string[], i: number, name: string | undefined, withinFn = false): string | null {
  if (!name) return null;
  for (let j = i; j >= Math.max(0, i - 80); j--) {
    const m = new RegExp(`\\blet\\s+(?:mut\\s+)?${escapeRegex(name)}\\s*(?::[^=]+)?=\\s*(.*)$`).exec(lines[j]!);
    if (!m) {
      // The head of the fn the call is in: a `let` above it is another fn's.
      if (withinFn && FN_HEAD_RE.test(lines[j]!)) return null;
      continue;
    }
    let rhs = m[1]!;
    for (let k = j + 1; k < lines.length && !/;\s*$/.test(rhs) && k < j + 20; k++) rhs += " " + lines[k]!.trim();
    rhs = rhs.replace(/;\s*$/, "").trim();
    const literal = /^"([^"]+)"(?:\.to_(?:string|owned)\(\))?$/.exec(rhs);
    if (literal) return literal[1]!;
    const fmt = /^format!\s*\(\s*"([^"]*)"\s*,?(.*)\)$/s.exec(rhs);
    return fmt ? renderFormat(fmt[1]!, splitRustArgs(fmt[2]!)) : null;
  }
  return null;
}

/** A line opening a fn item (`pub async fn transfer(`), where a scan up for the fn's own `let` stops. */
const FN_HEAD_RE = /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:const\s+)?(?:async\s+)?(?:unsafe\s+)?(?:extern\s+"[^"]*"\s+)?fn\s/;

/**
 * A rendered URL opening with the hole of a local (`${base}/list`) whose `let` in the same fn holds a URL — a literal or a
 * `format!` that opens with a scheme or a slash (`let base = format!("http://localhost:{}/api/clubs", port)`): that URL in
 * front of the rest. A local holding anything else, a parameter and another fn's local of the name leave the hole.
 */
function withLocalBase(lines: readonly string[], i: number, url: string): string {
  const hole = /^\$\{([A-Za-z_]\w*)\}(?=\/)/.exec(url);
  if (!hole) return url;
  const base = urlOfLocal(lines, i, hole[1], true);
  if (base === null || !/^(?:[a-z][a-z0-9+.-]*:\/\/|\/)/i.test(base)) return url;
  let end = base.length;
  while (end > 0 && base[end - 1] === "/") end--;
  return base.slice(0, end) + url.slice(hole[0].length);
}

/** The lines after the verb's own that a `format!` argument may continue on. */
const FORMAT_ARGUMENT_LINES = 8;

/**
 * `client.get(format!("{}/v1/clubs", self.club_url))` — the verb's argument is itself a `format!` (the base a struct
 * field holds, the path a literal): its template with the literal arguments in place and every other one a `${…}` hole,
 * the arguments possibly on following lines. `open`: the verb's bracket. `undefined` when the argument is no `format!`, null when it renders no path.
 */
function urlOfInlineFormat(lines: readonly string[], i: number, open: number): string | null | undefined {
  const text = [lines[i]!.slice(open + 1), ...lines.slice(i + 1, i + 1 + FORMAT_ARGUMENT_LINES)].join("\n");
  const head = /^\s*&?\s*format!\s*\(/.exec(text);
  if (!head) return undefined;
  const close = closingAt(text, head[0].length - 1);
  if (close < 0) return null;
  const fmt = /^\s*"([^"]*)"\s*,?([\s\S]*)$/.exec(text.slice(head[0].length, close));
  // `format!(…) + "/q"`, `format!(…).as_str()`: the verb's argument is more than the template.
  if (!/^\s*[,)]/.test(text.slice(close + 1))) return null;
  const url = fmt ? renderFormat(fmt[1]!, splitRustArgs(fmt[2]!)) : null;
  // A cache key (`user:{}`) is no URL: it opens with a scheme, a slash or a base hole the path follows.
  return url !== null && /^(?:[a-z][a-z0-9+.-]*:\/\/|\/|\$\{[^}]*\}\/)/i.test(url) ? withLocalBase(lines, i, url) : null;
}

/** A file's lines joined once, for the helper lookups of all its request calls. */
const joinedText = new WeakMap<readonly string[], string>();

/**
 * `club_url(&self.base, id)` handed to a client verb, the helper `fn club_url(base: &str, id: u32) -> String`
 * this file declares with a lone `format!` as its body: its template with the arguments in place (a literal as
 * written, any other a `${…}` hole). `undefined` when the verb's argument is no call; null when it is one this
 * file cannot read (another file's helper, a body that does more than format).
 *
 * The helper may be a method of this file's types, called `self.fmt_url("v2/clubs")` or `Self::fmt_url(self, "v2/clubs")`
 * (its `self` is no argument), with its call followed by `?`; its body may be `Ok(format!(…))` or a join onto a base,
 * `self.base.join(path)` (the base, a `/`, then the path; a path that is an absolute URL builds none). A method
 * call fills only from literal arguments — a literal or a `format!` of literals and variables — so `self.fmt_url(path)`
 * reads as it always did.
 */
function urlOfHelperCall(lines: readonly string[], line: string, open: number): string | null | undefined {
  const call = /^\s*&?\s*(?:(self)\.)?((?:[A-Za-z_]\w*::)*)([A-Za-z_]\w*)\s*\(/.exec(line.slice(open + 1));
  if (!call) return undefined;
  // `Self::fmt_url(self, …)` and `self.fmt_url(…)` call a method of this file's types.
  const viaSelf = call[1] !== undefined || call[2] === "Self::";
  // A path (`urls::club_url(id)`) names a function of another module: this file's namesake is not it.
  const modulePath = call[2]!.replace(/::$/, "").split("::").filter((s) => s && s !== "self" && !(viaSelf && s === "Self"));
  const callee = call[3]!;
  const start = open + 1 + call[0].length;
  const end = closingAt(line, start - 1);
  if (end < 0) return null;
  const written = splitRustArgs(line.slice(start, end)).map((a) => a.trim().replace(/^&\s*(?:mut\s+)?/, ""));
  const args = viaSelf && call[1] === undefined && written[0] === "self" ? written.slice(1) : written;
  // A method call reads only what the call itself states: a literal, or a `format!` of one.
  // The call is the whole argument (`)` or `?` then `,`/`)`): `.join(id)` or a method after it builds more than the template.
  const wholeArgument = /^\s*\??\s*(?:[,)]|$)/.test(line.slice(end + 1));
  if (viaSelf && !wholeArgument) return undefined;
  if (viaSelf && !args.every((a) => /^"[^"]*"$/.test(a) || /^format!\s*\(\s*"/.test(a))) return undefined;
  const name = callee;
  let text = joinedText.get(lines);
  if (text === undefined) joinedText.set(lines, (text = lines.join("\n")));
  const head = modulePath.length > 0 ? null : new RegExp(`(?:^|\\n)[ \\t]*(?:pub(?:\\([^)]*\\))?\\s+)?(?:async\\s+)?fn\\s+${name}\\s*(?:<[^>]*>\\s*)?\\(`).exec(text);
  // A helper this file does not declare — imported (`use urls::club_url;`) or reached through its module
  // (`urls::club_url(id)`): the call as a hole, which the project pass fills from the helper's own template
  // (`FunctionInfo.urlTemplate`) once it knows which module the name stands for.
  if (!head) {
    // Only a name the file binds itself — a `use` naming the helper, a `mod`/`use` naming the module before it.
    const binder = modulePath.at(-1) ?? name;
    const binds = new RegExp(`(?:^|\\n)[ \\t]*(?:pub(?:\\([^)]*\\))?\\s+)?(?:use\\b[^;]*\\b${binder}\\b[^;]*;|mod\\s+${binder}\\b)`).test(text);
    return binds ? `\${${modulePath.length > 0 ? `${binder}.` : ""}${name}(${args.join(", ")})}` : null;
  }
  // One declaration of the name only: a namesake in an `impl` or another module is no telling which one a call means.
  if (text.slice(head.index + head[0].length).search(new RegExp(`\\bfn\\s+${name}\\s*[(<]`)) >= 0) return null;
  const paramsEnd = closingAt(text, head.index + head[0].length - 1);
  const bodyStart = paramsEnd < 0 ? -1 : /^[^{;]*\{/.exec(text.slice(paramsEnd + 1))?.[0].length ?? -1;
  if (bodyStart < 0) return null;
  const params = splitRustArgs(text.slice(head.index + head[0].length, paramsEnd)).map((p) => p.trim().split(":")[0]!.trim().replace(/^mut\s+/, "")).filter((p) => p && p !== "self" && !/^&?\s*(?:'\w+\s+)?(?:mut\s+)?self$/.test(p));
  if (params.length !== args.length) return null;
  // The body: exactly one `format!(…)`, as the tail expression or a `return`.
  const bodyOpen = paramsEnd + bodyStart;
  const close = closingAt(text, bodyOpen);
  if (close < 0) return null;
  const body = unwrapOk(text.slice(bodyOpen + 1, close));
  const fmt = /^\s*(?:return\s+)?format!\s*\(\s*"([^"]*)"\s*,?([\s\S]*)\)\s*;?\s*$/.exec(body);
  // `self.base.join(path)`: the base, a `/`, then the path (`Url::join`); an absolute URL as the path replaces the base.
  const join = fmt ? null : /^\s*(?:return\s+)?(?:&\s*)?((?:self\.)?[A-Za-z_]\w*)\.join\(\s*&?\s*([A-Za-z_]\w*)\s*\)(?:\s*\?|\.unwrap\(\)|\.expect\("[^"]*"\)|\.to_string\(\)|\.as_str\(\))*\s*;?\s*$/.exec(body);
  if (!fmt && !join) return null;
  if (join && !wholeArgument) return null;
  const rendered = fmt ? renderFormat(fmt[1]!, splitRustArgs(fmt[2]!)) : `\${${join![1]!}}/\${${join![2]!}}`;
  if (rendered === null) return null;
  let absolute = false;
  const filled = rendered.replace(/\$\{([A-Za-z_]\w*)\}/g, (hole, v: string) => {
    const at = params.indexOf(v);
    if (at < 0) return hole;
    const a = args[at]!;
    const lit = /^"([^"]*)"$/.exec(a);
    const inline = lit ? null : renderInlineFormat(a);
    const value = lit ? lit[1]! : inline ?? (/^\d+$/.test(a) ? a : `\${${a.replace(/\s+/g, "")}}`);
    if (join && v === join[2] && /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(value)) absolute = true;
    return join && v === join[2] ? value.replace(/^\//, "") : value;
  });
  return absolute ? null : filled;
}

/** A helper's body `Ok(expr)`: the expression a `Result`-returning helper wraps; any other body as it is. */
function unwrapOk(body: string): string {
  const m = /^(\s*(?:return\s+)?)Ok\s*\(([\s\S]*)\)(\s*;?\s*)$/.exec(body);
  return m && closingAt(`(${m[2]})`, 0) === m[2]!.length + 1 ? `${m[1]}${m[2]}${m[3]}` : body;
}

/** A `format!("…", args)` handed as an argument, rendered as the call states it (null when it is none or renders no literal). */
function renderInlineFormat(arg: string): string | null {
  const m = /^format!\s*\(\s*"([^"]*)"\s*,?([\s\S]*)\)$/.exec(arg);
  return m ? renderFormat(m[1]!, splitRustArgs(m[2]!)) : null;
}

/** The index of the bracket closing the one at `open` (`(`, `{` or `[`), string literals skipped; -1 when none. */
export function closingAt(text: string, open: number): number {
  let depth = 0;
  for (let k = open; k < text.length; k++) {
    const c = text[k]!;
    if (c === '"') {
      for (k++; k < text.length && text[k] !== '"'; k++) if (text[k] === "\\") k++;
    } else if (c === "(" || c === "{" || c === "[") depth++;
    else if ((c === ")" || c === "}" || c === "]") && --depth === 0) return k;
  }
  return -1;
}

/**
 * A `format!` template with its arguments in place: a literal argument as written, any other a `${…}` hole. `{}` and
 * `{:?}`/`{:>5}` take the next positional argument, `{0}` the one it names, `{name}` the variable it captures
 * (`${name}`); `{{` and `}}` are the braces. Null when the template carries no literal at all, or a placeholder it
 * cannot place (a `name = expr` argument another placeholder names, an index past the arguments).
 */
export function renderFormat(template: string, args: string[]): string | null {
  let n = 0;
  let literal = false;
  let ok = true;
  const hole = (a: string): string => {
    const t = a.trim();
    const lit = /^"([^"]*)"$/.exec(t);
    if (lit) { literal = true; return lit[1]!; }
    return "${" + t.replace(/\s+/g, "") + "}";
  };
  const out = template.replace(/\{\{|\}\}|\{([^{}]*)\}|[^{}]+/g, (m, spec: string | undefined) => {
    if (m === "{{") { literal = true; return "{"; }
    if (m === "}}") { literal = true; return "}"; }
    if (spec === undefined) {
      if (m.startsWith("{") || m.startsWith("}")) ok = false;
      else literal = true;
      return m;
    }
    const arg = spec.split(":")[0]!.trim();
    if (arg === "") return hole(args[n++] ?? "");
    if (/^\d+$/.test(arg)) {
      const given = args[Number(arg)];
      if (given === undefined) { ok = false; return m; }
      return hole(given);
    }
    // `{name}`: the variable of that name, unless an argument `name = expr` binds it.
    if (args.some((a) => new RegExp(`^\\s*${escapeRegex(arg)}\\s*=(?!=)`).test(a))) { ok = false; return m; }
    return "${" + arg + "}";
  });
  return ok && literal ? out : null;
}

/** Arguments split at top-level commas. */
export function splitRustArgs(text: string): string[] {
  return splitTopLevelWith(text, { quotes: "\"" });
}

export function extractRustDataSources(lines: readonly string[]): DataSourceInfo[] {
  const normLines = normalizeRawStrings(lines.join("\n")).split("\n");
  const sources: DataSourceInfo[] = extractSqlStringDataSources(normLines);
  // Names and calls are read of the code alone: a table or a request in a comment or a text is none.
  const code = RUST_CODE.codeLines(lines);
  const dsl = dieselDslTables(code);
  const dslRe = dsl.tables.size
    ? new RegExp(`(?<![\\w:.])(${[...dsl.tables.keys()].join("|")})\\b(?!\\s*(?:::|:[^:]|=[^=>]|!))`)
    : null;

  const schemaModules = dieselSchemaModules(code);
  // A column path (`report::creator_id.eq(id)`) names its table's module: never `table`/`dsl`, a call or a deeper path.
  const columnRe = schemaModules.size
    ? new RegExp(`(?<![\\w:.])(${[...schemaModules.keys()].join("|")})::(?!table\\b|dsl\\b)[a-z_][a-z0-9_]*\\b(?!\\s*(?:::|\\(|!))`)
    : null;
  /** Tables a row was already recorded for in the statement the scan is in. */
  const statementTables = new Set<string>();

  // Functions and their parameters, read once when the file makes a client request at all.
  let rc: RustCode | null | undefined;
  const functions = () => (rc === undefined ? (rc = /client|reqwest|ureq|surf/i.test(lines.join("\n")) ? readRustCode(lines) : null) : rc);
  const paramsAt = (i: number) => {
    const r = functions();
    return r ? fnAt(r, r.lineStarts[i]! + (code[i]!.length - code[i]!.trimStart().length))?.params : undefined;
  };
  const requestRows = functions() ? rustClientRequests(functions()!) : [];
  sources.push(...requestRows);

  let inUse = false;
  for (let i = 0; i < lines.length; i++) {
    const line = code[i]!;
    if (i > 0 && /[;{}]\s*$/.test(code[i - 1]!)) statementTables.clear();
    if (line.trim() === "") continue;
    const lineNo = i + 1;
    const declaration = inUse || /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:use|fn|struct|mod)\b/.test(line);
    if (/^\s*(?:pub(?:\([^)]*\))?\s+)?use\b/.test(line)) inUse = true;
    if (inUse && line.includes(";")) inUse = false;

    const diesel = dieselTableOn(line, dsl, dslRe, declaration);
    if (diesel) {
      const { table } = diesel;
      const write = dieselWrite(code, i, diesel.at);
      sources.push({
        kind: "database",
        name: write ? `diesel: ${write}` : "diesel",
        target: table,
        entity: table,
        access: write ? "write" : "read",
        calls: [],
        line: lineNo,
      });
      statementTables.add(table);
      continue;
    }

    // A query whose table comes from a helper (`report_joins(id).filter(report::post_id.eq(p)).first(conn)`)
    // still reads the table its column paths name — once per statement.
    const column = !declaration ? columnRe?.exec(line) : null;
    const columnTable = column ? schemaModules.get(column[1]!) ?? column[1]! : null;
    if (columnTable && !statementTables.has(columnTable)) {
      statementTables.add(columnTable);
      sources.push({ kind: "database", name: "diesel", target: columnTable, entity: columnTable, access: "read", calls: [], line: lineNo });
      continue;
    }

    const direct = line.match(REQWEST_RE);
    const req = direct ?? chainedClientCall(code, i);
    if (req) {
      const open = req.index! + req[0].length - 1;
      const written = firstText(lines[i]!, req);
      const name = /\(\s*&?([a-z_]\w*)\s*[),]/.exec(lines[i]!.slice(open))?.[1];
      // A local's URL, else the wrapper's own parameter (`client.get(url)` in `fn fetch(url: &str)`) as a hole its callers fill.
      let viaHelper: string | null | undefined;
      if (written === undefined) {
        // `null` (a helper or `format!` read, no URL out of it) stays distinct from `undefined` (not this shape).
        viaHelper = urlOfHelperCall(lines, lines[i]!, open);
        if (viaHelper === undefined) viaHelper = urlOfInlineFormat(lines, i, open);
      }
      const target = written ?? (viaHelper !== undefined ? viaHelper : urlOfLocal(lines, i, name) ?? (name && paramsAt(i)?.has(name) ? `\${${name}}` : null));
      sources.push({ kind: "api-call", name: req[1]!.toUpperCase(), target, calls: [], line: lineNo, column: direct ? direct.index! : line.search(/\S/) });
      continue;
    }

    const env = line.match(ENV_RE);
    const variable = env ? firstText(lines[i]!, env) : undefined;
    if (variable) {
      sources.push({ kind: "env", name: "env::var", target: variable, calls: [], line: lineNo });
      continue;
    }

    const pub = line.match(AMQP_PUB_RE);
    if (pub) {
      sources.push({ kind: "queue-publish", name: "AMQP: basic_publish", target: firstText(lines[i]!, pub) ?? null, calls: [], line: lineNo });
      continue;
    }
    const con = line.match(AMQP_CON_RE);
    if (con) {
      sources.push({ kind: "queue-consume", name: "AMQP: basic_consume", target: firstText(lines[i]!, con) ?? null, calls: [], line: lineNo });
    }
  }

  return sources;
}
