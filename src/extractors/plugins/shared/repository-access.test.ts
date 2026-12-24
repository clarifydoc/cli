import { describe, it, expect } from "vitest";
import { attributeRepositoryAccesses, type RepositoryAccessKnobs } from "./repository-access.js";
import type { ClassInfo, FileAnalysis } from "../../../types/analysis.js";

/** The walk through the bases of a class goes up each base once, however many parts of a partial class repeat it. */

const KNOBS: RepositoryAccessKnobs = {
  language: "csharp",
  genericArgs: () => null,
  selfHeads: new Set(["this"]),
  memberKey: (name) => name,
  isConstructor: () => false,
  verbs: /^Get/,
  writeVerbs: /^Save/,
};
const PARTS = 5;
const LEVELS = 6;

describe("a repository call on a partial class", () => {
  it("reads the bases its parts repeat once each", () => {
    let walked = 0;
    const cls = (name: string, base: string): ClassInfo => ({
      name, line: 1, endLine: 5, extends: base, implements: [], decorators: [], properties: [], isExported: true,
      get methods() { walked++; return []; },
    } as unknown as ClassInfo);
    const file = { filePath: "Match.cs", language: "csharp", functions: [], classes: [], dataSources: [] } as unknown as FileAnalysis;
    file.classes = Array.from({ length: PARTS }, () => Array.from({ length: LEVELS }, (_, i) => cls(`Stand${i}`, `Stand${i + 1}`))).flat();
    file.classes.push({
      ...cls("Match", "Stand0"),
      methods: [{ name: "Probe", params: [], line: 2, endLine: 4, calls: [{ name: "this.stand.Get", kind: "internal", target: null, line: 3 }], decorators: [], localTypes: [] }],
    } as unknown as ClassInfo);
    attributeRepositoryAccesses([file], KNOBS);
    expect(walked).toBeLessThan(2000);
  });
});
