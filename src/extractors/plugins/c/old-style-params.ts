/**
 * Old-style (K&R) definitions: names between the parentheses, each declared below them, and then the body
 * (`int pick(club, seat) CLUB *club; int seat; { … }`). A listed name without a declaration is an `int`, and gets no type.
 */

import type { FunctionInfo, ParamInfo } from "../../../types/analysis.js";
import { LazyBlockEnds } from "../shared/brace-code.js";
import { C_CODE } from "../shared/c-family-code.js";
import { escapeRegex } from "../shared/path-utils.js";
import { findEndLine } from "../shared/regex-base.js";
import { splitTopLevelCommas } from "../shared/text-scan.js";

/** The most lines from the head to the body. */
const HEAD_LINES = 60;
/** The list may be one of names: a first name with nothing beside it. */
const NAME_ALONE = /\(\s*(?:[A-Za-z_]\w*\s*(?:[,)]|$)|$)/;
/** A function pointer's declarator: the words before it, and `*rate` in `(*rate)(CLUB *, int)`. */
const FUNCTION_POINTER = /^[\w\s*]*\(([\w\s]*\*[^()]*)\)\s*\([^]*\)$/;
/** What a statement starts with that is no declaration. */
const STATEMENT = /^(?:return|goto|else|case|do|typedef)\b/;

/**
 * The name a declarator declares: the `rate` of `int (*rate)()`, the `argv` of `char *argv[]`, the `club` of
 * `CLUB club`. Undefined for anything else a statement may hold (`total += seat`).
 */
function declaredName(declarator: string): string | undefined {
  const text = declarator.trim();
  const inner = FUNCTION_POINTER.exec(text)?.[1] ?? text;
  const dimensions = inner.indexOf("[");
  const words = (dimensions < 0 ? inner : inner.slice(0, dimensions)).trim();
  if (!/^[\w\s*]+$/.test(words) || (dimensions >= 0 && !inner.trimEnd().endsWith("]"))) return undefined;
  return words.split(/\W/).pop() || undefined;
}

interface OldStyleHead {
  names: string[];
  /** The list ends in `...`. */
  variadic: boolean;
  /** Another head of the same name stands between this one and the declarations, behind an `#else`. */
  twice: boolean;
  /** The declarations behind the list, without their `;`. */
  declarations: string[];
  /** The line (0-based) the body opens on. */
  body: number;
}

