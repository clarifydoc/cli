/**
 * A bare row run through a function verb (`CallInfo.throughVerb`) whose object holds only methods: the linker reads
 * the object's member of the verb the site wrote, never the other verb's.
 */
import { describe, it, expect } from "vitest";
import { buildSymbolLinks } from "./symbol-linker.js";
import { analyzeEach } from "./scan-testkit.js";

const callOnly = {
  "rpc.js": `export const rpc = { call(kickoff, hit) { return hit; }, other() {} };
export function play(kickoff, hit) { return rpc.call(kickoff, hit); }
export function replay(kickoff, hit) { return rpc.apply(kickoff, [hit]); }
`,
};

const applyOnly = {
  "coach.js": `export const coach = { apply(team, players) { return players; } };
export function train(team, player) { return coach.call(team, player); }
export function drill(team, player) { return coach.apply(team, [player]); }
`,
};

const verbRow = (analyses: Awaited<ReturnType<typeof analyzeEach>>, fn: string, name: string) =>
  analyses[0]!.functions.find((f) => f.name === fn)!.calls.find((c) => c.name === name)!;
const targets = (analyses: Awaited<ReturnType<typeof analyzeEach>>, fn: string) =>
  buildSymbolLinks(analyses).filter((l) => l.sourceSymbol === fn).map((l) => l.targetSymbol);

describe("a verb row on an object of methods", () => {
  it("links the member of the verb the site wrote", async () => {
    const analyses = await analyzeEach(callOnly);
    expect(verbRow(analyses, "play", "rpc").throughVerb).toBe("call");
    expect(targets(analyses, "play")).toEqual(["rpc.call"]);
  });

  it("reads no member of the other verb (`apply` on an object holding only `call`)", async () => {
    const analyses = await analyzeEach(callOnly);
    expect(verbRow(analyses, "replay", "rpc").throughVerb).toBe("apply");
    expect(targets(analyses, "replay")).not.toContain("rpc.call");
  });

  it("reads no member of the other verb (`call` on an object holding only `apply`)", async () => {
    const analyses = await analyzeEach(applyOnly);
    expect(verbRow(analyses, "train", "coach").throughVerb).toBe("call");
    expect(targets(analyses, "train")).not.toContain("coach.apply");
    expect(verbRow(analyses, "drill", "coach").throughVerb).toBe("apply");
    expect(targets(analyses, "drill")).toEqual(["coach.apply"]);
  });
});
