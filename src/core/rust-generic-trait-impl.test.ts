import { describe, it, expect } from "vitest";
import { scanFiles } from "./scan-testkit.js";

/** A call through a generic Rust trait reaches the one implementation's method (`impl Scout<Pitch> for Club`). */
describe("Rust generic trait implementations", () => {
  it("links a call on a `dyn Scout<Pitch>` parameter to the one impl's method", async () => {
    const scan = await scanFiles({
      "src/lib.rs": [
        "pub struct Pitch;",
        "pub trait Scout<S> { fn report(&self, s: &S) -> u32; }",
        "pub struct Club;",
        "pub trait Rival { fn report(&self) -> u32; }",
        "impl Rival for Club { fn report(&self) -> u32 { 2 } }",
        "impl Scout<Pitch> for Club { fn report(&self, s: &Pitch) -> u32 { 1 } }",
        "pub fn review(scout: &dyn Scout<Pitch>, p: &Pitch) -> u32 { scout.report(p) }",
      ].join("\n"),
    });
    try {
      const links = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceSymbol === "review").map((l) => `${l.callName} -> ${l.targetSymbol}`);
      expect(links).toEqual(["scout.report -> Club.report(Scout<Pitch>)"]);
      const link = (scan.summary.symbolLinks ?? []).find((l) => l.sourceSymbol === "review" && l.callName === "scout.report");
      expect(link?.targetLine).toBe(6);
    } finally {
      await scan.done();
    }
  });
});
