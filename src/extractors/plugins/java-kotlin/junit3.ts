import type { FunctionInfo } from "../../../types/analysis.js";

/** The Java methods declared `static`, kept off the output: JUnit 3 runs instance methods only. */
export const staticMethods = new WeakSet<FunctionInfo>();

/** The JUnit 3 base itself, spelled bare or qualified. */
const JUNIT3_BASE = /^(?:junit\.framework\.)?TestCase$/;
/** A project base class of another file (`AbstractClubTestCase`, `LeagueTest`): the name says it is a test base. */
const PROJECT_BASE = /(?:^|\.)\w*Test(?:Case)?$/;
/** A file written against JUnit 4/5 or TestNG runs `@Test` methods, never `test*` names. */
const ANNOTATION_RUNNER = /\b(?:org\.junit|org\.testng)\b/;

/**
 * JUnit 3's cases and hooks: a class extending `junit.framework.TestCase` runs every public no-argument `void` method named
 * `test*`, around `setUp`/`tearDown`. A base class of another file cannot be read from here, so one named `*Test` or `*TestCase`
 * stands for it — only in a file that imports no JUnit 4/5 or TestNG, and never a class that already carries an annotation
 * case. A base of any other name earns the marks on a guess (`testCase.inherited`) that core confirms from the class graph. Core drops the marks of a production file (a `*TestCase` that is no JUnit class), so a mark stays a statement about test code.
 */
export function markJUnit3Tests(methods: readonly FunctionInfo[], className: string, extendsName: string | null, fileText: () => string): void {
  if (!extendsName) return;
  const direct = JUNIT3_BASE.test(extendsName);
  const named = PROJECT_BASE.test(extendsName);
  if (!direct && (methods.some((m) => m.testCase) || ANNOTATION_RUNNER.test(fileText()))) return;
  // Any other class name may be a test base of another file (`LeagueCase`, `ReplicationRun`): the marks wait for core to read its ancestors.
  const guess = !direct && !named;
  for (const fn of methods) {
    if (fn.testCase || fn.params.length > 0 || fn.abstract || staticMethods.has(fn)) continue;
    const returnsNothing = fn.returnType === null || fn.returnType === "void" || fn.returnType === "Unit";
    const kind = /^test/.test(fn.name) && returnsNothing && fn.visibility === "public" ? "case"
      : (fn.name === "setUp" || fn.name === "tearDown") && returnsNothing ? "hook" : null;
    if (kind) fn.testCase = { title: fn.name, path: [className], kind, ...(guess ? { inherited: true as const } : {}) };
  }
}
