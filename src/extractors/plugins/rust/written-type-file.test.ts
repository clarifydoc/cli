import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { scanFiles, type Scan } from "../../../core/scan-testkit.js";

/**
 * Two files declare a struct of one name: a type written in a file is the one that file means — its own, or the one its
 * `use` lines or the written path reach — whichever of the two is read first or declares more (real-repo FP).
 */
const files = (other: string): Record<string, string> => ({
  "Cargo.toml": `[package]\nname = "league"\nversion = "0.1.0"\n`,
  "src/lib.rs": `pub mod home; pub mod ${other}; pub mod gate; pub mod yard; pub mod bag; pub mod calls;\n`,
  "src/home.rs": `pub struct Kit { pub n: u32 }
impl Kit { pub fn wash(&self) -> u32 { self.n } }
pub fn grab() -> Kit { Kit { n: 1 } }
pub struct Locker;
impl Locker { pub fn kit(&self) -> Result<Kit, String> { Ok(Kit { n: 1 }) } }
`,
  [`src/${other}.rs`]: `pub struct Kit { pub n: u32, pub colour: String, pub size: u32 }
impl Kit {
    pub fn new() -> Self { todo!() }
    pub fn wash(&self) -> u32 { self.n }
    pub fn fold(&self) {}
    pub fn pack(&self) {}
}
`,
  "src/gate.rs": `use crate::${other}::Kit as Shirt;
use crate::home::Kit;
pub fn lend() -> Shirt { todo!() }
pub fn give() -> Kit { todo!() }
`,
  "src/yard.rs": `use crate::${other};
pub struct Kit;
impl Kit { pub fn wash(&self) -> u32 { 3 } }
pub fn by_path() -> crate::${other}::Kit { todo!() }
pub fn by_module() -> ${other}::Kit { todo!() }
pub fn by_wire() -> wire::Kit { todo!() }
pub fn by_self() -> self::Kit { Kit }
pub fn by_param(k: &${other}::Kit) -> u32 { k.wash() }
pub fn by_let() -> u32 { let k: ${other}::Kit = todo!(); k.wash() }
pub fn by_literal() -> u32 { let k = ${other}::Kit { n: 1, colour: String::new(), size: 2 }; k.wash() }
pub fn by_call() -> u32 { let k = ${other}::Kit::new(); 1 }
pub fn by_name(k: &Kit) -> u32 { k.wash() }
pub fn by_library(k: &wire::Kit) -> u32 { k.wash() }
#[cfg(test)]
mod tests {
    fn made() -> super::Kit { super::Kit }
    fn checks() { made().wash(); }
}
`,
  "src/bag.rs": `use crate::${other};
pub struct Kit { inner: ${other}::Kit }
impl Kit { pub fn wash(&self) -> u32 { self.inner.wash() } }
pub struct Bag { own: Kit, spare: std::sync::Arc<crate::${other}::Kit>, wired: wire::Kit }
impl Bag {
    pub fn first(&self) -> u32 { self.own.wash() }
    pub fn second(&self) -> u32 { self.spare.wash() }
    pub fn third(&self) -> u32 { self.wired.wash() }
}
`,
  "src/calls.rs": `use crate::gate::{give, lend};
use crate::home::{grab, Locker};
use crate::yard::{by_path, by_module, by_self, by_wire};
pub fn opened() -> u32 { let k = grab(); k.wash() }
pub fn locked(l: &Locker) -> u32 { let k = l.kit().unwrap(); k.wash() }
pub fn lent() -> u32 { lend().wash() }
pub fn given() -> u32 { give().wash() }
pub fn full() -> u32 { by_path().wash() }
pub fn short() -> u32 { by_module().wash() }
pub fn library() -> u32 { by_wire().wash() }
pub fn mine() -> u32 { by_self().wash() }
`,
});

