import { describe, it, expect } from "vitest";
import { boundCall, filledParams, overloadsFitting, overloadsLabelsFit, type FitDef } from "./overload-fit.js";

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
    expect(overloadsFitting(group, {}, [first]).map((d) => d.line)).toEqual([1]);
  });

  it("drops a pick the call's labels do not fit", () => {
    // labels that do not bind (keyword arguments): any order, a positional argument ahead of them
    expect(overloadsFitting(group, { labels: ["n"] }, [third]).map((d) => d.line)).toEqual([1, 5]);
    // labels that bind: `cb` before `n` is required and unnamed, so only the definition naming `n` first fits
    expect(overloadsFitting(group, { labels: ["n"], bound: true }, [third]).map((d) => d.line)).toEqual([5]);
  });

  it("adds the twins of the pick with the same parameter types, and the defaults a requirement may run", () => {
    const twin = def(20, [["cb", "Whistle"], ["n", "int"]]);
    expect(overloadsFitting([first, second, twin], {}, [first]).map((d) => d.line)).toEqual([1, 20]);
    const requirement = def(30, [["cb", "(Car) -> Void"]], { mayRun: (other) => other.line === 40 });
    const body = def(40, [["cb", "(Car) throws -> T"]]);
    const other = def(50, [["cb", "() -> Void"]]);
    expect(overloadsFitting([requirement, body, other], {}, [requirement]).map((d) => d.line)).toEqual([30, 40]);
    expect(overloadsFitting([requirement, body, other], {}, [body]).map((d) => d.line)).toEqual([40]);
  });

  it("binds the overloads a tie left, and of them the ones the call's labels fit", () => {
    expect(overloadsFitting(group, {}, [first, third]).map((d) => d.line)).toEqual([1, 9]);
    expect(overloadsFitting(group, { labels: ["n"] }, [first, third]).map((d) => d.line)).toEqual([1]);
    expect(overloadsFitting(group, { labels: ["n"] }, [third]).map((d) => d.line)).toEqual([1, 5]);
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
    expect(overloadsFitting([kept], { labels: ["first"] }, [kept]).map((d) => d.line)).toEqual([8]);
    expect(overloadsFitting([home], { labels: ["away", "home"], bound: true })).toEqual([]);
  });

  it("no definition the labels fit is no fit, whatever the count", () => {
    expect(overloadsLabelsFit([signPlayer, signFee], { labels: ["club"], bound: true })).toEqual([]);
    expect(overloadsLabelsFit([signPlayer, signFee], { labels: ["player", "fee"], bound: true }).map((d) => d.line)).toEqual([3]);
  });
});

describe("the parameter each argument fills, where labels bind and every argument is known", () => {
  type P = { name: string; type: string; argumentLabel?: string; defaultValue: string | null; variadic?: boolean };
  const p = (name: string, type: string, rest: Partial<P> = {}): P => ({ name, type, defaultValue: null, ...rest });
  const fills = (params: P[], call: Parameters<typeof boundCall>[0]): string[] | null => filledParams({ params }, boundCall(call), (t) => t.includes("->"))?.map((x) => x.name) ?? null;

  it("an argument in the parentheses fills the parameter of its label or a `_` one, and one too many refuses the call", () => {
    const sign = [p("player", "Player", { argumentLabel: "_" }), p("fee", "Int", { defaultValue: "0" }), p("club", "Club")];
    expect(fills(sign, { argCount: 2, argLabels: ["club"] })).toEqual(["player", "club"]);
    expect(fills(sign, { argCount: 3, argLabels: ["fee", "club"] })).toEqual(["player", "fee", "club"]);
    expect(fills(sign, { argCount: 3, argLabels: ["club"] })).toBeNull();
    expect(fills([], { argCount: 1 })).toBeNull();
    expect(fills([], { argCount: 0 })).toEqual([]);
  });

  it("a variadic parameter takes the unlabeled arguments after its first", () => {
    const note = [p("goals", "Int...", { argumentLabel: "_", variadic: true }), p("minute", "Int")];
    expect(fills(note, { argCount: 4, argLabels: ["minute"] })).toEqual(["goals", "goals", "goals", "minute"]);
    expect(fills(note, { argCount: 1, argLabels: ["minute"] })).toEqual(["minute"]);
  });

  it("the first trailing closure fills one parameter whatever its label, each later one its own label's", () => {
    const content = p("content", "(Phase) -> Content");
    const poster = [p("url", "URL?"), p("size", "Int", { defaultValue: "1" }), content, p("placeholder", "() -> P")];
    const single = { argCount: 2, argLabels: ["url"], trailingClosure: true as const };
    const both = { argCount: 3, argLabels: ["url"], trailingClosure: true as const, trailingLabels: ["placeholder"] };
    expect(fills(poster, both)).toEqual(["url", "content", "placeholder"]);
    expect(fills(poster, single)).toBeNull();
    expect(fills(poster.slice(0, 3), single)).toEqual(["url", "content"]);
    expect(fills(poster.slice(0, 3), both)).toBeNull();
  });

  it("a defaulted function parameter is the closure's before one after it", () => {
    const load = [p("done", "(() -> Void)?", { defaultValue: "nil" }), p("queue", "Queue", { defaultValue: ".main" })];
    expect(fills(load, { argCount: 1, trailingClosure: true })).toEqual(["done"]);
  });

  it("refuses a call of a long list of defaults or variadic parameters without trying every filling", () => {
    const started = performance.now();
    const defaults = Array.from({ length: 28 }, (_, i) => p(`p${i}`, "Int", { argumentLabel: "_", defaultValue: "0" }));
    expect(fills([...defaults, p("last", "Int")], { argCount: 14 })).toBeNull();
    const variadics = Array.from({ length: 7 }, (_, i) => p(`v${i}`, "Int...", { argumentLabel: "_", variadic: true }));
    expect(fills([...variadics, p("last", "Int")], { argCount: 14 })).toBeNull();
    expect(performance.now() - started).toBeLessThan(500);
  });

  it("states no `positional` for a call whose arguments were not counted", () => {
    expect(boundCall({ argLabels: ["club"] })).toEqual({ labels: ["club"], trailing: false, bound: true });
  });
});
