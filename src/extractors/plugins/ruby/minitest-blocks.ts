import type { ClassInfo, FunctionInfo } from "../../../types/analysis.js";
import type { CallPattern } from "../shared/regex-base.js";
import { rubyBlockEndsOf, rubyCallLinesOf, rubyCodeLinesOf } from "./blocks.js";
import { callsOver } from "./rspec.js";

/**
 * Rails' and Minitest's block tests as functions of their test class (`FunctionInfo.testCase`, the shape of RSpec's and
 * ExUnit's). `class CarTest < ActiveSupport::TestCase` declares `test "parks the car" do … end` and `setup do … end`,
 * which are no `def`: without a function per block the calls inside belong to nothing, and Rails' autoload means the
 * file has no `require` either, so the model the test drives read untested. A `test` block is a case, `setup` /
 * `teardown` a hook, named by its title; the calls are the block's own lines'. Never a subject from the class's name
 * (`CarTest` → `Car`).
 *
 * Read only in a test class (its superclass or name ends in `Test` / `TestCase`, or the file sits in a test folder or
 * is `*_test.rb`) and only at the class's own level: a `test "x" do` inside a method of production code is a call.
 */

const HEAD = /^\s*(test|setup|teardown)\b\s*\(?\s*(?:(["'])((?:(?!\2)[^\\]|\\.)*)\2)?\s*\)?\s*do\b(?:\s*\|[^|]*\|)?(.*)$/;
const GATE = /^\s*(?:test|setup|teardown)\b/;
const TEST_CLASS = /(?:^|::)\w*Test(?:Case)?$/;
const TEST_PATH = /(?:^|\/)(?:tests?|spec)\/|_test\.rb$/;

export function attachMinitestBlocks(lines: readonly string[], classes: ClassInfo[], filePath: string, callPatterns: CallPattern[]): void {
  if (!classes.length || !lines.some((l) => GATE.test(l))) return;
  const inTestFolder = TEST_PATH.test(filePath);
  const code = rubyCallLinesOf(lines);
  const heads = rubyCodeLinesOf(lines);
  const ends = rubyBlockEndsOf(lines);
  const hooks = new Map<string, number>();
  const titles = new Map<string, number>();
  const added = new Map<ClassInfo, FunctionInfo[]>();
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i]!;
    if (!GATE.test(text) || !text.includes("do")) continue;
    const m = HEAD.exec(text);
    if (!m) continue;
    const word = m[1]!;
    // The head must be code, not a line inside a heredoc or a string.
    if (!GATE.test(heads[i]!)) continue;
    if (word === "test" && m[3] === undefined) continue;
    let owner: ClassInfo | undefined;
    for (const cls of classes) if (cls.line <= i + 1 && i + 1 <= cls.endLine && (!owner || cls.line > owner.line)) owner = cls;
    if (!owner || !(TEST_CLASS.test(owner.name) || (owner.extends !== null && TEST_CLASS.test(owner.extends)) || inTestFolder)) continue;
    // A block inside a method (a production `test "x" do` helper call) is no test of the class.
    if (owner.methods.some((f) => !f.testCase && f.line <= i + 1 && i + 1 <= f.endLine)) continue;
    const end1 = ends.get(i);
    const end = end1 !== undefined ? end1 - 1 : i;
    const owned = new Set<number>(end > i ? [i] : []);
    const calls = callsOver(code, i, end, owned, ["#"], callPatterns, undefined);
    // On a one-line block the registration is on the scanned line.
    // Removed in place: the member calls held back for a receiver's type are kept against this array.
    for (let k = calls.length - 1; k >= 0; k--) if (calls[k]!.line === i + 1 && calls[k]!.name === word) calls.splice(k, 1);
    const kind = word === "test" ? "case" : "hook";
    let title = word === "test" ? (m[3] ?? "").replace(/\s+/g, " ").trim() : word;
    if (!title) continue;
    // A title written twice in one class is a second function of its own: named for its line, as a second hook is.
    const titleKey = `${owner.name}\0${kind}\0${title}`;
    const written = titles.get(titleKey) ?? 0;
    titles.set(titleKey, written + 1);
    if (written && kind === "case") title = `${title} at line ${i + 1}`;
    const path: string[] = [];
    if (kind === "hook") {
      const key = `${owner.name}\0${word}`;
      const seen = hooks.get(key) ?? 0;
      hooks.set(key, seen + 1);
      if (seen) title = `${word} at line ${i + 1}`;
    }
    const fn: FunctionInfo = {
      name: title,
      params: [],
      returnType: null,
      isAsync: false,
      isExported: false,
      decorators: [],
      calls,
      line: i + 1,
      endLine: end + 1,
      testCase: { title, path, kind },
    };
    const list = added.get(owner);
    if (list) list.push(fn);
    else added.set(owner, [fn]);
  }
  for (const [cls, fns] of added) cls.methods.push(...fns);
}
