import type { FunctionInfo } from "../../../types/analysis.js";
import { BodyText, EffectsCollector, addRegexReads, statedTypeNames, type Effects } from "../shared/member-effects-kit.js";

const ASSIGN = String.raw`\s*:=`;
const SELF_RE = new RegExp(String.raw`(?<![\w.])Self\.([A-Za-z_]\w*)${ASSIGN}`, "gi");
const SELF_FIELD_RE = new RegExp(String.raw`(?<![\w.])Self\.([A-Za-z_]\w*)\.([A-Za-z_]\w*)${ASSIGN}`, "gi");
const NAMED_RE = new RegExp(String.raw`(?<![\w.])([A-Za-z_]\w*)\.([A-Za-z_]\w*)${ASSIGN}`, "gi");
const BARE_RE = new RegExp(String.raw`(?:^|[;])\s*([A-Za-z_]\w*)${ASSIGN}`, "gi");
/** `raise EClub.Create(…)` / `raise Exception.CreateFmt(…)` — the exception class as written. */
const RAISE_RE = /\braise\s+([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\s*\./gi;

/**
 * What a Pascal method assigns (`FunctionInfo.fieldWrites`) and raises (`throws`): `Self.Name := n`,
 * `Self.Stats.Goals := 0` → `this.Stats`, a typed name's field, and — in a method — a bare field the body
 * does not shadow. Raises are the class after `raise` before `.Create`. A constructor states no writes. A read
 * (`fieldReads`) is `Self.x`, `Self.a.x` or a typed name's `x` that is no `:=` target (`=` compares in Pascal, a read).
 */
export function pascalMemberEffects(lines: readonly string[], fn: FunctionInfo, fields: ReadonlySet<string> | null, isConstructor: boolean): Effects | null {
  const out = new EffectsCollector();
  const typed = statedTypeNames(fn);
  const body = new BodyText(lines, fn, ["//", "{", "(*"]);
  for (let ln = fn.line; ln <= body.last; ln++) {
    const raw = body.raw(ln);
    if (!/:=|\braise\b|\./i.test(raw)) continue;
    const code = body.code(ln);
    if (code.includes(".")) addRegexReads(out, code.replace(/\bSelf\b/gi, "this"), ln, typed, { assign: ":=" });
    if (/\braise\b/i.test(code)) for (const m of code.matchAll(RAISE_RE)) out.addThrow(m[1]!, ln);
    if (isConstructor || !code.includes(":=")) continue;
    for (const m of code.matchAll(SELF_RE)) out.addWrite("this", m[1]!, ln);
    for (const m of code.matchAll(SELF_FIELD_RE)) out.addWrite(`this.${m[1]}`, m[2]!, ln);
    for (const m of code.matchAll(NAMED_RE)) if (/^[a-z]/.test(m[1]!) && typed.has(m[1]!)) out.addWrite(m[1]!, m[2]!, ln);
    if (fields) for (const m of code.matchAll(BARE_RE)) if (fields.has(m[1]!) && !typed.has(m[1]!)) out.addWrite("", m[1]!, ln);
  }
  return out.result();
}
