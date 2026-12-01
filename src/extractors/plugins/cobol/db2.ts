import type { ClassInfo, DataSourceInfo } from "../../../types/analysis.js";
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
  /** The statement's text between `EXEC SQL` and `END-EXEC`, literals blanked, lines joined by a space. */
  text: string;
  /** The line of `EXEC SQL` (1-based) and of the line `END-EXEC` ends on. */
  line: number;
  endLine: number;
  /** The statement's own lines, literal-blanked, for the column list of a table declaration. */
  parts: string[];
}

const EXEC_SQL = /\bEXEC\s+SQL\b/i;
const END_EXEC = /\bEND-EXEC\b/i;
const LITERAL = /'(?:[^']|'')*'/g;

/** Every `EXEC SQL … END-EXEC` block of the file, in order; one that never ends runs to the file's end. Linear. */
function sqlBlocks(lines: readonly string[]): SqlBlock[] {
  const blocks: SqlBlock[] = [];
  let cur: SqlBlock | null = null;
  const finish = (endLine: number): void => {
    if (!cur) return;
    cur.endLine = endLine;
    cur.text = cur.parts.join(" ").replace(/[ \t]+/g, " ").trim();
    blocks.push(cur);
    cur = null;
  };
  for (let i = 0; i < lines.length; i++) {
    let text = lines[i]!;
    // A block that never ended (a closing keyword past column 72) ends where the next `EXEC SQL` opens.
    const open = EXEC_SQL.exec(text);
    if (cur && open) finish(i);
    if (!cur) {
      if (!open) continue;
      cur = { text: "", line: i + 1, endLine: i + 1, parts: [] };
      text = text.slice(open.index + open[0].length);
    }
    text = text.replace(LITERAL, "''");
    const end = END_EXEC.exec(text);
    cur.parts.push(end ? text.slice(0, end.index) : text);
    if (end) finish(i + 1);
  }
  finish(lines.length);
  return blocks;
}

/** DB2's own catalogue and the dummy table: no table of the schema. */
const CATALOGUE = /^(?:SYSIBM|SYSIBMADM|SYSCAT|SYSSTAT|SYSPROC|SYSFUN)\./i;

/** The statement a block runs: a cursor's `SELECT`, or the DML itself; null for every other statement. */
function dmlOf(text: string): string | null {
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
    const dml = dmlOf(block.text);
    if (!dml) continue;
    for (const hit of statementAccesses(dml)) {
      if (hit.routine || CATALOGUE.test(hit.table)) continue;
      rows.push(sqlAccessRow(hit, hit.verb, block.line));
    }
  }
  return rows;
}

const DECLARE_TABLE = /^DECLARE\s+((?:"[^"]+"|[A-Za-z0-9_$#@-]+)(?:\.(?:"[^"]+"|[A-Za-z0-9_$#@-]+))*)\s+TABLE\s*\(/i;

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
    const columns = block.text.slice(open + 1, close);
    const synthetic = [`CREATE TABLE ${head[1]!.replace(/"/g, "")} (`, columns, ");"];
    const read = extractSqlClasses(synthetic, []).find((c) => c.decorators.includes("table"));
    if (!read) continue;
    tables.push({ ...read, line: block.line, endLine: block.endLine });
  }
  return tables;
}
