import type { ClassInfo, FunctionInfo } from "../../../types/analysis.js";
import type { CallPattern } from "../shared/regex-base.js";
import { rubyBlockEndsOf, rubyCallLinesOf, rubyCodeLinesOf } from "./blocks.js";
import { callsOver } from "./rspec.js";
import { assignedFieldTypes, extractRubyLocalTypes } from "./di.js";
import { singularize } from "../shared/inflection.js";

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

/** The lines the methods of `cls` that are no test block cover, as sorted disjoint ranges: a block inside one is a call, not a test. */
function methodRanges(cls: ClassInfo): Array<[number, number]> {
  const spans = cls.methods.filter((f) => !f.testCase).map((f): [number, number] => [f.line, f.endLine]).sort((a, b) => a[0] - b[0]);
  const merged: Array<[number, number]> = [];
  for (const [from, to] of spans) {
    const last = merged[merged.length - 1];
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else merged.push([from, to]);
  }
  return merged;
}

/** Whether `line` falls inside one of the sorted disjoint `ranges`. */
function inRanges(ranges: ReadonlyArray<[number, number]>, line: number): boolean {
  let lo = 0;
  let hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const [from, to] = ranges[mid]!;
    if (line < from) hi = mid - 1;
    else if (line > to) lo = mid + 1;
    else return true;
  }
  return false;
}

export function attachMinitestBlocks(lines: readonly string[], classes: ClassInfo[], filePath: string, callPatterns: CallPattern[]): void {
  if (!classes.length || !lines.some((l) => GATE.test(l))) return;
  const inTestFolder = TEST_PATH.test(filePath);
  const code = rubyCallLinesOf(lines);
  const heads = rubyCodeLinesOf(lines);
  const ends = rubyBlockEndsOf(lines);
  const titles = new Map<string, number>();
  const added = new Map<ClassInfo, FunctionInfo[]>();
  // The heads come in line order: the classes are swept once, keeping those that have begun and not yet ended (the innermost is the owner; the earlier of two starting on one line wins).
  const byStart = classes.map((cls, index) => ({ cls, index })).sort((a, b) => a.cls.line - b.cls.line || a.index - b.index);
  let next = 0;
  let open: Array<{ cls: ClassInfo; index: number }> = [];
  const ranges = new Map<ClassInfo, Array<[number, number]>>();
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i]!;
    if (!GATE.test(text) || !text.includes("do")) continue;
    const m = HEAD.exec(text);
    if (!m) continue;
    const word = m[1]!;
    // The head must be code, not a line inside a heredoc or a string.
    if (!GATE.test(heads[i]!)) continue;
    if (word === "test" && m[3] === undefined) continue;
    while (next < byStart.length && byStart[next]!.cls.line <= i + 1) open.push(byStart[next++]!);
    open = open.filter((o) => o.cls.endLine >= i + 1);
    let best: { cls: ClassInfo; index: number } | undefined;
    for (const o of open) if (!best || o.cls.line > best.cls.line || (o.cls.line === best.cls.line && o.index < best.index)) best = o;
    const owner = best?.cls;
    if (!owner || !(TEST_CLASS.test(owner.name) || (owner.extends !== null && TEST_CLASS.test(owner.extends)) || inTestFolder)) continue;
    // A block inside a method (a production `test "x" do` helper call) is no test of the class.
    let inMethods = ranges.get(owner);
    if (!inMethods) ranges.set(owner, (inMethods = methodRanges(owner)));
    if (inRanges(inMethods, i + 1)) continue;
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
    // A hook's key holds its word, so the count is the one of the hooks of that word in the class.
    if (written) title = kind === "case" ? `${title} at line ${i + 1}` : `${word} at line ${i + 1}`;
    const path: string[] = [];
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
  let typedLines: string[] | undefined;
  for (const [cls, fns] of added) {
    typeBlocks((typedLines ??= fixtureLines(lines)), fns);
    cls.methods.push(...fns);
  }
}

/**
 * A fixture accessor read as a find: `@club = clubs(:arsenal)` / `club = clubs(:arsenal)` becomes `… = Club.find(0)` in a copy of
 * the source, so the assignment readers type the variable by the model the accessor is named after. Only a whole-statement
 * assignment of an accessor with one symbol argument; the calls themselves are read from the original lines.
 */
const FIXTURE_ASSIGN = /^(\s*@?[a-z_]\w*\s*=\s*)([a-z]\w*)\(\s*:\w+\s*\)\s*$/;
function fixtureLines(lines: readonly string[]): string[] {
  return lines.map((line) => {
    const m = line.includes("(:") ? FIXTURE_ASSIGN.exec(line) : null;
    const single = m ? singularize(m[2]!) : "";
    return m && single !== m[2] ? `${m[1]}${single.split("_").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join("")}.find(0)` : line;
  });
}

/**
 * The types a block states: its locals (`club = Club.new`) and the instance variables it assigns, plus those a `setup` block of the
 * class assigns (a hook runs before each case), unless the case assigns the variable itself.
 */
function typeBlocks(lines: readonly string[], fns: readonly FunctionInfo[]): void {
  const none: ReadonlySet<string> = new Set();
  const setup: NonNullable<FunctionInfo["localTypes"]> = [];
  for (const fn of fns) {
    if (fn.testCase?.kind !== "hook" || !fn.name.startsWith("setup")) continue;
    setup.push(...assignedFieldTypes(lines, fn, none));
  }
  for (const fn of fns) {
    const body = lines.slice(fn.line, Math.max(fn.line, fn.endLine - 1));
    const own = [...extractRubyLocalTypes(body, fn), ...assignedFieldTypes(lines, fn, none)];
    const inherited = fn.testCase?.kind === "case" ? setup.filter((t) => !own.some((o) => o.name === t.name)) : [];
    const all = [...own, ...inherited];
    if (all.length) fn.localTypes = all;
  }
}
