import { describe, it, expect } from "vitest";
import "../extractors/registry.js";
import { buildSymbolLinks } from "./symbol-linker.js";
import type { CallInfo, FileAnalysis, FunctionInfo } from "../types/analysis.js";

const fn = (name: string, line: number, extra: Partial<FunctionInfo> = {}, calls: CallInfo[] = []): FunctionInfo =>
  ({ name, line, endLine: line + 2, params: [], calls, returnType: null, isAsync: false, isExported: true, decorators: [], ...extra });
const file = (filePath: string, functions: FunctionInfo[]): FileAnalysis =>
  ({ filePath, projectId: "root", language: "cpp", functions, classes: [], imports: [], exports: [], routes: [], dataSources: [] } as unknown as FileAnalysis);

/**
 * A conversion operator written `Cord::operator std::string()` can be read as a function `string` of namespace
 * `league::std`; a call `std::string(…)` from a function whose scope is `league` must not reach it: `std` is no
 * project namespace, wherever the caller's scope puts the lookup.
 */
describe("C++ std:: calls never reach a project function through the caller's scope", () => {
  const decl = file("league/cord.cc", [fn("string", 1, { namespace: "league::std" })]);
  const call: CallInfo = { name: "std.string", kind: "internal", target: null, line: 3, receiverType: "std" };
  const caller = file("league/match.cc", [fn("replay", 1, { scopeNamespace: "league" }, [call])]);
  it("links nothing", () => {
    expect(buildSymbolLinks([decl, caller]).filter((l) => l.callName === "std.string")).toEqual([]);
  });
});
