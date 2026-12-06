/**
 * E-651: `std::move(name)` states the kind of the variable it moves, so an overload set is told apart by it.
 */
import { describe, expect, it } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";

const source = `#include <utility>
struct Club { int id; };
struct Player { int shirt; };
int sign(const Club& club) { return 1; }
int sign(const Player& player) { return 2; }
int hire() { Player player; return sign(std::move(player)); }
int found() { Club club; return sign(std::move(club)); }
int both() { Club club; Player player; return sign(std::move(club), 1); }
`;

describe("C++ std::move(name) as an overload argument", () => {
  it("picks the overload of the moved variable's type", async () => {
    const scan = await scanFiles({ "league.cc": source });
    try {
      const links = scan.summary.symbolLinks ?? [];
      const picked = (from: string): string[] => links.filter((l) => l.sourceSymbol === from && l.callName === "sign").map((l) => `${l.targetSymbol}:${l.confidence}`);
      expect(picked("hire")).toEqual(["sign(const Player&):EXTRACTED"]);
      expect(picked("found")).toEqual(["sign(const Club&):EXTRACTED"]);
    } finally { await scan.done(); }
  });
});
