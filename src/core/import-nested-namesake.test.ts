import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { ProjectAnalysis } from "../types/analysis.js";
import { scanFiles as scan } from "./scan-testkit.js";

const reached = (summary: ProjectAnalysis, from: string, callName: string): string[] =>
  summary.symbolLinks.filter((l) => l.sourceFile === from && l.callName === callName && l.relation !== "reference").map((l) => `${l.targetFile}:${l.targetSymbol}@${l.targetLine}`);

describe("an imported call links the exported function, never a nested namesake of the target file", () => {
  let summary: ProjectAnalysis;
  let done: () => Promise<void>;
  beforeAll(async () => {
    ({ summary, done } = await scan({
      "ts/factory.ts": `export class Player { train(): void {} }
export class Coach { train(): void {} }
export function pick(): Player { return new Player(); }
export function other() {
  function pick(): Coach { return new Coach(); }
  return pick();
}
`,
      "ts/use.ts": `import { pick } from "./factory";
export const go = () => pick().train();
`,
      "py/factory.py": `class Player:
    def train(self):
        pass

class Coach:
    def train(self):
        pass

def pick() -> Player:
    return Player()

def other():
    def pick() -> Coach:
        return Coach()
    return pick()
`,
      "ts/state.ts": `function clubState() {
  function kickoff() {}
  return { kickoff };
}
export function useClub() { return clubState(); }
`,
      "ts/club.ts": `import { useClub } from "./state";
export function start() {
  const { kickoff } = useClub();
  kickoff();
}
`,
      "rs/src/lib.rs": `pub mod factory;
pub mod use_it;
`,
      "rs/Cargo.toml": `[package]\nname = "league"\nversion = "0.1.0"\n`,
      "rs/src/factory.rs": `pub struct Player;
impl Player { pub fn train(&self) {} }
pub struct Coach;
impl Coach { pub fn train(&self) {} }
pub fn pick() -> Player { Player }
pub fn other() -> Coach {
    fn pick() -> Coach { Coach }
    pick()
}
`,
      "rs/src/use_it.rs": `use crate::factory::pick;
pub fn go() { pick().train(); }
`,
      "py/use.py": `from factory import pick

def go():
    return pick().train()
`,
    }));
  });
  afterAll(async () => done());

  it("TypeScript: the top-level pick and its result type", () => {
    expect(reached(summary, "ts/use.ts", "pick")).toEqual(["ts/factory.ts:pick@3"]);
    expect(reached(summary, "ts/use.ts", "pick().train").join()).toContain("Player.train");
    expect(reached(summary, "ts/use.ts", "pick().train").join()).not.toContain("Coach");
  });

  it("TypeScript: a member destructured from a factory's result still reaches the nested function that defines it", () => {
    expect(reached(summary, "ts/club.ts", "kickoff").join()).toContain("kickoff");
  });

  it("Rust: a nested fn is no import target", () => {
    expect(reached(summary, "rs/src/use_it.rs", "pick").join()).toContain("factory.rs:pick@5");
  });

  it("Python: the top-level def and its result type", () => {
    expect(reached(summary, "py/use.py", "pick")).toEqual(["py/factory.py:pick@9"]);
    expect(reached(summary, "py/use.py", "pick().train").join()).toContain("Player.train");
    expect(reached(summary, "py/use.py", "pick().train").join()).not.toContain("Coach");
  });
});
