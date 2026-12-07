import { describe, it, expect } from "vitest";
import { overloadsFitting, overloadsLabelsFit, type FitDef } from "./overload-fit.js";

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
    // labels that do not bind (keyword arguments): any order, a positional argument ahead of them
    expect(overloadsFitting(group, { labels: ["n"] }, third).map((d) => d.line)).toEqual([1, 5]);
    // labels that bind: `cb` before `n` is required and unnamed, so only the definition naming `n` first fits
    expect(overloadsFitting(group, { labels: ["n"], bound: true }, third).map((d) => d.line)).toEqual([5]);
  });

  it("adds the twins of the pick with the same parameter types, and every fitting one for a requirement", () => {
    const twin = def(20, [["cb", "Whistle"], ["n", "int"]]);
    expect(overloadsFitting([first, second, twin], {}, first).map((d) => d.line)).toEqual([1, 20]);
    const requirement = def(30, [["cb", "(Car) -> Void"]], { requirement: true });
    const body = def(40, [["cb", "(Car) throws -> T"]]);
    expect(overloadsFitting([requirement, body], {}, requirement).map((d) => d.line)).toEqual([30, 40]);
  });
});

describe("labels in order", () => {
  const labelled = (line: number, params: Array<[string, string?, string?]>): FitDef =>
    ({ line, params: params.map(([name, label, dflt]) => ({ name, type: "Int", ...(label ? { argumentLabel: label } : {}), defaultValue: dflt ?? null })) });
  // move(to stadium:, by days: = 0) / move(by days:)
  const moveTo = labelled(1, [["stadium", "to"], ["days", "by", "0"]]);
  const moveBy = labelled(2, [["days", "by"]]);
  // sign(player:fee:) / sign(fee:player:)
  const signPlayer = labelled(3, [["player"], ["fee"]]);
  const signFee = labelled(4, [["fee"], ["player"]]);

  it("a label names a later parameter than the one before, never one a required parameter stands ahead of", () => {
    expect(overloadsFitting([moveTo, moveBy], { count: 1, labels: ["by"], trailing: false, bound: true }).map((d) => d.line)).toEqual([2]);
    expect(overloadsFitting([moveTo, moveBy], { count: 1, labels: ["to"], trailing: false, bound: true }).map((d) => d.line)).toEqual([1]);
    expect(overloadsFitting([signPlayer, signFee], { count: 2, labels: ["fee", "player"], trailing: false, bound: true }).map((d) => d.line)).toEqual([4]);
  });

  it("a call writing no label fits only unlabelled or defaulted parameters, or one its trailing closure fills", () => {
    const row = labelled(5, [["row"]]);
    const plain = labelled(6, [["x", "_"]]);
    expect(overloadsFitting([row, plain], { count: 1, labels: [], trailing: false, bound: true }).map((d) => d.line)).toEqual([6]);
    expect(overloadsFitting([row], { count: 1, labels: [], trailing: true, bound: true }).map((d) => d.line)).toEqual([5]);
    // no trailing closure stated: a parameter past the last label may take a surplus argument
    expect(overloadsFitting([row], { count: 1, labels: [], bound: true }).map((d) => d.line)).toEqual([5]);
    expect(overloadsFitting([row], { count: 0, labels: [], bound: true })).toEqual([]);
  });

  it("labels that do not bind name parameters in any order, a positional argument ahead (keyword arguments)", () => {
    const home = labelled(7, [["home"], ["away"]]);
    const kept = labelled(8, [["n"], ["first"]]);
    expect(overloadsFitting([home], { labels: ["away", "home"] }).map((d) => d.line)).toEqual([7]);
    expect(overloadsFitting([kept], { labels: ["first"] }, kept).map((d) => d.line)).toEqual([8]);
    expect(overloadsFitting([home], { labels: ["away", "home"], bound: true })).toEqual([]);
  });

  it("no definition the labels fit is no fit, whatever the count", () => {
    expect(overloadsLabelsFit([signPlayer, signFee], { labels: ["club"], bound: true })).toEqual([]);
    expect(overloadsLabelsFit([signPlayer, signFee], { labels: ["player", "fee"], bound: true }).map((d) => d.line)).toEqual([3]);
  });
});
