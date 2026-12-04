import type {
  ClassInfo, FunctionInfo, ImportInfo, ExportInfo,
  PropertyInfo, ParamInfo, DataSourceInfo, RouteInfo, CallInfo,
} from "../../../types/analysis.js";
import type { RegexLangSpec } from "../shared/regex-base.js";
import { extractCallsFromBody } from "../shared/regex-base.js";
import { addNamedQueryFilters, namedQueries } from "./named-queries.js";
import { statementAccesses } from "../shared/sql-string-sources.js";
import { escapeRegex } from "../shared/path-utils.js";

/** A name as written, quotes of every dialect removed: `accounting."order"` → `accounting.order`. */
const unquoteName = (s: string): string => s.replace(/[[\]"`]/g, "");

/** A name, schema-qualified or not, each part bare or quoted in any dialect's quotes. */
const QNAME = String.raw`(?:\[[^\]]+\]|"[^"]+"|` + "`[^`]+`" + String.raw`|[\w$]+)(?:\.(?:\[[^\]]+\]|"[^"]+"|` + "`[^`]+`" + String.raw`|[\w$]+))*`;

/**
 * A `GO` batch separator (sqlcmd, SSMS): a client command on a line of its
 * own, optionally with a repeat count. It ends the statement and the routine
 * before it — T-SQL scripts often have no `;` at all.
 */
export const GO_LINE = /^\s*GO(?:\s+\d+)?\s*;?\s*(?:--.*)?$/i;

/** A routine's header: `CREATE [OR ALTER] PROC[EDURE] | FUNCTION | TRIGGER name`, the name whole (`[dbo].[usp_Sign]`). */
const ROUTINE_HEAD = new RegExp(
  String.raw`^\s*(?:CREATE\s+(?:OR\s+(?:REPLACE|ALTER)\s+)?|RECREATE\s+)(?:PROC(?:EDURE)?|FUNCTION|TRIGGER)\s+(?:IF\s+NOT\s+EXISTS\s+)?(${QNAME})`,
  "i",
);

/**
 * SQL plugin — covers DDL (CREATE/ALTER/DROP), DML (SELECT/INSERT/UPDATE/DELETE),
 * routines (PROCEDURE/FUNCTION/TRIGGER), and common dialect commands.
 *
 * Tables / views / indexes / sequences / schemas are surfaced as ClassInfo so the
 * downstream data-model graph treats them like other type definitions.
 * Procedures / functions / triggers are surfaced as FunctionInfo.
 * SELECT / INSERT / UPDATE / DELETE / MERGE statements show up as DataSourceInfo
 * (kind="database") so they're visible in the report's Data tab.
 */

const TYPE_RE = /([A-Za-z][\w]*(?:\s*\([^)]*\))?)/;

function parseColumnLine(raw: string): PropertyInfo | null {
  const line = raw.replace(/,$/, "").trim();
  if (!line) return null;
  // Skip table-level constraints — they start with a keyword, not an identifier.
  if (/^(PRIMARY|FOREIGN|UNIQUE|CHECK|CONSTRAINT|INDEX|KEY|FULLTEXT|SPATIAL)\b/i.test(line)) {
    return null;
  }
  // `column_name TYPE ...` or `[column_name] TYPE ...` or `"column_name" TYPE ...`
  const m = line.match(/^(?:\[([^\]]+)\]|"([^"]+)"|`([^`]+)`|([\p{L}_][\p{L}\p{M}\p{N}_]*))\s+/u);
  if (!m) return null;
  const name = m[1] ?? m[2] ?? m[3] ?? m[4]!;
  const rest = line.slice(m[0].length).trim();
  const typeMatch = rest.match(TYPE_RE);
  const type = typeMatch ? typeMatch[1].toUpperCase().replace(/\s+/g, "") : null;
  const isReadonly = /\bGENERATED\s+ALWAYS\b/i.test(line) || /\bCOMPUTED\b/i.test(line);
  return {
    name,
    type,
    visibility: "public",
    isStatic: false,
    isReadonly,
  };
}

function parseSqlParam(paramText: string): ParamInfo | null {
  const trimmed = paramText.trim();
  if (!trimmed) return null;
  // `@name TYPE` (T-SQL), `IN name TYPE` / `OUT name TYPE` (PL/pgSQL, PL/SQL),
  // `name IN TYPE` (Oracle), or bare `name TYPE`.
  const cleaned = trimmed
    .replace(/^(IN|OUT|INOUT|IN\s+OUT)\s+/i, "")
    .replace(/\s+(IN|OUT|INOUT|IN\s+OUT)\s+/i, " ");
  const m = cleaned.match(/^@?([A-Za-z_]\w*)\s+([A-Za-z][\w]*(?:\s*\([^)]*\))?)/);
  if (!m) {
    const bare = cleaned.match(/^@?([A-Za-z_]\w*)/);
    if (!bare) return null;
    return { name: bare[1], type: null, defaultValue: null };
  }
  const dflt = cleaned.match(/(?:DEFAULT|:?=)\s*(.+)$/i);
  return {
    name: m[1],
    type: m[2].toUpperCase().replace(/\s+/g, ""),
    defaultValue: dflt ? dflt[1].trim() : null,
  };
}

/** Find the closing `)` matching the first `(` from startIdx. Returns last line. */
function findParenEnd(lines: string[], startIdx: number): number {
  let depth = 0;
  let started = false;
  for (let i = startIdx; i < lines.length; i++) {
    for (const ch of lines[i]) {
      if (ch === "(") { depth++; started = true; }
      else if (ch === ")") { depth--; }
    }
    if (started && depth <= 0) return i + 1;
  }
  return Math.min(startIdx + 50, lines.length);
}

