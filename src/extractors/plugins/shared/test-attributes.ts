import type { FunctionInfo } from "../../../types/analysis.js";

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