// `away` is read before `home`, `spare` after it.
describe.each(["away", "spare"])("a type name two files declare (other file: %s)", (other) => {
  let scan: Scan;
  beforeAll(async () => { scan = await scanFiles(files(other)); }, 120_000);
  afterAll(async () => { await scan.done(); });

  /** The files whose `Kit.wash` (or other member) the function calls. */
  const washes = (file: string, fn: string, member = "wash"): string[] => (scan.summary.symbolLinks ?? [])
    .filter((l) => l.sourceFile === `src/${file}.rs` && l.sourceSymbol === fn && l.targetSymbol === `Kit.${member}`)
    .map((l) => l.targetFile.replace(/^src\/|\.rs$/g, ""));

  it("reads a factory's result in the file declaring the type as that file's own", () => {
    expect(washes("calls", "opened")).toEqual(["home"]);
    expect(washes("calls", "locked")).toEqual(["home"]);
  });

  it("reads a factory's result through its file's own `use` lines", () => {
    expect(washes("calls", "lent")).toEqual([other]);
    expect(washes("calls", "given")).toEqual(["home"]);
  });

  it("reads a result written by its path, whatever the file declares itself", () => {
    expect(washes("calls", "full")).toEqual([other]);
    expect(washes("calls", "short")).toEqual([other]);
    expect(washes("calls", "mine")).toEqual(["yard"]);
    expect(washes("calls", "library")).toEqual([]);
  });

  it("reads a parameter, an annotated local, a struct literal and a call written by their path", () => {
    expect(washes("yard", "by_param")).toEqual([other]);
    expect(washes("yard", "by_let")).toEqual([other]);
    expect(washes("yard", "by_literal")).toEqual([other]);
    expect(washes("yard", "by_call", "new")).toEqual([other]);
    expect(washes("yard", "by_name")).toEqual(["yard"]);
    expect(washes("yard", "by_library")).toEqual([]);
  });

  it("reads a field the same way, a wrapper's inner value of its own name too", () => {
    expect(washes("bag", "Kit.wash")).toEqual([other]);
    expect(washes("bag", "Bag.first")).toEqual(["bag"]);
    expect(washes("bag", "Bag.second")).toEqual([other]);
    expect(washes("bag", "Bag.third")).toEqual([]);
  });

  it("reads `super::Kit` in an inline module as the file's own", () => {
    expect(washes("yard", "tests.checks")).toEqual(["yard"]);
  });
});

describe("a type name in a file with inline modules", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles({
      "Cargo.toml": `[package]\nname = "league"\nversion = "0.1.0"\n`,
      "src/lib.rs": "pub mod home; pub mod stand;\n",
      "src/home.rs": "pub struct Kit { pub n: u32 }\nimpl Kit { pub fn wash(&self) -> u32 { self.n } }\n",
      "src/stand/mod.rs": "pub mod seat;\npub struct Kit { pub n: u32 }\nimpl Kit { pub fn wash(&self) -> u32 { 1 } }\n",
      "src/stand/seat.rs": `pub struct Kit;
impl Kit { pub fn wash(&self) -> u32 { 3 } }
pub fn above(k: &super::Kit) -> u32 { k.wash() }
pub fn above_let() -> u32 { let k: super::Kit = todo!(); k.wash() }
pub mod parts {
    use crate::home::Kit;
    pub struct Bag { kit: Kit }
    impl Bag { pub fn clean(&self) -> u32 { self.kit.wash() } }
}
pub mod shed {
    pub struct Kit;
    impl Kit { pub fn wash(&self) -> u32 { 4 } }
}
pub fn within(k: &shed::Kit) -> u32 { k.wash() }
mod checks {
    use super::Kit;
    struct Rack { kit: Kit }
    impl Rack { fn hang(&self) -> u32 { self.kit.wash() } }
}
mod tests {
    use super::*;
    struct Fixture { kit: Kit, far: super::super::Kit }
    impl Fixture {
        fn own(&self) -> u32 { self.kit.wash() }
        fn upper(&self) -> u32 { self.far.wash() }
    }
    fn beside(k: &super::Kit) -> u32 { k.wash() }
    fn twice(k: &super::super::Kit) -> u32 { k.wash() }
}
`,
    });
  }, 120_000);
  afterAll(async () => { await scan.done(); });
  const washes = (fn: string): string[] => (scan.summary.symbolLinks ?? [])
    .filter((l) => l.sourceFile === "src/stand/seat.rs" && l.sourceSymbol === fn && l.targetSymbol === "Kit.wash")
    .map((l) => l.targetFile.replace(/^src\/|\.rs$/g, ""));

  it("reads `super::Kit` from the module it is written in", () => {
    expect(washes("above")).toEqual(["stand/mod"]);
    expect(washes("above_let")).toEqual(["stand/mod"]);
    expect(washes("tests.beside")).toEqual(["stand/seat"]);
    expect(washes("tests.twice")).toEqual(["stand/mod"]);
    expect(washes("Fixture.upper")).toEqual(["stand/mod"]);
  });

  it("keeps a path into an inline module in the file", () => {
    expect(washes("within")).toEqual(["stand/seat"]);
  });

  it("reads a field's bare type through the imports of its own module", () => {
    expect(washes("Bag.clean")).toEqual(["home"]);
    expect(washes("Fixture.own")).toEqual(["stand/seat"]);
    expect(washes("Rack.hang")).toEqual(["stand/seat"]);
  });
});

