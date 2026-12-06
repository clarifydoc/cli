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
});
