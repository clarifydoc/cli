import { describe, it, expect } from "vitest";
import "../extractors/registry.js";
import { buildSymbolLinks } from "./symbol-linker.js";
import type { CallInfo, FileAnalysis, FunctionInfo } from "../types/analysis.js";

const call = (name: string, line: number): CallInfo => ({ name, kind: "internal", target: null, line });
const fn = (name: string, line: number, endLine: number, calls: CallInfo[] = []): FunctionInfo =>
  ({ name, line, endLine, params: [], calls, returnType: null, isAsync: false, isExported: true, decorators: [] });
const cls = (name: string, line: number, endLine: number, methods: FunctionInfo[]) =>
  ({ name, kind: "class", extends: null, implements: [], methods, properties: [], decorators: [], line, endLine });
const file = (filePath: string, language: string, opts: { classes?: unknown[] }): FileAnalysis =>
  ({ filePath, projectId: "root", language, functions: [], classes: opts.classes ?? [], typeReferences: filePath.includes("ClubCheck") ? [{ rawType: "Monitor", typeName: "Monitor", usageKind: "parameter", sourceFile: filePath, sourceLine: 2, sourceSymbol: "run" }] : [], imports: [], exports: [], routes: [], dataSources: [] } as unknown as FileAnalysis);

describe.each([["kotlin", "kt"], ["scala", "scala"], ["java", "java"]])("library members on an untyped receiver (%s)", (language, ext) => {
  const decl = file(`league/Monitor.${ext}`, language, {
    classes: [cls("Monitor", 1, 9, [fn("capture", 2, 2), fn("getResourceAsStream", 3, 3), fn("resolve", 4, 4), fn("rename", 5, 5)])],
  });
  const caller = file(`league/ClubCheck.${ext}`, language, {
    classes: [cls("ClubCheck", 1, 9, [fn("run", 2, 8, [call("groupCaptor.capture", 3), call("javaClass.getResourceAsStream", 4), call("git.getRepository.resolve", 5), call("coach.rename", 6)])])],
  });
  const targets = (callName: string) => buildSymbolLinks([decl, caller]).filter((l) => l.callName === callName).map((l) => l.targetSymbol);

  it("never takes a project method of the same name for the library's", () => {
    expect(targets("groupCaptor.capture")).toEqual([]);
    expect(targets("javaClass.getResourceAsStream")).toEqual([]);
    expect(targets("git.getRepository.resolve")).toEqual([]);
  });

  it("still links an ordinary name that only the project defines, its class in sight (control)", () => {
    expect(targets("coach.rename")).toEqual(["Monitor.rename"]);
  });
});
