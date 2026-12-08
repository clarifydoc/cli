import { describe, it, expect } from "vitest";
import "../../registry.js"; // side effect: registers tree-sitter grammars
import { analyzeEach, scanFiles } from "../../../core/scan-testkit.js";

/**
 * A bundler wraps each module in an arrow written in place (`build(((e, t) => { … }))`): the functions it declares are
 * named by that wrapper alone, whatever it hands on under another name (`t.exports = lap`, `return lap`). Only a store
 * into a global or an outer name leaves the scope by its name. (real-repo FP: namesakes of a minified dashboard bundle)
 */
describe("a function declared in a bundler's module wrapper", () => {
  const files = {
    "bundle.js": `var Club = 1;
function kickoff() { return 1; }
var wrapMatch = build(((e, t) => { function kickoff() { return 2; } function lap() { return kickoff(); } t.exports = lap; })), wrapTable = build(((e, t) => { function kickoff() { return 3; } function whistle() { return 4; } window.referee = whistle; t.exports = kickoff; })), { assist } = build(() => { function assist() { return 6; } return { assist }; }), wrapPage = build((($scope) => { function load() { return 5; } $scope.load = load; }));
function play() { return kickoff(); }
function stop() { return whistle(); }
function refresh() { return load() + assist(); }
`,
  };

  it("is local to the wrapper unless a global or outer name receives it", async () => {
    const [bundle] = await analyzeEach(files);
    const local = bundle!.functions.filter((f) => f.localTo).map((f) => f.name).sort();
    expect(local).toEqual(["kickoff", "kickoff", "lap"]);
    expect(bundle!.functions.find((f) => f.name === "whistle")?.localTo).toBeUndefined();
    expect(bundle!.functions.find((f) => f.name === "load")?.localTo).toBeUndefined();
    expect(bundle!.functions.find((f) => f.name === "assist")?.localTo).toBeUndefined();
  });

  it("is never reached by its name from outside the wrapper", async () => {
    const scan = await scanFiles(files);
    try {
      const reached = scan.summary.symbolLinks.filter((l) => l.sourceSymbol === "play").map((l) => l.targetLine);
      expect(reached).toEqual([2]);
      expect(scan.summary.symbolLinks.some((l) => l.sourceSymbol === "stop" && l.targetSymbol === "whistle")).toBe(true);
    } finally {
      await scan.done();
    }
  });
});

/** A callback inside the walked function that takes a parameter of the function's own name reads its own value. */
describe("a nested function's parameter named like the walked function's", () => {
  it("is no copy of the walked function's formal", async () => {
    const [file] = await analyzeEach({
      "hist.js": `export function createHistory(e) {
  const listeners = new Set();
  return { subscribe: (e) => { listeners.add(e); }, notify: () => listeners.forEach((e) => e()), e };
}
`,
    });
    const flow = file!.functions.find((f) => f.name === "createHistory")!.valueFlow ?? [];
    expect(flow.filter((f) => f.kind === "copy" && f.from.name === "e" && f.to.name === "listeners")).toEqual([]);
  });
});

/** A top-level class and a wrapper-local function share one name: `new Match()` outside the wrapper is the class. (real-repo FP) */
describe("a class named like a function local to a bundler's module wrapper", () => {
  it("is what an instantiation outside the wrapper reaches", async () => {
    const scan = await scanFiles({
      "bundle.js": `var Match = class { constructor(players = []) { this.players = players; } };
function kickoff() { return new Match(["a"]); }
var wrapPitch = build(((e, t) => {
function Match(x, y) { return x; }
function lap() { return Match(1, 2); }
t.exports = lap;
}));
`,
    });
    try {
      const links = scan.summary.symbolLinks.filter((l) => l.sourceSymbol === "kickoff");
      expect(links.some((l) => l.targetLine === 1)).toBe(true);
      expect(links.every((l) => l.targetLine !== 4)).toBe(true);
    } finally {
      await scan.done();
    }
  });
});

/** A function a test suite's callback declares and only hands to a call (`register(warmUp)`) stays the callback's own. */
describe("a function a suite callback declares and hands to a call", () => {
  it("is reached inside the callback, never by its name from outside it", async () => {
    const scan = await scanFiles({
      "league.test.js": `function substitute() { return 0; }
describe("league", () => {
  function substitute() { return 1; }
  function warmUp() { return 2; }
  register(substitute);
  register(warmUp);
  it("plays", () => { substitute(); });
});
function kickoff() { return substitute(); }
function stretch() { return warmUp(); }
`,
    });
    try {
      const reached = (from: string) => scan.summary.symbolLinks.filter((l) => l.sourceSymbol === from && l.relation === "calls").map((l) => `${l.targetSymbol}:${l.targetLine}`);
      expect(reached("league › plays")).toEqual(["league.substitute:3"]);
      expect(reached("kickoff")).toEqual(["substitute:1"]);
      expect(reached("stretch")).toEqual([]);
    } finally {
      await scan.done();
    }
  });
});
