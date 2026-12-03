import type { ClassInfo, FunctionInfo } from "../../../types/analysis.js";
import { pestCreated } from "./pest.js";
import { markerName, scopeTestMarks } from "../shared/test-attributes.js";

/** A class PHPUnit (or Pest's classic style, Laravel's and Symfony's bases) runs: it extends a `…Test` or `…TestCase`. */
const TEST_BASE = /(?:^|\\)\w*Test(?:Case)?$/;
const HOOKS: ReadonlySet<string> = new Set(["setUp", "tearDown", "setUpBeforeClass", "tearDownAfterClass", "__construct"]);
const DOCBLOCK_TEST = /(?:^|[\s*])@test\b/;

/**
 * PHPUnit's cases and hooks, stated on the methods of a class: a public `test*` method of a class extending a test
 * base, `setUp`/`tearDown` hooks of such a class, and any public method annotated `@test` in its docblock or
 * `#[Test]` — in any class, the annotation being the author's statement. A test class's `__construct` builds state its cases use, so it is a hook too. Each method comes with its docblock text (`doc`, null when none). A `testHelper` of a class that is no test class stays a helper.
 */
export function markPhpUnitTests(methods: ReadonlyArray<{ method: FunctionInfo; doc: string | null }>, className: string, extendsName: string | null): void {
  const testClass = extendsName !== null && TEST_BASE.test(extendsName);
  for (const { method: fn, doc } of methods) {
    if (fn.abstract) continue;
    const annotated = DOCBLOCK_TEST.test(doc ?? "") || fn.decorators.some((d) => markerName(d) === "Test");
    // PHPUnit runs public methods only; its hooks are protected.
    const runs = fn.isExported !== false;
    const kind = runs && (annotated || (testClass && /^test/.test(fn.name))) ? "case" : testClass && HOOKS.has(fn.name) ? "hook" : null;
    if (kind) fn.testCase = { title: fn.name, path: [className], kind };
  }
}

/**
 * The gate on a PHP file's marks, run by core with the test-file verdict: the class marks as everywhere, and in a production
 * file the Pest registrations (the functions `pest.ts` created, and no other) go — an `it()` helper a script declares is no test.
 */
export function scopePhpTestMarks(functions: FunctionInfo[], classes: ClassInfo[], isTestFile: boolean): void {
  scopeTestMarks(functions, classes, isTestFile);
  if (isTestFile) return;
  for (let i = functions.length - 1; i >= 0; i--) if (pestCreated.has(functions[i]!)) functions.splice(i, 1);
}
