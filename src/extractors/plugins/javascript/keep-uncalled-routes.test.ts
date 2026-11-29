import { describe, expect, it } from "vitest";
import { createEmptyAnalysis, type FunctionInfo } from "../../../types/analysis.js";
import { jsKeepUncalledRoutes } from "./keep-uncalled-routes.js";

const fn = (name: string): FunctionInfo =>
  ({ name, params: [], returnType: null, isAsync: false, isExported: true, decorators: [], calls: [], line: 1, endLine: 1 });

describe("jsKeepUncalledRoutes", () => {
  it("keeps the module's default / module.exports function, not a named sibling", () => {
    const file = {
      ...createEmptyAnalysis("routes/clubs.js", "javascript"),
      functions: [fn("clubRoutes"), fn("registerOld")],
      exports: [{ name: "default", kind: "default" as const, line: 1, sourceName: "clubRoutes" }],
    };
    expect(jsKeepUncalledRoutes(file.functions[0]!, file)).toBe(true);
    expect(jsKeepUncalledRoutes(file.functions[1]!, file)).toBe(false);
  });

  it("keeps an anonymous default export named default", () => {
    const file = {
      ...createEmptyAnalysis("routes/clubs.js", "javascript"),
      functions: [fn("default")],
      exports: [{ name: "default", kind: "default" as const, line: 1 }],
    };
    expect(jsKeepUncalledRoutes(file.functions[0]!, file)).toBe(true);
  });
});
