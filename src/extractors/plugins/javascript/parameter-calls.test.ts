import { describe, it, expect } from "vitest";
import "../../registry.js"; // side effect: registers tree-sitter grammars
import { scanFiles } from "../../../core/scan-testkit.js";

const linksOf = (summary: { symbolLinks?: Array<{ sourceFile: string; sourceSymbol: string; callName: string; targetSymbol: string; strategy?: string }> }, file: string) =>
  (summary.symbolLinks ?? []).filter((l) => l.sourceFile === file);

/** A call of a parameter is a value handed in, never the module function of that name. */
describe("a call of a parameter of a callback written in place", () => {
  it("links no module function of the parameter's name, at the top level or in a function (real-repo FP)", async () => {
    const scan = await scanFiles({
      "league.js": `function referee(x) { return x; }
function side(x) { return x; }
function whistle(x) { return x; }
each(["home"], function (side, referee) { referee(side); });
function play(matches) { matches.forEach(function (match, whistle) { whistle(match); }); }
`,
    });
    try {
      const calls = linksOf(scan.summary, "league.js").filter((l) => ["referee", "side", "whistle"].includes(l.callName));
      expect(calls).toEqual([]);
    } finally { await scan.done(); }
  });

  it("runs no function a module variable of that name holds (real-repo FP)", async () => {
    const scan = await scanFiles({
      "league.js": `function kickoff(x) { return x; }
var whistle = kickoff;
each(["home"], function (side, whistle) { whistle(side); });
!function (e, t, n) { t(n); }(1, 2, 3);
`,
    });
    try {
      const calls = linksOf(scan.summary, "league.js").filter((l) => l.callName === "whistle" || l.callName === "t");
      expect(calls).toEqual([]);
    } finally { await scan.done(); }
  });

  it("keeps a shorthand destructured parameter, which names the property it binds, and drops a renamed one (real-repo FP)", async () => {
    const scan = await scanFiles({
      "squad.js": `export const pickSquad = (x) => x;
`,
      "match.js": `export function kickoff(game) {
  import("./squad").then(({ pickSquad }) => pickSquad(game));
}
function fixture(run) {
  try {
    const publish = (options = {}) => options;
    run({ publish });
  } finally {
    run({});
  }
}
test("publishes the squad", () => {
  fixture(({ publish }) => {
    const result = publish();
    return result;
  });
});
function whistle(x) { return x; }
fixture(({ chain: whistle }) => whistle());
`,
    });
    try {
      const calls = linksOf(scan.summary, "match.js");
      expect(calls.some((l) => l.callName === "pickSquad" && l.targetSymbol === "pickSquad")).toBe(true);
      expect(calls.some((l) => l.callName === "publish")).toBe(true);
      // A renamed property is a value handed in, never the module function of the local's name.
      expect(calls.filter((l) => l.callName === "whistle")).toEqual([]);
    } finally { await scan.done(); }
  });

  it("keeps a call of a local the callback, or a function nearer than it, assigns over its parameter (real-repo FP)", async () => {
    const scan = await scanFiles({
      "locale.js": `wrap(function (e, t, r) { var r = function (n) { return n; }, o = function (n) { return function (a) { return r(a); }; }; return o; });
`,
      "bundle.js": `load({ 7: function (e, t, r) { !function (a, b) { b(1); }(0, function (e) { var t = 1, r = function (n) { return n; }, o = function (n) { return function (a) { return r(a); }; }; return o; }); } });
`,
    });
    try {
      expect(linksOf(scan.summary, "locale.js").some((l) => l.callName === "r" && l.targetSymbol.endsWith("r"))).toBe(true);
      // A nearer function's `var` binds the name before the outer factory's parameter does.
      expect(linksOf(scan.summary, "bundle.js").some((l) => l.callName === "r" && l.targetSymbol.endsWith("r"))).toBe(true);
    } finally { await scan.done(); }
  });

  it("keeps a call of a dependency-injected factory's parameter, which names a module", async () => {
    const scan = await scanFiles({
      "club.js": `function Kit(x) { return x; }
define("club", ["kit"], function (Kit) { Kit(1); });
`,
    });
    try {
      expect(linksOf(scan.summary, "club.js").some((l) => l.callName === "Kit")).toBe(true);
    } finally { await scan.done(); }
  });
});

/** In a minified one-line bundle the columns, not the line, say which function holds a call. */
describe("a handed-in callback called from a wrapper on a shared line", () => {
  it("is not read through a sibling function's parameter of the same name (real-repo FP)", async () => {
    const scan = await scanFiles({
      "bundle.js": `function pos(x){return x}function top(x){return x}function kick(e){var o=e;return o}kick(pos);kick(top);function wrapKick(e,t){function p(){return e.apply(t,[])}return p}var d=wrapKick(function(){return 1},10);\n`,
    });
    try {
      const flows = linksOf(scan.summary, "bundle.js").filter((l) => l.strategy === "value-flow" && l.callName === "e");
      expect(flows.filter((l) => ["pos", "top"].includes(l.targetSymbol))).toEqual([]);
    } finally { await scan.done(); }
  });
});

/** A name an enclosing anonymous function takes as a parameter is a value handed in where a nested function hands it on. */
describe("a parameter of the function a helper is written in, handed on", () => {
  it("never reaches the module function of that name (real-repo FP)", async () => {
    const scan = await scanFiles({
      "league.js": `function hit(x) { return x; }
function judge(match, whistle) { return whistle.call(this, match); }
var referee = {
  key: "play",
  value: function (match, hit) {
    function scan(m) { return judge(m, hit); }
    return scan(match);
  },
};
`,
    });
    try {
      const flows = linksOf(scan.summary, "league.js").filter((l) => l.strategy === "value-flow");
      expect(flows.filter((l) => l.targetSymbol === "hit")).toEqual([]);
    } finally { await scan.done(); }
  });
});

/** A destructured prop is a value handed in, never the module variable of its name that another statement fills. */
describe("a call of a destructured prop beside a module variable of that name", () => {
  it("runs no function the module variable holds (real-repo FP)", async () => {
    const scan = await scanFiles({
      "league.js": `function kickoff(x) { return x; }
let whistle = null;
whistle = kickoff;
const Club = ({ onWhistle: whistle, onFoul }) => { return whistle(1); };
const Garage = ({ onWhistle: whistle }) => { return (e) => { whistle?.(e); }; };
`,
    });
    try {
      const flows = linksOf(scan.summary, "league.js").filter((l) => l.strategy === "value-flow");
      expect(flows).toEqual([]);
    } finally { await scan.done(); }
  });
});
