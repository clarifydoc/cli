import type { ClassInfo, DataSourceInfo } from "../../../types/analysis.js";
import { splitTopLevelCommas } from "../shared/text-scan.js";
import { sqlAccessRow, statementAccesses } from "../shared/sql-string-sources.js";
import { extractSqlClasses } from "../sql/index.js";

/**
 * Embedded DB2 SQL of one normalized COBOL file (`source.ts`): the tables a DCLGEN member declares and the tables its
 * programs read and write.
 *
 *  - `EXEC SQL DECLARE schema.table TABLE ( column type, … ) END-EXEC` states a table: an entity named as written,
 *    its columns read by the SQL plugin's own `CREATE TABLE` reader (a synthetic `CREATE TABLE` is handed to it).
 *  - `SELECT`, `INSERT`, `UPDATE`, `DELETE`, `MERGE`, `WITH` and a cursor's `DECLARE c CURSOR FOR SELECT …` are data
 *    access, read by the shared statement reader the other plugins' raw SQL uses. A joined table is a read too.
 *  - Nothing else states a table: `INCLUDE`, `WHENEVER`, `COMMIT`, `OPEN` / `FETCH` / `CLOSE` (the cursor was declared
 *    elsewhere), a `DECLARE … CURSOR` of a prepared statement, `DECLARE … TABLE` (the entity above). A quoted literal
 *    is blanked first, so a table named in a string is none; the catalogue (`SYSIBM.SYSDUMMY1`) is no table.
 */

interface SqlBlock {
  /** The statement's text between `EXEC SQL` and `END-EXEC`: literals blanked (`''`), comments dropped, lines joined by a space. */
  text: string;
  /** The line of `EXEC SQL` (1-based) and of the line `END-EXEC` ends on. */
  line: number;
  endLine: number;
}

const EXEC_SQL = /\bEXEC\s+SQL\b/gi;
const WORD = /[A-Za-z0-9_$#@-]/;
/** `END-EXEC` at the start of the text, ending as a word of the SQL. */
const END_EXEC = new RegExp(`^END-EXEC(?!${WORD.source})`, "i");

/**
 * Every `EXEC SQL … END-EXEC` block of the file, in order, several to a line when they are written so; one that never
 * ends runs to the next `EXEC SQL`, or the file's end. One left-to-right pass: inside a block a quoted literal is
 * blanked, a `--` line comment and a slash-star block comment (which may span lines) are dropped, and `END-EXEC` ends it only as a word of the SQL.
 */
function sqlBlocks(lines: readonly string[]): SqlBlock[] {
  const known = memo.get(lines);
  if (known) return known;
  const blocks = lines.some((l) => EXEC_SQL_TEST.test(l)) ? readBlocks(lines) : [];
  memo.set(lines, blocks);
  return blocks;
}

const memo = new WeakMap<readonly string[], SqlBlock[]>();
const EXEC_SQL_TEST = new RegExp(EXEC_SQL.source, "i");

function readBlocks(lines: readonly string[]): SqlBlock[] {
  const blocks: SqlBlock[] = [];
  let cur: { line: number; parts: string[] } | null = null;
  let inComment = false;
  const finish = (endLine: number): void => {
    if (!cur) return;
    blocks.push({ text: cur.parts.join(" ").replace(/[ \t]+/g, " ").trim(), line: cur.line, endLine });
    cur = null;
    inComment = false;
  };
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i]!;
    const n = text.length;
    let pos = 0;
    while (pos < n || (cur && pos === 0)) {
      if (!cur) {
        EXEC_SQL.lastIndex = pos;
        const open = EXEC_SQL.exec(text);
        if (!open) break;
        cur = { line: i + 1, parts: [] };
        pos = open.index + open[0].length;
      } else if (pos === 0) {
        // A block that never ended (a closing keyword past column 72) ends where the next `EXEC SQL` opens.
        EXEC_SQL.lastIndex = 0;
        const open = EXEC_SQL.exec(text);
        const endAt = text.search(/\bEND-EXEC\b/i);
        if (open && !inComment && (endAt < 0 || endAt > open.index)) {
          finish(i);
          continue;
        }
      }
      let out = "";
      let ended = false;
      /** Where the plain text not yet appended to `out` starts: an unchanged run goes in as one slice. */
      let run = pos;
      const takeRun = (to: number): void => {
        if (to > run) out += text.slice(run, to);
      };
      while (pos < n) {
        const ch = text[pos]!;
        if (inComment) {
          const close = text.indexOf("*/", pos);
          if (close < 0) { pos = n; run = n; break; }
          inComment = false;
          pos = close + 2;
          out += " ";
          run = pos;
        } else if (ch === "'") {
          takeRun(pos);
          let j = pos + 1;
          while (j < n) {
            if (text[j] === "'") {
              if (text[j + 1] === "'") { j += 2; continue; }
              j++;
              break;
            }
            j++;
          }
          out += "''";
          pos = run = j;
        } else if (ch === "-" && text[pos + 1] === "-") {
          takeRun(pos);
          pos = run = n;
        } else if (ch === "/" && text[pos + 1] === "*") {
          takeRun(pos);
          inComment = true;
          pos += 2;
          run = pos;
        } else if ((ch === "E" || ch === "e") && !WORD.test(text[pos - 1] ?? " ") && END_EXEC.test(text.slice(pos, pos + 9 + 1))) {
          takeRun(pos);
          pos += 8;
          run = pos;
          ended = true;
          break;
        } else {
          pos++;
        }
      }
      takeRun(pos);
      cur.parts.push(out);
      if (ended) finish(i + 1);
      else break;
    }
  }
  finish(lines.length);
  return blocks;
}

