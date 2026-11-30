import type { ClassInfo, FunctionInfo } from "../../../types/analysis.js";
import { extractCallsFromBody, type CallPattern } from "../shared/regex-base.js";

/** `describe "league" do`, `test "ranks", %{conn: conn} do`, `setup do`, `setup_all context do`, `test "x", do: park()`. */
const BLOCK_RE = /^(\s*)(describe|test|property|setup|setup_all)\b(?!\s*[:=,(]\s*[^"'\s])\s*(.*)$/;
const DO_END_RE = /(?:^|\s)do\s*(?:#.*)?$/;
const INLINE_RE = /,\s*do:\s/;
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

/** A test module: a `_test.exs` / `_test.ex` file, or one that `use`s ExUnit. */
function isTestModule(lines: readonly string[], filePath: string): boolean {
  return /_test\.exs?$/.test(filePath) || lines.some((l) => /^\s*use\s+ExUnit\.Case\b/.test(l));
}

/**
 * ExUnit's blocks as functions of the test module (`FunctionInfo.testCase`, the shape of RSpec's): a test file declares
 * no `def` for `test "parks" do … end`, so without them its calls belong to no function and nothing links. Each
 * `describe` is a suite, each `test` / `property` a case, each `setup` / `setup_all` a hook, named by its title path
 * (`describe › test`), with the calls its own lines make (a `describe`'s `setup` and tests are not its own lines). A
 * block's end is the first later `end` at its own indent; a one-line `test "x", do: expr` is its line from `do:` on.
 * No subject is ever read from the module's name.
 */
export function attachExUnitTests(lines: readonly string[], classes: ClassInfo[], filePath: string, callLines: readonly string[]): void {
  if (!classes.length || !lines.some((l) => GATE_RE.test(l)) || !isTestModule(lines, filePath)) return;
  interface Block { start: number; end: number; kind: "suite" | "case" | "hook"; title: string; indent: number; inline: number; parent: Block | null; }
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
    const rest = m[3] ?? "";
    const inlineAt = INLINE_RE.exec(rest);
    const opens = DO_END_RE.test(rest);
    if (!opens && !inlineAt) continue;
    const kind = word === "describe" ? "suite" : word === "test" || word === "property" ? "case" : "hook";
    const named = TITLE_RE.exec(rest);
    const title = named ? (named[1] ?? named[2] ?? "").replace(/\s+/g, " ").trim() : kind === "hook" ? word : "";
    if (!title) continue;
    const indent = m[1]!.length;
    let end = i;
    if (!inlineAt) {
      end = -1;
      for (let j = i + 1; j < lines.length; j++) {
        const t = lines[j] ?? "";
        if (/^\s*end\b/.test(t) && t.length - t.trimStart().length === indent) { end = j; break; }
      }
      if (end < 0) continue;
    }
    const block: Block = {
      start: i,
      end,
      kind,
      title,
      indent,
      inline: inlineAt ? text.length - rest.length + inlineAt.index + inlineAt[0].length : -1,
      parent: stack[stack.length - 1] ?? null,
    };
    blocks.push(block);
    if (end > i) stack.push(block);
  }
  if (!blocks.length) return;
  const pathOf = (b: Block): string[] => (b.parent ? [...pathOf(b.parent), b.parent.title] : []);
  // A block's own lines: its range less its opening line and its nested blocks' lines.
  const owned = new Map<Block, Set<number>>();
  for (const b of blocks) owned.set(b, new Set<number>(b.end > b.start ? [b.start] : []));
  for (const c of blocks) {
    if (!c.parent) continue;
    const set = owned.get(c.parent)!;
    for (let i = c.start; i <= c.end; i++) set.add(i);
  }
  // A `def` / `defp` written inside a block owns its lines (a helper in a `describe`), never the block.
  const defs = classes.flatMap((c) => c.methods.filter((m) => !m.testCase));
  for (const b of blocks) {
    const set = owned.get(b)!;
    for (const f of defs) if (f.line - 1 > b.start && f.endLine - 1 <= b.end) for (let i = f.line - 1; i <= f.endLine - 1; i++) set.add(i);
  }
  for (const b of blocks) {
    let owner: ClassInfo | undefined;
    for (const cls of classes) if (cls.line <= b.start + 1 && b.end + 1 <= cls.endLine && (!owner || cls.line > owner.line)) owner = cls;
    if (!owner) continue;
    const skip = owned.get(b)!;
    // The lines the scan reads: the block's own, the others blank so its calls are its own.
    const body: string[] = new Array<string>(b.end + 1);
    for (let i = b.start; i <= b.end; i++) body[i] = skip.has(i) && b.end > b.start ? "" : callLines[i] ?? "";
    const calls = b.inline >= 0
      ? extractCallsFromBody(body, b.start, b.start, ["#"], [BANG_CALL], { line: b.start, column: b.inline })
      : extractCallsFromBody(body, b.start, b.end + 1, ["#"], [BANG_CALL]);
    const path = pathOf(b);
    const fn: FunctionInfo = {
      name: [...path, b.title].join(" › "),
      params: [],
      returnType: null,
      isAsync: false,
      isExported: false,
      decorators: [],
      calls,
      line: b.start + 1,
      endLine: b.end + 1,
      testCase: { title: b.title, path, kind: b.kind },
    };
    owner.methods.push(fn);
  }
}
