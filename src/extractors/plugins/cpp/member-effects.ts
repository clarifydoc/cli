import type { FunctionInfo } from "../../../types/analysis.js";
import { BodyText, EffectsCollector, addRegexReads, ownNames, statedTypeNames, type Effects } from "../shared/member-effects-kit.js";

const OP = String.raw`(?:<<|>>|[-+*/%&|^])?`;
/** A statement that starts with an lvalue: the start of the line, after `;`, `{`, `}` or `)` (`if (c) x = 1;`), or after `else`/`do`. */
const START = String.raw`(?:^|[;{})]|\b(?:else|do)\b)\s*`;
const END = String.raw`(?:\[[^\]\n]*\])?\s*${OP}=(?!=)`;
const ID = String.raw`[A-Za-z_]\w*`;
const ACCESS = String.raw`\s*(?:\.|->)\s*`;
const THIS_RE = new RegExp(String.raw`${START}this\s*->\s*(${ID})${END}`, "g");
const THIS_FIELD_RE = new RegExp(String.raw`${START}this\s*->\s*(${ID})${ACCESS}(${ID})${END}`, "g");
const NAMED_RE = new RegExp(String.raw`${START}(${ID})${ACCESS}(${ID})${END}`, "g");
const BARE_RE = new RegExp(String.raw`${START}(${ID})${END}`, "g");
/** `x++`, `++x`, `this->x--`, `club.x++` as a statement of its own. */
const STEP_RE = new RegExp(String.raw`${START}(?:(\+\+|--)\s*)?(this\s*->\s*|${ID}${ACCESS})?(${ID})\s*(\+\+|--)?\s*(?=;)`, "g");
/** `throw ClubClosed("x")`, `throw std::runtime_error(…)`, `throw ClubClosed{…}`; `throw;` and `throw e;` name no type. */
const THROW_RE = new RegExp(String.raw`\bthrow\s+(?:new\s+)?((?:${ID}::)*${ID})\s*(?:<[^<>;()]*>)?\s*[({]`, "g");
/** A local the body declares (`int old = …`, `auto& p = …`, `Club other("x");`, `for (auto& p : list)`), which a bare write then names, not a field. */
const LOCAL_RE = new RegExp(String.raw`(?:^|[;{(,])\s*(?:(?:const|static|constexpr|volatile|unsigned|signed|long|short|struct|class|enum)\s+)*(auto|${ID}(?:::${ID})*)(?:\s*<[^;()]*>)?\s*[*&]*\s+[*&]*(${ID})\s*(?:=|;|\(|\{|\[|:(?!:))`, "g");
const NOT_TYPES = new Set(["return", "delete", "throw", "case", "goto", "else", "new", "co_return", "co_yield", "co_await", "sizeof", "using", "typedef", "namespace", "operator", "template", "typename", "public", "private", "protected"]);
const KEYWORDS = new Set(["this", "return", "throw", "delete", "new", "case", "default", "if", "while", "for", "switch", "else", "do", "goto", "break", "continue", "sizeof", "co_return", "co_yield", "co_await"]);

/** The locals a body line declares. */
const readLocals = (code: string, add: (name: string) => void): void => {
  for (const m of code.matchAll(LOCAL_RE)) if (!NOT_TYPES.has(m[1]!) && !KEYWORDS.has(m[2]!)) add(m[2]!);
};

/**
 * What a C++ function assigns (`FunctionInfo.fieldWrites`) and the types it throws (`throws`): a member of `this`
 * (`this->points += 3`, `this->points++`), of a member's object (`this->stats.goals = 0` → `this.stats`), of a typed
 * parameter or local (`club.name = n`, `stats->goals += 1`), and — in a method (`method` true, inline or out of line) —
 * a bare name (`visits++`) the body does not declare as a local, which core keeps only where the class or a base
 * declares it. A constructor states no writes (it initializes). Throws are the types after `throw` (qualifier kept);
 * `throw;` and a thrown variable state nothing.
 */
export function cppMemberEffects(lines: readonly string[], fn: FunctionInfo, method: boolean, isConstructor: boolean): Effects | null {
  const out = new EffectsCollector();
  const typed = statedTypeNames(fn);
  const body = new BodyText(lines, fn, ["//"]);
  const own = method && !isConstructor ? ownNames(body, readLocals) : null;
  const bare = (name: string): boolean => own !== null && !KEYWORDS.has(name) && !own().has(name);
  for (let ln = fn.line; ln <= body.last; ln++) {
    const raw = body.raw(ln);
    const throws = raw.includes("throw");
    const steps = !isConstructor && (raw.includes("++") || raw.includes("--"));
    const writes = !isConstructor && raw.includes("=");
    const dots = /\.|->/.test(raw);
    if (!throws && !steps && !writes && !dots) continue;
    const code = body.code(ln);
    if (dots) addRegexReads(out, code, ln, typed, { access: String.raw`\s*(?:\.|->)\s*` });
    if (throws) for (const m of code.matchAll(THROW_RE)) out.addThrow(m[1]!, ln);
    if (writes) {
      for (const m of code.matchAll(THIS_RE)) out.addWrite("this", m[1]!, ln);
      for (const m of code.matchAll(THIS_FIELD_RE)) out.addWrite(`this.${m[1]}`, m[2]!, ln);
      for (const m of code.matchAll(NAMED_RE)) if (m[1] !== "this" && typed.has(m[1]!)) out.addWrite(m[1]!, m[2]!, ln);
      for (const m of code.matchAll(BARE_RE)) if (bare(m[1]!)) out.addWrite("", m[1]!, ln);
    }
    if (!steps) continue;
    for (const m of code.matchAll(STEP_RE)) {
      if (!m[1] === !m[4]) continue; // exactly one of a prefix or a postfix step
      const via = m[2]?.replace(/\s+/g, "");
      const member = m[3]!;
      if (via === "this->") out.addWrite("this", member, ln);
      else if (via) {
        const recv = via.replace(/(?:\.|->)$/, "");
        if (recv !== "this" && typed.has(recv)) out.addWrite(recv, member, ln);
      } else if (bare(member)) out.addWrite("", member, ln);
    }
  }
  return out.result();
}