/** DB2's own catalogue and the dummy table: no table of the schema. */
const CATALOGUE = /^(?:SYSIBM|SYSIBMADM|SYSCAT|SYSSTAT|SYSPROC|SYSFUN)\./i;

/** `FROM NEW TABLE (INSERT …)`: DB2's data-change table expression, read as the statement it wraps. */
const DATA_CHANGE_TABLE = /\b(?:NEW|OLD|FINAL)\s+TABLE\s*\(/gi;

/** The statements a block runs: a cursor's `SELECT`, the DML itself, a temporary table's defining `SELECT`, the DML inside a data-change table. */
function dmlsOf(text: string): string[] {
  const out: string[] = [];
  const main = statementOf(text);
  if (main) {
    out.push(main.replace(DATA_CHANGE_TABLE, "("));
    for (const m of main.matchAll(DATA_CHANGE_TABLE)) out.push(main.slice(m.index + m[0].length));
  }
  return out;
}

/** The statement a block runs: a cursor's `SELECT`, or the DML itself; null for every other statement. */
function statementOf(text: string): string | null {
  if (/^DECLARE\s+GLOBAL\s+TEMPORARY\s+TABLE\b/i.test(text)) {
    const as = /\bAS\s*\(\s*(?=(?:SELECT|WITH)\b)/i.exec(text);
    return as ? text.slice(as.index + as[0].length) : null;
  }
  if (/^DECLARE\b/i.test(text)) {
    const cursor = /\bCURSOR\b/i.exec(text);
    if (!cursor) return null;
    const rest = text.slice(cursor.index + cursor[0].length);
    const forAt = /\bFOR\b/i.exec(rest);
    if (!forAt) return null;
    const body = rest.slice(forAt.index + forAt[0].length).trim();
    return /^(?:SELECT|WITH)\b/i.test(body) ? body : null;
  }
  return /^(?:SELECT|WITH|INSERT|UPDATE|DELETE|MERGE)\b/i.test(text) ? text : null;
}

/** The `database` rows of the file's embedded statements (`extractDataSources`). */
export function cobolDataSources(lines: readonly string[]): DataSourceInfo[] {
  const rows: DataSourceInfo[] = [];
  for (const block of sqlBlocks(lines)) {
    for (const dml of dmlsOf(block.text)) {
      for (const hit of statementAccesses(dml)) {
        if (hit.routine || CATALOGUE.test(hit.table)) continue;
        rows.push(sqlAccessRow(hit, hit.verb, block.line));
      }
    }
  }
  return rows;
}

const NAME_PART = `(?:"[^"]+"|${WORD.source}+)`;
const DECLARE_TABLE = new RegExp(`^DECLARE\\s+(${NAME_PART}(?:\\.${NAME_PART})*)\\s+TABLE\\s*\\(`, "i");

/** The tables the file declares (`extractClasses`): one `table` class per `DECLARE … TABLE ( … )`. */
export function cobolTables(lines: readonly string[]): ClassInfo[] {
  const tables: ClassInfo[] = [];
  for (const block of sqlBlocks(lines)) {
    const head = DECLARE_TABLE.exec(block.text);
    if (!head) continue;
    const open = block.text.indexOf("(", head.index + head[0].length - 1);
    const close = block.text.lastIndexOf(")");
    if (open < 0 || close < open) continue;
    // The column list as the SQL plugin reads a `CREATE TABLE`: one column per line, the parenthesis closing last.
    const columns = splitTopLevelCommas(block.text.slice(open + 1, close)).map((c) => c.trim()).filter(Boolean);
    const synthetic = [`CREATE TABLE ${head[1]!.replace(/"/g, "")} (`, ...columns.map((c, k) => (k < columns.length - 1 ? `${c},` : c)), ");"];
    const read = extractSqlClasses(synthetic, []).find((c) => c.decorators.includes("table"));
    if (!read) continue;
    tables.push({ ...read, line: block.line, endLine: block.endLine });
  }
  return tables;
}
