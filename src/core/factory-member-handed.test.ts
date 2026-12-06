import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { ProjectAnalysis } from "../types/analysis.js";
import { scanFiles as scan } from "./scan-testkit.js";

const targets = (summary: ProjectAnalysis, from: string, callName: string): string[] =>
  summary.symbolLinks.filter((l) => l.sourceFile === from && l.callName === callName && l.relation !== "reference").map((l) => `${l.targetFile}:${l.targetSymbol}`);

describe("a destructured factory member handed on in an options object", () => {
  let summary: ProjectAnalysis;
  let done: () => Promise<void>;
  beforeAll(async () => {
    ({ summary, done } = await scan({
      "match.ts": `export function useMatch() {
  function kickoff() {}
  return { kickoff };
}
export function useMatchList() {
  function kickoff() {}
  return { kickoff };
}
`,
      "useSchedule.ts": `export interface Options { kickoff: () => void; start: () => void }
export function useSchedule(opts: Options) {
  opts.kickoff();
}
export function usePlan(opts: Options) {
  opts.start();
}
`,
      "page.ts": `import { useMatch } from "./match";
import { useSchedule, usePlan } from "./useSchedule";
export function shorthand() {
  const { kickoff } = useMatch();
  useSchedule({ kickoff });
}
export function renamed() {
  const { kickoff } = useMatch();
  usePlan({ kickoff: () => {}, start: kickoff });
}
`,
      "club.ts": `export function createClubKit() {
  function wear() {}
  return { wear };
}
export function useClubKit() {
  function wear() {}
  return { wear };
}
export function dress() {
  const { wear } = createClubKit();
  usePut({ wear });
}
export interface Put { wear: () => void }
export function usePut(opts: Put) {
  opts.wear();
}
`,
    }));
  });
  afterAll(() => done());

  it("links the factory's function for the shorthand", () => {
    expect(targets(summary, "useSchedule.ts", "opts.kickoff")).toEqual(["match.ts:useMatch.kickoff"]);
  });

  it("links it for a renamed key", () => {
    expect(targets(summary, "useSchedule.ts", "opts.start")).toEqual(["match.ts:useMatch.kickoff"]);
  });

  it("links a factory of the same file", () => {
    expect(targets(summary, "club.ts", "opts.wear")).toEqual(["club.ts:createClubKit.wear"]);
  });
});
