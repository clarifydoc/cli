import { describe, expect, it } from "vitest";
import { normalizeBms } from "../bms/source.js";
import { normalizeCobol } from "../cobol/source.js";
import { normalizeFortran } from "../fortran/source.js";
import { normalizeJcl } from "../jcl/source.js";

/** `head` filled with `x` so that a character of two units stands across `column` (1-based, the last one read). */
const across = (head: string, column: number): string => `${head}${"x".repeat(column - 1 - head.length)}🏆 cup'`;

describe("a character that stands across a text column", () => {
  it("reads as one mark at the column, never as half of it and never as nothing", () => {
    const read: [string, string[], number][] = [
      ["BMS", normalizeBms([across("LINEUP  DFHMDF POS=(5,10),INITIAL='", 71)]), 71],
      ["COBOL", normalizeCobol(["       IDENTIFICATION DIVISION.", across("       01 CUP PIC X(80) VALUE '", 72)]).slice(1), 72],
      ["Fortran", normalizeFortran([across("      PRINT *, '", 72)], true), 72 - 6],
      ["JCL", normalizeJcl([across("//STEP1   EXEC PGM=SCORE,PARM='", 72)]), 72],
    ];
    for (const [language, lines] of read) {
      expect(lines[0], language).toMatch(/x\ufffd/);
      expect(/\p{Cs}|cup/u.test(lines[0]!), language).toBe(false);
    }
  });

  it("reads as one mark where a continued literal goes on in column 16 and the character stands across it", () => {
    const text = `${" ".repeat(12)}🏆MORE'`;
    const read: [string, string][] = [
      ["BMS", normalizeBms([`${"LINEUP  DFHMDF POS=(5,10),INITIAL='".padEnd(71, "x")}-`, `  ${text}`])[0]!],
      ["JCL", normalizeJcl(["//STEP1   EXEC PGM=SCORE,PARM='".padEnd(71, "x"), `//${text}`])[0]!],
    ];
    for (const [language, line] of read) expect(line, language).toMatch(/x\ufffdMORE'$/);
  });
});
