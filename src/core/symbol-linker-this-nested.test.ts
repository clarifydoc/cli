import { describe, it, expect } from "vitest";
import { buildSymbolLinks } from "./symbol-linker.js";
import type { CallInfo, FileAnalysis, FunctionInfo } from "../types/analysis.js";

/**
 * `this.init()` names a member of the object; a function declared inside another function is a local name, never
 * a member. Hand-built analyses, as the JavaScript plugin emits them (object-literal methods are `Club.init`).
 */

const call = (name: string, line: number): CallInfo => ({ name, kind: "internal", target: null, line });

const fn = (name: string, line: number, endLine: number, calls: CallInfo[] = []): FunctionInfo =>
  ({ name, line, endLine, params: [], calls, returnType: null, isAsync: false, isExported: false, decorators: [] });

const file = (functions: FunctionInfo[]): FileAnalysis =>
  ({ filePath: "match.js", projectId: "root", language: "javascript", functions, classes: [], imports: [], exports: [], routes: [], dataSources: [] } as unknown as FileAnalysis);

const links = (a: FileAnalysis) =>
  buildSymbolLinks([a]).filter((l) => l.relation !== "reference").map((l) => `${l.sourceSymbol}: ${l.callName} -> ${l.targetSymbol}:${l.targetLine}`);

describe("a this-call and a function nested in another function", () => {
  const nested = (extra: FunctionInfo[] = []) => file([
    fn("setupMatch", 1, 4, [call("init", 3)]),
    fn("init", 2, 2),
    fn("Club.kickoff", 6, 6, [call("this.init", 6)]),
    ...extra,
  ]);

  it("does not link this.init() to the nested function", () => {
    expect(links(nested()).filter((l) => l.startsWith("Club.kickoff"))).toEqual([]);
  });

  it("never lands on the nested function when the object has its own init", () => {
    const found = links(nested([fn("Club.init", 6, 6)]));
    expect(found.filter((l) => l.startsWith("Club.kickoff") && l.endsWith("init:2"))).toEqual([]);
  });

  it("keeps the bare init() link to the nested function", () => {
    expect(links(nested()).filter((l) => l.startsWith("setupMatch"))).toEqual(["setupMatch: init -> init:2"]);
  });

  it("still links this.init() to a top-level function of the file", () => {
    const top = file([fn("init", 1, 1), fn("Club.kickoff", 3, 3, [call("this.init", 3)])]);
    expect(links(top)).toEqual(["Club.kickoff: this.init -> init:1"]);
  });

  it("keeps a link whose function shares its line with the one around it (a minified file)", () => {
    const one = file([fn("outer", 1, 2), fn("init", 1, 1), fn("Club.kickoff", 3, 3, [call("this.init", 3)])]);
    expect(links(one)).toEqual(["Club.kickoff: this.init -> init:1"]);
  });
});
