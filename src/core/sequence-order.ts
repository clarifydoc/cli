/**
 * The call sites of one function body in the order they run, read off its
 * source text: `save(build(make()))` is make, build, save — an argument before
 * the call receiving it, a chain left to right — because a call finishes where
 * its parentheses close. The extractors keep one row per callee and the linker
 * one link per caller and callee, so a repeat of a call, or the order of
 * several calls on one line, is not in them; the text is.
 *
 * On demand, like the sequence itself; the links say what each name reaches,
 * this says where and in which order the body spells it.
 */

import type { LanguageRegexControlFlowSpec } from "../types/language-plugin.js";
import { manifestFor, regexControlFlowFor } from "../extractors/registry.js";
import { escapeRegex } from "../extractors/plugins/shared/path-utils.js";
import { blankNonCode } from "./control-flow-regex.js";

/**
 * How a language writes comments and strings, for blanking them before call sites are read: the regex
 * control-flow spec when the plugin has one, else its doc-comment syntax (the manifest knows `#` from `//`),
 * else the C-family default.
 */
export function blankSpecFor(language: string | undefined): LanguageRegexControlFlowSpec | undefined {
  if (!language) return undefined;
  const own = regexControlFlowFor(language);
  if (own) return own;
  const docs = manifestFor(language as never)?.docComments;
  if (!docs?.line) return undefined;
  return {
    lineComments: docs.line,
    blockComment: docs.block?.length ? ([...docs.block.at(-1)!] as [string, string]) : ["", ""],
    multilineStrings: docs.docstring === true,
  } as unknown as LanguageRegexControlFlowSpec;
}

/** What joins a member to its receiver in a language that says so (`LanguagePluginManifest.memberJoints`). */
export const memberJointsOf = (language: string | undefined): readonly string[] | undefined => (language ? manifestFor(language as never)?.memberJoints : undefined);

const DEFAULT_BLANK = {} as LanguageRegexControlFlowSpec;

export interface CallSite {
  /** The name before the `(`. */
  name: string;
  line: number;
  column: number;
  /** Where the receiver chain of the call starts (`line` and `column` for a bare call): the place its call row states. */
  startLine: number;
  startColumn: number;
  /** Where the call finishes (its closing parenthesis): the order a call runs in. */
  endLine: number;
  endColumn: number;
  /** The call is awaited (`await save()`, `save().await`). */
  awaited: boolean;
  /** A bare name after `{` or `,` with a block after its arguments: a method of an object literal (`{ goals(n) { … } }`), or a call handed a block. */
  beforeBlock: boolean;
  /** A bare name with a block after its arguments (`goals(n) { … }`, `goals(n): number {`): a declaration, or a call handed a block. */
  block: boolean;
  /** The call as written up to its name, receiver chain included, strings blanked (`repo.find(id).load`); undefined where the receiver is not read. */
  written(): string | undefined;
  /** What stands between its brackets, strings blanked; of a generated argument only its start (`LONGEST_CHAIN`). */
  handed(): string;
  /** The text right after its closing parenthesis, a line's worth. */
  after(): string;
}

const IDENT = /[\w$]/;

/** Characters a receiver chain may hold to be read back as written: a longer one is generated, and comparing them all is not worth its time. */
export const LONGEST_CHAIN = 4000;

/** What ends the text before a member: one of the joints of its language, a `.` with the marks written before it (`?.`, `!!.`, `&.`) and never one of `..`. */
const jointEnd = (joints: readonly string[] = [".", "::"]): RegExp => new RegExp(`(?:${joints.map((j) => (j === "." ? "(?:\\?|!!?|&)?(?<!\\.)\\." : escapeRegex(j))).join("|")})$`);

/** The longest text between `<` and `>` read as type arguments. */
const LONGEST_TYPES = 200;

