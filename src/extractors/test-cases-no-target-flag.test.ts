import { describe, it, expect } from "vitest";
import { testCasesAreNoLinkTarget } from "./registry.js";

describe("testCasesAreNoLinkTarget", () => {
  it("is declared by Robot alone", () => {
    expect(testCasesAreNoLinkTarget("robot")).toBe(true);
    expect(testCasesAreNoLinkTarget("typescript")).toBe(false);
    expect(testCasesAreNoLinkTarget("python")).toBe(false);
    expect(testCasesAreNoLinkTarget(undefined)).toBe(false);
  });
});
