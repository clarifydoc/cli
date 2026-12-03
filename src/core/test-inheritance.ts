import type { ClassGraph, FileAnalysis } from "../types/analysis.js";
import { inheritanceIndex } from "./overrides.js";

/**
 * Settles the test marks a plugin gave a class on a guess (`testCase.inherited`): a class extending a project class of another
 * file is a test class only when a class above it is one. The plugin cannot read the other file, so it marks the methods a runner
 * would run and leaves the verdict to the class graph's `extends` edges: a mark stays when an ancestor holds a mark of its own
 * (or one this pass kept), and goes when none does. Run once, before the marks are gathered.
 */
export function confirmInheritedTestMarks(analyses: readonly FileAnalysis[], classGraph: ClassGraph | undefined): void {
  type Holder = { file: string; id: string; methods: Array<{ testCase?: { inherited?: true } }> };
  const pending: Holder[] = [];
  const firm = new Set<string>();
  for (const a of analyses) {
    for (const c of a.classes) {
      let guessed = false;
      let marked = false;
      let path: string[] | undefined;
      for (const m of c.methods) {
        if (!m.testCase) continue;
        if (m.testCase.inherited) { guessed = true; path ??= m.testCase.path; } else { marked = true; path ??= m.testCase.path; }
      }
      if (!path) continue;
      const id = `${a.filePath}::${path.join(".")}`;
      if (guessed) pending.push({ file: a.filePath, id, methods: c.methods });
      else if (marked) firm.add(id);
    }
  }
  if (!pending.length) return;
  const { parents } = inheritanceIndex(classGraph);
  const verdict = new Map<string, boolean>();
  // A class is a test class when it holds a firm mark or an ancestor is one (a base with no test method of its own is a hop);
  // `visiting` ends a cycle of `extends` edges.
  const isTest = (id: string, visiting: Set<string>): boolean => {
    if (firm.has(id)) return true;
    const known = verdict.get(id);
    if (known !== undefined) return known;
    if (visiting.has(id)) return false;
    visiting.add(id);
    const result = (parents.get(id) ?? []).some((p) => isTest(p, visiting));
    visiting.delete(id);
    verdict.set(id, result);
    return result;
  };
  for (const p of pending) {
    const keep = isTest(p.id, new Set());
    for (const m of p.methods) {
      if (!m.testCase?.inherited) continue;
      if (keep) delete m.testCase.inherited;
      else delete m.testCase;
    }
  }
}
