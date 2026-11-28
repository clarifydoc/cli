import type { FunctionInfo } from "../../../types/analysis.js";
import { BodyText, EffectsCollector, addRegexReads, statedTypeNames, type Effects } from "../shared/member-effects-kit.js";

const ASSIGN = String.raw`[ \t]*=(?![=>])`;
/**
 * Where an assignment statement starts: the line's start, after a `:` statement separator, or after a single-line
 * `If … Then` / `Else`. Anywhere else `=` compares (`If Me.Count = 0 Then`), so only there is the left side a target.
 */
const START = String.raw`(?:^|:|\bThen\b|\bElse\b)[ \t]*`;
const ME_RE = new RegExp(String.raw`${START}Me\.([A-Za-z_]\w*)${ASSIGN}`, "gi");
const ME_FIELD_RE = new RegExp(String.raw`${START}Me\.([A-Za-z_]\w*)\.([A-Za-z_]\w*)${ASSIGN}`, "gi");
const NAMED_RE = new RegExp(String.raw`${START}([A-Za-z_]\w*)\.([A-Za-z_]\w*)${ASSIGN}`, "gi");
const BARE_RE = new RegExp(String.raw`${START}([A-Za-z_]\w*)${ASSIGN}`, "gi");

/** The receiver starting at `start` begins a statement (see `START`): an `=` after its member assigns, never compares. */
const startsStatement = (code: string, start: number): boolean => {
  let i = start;
  while (i > 0 && (code[i - 1] === " " || code[i - 1] === "\t")) i--;
  if (i === 0 || code[i - 1] === ":") return true;
  const word = /(?:^|[^\w])(\w+)$/.exec(code.slice(Math.max(0, i - 5), i))?.[1]?.toLowerCase();
  return word === "then" || word === "else";
};
/** `Throw New ClubClosed(…)` / `Throw New League.ClubClosed(…)`. */
const THROW_RE = /\bThrow\s+New\s+([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\s*\(/gi;

/**
 * What a VB method assigns (`FunctionInfo.fieldWrites`), reads (`fieldReads`) and throws (`throws`): `Me.Name = n`,
 * `Me.Stats.Goals = 0` → `this.Stats`, a typed name's field, and — in a method — a bare property, each only where the
 * statement starts (an `=` inside an expression compares, and is a read). Throws are `Throw New T(…)`. A constructor
 * (`Sub New`) states no writes.
 */
export function vbMemberEffects(lines: readonly string[], fn: FunctionInfo, fields: ReadonlySet<string> | null, isConstructor: boolean): Effects | null {
  const out = new EffectsCollector();
  const typed = statedTypeNames(fn);
  const body = new BodyText(lines, fn, ["'"]);
  for (let ln = fn.line; ln <= body.last; ln++) {
    const raw = body.raw(ln);
    if (!/=|\bThrow\b|\./i.test(raw)) continue;
    const code = body.code(ln);
    if (code.includes(".")) addRegexReads(out, code.replace(/\bMe\b/gi, "this"), ln, typed, { assign: "=(?![=>])", targetAt: startsStatement });
    if (/\bThrow\b/i.test(code)) for (const m of code.matchAll(THROW_RE)) out.addThrow(m[1]!, ln);
    if (isConstructor || !code.includes("=")) continue;
    for (const m of code.matchAll(ME_RE)) out.addWrite("this", m[1]!, ln);
    for (const m of code.matchAll(ME_FIELD_RE)) out.addWrite(`this.${m[1]}`, m[2]!, ln);
    for (const m of code.matchAll(NAMED_RE)) if (typed.has(m[1]!) && m[1]!.toLowerCase() !== "me") out.addWrite(m[1]!, m[2]!, ln);
    if (fields) for (const m of code.matchAll(BARE_RE)) if (fields.has(m[1]!) && !typed.has(m[1]!)) out.addWrite("", m[1]!, ln);
  }
  return out.result();
}