/** Where the type arguments that end before `end` open, right behind a name or a joint (`Maker<Card>`, `Maker::<Card>`, `maker.<Card>make`); undefined for a comparison or an arrow. */
function typeArgumentsStart(t: string, end: number): number | undefined {
  let depth = 0;
  for (let k = end - 1; k > Math.max(0, end - LONGEST_TYPES); k--) {
    if (t[k] === ">" && !/[-=]/.test(t[k - 1]!)) depth++;
    else if (t[k] === "<" && --depth === 0) return /[\w$.]/.test(t[k - 1]!) || t.startsWith("::", k - 2) ? k : undefined;
    else if (!/[\w$\s.,:?*&<[\]]/.test(t[k]!) || t.startsWith("&&", k - 1)) return undefined;
  }
  return undefined;
}

/** What a member of an object literal is written after. A statement after another (`load(id) { … }` on a line of its own) is a call. */
const MEMBER_HEAD = /[{,]\s*(?:async\s+)?$/;

/** A block, after a result type or none; `a ? goals(1) : saves(2)) {` goes on with a call, no type. */
const BLOCK_NEXT = /^[ \t]*(?::[^\n{}();]*)?\{/;

/** How far after a call its next characters are read: a generated line may hold thousands of `a?b(1):c?b(2):…`. */
const NEXT = 200;

/**
 * The start of the receiver chain a call at `start` ends: `repo.find().load` → where `repo` begins; `unread`: where a
 * receiver that no name begins ends, which stands before that (`Club{}.goals`).
 */
function chainStart(t: string, start: number, joints: RegExp): { start: number; unread?: number } {
  const before = (end: number): number => {
    // A line goes on after a `\` that ends it (`League. \`).
    while (end > 0 && (/\s/.test(t[end - 1]!) || (t[end - 1] === "\\" && t[end] === "\n"))) end--;
    return end;
  };
  let i = start;
  for (;;) {
    let j = before(i);
    if (t[j - 1] === ">") j = typeArgumentsStart(t, j) ?? j;
    const joint = joints.exec(t.slice(Math.max(0, j - 3), j));
    if (!joint) return { start: i };
    j = before(j - joint[0].length);
    let bracket: number | undefined;
    while (j > 0 && (t[j - 1] === ")" || t[j - 1] === "]")) {
      let depth = 0;
      let k = j - 1;
      for (; k >= 0; k--) {
        if (t[k] === ")" || t[k] === "]") depth++;
        else if (t[k] === "(" || t[k] === "[") if (--depth === 0) break;
      }
      if (k < 0) return { start: i, unread: j };
      bracket = k;
      j = before(k);
    }
    const types = t[j - 1] === ">" ? typeArgumentsStart(t, j) : undefined;
    if (types !== undefined) j = t.startsWith("::", types - 2) ? types - 2 : types;
    const identEnd = j;
    while (j > 0 && IDENT.test(t[j - 1]!)) j--;
    if (j === identEnd && bracket === undefined) return { start: i, unread: j };
    i = j === identEnd ? bracket! : j;
  }
}

/** The call sites of lines `from`..`to` (1-based) of a file, in the order they finish; `joints`: what joins a member to its receiver (`memberJoints`). */
export function callSitesIn(lines: readonly string[], from: number, to: number, spec: LanguageRegexControlFlowSpec = DEFAULT_BLANK, joints?: readonly string[]): CallSite[] {
  const joint = jointEnd(joints);
  const slice = lines.slice(Math.max(0, from - 1), to);
  const text = blankNonCode(slice.join("\n"), spec);
  const starts: number[] = [];
  let off = 0;
  for (const l of slice) {
    starts.push(off);
    off += l.length + 1;
  }
  const where = (offset: number): { line: number; column: number } => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid]! <= offset) lo = mid;
      else hi = mid - 1;
    }
    return { line: from + lo, column: offset - starts[lo]! };
  };
  const sites: Array<CallSite & { key: number }> = [];
  const re = /([A-Za-z_$][\w$]*)[ \t]*\(/g;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const open = m.index + m[0].length - 1;
    let depth = 0;
    let close = text.length - 1;
    for (let k = open; k < text.length; k++) {
      if (text[k] === "(") depth++;
      else if (text[k] === ")" && --depth === 0) {
        close = k;
        break;
      }
    }
    const begin = where(m.index);
    const finish = where(close);
    // Awaited: the chain this call ends is introduced by `await` and nothing follows it in the chain.
    const { start: chain, unread } = chainStart(text, m.index, joint);
    const end = m.index + m[1]!.length;
    const written = () => (unread !== undefined || end - chain > LONGEST_CHAIN ? undefined : text.slice(chain, end));
    // An unread receiver starts somewhere before it ends: that says at least whether it is on another line.
    const start = where(unread === undefined ? chain : Math.max(0, unread - 1));
    let head = chain;
    while (head > 0 && /[\s(]/.test(text[head - 1]!)) head--;
    const before = text.slice(Math.max(0, head - "?await".length), head);
    const after = text.slice(close + 1);
    const awaited = (/(^|[^\w$.])await$/.test(before) && !/^\s*\??\.\s*[A-Za-z_$]/.test(after)) || /^\s*\.await\b/.test(after);
    const next = () => text.slice(close + 1, close + 1 + NEXT);
    const block = chain === m.index && BLOCK_NEXT.test(next());
    const beforeBlock = block && MEMBER_HEAD.test(text.slice(Math.max(0, chain - 80), chain));
    sites.push({ name: m[1]!, line: begin.line, column: begin.column, startLine: start.line, startColumn: start.column, beforeBlock, block, endLine: finish.line, endColumn: finish.column, awaited, written, handed: () => text.slice(open + 1, Math.min(close, open + 1 + LONGEST_CHAIN)), after: next, key: close });
  }
  return sites.sort((a, b) => a.key - b.key).map(({ key: _key, ...site }) => site);
}

