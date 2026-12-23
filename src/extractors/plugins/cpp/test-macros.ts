import type { FunctionInfo } from "../../../types/analysis.js";

/**
 * A C++ test is a macro the framework turns into a function: `TEST(ClubTest, Parks) { … }` (googletest) reads as a
 * free function named `TEST` whose two parameters are the suite and the test, `TEST_CASE("parks the car")`
 * (Catch2, doctest) as one whose parameter is the title. The reader makes the function, so the plugin states what it
 * is: a case, titled by the test or the string, in the suite the macro names. Only in a file the path rules call a
 * test file (`club_test.cc` beside `club.cc`, a `test/` folder).
 */

/** googletest: `(Suite, Test)`; a typed or fixture test names its suite the same way. */
const SUITE_AND_TEST: ReadonlySet<string> = new Set(["TEST", "TEST_F", "TEST_P", "TYPED_TEST", "TYPED_TEST_P"]);
/** Catch2 and doctest: `("title")` or `("title", "[tags]")`; a `Boost.Test` case is named by an identifier. */
const TITLE_ONLY: ReadonlySet<string> = new Set(["TEST_CASE", "SCENARIO", "BOOST_AUTO_TEST_CASE"]);
/** Catch2 `TEST_CASE_METHOD(Fixture, "title")`: the fixture is the suite. */
const FIXTURE_AND_TITLE = "TEST_CASE_METHOD";

/** Whether the test a macro of this name makes is a member of the class its first argument names. */
export function runsInFixture(macro: string): boolean {
  return macro === FIXTURE_AND_TITLE || (macro !== "TEST" && SUITE_AND_TEST.has(macro));
}

/** `"parks the car"` → `parks the car`; an identifier stays. */
function titleOf(typeText: string | null | undefined): string {
  const t = (typeText ?? "").trim();
  return /^"[^"]*"$/.test(t) ? t.slice(1, -1) : t;
}

/** Marks every test macro among `fns` (`FunctionInfo.testCase`), in place. */
export function markCppTests(fns: readonly FunctionInfo[]): void {
  for (const fn of fns) {
    if (fn.name.charCodeAt(0) < 65 || fn.name.charCodeAt(0) > 90) continue;
    const types = fn.params.map((p) => p.typeAsWritten ?? p.type);
    if (SUITE_AND_TEST.has(fn.name) && types.length === 2 && types.every(Boolean)) {
      fn.testCase = { title: titleOf(types[1]), path: [titleOf(types[0])], kind: "case" };
    } else if (fn.name === FIXTURE_AND_TITLE && types.length >= 2 && types[1]) {
      fn.testCase = { title: titleOf(types[1]), path: [titleOf(types[0])], kind: "case" };
    } else if (TITLE_ONLY.has(fn.name) && types.length >= 1 && types[0]) {
      fn.testCase = { title: titleOf(types[0]), path: [], kind: "case" };
    }
  }
}
