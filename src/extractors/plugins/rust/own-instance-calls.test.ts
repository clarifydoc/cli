import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { scanFiles, type Scan } from "../../../core/scan-testkit.js";

/**
 * `Self::x()` / `self.x()` on a type that does not write `x` out (a derive does, or a library) linked the one other type of
 * the file that does (real-repo FP). The files after `variant.rs` hold what must keep its link.
 */
const FILES: Record<string, string> = {
  "Cargo.toml": `[package]\nname = "league"\nversion = "0.1.0"\n`,
  "src/lib.rs": "pub mod derived; pub mod squad; pub mod remote; pub mod variant; pub mod newtype; pub mod forwarded; pub mod named; pub mod boxed; pub mod blanket; pub mod macros; pub mod handle; pub mod nested; pub mod facade; pub mod renamed; pub mod veteran; pub mod youth;\n",
  "src/derived.rs": `#[derive(Default, Clone)]
pub struct Club { pub name: String }
impl Club {
    pub fn new() -> Self { Self::default() }
    pub fn twin(&self) -> Self { self.clone() }
    pub fn grow(&self) { self.train() }
    fn train(&self) {}
}
pub struct Player { pub id: u32 }
impl Default for Player { fn default() -> Self { Player { id: 1 } } }
impl Clone for Player { fn clone(&self) -> Self { Player { id: self.id } } }
`,
  "src/squad.rs": `#[derive(Default)]
pub struct Squad { pub size: u32 }
impl Squad { pub fn count(&self) -> u32 { self.size } }
`,
  "src/remote.rs": `use crate::squad::Squad;
pub struct Coach { pub id: u32 }
impl Default for Coach { fn default() -> Self { Coach { id: 1 } } }
impl From<Coach> for Squad { fn from(_c: Coach) -> Self { Self::default() } }
impl Squad { pub fn more(&self) -> u32 { self.count() } }
`,
  "src/variant.rs": `pub struct Goal { pub minute: u32 }
pub enum Event { Goal(Goal), Whistle }
impl Event {
    pub fn scored(minute: u32) -> Self { Self::Goal(Goal { minute }) }
}
`,
  "src/newtype.rs": `use std::ops::Deref;
pub struct Engine { pub power: u32 }
impl Engine { pub fn start(&self) -> u32 { self.power } }
impl Clone for Engine { fn clone(&self) -> Self { Engine { power: self.power } } }
impl Default for Engine { fn default() -> Self { Engine { power: 1 } } }
#[derive(Clone, Default)]
pub struct Car(Engine);
impl Deref for Car {
    type Target = Engine;
    fn deref(&self) -> &Engine { &self.0 }
}
impl Car {
    pub fn drive(&self) -> u32 { self.start() }
    pub fn copy(&self) -> Car { self.clone() }
    pub fn stock() -> Car { Self::default() }
}
#[derive(derive_more::Deref)]
pub struct Van(Engine);
impl Van { pub fn haul(&self) -> u32 { self.start() } }
#[cfg_attr(feature = "wrap", derive(Deref))]
pub struct Bus(Engine);
impl Bus { pub fn ride(&self) -> u32 { self.start() } }
pub struct Tram(Engine);
forward_to!(Tram, Engine);
impl Tram { pub fn roll(&self) -> u32 { self.start() } }
`,
  "src/forwarded.rs": `pub struct Engine;
impl Engine { pub fn start(&self) -> u32 { 1 } }
pub struct Trolley(Engine);
forward! {
    Trolley => Engine
}
impl Trolley { pub fn roll(&self) -> u32 { self.start() } }
pub mod yard {
    use super::Engine;
    pub struct Cab(Engine);
    super::forward!(Cab => Engine);
    impl Cab { pub fn ride(&self) -> u32 { self.start() } }
}
forward!(struct Lorry, Engine);
impl Lorry { pub fn load(&self) -> u32 { self.start() } }
wrap! {
    pub struct Taxi(Engine);
}
impl Taxi { pub fn hail(&self) -> u32 { self.start() } }
pub struct Bike(Engine);
impl Bike {
    pub fn coast(&self) -> u32 {
        note!(Bike, "(");
        self.start()
    }
}
`,
  "src/named.rs": `pub struct Record<T> { pub value: T }
impl<T> Record<T> { fn opened(&self) -> u32 { 1 } }
pub struct Home;
pub type HomeRecord = Record<Home>;
impl HomeRecord { pub fn home(&self) -> u32 { self.opened() } }
pub struct Pitch;
type Lawn = Pitch;
impl Lawn { fn mow(&self) {} }
impl Pitch { pub fn tend(&self) { self.mow() } }
`,
  "src/boxed.rs": `pub trait Whistle { fn blow(&self); }
pub trait Signal { fn signal(&self); }
impl Signal for Box<dyn Whistle> { fn signal(&self) { self.blow() } }
`,
  "src/blanket.rs": `pub trait Titled { fn title(&self) -> String; }
pub trait Cheer { fn cheer(&self); }
impl<T: Titled> Cheer for T { fn cheer(&self) { self.title(); } }
pub struct Fan;
impl Fan { pub fn shout(&self) { self.cheer() } }
`,
  "src/macros.rs": `macro_rules! tuned {
    ($t:ident) => {
        impl $t {
            pub fn boost(&self) -> u32 { 1 }
        }
    };
}
pub struct Turbo;
tuned!(Turbo);
impl Turbo { pub fn race(&self) -> u32 { self.boost() } }
`,
  "src/handle.rs": `#[derive(Clone)]
pub struct Resolver;
impl Resolver { pub fn lookup(&self) -> u32 { 1 } }
pub struct Handle { pub resolver: Resolver }
impl Handle {
    pub fn go(&self) -> u32 {
        let this = self.resolver.clone();
        this.lookup()
    }
}
`,
  "src/nested.rs": `pub struct Match;
impl Match {
    pub fn play(&self) -> u32 {
        struct Sink { n: u32 }
        impl Sink {
            fn put(&self) -> u32 { self.done() }
            fn done(&self) -> u32 { self.n }
        }
        Sink { n: 1 }.put()
    }
}
`,
  "src/facade.rs": `pub trait Ranked { fn rank(&self) -> u32 { 0 } }
pub struct Gold;
pub struct Silver;
impl Ranked for Gold {}
impl Ranked for Silver { fn rank(&self) -> u32 { 2 } }
impl Gold { pub fn show(&self) -> u32 { self.rank() } }
`,
  "src/veteran.rs": `#[derive(Default, Clone)]
pub struct Fixture { pub week: u32 }
impl Fixture {
    pub fn first() -> Self { Self::default() }
    pub fn copy(&self) -> Self { self.clone() }
}
pub fn draw() -> u32 { Fixture::default().week }
pub fn opener() -> Fixture { Fixture::first() }
`,
  "src/youth.rs": `pub struct Fixture { pub week: u32 }
impl Default for Fixture { fn default() -> Self { Fixture { week: 1 } } }
impl Clone for Fixture { fn clone(&self) -> Self { Fixture { week: self.week } } }
impl Fixture { pub fn again(&self) -> Self { self.clone() } }
`,
  "src/renamed.rs": `use crate::squad::Squad as Team;
impl Team { pub fn warm(&self) -> u32 { 3 } }
impl crate::squad::Squad { pub fn cool(&self) -> u32 { self.warm() } }
`,
};

