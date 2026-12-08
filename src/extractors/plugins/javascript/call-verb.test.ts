import { describe, it, expect } from "vitest";
import "../../registry.js"; // side effect: registers tree-sitter grammars
import { analyzeEach, scanFiles } from "../../../core/scan-testkit.js";

/** `kickoff.call(this, match)` and `kickoff.apply(this, list)` are calls of `kickoff`; a borrowed built-in method is not. */
describe("a call spelled through call / apply", () => {
  const files = {
    "kickoff.ts": `export function kickoff(match: string) { return match; }
export function slice(club: string) { return club; }
export function max(a: number) { return a; }
export function log(line: string) { return line; }
export function cb(m: string) { return m; }
export function plugin(c: string) { return c; }
`,
    "league.ts": `import { kickoff } from "./kickoff";
import { slice, max, log, cb as unrelated, plugin } from "./kickoff";
export function celebrate(match: string) { return match; }
export function run(match: string, cb: (m: string) => void) {
  kickoff.call(this, match);
  kickoff.apply(null, [match]);
  celebrate.call(null, match);
  Array.prototype.slice.call(arguments);
  Math.max.apply(Math, [1, 2]);
  console.log.apply(console, [match]);
  Function.prototype.call.call(celebrate, null, match);
  cb.call(this, match);
  // A method that is merely named apply or call: no function verb, as the first argument is no receiver.
  const rpc = { call: (n: string, a: string) => n + a, apply: (o: object) => o };
  rpc.call("kickoff", match);
  plugin.apply({ match });
  celebrate.call(match, match);
}
export class Referee {
  apply(room: string, user: string) { return room + user; }
  setVolume(room: string) { this.apply(room, "x"); }
}
export class Club {
  kickoff(m: string) { return m; }
  go(m: string) { this.kickoff.call(this, m); }
}
`,
  };

  it("names the row after the callee, skips the receiver in the argument index and states no list for apply", async () => {
    const [, league] = await analyzeEach(files);
    const rows = league!.functions.find((f) => f.name === "run")!.calls;
    const at = (line: number, name: string) => rows.find((c) => c.line === line && c.name === name);
    expect(at(5, "kickoff")).toMatchObject({ argCount: 1, argOrigins: [{ index: 0, origin: { kind: "param", name: "match" } }] });
    expect(at(6, "kickoff")?.argCount).toBeUndefined();
    expect(at(6, "kickoff")?.argOrigins).toBeUndefined();
    expect(at(7, "celebrate")).toMatchObject({ argCount: 1 });
    // A built-in's borrowed method keeps its own spelling.
    for (const name of ["Array.prototype.slice.call", "Math.max.apply", "console.log.apply", "Function.prototype.call.call"]) {
      expect(rows.some((c) => c.name === name), name).toBe(true);
    }
    expect(rows.some((c) => c.name === "kickoff.call" || c.name === "slice" || c.name === "max" || c.name === "log")).toBe(false);
  });

  it("keeps a method named apply or call a method call", async () => {
    const [, league] = await analyzeEach(files);
    const names = (fn: string) => league!.classes.flatMap((c) => c.methods).find((m) => m.name === fn)!.calls.map((c) => c.name);
    expect(names("setVolume")).toEqual(["this.apply"]);
    const rows = league!.functions.find((f) => f.name === "run")!.calls.map((c) => c.name);
    expect(rows).toEqual(expect.arrayContaining(["rpc.call", "plugin.apply"]));
  });

  it("links the callee, and never a namesake of a built-in or of a parameter", async () => {
    const scan = await scanFiles(files);
    try {
      const links = scan.summary.symbolLinks.filter((l) => l.sourceFile === "league.ts" && (l.sourceSymbol === "run" || l.sourceSymbol === "Club.go"));
      const reached = links.map((l) => `${l.sourceSymbol} -> ${l.targetFile}:${l.targetSymbol}`);
      expect(reached).toContain("run -> kickoff.ts:kickoff");
      expect(reached).toContain("run -> league.ts:celebrate");
      expect(reached).toContain("Club.go -> league.ts:Club.kickoff");
      expect(reached.filter((r) => /plugin/.test(r))).toEqual([]);
      expect(reached.filter((r) => /slice|max|log|:cb/.test(r))).toEqual([]);
    } finally {
      await scan.done();
    }
  });

  /** The shapes a name-only match, a parameter or a same-named method turned into a false link (real-repo FP). */
  const guarded = {
    "club.ts": `export class Pitch { refresh() { return 1; } check(x: number) { return x; } }
export function handler(e: number) { return e; }
export function whistle(a: number) { return a; }
export function kit(s: string) { return s; }
export function createClub() { return { squad: {} }; }
`,
    "wrap.js": `import { kit } from "./club";
export function wrapPitch(parent) {
  parent.refresh.apply(this, arguments);
  parent.check.call(this, 1);
}
export function onKickoff(handler) {
  var go = function () { handler.apply(me, arguments); };
  return go;
}
(function (name, whistle) {
  var run = function () { return whistle.apply(this, arguments); };
})(1, 2);
function referee(side) { return side; }
function linesman(side) { return side; }
export function round() {
  each(["home", "away"], function (side, referee) { referee.call(this, side); });
  [1, 2].map(function (linesman) { return linesman.apply(this, arguments); }, [1]);
}
export const league = {
  kit() { return kit.apply(this, arguments); },
  other() { return kit.call(this, "x"); },
};
function Bench(kind) { return kind; }
define("squad", ["base", "bench"], function (Base, Bench) {
  function Reserve() { Bench.call(this, "reserve"); }
  return Reserve;
});
export class Coach {
  kit(x) { return kit.call(this, x); }
}
export function squadTest(club) {
  club.squad.apply([1, 2], "foo");
  club.squad.apply({ a: 1 });
  club.squad.apply(this, "foo");
}
`,
  };

  it("keeps a member chain from linking by its leaf alone, a parameter and a same-named method from linking at all", async () => {
    const scan = await scanFiles(guarded);
    try {
      const reached = scan.summary.symbolLinks.filter((l) => l.sourceFile === "wrap.js").map((l) => `${l.sourceSymbol} ${l.callName} -> ${l.targetFile}:${l.targetSymbol}`);
      expect(reached.filter((r) => /refresh|check/.test(r))).toEqual([]);
      expect(reached.filter((r) => /referee|linesman/.test(r))).toEqual([]);
      expect(reached.filter((r) => /^league\.kit /.test(r) && /club\.ts:kit/.test(r))).toEqual([]);
      expect(reached).toContain("league.other kit -> club.ts:kit");
      // A class method is no binding of its name: the import is what its body calls.
      expect(reached).toContain("Coach.kit kit -> club.ts:kit");
      // A parameter the dependency list of a factory names is the module, which the project declares.
      expect(reached).toContain("Reserve Bench -> wrap.js:Bench");
      // A data list beside a callback names no modules: the callback's parameters are values handed in.
      expect(reached.filter((r) => /referee|linesman/.test(r))).toEqual([]);
    } finally {
      await scan.done();
    }
  });

  it("reads apply as a method when it is handed a literal receiver or a string", async () => {
    const [, wrap] = await analyzeEach(guarded);
    const rows = wrap!.functions.find((f) => f.name === "squadTest")!.calls;
    expect(rows.some((c) => c.name === "club.squad.apply")).toBe(true);
    expect(rows.some((c) => c.name === "club.squad")).toBe(false);
    const through = wrap!.functions.find((f) => f.name === "wrapPitch")!.calls;
    expect(through.find((c) => c.name === "parent.refresh")?.throughVerb).toBe("apply");
  });
});