/** A call name with its arguments left out: `repo.find(id).load` → `repo.find.load`; what a receiver in brackets holds stays (`(a ?? b).goals`). */
export function withoutArguments(callName: string): string {
  return /^\s*[([{]/.test(callName) ? callName : nameEnd(callName);
}

/** The end of a call name from after the last `joint` on, what stands in brackets left out; the whole name without `joint`. */
function nameEnd(callName: string, joint?: string): string {
  const parts: string[] = [];
  let depth = 0;
  let end = callName.length;
  let i = end - 1;
  for (; i >= 0; i--) {
    const ch = callName[i]!;
    if (ch === ")" || ch === "]" || ch === "}") {
      if (depth++ === 0) parts.push(callName.slice(i + 1, end));
    } else if (ch === "(" || ch === "[" || ch === "{") {
      if (depth === 0) parts.push(callName.slice(i + 1, end));
      depth = Math.max(0, depth - 1);
      end = i;
    } else if (depth === 0 && ch === joint) break;
  }
  if (depth === 0) parts.push(callName.slice(i + 1, end));
  return parts.reverse().join("");
}

/** The last name a call is written with: `repo.find(id).load` → `load`, `new Club` → `Club`. */
export function leafName(callName: string): string {
  return nameEnd(callName, ".").trim().replace(/^new\s+/, "");
}

/** A call name without the type arguments it ends with: `store.read<Club>` → `store.read`; `keeper->goals` has none. */
export function withoutTypeArguments(callName: string): string {
  if (!callName.endsWith(">")) return callName;
  let depth = 0;
  for (let i = callName.length - 1; i > 0; i--) {
    if (callName[i] === ">" && !/[-=]/.test(callName[i - 1]!)) depth++;
    else if (callName[i] === "<" && --depth === 0) return callName.slice(0, i);
  }
  return callName;
}

/** The identifier a call name ends with, whatever joins it to its receiver: `Club::rank` → `rank`, `save!` → `save`, `store.read<Club>` → `read`. */
export function plainLeaf(callName: string): string {
  const name = nameEnd(withoutTypeArguments(callName), ".");
  let end = name.length;
  while (end > 0 && !IDENT.test(name[end - 1]!)) end--;
  let start = end;
  while (start > 0 && IDENT.test(name[start - 1]!)) start--;
  return name.slice(start, end) || callName;
}
