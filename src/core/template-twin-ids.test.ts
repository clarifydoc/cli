import { describe, it, expect } from "vitest";
import { ownerIndex } from "./owner-paths.js";
import type { ClassInfo, FileAnalysis, FunctionInfo, ParamInfo } from "../types/analysis.js";

/**
 * Template twins spell their parameters alike (the head, an enable-if or an attribute macro tells them apart): each is a
 * declaration of its own, so the second and later carry `#2`, `#3`. Functions that spell alike without a template head keep
 * one plain id.
 */
const param = (type: string, name = "p"): ParamInfo => ({ name, type, defaultValue: null });
const fn = (name: string, line: number, params: ParamInfo[], extra: Partial<FunctionInfo> = {}): FunctionInfo =>
  ({ name, line, endLine: line, params, calls: [], returnType: null, isAsync: false, isExported: true, decorators: [], ...extra });
const cls = (name: string, line: number, endLine: number, methods: FunctionInfo[]): ClassInfo =>
  ({ name, kind: "class", extends: null, implements: [], methods, properties: [], decorators: [], isExported: true, line, endLine });
const file = (language: string, classes: ClassInfo[]): FileAnalysis =>
  ({ filePath: "Table.h", projectId: "root", language, functions: [], classes, imports: [], exports: [], routes: [], dataSources: [], complexities: [] } as unknown as FileAnalysis);

describe("template twin ids", () => {
  it("numbers the second and later template twin, in line order", () => {
    const table = cls("Table", 1, 30, [
      fn("add", 2, [param("key_arg<Q>&&")], { templated: true }),
      fn("add", 5, [param("key_arg<Q>&&")], { templated: true }),
      fn("add", 8, [param("key_arg<Q>&&")], { templated: true }),
      fn("add", 11, [param("const key_arg<Q>&")], { templated: true }),
    ]);
    const ix = ownerIndex(file("cpp", [table]));
    expect(ix.functionSymbol("Table.add", 2)).toBe("Table.add(key_arg<Q>&&)");
    expect(ix.functionSymbol("Table.add", 5)).toBe("Table.add(key_arg<Q>&&)#2");
    expect(ix.functionSymbol("Table.add", 8)).toBe("Table.add(key_arg<Q>&&)#3");
    expect(ix.functionSymbol("Table.add", 11)).toBe("Table.add(const key_arg<Q>&)");
  });

  it("leaves functions that spell alike without a template head on one plain id", () => {
    const table = cls("Table", 1, 30, [fn("pick", 2, [param("String")]), fn("pick", 3, [param("String")]), fn("pick", 4, [param("Int")])]);
    const ix = ownerIndex(file("cpp", [table]));
    expect(ix.functionSymbol("Table.pick", 2)).toBe("Table.pick");
    expect(ix.functionSymbol("Table.pick", 3)).toBe("Table.pick");
    expect(ix.unsplitOverloadGroups).toBe(1);
  });

  it("keeps a template and a plain twin of one spelling plain", () => {
    const table = cls("Table", 1, 30, [fn("pick", 2, [param("int")], { templated: true }), fn("pick", 3, [param("int")])]);
    const ix = ownerIndex(file("cpp", [table]));
    expect(ix.functionSymbol("Table.pick", 2)).toBe("Table.pick");
    expect(ix.functionSymbol("Table.pick", 3)).toBe("Table.pick");
  });
});
