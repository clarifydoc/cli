import { describe, it, expect } from "vitest";
import { buildSymbolLinks } from "./symbol-linker.js";
import type { ClassInfo, FileAnalysis, FunctionInfo, Language } from "../types/analysis.js";

/**
 * A type parameter is bound by an argument through the types that the parameter's type is made of, as the plugin of the
 * language takes them apart (`manifest.composedTypeOf`). Hand-built analyses, as plugins emit them.
 */
const fn = (name: string, line: number, more: Partial<FunctionInfo> = {}): FunctionInfo =>
  ({ name, line, endLine: line, params: [], calls: [], returnType: null, isAsync: false, isExported: true, decorators: [], ...more });
const cls = (name: string, line: number): ClassInfo =>
  ({ name, kind: "class", extends: null, implements: [], methods: [fn("promote", line + 1)], properties: [], decorators: [], isExported: true, line, endLine: line + 2 });

/** What `player.promote()` reaches, `player` being what `pick` gives for an argument of this type. */
function reached(language: Language, path: string, param: string, argument: string): string[] {
  const go = fn("play", 20, {
    endLine: 25,
    localTypes: [{ name: "player", type: "", from: "pick()", argTypes: [argument] }],
    calls: [{ name: "player.promote", kind: "internal", target: null, line: 21 }],
  });
  const pick = fn("pick", 10, { returnType: "T", generic: { typeParams: ["K", "T"], params: [param] } });
  const file = { filePath: path, projectId: "root", language, functions: [pick, go], classes: [cls("Club", 1), cls("Player", 5)], imports: [], exports: [], routes: [], dataSources: [] };
  return buildSymbolLinks([file as unknown as FileAnalysis]).filter((l) => l.callName === "player.promote").map((l) => l.targetSymbol);
}

describe("type parameters inside the types of parameters", () => {
  it.each([["T", "Player"], ["[]T", "[]Player"], ["[]T", "[3]Player"], ["*T", "*Player"], ["chan T", "<-chan Player"], ["map[K]T", "map[string]Player"]])("Go: %s takes %s", (param, argument) => {
    expect(reached("go", "squad.go", param, argument)).toEqual(["Player.promote"]);
  });

  it.each([["[]T", "Player"], ["[]T", "chan Player"], ["map[K]T", "[]Player"]])("Go: %s takes no %s", (param, argument) => {
    expect(reached("go", "squad.go", param, argument)).toEqual([]);
  });

  it("a language that takes no type apart binds a parameter by its name alone", () => {
    expect(reached("java", "Squad.java", "T", "Player")).toEqual(["Player.promote"]);
    for (const [param, argument] of [["[]T", "[]Player"], ["*T", "*Player"], ["map[K]T", "map[string]Player"]] as const) {
      expect(reached("java", "Squad.java", param, argument), param).toEqual([]);
    }
  });
});