/**
 * The end of a trigger that has no body block: PostgreSQL `… FOR EACH ROW EXECUTE FUNCTION f();`, MySQL's
 * `FOR EACH ROW SET …;` — the statement's own `;` (outside parentheses), or the line before the next `CREATE`.
 * A trigger whose header opens a body (`BEGIN`, `DECLARE`, a `$$` quote, T-SQL's `AS` / Oracle's `IS` before its
 * statements) is null: its block is read by the caller, so the statements after a one-statement trigger are
 * never taken for its body.
 */
function triggerWithoutBody(lines: string[], startIdx: number): number | null {
  if (!/^\s*(?:CREATE\s+(?:OR\s+(?:REPLACE|ALTER)\s+)?(?:CONSTRAINT\s+)?|RECREATE\s+)TRIGGER\b/i.test(lines[startIdx]!)) return null;
  let depth = 0;
  for (let i = startIdx; i < lines.length && i < startIdx + 40; i++) {
    const code = codeOf(lines[i]!).replace(/\/\*.*?\*\//g, " ");
    if (i > startIdx && (GO_LINE.test(code) || /^\s*CREATE\b/i.test(code))) return i;
    if (/\bBEGIN\b|\bDECLARE\b|\bCOMPOUND\b|\$\$|\b(?:AS|IS)\s*$|\b(?:AS|IS)\s+(?:BEGIN|DECLARE|SELECT|INSERT|UPDATE|DELETE|IF|SET|EXEC(?:UTE)?|WITH|RETURN)\b/i.test(code)) return null;
    for (const ch of code) {
      if (ch === "(") depth++;
      else if (ch === ")") depth--;
      else if (ch === ";" && depth <= 0) return i + 1;
    }
  }
  return null;
}

/**
 * Find the matching `END;` (with optional label) for a routine body. A block
 * is `BEGIN` … `END`; `BEGIN TRAN` opens a transaction, not a block, and a
 * `CASE` closes with its own `END`, while PL/SQL's `END IF` / `END LOOP` close
 * statements that never counted as blocks. A `GO` ends the routine whatever
 * the count says.
 */
function findRoutineEnd(lines: string[], startIdx: number): number {
  const headless = triggerWithoutBody(lines, startIdx);
  if (headless !== null) return headless;
  let depth = 0;
  let sawBegin = false;
  let dollarDepth = 0;

  for (let i = startIdx; i < lines.length; i++) {
    const line = lines[i];
    if (i > startIdx && GO_LINE.test(line)) return i;
    // PostgreSQL dollar-quoted body: $$ ... $$
    const dollars = (line.match(/\$\$/g) ?? []).length;
    if (dollars > 0) {
      dollarDepth += dollars;
      sawBegin = true;
      if (dollarDepth % 2 === 0) return i + 1;
    }
    if (dollarDepth > 0) continue;
    const code = line.replace(/--.*$/, "").replace(/'(?:[^']|'')*'/g, "''");
    const begins = (code.match(/\bBEGIN\b(?!\s+(?:TRAN|TRANSACTION|DISTRIBUTED|DIALOG|CONVERSATION)\b)/gi) ?? []).length;
    if (begins > 0) sawBegin = true;
    if (!sawBegin) continue;
    // `END CASE` closes the statement CASE a line above: its own CASE word opens nothing.
    depth += begins + (code.match(/(?<!\bEND\s+)\bCASE\b/gi) ?? []).length;
    const ends = (code.match(/\bEND\b(?!\s+(?:IF|LOOP|WHILE|REPEAT|FOR)\b)/gi) ?? []).length;
    if (ends > 0) {
      depth -= ends;
      if (depth <= 0) return i + 1;
    }
  }
  // No BEGIN/END or $$ — a single-statement routine: up to the `GO` that ends
  // its batch when one comes before the next CREATE, else to its `;`.
  if (!sawBegin) {
    for (let i = startIdx + 1; i < lines.length && !/^\s*CREATE\b/i.test(lines[i]!); i++) {
      if (GO_LINE.test(lines[i]!)) return i;
    }
    return findStatementEnd(lines, startIdx);
  }
  return Math.min(startIdx + 200, lines.length);
}