describe("Rust calls on self and Self", () => {
  let scan: Scan;
  beforeAll(async () => { scan = await scanFiles(FILES); }, 60_000);
  afterAll(async () => { await scan.done(); });
  /** The call links of one file on `self` and `Self`, or on the receiver given. */
  const links = (file: string, called = /^[sS]elf|^this/) => (scan.summary.symbolLinks ?? [])
    .filter((l) => l.sourceFile === `src/${file}.rs` && !l.navigational && called.test(l.callName ?? ""))
    .map((l) => `${l.sourceSymbol} → ${l.targetSymbol}`).sort();

  it("a derived member links no other type's hand-written one", () => {
    expect(links("derived")).toEqual(["Club.grow → Club.train"]);
    expect(links("remote")).toEqual(["Squad.more → Squad.count"]);
  });

  it("a derived member is not the hand-written one of a type of its name in another file", () => {
    expect(links("veteran")).toEqual([]);
    expect(links("veteran", /^Fixture\./)).toEqual(["opener → Fixture.first"]);
    expect(links("youth")).toEqual(["Fixture.again → Fixture.clone"]);
  });

  it("an enum's variant is not the type of its name", () => {
    expect(links("variant")).toEqual([]);
  });

  it("a value forwards to the type it dereferences to, the type and its own derives do not", () => {
    expect(links("newtype")).toEqual(["Bus.ride → Engine.start", "Car.drive → Engine.start", "Tram.roll → Engine.start", "Van.haul → Engine.start"]);
  });

  it("a type an item macro is given may forward, wherever and however the macro is written; one a body's macro names does not", () => {
    expect(links("forwarded")).toEqual(["Cab.ride → Engine.start", "Lorry.load → Engine.start", "Taxi.hail → Engine.start", "Trolley.roll → Engine.start"]);
  });

  it("a block of an alias or a renamed import is the type's own", () => {
    expect(links("named")).toEqual(["HomeRecord.home → Record.opened", "Pitch.tend → Lawn.mow"]);
    expect(links("renamed")).toEqual(["Squad.cool → Team.warm"]);
  });

  it("a trait object, a blanket impl, a macro's impl and a trait's provided method keep their link", () => {
    expect(links("boxed")).toEqual(["Box.signal → Whistle.blow"]);
    expect(links("blanket")).toEqual(["Fan.shout → cheer", "cheer → Titled.title"]);
    expect(links("macros")).toEqual(["Turbo.race → boost"]);
    expect(links("facade")).toEqual(["Gold.show → Ranked.rank"]);
  });

  it("a local named this and a type a method's body declares keep theirs", () => {
    expect(links("handle")).toEqual(["Handle.go → Resolver.lookup"]);
    expect(links("nested")).toEqual(["Match.play.put → Match.play.done"]);
  });
});
