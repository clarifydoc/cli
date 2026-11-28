import type { ClassInfo, FunctionInfo } from "../../../types/analysis.js";
import { publicProperty } from "../shared/member-names.js";
import { BodyText, EffectsCollector, addRegexReads, statedTypeNames, applyEffects, type Effects } from "../shared/member-effects-kit.js";

const ASSIGN = String.raw`\s*=(?!=)`;
const SELF_RE = new RegExp(String.raw`(?<![\w.])self\.([A-Za-z_]\w*)${ASSIGN}`, "g");
const SELF_FIELD_RE = new RegExp(String.raw`(?<![\w.])self\.([A-Za-z_]\w*)\.([A-Za-z_]\w*)${ASSIGN}`, "g");
const NAMED_RE = new RegExp(String.raw`(?<![\w.])([A-Za-z_]\w*)\.([A-Za-z_]\w*)${ASSIGN}`, "g");

/**
 * What a Lua method assigns (`FunctionInfo.fieldWrites`) and reads (`fieldReads`): `self.x = n`,
 * `self.stats.goals = 0` → `this.stats`, and a typed local's field. Constructor `self.x =` writes are
 * `init` declarations so core can join later method writes/reads. `error`/`assert` state no thrown type.
 */
export function luaMemberEffects(lines: readonly string[], fn: FunctionInfo, isConstructor: boolean): Effects | null {
  const out = new EffectsCollector();
  const typed = statedTypeNames(fn);
  const body = new BodyText(lines, fn, ["--"]);
  for (let ln = fn.line; ln <= body.last; ln++) {
    const raw = body.raw(ln);
    if (!/=|\./.test(raw)) continue;
    const code = body.code(ln);
    if (code.includes(".")) addRegexReads(out, code.replace(/\bself\b/g, "this"), ln, typed, { thisSpell: "this" });
    if (!code.includes("=")) continue;
    for (const m of code.matchAll(SELF_RE)) {
      if (isConstructor) out.addWrite("this", m[1]!, ln, true);
      else out.addWrite("this", m[1]!, ln);
    }
    if (isConstructor) continue;
    for (const m of code.matchAll(SELF_FIELD_RE)) out.addWrite(`this.${m[1]}`, m[2]!, ln);
    for (const m of code.matchAll(NAMED_RE)) if (typed.has(m[1]!) && m[1] !== "self") out.addWrite(m[1]!, m[2]!, ln);
  }
  return out.result();
}

/** Apply member-effects on table classes and declare properties from `self.x =` writes. */
export function applyLuaMemberEffects(analysis: { classes: ClassInfo[]; functions: FunctionInfo[] }, rawSource: string): void {
  const lines = rawSource.split(/\r?\n/);
  for (const cls of analysis.classes) {
    const known = new Set(cls.properties.map((p) => p.name));
    for (const m of cls.methods) {
      const isCtor = /^(?:new|init|create)$/i.test(m.name);
      applyEffects(m, luaMemberEffects(lines, m, isCtor));
      for (const w of m.fieldWrites ?? []) {
        if (w.receiver === "this" && !known.has(w.member)) {
          known.add(w.member);
          cls.properties.push(publicProperty(w.member, null, false));
        }
      }
    }
  }
  for (const fn of analysis.functions) applyEffects(fn, luaMemberEffects(lines, fn, false));
}
