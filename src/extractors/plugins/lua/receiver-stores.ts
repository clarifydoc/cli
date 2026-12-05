import type { FunctionInfo } from "../../../types/analysis.js";
import { blankStringLiterals } from "../shared/regex-base.js";

/** `self.resume = resume` — the whole statement (trailing blanks trimmed): a member of `self` assigned one bare name. */
const STORE = /^[ \t]*self\.([A-Za-z_]\w*)[ \t]*=[ \t]*([A-Za-z_]\w*)[ \t]*;?$/;
/** `local resume = function(…)` / `local function resume(…)`: a local the function binds to a function value. */
const LOCAL_FUNCTION = /^[ \t]*local[ \t]+(?:function[ \t]+([A-Za-z_]\w*)|([A-Za-z_]\w*)[ \t]*=[ \t]*function\b)/;

/**
 * The value-flow copies of a local function value into a member of `self` (`FunctionInfo.valueFlow`): `local resume =
 * function(ok) … end` … `self.resume = resume` states `copy resume → self.resume` on the innermost function whose span
 * holds both the local's declaration (the nearest one above the store) and the store. Only a whole-statement store of a
 * bare name a `local` binds to a function value is stated, as written; core reads it (`memberSymbolIn` keeps that
 * local a member of the object `self.resume()` names). Lua states no other value-flow fact.
 */
export function luaReceiverStores(functions: readonly FunctionInfo[], lines: readonly string[]): void {
  let declared: Map<string, number[]> | null = null;
  for (let ln = 1; ln <= lines.length; ln++) {
    const raw = lines[ln - 1]!;
    if (!raw.includes("self.")) continue;
    const store = STORE.exec(blankStringLiterals(raw, ["--"]).trimEnd());
    if (!store) continue;
    const [, member, local] = store as unknown as [string, string, string];
    declared ??= localFunctions(lines);
    const at = declared.get(local)?.filter((d) => d < ln).at(-1);
    if (at === undefined) continue;
    let holder: FunctionInfo | null = null;
    for (const fn of functions) {
      if (fn.line > at || fn.endLine < ln || fn.name === "<setup>" || (fn.line === at && fn.name === local)) continue;
      if (!holder || fn.line > holder.line || (fn.line === holder.line && fn.endLine < holder.endLine)) holder = fn;
    }
    if (!holder) continue;
    (holder.valueFlow ??= []).push({ kind: "copy", from: { name: local }, to: { name: "self", member }, line: ln });
  }
}

/** The lines declaring each local function value, in order. */
function localFunctions(lines: readonly string[]): Map<string, number[]> {
  const out = new Map<string, number[]>();
  lines.forEach((raw, i) => {
    if (!raw.includes("local")) return;
    const m = LOCAL_FUNCTION.exec(raw);
    const name = m?.[1] ?? m?.[2];
    if (!name) return;
    const list = out.get(name);
    if (list) list.push(i + 1);
    else out.set(name, [i + 1]);
  });
  return out;
}
