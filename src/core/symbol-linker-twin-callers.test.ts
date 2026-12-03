import { describe, it, expect } from "vitest";
import { buildSymbolLinks } from "./symbol-linker.js";
import { dedupSymbolLinks } from "./symbol-dedup.js";
import { qualifyNestedSymbols } from "./owner-paths.js";
import type { CallInfo, FileAnalysis, FunctionInfo, ProjectAnalysis } from "../types/analysis.js";

/**
 * Two functions of one file spelling one name (`handleSave` in two components, `inner` in two functions) that call
 * one target each keep their own link: both dedupes (the linker's and the analyzer's) tell callers apart by the id they get last. Hand-built analyses.
 */

const call = (name: string, line: number): CallInfo => ({ name, kind: "internal", target: null, line });

const fn = (name: string, line: number, endLine: number, calls: CallInfo[] = []): FunctionInfo =>
  ({ name, line, endLine, params: [], calls, returnType: null, isAsync: false, isExported: false, decorators: [] });

const file = (filePath: string, language: string, functions: FunctionInfo[]): FileAnalysis =>
  ({ filePath, projectId: "root", language, functions, classes: [], imports: [], exports: [], routes: [], dataSources: [] } as unknown as FileAnalysis);

/** The links the project reports, caller to callee, after the ids are spelled. */
const rows = (analyses: FileAnalysis[]): string[] => {
  const symbolLinks = dedupSymbolLinks(buildSymbolLinks(analyses)).filter((l) => l.relation !== "reference");
  qualifyNestedSymbols({ symbolLinks } as unknown as ProjectAnalysis, analyses);
  return symbolLinks.map((l) => `${l.sourceSymbol}@${l.sourceLine} -> ${l.targetSymbol}`).sort();
};

describe("two nested functions of one name calling one callee", () => {
  it("javascript component handlers: both handleSave keep their link to saveClub", () => {
    const f = file("forms.jsx", "javascript", [
      fn("saveClub", 1, 1),
      fn("ClubForm", 2, 5, [call("handleSave", 4)]), fn("handleSave", 3, 3, [call("saveClub", 3)]),
      fn("PlayerForm", 6, 9, [call("handleSave", 8)]), fn("handleSave", 7, 7, [call("saveClub", 7)]),
    ]);
    expect(rows([f])).toEqual([
      "ClubForm.handleSave@3 -> saveClub", "ClubForm@4 -> ClubForm.handleSave",
      "PlayerForm.handleSave@7 -> saveClub", "PlayerForm@8 -> PlayerForm.handleSave",
    ]);
  });

  it("javascript functions: both inner keep their link to kickoff", () => {
    const f = file("halves.js", "javascript", [
      fn("kickoff", 1, 1),
      fn("firstHalf", 2, 4, [call("inner", 4)]), fn("inner", 3, 3, [call("kickoff", 3)]),
      fn("secondHalf", 5, 7, [call("inner", 7)]), fn("inner", 6, 6, [call("kickoff", 6)]),
    ]);
    expect(rows([f]).filter((r) => r.endsWith("-> kickoff"))).toEqual(["firstHalf.inner@3 -> kickoff", "secondHalf.inner@6 -> kickoff"]);
  });

  it("python: first_half.inner and second_half.inner both reach kickoff", () => {
    const f = file("halves.py", "python", [
      fn("kickoff", 1, 2),
      fn("first_half", 4, 7, [call("inner", 7)]), fn("inner", 5, 6, [call("kickoff", 6)]),
      fn("second_half", 9, 12, [call("inner", 12)]), fn("inner", 10, 11, [call("kickoff", 11)]),
    ]);
    expect(rows([f]).filter((r) => r.endsWith("-> kickoff"))).toEqual(["first_half.inner@6 -> kickoff", "second_half.inner@11 -> kickoff"]);
  });

  it("twins calling different targets keep one row each, never the other twin's", () => {
    const f = file("forms.jsx", "javascript", [
      fn("saveClub", 1, 1), fn("savePlayer", 2, 2),
      fn("ClubForm", 3, 5), fn("handleSave", 4, 4, [call("saveClub", 4)]),
      fn("PlayerForm", 6, 8), fn("handleSave", 7, 7, [call("savePlayer", 7)]),
    ]);
    expect(rows([f])).toEqual(["ClubForm.handleSave@4 -> saveClub", "PlayerForm.handleSave@7 -> savePlayer"]);
  });

  it("one function redefined at top level stays one link", () => {
    const f = file("a.py", "python", [fn("kickoff", 1, 1), fn("run", 3, 3, [call("kickoff", 3)]), fn("run", 5, 5, [call("kickoff", 5)])]);
    expect(rows([f]).filter((r) => r.endsWith("-> kickoff"))).toHaveLength(1);
  });
});
