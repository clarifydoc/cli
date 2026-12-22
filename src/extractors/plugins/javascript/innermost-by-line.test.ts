import { describe, expect, it } from "vitest";
import { innermost, innermostByLine } from "./node-utils.js";

describe("innermostByLine answers as innermost does", () => {
  it("over nested, touching, equal and empty spans", () => {
    let seed = 7;
    const next = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    for (let round = 0; round < 300; round++) {
      const functions = Array.from({ length: next(12) }, (_, i) => {
        const line = 1 + next(15);
        return { name: `drive${i}`, line, endLine: line - 1 + next(9) };
      });
      const at = innermostByLine(functions);
      for (let line = 0; line <= 26; line++) expect(at(line), JSON.stringify({ functions, line })).toBe(innermost(functions, line));
    }
  });
});
