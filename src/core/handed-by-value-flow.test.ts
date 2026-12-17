import { describe, it, expect } from "vitest";
import { buildSymbolLinks } from "./symbol-linker.js";
import type { CallInfo, FileAnalysis, FunctionInfo, SymbolLink, ValueFlowFact } from "../types/analysis.js";

const call = (name: string, line: number, extra: Partial<CallInfo> = {}): CallInfo => ({ name, kind: "internal", target: null, line, ...extra });
const param = (name: string) => ({ name, type: null }) as never;
const fn = (name: string, line: number, calls: CallInfo[] = [], extra: Partial<FunctionInfo> = {}, endLine = line): FunctionInfo =>
  ({ name, line, endLine, params: [], calls, returnType: null, isAsync: false, isExported: true, decorators: [], ...extra });
const file = (filePath: string, functions: FunctionInfo[]): FileAnalysis =>
  ({ filePath, projectId: "root", language: "javascript", functions, classes: [], imports: [], exports: [], routes: [], dataSources: [] }) as unknown as FileAnalysis;
const arg = (callName: string, line: number, index: number, name: string): ValueFlowFact => ({ kind: "arg", call: callName, line, index, from: { name } });
const from = (links: SymbolLink[], sourceSymbol: string, callName: string) => links.filter((l) => l.sourceSymbol === sourceSymbol && l.callName === callName);

