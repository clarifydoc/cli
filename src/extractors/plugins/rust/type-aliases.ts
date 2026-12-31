import type { TypeAliasInfo } from "../../../types/analysis.js";
import { usedPaths, wrappedState } from "./state-wrappers.js";

const ALIAS = /^\s*(?:pub(?:\([^)]*\))?\s+)?type\s+([A-Za-z_]\w*)(?:<[^=]*>)?\s*=\s*([^;]+);/;

/**
 * `type Repo = Arc<dyn ClubStore>;` (any visibility, generic aliases too); core unwraps the wrapper. One that stands for a
 * framework's state wrapper (`type Clubs<'a> = &'a rocket::State<ClubStore>;`) is an alias of what is in it.
 */
export function extractRustTypeAliases(lines: string[]): TypeAliasInfo[] {
  const out: TypeAliasInfo[] = [];
  lines.forEach((line, i) => {
    // An associated type inside a trait/impl (`type Output = Club;`) is indented; only module-level aliases.
    if (/^\s/.test(line) && !/^\s*pub/.test(line)) return;
    const m = ALIAS.exec(line);
    if (m) out.push({ name: m[1]!, type: m[2]!.trim(), line: i + 1 });
  });
  const used = out.some((a) => a.type.endsWith(">")) ? usedPaths(lines) : null;
  if (used) for (const a of out) a.type = wrappedState(a.type, used) ?? a.type;
  return out;
}