/** An object whose method is named `call` or `apply`: the row names the object, and the link goes to the method. */
describe("a method named call or apply on an object", () => {
  const files = {
    "rpc.js": `export const rpc = { call(kickoff, hit) { return hit; }, other() {} };
export const bus = { apply(kickoff, list) { return list; } };
function helper(a) { return a; }
export function play(kickoff, hit) { return rpc.call(kickoff, hit); }
export function pass(kickoff, list) { return bus.apply(kickoff, list); }
export function go(a) { return helper.call(null, a); }
`,
  };

  it("links the method, and still the function of a real verb call", async () => {
    const scan = await scanFiles(files);
    try {
      const reached = scan.summary.symbolLinks.map((l) => `${l.sourceSymbol} -> ${l.targetSymbol}`);
      expect(reached).toContain("play -> rpc.call");
      expect(reached).toContain("pass -> bus.apply");
      expect(reached).toContain("go -> helper");
      expect(reached).not.toContain("play -> rpc");
    } finally {
      await scan.done();
    }
  });
});

describe("a local variable named like an unimported object", () => {
  it("links no method of that object", async () => {
    const scan = await scanFiles({
      "pitch.js": `export function run2() { const handler = makeIt(); handler.call(null, 2); }\n`,
      "club.js": `export const handler = { call() { return 1; } };\n`,
    });
    try {
      expect(scan.summary.symbolLinks.filter((l) => l.sourceSymbol === "run2")).toEqual([]);
    } finally {
      await scan.done();
    }
  });
});

