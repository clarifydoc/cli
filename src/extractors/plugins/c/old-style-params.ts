/**
 * The parameters of an old-style (K&R) definition: the names between the parentheses, each with the type of the
 * declaration below that names it (`int pick(club, seat) CLUB *club; int seat; { … }`); none states a type for `int`.
 */

import type { ParamInfo } from "../../../types/analysis.js";
import { escapeRegex } from "../shared/path-utils.js";
import { blankStringAwareComments } from "../shared/text-scan.js";

/** The most lines from the head to the body. */
const HEAD_LINES = 60;
/** The list may be one of names: a first name with nothing beside it. */
const NAME_ALONE = /\(\s*(?:[A-Za-z_]\w*\s*(?:[,)/]|$)|\/|$)/;

export function oldStyleParams(lines: readonly string[], i: number, name: string, parse: (text: string) => ParamInfo | null): ParamInfo[] | undefined {
  if (!NAME_ALONE.test(lines[i] ?? "")) return undefined;
  const text = blankStringAwareComments(lines.slice(i, i + HEAD_LINES).join("\n"), { quotes: '"', stringsEndAtLine: true });
  const head = new RegExp(`(?<!\\w)${escapeRegex(name)}\\s*\\(([\\w\\s,]*)\\)\\s*(?=[A-Za-z_])`).exec(text);
  const names = head?.[1]!.split(",").map((n) => n.trim());
  if (!head || !names?.every((n) => /^[A-Za-z_]\w*$/.test(n))) return undefined;
  const from = head.index + head[0].length;
  const body = text.indexOf("{", from);
  const declared = body < 0 ? "" : text.slice(from, body).trim();
  // A prototype with an attribute, or one more definition before the body, ends in something else.
  if (!declared.endsWith(";")) return undefined;
  const types = new Map<string, ParamInfo>();
  for (const statement of declared.split(";")) {
    let base: string | null = null;
    for (const part of statement.split(",")) {
      const param = parse(base === null ? part : `${base} ${part}`);
      if (!param) break;
      // What `CLUB *home, *away` shares: the words before the first name and its stars.
      base ??= part.slice(0, part.includes("*") ? part.indexOf("*") : part.lastIndexOf(param.name));
      types.set(param.name, param);
    }
  }
  return names.some((n) => types.has(n)) ? names.map((n) => types.get(n) ?? { name: n, type: null, defaultValue: null }) : undefined;
}