describe("the handed-parameter rule follows the arguments the calls state", () => {
  it("links a helper handed through calls that state it, however many (a .call hand-off included)", () => {
    // `startMatch` declares `whistle` and hands it to `playMatch.call(null, 1, whistle)`, which hands it on four calls down;
    // `endMatch(n, whistle)` calls its parameter.
    const script = file("src/kickoff.js", [
      fn("startMatch", 1, [call("playMatch.call", 3), call("whistle", 3, { passed: "argument" })], {
        valueFlow: [{ kind: "copy", from: { name: "whistle" }, to: { name: "<arg@3#0>" }, line: 3 }, arg("playMatch.call", 3, 2, "<arg@3#0>")],
      }, 4),
      fn("whistle", 2),
      fn("playMatch", 5, [call("stepMatch", 5)], { params: [param("n"), param("cb")], valueFlow: [arg("stepMatch", 5, 1, "cb")] }),
      fn("stepMatch", 6, [call("checkMatch.call", 6)], { params: [param("n"), param("cb")], valueFlow: [arg("checkMatch.call", 6, 2, "cb")] }),
      fn("checkMatch", 7, [call("scoreMatch", 7)], { params: [param("n"), param("cb")], valueFlow: [arg("scoreMatch", 7, 1, "cb")] }),
      fn("scoreMatch", 8, [call("endMatch", 8)], { params: [param("n"), param("cb")], valueFlow: [arg("endMatch", 8, 1, "cb")] }),
      fn("endMatch", 9, [call("whistle", 9)], { params: [param("n"), param("whistle")] }),
    ]);
    expect(from(buildSymbolLinks([script]), "endMatch", "whistle")[0]).toMatchObject({ targetLine: 2, confidence: "INFERRED" });
  });

  it("states no link four calls down where the calls state nothing (the hop count stays)", () => {
    const script = file("src/kickoff.js", [
      fn("startMatch", 1, [call("playMatch", 3), call("whistle", 3, { passed: "argument" })], {}, 4),
      fn("whistle", 2),
      fn("playMatch", 5, [call("stepMatch", 5)], { params: [param("n"), param("cb")] }),
      fn("stepMatch", 6, [call("checkMatch", 6)], { params: [param("n"), param("cb")] }),
      fn("checkMatch", 7, [call("scoreMatch", 7)], { params: [param("n"), param("cb")] }),
      fn("scoreMatch", 8, [call("endMatch", 8)], { params: [param("n"), param("cb")] }),
      fn("endMatch", 9, [call("whistle", 9)], { params: [param("n"), param("whistle")] }),
    ]);
    expect(from(buildSymbolLinks([script]), "endMatch", "whistle")).toHaveLength(0);
  });

  it("does not link a holder every call hands another value", () => {
    // `warmUp` reaches `playFriendly` within two calls but hands it its own `extra`, never the helper.
    const script = file("src/league.js", [
      fn("openLeague", 1, [call("warmUp", 3)], {}, 4),
      fn("anthem", 2),
      fn("warmUp", 5, [call("playFriendly", 5)], { params: [param("n"), param("extra")], valueFlow: [arg("playFriendly", 5, 1, "extra")] }),
      fn("playFriendly", 6, [call("anthem", 6)], { params: [param("n"), param("anthem")] }),
    ]);
    expect(from(buildSymbolLinks([script]), "playFriendly", "anthem")).toHaveLength(0);
  });

  it("keeps the link when one call of the holder hands the helper", () => {
    const script = file("src/cup.js", [
      fn("openCup", 1, [call("warmUp", 3), call("anthem", 3, { passed: "argument" })], { valueFlow: [arg("warmUp", 3, 1, "anthem")] }, 4),
      fn("anthem", 2),
      fn("warmUp", 5, [call("playFriendly", 5), call("playFriendly", 6)], {
        params: [param("n"), param("cb"), param("extra")],
        valueFlow: [arg("playFriendly", 5, 1, "cb"), arg("playFriendly", 6, 1, "extra")],
      }),
      fn("playFriendly", 7, [call("anthem", 7)], { params: [param("n"), param("anthem")] }),
    ]);
    expect(from(buildSymbolLinks([script]), "playFriendly", "anthem")[0]).toMatchObject({ targetLine: 2, confidence: "INFERRED" });
  });

  it("keeps the link where a call states nothing about the formal", () => {
    // `warmUp` hands `playFriendly` something the facts do not follow (a spread): within two calls, the hop count decides.
    const script = file("src/cup.js", [
      fn("openCup", 1, [call("warmUp", 3)], {}, 4),
      fn("anthem", 2),
      fn("warmUp", 5, [call("playFriendly", 5)], { params: [param("n")] }),
      fn("playFriendly", 7, [call("anthem", 7)], { params: [param("n"), param("anthem")] }),
    ]);
    expect(from(buildSymbolLinks([script]), "playFriendly", "anthem")[0]).toMatchObject({ targetLine: 2, confidence: "INFERRED" });
  });

  it("keeps the link where the holder is handed a local made by a call (a bound copy of the helper)", () => {
    const script = file("src/derby.js", [
      fn("openDerby", 1, [call("warmUp", 3)], {}, 4),
      fn("anthem", 2),
      fn("warmUp", 5, [call("playFriendly", 5)], { params: [param("n")], valueFlow: [arg("playFriendly", 5, 1, "bound")] }),
      fn("playFriendly", 6, [call("anthem", 6)], { params: [param("n"), param("anthem")] }),
    ]);
    expect(from(buildSymbolLinks([script]), "playFriendly", "anthem")[0]).toMatchObject({ targetLine: 2, confidence: "INFERRED" });
  });

  it("hands the helper through an object's member to the local a destructuring formal binds from it", () => {
    // `openSeason` hands `{ anthem }` to `warmUp`, which hands `{ cb: song }` on; three calls down `closeSeason({ cb: anthem })` calls it.
    const member = (holder: string, key: string, name: string, line: number): ValueFlowFact => ({ kind: "copy", from: { name }, to: { name: holder, member: key }, line });
    const script = file("src/season.js", [
      fn("openSeason", 1, [call("warmUp", 3)], { valueFlow: [member("<arg@3#0>", "anthem", "anthem", 3), arg("warmUp", 3, 0, "<arg@3#0>")] }, 4),
      fn("anthem", 2),
      fn("warmUp", 5, [call("kickOff", 5)], { params: [param("{ anthem: song }")], valueFlow: [member("<arg@5#0>", "cb", "song", 5), arg("kickOff", 5, 0, "<arg@5#0>")] }),
      fn("kickOff", 6, [call("halfTime", 6)], { params: [param("{ cb }")], valueFlow: [member("<arg@6#0>", "cb", "cb", 6), arg("halfTime", 6, 0, "<arg@6#0>")] }),
      fn("halfTime", 7, [call("closeSeason", 7)], { params: [param("{ cb }")], valueFlow: [member("<arg@7#0>", "cb", "cb", 7), arg("closeSeason", 7, 0, "<arg@7#0>")] }),
      fn("closeSeason", 8, [call("anthem", 8)], { params: [param("{ cb: anthem }")] }),
    ]);
    expect(from(buildSymbolLinks([script]), "closeSeason", "anthem")[0]).toMatchObject({ targetLine: 2, confidence: "INFERRED" });
  });

  it("does not link a namesake of a helper its declarer does nothing with but call, and keeps the link where that is not known", () => {
    const derby = (helper: Partial<FunctionInfo>) => file("src/derby.js", [
      fn("openDerby", 1, [call("anthem", 3), call("warmUp", 3)], { params: [param("{ chant }")], valueFlow: [{ kind: "copy", from: { name: "chant" }, to: { name: "<arg@3#0>", member: "anthem" }, line: 3 }, arg("warmUp", 3, 0, "<arg@3#0>")] }, 4),
      fn("anthem", 2, [], helper),
      fn("warmUp", 5, [call("anthem", 5)], { params: [param("{ anthem }")] }),
    ]);
    expect(from(buildSymbolLinks([derby({ onlyCalled: true })]), "warmUp", "anthem")).toHaveLength(0);
    expect(from(buildSymbolLinks([derby({})]), "warmUp", "anthem")[0]).toMatchObject({ targetLine: 2, confidence: "INFERRED" });
  });

  it("counts no further hops past a hand-down the count does not reach", () => {
    // `anthem` is followed through members down to `stageFive`, past the three hops; the value `stageFive` hands `encore` is not stated.
    const member = (line: number): ValueFlowFact => ({ kind: "copy", from: { name: "anthem" }, to: { name: `<arg@${line}#0>`, member: "anthem" }, line });
    const stages = ["stageOne", "stageTwo", "stageThree", "stageFour", "stageFive"];
    const script = file("src/season.js", [
      fn("openSeason", 1, [call("stageOne", 3), call("anthem", 3, { passed: "argument" })], { valueFlow: [member(3), arg("stageOne", 3, 0, "<arg@3#0>")] }, 4),
      fn("anthem", 2),
      ...stages.map((name, i) => fn(name, 5 + i, stages[i + 1] ? [call(stages[i + 1]!, 5 + i)] : [call("anthem", 5 + i), call("encore", 5 + i)], {
        params: [param("{ anthem }")],
        ...(stages[i + 1] ? { valueFlow: [member(5 + i), arg(stages[i + 1]!, 5 + i, 0, `<arg@${5 + i}#0>`)] } : {}),
      })),
      fn("encore", 20, [call("anthem", 20)], { params: [param("{ anthem }")] }),
    ]);
    const links = buildSymbolLinks([script]);
    expect(from(links, "stageFive", "anthem")[0]).toMatchObject({ targetLine: 2, confidence: "INFERRED" });
    expect(from(links, "encore", "anthem")).toHaveLength(0);
  });
});
