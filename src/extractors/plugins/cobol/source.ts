/**
 * COBOL source normalization: the program text as the compiler reads it, with every line keeping its number and its
 * columns, so the reader never sees a sequence number, a comment or half a literal.
 *
 *  - Fixed form (the default): columns 1–6 are the sequence area (dropped), column 7 the indicator (`*` and `/`
 *    start a comment line, `D` a debugging line — read as a comment —, `-` continues the previous line), columns
 *    8–72 hold the code, 73–80 are the identification area (dropped). The kept text stays at its original column
 *    (seven spaces stand for columns 1–7), so area A (columns 8–11) is still the first four columns of the text.
 *  - Free form (`>>SOURCE FORMAT FREE`, or a letter in the columns fixed form keeps for sequence numbers): no
 *    columns; a `*>` comment runs to the end of the line wherever it starts.
 *
 * A continuation line is joined onto the statement line it continues and left empty. A `*>` inline comment is cut
 * in both forms, quotes respected. A compiler directive line (`>>…`, `$SET`, `CBL`/`PROCESS` cards) is blanked.
 * `PROGRAM-ID.` alone on its line takes the name from the line below, so the program id is one line.
 *
 * Normalizing already-normalized text changes nothing, so a hook handed either form reads the same lines.
 */

const FREE_DIRECTIVE = /^\s*>>\s*SOURCE\s+(?:FORMAT\s+)?(?:IS\s+)?FREE\b/i;
const DIRECTIVE = /^\s*(?:>>|\$SET\b|CBL\s|PROCESS\s)/i;

/**
 * Free form when a directive says so, or a statement line carries a letter in the sequence area (columns 1–6) —
 * where fixed form holds digits or blanks — and is no comment or continuation line.
 */
export function isFreeForm(lines: readonly string[]): boolean {
  for (const line of lines) {
    if (FREE_DIRECTIVE.test(line)) return true;
  }
  for (const line of lines) {
    if (line.length < 7) continue;
    const indicator = line[6]!;
    if (indicator === "*" || indicator === "/" || indicator === "-" || indicator === "D" || indicator === "d") continue;
    if (/[A-Za-z]/.test(line.slice(0, 6)) && !/^\s*\*>/.test(line) && !DIRECTIVE.test(line)) return true;
  }
  return false;
}

/** The line without its `*>` comment (a `*>` inside a literal is text). */
function stripInlineComment(text: string): string {
  let quote = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote) {
      if (c === quote) quote = "";
      continue;
    }
    if (c === "'" || c === '"') quote = c;
    else if (c === "*" && text[i + 1] === ">") return text.slice(0, i);
  }
  return text;
}

/** Whether a (trimmed-right) code line ends inside a quoted literal, which a continuation line then finishes. */
function endsInsideLiteral(text: string): boolean {
  let quote = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote) {
      if (c === quote) {
        if (text[i + 1] === quote) i++;
        else quote = "";
      }
    } else if (c === "'" || c === '"') quote = c;
  }
  return quote !== "";
}

export function normalizeCobol(lines: readonly string[], free: boolean = isFreeForm(lines)): string[] {
  const out = lines.map(() => "");
  /** Index of the last statement line, which a continuation joins onto, or -1. */
  let last = -1;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    if (raw.trim() === "") continue;
    let text: string;
    let continuation = false;
    if (free) {
      text = raw;
    } else {
      if (raw.length < 7) {
        // Shorter than the indicator column: only a free-written stub of a few characters reaches here.
        text = raw.length > 0 && raw.slice(0, 6).trim() === "" ? "" : raw.slice(6);
        if (text.trim() === "") continue;
        out[i] = " ".repeat(7) + text.trimEnd();
        last = i;
        continue;
      }
      const indicator = raw[6]!;
      if (indicator === "*" || indicator === "/" || indicator === "D" || indicator === "d") continue;
      continuation = indicator === "-";
      text = raw.slice(7, 72);
    }
    if (DIRECTIVE.test(raw)) continue;
    text = stripInlineComment(text);
    if (text.trim() === "") continue;
    if (continuation && last >= 0) {
      const body = text.trim();
      const joined = out[last]!;
      // A literal that ran to column 72 goes on after the continuation line's opening quote.
      out[last] = endsInsideLiteral(joined) && /^['"]/.test(body) ? joined + body.slice(1) : `${joined} ${body}`;
      continue;
    }
    out[i] = free ? text.trimEnd() : " ".repeat(7) + text.trimEnd();
    last = i;
  }
  // `PROGRAM-ID.` alone on its line: the name is on the next line with text.
  for (let i = 0; i < out.length; i++) {
    if (!/^\s*PROGRAM-ID\s*\.\s*$/i.test(out[i]!)) continue;
    let j = i + 1;
    while (j < out.length && out[j]!.trim() === "") j++;
    if (j >= out.length) break;
    out[i] = `${out[i]!.trimEnd()} ${out[j]!.trim()}`;
    out[j] = "";
  }
  return out;
}
