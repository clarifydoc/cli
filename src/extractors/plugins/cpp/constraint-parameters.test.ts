/**
 * E-620: an unnamed trailing parameter that only constrains overload resolution (`constraint_t<is_cc<C>::value> = 0`,
 * `enable_if_t<cond, int> = 0`) is `ParamInfo.phantom`: no call passes it, so it is no part of the arity. A pointer
 * parameter of such a type (`enable_if_t<cond>*`, passed `0`) is an argument, not a gadget.
 */
import { describe, expect, it } from "vitest";
import { analyzeEach, scanFiles } from "../../../core/scan-testkit.js";

const HEADER = `#pragma once
template <typename P, typename I, typename C>
I join(Lane<P>& l, I begin, I end, C cond, constraint_t<is_cond<C, I>::value> = 0);
template <typename P, typename I, typename C>
I join(Lane<P>& l, I begin, I end, C cond, Referee& ref, constraint_t<is_cond<C, I>::value> = 0);
#include "impl/join.hpp"
`;

const IMPL = `template <typename P, typename I, typename C>
I join(Lane<P>& l, I begin, I end, C cond, constraint_t<is_cond<C, I>::value>) {
  Referee ref;
  I r = join(l, begin, end, cond, ref);
  return r;
}
template <typename P, typename I, typename C>
I join(Lane<P>& l, I begin, I end, C cond, Referee& ref, constraint_t<is_cond<C, I>::value>) {
  return begin;
}
`;

const PRIORITY = `template <typename S> void key(Match& m, ...) {}
template <typename S> void key(Match& m, enable_if_t<is_base_of<Base, S>::value>*) {}
template <typename S> void open(Match& m) { key<S>(m, 0); }
`;

describe("C++ constraint parameters (E-620)", () => {
  it("reads a call by its real arguments: a definition ending in a constraint parameter takes a call without one", async () => {
    const scan = await scanFiles({ "CMakeLists.txt": "project(league)\n", "lane/join.hpp": HEADER, "lane/impl/join.hpp": IMPL });
    try {
      const link = (scan.summary.symbolLinks ?? []).find((l) => l.sourceFile === "lane/impl/join.hpp" && l.callName === "join")!;
      // `join(l, begin, end, cond, ref)`: the definition with a Referee, not the one whose constraint took the fifth argument.
      expect(IMPL.split("\n")[link.targetLine - 1]).toContain("Referee& ref");
      expect(link.confidence).toBe("EXTRACTED");
    } finally {
      await scan.done();
    }
  });

  it("marks the gadget phantom, and no pointer or named parameter", async () => {
    const analyses = await analyzeEach({ "lane/impl/join.hpp": IMPL, "key.hpp": PRIORITY, "gate.hpp": `template <typename C> void gate(Match& m, enable_if_t<is_cond<C>::value> flag) {}\n` }, { language: "cpp" });
    const phantoms = (file: string, name: string) => analyses.find((a) => a.filePath === file)!.functions.filter((f) => f.name === name).map((f) => f.params.map((p) => !!p.phantom));
    expect(phantoms("lane/impl/join.hpp", "join")).toEqual([[false, false, false, false, true], [false, false, false, false, false, true]]);
    // The priority trick passes `0` to a pointer to the gadget type: a real parameter.
    expect(phantoms("key.hpp", "key")).toEqual([[false, false], [false, false]]);
    // A named parameter is an argument too.
    expect(phantoms("gate.hpp", "gate")).toEqual([[false, false]]);
  });
});
