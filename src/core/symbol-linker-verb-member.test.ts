/**
 * A bare row run through a function verb (`CallInfo.throughVerb`) whose object holds only methods: the linker reads
 * the object's member of the verb the plugin states, and never guesses one where the plugin states none.
 */
import { describe, it, expect } from "vitest";
import { buildSymbolLinks } from "./symbol-linker.js";
import { analyzeEach } from "./scan-testkit.js";

const files = {
  "rpc.js": `export const rpc = { call(kickoff, hit) { return hit; }, other() {} };
export function play(kickoff, hit) { return rpc.call(kickoff, hit); }
`,
};

describe("a verb row on an object of methods", () => {
  it("links the member of the verb the plugin states", async () => {
    const analyses = await analyzeEach(files);
    const row = analyses[0]!.functions.find((f) => f.name === "play")!.calls.find((c) => c.name === "rpc")!;
    expect(row.throughVerb).toBe("call");
    expect(buildSymbolLinks(analyses).filter((l) => l.sourceSymbol === "play").map((l) => l.targetSymbol)).toEqual(["rpc.call"]);
  });

  it("reads no member where the plugin states no verb", async () => {
    const analyses = await analyzeEach(files);
    const row = analyses[0]!.functions.find((f) => f.name === "play")!.calls.find((c) => c.name === "rpc")!;
    row.throughVerb = true;
    expect(buildSymbolLinks(analyses).filter((l) => l.sourceSymbol === "play").map((l) => l.targetSymbol)).not.toContain("rpc.call");
  });
});
