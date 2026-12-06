/**
 * E-593: an argument typed by a class nested in another (`League::Striker`, derived from `Player`) is that class for the
 * overload pass, found by its simple name, only where one class of the project is nested under it.
 */
import { describe, expect, it } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";
import { templateParameterNamesOf } from "./classes.js";

const SOURCE = `struct Player { int id; };
struct Referee { int id; };
struct Car { int id; };
struct League {
  struct Striker : Player { int goals; };
  struct Seat : Car { int row; };
  void sign(const Player& p) {}
  void sign(int shirt) {}
  void ref(const Referee& r) {}
  void ref(const Player& p) {}
};
struct Garage {
  struct Seat : Referee { int row; };
};
void viaNested(League& league, League::Striker s) { league.sign(s); }
void viaNestedRef(League& league, League::Striker s) { league.ref(s); }
void viaTwin(League& league, League::Seat s) { league.ref(s); }
`;

describe("C++ overloads over an argument of a nested class (E-593)", () => {
  it("passes a nested derived class where its base is taken, never where an unrelated class is", async () => {
    const scan = await scanFiles({ "CMakeLists.txt": "project(league)\n", "league.cc": SOURCE });
    try {
      const lines = SOURCE.split("\n");
      const by = (caller: string) => (scan.summary.symbolLinks ?? []).filter((l) => l.sourceSymbol === caller && /sign|ref/.test(l.callName))
        .map((l) => `${l.confidence === "AMBIGUOUS" ? "ambiguous: " : ""}${lines[l.targetLine - 1]!.trim()}`);
      expect(by("viaNested")).toEqual(["void sign(const Player& p) {}"]);
      expect(by("viaNestedRef")).toEqual(["void ref(const Player& p) {}"]);
      // Two classes nested under `Seat`: the name says nothing, so no overload is ruled out by it.
      expect(by("viaTwin")[0]).toMatch(/^ambiguous: /);
    } finally {
      await scan.done();
    }
  });

  it("leaves the name to a template parameter some file declares so", async () => {
    const withParameter = `${SOURCE}template <class Striker> void viaParameter(League& league, Striker s) { league.sign(s); }\n`;
    const scan = await scanFiles({ "CMakeLists.txt": "project(league)\n", "league.cc": withParameter });
    try {
      const links = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceSymbol === "viaNested" && /sign/.test(l.callName));
      expect(links.map((l) => l.confidence)).toEqual(["AMBIGUOUS"]);
    } finally {
      await scan.done();
    }
  });

  it("states every template-head parameter name of the file, wherever the head sits", () => {
    expect(templateParameterNamesOf(["template <class Source, typename... Rest>", "struct A {};", "template <class Source,", "          class Dest>", "void f();"]).sort()).toEqual(["Dest", "Rest", "Source"]);
  });
});
