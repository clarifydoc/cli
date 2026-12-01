/**
 * JCL source normalization: one logical statement per line, every statement on the line it starts, nothing else.
 *
 *  - A statement is `//NAME OP OPERANDS COMMENT`; columns 73–80 are dropped. The operands field ends at the first blank
 *    outside quotes, so what follows it is a comment.
 *  - An operands field that ends in a comma goes on in the next `//` line (its operands joined on); `//*` comment lines
 *    between them are skipped. Only the first line's text keeps its columns.
 *  - `//*` comments, `/*` delimiter lines, `IF` / `ELSE` / `ENDIF` and null statements are blank.
 *  - In-stream data (`DD *`, `DD DATA`) is never read as statements: it runs to `/*` (`DD *` also to the next `//`
 *    line; `DD DATA` only to `/*` or its `DLM=` delimiter). Under a `SYSTSIN` DD each `RUN PROGRAM(X)` command stays,
 *    as the synthetic statement `//  @RUN X` on its own line.
 *
 * Normalizing already-normalized text changes nothing, so a hook handed either form reads the same lines.
 */

/** One statement taken apart: the name, the operation and the operands field, with the offsets of the field. */
export interface JclStatement {
  name: string;
  op: string;
  /** The operands field: up to the first blank outside quotes. */
  operands: string;
  /** Index in the line where the operands field starts and ends. */
  start: number;
  end: number;
}

const isBlank = (c: string | undefined): boolean => c === " " || c === "\t";

/** The end of the field that starts at `from`: the first blank outside quotes (an unclosed quote runs to the line's end). */
function fieldEnd(text: string, from: number, inQuote = false): number {
  let quote = inQuote;
  let i = from;
  for (; i < text.length; i++) {
    const c = text[i]!;
    if (c === "'") quote = !quote;
    else if (!quote && isBlank(c)) break;
  }
  return i;
}

/** The statement a `//` line holds, or null for a line that is no statement (`//*` comment, `/*`, null statement, data). */
export function parseStatement(line: string): JclStatement | null {
  if (line[0] !== "/" || line[1] !== "/" || line[2] === "*") return null;
  let i = 2;
  while (i < line.length && !isBlank(line[i])) i++;
  const name = line.slice(2, i);
  while (isBlank(line[i])) i++;
  const opStart = i;
  while (i < line.length && !isBlank(line[i])) i++;
  const op = line.slice(opStart, i).toUpperCase();
  if (op === "") return null;
  while (isBlank(line[i])) i++;
  const end = fieldEnd(line, i);
  return { name: name.toUpperCase(), op, operands: line.slice(i, end), start: i, end };
}

/** The index where a continuation line's operands start: after the `//` and its blanks. */
function firstOperand(line: string): number {
  let i = 2;
  while (isBlank(line[i])) i++;
  return i;
}

function countQuotes(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i++) if (text[i] === "'") n++;
  return n;
}

const NOT_OPERANDS = new Set(["IF", "ELSE", "ENDIF"]);

/** `RUN PROGRAM(NAME)` (or `PROG(`) in a TSO command line: group 1 is the program. */
const RUN_PROGRAM = /\bRUN\s+PROG(?:RAM)?\s*\(\s*([A-Za-z0-9$#@]{1,8})\s*\)/i;

export function normalizeJcl(lines: readonly string[]): string[] {
  const out = lines.map(() => "");
  /** The in-stream data being skipped: the delimiter, whether `//` ends it, and whether the DD is the TSO input. */
  const state: { data: { delim: string; slashEnds: boolean; tso: boolean } | null; tsoAt: number; tsoParts: string[] } = { data: null, tsoAt: -1, tsoParts: [] };
  /** The statement a trailing comma continues: its line and the pieces so far. */
  let last = -1;
  let parts: string[] = [];
  let open = false;
  /** The joined statement ends inside a quoted operand, which goes on at column 16 of the next line. */
  let quoteOpen = false;
  const flushTso = (): void => {
    if (state.tsoParts.length === 0) return;
    const m = RUN_PROGRAM.exec(state.tsoParts.join(" "));
    if (m) out[state.tsoAt] = `//  @RUN ${m[1]!.toUpperCase()}`;
    state.tsoParts = [];
  };
  const flush = (): void => {
    if (last >= 0) {
      if (parts.length > 1) out[last] = parts.join("");
      // A finished `DD *` / `DD DATA` statement: the lines below it are data.
      const st = parseStatement(out[last]!);
      const m = st?.op === "DD" ? /^(\*|DATA)(?:,|$)/i.exec(st.operands) : null;
      if (st && m) {
        const dlm = /(?:^|,)DLM=(?:'([^']{2})'|([^,\s]{2}))/i.exec(st.operands);
        const slashEnds = m[1]!.toUpperCase() !== "DATA" && !dlm;
        state.data = { delim: dlm ? (dlm[1] ?? dlm[2]!) : "/*", slashEnds, tso: st.name === "SYSTSIN" || st.name.endsWith(".SYSTSIN") };
        // The data is gone from the output, so the statement says `DD *` (the next `//` line ends it): reading the
        // normalized text again must not swallow what follows the delimiter.
        if (!slashEnds || m[1] !== "*") out[last] = `${out[last]!.slice(0, st.start)}*`;
      }
    }
    parts = [];
    last = -1;
    open = false;
    quoteOpen = false;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.slice(0, 72);
    const data = state.data;
    if (data) {
      if (line.startsWith(data.delim) || (data.slashEnds && line.startsWith("//"))) {
        const wasDelimiter = line.startsWith(data.delim);
        state.data = null;
        flushTso();
        if (wasDelimiter) continue;
      } else {
        if (data.tso) {
          // A TSO command goes on in the next line after a trailing `-` or `+`: the pieces are read as one.
          const body = line.trimEnd();
          if (state.tsoParts.length === 0) state.tsoAt = i;
          const more = body.endsWith("-") || body.endsWith("+");
          state.tsoParts.push(more ? body.slice(0, -1) : body);
          if (!more) flushTso();
        }
        continue;
      }
    }
    if (line.startsWith("//*") || line.startsWith("/*")) continue;
    if (!line.startsWith("//")) continue;
    if (open && isBlank(line[2])) {
      // The continuation line: its operands field joins the statement; a name or comment here is no operand.
      const from = quoteOpen ? 15 : firstOperand(line);
      const end = fieldEnd(line, from, quoteOpen);
      const piece = line.slice(from, end);
      if (piece !== "" || quoteOpen) {
        parts.push(piece);
        if (quoteOpen && countQuotes(piece) % 2 === 1) quoteOpen = false;
        else if (!quoteOpen && countQuotes(piece) % 2 === 1) quoteOpen = true;
        open = quoteOpen || piece.endsWith(",");
        if (!open) flush();
        continue;
      }
    }
    flush();
    const st = parseStatement(line);
    if (!st || NOT_OPERANDS.has(st.op)) continue;
    const text = line.slice(0, st.end);
    out[i] = text;
    last = i;
    parts = [text];
    quoteOpen = countQuotes(st.operands) % 2 === 1;
    open = quoteOpen || st.operands.endsWith(",");
    if (!open) flush();
  }
  flush();
  return out;
}
