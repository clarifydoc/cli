import type { FunctionInfo } from "../../../types/analysis.js";
import { BodyText, EffectsCollector, addRegexReads, statedTypeNames, type Effects } from "../shared/member-effects-kit.js";

const SET = String.raw`\s*<-\s*`;
const THIS_RE = new RegExp(String.raw`(?<![\w.])(?:this|me)\.([A-Za-z_]\w*)${SET}`, "gi");
const THIS_FIELD_RE = new RegExp(String.raw`(?<![\w.])(?:this|me)\.([A-Za-z_]\w*)\.([A-Za-z_]\w*)${SET}`, "gi");
const NAMED_RE = new RegExp(String.raw`(?<![\w.])([A-Za-z_]\w*)\.([A-Za-z_]\w*)${SET}`, "gi");
/**
 * `raise (ClubClosed …)` / `raise ClubClosed` / `raise (League.ClubClosed …)` — the type as written. The last name is
 * capitalised, as F# exception and class names are: `raise ex` re-raises a value and names no type.
 */
const RAISE_RE = /\braise\s+\(?\s*((?:[A-Za-z_]\w*\.)*[A-Z]\w*)(?![\w.])/g;

/**
 * What an F# method assigns (`FunctionInfo.fieldWrites`) and throws (`throws`): `this.Name <- n`,
 * `this.Stats.Goals <- 0` → `this.Stats`, a typed name's field, and `raise (T …)`. A primary constructor
 * states no writes. Reads are `this.x` / typed `.x` that are no `<-` targets.
 */
export function fsharpMemberEffects(lines: readonly string[], fn: FunctionInfo, isConstructor: boolean): Effects | null {
  const out = new EffectsCollector();
  const typed = statedTypeNames(fn);
  const body = new BodyText(lines, fn, ["//"]);
  for (let ln = fn.line; ln <= body.last; ln++) {
    const raw = body.raw(ln);
    if (!/<-|\braise\b|\./i.test(raw)) continue;
    const code = body.code(ln);
    if (code.includes(".")) addRegexReads(out, code.replace(/\bme\b/gi, "this"), ln, typed, { assign: "<-" });
    if (/\braise\b/.test(code)) for (const m of code.matchAll(RAISE_RE)) out.addThrow(m[1]!, ln);
    if (isConstructor || !code.includes("<-")) continue;
    for (const m of code.matchAll(THIS_RE)) out.addWrite("this", m[1]!, ln);
    for (const m of code.matchAll(THIS_FIELD_RE)) out.addWrite(`this.${m[1]}`, m[2]!, ln);
    for (const m of code.matchAll(NAMED_RE)) if (typed.has(m[1]!) && !/^(?:this|me)$/i.test(m[1]!)) out.addWrite(m[1]!, m[2]!, ln);
  }
  return out.result();
}
