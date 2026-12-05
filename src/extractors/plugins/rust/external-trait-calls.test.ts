import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { scanFiles, type Scan } from "../../../core/scan-testkit.js";

/**
 * E-599: `<Self as ExternalTrait>::f(..)` inside a project type's impl links that type's impl of the named trait (never
 * the caller itself); a path call through `std::` / `core::` / `alloc::` never binds a project type of the same last name.
 */
const FILES: Record<string, string> = {
  "Cargo.toml": `[package]\nname = "league"\nversion = "0.1.0"\n`,
  "src/lib.rs": `pub mod club;\npub mod fault;\n`,
  "src/club.rs": `pub trait Listed { fn rank(&self) -> u32; }
pub struct Club;
impl<S> Ranked<S> for Club { fn rank(&self) -> u32 { 1 } }
impl Listed for Club { fn rank(&self) -> u32 { <Self as Ranked<S>>::rank(self) } }
pub trait Own { fn score(&self) -> u32; }
impl Own for Club { fn score(&self) -> u32 { <Self as Own>::score(self) } }
`,
  "src/fault.rs": `pub struct Error;
impl Error { pub fn source(&self) -> u32 { 0 } pub fn fmt(&self) -> u32 { 0 } }
pub fn cause(e: &dyn std::error::Error) { std::error::Error::source(e); }
pub fn show<T>(t: &T) { <T as core::fmt::Display>::fmt(t); }
pub fn shown(t: &Error) { <Error as core::fmt::Display>::fmt(t); }
`,
};

describe("Rust path calls through an external trait (E-599)", () => {
  let scan: Scan;
  beforeAll(async () => { scan = await scanFiles(FILES); }, 60_000);
  afterAll(async () => { await scan.done(); });
  const links = () => (scan.summary.symbolLinks ?? []).filter((l) => !l.navigational);
  const text = () => links().map((l) => `${l.sourceSymbol}:${l.sourceFile} → ${l.targetSymbol}:${l.targetLine}`);

  it("<Self as ExternalTrait>::f links the enclosing type's impl of that trait, never the caller", () => {
    const l = links().filter((x) => x.sourceSymbol.startsWith("Club.rank") && x.relation === "calls");
    expect(l.map((x) => `${x.sourceSymbol} → ${x.targetSymbol}`)).toEqual(["Club.rank(Listed) → Club.rank(Ranked<S>)"]);
  });

  it("<Self as ProjectTrait>::f keeps linking the trait", () => {
    expect(links().some((x) => x.sourceSymbol === "Club.score" && x.targetSymbol === "Own.score")).toBe(true);
  });

  it("a std trait path never binds a project type of the same last name", () => {
    expect(text().filter((t) => t.startsWith("cause:") || t.startsWith("show:"))).toEqual([]);
  });

  it("a named self type beside a std trait still links its own member", () => {
    expect(links().some((x) => x.sourceSymbol === "shown" && x.targetSymbol === "Error.fmt")).toBe(true);
  });
});
