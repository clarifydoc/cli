/**
 * The assembler text as the reader takes it: the same lines, with what is no code of the file blanked — `;` comments,
 * `COMMENT ~ … ~` blocks, macro bodies and the arms of `IF 0`. Nothing moves to another line.
 */

/** A name the assemblers accept (`_kickOff`, `@@next`, `$start`, `?club`). */
export const NAME = "[A-Za-z_$@?][A-Za-z0-9_$@?]*";

/** `line` up to its `;` comment. A quote no later quote of its kind closes on the line opens no string (`Don't ; go`). */
export function withoutComment(line: string): string {
  const first = line.indexOf(";");
  if (first < 0) return line;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (c === ";") return line.slice(0, i);
    if (c === "'" || c === '"') {
      const close = line.indexOf(c, i + 1);
      if (close > 0) i = close;
    }
  }
  return line;
}

const COMMENT_BLOCK = /^[ \t]*comment[ \t]+(\S)/i;
/** `kickMacro MACRO club, league` and NASM's `%macro kick 2`. */
const MACRO_OPEN = new RegExp(`^[ \\t]*(?:${NAME}[ \\t]+macro\\b|%i?macro\\b)`, "i");
/** The other blocks `ENDM` ends. */
const REPEAT_OPEN = /^[ \t]*(?:rept|irpc?|repeat|while|forc?)\b/i;
const MACRO_END = /^[ \t]*(?:endm|%endm(?:acro)?)\b/i;

const CONDITIONAL_OPEN = /^[ \t]*%?if[a-z0-9]*\b/i;
const CONDITIONAL_FALSE = /^[ \t]*%?if[ \t]+0[ \t]*$/i;
const CONDITIONAL_ELSE = /^[ \t]*%?else\b/i;
const CONDITIONAL_ELSEIF = /^[ \t]*%?el(?:se)?if[a-z0-9]*\b/i;
const CONDITIONAL_END = /^[ \t]*%?endif\b/i;

/** Blanks comments, macro bodies and dead conditional arms, line by line. */
export function codeLines(lines: readonly string[]): string[] {
  const out: string[] = new Array(lines.length);
  /** The delimiter that ends the `COMMENT` block being read. */
  let commentEnd: string | null = null;
  /** `ENDM`s still owed before the macro being read ends; 0 outside macros. */
  let macroDepth = 0;
  /** Per open conditional whether its present arm is dead (`IF 0`). */
  const arms: boolean[] = [];
  let dead = 0;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    out[i] = "";
    if (commentEnd !== null) {
      if (raw.includes(commentEnd)) commentEnd = null;
      continue;
    }
    const block = COMMENT_BLOCK.exec(raw);
    if (block) {
      if (!raw.includes(block[1]!, block[0].length)) commentEnd = block[1]!;
      continue;
    }
    const line = withoutComment(raw);
    if (macroDepth > 0) {
      if (MACRO_END.test(line)) macroDepth--;
      else if (MACRO_OPEN.test(line) || REPEAT_OPEN.test(line)) macroDepth++;
      continue;
    }
    if (MACRO_OPEN.test(line)) {
      macroDepth = 1;
      continue;
    }
    if (CONDITIONAL_END.test(line)) {
      if (arms.pop()) dead--;
      continue;
    }
    if (CONDITIONAL_ELSEIF.test(line) || CONDITIONAL_ELSE.test(line)) {
      if (arms.length > 0 && arms[arms.length - 1]) {
        arms[arms.length - 1] = false;
        dead--;
      }
      continue;
    }
    if (CONDITIONAL_OPEN.test(line)) {
      const never = CONDITIONAL_FALSE.test(line);
      arms.push(never);
      if (never) dead++;
      continue;
    }
    if (dead === 0) out[i] = line.trimEnd();
  }
  return out;
}
