import { describe, it, expect } from "vitest";
import { buildSymbolLinks } from "./symbol-linker.js";
import type { ClassInfo, FileAnalysis, FunctionInfo, Language, RouteInfo } from "../types/analysis.js";

/**
 * A route of `Clubs` is handled by the `show` of its base `Rest`. What `show` calls on the object itself reaches what `Clubs`
 * overrides, behind the words the language has for that object (`manifest.ownObjectWords`). Hand-built analyses, as plugins emit them.
 */
const fn = (name: string, line: number, endLine = line, more: Partial<FunctionInfo> = {}): FunctionInfo =>
  ({ name, line, endLine, params: [], calls: [], returnType: null, isAsync: false, isExported: true, decorators: [], ...more });
const cls = (name: string, line: number, endLine: number, methods: FunctionInfo[], more: Partial<ClassInfo> = {}): ClassInfo =>
  ({ name, kind: "class", extends: null, implements: [], methods, properties: [], decorators: [], isExported: true, line, endLine, ...more });

/** Whether the call of `show` is linked to the override. */
function overrides(language: Language, callName: string): boolean {
  const show = fn("show", 3, 6, { calls: [{ name: callName, kind: "internal", target: null, line: 4 }] });
  const route = { httpMethod: "GET", path: "/clubs/:id", handler: "Rest.show", owner: "Clubs", middleware: [], calls: [], line: 3, kind: "api" } as unknown as RouteInfo;
  const file = {
    filePath: "league", projectId: "root", language, functions: [], imports: [], exports: [], routes: [route], dataSources: [],
    classes: [cls("Rest", 1, 10, [show, fn("find", 8)]), cls("Clubs", 12, 20, [fn("find", 14)], { extends: "Rest" })],
  };
  return buildSymbolLinks([file as unknown as FileAnalysis]).some((l) => l.strategy === "route-override" && l.targetSymbol === "Clubs.find");
}

describe("the words before a member of the object itself", () => {
  it.each([
    ["csharp", ["this"]],
    ["python", ["self"]],
    ["ruby", ["self"]],
    ["java", ["this", "self"]],
    ["kotlin", ["this", "self"]],
    ["typescript", ["this", "self"]],
    ["javascript", ["this", "self"]],
    ["php", ["this", "self"]],
  ] as const)("%s: %s", (language, words) => {
    for (const word of words) expect(overrides(language, `${word}.find`), word).toBe(true);
    for (const other of ["kit", "this.kit", ...["this", "self", "base"].filter((w) => !(words as readonly string[]).includes(w))]) {
      expect(overrides(language, `${other}.find`), other).toBe(false);
    }
  });

  it("C#: `base.Find()` is never handed to a subclass, so it reaches no override", () => {
    expect(overrides("csharp", "base.find")).toBe(false);
    expect(overrides("csharp", "this.find")).toBe(true);
    expect(overrides("csharp", "find")).toBe(true);
  });

  it("a call without a word is one on the object in every language, and nothing else is where none is stated", () => {
    for (const language of ["csharp", "python", "go", "dart"] as const) expect(overrides(language, "find"), language).toBe(true);
    for (const word of ["this", "self", "base"]) expect(overrides("dart", `${word}.find`), word).toBe(false);
  });
});
