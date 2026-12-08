import type { FunctionInfo } from "../../../types/analysis.js";
import { heldCallsOf, restoreHeldCall } from "../../shared/call-graph.js";
import { namesGoType } from "./element-types.js";
import { codeOfLine, splitGoStatements } from "./syntax.js";

/** A table of an anonymous struct type (`tests := []struct{ opt Formation }{…}`): where it is declared and each field's type as written. */
export interface GoTable {
  line: number;
  /** Field → its type as written, less one pointer, for the fields whose type names a declared type. */
  fields: ReadonlyMap<string, string>;
}

/** Package-level tables of a file, by name. */
export type GoTables = ReadonlyMap<string, readonly GoTable[]>;

/** `tests := []struct {`, `var cases = map[string]struct {`, `tests = []*struct{`: the name and, from the `{`, the struct's fields. */
const TABLE_RE = /^\s*(?:var\s+)?([A-Za-z_]\w*)\s*:?=\s*(?:\[\s*\]|map\s*\[[^\]]*\])\s*\*?\s*struct\s*\{/;
/** `for _, tt := range tests {`: the element variable and the ranged name. */
const RANGE_RE = /^\s*for\s+[A-Za-z_]\w*\s*,\s*([A-Za-z_]\w*)\s*:=\s*range\s+([A-Za-z_]\w*)\s*\{/;
/** `for _, tt := range []struct {`: a loop over a table written in place; from the `{`, the struct's fields. */
const RANGE_LITERAL_RE = /^\s*for\s+[A-Za-z_]\w*\s*,\s*([A-Za-z_]\w*)\s*:=\s*range\s+(?:\[\s*\]|map\s*\[[^\]]*\])\s*\*?\s*struct\s*\{/;
/** The names a short declaration binds (`a, b :=`), anywhere on a line. */
const SHORT_DECL_RE = /(?<![\w.])([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*:=/g;
/** `var a, b T`. */
const VAR_RE = /^\s*var\s+([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)/;
/** A function literal's parameter list. */
const FUNC_PARAMS_RE = /(?<![\w.])func\s*\(([^)]*)\)/g;
/** `tt := tt`: a loop variable copied into the loop body under its own name. */
const SELF_COPY_RE = /^\s*([A-Za-z_]\w*)\s*:=\s*([A-Za-z_]\w*)\s*;?\s*$/;
/** A field member: `opt Formation`, `a, b *model.Club`, a trailing tag blanked to `""`. */
const FIELD_RE = /^([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s+(\S.*)$/;

/**
 * The fields of the anonymous struct whose `{` is at `open` on line `ln`, read to its closing brace (at most to line `last`):
 * one member per line or per `;` at the struct's own depth. Null when the brace does not close by `last`.
 */
function readTable(lines: readonly string[], ln: number, open: number, last: number): GoTable | null {
  const fields = new Map<string, string>();
  const members: string[] = [];
  let member = "";
  let depth = 0;
  for (let at = ln; at <= last; at++) {
    const code = codeOfLine(lines, at);
    for (let i = at === ln ? open : 0; i < code.length; i++) {
      const c = code[i]!;
      if (c === "{" || c === "(" || c === "[") {
        if (++depth === 1) continue;
      } else if (c === "}" || c === ")" || c === "]") {
        if (--depth === 0) {
          members.push(member);
          for (const text of members) for (const part of splitGoStatements(text)) addField(fields, part);
          return { line: ln, fields };
        }
      }
      member += c;
    }
    if (depth === 1) {
      members.push(member);
      member = "";
    } else member += " ";
  }
  return null;
}

/** One struct member into `fields`, when its type names a declared type (`Club`, `*model.Club`); an embedded field adds nothing. */
function addField(fields: Map<string, string>, text: string): void {
  const named = FIELD_RE.exec(text.trim().replace(/\s*""$/, ""));
  if (!named) return;
  const type = named[2]!.trim();
  if (!namesGoType(type)) return;
  for (const name of named[1]!.split(",")) {
    const n = name.trim();
    if (n && n !== "_") fields.set(n, type.replace(/^\*\s*/, ""));
  }
}

/** The tables a file declares at package level (`var tests = []struct{…}{…}`), by name. */
export function goPackageTables(lines: readonly string[]): GoTables {
  const out = new Map<string, GoTable[]>();
  for (let ln = 1; ln <= lines.length; ln++) {
    const raw = lines[ln - 1]!;
    if (!raw.startsWith("var") || !raw.includes("struct")) continue;
    const code = codeOfLine(lines, ln);
    const m = TABLE_RE.exec(code);
    if (!m || !/^var\s/.test(code)) continue;
    const table = readTable(lines, ln, m[0].length - 1, lines.length);
    if (table) (out.get(m[1]!) ?? out.set(m[1]!, []).get(m[1]!)!).push(table);
  }
  return out;
}

/**
 * The line where the braces counted from the start of line `ln` close for the `closes`-th time (1: the block its `{` opens;
 * 3 for a loop over a table written in place, after the struct type and the literal), or `last`.
 */
function blockEnd(lines: readonly string[], ln: number, last: number, closes: number): number {
  let depth = 0;
  let closed = 0;
  for (let at = ln; at <= last; at++) {
    for (const c of codeOfLine(lines, at)) {
      if (c === "{") depth++;
      else if (c === "}" && --depth === 0 && ++closed === closes) return at;
    }
  }
  return last;
}

/**
 * Table tests: `for _, tt := range tests { tt.opt.String() }` with `tests := []struct{ opt Formation }{…}` (in the function, or a
 * package variable of the file), or `for _, tt := range []struct{ opt Formation }{…} {`. The element of the table is the
 * anonymous struct, so a call through one of its fields (`tt.opt.String`, three names) states that field's declared type
 * as `receiverType`, and `receiverIsElement` (the receiver has the type the table's declaration states; a match by the
 * method's name alone is never taken for it). Its two-name reading (`fallbackName`, `opt.String`) is dropped: the head is typed, so no local or parameter named like the field is it.
 *
 * Only where every binding of the loop variable in the function is a `range` over such a table (or `tt := tt`, a copy into
 * the loop body), every one of them states the field with one type (a call is one row per name), and the call is inside
 * one of those loops. A field whose type names no declared type (`error`, `func(…)`, a generic instance) is left as read.
 */
export function typeTableRowCalls(lines: readonly string[], fn: FunctionInfo, packageTables: GoTables, receiver?: string | null): void {
  // The calls held back as noise (`String`, `Close`) are typed too, and put back: a stated receiver type is no noise.
  const candidates = [...fn.calls, ...heldCallsOf(fn.calls)].filter((c) => !c.passed && !c.receiverType && c.name.split(".").length === 3);
  if (candidates.length === 0) return;
  const heads = new Set(candidates.map((c) => c.name.slice(0, c.name.indexOf("."))));
  const last = Math.min(fn.endLine, lines.length);
  // A loop over a table by its name, or over one written in place (its fields read here).
  const ranges: Array<{ line: number; head: string; table: string | GoTable }> = [];
  for (let ln = fn.line; ln <= last; ln++) {
    if (!lines[ln - 1]!.includes("range")) continue;
    const code = codeOfLine(lines, ln);
    const m = RANGE_RE.exec(code);
    if (m && heads.has(m[1]!)) ranges.push({ line: ln, head: m[1]!, table: m[2]! });
    const literal = m ? null : RANGE_LITERAL_RE.exec(code);
    if (literal && heads.has(literal[1]!)) ranges.push({ line: ln, head: literal[1]!, table: readTable(lines, ln, literal[0].length - 1, last) ?? { line: ln, fields: new Map() } });
  }
  if (ranges.length === 0) return;

  // Every binding of a name in the function, the tables it declares, and the self copies of a loop variable.
  const bindings = new Map<string, number>();
  const tableLines = new Map<string, number[]>();
  const local = new Map<string, GoTable[]>();
  const copies = new Map<string, number>();
  const bind = (name: string, ln: number): void => {
    bindings.set(name, (bindings.get(name) ?? 0) + 1);
    if (local.has(name)) (tableLines.get(name) ?? tableLines.set(name, []).get(name)!).push(ln);
  };
  for (let ln = fn.line; ln <= last; ln++) {
    const code = codeOfLine(lines, ln);
    const table = code.includes("struct") ? TABLE_RE.exec(code) : null;
    if (table) {
      const read = readTable(lines, ln, table[0].length - 1, last);
      (local.get(table[1]!) ?? local.set(table[1]!, []).get(table[1]!)!).push(read ?? { line: ln, fields: new Map() });
    }
    const self = SELF_COPY_RE.exec(code);
    if (self && self[1] === self[2]) copies.set(self[1]!, (copies.get(self[1]!) ?? 0) + 1);
    if (code.includes(":=")) {
      SHORT_DECL_RE.lastIndex = 0;
      for (let m = SHORT_DECL_RE.exec(code); m; m = SHORT_DECL_RE.exec(code)) for (const n of m[1]!.split(",")) bind(n.trim(), ln);
    }
    const v = VAR_RE.exec(code);
    if (v) for (const n of v[1]!.split(",")) bind(n.trim(), ln);
    if (code.includes("func")) {
      FUNC_PARAMS_RE.lastIndex = 0;
      for (let m = FUNC_PARAMS_RE.exec(code); m; m = FUNC_PARAMS_RE.exec(code)) {
        for (const part of m[1]!.split(",")) {
          const name = /^\s*([A-Za-z_]\w*)/.exec(part)?.[1];
          if (name) bind(name, ln);
        }
      }
    }
  }
  const params = new Set(fn.params.map((p) => p.name));
  if (receiver) params.add(receiver);
  // A table name every binding of which declares a table (a plain `tests = []struct{…}` assignment binds nothing).
  const onlyTables = (name: string): boolean => {
    const at = new Set(local.get(name)?.map((t) => t.line) ?? []);
    return (tableLines.get(name) ?? []).every((ln) => at.has(ln)) && (bindings.get(name) ?? 0) === (tableLines.get(name) ?? []).length;
  };
  const tableAt = (name: string, line: number): GoTable | null => {
    if (params.has(name)) return null;
    const own = local.get(name);
    if (own) return onlyTables(name) ? own.filter((t) => t.line < line).at(-1) ?? null : null;
    if (bindings.has(name)) return null;
    const shared = packageTables.get(name);
    return shared?.length === 1 ? shared[0]! : null;
  };

  const rows = new Map<string, Array<{ from: number; to: number; table: GoTable }>>();
  const refused = new Set<string>();
  for (const r of ranges) {
    const table = typeof r.table === "string" ? tableAt(r.table, r.line) : r.table;
    if (!table) { refused.add(r.head); continue; }
    const to = blockEnd(lines, r.line, last, typeof r.table === "string" ? 1 : 3);
    (rows.get(r.head) ?? rows.set(r.head, []).get(r.head)!).push({ from: r.line, to, table });
  }
  for (const call of candidates) {
    const [head, field] = call.name.split(".") as [string, string, string];
    const spans = rows.get(head);
    if (!spans || refused.has(head) || params.has(head)) continue;
    // Every binding of the loop variable is one of these ranges or a copy of itself.
    if ((bindings.get(head) ?? 0) !== spans.length + (copies.get(head) ?? 0)) continue;
    if (!spans.some((s) => call.line >= s.from && call.line <= s.to)) continue;
    const types = new Set(spans.map((s) => s.table.fields.get(field) ?? null));
    const type = types.size === 1 ? [...types][0] : null;
    if (!type || fn.typeParameterNames?.includes(type)) continue;
    call.receiverType = type;
    call.receiverIsElement = true;
    delete call.fallbackName;
    restoreHeldCall(fn.calls, call);
  }
}
