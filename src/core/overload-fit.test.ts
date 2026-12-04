import { describe, it, expect } from "vitest";
import { overloadsFitting, type FitDef } from "./overload-fit.js";

const def = (line: number, params: Array<[string, string | null]>, extra: Partial<FitDef> = {}): FitDef => ({ line, params: params.map(([name, type]) => ({ name, type })), ...extra });

describe("overloadsFitting", () => {
  const first = def(1, [["cb", "Whistle"], ["n", "int"]]);
  const second = def(5, [["n", "int"], ["cb", "Whistle"]]);
  const third = def(9, [["cb", "Whistle"]]);
  const group = [first, second, third];

  it("keeps the definitions whose arity accepts the call", () => {
    expect(overloadsFitting(group, { count: 1 }).map((d) => d.line)).toEqual([9]);
    expect(overloadsFitting(group, { count: 2 }).map((d) => d.line)).toEqual([1, 5]);
    expect(overloadsFitting(group, { count: 4 })).toEqual([]);
  });

  it("binds the pick alone when the others differ in parameter types: substitute(kickoff, 3)", () => {
    expect(overloadsFitting(group, {}, first).map((d) => d.line)).toEqual([1]);
  });

  it("drops a pick the call's labels do not fit", () => {
    expect(overloadsFitting(group, { labels: ["n"] }, third).map((d) => d.line)).toEqual([1, 5]);
  });

  it("adds the twins of the pick with the same parameter types, and every fitting one for a requirement", () => {
    const twin = def(20, [["cb", "Whistle"], ["n", "int"]]);
    expect(overloadsFitting([first, second, twin], {}, first).map((d) => d.line)).toEqual([1, 20]);
    const requirement = def(30, [["cb", "(Car) -> Void"]], { requirement: true });
    const body = def(40, [["cb", "(Car) throws -> T"]]);
    expect(overloadsFitting([requirement, body], {}, requirement).map((d) => d.line)).toEqual([30, 40]);
  });
});
