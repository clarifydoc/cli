import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { scanFiles, type Scan } from "../../../core/scan-testkit.js";

/**
 * Real-repo FP and loss (E-587): `<Packet as ::protobuf::Message>::default_instance()` inside the type's `Default`
 * impl calls the type's own impl of an external trait's method; `<Club as Ranked>::rank(self)` inside the impl of
 * another trait with a `rank` of its own calls the project trait's method, never the caller.
 */
const FILES: Record<string, string> = {
  "Cargo.toml": `[package]\nname = "league"\nversion = "0.1.0"\n`,
  "src/lib.rs": `pub mod packet;\npub mod club;\n`,
  "src/packet.rs": `pub struct Packet { pub id: u32 }
impl<'a> ::std::default::Default for &'a Packet {
    fn default() -> &'a Packet {
        <Packet as ::protobuf::Message>::default_instance()
    }
}
impl ::protobuf::Message for Packet {
    fn default_instance() -> &'static Packet { unimplemented!() }
}
`,
  "src/club.rs": `pub trait Ranked { fn rank(&self) -> u32 { 0 } }
pub trait Listed { fn rank(&self) -> u32; }
pub struct Club;
impl Ranked for Club {}
impl Listed for Club { fn rank(&self) -> u32 { <Club as Ranked>::rank(self) } }
`,
};

describe("Rust qualified-self calls link the trait's member, else the self type's own (E-587)", () => {
  let scan: Scan;
  beforeAll(async () => { scan = await scanFiles(FILES); }, 60_000);
  afterAll(async () => { await scan.done(); });
  const links = () => (scan.summary.symbolLinks ?? []).filter((l) => !l.navigational).map((l) => `${l.sourceSymbol} → ${l.targetSymbol}`);

  it("an external trait's member links the self type's own impl", () => {
    expect(links()).toContain("Packet.default → Packet.default_instance");
  });

  it("a project trait's member links the trait, not the caller's own namesake", () => {
    expect(links()).toContain("Club.rank → Ranked.rank");
    expect(links()).not.toContain("Club.rank → Club.rank");
  });
});
