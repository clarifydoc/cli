/**
 * The solver keeps same-named functions of one file apart: a closure reads the locals of the function it is
 * written in (not a namesake's), and a function value that is one of several same-named functions binds the
 * arguments of its own definition only.
 */
import { describe, it, expect } from "vitest";
import { solveValueFlow, type ValueFlowHost } from "./value-flow.js";
import type { FileAnalysis, SymbolLink, ValueFlowFact } from "../types/analysis.js";

const fn = (name: string, line: number, endLine: number, params: string[], valueFlow: ValueFlowFact[]) =>
  ({ name, line, endLine, params: params.map((p) => ({ name: p, type: null, defaultValue: null })), calls: [], returnType: null, isAsync: false, isExported: false, decorators: [], valueFlow });
const file = (filePath: string, functions: unknown[]): FileAnalysis =>
  ({ filePath, language: "typescript", projectId: "root", imports: [], exports: [], functions, classes: [], routes: [], dataSources: [] }) as unknown as FileAnalysis;

function host(analyses: FileAnalysis[], links: SymbolLink[], seeds: Record<string, number>): ValueFlowHost {
  return {
    analyses, links, isTest: () => false,
    resolveSeed: (f, _symbol, name) => {
      const line = seeds[name] ?? analyses.flatMap((a) => a.functions).find((x) => x.name === name)?.line;
      return line === undefined ? null : { file: f, symbol: name, line };
    },
    classOfType: () => null, parentOf: () => null, classAt: () => undefined, importedBinding: () => null,
  };
}
const link = (o: Partial<SymbolLink>): SymbolLink => ({ sourceFile: "a.ts", sourceSymbol: "main", sourceLine: 1, callName: "f", targetFile: "a.ts", targetSymbol: "f", targetLine: 1, confidence: "EXTRACTED", strategy: "direct", relation: "calls", resolvedBy: "text", ...o }) as SymbolLink;
const show = (links: SymbolLink[]) => links.map((l) => `${l.sourceSymbol}@${l.sourceLine} ${l.callName} -> ${l.targetSymbol}@${l.targetLine}`).sort();

describe("value-flow: same-named functions of one file", () => {
  it("a closure keys the locals it captures by the function it is written in, not by a namesake declared later", () => {
    const bindCb: ValueFlowFact[] = [{ kind: "copy", from: { name: "a" }, to: { name: "cb" }, line: 2 }];
    const a = file("a.ts", [
      fn("f", 1, 10, ["a"], bindCb),
      fn("<run@3>", 3, 5, [], [{ kind: "invoke", cell: { name: "cb" }, call: "cb", line: 4 }]),
      fn("f", 20, 30, ["a"], bindCb),
      fn("kickoff", 40, 41, [], []),
      fn("main", 50, 55, [], [
        { kind: "seed", to: { name: "<arg@51#0>" }, fn: "kickoff", line: 51 },
        { kind: "arg", call: "f", line: 51, index: 0, from: { name: "<arg@51#0>" } },
      ]),
    ]);
    const out = solveValueFlow(host([a], [link({ sourceLine: 51, targetLine: 1, overload: true } as Partial<SymbolLink>)], {}));
    expect(show(out)).toEqual(["<run@3>@4 cb -> kickoff@40"]);
  });

  it("a held function that is one of several namesakes binds its own formals only", () => {
    const run = (line: number): ValueFlowFact[] => [{ kind: "invoke", cell: { name: "cb" }, call: "cb", line }];
    const a = file("a.ts", [
      fn("handle", 1, 5, ["cb"], run(2)),
      fn("handle", 10, 15, ["cb"], run(12)),
      fn("whistle", 30, 31, [], []),
      fn("main", 50, 56, [], [
        { kind: "seed", to: { name: "h" }, fn: "handle", line: 51 },
        { kind: "seed", to: { name: "<arg@52#0>" }, fn: "whistle", line: 52 },
        { kind: "arg", call: "h", line: 52, index: 0, from: { name: "<arg@52#0>" } },
        { kind: "invoke", cell: { name: "h" }, call: "h", line: 52 },
      ]),
    ]);
    const out = solveValueFlow(host([a], [], { handle: 10 }));
    // The one the value is (line 10): its body's call (line 12), never the namesake's (line 2).
    expect(out.filter((l) => l.callName === "cb").map((l) => l.sourceLine)).toEqual([12]);
  });
});