/** A receiver the caller binds as a typed local: `r.call(x, y)` is the method its type declares. */
describe("a method named call on a typed local", () => {
  it("links the method of the local's class, never a namesake class's", async () => {
    const scan = await scanFiles({
      "referee.ts": `export class Referee { call(a: string, b: string) { return a + b; } }
export class Linesman { call(a: string, b: string) { return b + a; } }
`,
      "match.ts": `import { Referee } from "./referee";
export function startMatch(x: string, y: string) { const r = new Referee(); return r.call(x, y); }
export function guess(x: string) { const r = pick(); return r.call(x, x); }
`,
    });
    try {
      const reached = (from: string) => scan.summary.symbolLinks.filter((l) => l.sourceSymbol === from && l.callName === "r").map((l) => `${l.targetFile}:${l.targetSymbol}`);
      expect(reached("startMatch")).toEqual(["referee.ts:Referee.call"]);
      expect(reached("guess")).toEqual([]);
    } finally {
      await scan.done();
    }
  });

  it("takes the member of the verb the site wrote, never the other one", async () => {
    const scan = await scanFiles({
      "match.js": `export class Referee { apply(rule) { return rule; } }
export class Whistle { call(a) { return a; } apply(a) { return a; } }
export function startMatch(x, y) { const r = new Referee(); return r.call(x, y); }
export function blow(x) { const w = new Whistle(); return w.call(x); }
export function signal(x) { const w = new Whistle(); return w.apply(x, []); }
`,
    });
    try {
      const reached = (from: string, name: string) => scan.summary.symbolLinks.filter((l) => l.sourceSymbol === from && l.callName === name).map((l) => l.targetSymbol);
      expect(reached("startMatch", "r")).toEqual([]);
      expect(reached("blow", "w")).toEqual(["Whistle.call"]);
      expect(reached("signal", "w")).toEqual(["Whistle.apply"]);
    } finally {
      await scan.done();
    }
  });
});

describe("a bare call through call beside a plain call of the name", () => {
  it("is one row of the callee", async () => {
    const [file] = await analyzeEach({
      "half.js": `function substitute() { return 1; }
export function halfTime() { substitute(); substitute.call(this); }
export function kit(club) { club.kick(); club.kick.call(this); }
`,
    });
    const rows = (name: string) => file!.functions.find((f) => f.name === name)!.calls.map((c) => `${c.name}${c.throughVerb ? " verb" : ""}`);
    expect(rows("halfTime")).toEqual(["substitute"]);
    expect(rows("kit")).toEqual(["club.kick", "club.kick verb"]);
  });
});
