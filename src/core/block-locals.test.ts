import { describe, it, expect } from "vitest";
import { blockReadings } from "./block-locals.js";
import type { FunctionInfo } from "../types/analysis.js";

const fn = (localTypes: FunctionInfo["localTypes"], lines: number[]): FunctionInfo =>
  ({ name: "load", params: [], localTypes, calls: lines.map((line) => ({ name: "desk.open", line })) }) as unknown as FunctionInfo;

describe("blockReadings", () => {
  it("hands back the function itself where no local states a block", () => {
    const whole = fn([{ name: "desk", type: "ClubDesk" }], [2, 5]);
    expect(blockReadings(whole)).toEqual([{ fn: whole, calls: whole.calls }]);
    expect(blockReadings(whole)[0]!.fn).toBe(whole);
  });

  it("lets a block's own declaration hide the function-wide one of its name", () => {
    const readings = blockReadings(fn([{ name: "desk", type: "ClubDesk", line: 2, endLine: 4 }, { name: "desk", type: "CarDesk" }], [3, 6]));
    expect(readings.map((r) => r.fn.localTypes!.map((l) => l.type))).toEqual([["ClubDesk"], ["CarDesk"]]);
  });

  it("reads the calls in their order, a new reading where the visible locals change", () => {
    const readings = blockReadings(fn([
      { name: "desk", type: "ClubDesk", line: 2, endLine: 4 },
      { name: "desk", type: "CarDesk", line: 6, endLine: 8 },
      { name: "log", type: "Log" },
    ], [3, 4, 5, 7]));
    expect(readings.map((r) => [r.fn.localTypes!.map((l) => l.type), r.calls.map((c) => c.line)])).toEqual([
      [["ClubDesk", "Log"], [3, 4]],
      [["Log"], [5]],
      [["CarDesk", "Log"], [7]],
    ]);
    expect(readings.every((r) => r.fn.calls.length === 4)).toBe(true);
  });
});
