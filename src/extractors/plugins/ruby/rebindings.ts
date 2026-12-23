import type { CallInfo, FunctionInfo } from "../../../types/analysis.js";
import { blankStringLiterals, splitBracketedArgs } from "../shared/regex-base.js";
import { matchingParen } from "../shared/text-scan.js";
import type { RubyBlockEnds } from "./blocks.js";

/**
 * A place where a method's body binds a name anew: over the lines `from`..`to` (0-based, inclusive) the name is no
 * longer the parameter, the reader or the typed local it was.
 *
 *  - `scope`: a block's `|player|`, a lambda's `->(player) { … }` / `-> player do … end` (the block's lines); a pattern
 *    (`in { player: }`, `in Robot => player`, `in [player, *]`, `match => { player: }`), an assignment inside an
 *    expression (`if (player = other)`), `rescue => player`, a named group (`/(?<player>\w+)/ =~ text`), a multiple
 *    assignment (`player, rest = pair`) and a loop (`for player in robots`), from there to the end of the method;
 *  - `assign`: a statement `player = …` that does not hand the same object back. A declared type is already withheld
 *    from such a name (`applyDeclaredParamTypes`), so only the reads that need certainty ask for it.
 */
export interface Rebinding {
  name: string;
  from: number;
  to: number;
  kind: "scope" | "assign";
  /** The class the binder states for it: `rescue Garage::Failure => error`. */
  type?: string;
  /** The class an assignment inside an expression constructs: `if (player = Player.new("a"))`. */
  constructs?: string;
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

/** `x.reload`, `x.dup.freeze`: what is assigned back to `x` is the same kind of object, not what a further call on it returns (`x.reload.captain`). */
const SAME_KIND = /^(?:\.(?:reload|dup|clone|itself|freeze)\b(?:\([^()]*\))?)+(?!\s*(?:&?\.|[(?!|&]))/;
const sameObject = (name: string, value: string): boolean => value.startsWith(`${name}.`) && SAME_KIND.test(value.slice(name.length));

/** `Player.new("a")` as the whole of an assigned value → `Player`; not what a call on the new object returns. */
function constructedWhole(value: string): string | undefined {
  const made = /^((?:::)?[A-Z]\w*(?:::[A-Z]\w*)*)\.new\b(?![?!])\s*/.exec(value);
  if (!made) return undefined;
  const close = value[made[0].length] === "(" ? matchingParen(value, made[0].length) : made[0].length - 1;
  return close >= 0 && /^\s*(?:$|[)};]|then\b)/.test(value.slice(close + 1)) ? made[1] : undefined;
}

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
    // `player.rank }`: a closing line that holds the block's last statement is the block's.
    const before = close !== undefined ? text.slice(text.lastIndexOf("\n", close) + 1, close) : /^(.*?)\bend\b/.exec(rowOf.get(closer) ?? "")?.[1];
    put(names, from, closer === line || (sameLine && closer === from) || before?.trim() ? closer : closer - 1);
  };
  const rowStart: number[] = [];
  for (let k = 0, at = 0; k < code.length; k++) { rowStart.push(at); at += code[k]!.length + 1; }
  const rowOf = new Map(code.map((row, k) => [body[k]![0], row]));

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
    // The collection is read before the names are bound; a body on the same line comes after.
    const loop = /^\s*for\s+(.+?)\s+in\s(.*)$/.exec(row);
    if (loop) put(listNames(loop[1]!), /(?:\bdo\b|;)\s*\S/.test(loop[2]!) ? line : line + 1);
    if (!row.includes("=")) return;
    // `match => { player: }` as a statement; an entry of a hash written over lines stands beside a `,` or under its opener.
    const rightward = /^\s*@?[a-z_][\w.]*(?:\([^()]*\))?\s*=>\s*/.exec(row);
    if (rightward && !/[,{([]$/.test(before) && !row.trimEnd().endsWith(",")) put(patternNames(patternText(text.slice(start + rightward[0].length, start + rightward[0].length + MAX_LIST))), line);
    const rescued = /\brescue\b(?:\s+((?:::)?[A-Z][\w:]*)(?=\s*=>))?[^#]*=>\s*([a-z_]\w*)/.exec(row);
    if (rescued) out.push({ name: rescued[2]!, from: line, to: END, kind: "scope", ...(rescued[1] ? { type: rescued[1] } : {}) });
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
      const value = row.slice(m.index + m[0].length).trimStart();
      if (sameObject(m[1]!, value)) continue;
      if (head.trim()) {
        if (several && m.index <= first) continue;
        const constructs = constructedWhole(value);
        out.push({ name: m[1]!, from: line, to: END, kind: "scope", ...(constructs ? { constructs } : {}) });
      }
      else put([m[1]!], line + 1, END, "assign");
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

/** The names a body's rebindings may take a type from: its parameters, and the locals `fn.localTypes` types so far. */
export function typedNames(fn: FunctionInfo): { formals: ReadonlySet<string>; locals: ReadonlySet<string> } {
  const formals = new Set(fn.params.map((p) => p.name));
  return { formals, locals: new Set((fn.localTypes ?? []).filter((l) => !l.field && !formals.has(l.name) && (l.type || l.from || l.qualifier)).map((l) => l.name)) };
}

/** The name a call is written on: `player` of `player.rank`, `@player.rank` and a bare `player`. */
const callHead = (c: CallInfo): string => c.name.split(".", 1)[0]!.replace(/^@/, "");

/** Whether `markRebound` has a call to judge: one on a parameter's or a typed local's name that states no type of its own. */
export function hasRebindableCall(fn: FunctionInfo, names: ReturnType<typeof typedNames>): boolean {
  return fn.calls.some((c) => !c.receiverType && (names.formals.has(callHead(c)) || names.locals.has(callHead(c))));
}

/**
 * Marks the calls on a parameter's or a typed local's name that stand where the body binds the name anew
 * (`CallInfo.boundLocally`): the stated type is not theirs. The name keeps it everywhere else (`club.save` above
 * `clubs.each { |club| … }`): a call row stands for every site of its name, so where the first site is rebound and a
 * later one is not, that one gets a row of its own. A local assigned again after the rebinding (`player = Player.new`)
 * is what it was typed as.
 */
export function markRebound(fn: FunctionInfo, rebindings: readonly Rebinding[], names: ReturnType<typeof typedNames>, body: Body): void {
  if (rebindings.length === 0) return;
  // `if (player = Player.new("b"))` on a `player` that already is one: nothing changes.
  const stated = (name: string): string[] => [
    ...fn.params.filter((p) => p.name === name).map((p) => p.type ?? ""),
    ...(fn.localTypes ?? []).filter((l) => l.name === name && !l.field).map((l) => l.type),
  ];
  const mine = rebindings.filter((r) => (names.formals.has(r.name) || names.locals.has(r.name))
    && !(r.constructs && stated(r.name).every((type) => type === r.constructs)));
  const scopes = mine.filter((r) => r.kind === "scope");
  const assigns = mine.filter((r) => r.kind === "assign");
  if (scopes.length === 0) return;
  const scopesAt = (name: string, line: number): Rebinding[] => scopes.filter((r) => r.name === name && line >= r.from && line <= r.to);
  const reboundAt = (name: string, line: number): boolean => scopesAt(name, line)
    .some((r) => !(names.locals.has(name) && assigns.some((a) => a.name === name && a.from > r.from && a.from <= line)));
  const free: CallInfo[] = [];
  const freed = new Set<string>();
  for (const c of fn.calls) {
    const dot = c.name.indexOf(".");
    const head = callHead(c);
    if (c.receiverType || !(names.formals.has(head) || names.locals.has(head)) || !reboundAt(head, c.line - 1)) continue;
    if (dot >= 0 && !freed.has(c.name)) {
      freed.add(c.name);
      const site = laterSite(c.name.slice(dot + 1), head, body, c.line - 1, (line) => !reboundAt(head, line));
      if (site !== undefined && !fn.calls.some((o) => o.name === c.name && o.line === site + 1)) free.push({ ...c, line: site + 1 });
    }
    const type = scopesAt(head, c.line - 1).sort((a, b) => b.from - a.from)[0]?.type;
    if (type && dot >= 0 && c.name.indexOf(".", dot + 1) < 0) {
      c.receiverType = type;
      continue;
    }
    c.boundLocally = true;
    if (names.locals.has(head)) c.receiverUntyped = true;
  }
  for (const c of free) {
    delete c.column;
    fn.calls.push(c);
  }
}

/** The first line after `from` that `wanted` accepts and that writes `head.member` for a `member` of one name. */
function laterSite(member: string, head: string, body: Body, from: number, wanted: (line: number) => boolean): number | undefined {
  if (!/^\w+[?!]?$/.test(member)) return undefined;
  const spelled = [`${head}.${member}`, `${head}&.${member}`];
  for (const [line, text] of body) {
    if (line <= from || !wanted(line)) continue;
    const code = blankStringLiterals(text);
    for (const s of spelled) {
      const at = code.indexOf(s);
      if (at >= 0 && !/[\w.@$:]/.test(code[at - 1] ?? "") && !/[\w?!]/.test(code[at + s.length] ?? "")) return line;
    }
  }
  return undefined;
}
