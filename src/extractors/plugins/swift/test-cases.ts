import type { ClassInfo, FunctionInfo } from "../../../types/analysis.js";

/**
 * The functions Swift's two test frameworks run, stated on a file's functions (`FunctionInfo.testCase`):
 * - XCTest: in a class that extends `XCTestCase` (or a `…TestCase` base, or any class of a file importing `XCTest`
 *   that extends something this file cannot follow), a non-private `test*` method with no parameters is a case;
 *   `setUp`, `tearDown`, `setUpWithError` and `tearDownWithError` are hooks.
 * - Swift Testing: a function (free, or a type's method) with an `@Test` attribute on its line or the attribute lines
 *   right above it is a case, titled by its name and nested under the type that holds it.
 * Any other function — a helper, a `testimony()` of a production type — stays unmarked. A file is read only when it
 * imports `XCTest` or `Testing`, which is what a test file does and a production file does not.
 */

const FRAMEWORK_IMPORT = /^\s*(?:@\w+\s+)*import\s+(?:XCTest|Testing)\b/;
/** A base class that makes the class an XCTest case. */
const TEST_CASE_BASE = /(?:^|\.)\w*TestCase$/;
const XCTEST_HOOKS: ReadonlySet<string> = new Set(["setUp", "tearDown", "setUpWithError", "tearDownWithError"]);
const TEST_ATTRIBUTE = /(?:^|\s)@Test\b/;
const PRIVATE_DECL = /\b(?:private|fileprivate)\s+(?:(?:static|final|override|nonisolated|@\w+)\s+)*func\b/;

/**
 * Whether the `@Test` attribute is on the function's own line (before `func`) or among the attribute lines right above
 * it: the walk goes up through stacked attributes and through the lines of a multi-line one (`@Test(arguments: [ … ])`),
 * counting brackets from the bottom, and ends at the first line that is neither.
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
      if (!text.startsWith("@")) return false;
      if (TEST_ATTRIBUTE.test(text)) return true;
    }
  }
  return false;
}

/** Marks the cases and hooks of one file's free functions and classes, in place. */
export function markSwiftTests(lines: readonly string[], functions: readonly FunctionInfo[], classes: readonly ClassInfo[]): void {
  if (!lines.some((l) => FRAMEWORK_IMPORT.test(l))) return;
  for (const fn of functions) {
    if (fn.name.includes(".") || fn.name.startsWith("<")) continue;
    if (hasTestAttribute(lines, fn)) fn.testCase = { title: fn.name, path: [], kind: "case" };
  }
  const cases = new Set(classes.filter((c) => !c.extension && (TEST_CASE_BASE.test(c.extends ?? "") || c.implements.some((b) => TEST_CASE_BASE.test(b)))).map((c) => c.name));
  const declared = new Set(classes.filter((c) => !c.extension).map((c) => c.name));
  const xctestFile = lines.some((l) => /^\s*(?:@\w+\s+)*import\s+XCTest\b/.test(l));
  for (const cls of classes) {
    // `extension MatchTests { func testX() }` adds cases to a test class (of this file, or of another one in an XCTest file).
    const xctest = cases.has(cls.name) || (!cls.extension && (TEST_CASE_BASE.test(cls.extends ?? "") || cls.implements.some((b) => TEST_CASE_BASE.test(b)))) || (!!cls.extension && xctestFile && !declared.has(cls.name));
    for (const m of cls.methods) {
      if (m.testCase) continue;
      if (hasTestAttribute(lines, m)) m.testCase = { title: m.name, path: [cls.name], kind: "case" };
      else if (xctest && XCTEST_HOOKS.has(m.name)) m.testCase = { title: m.name, path: [cls.name], kind: "hook" };
      else if (xctest && /^test/.test(m.name) && m.params.length === 0 && !PRIVATE_DECL.test(lines[m.line - 1] ?? "")) m.testCase = { title: m.name, path: [cls.name], kind: "case" };
    }
  }
}
