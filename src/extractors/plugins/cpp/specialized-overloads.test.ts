/**
 * Overloads a call's arguments tie, told apart as a C++ compiler does without evaluating a constraint: an overload whose
 * parameter names the argument's type outranks one whose template parameter would deduce it (partial ordering), and a
 * template parameter only a defaulted parameter mentions is deduced from no argument the call leaves out.
 */
import { describe, expect, it } from "vitest";
import { analyzeEach, scanFiles } from "../../../core/scan-testkit.js";

const SCAN = `#pragma once
namespace league {
template <typename Stream, typename Tape>
std::size_t scan_until(Stream& s, Tape&& t, char mark, error_code& ec,
    constraint_t<is_tape_v1<Tape>::value> = 0) { return 0; }
template <typename Stream, typename Alloc>
std::size_t scan_until(Stream& s, basic_reel<Alloc>& r, char mark, error_code& ec) { return 0; }
template <typename Stream, typename Tape>
std::size_t scan_until(Stream& s, Tape t, char mark, error_code& ec,
    constraint_t<is_tape_v2<Tape>::value> = 0) { return 0; }
template <typename Stream, typename Tape, typename Rule>
std::size_t scan_until(Stream& s, Tape&& t, Rule rule, error_code& ec,
    constraint_t<is_rule<Rule>::value> = 0) { return 0; }
template <typename Stream, typename Tape>
inline std::size_t scan_until(Stream& s, Tape&& t, char mark,
    constraint_t<is_tape_v1<Tape>::value> = 0)
{
  error_code ec;
  std::size_t n = scan_until(s, static_cast<Tape&&>(t), mark, ec);
  return n;
}
template <typename Stream, typename Tape, typename Rule>
std::size_t scan_until(Stream& s, Tape t, Rule rule, error_code& ec,
    constraint_t<is_rule<Rule>::value> = 0) { return 0; }
}
`;

const LOAD = `#pragma once
namespace league {
template <class T> void load(Club& c, T token) {}
template <class T, class Cond> void load(Club& c, Cond cond, T token) {}
template <class T, class Cond, class = enable_if_t<is_cond<Cond>>> void load(Club& c, T token, Cond cond = Cond()) {}
}
`;

const USE = `#include "load.hpp"
void kickoff(Club& club, Whistle token) {
  league::load(club, token);
}
void replay(Club& club, Whistle token, Offside rule) {
  league::load(club, token, rule);
}
`;

describe("C++ overloads the arguments tie", () => {
  it("leave out an overload whose template parameter takes the argument a tied one names exactly", async () => {
    const scan = await scanFiles({ "CMakeLists.txt": "project(league)\n", "scan.hpp": SCAN });
    try {
      const links = (scan.summary.symbolLinks ?? []).filter((l) => l.callName === "scan_until");
      expect(links).toHaveLength(1);
      // `mark` is a `char`: the three overloads naming `char` tie; the two taking a `Rule` are less specialized.
      expect(SCAN.split("\n")[links[0]!.targetLine - 1]).toContain("Tape&& t, char mark, error_code& ec");
      expect([links[0]!.confidence, links[0]!.overloadsFit]).toEqual(["AMBIGUOUS", 3]);
    } finally {
      await scan.done();
    }
  });

  it("never reach an overload whose template parameter only a parameter the call leaves to its default names", async () => {
    const scan = await scanFiles({ "CMakeLists.txt": "project(league)\n", "load.hpp": LOAD, "use.cpp": USE });
    try {
      const at = (caller: string) => (scan.summary.symbolLinks ?? []).filter((l) => l.callName === "league.load" && l.sourceSymbol === caller).map((l) => LOAD.split("\n")[l.targetLine - 1]);
      expect(at("kickoff")).toEqual(["template <class T> void load(Club& c, T token) {}"]);
      // Three arguments: the condition is passed, so both three-parameter overloads stay a tie.
      expect(at("replay")).toHaveLength(1);
      expect(at("replay")[0]).not.toContain("T token) {}");
    } finally {
      await scan.done();
    }
  });

  it("states the argument count that deduces every template parameter", async () => {
    const [load] = await analyzeEach({ "load.hpp": LOAD }, { language: "cpp" });
    expect(load!.functions.filter((f) => f.name === "load").map((f) => f.deducingArgCount)).toEqual([undefined, undefined, 3]);
  });
});
