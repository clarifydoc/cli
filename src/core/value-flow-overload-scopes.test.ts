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

const typed = <T extends { params: Array<{ type: string | null }> }>(f: T): T => ({ ...f, params: f.params.map((p) => ({ ...p, type: "void *(*)(void *)" })) });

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

  it("a call that picks the twin of another platform's definition still reaches the twin that runs the value", () => {
    // `#ifdef WIN: int start(t, fn) { t->fn = fn }` and `#else: int start(t, fn) { … }`: the same parameter types, one function to a caller.
    const a = file("a.c", [
      typed(fn("start", 10, 14, ["fn"], [{ kind: "invoke", cell: { name: "fn" }, call: "fn", line: 12 }])),
      typed(fn("start", 30, 34, ["fn"], [])),
      fn("kickoff", 50, 51, [], []),
      fn("main", 60, 65, [], [
        { kind: "seed", to: { name: "<arg@61#0>" }, fn: "kickoff", line: 61 },
        { kind: "arg", call: "start", line: 61, index: 0, from: { name: "<arg@61#0>" } },
      ]),
    ]);
    const out = solveValueFlow(host([a], [link({ sourceFile: "a.c", sourceSymbol: "main", sourceLine: 61, callName: "start", targetFile: "a.c", targetSymbol: "start", targetLine: 30, overload: true } as Partial<SymbolLink>)], {}));
    expect(show(out)).toEqual(["start@12 fn -> kickoff@50"]);
  });

  it("a call that picks a protocol requirement reaches the extension definition that runs the block", () => {
    const method = (line: number, type: string, valueFlow: ValueFlowFact[]) => ({ ...fn("perform", line, line + (valueFlow.length > 0 ? 5 : 0), ["block"], valueFlow), params: [{ name: "block", type: type, defaultValue: null }] });
    const swift = { ...file("Garage.swift", []), language: "swift" } as unknown as FileAnalysis;
    const cls = (kind: string, methods: unknown[]) => ({ name: "GarageStack", kind, extends: null, implements: [], decorators: [], methods, properties: [], line: 1, endLine: 40 });
    (swift as unknown as { classes: unknown[] }).classes = [
      cls("interface", [method(3, "(Car) -> Void", [])]),
      cls("class", [method(10, "(Car) throws -> T", [{ kind: "invoke", cell: { name: "block" }, call: "block", line: 12 }])]),
    ];
    (swift as unknown as { functions: unknown[] }).functions = [
      fn("whistle", 50, 51, [], []),
      fn("main", 60, 65, [], [
        { kind: "seed", to: { name: "<arg@61#0>" }, fn: "whistle", line: 61 },
        { kind: "arg", call: "perform", line: 61, index: 0, from: { name: "<arg@61#0>" } },
      ]),
    ];
    const out = solveValueFlow(host([swift], [link({ sourceFile: "Garage.swift", sourceSymbol: "main", sourceLine: 61, callName: "perform", targetFile: "Garage.swift", targetSymbol: "GarageStack.perform", targetLine: 3, overload: true } as Partial<SymbolLink>)], {}));
    expect(show(out)).toEqual(["GarageStack.perform@12 block -> whistle@50"]);
  });

  it("a pick that has no parameter for a labelled argument is no fit: each definition is read", () => {
    const typedAs = (f: ReturnType<typeof fn>, types: string[]) => ({ ...f, params: f.params.map((p, i) => ({ ...p, type: types[i]! })) });
    const a = file("a.ts", [
      typedAs(fn("perform", 10, 12, ["block"], []), ["(Car) -> Void"]),
      typedAs(fn("perform", 20, 25, ["block", "completion"], [{ kind: "invoke", cell: { name: "block" }, call: "block", line: 22 }]), ["(Car) throws -> T", "(Result) -> Void"]),
      fn("whistle", 50, 51, [], []),
      fn("main", 60, 65, ["done"], [
        { kind: "seed", to: { name: "<arg@61#0>" }, fn: "whistle", line: 61 },
        { kind: "arg", call: "perform", line: 61, index: 0, from: { name: "<arg@61#0>" } },
        { kind: "arg", call: "perform", line: 61, index: -1, name: "completion", from: { name: "done" } },
      ]),
    ]);
    const out = solveValueFlow(host([a], [link({ sourceFile: "a.ts", sourceSymbol: "main", sourceLine: 61, callName: "perform", targetFile: "a.ts", targetSymbol: "perform", targetLine: 10, overload: true } as Partial<SymbolLink>)], {}));
    expect(show(out)).toEqual(["perform@22 block -> whistle@50"]);
  });

  it("a block argument is no label: a named trailing block leaves the pick alone", () => {
    const typedAs = (f: ReturnType<typeof fn>, type: string) => ({ ...f, params: f.params.map((p) => ({ ...p, type })) });
    const yields = (line: number): ValueFlowFact[] => [{ kind: "invoke", cell: { name: "&" }, call: "yield", line }];
    const a = file("a.rb", [
      typedAs(fn("each", 10, 14, ["list"], yields(12)), "Array"),
      typedAs(fn("each", 20, 24, ["list"], yields(22)), "Hash"),
      fn("whistle", 50, 51, [], []),
      fn("main", 60, 65, [], [
        { kind: "seed", to: { name: "<arg@61#0>" }, fn: "whistle", line: 61 },
        { kind: "arg", call: "each", line: 61, index: -1, name: "&", from: { name: "<arg@61#0>" } },
      ]),
    ]);
    const out = solveValueFlow(host([a], [link({ sourceFile: "a.rb", sourceSymbol: "main", sourceLine: 61, callName: "each", targetFile: "a.rb", targetSymbol: "each", targetLine: 10, overload: true } as Partial<SymbolLink>)], {}));
    expect(show(out)).toEqual(["each@12 yield -> whistle@50"]);
  });
});

