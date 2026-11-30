import type { TypeAliasInfo } from "../../../types/analysis.js";
import { blankStringLiterals } from "../shared/regex-base.js";
import { stripGoComment } from "./syntax.js";

const SINGLE = /^type\s+([A-Za-z_]\w*)\s*(?:=\s*)?((?:\[[^\]]*\]|map\s*\[|chan\b|<-\s*chan\b).*)$/;
const IN_BLOCK = /^(?:\t| {1,4})(?![\t ])([A-Za-z_]\w*)\s*(?:=\s*)?((?:\[[^\]]*\]|map\s*\[|chan\b|<-\s*chan\b).*)$/;

/** `[T any] []T`: the bracket after the name lists type parameters (a constraint or a second name), not an array length. */
function typeParameterList(type: string): boolean {
  const m = /^\[([^\]]*)\]/.exec(type);
  return !!m && /[\s,]/.test(m[1]!.trim());
}

/**
 * `type Clubs []*Club`, `type Squads map[string]*Club`, `type Grid [3]Club`, `type Feed chan *Club`, alone or inside a
 * `type ( … )` block: the declared name and the collection type as written, which the linker reads the element of for a
 * `range`, an index or a receive over a value of that name. A generic type (`type Set[T any] []T`) is left out.
 */
export function extractGoCollectionTypes(lines: string[]): TypeAliasInfo[] {
  const out: TypeAliasInfo[] = [];
  let inBlock = false;
  lines.forEach((raw, i) => {
    // Outside a `type ( … )` block only a line that starts with `type` can declare one: skip the blanking for the rest.
    if (!inBlock && !raw.startsWith("type")) return;
    const line = blankStringLiterals(stripGoComment(raw)).trimEnd();
    if (inBlock) {
      if (/^\)/.test(line)) { inBlock = false; return; }
      const m = IN_BLOCK.exec(line);
      if (m) out.push({ name: m[1]!, type: m[2]!.trim(), line: i + 1 });
      return;
    }
    if (/^type\s*\(\s*$/.test(line)) { inBlock = true; return; }
    const m = SINGLE.exec(line);
    if (m && !typeParameterList(m[2]!)) out.push({ name: m[1]!, type: m[2]!.trim(), line: i + 1 });
  });
  return out;
}
