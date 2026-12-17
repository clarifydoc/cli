import type { FunctionInfo } from "../../../types/analysis.js";
import { blankStringLiterals, splitBracketedArgs } from "../shared/regex-base.js";
import { matchingParen } from "../shared/text-scan.js";
import type { RubyBlockEnds } from "./blocks.js";

/**
 * A place where a method's body binds a name anew: over the lines `from`..`to` (0-based, inclusive) the name is no
 * longer the parameter or the reader it was.
 *
 *  - `scope`: a block's `|player|`, a lambda's `->(player) { … }` / `-> player do … end` (the block's lines); a pattern
 *    (`in { player: }`, `in Robot => player`, `in [player, *]`, `match => { player: }`), an assignment inside an
 *    expression (`if (player = other)`), `rescue => player`, a named group (`/(?<player>\w+)/ =~ text`) and a multiple
 *    assignment (`player, rest = pair`), from there to the end of the method;
 *  - `assign`: a statement `player = …` that does not hand the same object back. A declared type is already withheld
 *    from such a name (`applyDeclaredParamTypes`), so only the reads that need certainty ask for it.
 */
export interface Rebinding {
  name: string;
  from: number;
  to: number;
  kind: "scope" | "assign";
}

type Body = ReadonlyArray<readonly [number, string]>;

/** A parameter list or a pattern longer than this is not read. */
const MAX_LIST = 1000;
const NAME = /^[a-z_]\w*$/;
const NOT_NAMES: ReadonlySet<string> = new Set(["nil", "true", "false", "self", "then", "if", "unless", "and", "or", "not", "in", "do", "end", "__FILE__", "__LINE__"]);
const END = Number.MAX_SAFE_INTEGER;

/** The names of a parameter list: `a, (b, *c), d = 1, e: 2, &f`. */
function listNames(text: string): string[] {
  return splitBracketedArgs(text.replace(/;/g, ",")).flatMap((part) => {
    const p = part.trim().replace(/^[*&]+/, "");
    if (p.startsWith("(") && p.endsWith(")")) return listNames(p.slice(1, -1));
    const cut = p.search(/[=:\s]/);
    const name = cut < 0 ? p : p.slice(0, cut);
    return NAME.test(name) ? [name] : [];
  });
}

/** The variables a pattern binds: `name:` with no pattern of its own, and every bare name that is no pinned `^name`, key or call. */
function patternNames(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/(?<![\w.@$:^])([a-z_]\w*)(?![\w?!(.])/g)) {
    const after = text.slice(m.index + m[1]!.length, m.index + m[1]!.length + 40);
    if (NOT_NAMES.has(m[1]!) || (after.startsWith(":") && !/^:\s*(?:[,})|\]]|$)/.test(after))) continue;
    out.push(m[1]!);
  }
  return out;
}

/** The pattern that starts `text`: to the end of its line, or of the line that closes its last bracket; a guard is no part of it. */
function patternText(text: string): string {
  let depth = 0;
  let end = 0;
  for (; end < text.length; end++) {
    const ch = text[end]!;
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") depth--;
    else if (ch === "\n" && depth <= 0) break;
  }
  const guard = /\b(?:then|if|unless)\b/.exec(text.slice(0, end));
  return text.slice(0, guard ? guard.index : end);
}

/** `x.reload`, `x.dup`: what is assigned back to `x` is the same kind of object. */
const sameObject = (name: string, value: string): boolean => value.startsWith(`${name}.`) && /^(?:reload|dup|clone|itself|freeze)\b/.test(value.slice(name.length + 1));

/** The offset of the `}` each `{` of `text` closes at. */
function braceEnds(text: string): Map<number, number> {
  const out = new Map<number, number>();
  const open: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "{") open.push(i);
    else if (text[i] === "}" && open.length > 0) out.set(open.pop()!, i);
  }
  return out;
}

/**
 * Every name `body` (code lines: comments, heredocs and regex literals blanked) binds anew; `lines` are the file's own,
 * `ends` its `do … end` blocks.
 */
