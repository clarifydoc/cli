/**
 * A short name (a bundle's `e`, `t`, `L`) is bound at the top level and again by a scope inside it: a call of the inner
 * binding gets no link from what the module's name holds (`nearer` on the `invoke` fact).
 */
import { describe, it, expect } from "vitest";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import type { SymbolLink } from "../../../types/analysis.js";
import { analyzeEach } from "../../../core/scan-testkit.js";

const linksOf = async (lines: string[]): Promise<SymbolLink[]> =>
  buildSymbolLinks(await analyzeEach({ "src/league.js": [...lines, ""].join("\n") }, { language: "javascript" }));
const targets = (links: SymbolLink[], sourceSymbol: string, callName: string): string[] =>
  links.filter((l) => l.sourceSymbol === sourceSymbol && l.callName === callName).map((l) => `${l.targetSymbol}:${l.targetLine}`).sort();

describe("a module name an inner scope binds again", () => {
  it("leaves a call to the function a nearer scope declares, not to what the module's namesake holds (real-repo FP)", async () => {
    const links = await linksOf([
      "function whistle() {}",
      "function pick(side) { return side; }",
      "var kickoff = pick(whistle);",
      "var build = wrap(((club) => {",
      "  function kickoff(match) { return match; }",
      "  function play(match) { kickoff(match); }",
      "  club.play = play;",
      "}));",
      "function restart() { kickoff(); }",
    ]);
    expect(targets(links, "play", "kickoff")).toEqual(["kickoff:5"]);
    // The module's own reader still runs what the module's name holds.
    expect(targets(links, "restart", "kickoff")).toContain("whistle:1");
  });

  it("reads an element of a rest parameter as a value handed in, not as the module's list (real-repo FP)", async () => {
    const links = await linksOf([
      "function whistle() {}",
      "var moves = [];",
      "moves.push(whistle);",
      "function firstOf(...moves) {",
      "  return function (match) { for (let i = 0; i < moves.length; i++) if (moves[i](match)) return true; return false; };",
      "}",
      "function runAll(i) { moves[i](); }",
    ]);
    expect(targets(links, "firstOf", "moves[]")).toEqual([]);
    expect(targets(links, "runAll", "moves[]")).toEqual(["whistle:1"]);
  });

  it("keeps the nearer function's call from what another function stores in the module's name", async () => {
    const links = await linksOf([
      "function whistle() {}",
      "var kickoff = null;",
      "function arm() { kickoff = whistle; }",
      "var build = wrap(((club) => {",
      "  function kickoff(match) { return match; }",
      "  function play(match) { kickoff(match); }",
      "  club.play = play;",
      "}));",
      "function restart() { kickoff(); }",
    ]);
    expect(targets(links, "play", "kickoff")).not.toContain("whistle:1");
    expect(targets(links, "restart", "kickoff")).toEqual(["whistle:1"]);
  });

  it("still links a member an enclosing function's parameter holds, whatever the module calls by that name", async () => {
    const links = await linksOf([
      "var club = null;",
      "var feature = { createTable: (club) => {",
      "  club.setPage = (page) => page;",
      "  club.firstPage = () => club.setPage(0);",
      "} };",
    ]);
    expect(links.filter((l) => l.callName === "club.setPage").map((l) => l.targetLine)).toEqual([3]);
  });

  it("still follows a write to the module's own name from inside a closure", async () => {
    const links = await linksOf([
      "function whistle() {}",
      "var onGoal = null;",
      "var board = (start) => {",
      "  const set = () => { onGoal = whistle; };",
      "  return { set };",
      "};",
      "function score() { onGoal(); }",
    ]);
    expect(targets(links, "score", "onGoal")).toEqual(["whistle:1"]);
  });
});