/** Custom class extractor — handles CREATE TABLE / VIEW / INDEX / SEQUENCE / SCHEMA. */
export function extractSqlClasses(lines: string[], _fns: FunctionInfo[]): ClassInfo[] {
  const classes: ClassInfo[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // Skip line comments / single-quoted noise
    if (/^\s*(--|#)/.test(line)) continue;

    // CREATE [GLOBAL TEMPORARY|TEMP|UNLOGGED] TABLE [IF NOT EXISTS] schema.name (
    // — the statement's head may run over lines (`CREATE TABLE⏎clubs (`, `CREATE⏎TABLE⏎IF NOT EXISTS clubs(`).
    let head = line;
    if (/^\s*CREATE\b[^(;]*$/i.test(line)) {
      for (let k = i + 1; k < Math.min(lines.length, i + 4) && !/[(;]/.test(head); k++) head = head.trimEnd() + " " + lines[k]!.trim();
      if (!/^\s*CREATE\s+(?:OR\s+REPLACE\s+)?(?:GLOBAL\s+TEMPORARY\s+|TEMPORARY\s+|TEMP\s+|UNLOGGED\s+)?TABLE\b/i.test(head)) head = line;
    }
    const tableMatch = head.match(
      /^\s*CREATE\s+(?:OR\s+REPLACE\s+)?(?:GLOBAL\s+TEMPORARY\s+|TEMPORARY\s+|TEMP\s+|UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?((?:\[[^\]]+\]|"[^"]+"|`[^`]+`|[\p{L}\p{M}\p{N}_$]+)(?:\.(?:\[[^\]]+\]|"[^"]+"|`[^`]+`|[\p{L}\p{M}\p{N}_$]+))*)/iu,
    );
    if (tableMatch) {
      const fqName = unquoteName(tableMatch[1]!);
      const endLine = findParenEnd(lines, i);
      const body = lines.slice(i, endLine).join("\n");
      const properties: PropertyInfo[] = [];
      const implementsList: string[] = [];

      // Pull out column lines from inside the parens.
      const parenStart = body.indexOf("(");
      if (parenStart >= 0) {
        const inner = sliceBalanced(body, parenStart);
        for (const colLine of splitColumns(inner)) {
          const prop = parseColumnLine(colLine);
          if (prop) properties.push(prop);
          // FOREIGN KEY (col) REFERENCES other_table → record as "implements"
          const fk = colLine.match(/REFERENCES\s+((?:\[[^\]]+\]|"[^"]+"|`[^`]+`|[\p{L}\p{M}\p{N}_$]+)(?:\.(?:\[[^\]]+\]|"[^"]+"|`[^`]+`|[\p{L}\p{M}\p{N}_$]+))*)/iu);
          if (fk) {
            const target = unquoteName(fk[1]!);
            if (!implementsList.includes(target)) implementsList.push(target);
          }
        }
      }

      // INHERITS (parent_table) — PostgreSQL
      const inherits = body.match(/INHERITS\s*\(\s*([\w.]+)/i);
      const ext = inherits ? inherits[1] : null;

      classes.push({
        name: fqName,
        extends: ext,
        implements: implementsList,
        decorators: [],
        markers: ["table"],
        methods: [],
        properties,
        isExported: true,
        line: i + 1,
        endLine,
      });
      continue;
    }

    // Oracle PL/SQL `CREATE [OR REPLACE] PACKAGE [BODY] name AS|IS`: a class; its body's subprograms are the methods,
    // so `fee_pkg.calc_fee(…)` links as a call into the package and a bare call inside it as its own member.
    const pkgMatch = new RegExp(String.raw`^\s*CREATE\s+(?:OR\s+REPLACE\s+)?(?:(?:NON)?EDITIONABLE\s+)?PACKAGE\s+(BODY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?(${QNAME})`, "i").exec(line);
    if (pkgMatch) {
      const name = unquoteName(pkgMatch[2]!).split(".").pop()!;
      const endLine = packageEnd(lines, i, name);
      const isBody = pkgMatch[1] !== undefined;
      classes.push({
        name,
        extends: null,
        implements: [],
        decorators: [],
        markers: [isBody ? "package-body" : "package"],
        methods: isBody ? packageSubprograms(lines, i + 1, endLine) : [],
        properties: [],
        isExported: true,
        line: i + 1,
        endLine,
      });
      continue;
    }

    // CREATE VIEW
    const viewMatch = line.match(
      /^\s*CREATE\s+(?:OR\s+REPLACE\s+)?(?:MATERIALIZED\s+)?VIEW\s+(?:IF\s+NOT\s+EXISTS\s+)?((?:\[[^\]]+\]|"[^"]+"|`[^`]+`|[\p{L}\p{M}\p{N}_$]+)(?:\.(?:\[[^\]]+\]|"[^"]+"|`[^`]+`|[\p{L}\p{M}\p{N}_$]+))*)/iu,
    );
    if (viewMatch) {
      const name = unquoteName(viewMatch[1]!);
      const endLine = findStatementEnd(lines, i);
      classes.push({
        name,
        extends: null,
        implements: extractViewTables(lines, i, endLine),
        decorators: [],
        markers: /MATERIALIZED/i.test(line) ? ["materialized-view"] : ["view"],
        methods: [],
        properties: [],
        isExported: true,
        line: i + 1,
        endLine,
      });
      continue;
    }

    // CREATE INDEX
    const indexMatch = line.match(
      /^\s*CREATE\s+(?:UNIQUE\s+)?(?:CLUSTERED\s+|NONCLUSTERED\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?((?:\[[^\]]+\]|"[^"]+"|`[^`]+`|[\w$]+)(?:\.(?:\[[^\]]+\]|"[^"]+"|`[^`]+`|[\w$]+))*)\s+ON\s+((?:\[[^\]]+\]|"[^"]+"|`[^`]+`|[\w$]+)(?:\.(?:\[[^\]]+\]|"[^"]+"|`[^`]+`|[\w$]+))*)/i,
    );
    if (indexMatch) {
      const name = unquoteName(indexMatch[1]!);
      const onTable = unquoteName(indexMatch[2]!);
      const endLine = findStatementEnd(lines, i);
      classes.push({
        name,
        extends: onTable,
        implements: [],
        decorators: [],
        markers: ["index"],
        methods: [],
        properties: [],
        isExported: true,
        line: i + 1,
        endLine,
      });
      continue;
    }

    // CREATE SEQUENCE
    const seqMatch = line.match(/^\s*CREATE\s+SEQUENCE\s+(?:IF\s+NOT\s+EXISTS\s+)?((?:\[[^\]]+\]|"[^"]+"|`[^`]+`|[\w$]+)(?:\.(?:\[[^\]]+\]|"[^"]+"|`[^`]+`|[\w$]+))*)/i);
    if (seqMatch) {
      const name = unquoteName(seqMatch[1]!);
      const endLine = findStatementEnd(lines, i);
      classes.push({
        name,
        extends: null,
        implements: [],
        decorators: [],
        markers: ["sequence"],
        methods: [],
        properties: [],
        isExported: true,
        line: i + 1,
        endLine,
      });
      continue;
    }

    // CREATE SCHEMA
    const schemaMatch = line.match(/^\s*CREATE\s+SCHEMA\s+(?:IF\s+NOT\s+EXISTS\s+)?((?:\[[^\]]+\]|"[^"]+"|`[^`]+`|[\w$]+)(?:\.(?:\[[^\]]+\]|"[^"]+"|`[^`]+`|[\w$]+))*)/i);
    if (schemaMatch) {
      const name = unquoteName(schemaMatch[1]!);
      const endLine = findStatementEnd(lines, i);
      classes.push({
        name,
        extends: null,
        implements: [],
        decorators: [],
        markers: ["schema"],
        methods: [],
        properties: [],
        isExported: true,
        line: i + 1,
        endLine,
      });
      continue;
    }

    // CREATE TYPE (composite / enum)
    const typeMatch = line.match(/^\s*CREATE\s+TYPE\s+([\w.]+)\s+AS\b/i);
    if (typeMatch) {
      const endLine = findStatementEnd(lines, i);
      classes.push({
        name: typeMatch[1],
        extends: null,
        implements: [],
        decorators: [],
        markers: /AS\s+ENUM\b/i.test(line) ? ["enum"] : ["type"],
        methods: [],
        properties: [],
        isExported: true,
        line: i + 1,
        endLine,
      });
    }
  }

  return classes;
}

/**
 * The line a package (spec or body) ends on: its `END name;`, else the `/` that closes the block in SQL*Plus, else
 * the line before the next `CREATE`.
 */
function packageEnd(lines: string[], start: number, name: string): number {
  const end = new RegExp(String.raw`^\s*END\s+${escapeRegex(name)}\s*;`, "i");
  for (let i = start + 1; i < lines.length; i++) {
    const code = codeOf(lines[i]!);
    if (end.test(code)) return i + 1;
    if (/^\s*\/\s*$/.test(code) || /^\s*CREATE\b/i.test(code)) return i;
  }
  return lines.length;
}

/**
 * The `FUNCTION` / `PROCEDURE` subprograms a package body defines (a header ending in `IS` or `AS`; a forward
 * declaration ending in `;` defines nothing). A subprogram nested in another's declarations is its part.
 */
function packageSubprograms(lines: string[], from: number, to: number): FunctionInfo[] {
  const out: FunctionInfo[] = [];
  for (let i = from; i < to; i++) {
    const head = /^\s*(FUNCTION|PROCEDURE)\s+("?[A-Za-z_][\w$#]*"?)/i.exec(codeOf(lines[i]!));
    if (!head) continue;
    // The header runs to its `IS` / `AS` outside the parameter list, or to a `;` (a declaration only).
    let text = "";
    let depth = 0;
    let closed: "body" | "decl" | null = null;
    let last = i;
    for (let k = i; k < Math.min(to, i + 40) && !closed; k++) {
      const code = codeOf(lines[k]!);
      last = k;
      for (let c = 0; c < code.length && !closed; c++) {
        const ch = code[c]!;
        if (ch === "(") depth++;
        else if (ch === ")") depth--;
        else if (depth === 0 && ch === ";") closed = "decl";
        else if (depth === 0 && /[A-Za-z]/.test(ch) && !/[\w$#]/.test(code[c - 1] ?? " ") && /^(?:IS|AS)\b/i.test(code.slice(c, c + 3))) closed = "body";
        if (!closed) text += ch;
      }
      text += " ";
    }
    if (closed !== "body") continue;
    const name = head[2]!.replace(/"/g, "");
    const open = text.indexOf("(");
    const params: ParamInfo[] = [];
    let after = text;
    if (open >= 0 && !/^\s*(?:FUNCTION|PROCEDURE)\s+\S+\s+(?:RETURN\b)/i.test(text)) {
      const inner = sliceBalanced(text, open);
      for (const part of splitColumns(inner)) {
        const prm = parseSqlParam(part);
        if (prm) params.push(prm);
      }
      after = text.slice(open + inner.length + 2);
    }
    const ret = /\bRETURN\s+([\w.%$#]+)/i.exec(after)?.[1] ?? null;
    const endLine = findRoutineEnd(lines, last);
    const calls = extractCallsFromBody(lines, i + 1, endLine, ["--", "#"]).filter((c) => isRoutineCall(c, lines));
    out.push({
      name,
      params,
      returnType: ret ? ret.toUpperCase() : null,
      isAsync: false,
      isExported: true,
      decorators: [],
      calls,
      line: i + 1,
      endLine,
    });
    i = Math.max(i, endLine - 1);
  }
  return out;
}

/** Slice balanced text starting at `start` (which must be a `(`). Returns inner text. */
function sliceBalanced(text: string, start: number): string {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    if (text[i] === "(") depth++;
    else if (text[i] === ")") {
      depth--;
      if (depth === 0) return text.slice(start + 1, i);
    }
  }
  return text.slice(start + 1);
}

/** Split comma-separated column definitions, respecting nested parens. */
function splitColumns(text: string): string[] {
  const parts: string[] = [];
  let buf = "";
  let depth = 0;
  for (const ch of text) {
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      parts.push(buf.trim());
      buf = "";
      continue;
    }
    buf += ch;
  }
  if (buf.trim()) parts.push(buf.trim());
  return parts;
}

/** Find the end of a statement terminated by `;` or by the `GO` after it (single line or multi). */
function findStatementEnd(lines: string[], startIdx: number): number {
  for (let i = startIdx; i < lines.length; i++) {
    if (i > startIdx && GO_LINE.test(lines[i])) return i;
    if (/;\s*$/.test(lines[i].trim())) return i + 1;
  }
  return Math.min(startIdx + 30, lines.length);
}

/** Pull table names referenced from a view body — for the data-model graph. */
function extractViewTables(lines: string[], startIdx: number, endIdx: number): string[] {
  const tables = new Set<string>();
  const body = lines.slice(startIdx, endIdx).join(" ");
  const re = /\b(?:FROM|JOIN)\s+((?:\[[^\]]+\]|"[^"]+"|`[^`]+`|[\w$]+)(?:\.(?:\[[^\]]+\]|"[^"]+"|`[^`]+`|[\w$]+))*)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) !== null) {
    const name = unquoteName(m[1]!);
    tables.add(name);
  }
  return [...tables];
}

/**
 * The table a DML statement names, as the ER graph keys it: the last segment of
 * `schema.table`, unquoted. `dual` and a SQL keyword caught by a partial match
 * (`SELECT … FROM (subquery)` never reaches here) are not tables.
 */
function tableEntity(target: string, rest: string, local: ReadonlySet<string>): string | null {
  // System catalogs are not the application's tables.
  if (/^(?:information_schema|sys|mysql)\./i.test(target) || /^pg_/i.test(target)) return null;
  // `[dbo].[Orders]`, `"public"."person"`: the quoted first part was captured, the rest follows it.
  const parts = [...rest.matchAll(/\.(?:\[([^\]]+)\]|"([^"]+)"|`([^`]+)`|(\w+))/gy)].map((m) => m[1] ?? m[2] ?? m[3] ?? m[4]!);
  const name = (parts.pop() ?? target.split(".").pop()!).replace(/^["`[]|["`\]]$/g, "");
  if (!/^[A-Za-z_]\w*$/.test(name)) return null;
  // `ON UPDATE CASCADE` wrapped onto its own line reads as an UPDATE statement.
  if (/^(?:dual|select|set|values|where|only|lateral|unnest|cascade|restrict|no)$/i.test(name)) return null;
  if (/^pg_/i.test(name) || local.has(name.toLowerCase())) return null;
  return name;
}

/**
 * Relations a file names but that are not tables: CTEs (`WITH q AS (`, `, deps AS (`),
 * a trigger's transition tables (`REFERENCING OLD TABLE AS old_rows`) and the views it creates.
 */
function localRelations(text: string): Set<string> {
  const out = new Set<string>();
  // `with "today" as (` — a query builder's dump quotes the names.
  for (const m of text.matchAll(/(?:\bWITH(?:\s+RECURSIVE)?|,)\s*["`[]?(\w+)["`\]]?\s*(?:\([^)]*\))?\s+AS\s*(?:NOT\s+)?(?:MATERIALIZED\s+)?\(/gi)) out.add(m[1]!.toLowerCase());
  for (const m of text.matchAll(/\b(?:OLD|NEW)\s+TABLE\s+AS\s+(\w+)/gi)) out.add(m[1]!.toLowerCase());
  // A view the file creates is its query, not a table of the data model.
  for (const m of text.matchAll(/\bCREATE\s+(?:OR\s+REPLACE\s+)?(?:MATERIALIZED\s+)?VIEW\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:\w+\.)?"?(\w+)/gi)) out.add(m[1]!.toLowerCase());
  return out;
}

/** The statement starting at line `i`, up to its `;` (`findStatementEnd`), on one line, comments dropped. */
function statementText(lines: string[], i: number): string {
  return lines.slice(i, findStatementEnd(lines, i)).map((l) => l.replace(/--.*$/, "")).join(" ");
}

/**
 * A line that opens a statement of its own. Inside a T-SQL routine statements
 * are seldom `;`-terminated, so the next one is told by its first word.
 */
const STATEMENT_START = /^\s*(?:SELECT|INSERT|UPDATE|DELETE|MERGE|WITH|IF|ELSE|SET|DECLARE|RETURN|EXEC(?:UTE)?|CALL|PERFORM|WHILE|BEGIN|END|CREATE|ALTER|DROP|GRANT|REVOKE|TRUNCATE|PRINT|RAISERROR|THROW|COMMIT|ROLLBACK|OPEN|FETCH|CLOSE|DEALLOCATE|USE|REPLACE|LOOP|FOR|GO)\b/i;

/** The words a line ends with when the statement goes on below it (`UNION`, `AS (`, a trailing comma). */
const CONTINUES = /(?:\bUNION|\bALL|\bEXCEPT|\bINTERSECT|\bMINUS|\bAS|[(,])\s*$/i;

/** A line's code: comments dropped, string contents blanked. */
const codeOf = (line: string): string => line.replace(/--.*$/, "").replace(/'(?:[^']|'')*'/g, "''");

/**
 * The line after the statement opening at `start` (exclusive): its `;`, the
 * `GO` after it, or the next line opening a statement at paren depth 0. An
 * `INSERT … SELECT` and a `UNION` go on through their SELECT.
 */
function statementSpanEnd(lines: string[], start: number): number {
  let depth = 0;
  let selectFeeds = /^\s*(?:INSERT|WITH)\b/i.test(lines[start]!) && !/\bVALUES\b/i.test(lines[start]!);
  for (let i = start; i < lines.length && i < start + 80; i++) {
    const code = codeOf(lines[i]!);
    if (i > start) {
      if (GO_LINE.test(code)) return i;
      const prev = codeOf(lines[i - 1]!);
      const feeds = selectFeeds && /^\s*SELECT\b/i.test(code);
      if (depth <= 0 && STATEMENT_START.test(code) && !feeds && !CONTINUES.test(prev)) return i;
      if (feeds) selectFeeds = false;
    }
    for (const ch of code) {
      if (ch === "(") depth++;
      else if (ch === ")") depth--;
    }
    if (/;\s*$/.test(code.trim())) return i + 1;
  }
  return Math.min(start + 80, lines.length);
}

/** `alias → table` from a statement's `FROM t a` / `JOIN t AS a`. */
function aliasTables(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of text.matchAll(new RegExp(String.raw`\b(?:FROM|JOIN)\s+(${QNAME})\s+(?:AS\s+)?(\w+)`, "gi"))) {
    if (!/^(?:WHERE|ON|JOIN|INNER|LEFT|RIGHT|FULL|CROSS|OUTER|SET|GROUP|ORDER|WITH|UNION|USING)$/i.test(m[2]!)) out.set(m[2]!.toLowerCase(), m[1]!);
  }
  return out;
}

/** The 1-based line of `lines[start, end)` that names `table` (its last part), else the statement's first. */
function lineNaming(lines: string[], start: number, end: number, table: string): number {
  const leaf = new RegExp(String.raw`(?<![\w$])${escapeRegex(table.split(".").pop()!)}(?![\w$])`, "i");
  for (let i = start; i < end; i++) if (leaf.test(lines[i]!)) return i + 1;
  return start + 1;
}

/** Pull DML statement targets — used by extractDataSources below. */
function extractDmlStatements(lines: string[]): DataSourceInfo[] {
  const sources: DataSourceInfo[] = [];
  const local = localRelations(lines.join("\n"));
  // Lines a statement's own scan already read, subqueries and JOINs included.
  const read = new Uint8Array(lines.length);

  /** Every further table and routine of the statement spanning `[start, end)` beside its own `target`. */
  const readsBeside = (start: number, end: number, own: string | null, firstIsOwn: boolean): void => {
    const text = lines.slice(start, end).map(codeOf).join("\n");
    const leaf = (t: string) => unquoteName(t).split(".").pop()!.toLowerCase();
    let first = firstIsOwn;
    for (const hit of statementAccesses(text)) {
      // The statement's own write is the row the caller made.
      if (!hit.routine && hit.verb !== "SELECT") continue;
      const isOwn = first && !hit.routine;
      first = false;
      if (own && leaf(hit.table) === leaf(own)) continue;
      const line = lineNaming(lines, start, end, hit.table);
      if (hit.routine) {
        sources.push({ kind: "database", name: "EXEC", target: hit.table, routine: true, joined: true, calls: [], line });
        continue;
      }
      const entity = tableEntity(hit.table, "", local);
      sources.push({
        kind: "database",
        name: "SELECT",
        target: hit.table,
        ...(entity ? { entity } : {}),
        access: "read",
        ...(isOwn ? {} : { joined: true as const }),
        calls: [],
        line,
      });
    }
    read.fill(1, start, end);
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*(--|#)/.test(line)) continue;

    // SELECT ... FROM t / DELETE FROM t — a SELECT's FROM may sit on a later line of the statement.
    const isSelect = /^\s*SELECT\b/i.test(line);
    // A SELECT that feeds the INSERT above it, or a subquery's, was read with that statement.
    if (isSelect && read[i]) continue;
    const selectText = isSelect && !/\bFROM\b/i.test(line) ? statementText(lines, i) : line;
    const selectMatch = (isSelect ? selectText.match(/^\s*SELECT\b[\s\S]*?\bFROM\s+((?:\[[^\]]+\]|"[^"]+"|`[^`]+`|[\w$]+)(?:\.(?:\[[^\]]+\]|"[^"]+"|`[^`]+`|[\w$]+))*)(?![\w.]|\s*\()/i) : null)
      // `DELETE` alone on its line, `FROM t` on the next.
      ?? (/^\s*DELETE\s*$/i.test(line) ? statementText(lines, i) : line).match(/^\s*DELETE\s+(?:TOP\s*\([^)]*\)\s*)?FROM\s+((?:\[[^\]]+\]|"[^"]+"|`[^`]+`|[\w$]+)(?:\.(?:\[[^\]]+\]|"[^"]+"|`[^`]+`|[\w$]+))*)/i);
    if (selectMatch) {
      const target = unquoteName(selectMatch[1]!);
      const verb = /^\s*DELETE/i.test(line) ? "DELETE" : "SELECT";
      const entity = tableEntity(target, selectText.slice(selectMatch.index! + selectMatch[0].length), local);
      sources.push({
        kind: "database",
        name: verb,
        target,
        ...(entity ? { entity } : {}),
        access: verb === "SELECT" ? "read" : "write",
        calls: [],
        line: i + 1,
      });
      readsBeside(i, statementSpanEnd(lines, i), target, false);
      continue;
    }

    // INSERT INTO t / UPDATE t / MERGE INTO t / REPLACE INTO t / TRUNCATE TABLE t — and
    // T-SQL's `UPDATE TOP (n) t`, `INSERT t`, `DELETE a FROM t a`, `UPDATE a … FROM t a`.
    // `INSERT` / `UPDATE` alone on its line, the table on the next.
    const writeText = /^\s*(?:INSERT|UPDATE)\s*$/i.test(line) ? statementText(lines, i) : line;
    const writeMatch = writeText.match(
      /^\s*(INSERT\s+(?:OR\s+\w+\s+)?(?:INTO\s+)?|UPDATE\s+(?:TOP\s*\([^)]*\)\s*)?|DELETE\s+(?:TOP\s*\([^)]*\)\s*)?(?=\w+\s+FROM\b)|MERGE\s+(?:INTO\s+)?|REPLACE\s+INTO\s+|TRUNCATE\s+TABLE\s+|TRUNCATE\s+)((?:\[[^\]]+\]|"[^"]+"|`[^`]+`|[\w$]+)(?:\.(?:\[[^\]]+\]|"[^"]+"|`[^`]+`|[\w$]+))*)/i,
    );
    if (writeMatch && !/^(?:INTO|TABLE|OR)$/i.test(writeMatch[2]!)) {
      const verb = writeMatch[1]!.trim().toUpperCase().replace(/\s*TOP\s*\(.*$/, "").replace(/\s+/g, " ").replace(/^INSERT(?: OR \w+)?(?: INTO)?$/, "INSERT INTO").replace(/^MERGE(?: INTO)?$/, "MERGE INTO");
      const end = statementSpanEnd(lines, i);
      let target = unquoteName(writeMatch[2]!);
      let rest = writeText.slice(writeMatch.index! + writeMatch[0].length);
      // `UPDATE p SET … FROM dbo.Players p`: the alias names the table the FROM gives it.
      const aliased = /^\w+$/.test(target) ? aliasTables(lines.slice(i, end).map(codeOf).join("\n")).get(target.toLowerCase()) : undefined;
      if (aliased) {
        target = unquoteName(aliased);
        rest = aliased.slice(aliased.search(/\.|$/));
      }
      const entity = tableEntity(target, rest, local);
      sources.push({
        kind: "database",
        name: verb,
        target,
        ...(entity ? { entity } : {}),
        access: "write",
        calls: [],
        line: i + 1,
      });
      readsBeside(i, end, target, false);
      continue;
    }

    // EXEC / CALL stored_procedure(args).
    // Skip the leading `FUNCTION`/`PROCEDURE` keyword (used by `CREATE TRIGGER ... EXECUTE FUNCTION foo()`)
    // so the actual routine name lands in the target.
    // Dynamic SQL (`EXECUTE STATEMENT`, `EXECUTE IMMEDIATE`, `EXECUTE BLOCK`) names no routine.
    const execMatch = line.match(new RegExp(String.raw`^\s*(?:EXEC(?:UTE)?|CALL|PERFORM)\s+(?:FUNCTION\s+|PROCEDURE\s+)?(?:@\w+\s*=\s*)?(${QNAME})`, "i"));
    if (execMatch && !/^(?:STATEMENT|IMMEDIATE|BLOCK|AS|sp_executesql)$/i.test(execMatch[1]!)) {
      sources.push({
        kind: "database",
        name: "EXEC",
        target: unquoteName(execMatch[1]!),
        routine: true,
        calls: [],
        line: i + 1,
      });
      continue;
    }

    // GRANT / REVOKE privileges ON an object: the object is the target, never
    // the privilege (`GRANT SELECT ON players` named a table `SELECT`). A role
    // grant (`GRANT admin TO alice`) names no object and is no access.
    const grantMatch = line.match(
      /^\s*(GRANT|REVOKE)\b.*?\bON\s+(?:TABLE\s+|PROCEDURE\s+|FUNCTION\s+|SEQUENCE\s+|VIEW\s+)?((?:\[[^\]]+\]|"[^"]+"|`[^`]+`|[\w$]+)(?:\.(?:\[[^\]]+\]|"[^"]+"|`[^`]+`|[\w$]+))*)/i,
    );
    if (/^\s*(?:GRANT|REVOKE)\b/i.test(line)) {
      // `ON SCHEMA x`, `ON ALL TABLES IN SCHEMA x`, `ON DATABASE x`: a privilege on a container, no table's.
      if (grantMatch && !/\bON\s+(?:SCHEMA|DATABASE|ALL\s+\w+\s+IN\s+SCHEMA)\b/i.test(line)) {
        sources.push({
          kind: "database",
          name: grantMatch[1]!.toUpperCase(),
          target: unquoteName(grantMatch[2]!),
          calls: [],
          line: i + 1,
        });
      }
      continue;
    }

    // ALTER TABLE / DROP TABLE — DDL commands
    const ddlMatch = line.match(
      /^\s*(ALTER\s+TABLE|DROP\s+TABLE|DROP\s+VIEW|DROP\s+INDEX|RENAME\s+TABLE)\s+(?:IF\s+EXISTS\s+)?((?:\[[^\]]+\]|"[^"]+"|`[^`]+`|[\w$]+)(?:\.(?:\[[^\]]+\]|"[^"]+"|`[^`]+`|[\w$]+))*)/i,
    );
    if (ddlMatch) {
      const verb = ddlMatch[1]!.toUpperCase().replace(/\s+/g, " ");
      const target = unquoteName(ddlMatch[2]!);
      sources.push({
        kind: "database",
        name: verb,
        target,
        calls: [],
        line: i + 1,
      });
      continue;
    }

    // A query no line opens — `IF EXISTS (SELECT 1 FROM x)`, `SET @n = (SELECT …)`,
    // `RETURN (SELECT …)`, a CTE's body — reads its tables all the same.
    if (!read[i] && (/^\s*WITH\b/i.test(line) || /\(\s*SELECT\b/i.test(codeOf(line)))) {
      readsBeside(i, statementSpanEnd(lines, i), null, true);
    }
  }

  return sources;
}

/**
 * SQL regex spec. Tables and views are data shapes (`declaresSchemaTypes`): they stay out of the symbol linker's
 * indexes, exports and type catalogs, while functions (a stored procedure, a named query) stay link targets. Table,
 * view, foreign-key and column names read `[\p{L}\p{M}\p{N}_]` with the `u` flag, so `CREATE TABLE 球员` is an entity
 * and `SELECT * FROM 球员` a table access; keywords stay ASCII, and index, sequence, trigger and procedure names and
 * aliases are still ASCII.
 */
export const sqlSpec: RegexLangSpec = {
  language: "sql",
  // `.drift`: Drift (Dart) query files — tables and named queries (`mergedBucket:`) in plain SQL.
  extensions: [".sql", ".ddl", ".dml", ".psql", ".mysql", ".tsql", ".plsql", ".pkb", ".pks", ".drift"],
  blockStyle: "brace", // overridden in custom extractors via findRoutineEnd/findParenEnd
  lineCommentPrefixes: ["--", "#"],

  functionPatterns: [
    // CREATE [OR REPLACE | OR ALTER] / RECREATE PROCEDURE / FUNCTION / TRIGGER
    // name — name is group 1. `OR ALTER` is Firebird's and SQL Server's spelling,
    // `RECREATE` Firebird's drop-and-create.
    // Optional surrounding quotes/brackets are stripped non-capturingly so the
    // generic extractor (which reads m[1] for the name) gets a clean identifier.
    {
      pattern: /^\s*(?:CREATE\s+(?:OR\s+(?:REPLACE|ALTER)\s+)?|RECREATE\s+)(?:PROC(?:EDURE)?|FUNCTION|TRIGGER)\s+(?:IF\s+NOT\s+EXISTS\s+)?["`[]?([\w.]+)/i,
      isExported: () => true,
    },
  ],

  // We override class extraction entirely (tables, views, indexes, sequences, schemas, types).
  classPatterns: [],
  extractClasses: extractSqlClasses,

  parseParam: parseSqlParam,

  // SQL doesn't have imports, but we capture a few patterns that play the same role:
  importPatterns: [
    // USE database_name;
    {
      pattern: /^\s*USE\s+(?:\[([^\]]+)\]|"([^"]+)"|`([^`]+)`|([\w]+))\s*;?/i,
      getSource: (m) => m[1] ?? m[2] ?? m[3] ?? m[4]!,
      getSpecifiers: (m) => [m[1] ?? m[2] ?? m[3] ?? m[4]!],
    },
    // \i path/to/file.sql (psql include) / :r file.sql (sqlcmd)
    {
      pattern: /^\s*(?:\\i|:r)\s+([\S]+)/,
      getSource: (m) => m[1],
      getSpecifiers: () => [],
    },
    // IMPORT FOREIGN SCHEMA ... FROM SERVER server_name
    {
      pattern: /^\s*IMPORT\s+FOREIGN\s+SCHEMA\s+\S+(?:\s+FROM\s+SERVER\s+([\w]+))?/i,
      getSource: (m) => m[1] ?? "foreign-schema",
      getSpecifiers: () => [],
    },
  ],

  extractDataSources: (lines, _classes) => {
    const sources = extractDmlStatements(lines);
    addNamedQueryFilters(lines, sources);
    return sources;
  },

  extractRoutes: (_lines, _classes): RouteInfo[] => [],

  // SQL routines (PROCEDURE/FUNCTION/TRIGGER) need BEGIN/END-aware end-line
  // patching so blast-radius and complexity see the right body range.
  // Named-query files (aiosql, HugSQL, sqlc …): each `-- name:` block is a function.
  postProcessFunctions: (lines, fns) => [...fixSqlFunctionEndLines(lines, fns), ...namedQueries(lines)],
};

/**
 * Override the default function extraction so routines pick up the right end
 * line and parameter list. The base regex-extractor produces names + params
 * from the default function loop; SQL bodies are delimited by `BEGIN`/`END`
 * (or `$$`), which the shared brace scanner cannot read at all, so both the
 * end line and the call list are patched here from `findRoutineEnd`.
 *
 * The calls MUST be recomputed rather than kept: the shared scanner sees a
 * `CREATE FUNCTION …` header that never opens a brace and correctly reports a
 * bodyless declaration, so the default call list for a SQL routine is empty.
 */
export function fixSqlFunctionEndLines(lines: string[], fns: FunctionInfo[]): FunctionInfo[] {
  return fns.map((fn) => {
    const idx = fn.line - 1;
    if (idx < 0 || idx >= lines.length) return fn;
    const endLine = findRoutineEnd(lines, idx);
    // A trigger's header states what it runs (`… FOR EACH ROW EXECUTE FUNCTION audit_club();`), so it is read too.
    const from = triggerWithoutBody(lines, idx) !== null ? idx : idx + 1;
    const calls = extractCallsFromBody(lines, from, endLine, ["--", "#"]).filter((c) => isRoutineCall(c, lines));
    // The shared pattern stops at the first quote: `[dbo].[usp_Sign]` is read whole here.
    const head = ROUTINE_HEAD.exec(lines[idx]!);
    const name = head ? unquoteName(head[1]!) : fn.name;
    return { ...fn, name, endLine, calls };
  });
}

/**
 * SQL keywords a `(` follows (`VALUES (`, `IN (`, `EXISTS (`), and the
 * table of `INSERT INTO t (cols)` / `REFERENCES t(id)`, are no calls.
 */
const NOT_CALLED = new Set(["VALUES", "IN", "EXISTS", "AS", "OVER", "KEY", "UNIQUE", "CHECK", "ANY", "ALL", "SOME", "NOT", "AND", "OR", "WHEN", "THEN", "RETURNS", "RETURN", "TABLE", "IF", "WHILE", "ELSE", "USING", "WITH", "ON", "INTO", "FROM", "WHERE", "SELECT", "TOP"]);
const OBJECT_NAME = String.raw`(?:(?:\[[^\]]+\]|"[^"]+"|\`[^\`]+\`|[\w$]+)\.)*`;
/** What a DDL/DML head puts before the name of the table, view or type it creates or fills (`CREATE TABLE IF NOT EXISTS x (`). */
const TABLE_BEFORE = new RegExp(String.raw`(?<!%)\b(?:INTO|TABLE|REFERENCES|UPDATE|MERGE|VIEW|TYPE|ONLY|IF\s+(?:NOT\s+)?EXISTS)\s+${OBJECT_NAME}$`, "i");
/** `CREATE [UNIQUE] INDEX name ON x (cols)` and the access method that follows (`USING btree (col)`). */
const INDEX_TARGET = new RegExp(String.raw`^\s*CREATE\s+(?:UNIQUE\s+|CLUSTERED\s+|NONCLUSTERED\s+)?INDEX\b[^;]*\bON\s+(?:ONLY\s+)?${OBJECT_NAME}$`, "i");
/** A line that starts with `ON` or `USING`: its index head is on the line above. */
const ON_OR_USING = /^\s*(?:ON|USING)\s+(?:ONLY\s+)?$/i;
const INDEX_METHODS = new Set(["BTREE", "HASH", "GIST", "GIN", "BRIN", "SPGIST"]);

function isRoutineCall(call: CallInfo, lines: string[]): boolean {
  const upper = call.name.toUpperCase();
  if (NOT_CALLED.has(upper)) return false;
  if (typeof call.column !== "number") return true;
  const line = lines[call.line - 1] ?? "";
  let before = codeOf(line.slice(0, call.column));
  // A name on the line below its keyword (`INSERT INTO⏎  clubs (id)`) is read with that keyword.
  if ((!before.trim() || ON_OR_USING.test(before)) && call.line > 1) before = codeOf(lines[call.line - 2]!) + " " + before.trimStart();
  if (TABLE_BEFORE.test(before) || INDEX_TARGET.test(before)) return false;
  if (upper === "ENUM" && /\bAS\s+$/i.test(before)) return false;
  return !(INDEX_METHODS.has(upper) && /\bUSING\s+$/i.test(before));
}

// Suppress unused-import warnings for types we re-export indirectly.
export type _SqlTypes = ImportInfo | ExportInfo | CallInfo;