export function rebindingsOf(body: Body, lines: readonly string[], ends: () => RubyBlockEnds): Rebinding[] {
  const out: Rebinding[] = [];
  if (!body.some(([, t]) => t.includes("=") || t.includes("|") || t.includes("->") || t.includes("in "))) return out;
  const code = body.map(([, t]) => blankStringLiterals(t));
  const text = code.join("\n");
  let braces: Map<number, number> | undefined;
  const put = (names: readonly string[], from: number, to = END, kind: Rebinding["kind"] = "scope"): void => { for (const name of names) out.push({ name, from, to, kind }); };
  /** The names of the block whose `{` or `do` stands at `opener` and whose own code starts at `inside`. */
  const block = (names: readonly string[], opener: number, inside: number, row: number): void => {
    if (names.length === 0) return;
    const line = body[row]![0] + count(text, "\n", rowStart[row]!, opener);
    const close = text[opener] === "{" ? (braces ??= braceEnds(text)).get(opener) : undefined;
    const last = close !== undefined ? line + count(text, "\n", opener, close) : text[opener] === "d" ? ends().get(line) ?? line + 1 : line + 1;
    // `ends` is the line after the closer; so is the fallback for a block closed on its own line.
    const closer = close !== undefined ? last : last - 1;
    const eol = text.indexOf("\n", inside);
    const sameLine = text.slice(inside, eol < 0 ? undefined : eol).trim() !== "";
    const from = line + count(text, "\n", opener, inside) + (sameLine ? 0 : 1);
    put(names, from, closer === line ? line : sameLine && closer === from ? closer : closer - 1);
  };
  const rowStart: number[] = [];
  for (let k = 0, at = 0; k < code.length; k++) { rowStart.push(at); at += code[k]!.length + 1; }

  let previous = "";
  code.forEach((row, k) => {
    const line = body[k]![0];
    const start = rowStart[k]!;
    const before = previous;
    if (row.trim()) previous = row.trimEnd();
    if (row.includes("|")) {
      for (const m of row.matchAll(/(?:\{|\bdo)\s*\|/g)) {
        const at = start + m.index + m[0].length;
        const close = text.slice(at, at + MAX_LIST).indexOf("|");
        if (close >= 0) block(listNames(text.slice(at, at + close)), start + m.index, at + close + 1, k);
      }
    }
    for (let at = row.indexOf("->"); at >= 0; at = row.indexOf("->", at + 2)) {
      const rest = text.slice(start + at + 2, start + at + 2 + MAX_LIST);
      const open = rest.length - rest.trimStart().length;
      const close = rest[open] === "(" ? matchingParen(rest, open) : open - 1;
      if (close < open - 1) continue;
      const opener = /[{}()]|\bdo\b/.exec(rest.slice(close + 1));
      if (!opener || (opener[0] !== "{" && opener[0] !== "do")) continue;
      const body0 = close + 1 + opener.index;
      block(listNames(close > open ? rest.slice(open + 1, close) : rest.slice(open, body0)), start + at + 2 + body0, start + at + 2 + body0 + opener[0].length, k);
    }
    const when = /^\s*in\s+(?=\S)/.exec(row) ?? (/^\s*for\b/.test(row) ? null : /\S\s+in\s+(?=[[{A-Z])/.exec(row));
    if (when) put(patternNames(patternText(text.slice(start + when.index + when[0].length, start + when.index + when[0].length + MAX_LIST))), line);
    if (!row.includes("=")) return;
    // `match => { player: }` as a statement; an entry of a hash written over lines stands beside a `,` or under its opener.
    const rightward = /^\s*@?[a-z_][\w.]*(?:\([^()]*\))?\s*=>\s*/.exec(row);
    if (rightward && !/[,{(]$/.test(before) && !row.trimEnd().endsWith(",")) put(patternNames(patternText(text.slice(start + rightward[0].length, start + rightward[0].length + MAX_LIST))), line);
    const rescued = /\brescue\b[^#]*=>\s*([a-z_]\w*)/.exec(row);
    if (rescued) put([rescued[1]!], line);
    if (row.includes("=~")) put([...(lines[line] ?? "").matchAll(/\(\?<([a-z_]\w*)>/g)].map((m) => m[1]!), line);
    const first = /(?<![=!<>~+\-*\/|&%^])=(?![=~>])/.exec(row)?.index ?? -1;
    const targets = first > 0 ? row.slice(0, first) : "";
    const several = targets.includes(",") && /^[\s\w@$.,*()[\]:&]*$/.test(targets);
    if (several) put(targets.split(",").flatMap((t) => /^[\s*(]*([a-z_]\w*)[\s)]*$/.exec(t)?.[1] ?? []), line + 1);
    for (const m of row.matchAll(/(?<![\w.@$:])([a-z_]\w*)\s*=(?![=~>])/g)) {
      const head = row.slice(0, m.index);
      const bar = head.lastIndexOf("|");
      // A default in a block's own list (`|lap, player = nil|`) binds for the block, as read above.
      if (bar >= 0 && /(?:\{|\bdo)$/.test(head.slice(0, bar).trimEnd())) continue;
      if (head.trim()) { if (!several || m.index > first) put([m[1]!], line); }
      else if (!sameObject(m[1]!, row.slice(m.index + m[0].length).trimStart())) put([m[1]!], line + 1, END, "assign");
    }
  });
  return out;
}

function count(text: string, ch: string, from: number, to: number): number {
  let n = 0;
  for (let i = text.indexOf(ch, from); i >= 0 && i < to; i = text.indexOf(ch, i + 1)) n++;
  return n;
}

/** Whether the 0-based `line` stands where one of `rebindings` holds `name`; `certain` counts a plain reassignment too. */
export function isRebound(rebindings: readonly Rebinding[], name: string, line: number, certain = false): boolean {
  return rebindings.some((r) => r.name === name && line >= r.from && line <= r.to && (certain || r.kind === "scope"));
}

/**
 * Marks the calls on a parameter's name that stand where the body binds the name anew (`CallInfo.boundLocally`): the
 * declared type is not theirs. The parameter keeps it everywhere else (`club.save` above `clubs.each { |club| … }`).
 */
export function markRebound(fn: FunctionInfo, rebindings: readonly Rebinding[]): void {
  if (fn.params.length === 0 || rebindings.length === 0) return;
  const formals = new Set(fn.params.map((p) => p.name));
  const mine = rebindings.filter((r) => formals.has(r.name));
  if (mine.length === 0) return;
  for (const c of fn.calls) {
    const head = c.name.split(".")[0]!.replace(/^@/, "");
    if (!c.receiverType && formals.has(head) && isRebound(mine, head, c.line - 1)) c.boundLocally = true;
  }
}
