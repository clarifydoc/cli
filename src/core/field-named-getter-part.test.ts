import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { scanFiles, type Scan } from "./scan-testkit.js";

/**
 * A type holding a field named like a method still reaches that method where a part beside its declaration defines
 * it (a Rust getter `wage()` over the field `wage`, in an `impl` of a sibling module) (real-repo FP of E-609's field
 * rule); a namesake type's method in another directory stays no part of it.
 */
describe("a field-named getter in a part beside the declaration", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles({
      "Cargo.toml": `[package]\nname = "league"\nversion = "0.1.0"\n`,
      "src/lib.rs": `pub mod squad;\npub mod office;\n`,
      "src/squad/mod.rs": `mod player;\nmod contract;\npub use player::Player;\n`,
      "src/squad/player.rs": `pub struct Player {\n    pub(crate) wage: u64,\n}\n`,
      "src/squad/contract.rs": `use super::player::Player;\nimpl Player {\n    pub fn wage(&self) -> u64 {\n        self.wage\n    }\n}\n`,
      "src/office/mod.rs": `pub fn payroll(player: &crate::squad::Player) -> u64 {\n    player.wage()\n}\n`,
    });
  });
  afterAll(() => scan.done());

  it("links the getter the sibling impl defines", () => {
    const link = scan.summary.symbolLinks.find((l) => l.callName === "player.wage");
    expect(link && `${link.targetFile}:${link.targetSymbol}`).toBe("src/squad/contract.rs:Player.wage");
  });
});
