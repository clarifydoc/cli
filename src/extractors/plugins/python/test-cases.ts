import type { ClassInfo, FunctionInfo } from "../../../types/analysis.js";
import { FIXTURE_DECORATOR } from "./functions-classes.js";

/**
 * The functions pytest and unittest run, stated on a test file's functions (`FunctionInfo.testCase`):
 * a module function named `test_*` and a method `test_*` of a `Test*` class are cases (pytest's collection
 * rules), a method `test*` of a `unittest.TestCase` subclass — or of any class extending a base this file cannot follow — is one whatever the class is called, the
 * `setUp`/`setup_method` family and a `@pytest.fixture` are hooks (run for a test, never a test of their
 * own). Any other function of the file — a helper, a factory, a `check_*` — stays unmarked, so a reader that
 * names tests names none of them. Only a test file is read: pytest collects nothing else, and a
 * `test_connection()` of a production module is a function the code calls.
 */

/** pytest's `python_functions = test*`, narrowed to `test_x`, `testX` and `test`: `testing_helpers` is no test. */
const TEST_NAME = /^test(?:_|[A-Z0-9]|$)/;
/** unittest's `test*` method prefix (`testGoal`, `test_goal`), which the loader reads without the separator. */
const UNITTEST_NAME = /^test/;
/** A class pytest collects by its name. */
const TEST_CLASS = /^Test/;
/** A base class that makes the class a unittest case: `TestCase`, `unittest.TestCase`, `IsolatedAsyncioTestCase`, a framework's `APITestCase`. */
const TEST_CASE_BASE = /(?:^|\.)\w*TestCase$/;
/** The methods a runner calls around the cases. */
const HOOK_NAME = /^(?:setUp|tearDown|setUpClass|tearDownClass|setUpTestData|asyncSetUp|asyncTearDown|setup_method|teardown_method|setup_class|teardown_class|setup_module|teardown_module|setup_function|teardown_function|setup|teardown)$/;

const isFixture = (fn: FunctionInfo): boolean => fn.decorators.some((d) => FIXTURE_DECORATOR.test(d.trim()));

function mark(fn: FunctionInfo, kind: "case" | "hook", path: string[]): void {
  fn.testCase = { title: fn.name, path, kind };
}

/** Marks the cases and hooks of one test file's functions and classes, in place. */
export function markPythonTests(functions: readonly FunctionInfo[], classes: readonly ClassInfo[], isTestFile: boolean): void {
  if (!isTestFile) return;
  for (const fn of functions) {
    // A nested `def` or a lambda is reported by its own name too: only a module-level name is collected.
    if (fn.name.includes(".") || fn.name.startsWith("<")) continue;
    if (isFixture(fn)) mark(fn, "hook", []);
    else if (TEST_NAME.test(fn.name)) mark(fn, "case", []);
  }
  for (const cls of classes) {
    const unittest = TEST_CASE_BASE.test(cls.extends ?? "") || cls.implements.some((b) => TEST_CASE_BASE.test(b));
    // A class of a test file that extends something may reach `TestCase` through a base of the project (`BaseCase`),
    // which one file cannot follow: its `test*` methods are read as unittest's (a Django `TestCase` is the usual shape).
    const based = !!cls.extends || cls.implements.length > 0;
    // pytest does not collect a `Test*` class with an `__init__`; a unittest class is collected whatever it defines.
    if (!unittest && TEST_CLASS.test(cls.name) && !based && cls.methods.some((m) => m.name === "__init__")) continue;
    if (!unittest && !based && !TEST_CLASS.test(cls.name)) continue;
    const loader = unittest || based;
    for (const m of cls.methods) {
      if (isFixture(m) || HOOK_NAME.test(m.name)) mark(m, "hook", [cls.name]);
      else if (loader ? UNITTEST_NAME.test(m.name) : TEST_NAME.test(m.name)) mark(m, "case", [cls.name]);
    }
  }
}
