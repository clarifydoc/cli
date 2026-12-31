/**
 * Rewrites of a C source the reader tries when the file as written does not parse: text the grammar cannot read and
 * the analysis does not need, blanked with lines and columns kept.
 */
import { codeMask } from "../shared/code-mask.js";

const ASM = /\b(?:__asm__|__asm|_asm|asm)\b/g;
const ASM_QUALIFIER = /^\s*(?:volatile|__volatile__|__volatile|inline|__inline__|goto)\b/;

/**
 * GNU `asm` statements (`asm volatile("" ::: "memory");`, `__asm__ ("…" : "=a"(r) : "m"(*p));`) with their operands:
 * the template strings are often built from macros (`NGX_SMP_LOCK "cmpxchgl %3, %1;"`), which no grammar of C reads.
 * An assembler template calls nothing, so the statement becomes spaces and its `;` an empty statement.
 * Microsoft's forms take no parentheses: `_asm { … }`, and `_asm mov ax, goals` to the end of its line.
 */
export function blankAsm(text: string): string {
  if (!/\b(?:__asm__|__asm|_asm|asm)\b/.test(text)) return text;
  const mask = codeMask(text);
  const out = text.split("");
  let changed = false;
  for (const m of text.matchAll(ASM)) {
    const start = m.index!;
    if (!mask[start]) continue;
    let at = start + m[0].length;
    for (let q = ASM_QUALIFIER.exec(text.slice(at)); q; q = ASM_QUALIFIER.exec(text.slice(at))) at += q[0].length;
    while (at < text.length && /\s/.test(text[at]!)) at++;
    if (text[at] !== "(") {
      const to = m[0] === "asm" ? -1 : microsoftAsmEnd(text, start + m[0].length, at);
      for (let i = start; i < to; i++) if (text[i] !== "\n") out[i] = " ";
      changed ||= to > 0;
      continue;
    }
    // The balanced `)`, past strings and characters.
    let depth = 0;
    let end = -1;
    for (let i = at; i < text.length; i++) {
      const c = text[i]!;
      if (c === '"' || c === "'") {
        for (i++; i < text.length && text[i] !== c && text[i] !== "\n"; i += text[i] === "\\" ? 2 : 1);
      } else if (c === "(") depth++;
      else if (c === ")" && --depth === 0) {
        end = i;
        break;
      }
    }
    if (end < 0) continue;
    for (let i = start; i <= end; i++) if (text[i] !== "\n") out[i] = " ";
    changed = true;
  }
  return changed ? out.join("") : text;
}

/** Where Microsoft's assembler statement ends, whose text begins at `at`: past its `}`, or at its line's end. -1: none. */
function microsoftAsmEnd(text: string, afterWord: number, at: number): number {
  if (text[at] === "{") return text.indexOf("}", at) + 1 || -1;
  if (at >= text.length || !/\w/.test(text[at]!) || text.slice(afterWord, at).includes("\n")) return -1;
  const end = text.indexOf("\n", at);
  // A line in a block written on one line (`{ _asm cli }`) leaves the block its brace.
  const line = text.slice(at, end < 0 ? text.length : end);
  const brace = line.search(/[;}]/);
  return at + (brace < 0 || line[brace] === ";" ? line.length : brace);
}

/** What a 16-bit compiler's headers define away on any other machine: pointer sizes and calling conventions. */
const MODEL_WORD =
  /\b(?:_{0,2}(?:far|near|huge|pascal|cdecl|fastcall|loadds|saveregs|export|interrupt)|_?(?:FAR|NEAR|HUGE|LOADDS|CDECL)_?|PASCAL)\b/g;
/** What follows such a word where it qualifies a type or a name, and never where it is a variable or a call. */
const QUALIFIED = /[*\w]/;

/**
 * The words that size a pointer or name a calling convention (`CLUB FAR *club`, `int far PASCAL kick(…)`), blanked
 * where a `*`, a name or another such word follows. `near` and `far` as variables (`float near = 1`) stay.
 */
export function blankMemoryModel(text: string): string {
  let mask: ReturnType<typeof codeMask> | undefined;
  return text.replace(MODEL_WORD, (word: string, at: number) => {
    let next = at + word.length;
    while (next < text.length && /\s/.test(text[next]!)) next++;
    if (next >= text.length || !QUALIFIED.test(text[next]!)) return word;
    mask ??= codeMask(text);
    return mask[at] ? " ".repeat(word.length) : word;
  });
}

/**
 * `CONST` and `REGISTER`, which the Windows headers define as the keywords, spelled as them where a name follows:
 * read as a type's name, `CONST CLUB *club` declares no parameter.
 */
export function keywordMacros(text: string): string {
  let mask: ReturnType<typeof codeMask> | undefined;
  return text.replace(/\b(?:CONST|REGISTER)\b(?=\s+[A-Za-z_])/g, (word: string, at: number) => {
    mask ??= codeMask(text);
    return mask[at] ? word.toLowerCase() : word;
  });
}

/** An escape C has: the simple ones, octal, `\x` and `\u` with their digits, and a line's continuation. */
const STANDARD_ESCAPE = /^\\(?:['"?abfnrtv\\0-7\s]|x[\da-fA-F]|u[\da-fA-F]{4}|U[\da-fA-F]{8})/;

/**
 * Escapes no standard has (`'\/'`, `"\T"`), which every compiler reads as the character itself: the backslash becomes
 * a space. Outside a string a backslash only continues a line.
 */
export function plainEscapes(text: string): string {
  return text.replace(/\\[\s\S]/g, (escape, at: number) => (STANDARD_ESCAPE.test(text.slice(at, at + 10)) ? escape : ` ${escape[1]!}`));
}
