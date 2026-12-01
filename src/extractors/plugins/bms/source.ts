/**
 * BMS source normalization: the macro statements as the assembler reads them, every line keeping its number.
 *
 * An assembler line holds the statement in columns 1–71; a non-blank in column 72 continues the statement on the next
 * line, whose text starts in column 16; columns 73–80 are a sequence field. A `*` in column 1 is a comment line (a
 * `.*` too). A continued statement is joined onto its first line and the continuation lines are left empty. Remarks
 * after the operand field stay (the reader stops at the first blank outside a quote). A literal that is open at column
 * 71 continues exactly at column 16 of the next line; otherwise the join drops the blanks around the seam.
 */

/** The last column of the statement text; column 72 is the continuation indicator. */
const TEXT_END = 71;
/** The first column (0-based) of a continuation line's text. */
const CONTINUATION_START = 15;

/** Whether `text` ends inside a quoted literal (a doubled quote closes and reopens it). */
function endsInQuote(text: string): boolean {
  let open = false;
  for (let i = 0; i < text.length; i++) if (text[i] === "'") open = !open;
  return open;
}

export function normalizeBms(lines: readonly string[]): string[] {
  const out = lines.map(() => "");
  let first = -1;
  let acc = "";
  let continued = false;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    const text = raw.slice(0, TEXT_END);
    const more = raw.length > TEXT_END && raw[TEXT_END] !== " ";
    if (continued) {
      // A comment line cannot sit inside a continued statement; it ends the join.
      const body = text.slice(CONTINUATION_START);
      acc = endsInQuote(acc) ? acc + body : acc.trimEnd() + body.trimStart();
      if (!more) { out[first] = acc.trimEnd(); continued = false; }
      continue;
    }
    if (raw.trim() === "" || raw[0] === "*" || raw.startsWith(".*")) continue;
    first = i;
    acc = text;
    if (more) continued = true;
    else out[i] = text.trimEnd();
  }
  if (continued) out[first] = acc.trimEnd();
  return out;
}
