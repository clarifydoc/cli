import { describe, it, expect } from "vitest";
import "../../registry.js"; // side effect: registers tree-sitter grammars
import { analyzeEach } from "../../../core/scan-testkit.js";

/** A function declared in a plain IIFE body is one entry of `FileAnalysis.functions`, not two with the same span. */
describe("an IIFE body is read once", () => {
  it("lists each function of a function or arrow IIFE once", async () => {
    const [league, garage, shapes, stored] = await analyzeEach({
      "league.js": `(function () {
  function whistle() { return 1; }
  window.whistle = whistle;
})();
`,
      "garage.js": `;(() => {
  const park = () => 2;
  function refuel() { return park(); }
  refuel();
})();
`,
      "shapes.js": `(function (Club) {
  Club.kickoff = function () { return 1; };
  Club.Match.prototype.score = function () { return 2; };
})(window.Club);
(function () { function inner() {} })(function named() {});
`,
      // A function value a statement stores: its named functions are read once too.
      "stored.js": `Club.prototype.run = function () { function lap() { return 1; } return lap(); };
exports.park = () => { function brake() { return 2; } brake(); };
`,
    }, { language: "javascript" });
    const spans = (a: typeof league) => a!.functions.map((f) => `${f.name}:${f.line}-${f.endLine}`);
    expect(spans(league)).toEqual(["whistle:2-2"]);
    expect(spans(garage)).toEqual(["park:2-2", "refuel:3-3"]);
    expect(spans(stored).sort()).toEqual(["Club.run:1-1", "brake:2-2", "lap:1-1", "park:2-2"]);
    expect(spans(shapes)).toEqual(["kickoff:2-2", "Match.score:3-3", "inner:5-5"]);
  });
});
