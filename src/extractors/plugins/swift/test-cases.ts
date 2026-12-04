import type { ClassInfo, FunctionInfo } from "../../../types/analysis.js";

/**
 * The functions Swift's two test frameworks run, stated on a file's functions (`FunctionInfo.testCase`):
 * - XCTest: in a class that reaches `XCTestCase` (a `…TestCase` base, or a class of this file that does), a non-private
 *   `test*` method with no parameters is a case; `setUp`, `tearDown`, `setUpWithError` and `tearDownWithError` are hooks.
 *   A class of an XCTest file extending a base this file does not declare gets the same marks as a guess
 *   (`testCase.inherited`), which core confirms from the class graph, as for the other languages. An `extension` of a
 *   class of the file reads like the class; one of an undeclared type counts when its name ends in `Tests`/`Test`/`TestCase`,
 *   else it is a guess too.
 * - Swift Testing: a function (free, or a type's method) with an `@Test` attribute on its line or among the attribute lines
 *   right above it is a case, titled by its name and nested under the type that holds it.
 * Any other function — a helper, a `testimony()` of a production type — stays unmarked. A file is read only when it
 * imports `XCTest` or `Testing`, which is what a test file does and a production file does not.
 */

const FRAMEWORK_IMPORT = /^\s*(?:@\w+\s+)*import\s+(?:XCTest|Testing)\b/;
const XCTEST_IMPORT = /^\s*(?:@\w+\s+)*import\s+XCTest\b/;
/** A base class that makes the class an XCTest case. */
const TEST_CASE_BASE = /(?:^|\.)\w*TestCase$/;
const XCTEST_HOOKS: ReadonlySet<string> = new Set(["setUp", "tearDown", "setUpWithError", "tearDownWithError"]);
const TEST_ATTRIBUTE = /(?:^|\s)@Test\b/;
const PRIVATE_DECL = /\b(?:private|fileprivate)\s+(?:(?:static|final|override|nonisolated|@\w+)\s+)*func\b/;

/** A line that is only attributes (`@Test`, `@Test("x", .tags(.a))`, the start of a multi-line one): no declaration follows them. */
function isAttributeLine(text: string): boolean {
  let rest = text;
  while (rest.startsWith("@")) {
    const name = /^@[\w.]+/.exec(rest)?.[0];
    if (!name) return false;
    rest = rest.slice(name.length).trimStart();
    if (rest.startsWith("(")) {
      let depth = 0;
      let k = 0;
      for (; k < rest.length; k++) {
        if (rest[k] === "(") depth++;
        else if (rest[k] === ")" && --depth === 0) { k++; break; }
      }
      rest = depth > 0 ? "" : rest.slice(k).trimStart();
    }
  }
  return rest === "";
}

/**
 * Whether the `@Test` attribute is on the function's own line (before `func`) or among the attribute lines right above
 * it: the walk goes up through stacked attributes and through the lines of a multi-line one (`@Test(arguments: [ … ])`),
 * counting brackets from the bottom, and ends at the first line that is not an attribute line (a one-line declaration with
 * its own `@Test` above is no attribute of the function below it).
 */
function hasTestAttribute(lines: readonly string[], fn: FunctionInfo): boolean {
  const own = lines[fn.line - 1] ?? "";
  if (TEST_ATTRIBUTE.test(own.slice(0, Math.max(own.indexOf("func"), 0)))) return true;
  let open = 0;
  for (let n = fn.line - 2; n >= 0 && n >= fn.line - 80; n--) {
    const text = (lines[n] ?? "").trim();
    if (open === 0 && (text === "" || text.startsWith("//"))) {
      if (text === "") return false;
      continue;
    }
    for (const ch of text) open += ch === ")" || ch === "]" ? 1 : ch === "(" || ch === "[" ? -1 : 0;
    if (open <= 0) {
      open = 0;
      if (!isAttributeLine(text)) return false;
      if (TEST_ATTRIBUTE.test(text)) return true;
    }
  }
  return false;
}

/** Marks the cases and hooks of one file's free functions and classes, in place. */
export function markSwiftTests(lines: readonly string[], functions: readonly FunctionInfo[], classes: readonly ClassInfo[]): void {
  let framework = false;
  let xctestFile = false;
  for (const l of lines) {
    if (!FRAMEWORK_IMPORT.test(l)) continue;
    framework = true;
    if (XCTEST_IMPORT.test(l)) { xctestFile = true; break; }
  }
  if (!framework) return;
  for (const fn of functions) {
    if (fn.name.includes(".") || fn.name.startsWith("<")) continue;
    if (hasTestAttribute(lines, fn)) fn.testCase = { title: fn.name, path: [], kind: "case" };
  }
  const named = classes.filter((c) => !c.extension);
  const declared = new Set(named.map((c) => c.name));
  // The classes of the file that reach `XCTestCase`, through any chain of the file's own classes.
  const xctest = new Set<string>();
  const bases = (c: ClassInfo): string[] => [...(c.extends ? [c.extends] : []), ...c.implements];
  for (let grew = true; grew;) {
    grew = false;
    for (const c of named) {
      if (xctest.has(c.name) || !bases(c).some((b) => TEST_CASE_BASE.test(b) || xctest.has(b))) continue;
      xctest.add(c.name);
      grew = true;
    }
  }
  for (const cls of classes) {
    // How sure the reading is: a class of the file that reaches XCTestCase is firm; a class extending a base of another
    // file, or an extension of a type of another file, is a guess core settles from the class graph.
    let guess = false;
    let isCase = xctest.has(cls.name);
    if (!isCase && xctestFile) {
      if (!cls.extension) {
        if (cls.extends && !declared.has(cls.extends)) { isCase = true; guess = true; }
      } else if (!declared.has(cls.name)) { isCase = true; guess = !/(?:Tests?|TestCase)$/.test(cls.name); }
    }
    const base = { path: [cls.name], ...(guess ? { inherited: true as const } : {}) };
    for (const m of cls.methods) {
      if (m.testCase) continue;
      if (hasTestAttribute(lines, m)) m.testCase = { title: m.name, path: [cls.name], kind: "case" };
      else if (isCase && XCTEST_HOOKS.has(m.name)) m.testCase = { title: m.name, kind: "hook", ...base };
      else if (isCase && /^test/.test(m.name) && m.params.length === 0 && !PRIVATE_DECL.test(lines[m.line - 1] ?? "")) m.testCase = { title: m.name, kind: "case", ...base };
    }
  }
}
