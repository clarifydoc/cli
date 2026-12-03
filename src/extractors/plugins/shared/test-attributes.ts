import type { ClassInfo, FunctionInfo } from "../../../types/analysis.js";

/**
 * A test framework's marker on a method — a Java/Kotlin annotation, a C# attribute — read from the decorators the
 * plugin already carries: `Test(expected = Boom.class)` → `Test`, `Xunit.Fact` → `Fact`, `TestCaseAttribute(1)` →
 * `TestCase`, `@org.junit.Test` → `Test`. The name only; its arguments stay in the decorator.
 */
export function markerName(decorator: string): string {
  const head = decorator.replace(/^[@\[\s]+/, "").split(/[(\s\]]/)[0] ?? "";
  const bare = head.slice(head.lastIndexOf(".") + 1);
  return bare.endsWith("Attribute") && bare.length > "Attribute".length ? bare.slice(0, -"Attribute".length) : bare;
}

/**
 * Marks each method a framework runs (`FunctionInfo.testCase`): a case when one of its markers is in `cases`, a hook when
 * one is in `hooks`; the suite path is the declaring class, the title the method's own name unquoted (a Kotlin
 * `` `scores twice` ``). A method without a marker is left alone — a helper beside the cases is not a case.
 */
export function markMarkedTests(methods: readonly FunctionInfo[], className: string, cases: ReadonlySet<string>, hooks: ReadonlySet<string>): void {
  for (const fn of methods) {
    if (!fn.decorators.length) continue;
    const markers = fn.decorators.map(markerName);
    const kind = markers.some((m) => cases.has(m)) ? "case" : markers.some((m) => hooks.has(m)) ? "hook" : null;
    if (kind) fn.testCase = { title: fn.name.replace(/^`|`$/g, ""), path: [className], kind };
  }
}

/**
 * The gate and the scope of a file's marks, run by core once the path rules have called the file a test file
 * (`AstExtractorHooks.testCases`): a method marked in a production file (a Spring `@Aspect`'s `@Before`) is no test hook, so the
 * marks go; in a test file a nested class (`@Nested`, a C# nested fixture) takes its owners' names ahead of its own, found by
 * line containment, so an outer class's `setUp` stands for the inner cases.
 */
export function scopeTestMarks(_functions: readonly FunctionInfo[], classes: readonly ClassInfo[], isTestFile: boolean): void {
  for (const cls of classes) {
    if (!cls.methods.some((m) => m.testCase)) continue;
    if (!isTestFile) {
      for (const m of cls.methods) delete m.testCase;
      continue;
    }
    const owners = classes.filter((o) => o !== cls && o.line <= cls.line && o.endLine >= cls.endLine && (o.line < cls.line || o.endLine > cls.endLine)).sort((a, b) => a.line - b.line);
    if (!owners.length) continue;
    const path = [...owners.map((o) => o.name), cls.name];
    for (const m of cls.methods) if (m.testCase) m.testCase.path = path;
  }
}

/**
 * The methods of a spec file's other classes stand for the spec: a file with marked cases credits only those, so a fake the cases
 * drive or a helper beside the spec is a hook of `host`, which its cases run through. A class `skip` names is left alone; a method
 * already marked, or one the reading made up, stays as it is.
 */
export function markSupportHooks(host: ClassInfo, classes: readonly ClassInfo[], skip: (cls: ClassInfo) => boolean): void {
  for (const cls of classes) {
    if (skip(cls)) continue;
    for (const m of cls.methods) if (!m.testCase && !m.synthetic) m.testCase = { title: m.name, path: [host.name], kind: "hook" };
  }
}
