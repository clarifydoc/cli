import type { ClassInfo } from "../../../types/analysis.js";

/**
 * Spock: a feature method is a method named by a string (`def "signs a player"() { given: … when: … then: … }`) of a class extending
 * `Specification`, and `setup`/`cleanup`/`setupSpec`/`cleanupSpec` run around the features. The reading already makes each a method with its
 * calls (the quoted name is its name); this states which are test cases (`FunctionInfo.testCase`). A spec is a class that extends
 * `Specification` (or one named `…Specification`) in a file importing `spock.`, or any class with a base whose feature opens a Spock block label; a helper method named by an identifier, a quoted method
 * of any other class, and any file without the import are no cases.
 */

const FEATURE = /^\s*(?:@\w+(?:\([^)]*\))?\s+)*(?:(?:public|private|protected|static|final)\s+)*(?:def|void)\s+["']/;
/** A Spock block label that opens a statement line of a feature: `given:`, `when:`, `then:`, `expect:`, `where:` (`setup:`, `and:` and `cleanup:` also exist but a feature may hold only the first five). */
const BLOCK_LABEL = /(?:^|\{)\s*(?:given|when|then|expect|where)\s*:(?!:)/;
const HOOKS: ReadonlySet<string> = new Set(["setup", "cleanup", "setupSpec", "cleanupSpec"]);

export function markSpockTests(lines: readonly string[], classes: readonly ClassInfo[]): void {
  const imports = lines.some((l) => l.includes("spock.") && /^\s*import\s+(?:static\s+)?spock\./.test(l));
  for (const cls of classes) {
    const direct = imports && !!cls.extends && /(?:^|\.)\w*Specification$/.test(cls.extends);
    // A spec that extends a project base spec (`class LeagueSpec extends BaseLeagueSpec`, the base in another file, no `spock.`
    // import here) is told by its features: a string-named method whose body opens a Spock block (`when:`, `then:`, `expect:` …).
    const features = new Set<(typeof cls.methods)[number]>();
    for (const m of cls.methods) {
      if (!FEATURE.test(lines[m.line - 1] ?? "")) continue;
      if (direct || (cls.extends && lines.slice(m.line - 1, m.endLine).some((l) => BLOCK_LABEL.test(l)))) features.add(m);
    }
    if (!direct && !features.size) continue;
    // A method of a spec with features that nothing in the class calls is run from outside it: a template method the base spec's
    // setup calls (`Garage buildGarage()`), so it builds the state every feature runs in.
    const written = new Map<string, number>();
    for (const l of lines.slice(cls.line - 1, cls.endLine)) for (const w of l.matchAll(/\b([A-Za-z_]\w*)\s*\(/g)) written.set(w[1]!, (written.get(w[1]!) ?? 0) + 1);
    for (const m of cls.methods) {
      const kind = features.has(m) ? "case" : HOOKS.has(m.name) || (written.get(m.name) ?? 0) === 1 ? "hook" : null;
      if (kind) m.testCase = { title: m.name, path: [cls.name], kind };
    }
  }
}
