import type { CallInfo, ClassInfo, FunctionInfo } from "../../../types/analysis.js";
import { extractCallsFromBody, type CallPattern } from "../shared/regex-base.js";

/** `describe "league" do`, `test "ranks", %{conn: conn} do`, `setup do`, `setup_all context do`, `test "x", do: park()`. */
const BLOCK_RE = /^(\s*)(describe|test|property|setup|setup_all)\b(?!\s*[:=,(]\s*[^"'\s])\s*(.*)$/;
const DO_END_RE = /(?:^|\s)do\s*(?:#.*)?$/;
const INLINE_RE = /,\s*do:\s/;
/** `test "x" do assert Clubs.park(1) end`: the whole block on its head's line. */
const ONE_LINE_RE = /\sdo\s+(?=\S)(.*?)\s+end\s*(?:#.*)?$/d;
const GATE_RE = /^\s*(?:describe|test|property|setup|setup_all)\b/;
const TITLE_RE = /^\(?\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)')/;

/**
 * `Repo.update!(cs)`, `build_club!(1)`: the baseline call matcher stops at a `?` or `!` ending the name, so these are
 * read here, named by their last two segments as the tree-sitter reading names a remote call.
 */
const BANG_CALL: CallPattern = {
  pattern: /\b((?:[A-Z]\w*\.)*(?:[a-z_]\w*\.)?[a-z_]\w*[?!])\s*\(/g,
  buildName: (m) => {
    const parts = m[1]!.split(".");
    return { name: parts.slice(-2).join("."), leafName: parts[parts.length - 1]! };
  },
};

/** The text with each string literal's characters blanked (same length), so a `do` or `end` inside a title is no keyword. */
function blankStrings(text: string): string {
  return text.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, (q) => " ".repeat(q.length));
}

/** A test module: a `_test.exs` / `_test.ex` file, or one that `use`s ExUnit. */
function isTestModule(lines: readonly string[], filePath: string): boolean {
  return /_test\.exs?$/.test(filePath) || lines.some((l) => /^\s*use\s+ExUnit\.(?:Case|CaseTemplate)\b/.test(l));
}

/** The statement so far goes on: an open string, a trailing comma or backslash, an open bracket. */
function continues(text: string): boolean {
  const code = text.replace(/"(?:[^"\\]|\\.)*"/g, '""').replace(/'(?:[^'\\]|\\.)*'/g, "''").replace(/#.*$/, "").trimEnd();
  if (code.includes('"') || /[,\\]$/.test(code)) return true;
  let depth = 0;
  for (const ch of code) depth += "([{".includes(ch) ? 1 : ")]}".includes(ch) ? -1 : 0;
  return depth > 0;
}

/** A block head written over several lines (`test "x",\n %{conn: conn}\n do`): the text joined up to its `do`, and the line it ends on. */
function joinedHead(lines: readonly string[], i: number, rest: string): { rest: string; end: number } {
  let cur = rest;
  let j = i;
  while (!DO_END_RE.test(cur) && !INLINE_RE.test(cur) && !ONE_LINE_RE.test(blankStrings(cur)) && j - i < 8 && j + 1 < lines.length) {
    const next = (lines[j + 1] ?? "").trim();
    if (!continues(cur) && !/^do\b/.test(next)) break;
    j++;
    cur = `${cur} ${next}`;
  }
  return { rest: cur, end: j };
}

/**
 * ExUnit's blocks as functions of the test module (`FunctionInfo.testCase`, the shape of RSpec's): a test file declares
 * no `def` for `test "parks" do … end`, so without them its calls belong to no function and nothing links. Each
 * `describe` is a suite, each `test` / `property` a case, each `setup` / `setup_all` a hook, named by its title path
 * (`describe › test`), with the calls its own lines make (a `describe`'s `setup` and tests are not its own lines). A
 * block's end is the first later `end` at its own indent; a one-line `test "x", do: expr` is its line from `do:` on.
 * No subject is ever read from the module's name. The calls are the regex scan's plus, when the file was parsed, the parse's
 * (`parsedCalls`: remote calls written without parentheses, `club |> Clubs.park`).
 */
export function attachExUnitTests(lines: readonly string[], classes: ClassInfo[], filePath: string, callLines: readonly string[], parsedCalls?: readonly CallInfo[]): void {
  if (!classes.length || !lines.some((l) => GATE_RE.test(l)) || !isTestModule(lines, filePath)) return;
  interface Block { start: number; headEnd: number; end: number; kind: "suite" | "case" | "hook"; title: string; indent: number; inline: number; parent: Block | null; }
  const blocks: Block[] = [];
  const stack: Block[] = [];
  let open: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i] ?? "";
    // A line inside a triple-quoted heredoc is text.
    const wasOpen: boolean = open !== null;
    const marker: string | null = open ?? (text.includes('"""') ? '"""' : text.includes("'''") ? "'''" : null);
    if (marker && text.split(marker).length % 2 === 0) open = wasOpen ? null : marker;
    if (wasOpen) continue;
    while (stack.length && stack[stack.length - 1]!.end < i) stack.pop();
    const m = BLOCK_RE.exec(text);
    if (!m) continue;
    const word = m[2]!;
    const head = joinedHead(lines, i, m[3] ?? "");
    const rest = head.rest;
    const inlineAt = head.end === i ? INLINE_RE.exec(rest) : null;
    const opens = DO_END_RE.test(rest);
    // `test "x" do expr end`: an inline block whose body starts after its `do`.
    const oneLine = !opens && !inlineAt && head.end === i ? ONE_LINE_RE.exec(blankStrings(rest)) : null;
    if (!opens && !inlineAt && !oneLine) continue;
    const bodyAt = inlineAt ? inlineAt.index + inlineAt[0].length : oneLine ? oneLine.indices![1]![0] : -1;
    const kind = word === "describe" ? "suite" : word === "test" || word === "property" ? "case" : "hook";
    const named = TITLE_RE.exec(rest);
    const title = named ? (named[1] ?? named[2] ?? "").replace(/\s+/g, " ").trim() : kind === "hook" ? word : "";
    if (!title) continue;
    const indent = m[1]!.length;
    let end = i;
    if (bodyAt < 0) {
      end = -1;
      for (let j = head.end + 1; j < lines.length; j++) {
        const t = lines[j] ?? "";
        if (/^\s*end\b/.test(t) && t.length - t.trimStart().length === indent) { end = j; break; }
      }
      if (end < 0) continue;
    }
    const block: Block = {
      start: i,
      headEnd: head.end,
      end,
      kind,
      title,
      indent,
      inline: bodyAt >= 0 ? text.length - rest.length + bodyAt : -1,
      parent: stack[stack.length - 1] ?? null,
    };
    blocks.push(block);
    if (end > i) stack.push(block);
  }
  if (!blocks.length) return;
  const pathOf = (b: Block): string[] => (b.parent ? [...pathOf(b.parent), b.parent.title] : []);
  // A block's own lines: its range less its opening line and its nested blocks' lines.
  const range = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, k) => from + k);
  const owned = new Map<Block, Set<number>>();
  for (const b of blocks) owned.set(b, new Set<number>(b.end > b.start ? range(b.start, b.headEnd) : []));
  for (const c of blocks) {
    if (!c.parent) continue;
    const set = owned.get(c.parent)!;
    for (let i = c.start; i <= c.end; i++) set.add(i);
  }
  // A `def` / `defp` written inside a block owns its lines (a helper in a `describe`), never the block.
  const defs = classes.flatMap((c) => c.methods.filter((m) => !m.testCase));
  for (const b of blocks) {
    const set = owned.get(b)!;
    for (const f of defs) if (f.line - 1 > b.headEnd && f.endLine - 1 <= b.end) for (let i = f.line - 1; i <= f.endLine - 1; i++) set.add(i);
  }
  // The parse's calls by line, each with its place in the list (a block reads them in that order).
  const parsedByLine = new Map<number, Array<{ call: CallInfo; at: number }>>();
  (parsedCalls ?? []).forEach((call, at) => {
    const row = parsedByLine.get(call.line - 1);
    if (row) row.push({ call, at });
    else parsedByLine.set(call.line - 1, [{ call, at }]);
  });
  const parsedOn = (from: number, to: number): CallInfo[] => {
    const found: Array<{ call: CallInfo; at: number }> = [];
    for (let i = from; i <= to; i++) {
      const row = parsedByLine.get(i);
      if (row) found.push(...row);
    }
    return found.sort((x, y) => x.at - y.at).map((f) => f.call);
  };
  const body: string[] = new Array<string>(lines.length);
  const hooks = new Map<string, number>();
  for (const b of blocks) {
    let owner: ClassInfo | undefined;
    for (const cls of classes) if (cls.line <= b.start + 1 && b.end + 1 <= cls.endLine && (!owner || cls.line > owner.line)) owner = cls;
    if (!owner) continue;
    const skip = owned.get(b)!;
    // The lines the scan reads: the block's own, the others blank so its calls are its own.
    for (let i = b.start; i <= b.end; i++) body[i] = skip.has(i) && b.end > b.start ? "" : callLines[i] ?? "";
    const scanned = b.inline >= 0
      ? extractCallsFromBody(body, b.start, b.start, ["#"], [BANG_CALL], { line: b.start, column: b.inline })
      : extractCallsFromBody(body, b.start, b.end + 1, ["#"], [BANG_CALL]);
    // The parse's calls on the block's own lines, those the scan did not name there (`Repo.insert! changeset`);
    // a name is kept once per block, as the scan keeps it. The scan's own array stays the block's: the calls held
    // back for a receiver's type are keyed on it.
    const seen = new Set(scanned.map((c) => c.name));
    for (const c of parsedOn(b.start, b.end)) {
      if (seen.has(c.name) || !(b.inline >= 0 ? c.column === undefined || c.column >= b.inline : !skip.has(c.line - 1))) continue;
      seen.add(c.name);
      scanned.push(c);
    }
    const path = pathOf(b);
    // A second `setup` in one scope is a hook of its own: named for its line, as RSpec names an untitled example.
    let title = b.title;
    if (b.kind === "hook") {
      const key = `${path.join("\0")}\0${b.title}`;
      const seen = hooks.get(key) ?? 0;
      hooks.set(key, seen + 1);
      if (seen) title = `${b.title} at line ${b.start + 1}`;
    }
    const fn: FunctionInfo = {
      name: [...path, title].join(" › "),
      params: [],
      returnType: null,
      isAsync: false,
      isExported: false,
      decorators: [],
      calls: scanned,
      line: b.start + 1,
      endLine: b.end + 1,
      testCase: { title, path, kind: b.kind },
    };
    owner.methods.push(fn);
  }
}