describe("value-flow: the overloads a lambda's calls reach", () => {
  const lambda = (names: string[]): FileAnalysis => file("a.ts", [
    fn("run", 1, 5, ["cb"], [{ kind: "invoke", cell: { name: "cb" }, call: "cb", line: 2 }]),
    ...["whistle", "book", "kick", "pass", "sub"].map((n, i) => fn(n, 10 + i, 10 + i, [], [])),
    fn("main", 50, 56, [], [
      ...names.map((name): ValueFlowFact => ({ kind: "seed", to: { name: "<arg@51#0>" }, fn: name, line: 51, lambda: "51:5", calls: [{ line: 51, column: 9 }] })),
      { kind: "arg", call: "run", line: 51, index: 0, from: { name: "<arg@51#0>" } },
    ]),
  ]);
  const solved = (names: string[], heldCallTargets: ValueFlowHost["heldCallTargets"]) => {
    const out = solveValueFlow({ ...host([lambda(names)], [link({ sourceLine: 51, callName: "run", targetSymbol: "run", targetLine: 1 })], {}), heldCallTargets });
    return out.map((l) => `${l.targetSymbol}@${l.targetLine} ${l.confidence}`);
  };

  it("takes the function the name means where no call is known, and none where no overload takes the call", () => {
    expect(solved(["whistle"], () => undefined)).toEqual(["whistle@10 INFERRED"]);
    expect(solved(["whistle"], () => [])).toEqual([]);
  });

  it("states a tie as ambiguous, and a call that settles on the overload before a tie resting on it", () => {
    expect(solved(["whistle"], (_, t) => [{ ...t, line: 30, tied: true }])).toEqual(["whistle@30 AMBIGUOUS"]);
    expect(solved(["whistle"], (_, t) => [{ ...t, line: 30, tied: true }, { ...t, line: 30 }])).toEqual(["whistle@30 INFERRED"]);
  });

  it("counts the overloads of one name once: neither the lambda's bound nor the confidence depends on them", () => {
    const three: ValueFlowHost["heldCallTargets"] = (_, t) => [30, 31, 32].map((line) => ({ ...t, line, overload: true as const }));
    expect(solved(["whistle"], three)).toEqual(["whistle@30 INFERRED", "whistle@31 INFERRED", "whistle@32 INFERRED"]);
    expect(solved(["whistle", "book", "kick", "pass"], three)).toHaveLength(12);
    expect(solved(["whistle", "book", "kick", "pass", "sub"], three)).toEqual([]);
  });
});
