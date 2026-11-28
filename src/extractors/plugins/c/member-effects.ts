import type { FunctionInfo } from "../../../types/analysis.js";
import { BodyText, EffectsCollector, addRegexReads, statedTypeNames, type Effects } from "../shared/member-effects-kit.js";

const OP = String.raw`(?:<<|>>|[-+*/%&|^])?`;
const START = String.raw`(?:^|[;{})]|\b(?:else|do)\b)\s*`;
const END = String.raw`(?:\[[^\]\n]*\])?\s*${OP}=(?!=)`;
const ID = String.raw`[A-Za-z_]\w*`;
const ACCESS = String.raw`\s*(?:\.|->)\s*`;
const NAMED_RE = new RegExp(String.raw`${START}(${ID})${ACCESS}(${ID})${END}`, "g");
const STEP_RE = new RegExp(String.raw`${START}(?:(\+\+|--)\s*)?(${ID}${ACCESS})?(${ID})\s*(\+\+|--)?\s*(?=;)`, "g");
/** C has no `throw`; a longjmp or abort is not a thrown type. */

/**
 * What a C function assigns (`FunctionInfo.fieldWrites`) and reads (`fieldReads`): a field of a typed parameter or
 * local (`c->name = n`, `club.wins += 1`), including through a typedef alias (`club_t *c` → struct `club`). Core
 * resolves the typedef to the struct `ClassInfo`. Headers stay C++-owned; this reader runs on `.c` only.
 */
export function cMemberEffects(lines: readonly string[], fn: FunctionInfo): Effects | null {
  const out = new EffectsCollector();
  const typed = statedTypeNames(fn);
  const body = new BodyText(lines, fn, ["//"]);
  for (let ln = fn.line; ln <= body.last; ln++) {
    const raw = body.raw(ln);
    const steps = raw.includes("++") || raw.includes("--");
    const writes = raw.includes("=");
    const dots = /\.|->/.test(raw);
    if (!steps && !writes && !dots) continue;
    const code = body.code(ln);
    if (dots) addRegexReads(out, code, ln, typed, { access: String.raw`\s*(?:\.|->)\s*` });
    if (writes) {
      for (const m of code.matchAll(NAMED_RE)) if (typed.has(m[1]!)) out.addWrite(m[1]!, m[2]!, ln);
    }
    if (!steps) continue;
    for (const m of code.matchAll(STEP_RE)) {
      if (!m[1] === !m[4]) continue;
      const via = m[2]?.replace(/\s+/g, "");
      const member = m[3]!;
      if (!via) continue;
      const recv = via.replace(/(?:\.|->)$/, "");
      if (typed.has(recv)) out.addWrite(recv, member, ln);
    }
  }
  return out.result();
}
