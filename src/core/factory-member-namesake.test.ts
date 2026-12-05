import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { ProjectAnalysis } from "../types/analysis.js";
import { scanFiles as scan } from "./scan-testkit.js";

const reached = (summary: ProjectAnalysis, from: string, callName: string): string[] =>
  summary.symbolLinks.filter((l) => l.sourceFile === from && l.callName === callName && l.relation !== "reference").map((l) => `${l.targetSymbol}`);

describe("a destructured factory member links the function of its own factory", () => {
  let summary: ProjectAnalysis;
  let done: () => Promise<void>;
  beforeAll(async () => {
    ({ summary, done } = await scan({
      "match.ts": `export function useMatch() {
  function kickoff(t: string) {}
  return { kickoff };
}
export function useMatchList() {
  function kickoff(list: string[]) {}
  return { kickoff };
}
`,
      "page.ts": `import { useMatch } from "./match";
export function run() {
  const { kickoff } = useMatch();
  kickoff("x");
}
`,
      "squad.ts": `export function useSquad() {
  function pick(t: string) {}
  return { choose: pick };
}
export function useSquadList() {
  function pick(list: string[]) {}
  return { pick };
}
`,
      "lineup.ts": `import { useSquad } from "./squad";
export function run() {
  const { choose } = useSquad();
  choose("x");
}
`,
      "referee.ts": `function createWhistleActions() {
  function blow() {}
  return { blow };
}
export function useCards() {
  function show() {}
  return { show };
}
export function useRef() {
  const { blow } = createWhistleActions();
  return { blow };
}
`,
      "game.ts": `import { useRef } from "./referee";
export interface PlayInput { blow: () => void }
export function usePlay(input: PlayInput) {
  async function handleKickoff() { input.blow(); }
  return { handleKickoff };
}
export function start() {
  const id = 1;
  const { blow } = useRef({ id });
  usePlay({ id, blow, other: id });
}
`,
    }));
  });
  afterAll(() => done());

  it("links useMatch.kickoff, never useMatchList.kickoff", () => {
    expect(reached(summary, "page.ts", "kickoff")).toEqual(["useMatch.kickoff"]);
  });

  it("follows a listed key to the local it names", () => {
    expect(reached(summary, "lineup.ts", "choose")).toEqual(["useSquad.pick"]);
  });

  it("links the nested function a parameter handed a factory member reaches", () => {
    const hits = summary.symbolLinks.filter((l) => l.sourceFile === "game.ts" && l.callName === "input.blow");
    expect(hits.map((l) => l.targetSymbol)).toEqual(["createWhistleActions.blow"]);
  });
});
