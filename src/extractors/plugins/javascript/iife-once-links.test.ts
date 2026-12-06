import { describe, it, expect } from "vitest";
import "../../registry.js"; // side effect: registers tree-sitter grammars
import { scanFiles } from "../../../core/scan-testkit.js";

/**
 * A function body read once (an IIFE, a stored function value) keeps the links its nested scopes need: the
 * helper declared inside, the IIFE-level function values, a local alias of a published function, a function
 * handing itself on. (real-repo FPs of the first reading: the twin copies had carried these by accident.)
 */
describe("links kept once a body is read once", () => {
  const linksOf = async (files: Record<string, string>): Promise<string[]> => {
    const scan = await scanFiles(files);
    try {
      return (scan.summary.symbolLinks ?? []).map((l) => `${l.sourceSymbol}:${l.sourceLine} ${l.callName} -> ${l.targetSymbol}:${l.targetLine}${l.relation === "passes" ? " (passes)" : ""}`);
    } finally {
      await scan.done();
    }
  };

  it("links a helper declared in a function, called from a callback, past top-level namesakes of other arities", async () => {
    const links = await linksOf({
      "pitch.js": `function kick(a) { return a; }
function kick(a, b) { return a + b; }
function score(players, club) {
  function kick(a, b, c, d) { return a + b + c + d; }
  players.forEach(function (player, n) { kick(player, club, n, 0); });
}
`,
    });
    expect(links).toContain("score:5 kick -> score.kick:4");
  });

  it("links a helper declared in a stored function value, called from the function it returns", async () => {
    const links = await linksOf({
      "league.js": `Referee.warn = function (card, minute, club) {
  function note(a, b) { return a + b; }
  return function (x, y, z) { return note(y, 1); };
};
function note(a) { return a; }
function note(a, b, c) { return a + b + c; }
`,
    });
    expect(links).toContain("warn:3 note -> warn.note:2");
  });

  it("links an IIFE-level function value past an outer scope's variable of the name", async () => {
    const links = await linksOf({
      "garage.js": `(function () {
  var cache = {}, park = {}, refuel = {};
  (function () {
    var park = function (a, b) { return a; }, refuel = function (a, b) { return b; },
      drive = function (x) { return refuel(x, 1) || park(x, 2); };
    window.drive = drive;
  })();
})();
function refuel(a, b) { return a + b; }
`,
    });
    expect(links).toContain("drive:5 park -> park:4");
    expect(links).toContain("drive:5 refuel -> refuel:4");
  });

  it("links a call through a local alias of a published function", async () => {
    const links = await linksOf({
      "club.js": `(function () {
  function Club(name) { this.name = name; }
  YAHOO.widget.Club = Club;
})();
(function () {
  var Dom = YAHOO.util.Dom, Club = YAHOO.widget.Club;
  function build(name) { return new Club(name); }
  Dom.ready(build);
})();
`,
    });
    expect(links.some((l) => /^build:7 .*Club -> Club:2$/.test(l))).toBe(true);
  });

  it("links a function that hands itself on, each to its own, among namesakes", async () => {
    const links = await linksOf({
      "bar.js": `var Bar = function () {
  this.first = function () {
    var step = function () { if (more) { Effects.update(step); } };
    step();
  };
  this.second = function () {
    var step = function () { if (more) { Effects.update(step); } };
    Effects.update(step);
  };
};
`,
    });
    expect(links).toContain("Bar.step:3 step -> Bar.step:3 (passes)");
    expect(links).toContain("Bar.step:7 step -> Bar.step:7 (passes)");
  });

  it("does not read a re-published alias as the file's function when the file declares no such function", async () => {
    const links = await linksOf({
      "pitch2.js": `(function () {
  var Club = lib.Club;
  function build() { return new Club(); }
  lib.Club = Club;
})();
function Other() {}
`,
    });
    expect(links.filter((l) => / Club -> /.test(l))).toEqual([]);
  });
});