/** A crate implements a trait for another crate's type, which has an impl of the same trait at home. */
describe("a member two crates give one type", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles({
      "Cargo.toml": `[workspace]\nmembers = ["league", "garage", "stadium"]\n`,
      "league/Cargo.toml": `[package]\nname = "league"\nversion = "0.1.0"\n`,
      "league/src/lib.rs": "mod badge;\npub mod wire;\npub use badge::Badge;\n",
      "league/src/badge.rs": `pub struct Badge { pub id: u32 }
impl From<u32> for Badge { fn from(id: u32) -> Self { Self { id } } }
impl Badge { pub fn plain() -> Self { Self { id: 0 } } pub fn show(&self) {} }
`,
      "league/src/wire.rs": "pub struct Badge { pub id: u32 }\nimpl Badge { pub fn plain() -> Self { Self { id: 0 } } }\n",
      "garage/Cargo.toml": `[package]\nname = "garage"\nversion = "0.1.0"\n[dependencies]\nleague = { path = "../league" }\n`,
      "garage/src/lib.rs": "mod bay;\n",
      "garage/src/bay.rs": `pub struct Mechanic { pub id: u32 }
impl From<&Mechanic> for league::Badge { fn from(m: &Mechanic) -> Self { Self { id: m.id } } }
pub trait Polish { fn show(&self); }
impl Polish for league::Badge { fn show(&self) {} }
mod tests;
`,
      "garage/src/bay/tests.rs": `use super::*;
fn hired(m: &Mechanic) { let b = league::Badge::from(m); }
fn blank() { let b = league::Badge::plain(); }
fn shown(b: &league::Badge) { b.show(); }
`,
      "stadium/Cargo.toml": `[package]\nname = "stadium"\nversion = "0.1.0"\n[dependencies]\nleague = { path = "../league" }\n`,
      "stadium/src/lib.rs": "fn numbered() { let b = league::Badge::from(7); }\n",
    });
  }, 120_000);
  afterAll(async () => { await scan.done(); });
  const reached = (fn: string): string[] => (scan.summary.symbolLinks ?? [])
    .filter((l) => l.sourceSymbol === fn && l.targetSymbol.startsWith("Badge.")).map((l) => `${l.targetFile} ${l.targetSymbol}`);

  it("is the caller's crate's impl of the trait, else the declaring file's", () => {
    expect(reached("hired")).toEqual(["garage/src/bay.rs Badge.from"]);
    expect(reached("numbered")).toEqual(["league/src/badge.rs Badge.from"]);
  });

  it("is the type's own member before any trait's", () => {
    expect(reached("blank")).toEqual(["league/src/badge.rs Badge.plain"]);
    expect(reached("shown")).toEqual(["league/src/badge.rs Badge.show"]);
  });
});
