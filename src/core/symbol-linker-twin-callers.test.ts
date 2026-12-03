import { describe, it, expect } from "vitest";
import { buildSymbolLinks } from "./symbol-linker.js";
import { dedupSymbolLinks, dedupSymbolLinksAppend, markTwinCaller } from "./symbol-dedup.js";
import { deduplicateLinks } from "../lsp/lsp-enhancer.js";
import type { SymbolLink } from "../types/analysis.js";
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

describe("twin callers through the later dedupes", () => {
  const twin = (id: string, line: number, extra: Partial<SymbolLink> = {}): SymbolLink => {
    const l = { sourceFile: "forms.jsx", sourceSymbol: "handleSave", sourceLine: line, callName: "saveClub", targetFile: "api.js", targetSymbol: "saveClub", targetLine: 1, confidence: "EXTRACTED", ...extra } as SymbolLink;
    markTwinCaller(l, id);
    return l;
  };

  it("dedupSymbolLinksAppend keeps both twins, also through the from-scratch fallback", () => {
    const first = dedupSymbolLinks([twin("ClubForm.handleSave", 3), twin("PlayerForm.handleSave", 7)]);
    expect(first).toHaveLength(2);
    // A copy of the array has no memo: the fallback re-dedupes every link from scratch.
    expect(dedupSymbolLinksAppend([...first], [twin("PlayerForm.handleSave", 7)])).toHaveLength(2);
    expect(dedupSymbolLinksAppend(first, [twin("ClubForm.handleSave", 3)])).toHaveLength(2);
  });

  it("a twin whose link merged viaUsage keeps its mark for a later re-dedupe", () => {
    const usage = (line: number) => [{ file: "forms.jsx", line }];
    const merged = dedupSymbolLinks([
      twin("ClubForm.handleSave", 3, { viaUsage: usage(1) }), twin("ClubForm.handleSave", 3, { viaUsage: usage(2) }),
      twin("PlayerForm.handleSave", 7, { viaUsage: usage(5) }),
    ]);
    expect(merged).toHaveLength(2);
    expect(merged[0]!.viaUsage).toHaveLength(2);
    expect(dedupSymbolLinks([...merged])).toHaveLength(2);
  });

  it("the LSP enhancer's dedupe keeps both twins", () => {
    expect(deduplicateLinks([twin("ClubForm.handleSave", 3), twin("PlayerForm.handleSave", 7)])).toHaveLength(2);
  });
});

describe("the twin rides on the link as a field", () => {
  it("a twin link copied by a bare spread in a dedupe path keeps its twin", () => {
    const base = { sourceFile: "forms.jsx", sourceSymbol: "handleSave", sourceLine: 3, callName: "saveClub", targetFile: "api.js", targetSymbol: "saveClub", targetLine: 1, confidence: "EXTRACTED" } as SymbolLink;
    const a = { ...base };
    markTwinCaller(a, "ClubForm.handleSave");
    const b = { ...base, sourceLine: 7 };
    markTwinCaller(b, "PlayerForm.handleSave");
    // Copies made by a spread, as any later pass may do.
    expect(dedupSymbolLinks([{ ...a }, { ...b }, { ...a, sourceLine: 9 }])).toHaveLength(2);
    expect(a.twin).toBe("ClubForm.handleSave");
  });
});
