import type { ClassInfo } from "../../../types/analysis.js";

/**
 * Spock: a feature method is a method named by a string (`def "signs a player"() { given: … when: … then: … }`) of a class extending
 * `Specification`, and `setup`/`cleanup`/`setupSpec`/`cleanupSpec` run around the features. The reading already makes each a method with its
 * calls (the quoted name is its name); this states which are test cases (`FunctionInfo.testCase`). A spec is a class that extends
 * `Specification` (or one named `…Specification`) in a file importing `spock.`; a helper method named by an identifier, a quoted method
 * of any other class, and any file without the import are no cases.
 */

const FEATURE = /^\s*(?:@\w+(?:\([^)]*\))?\s+)*(?:(?:public|private|protected|static|final)\s+)*(?:def|void)\s+["']/;
const HOOKS: ReadonlySet<string> = new Set(["setup", "cleanup", "setupSpec", "cleanupSpec"]);

export function markSpockTests(lines: readonly string[], classes: readonly ClassInfo[]): void {
  if (!lines.some((l) => /^\s*import\s+(?:static\s+)?spock\./.test(l))) return;
  for (const cls of classes) {
    if (!cls.extends || !/(?:^|\.)\w*Specification$/.test(cls.extends)) continue;
    for (const m of cls.methods) {
      if (FEATURE.test(lines[m.line - 1] ?? "")) m.testCase = { title: m.name, path: [cls.name], kind: "case" };
      else if (HOOKS.has(m.name)) m.testCase = { title: m.name, path: [cls.name], kind: "hook" };
    }
  }
}