/** The old-style head of `name` on line `i` of `code` (comments and literals blanked); undefined for any other. */
function oldStyleHead(code: readonly string[], i: number, name: string): OldStyleHead | undefined {
  if (!NAME_ALONE.test(code[i] ?? "")) return undefined;
  // A directive among the declarations (`#ifdef INDOOR`) declares nothing.
  const text = code.slice(i, i + HEAD_LINES).map((line) => (/^\s*#/.test(line) ? "" : line)).join("\n");
  const list = String.raw`(?<!\w)${escapeRegex(name)}\s*\(`;
  const at = text.search(new RegExp(list));
  if (at < 0) return undefined;
  // Only the head on this line: `pick(club);` borrows none from a definition of `pick` further down.
  const head = new RegExp(String.raw`${list}([\w\s,]*(?:\.{3}\s*)?)\)\s*(?=[A-Za-z_])`, "y");
  head.lastIndex = at;
  const found = head.exec(text);
  const variadic = found?.[1]!.includes("...") ?? false;
  const names = found?.[1]!.replace(/,\s*\.{3}/, "").split(",").map((n) => n.trim());
  if (!found || !names?.every((n) => /^[A-Za-z_]\w*$/.test(n))) return undefined;
  // `#ifdef INDOOR … pick(club, roof) #else … pick(club) #endif`: one definition with its head written twice.
  const again = new RegExp(String.raw`[\w\s*]*?${list}[\w\s,.]*\)\s*(?=[A-Za-z_])`, "y");
  again.lastIndex = head.lastIndex;
  const twice = again.test(text);
  const from = twice ? again.lastIndex : head.lastIndex;
  const open = text.indexOf("{", from);
  const declared = open < 0 ? "" : text.slice(from, open).trim();
  // A prototype with an attribute, or one more definition before the body, ends in something else.
  if (!declared.endsWith(";")) return undefined;
  return { names, variadic, twice, declarations: declared.slice(0, -1).split(";").map((d) => d.trim()), body: i + text.slice(0, open).split("\n").length - 1 };
}

/** The lines from `i` on that every branch of the conditionals opened after `i` leaves standing; the rest are blank. */
function unconditional(code: readonly string[], i: number): string[] {
  let depth = 0;
  return code.slice(i, i + HEAD_LINES).map((line) => {
    if (/^\s*#\s*if/.test(line)) depth++;
    else if (/^\s*#\s*endif/.test(line)) depth = Math.max(0, depth - 1);
    else if (depth === 0) return line;
    return "";
  });
}

/**
 * The line (0-based) the body of the old-style definition on line `i` opens on. Every declaration before it declares
 * listed names and nothing else, as C demands; a macro call or a prototype before other declarations and a block does
 * not. A declaration behind a conditional may belong to another configuration's head.
 */
function oldStyleBody(code: readonly string[], i: number): number | undefined {
  const name = /([A-Za-z_]\w*)\s*\(/.exec(code[i] ?? "")?.[1];
  const head = name ? oldStyleHead(code, i, name) : undefined;
  // Of two heads the one next to the declarations is the definition's.
  if (!head || head.twice) return undefined;
  if (declaresItsList(head)) return head.body;
  const always = oldStyleHead(unconditional(code, i), 0, name!);
  return always && declaresItsList(always) ? i + always.body : undefined;
}

function declaresItsList({ names, declarations }: OldStyleHead): boolean {
  const listed = new Set(names);
  return declarations.every((statement) => /^[A-Za-z_]\w*[\s*(]/.test(statement) && !STATEMENT.test(statement)
    && splitTopLevelCommas(statement).every((part) => listed.has(declaredName(part) ?? "")));
}

/** Whether line `i` opens an old-style definition: a function pattern's `accept`. */
export function isOldStyleDefinition(lines: readonly string[], i: number): boolean {
  return C_CODE.startsInCode(lines, i) && oldStyleBody(C_CODE.codeLines(lines), i) !== undefined;
}

/** Drops what the call scan took for a call among a head's declarations (`CLUB (*pick)();` calls no `CLUB`). */
export function dropDeclaredCalls(lines: readonly string[], fn: FunctionInfo): void {
  const body = oldStyleBody(C_CODE.codeLines(lines), fn.line - 1);
  if (body !== undefined) fn.calls = fn.calls.filter((call) => call.line > body);
}

const ends = new WeakMap<readonly string[], ReadonlyMap<number, number>>();

/** `RegexLangSpec.blockEnds` for C: an old-style definition ends where the block behind its declarations does. */
export function cBlockEnds(lines: readonly string[]): ReadonlyMap<number, number> {
  let found = ends.get(lines);
  if (!found) {
    found = new LazyBlockEnds(C_CODE.codeLines(lines) as string[], (code, i) => findEndLine(code, oldStyleBody(code, i) ?? i, "brace"));
    ends.set(lines, found);
  }
  return found;
}

export function oldStyleParams(lines: readonly string[], i: number, name: string, parse: (text: string) => ParamInfo | null): ParamInfo[] | undefined {
  const head = oldStyleHead(C_CODE.codeLines(lines), i, name);
  if (!head) return undefined;
  const { names } = head;
  const types = new Map<string, ParamInfo>();
  for (const declaration of head.declarations) {
    const parts = splitTopLevelCommas(declaration.replace(/^register\s+/, ""));
    // `register club, seat;` states no type.
    if (/^register\b/.test(declaration) && /^\w+$/.test(parts[0]!.trim())) {
      for (const part of parts) types.set(part.trim(), { name: part.trim(), type: null, defaultValue: null });
      continue;
    }
    let base: string | null = null;
    for (const part of parts) {
      const param = parse(base === null ? part : `${base} ${part}`);
      if (!param) break;
      // What `CLUB *home, *away` shares: the words before the first name and its stars.
      base ??= part.slice(0, part.includes("*") ? part.indexOf("*") : part.lastIndexOf(param.name));
      types.set(param.name, param);
    }
  }
  if (!names.some((n) => types.has(n))) return undefined;
  const params = names.map((n) => types.get(n) ?? { name: n, type: null, defaultValue: null });
  return head.variadic ? [...params, { name: "...", type: null, defaultValue: null }] : params;
}
