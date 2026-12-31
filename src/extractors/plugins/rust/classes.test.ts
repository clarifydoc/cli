import { describe, it, expect } from "vitest";
import { extractFunctionsWithSpec } from "../shared/regex-base.js";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { rustSpec } from "./index.js";
import { splitRustList } from "./lexicon.js";
import { extractRustLocalTypes } from "./locals.js";

const lines = (src: string) => src.split("\n");
const analyze = (src: string, file = "src/lib.rs") => extractWithRegex(src, file, "rust");
const byName = <T extends { name: string }>(xs: T[]) => Object.fromEntries(xs.map((x) => [x.name, x]));

describe("a declaration's head", () => {
  it("ends at no bracket of a comment or a string", () => {
    const { classes } = analyze([
      "pub struct Engine /* { v8 } */ (pub u32);",
      "pub struct Gear(#[serde(default = \"{\")] pub u32);",
      "pub struct Lamp // { bright }",
      "(pub u32);",
      "pub struct Wheel /* (round) */ { pub size: u32 }",
      "pub enum Fuel /* ; */ { Petrol(u32) }",
      "",
    ].join("\n"));
    expect(Object.fromEntries(classes.map((c) => [c.name, c.callBuilds]))).toEqual({ Engine: undefined, Gear: undefined, Lamp: undefined, Wheel: false, Fuel: false });
  });

  it("keeps what stands between two lifetimes", () => {
    const { classes } = analyze("pub struct Bay<T>(T);\nimpl<'a, T: 'a> Wash<T> for Bay<T> where T: 'a /* { */ {\n    fn rinse(&self) {}\n}\n");
    expect(classes.map((c) => [c.name, c.implements, c.methods.map((m) => m.name)])).toEqual([["Bay", ["Wash<T>"], ["rinse"]]]);
  });
});

describe("what a declaration keeps to its module", () => {
  const out = analyze(`struct Bay;
pub(crate) struct Lift;
pub struct Garage;
impl Garage {
    fn sweep(&self) {}
    pub fn open(&self) {}
}
pub trait Wash {
    fn rinse(&self);
    fn dry(&self) {}
}
impl Wash for Garage {
    fn rinse(&self) {}
}
fn polish() {}
pub fn drive() {}
pub(super) async fn tow() {}
#[no_mangle]
extern "C" fn start_engine() {}
#[unsafe(no_mangle)]
extern "C" fn stop_engine() {}
`);
  const kept = (xs: Array<{ name: string; restrictedTo?: string }>) => Object.fromEntries(xs.map((x) => [x.name, x.restrictedTo]));

  it("is stated for a type, a method and a free function", () => {
    expect(kept(out.classes)).toEqual({ Bay: "self", Lift: "crate", Garage: undefined, Wash: undefined });
    expect(kept(byName(out.classes).Garage!.methods)).toEqual({ sweep: "self", open: undefined, rinse: undefined });
    expect(kept(out.functions)).toMatchObject({ polish: "self", tow: "super" });
  });

  it("is not stated for an item a macro is given, which may write another `pub`", () => {
    const given = analyze(`open! {
    struct Medal;
    fn award() {}
}
wrap! { struct Ribbon; }
struct Bench;
fn sit() { report!("{}", 1); }
`);
    expect(kept(given.classes)).toEqual({ Medal: undefined, Ribbon: undefined, Bench: "self" });
    expect(kept(given.functions)).toMatchObject({ award: undefined, sit: "self" });
  });

  it("is not stated for a trait's method, nor for a function exported as a symbol", () => {
    expect(kept(byName(out.classes).Wash!.methods)).toEqual({ rinse: undefined, dry: undefined });
    expect(out.functions.filter((f) => /drive|engine/.test(f.name)).map((f) => [f.name, f.restrictedTo])).toEqual([["drive", undefined], ["start_engine", undefined], ["stop_engine", undefined]]);
  });
});

describe("the parameters of a Rust function", () => {
  const read = (src: string) => extractFunctionsWithSpec(lines(src), rustSpec).map((fn) => [fn.name, ...fn.params.map((p) => `${p.name}: ${p.type}`)]);
  const list = (count: number) => Array.from({ length: count }, (_, n) => `    kit_${n}: Kit,`).join("\n");

  it("may be on many lines", () => {
    for (const count of [10, 11, 12, 40, 48]) expect(read(`fn play(\n${list(count)}\n) -> Club {\n}`)[0]).toHaveLength(count + 1);
    expect(read(`fn play(\n${list(49)}\n) -> Club {\n}`)).toEqual([["play"]]);
  });

  it("are not written in the comments between them", () => {
    const src = `fn play(
    club: Club, // the home side :)
    // old: Kit, (the one of last year
    /* ball: Ball, */ kit: Kit,
    /// The one who whistles.
    referee: &Referee,
) {}`;
    expect(read(src)).toEqual([["play", "club: Club", "kit: Kit", "referee: Referee"]]);
  });

  it("end where the list does: a body gives none, and so does a list that never ends", () => {
    const body = "\n    let kit: Kit = wash(club: Club);\n    fold(kit);\n}\n";
    expect(read(`fn play() {${body}`)).toEqual([["play"]]);
    expect(read(`fn play(\n) {${body}`)).toEqual([["play"]]);
    expect(read(`fn play(club: &Club {${body}\nfn stop(kit: Kit) {}`)).toEqual([["play"], ["stop", "kit: Kit"]]);
    // A `)` too many further on.
    expect(read(`fn play(club: &Club {\n    let kit = 1;\n    fold(kit));\n}\n`)).toEqual([["play"]]);
    expect(read("fn play(kits: [[Kit; 4]; 2], ball: Ball) {}")).toEqual([["play", "kits: [[Kit; 4]; 2]", "ball: Ball"]]);
    const [club] = extractWithRegex("struct Club;\nimpl Club { fn play(&self, kit: Kit /* ball: Ball, */) {} fn stop(a: Kit { b; c) } }\n", "src/club.rs", "rust").classes;
    expect(club!.methods.map((m) => m.params.map((p) => p.name))).toEqual([["kit"], []]);
  });
});

describe("Rust impl blocks", () => {
  const src = `
pub struct PgRepo {
    dsn: String,
}

impl PgRepo {
    pub fn new() -> Self { PgRepo { dsn: String::new() } }
}

impl PlayerRepo for PgRepo {
    fn load(&self, id: i64) -> Option<Player> {
        fn helper() {}
        None
    }
    fn find(&self, id: i64) -> Option<Player> { None }
}

impl fmt::Display for MemRepo {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result { Ok(()) }
}

impl<T: Debug> Loggable for T {
    fn log(&self) {}
}

pub fn free() {}
`;

  it("attaches inherent and trait impl methods to the type, with the trait as implemented", () => {
    const a = analyze(src);
    const classes = byName(a.classes);
    expect(classes["PgRepo"]!.methods.map((m) => m.name)).toEqual(["new", "load", "find"]);
    expect(classes["PgRepo"]!.implements).toEqual(["PlayerRepo"]);
    expect(classes["PgRepo"]!.properties.map((p) => p.name)).toEqual(["dsn"]);
  });

  it("attaches an impl to the struct its own function declares, not to a namesake of the file", () => {
    const a = analyze(`
struct Kit { size: u8 }
impl Kit {
    fn wash(&self) {}
}
fn home() {
    struct Kit;
    impl Kit {
        fn fold(&self) {}
    }
}
fn away() {
    struct Kit;
    impl Kit {
        fn pack(&self) {}
    }
}
`);
    expect(a.classes.filter((c) => c.name === "Kit").map((c) => [c.line, c.methods.map((m) => m.name)])).toEqual([[2, ["wash"]], [7, ["fold"]], [13, ["pack"]]]);
  });

  it("puts methods of a type declared elsewhere on a stub of it", () => {
    const stub = byName(analyze(src).classes)["MemRepo"]!;
    expect(stub).toMatchObject({ implements: ["fmt::Display"], properties: [], line: 18 });
    expect(stub.methods.map((m) => m.name)).toEqual(["fmt"]);
  });

  it("leaves blanket impls, nested fns and free fns as functions (no double count)", () => {
    const a = analyze(src);
    expect(a.functions.map((f) => f.name)).toEqual(["helper", "log", "free"]);
    expect(a.classes.map((c) => c.name)).toEqual(["PgRepo", "MemRepo"]);
  });

  it("reads a multi-line impl head with a where clause", () => {
    const a = analyze(`
impl<R> PlayerService<R>
where
    R: PlayerRepo + Send + Sync,
{
    pub fn run(&self, repo: &R) {
        repo.load(1);
    }
}
`);
    const svc = byName(a.classes)["PlayerService"]!;
    expect(svc.methods.map((m) => m.name)).toEqual(["run"]);
    expect(svc.methods[0]!.params).toEqual([{ name: "repo", type: "PlayerRepo", defaultValue: null }]);
  });
});

describe("Rust traits", () => {
  it("are nominal interfaces whose signatures are their methods, counted once", () => {
    const a = analyze(`
pub trait PlayerRepo: Send + Sync {
    fn load(&self, id: i64) -> Option<Player>;
    fn save(
        &self,
        u: &Player,
    ) -> Result<(), String>;
    fn describe(&self) -> String { self.name() }
}
`);
    const repo = a.classes[0]!;
    expect(repo).toMatchObject({ name: "PlayerRepo", kind: "interface" });
    expect(repo.structural).toBeUndefined();
    expect(repo.methods.map((m) => [m.name, m.line])).toEqual([["load", 3], ["save", 4], ["describe", 8]]);
    expect(repo.methods[0]!.calls).toEqual([]);
    // The parameters of `save` are no fields of the trait.
    expect(repo.properties).toEqual([]);
    expect(a.functions).toEqual([]);
  });
});

describe("Rust generic parameters bounded by one trait", () => {
  it("resolve struct field types through `<R: Trait>` and `where` bounds", () => {
    const classes = byName(analyze(`
pub struct A<R: PlayerRepo> {
    repo: R,
}
pub struct B<R> where R: PlayerRepo {
    repo: Arc<R>,
}
pub struct C<R: PlayerRepo + Clone + 'static, T> {
    repo: R,
    other: T,
}
pub struct D<R: PlayerRepo + Auditor> {
    repo: R,
}
`).classes);
    expect(classes["A"]!.properties[0]!.type).toBe("PlayerRepo");
    expect(classes["B"]!.properties[0]!.type).toBe("Arc<PlayerRepo>");
    expect(classes["C"]!.properties.map((p) => p.type)).toEqual(["PlayerRepo", "T"]);
    // Two real traits: the receiver could reach either — left as written.
    expect(classes["D"]!.properties[0]!.type).toBe("R");
  });

  it("resolve parameter types through fn generics, impl generics and Self", () => {
    const a = analyze(`
pub fn h_gen<R: PlayerRepo>(repo: &R, id: i64) {}
pub fn h_where<R>(repo: Box<R>) where R: crate::repo::PlayerRepo {}
pub fn h_plain(m: HashMap<String, Box<dyn Repo>>) {}

impl<R: PlayerRepo> Svc<R> {
    fn merge(&self, other: &Self, r: R) {}
}
`);
    const fns = byName(a.functions);
    expect(fns["h_gen"]!.params[0]!.type).toBe("PlayerRepo");
    expect(fns["h_where"]!.params[0]!.type).toBe("Box<crate::repo::PlayerRepo>");
    expect(fns["h_plain"]!.params[0]!.type).toBe("HashMap<String, Box<dyn Repo>>");
    const w = byName(a.classes)["Svc"]!.methods[0]!;
    expect(w.params.map((p) => p.type)).toEqual(["Svc", "PlayerRepo"]);
  });
});

describe("Rust struct fields", () => {
  it("are read from a one-line struct body", () => {
    const classes = byName(analyze(`
pub struct PlayerService { repo: PgRepo, pub count: usize }
pub struct Marker;
pub struct Wrapper(Arc<dyn PlayerRepo>);
`).classes);
    expect(classes["PlayerService"]!.properties.map((p) => `${p.name}:${p.type}`)).toEqual(["repo:PgRepo", "count:usize"]);
    expect(classes["Marker"]!.properties).toEqual([]);
  });
});

describe("Rust typed locals", () => {
  const locals = (body: string, params: { name: string; type: string | null; defaultValue: null }[] = []) =>
    extractRustLocalTypes(lines(body), params);

  it("reads declared types, constructors, struct literals and deref wrappers", () => {
    expect(locals(`
    let a = ConcRepo::new();
    let mut b: ConcRepo = ConcRepo::new();
    let c: Arc<dyn PlayerRepo> = Arc::new(PgRepo::new());
    let d = ConcRepo { dsn: String::new() };
    let e = Arc::new(PgRepo::new());
    let f = crate::pg::PgRepo::default();
    let g = PgRepo::new(&url)?;
    let h = Client::new(cfg).expect("client");
    let i = PgRepo {
        dsn,
    };
    let j = Self::new();
`)).toEqual([
      { name: "a", type: "ConcRepo" },
      { name: "b", type: "ConcRepo" },
      { name: "c", type: "Arc<dyn PlayerRepo>" },
      { name: "d", type: "ConcRepo" },
      { name: "e", type: "PgRepo" },
      { name: "f", type: "crate::pg::PgRepo" },
      { name: "g", type: "PgRepo" },
      { name: "h", type: "Client" },
      { name: "i", type: "PgRepo" },
      { name: "j", type: "Self" },
    ]);
  });

  it("types a borrow of a call's result as the result", () => {
    expect(locals(`
    let a = &mut crate::league::open_garage();
    let b = &load(id)?;
`)).toEqual([
      { name: "a", type: "", from: "crate::league::open_garage()" },
      { name: "b", type: "", from: "load(id)", awaited: true },
    ]);
  });

  it("does not type what is not plainly a construction, but keeps a call initializer for the linker", () => {
    expect(locals(`
    let a = make_repo();
    let b = PgRepo::builder().build();
    let c = PgRepo::new().with_pool(p);
    let d = PgRepo { dsn }.into_shared();
    let e;
    let m = upgrade_ai_manager(ai_manager)?;
    let v = repo.find(id).await?;
    let ai_manager = upgrade_ai_manager(ai_manager)?;
`, [{ name: "ai_manager", type: "AFPluginState<Weak<AIManager>>", defaultValue: null }])).toEqual([
      // Typed later through what the callee declares it returns (`?` unwraps a Result).
      { name: "a", type: "", from: "make_repo()" },
      // A chain through an intermediate call (\`builder().build()\`) is not followed.
      { name: "m", type: "", from: "upgrade_ai_manager(ai_manager)", awaited: true },
      { name: "v", type: "", from: "repo.find(id)", awaited: true },
      // Shadowing the parameter it upgrades.
      { name: "ai_manager", type: "", from: "upgrade_ai_manager(ai_manager)", awaited: true },
    ]);
  });

  it("drops a name bound again with another or an unknown type", () => {
    expect(locals(`
    let r = PgRepo::new();
    let r = r.into_inner();
    let s = PgRepo::new();
    for s in items {}
    let t = PgRepo::new();
    if let Some(t) = maybe {}
    let u = PgRepo::new();
    let f = |u| u.go();
    let v = MemRepo::new();
`)).toEqual([{ name: "v", type: "MemRepo" }]);
  });

  it("does not let a local of another type override a parameter of the same name", () => {
    expect(locals("    let repo = MemRepo::new();", [{ name: "repo", type: "PlayerRepo", defaultValue: null }])).toEqual([]);
  });

  it("resolves Self in a method's locals to the impl type", () => {
    const a = analyze(`
impl PgRepo {
    pub fn fresh(&self) -> Self {
        let other = Self::new();
        other.reset();
        other
    }
}
`);
    expect(a.classes[0]!.methods[0]!.localTypes).toEqual([{ name: "other", type: "PgRepo" }]);
  });

  it("reaches locals through the spec for plain functions", () => {
    const fns = extractFunctionsWithSpec(lines(`fn f() { let a = ConcRepo::new(); a.load(1); }`), rustSpec);
    expect(fns[0]!.localTypes).toEqual([{ name: "a", type: "ConcRepo" }]);
  });

  it("hands the attribute of an exporting impl to each of its methods, and only that impl's", () => {
    const a = analyze(`
#[wasm_bindgen]
pub struct SquadIndex {}

#[wasm_bindgen]
impl SquadIndex {
    #[wasm_bindgen(constructor)]
    pub fn new() -> SquadIndex { SquadIndex {} }
    #[wasm_bindgen(js_name = openPayload)]
    pub fn open_payload_js(&self) {}
    pub fn search(&self) {}
}

impl SquadIndex {
    pub fn local_only(&self) {}
}

/// Docs
#[uniffi::export]
impl SquadIndex {
    pub fn rank(&self) {}
}
`);
    const methods = byName(a.classes.find((c) => c.name === "SquadIndex")!.methods);
    expect(methods["new"]!.decorators).toEqual(["wasm_bindgen(constructor)"]);
    expect(methods["open_payload_js"]!.decorators).toEqual(["wasm_bindgen(js_name = openPayload)"]);
    expect(methods["search"]!.decorators).toEqual(["wasm_bindgen"]);
    expect(methods["local_only"]!.decorators ?? []).toEqual([]);
    expect(methods["rank"]!.decorators).toEqual(["uniffi::export"]);
  });

  it("reads an exporting impl's attribute spread over several lines", () => {
    const a = analyze(`
#[wasm_bindgen(
    js_name = Squad,
)]
impl SquadIndex {
    #[wasm_bindgen(
        js_name = openPayload,
    )]
    pub fn open_payload_js(&self) {}
    pub fn search(&self) {}
}

#[derive(Debug)]
impl Other {
    pub fn plain(&self) {}
}
`);
    const methods = byName(a.classes.find((c) => c.name === "SquadIndex")!.methods);
    expect(methods["search"]!.decorators).toEqual(["wasm_bindgen"]);
    expect(methods["open_payload_js"]!.decorators?.[0]).toMatch(/^wasm_bindgen/);
    expect(byName(a.classes.find((c) => c.name === "Other")!.methods)["plain"]!.decorators ?? []).toEqual([]);
  });
});

describe("the quote of a lifetime", () => {
  const params = (src: string) => analyze(src).functions.map((f) => f.params.map((p) => `${p.name}: ${p.type}`));

  it("hides no parameter behind it", () => {
    expect(params("pub fn swap<'a>(who: &'a Club, kit: &Kit) {}\n")).toEqual([["who: Club", "kit: Kit"]]);
    expect(params("pub fn swap<'a, 'b>(\n    who: &'a mut Club,\n    by: Cow<'b, str>,\n    kit: Kit,\n) {}\n")).toEqual([["who: Club", "by: Cow<'b, str>", "kit: Kit"]]);
    const { classes } = analyze("pub struct Bus;\nimpl Bus {\n    pub fn seat<'a>(&'a self, player: &'a Player, row: Row) {}\n}\n");
    expect(classes[0]!.methods[0]!.params.map((p) => p.name)).toEqual(["player", "row"]);
  });

  it("hides no field of a struct on one line", () => {
    const { classes } = analyze("pub struct Bag<'a> { owner: &'a Club, item: Kit }\n");
    expect(classes[0]!.properties.map((p) => [p.name, p.type])).toEqual([["owner", "Club"], ["item", "Kit"]]);
  });

  it("hides no type parameter behind it", () => {
    const { classes } = analyze("pub struct Table<'a, T: Ranked> { rows: Vec<&'a T> }\nimpl<'a, T: Ranked> Table<'a, T> {\n    fn top(&self) {}\n}\nimpl<'a, T: Ranked> Sorted for T {\n    fn sort(&self) {}\n}\n");
    // An impl for its own type parameter is an impl for no type here.
    expect(classes.map((c) => [c.name, c.implements])).toEqual([["Table", []]]);
  });

  it("is none where a character stands", () => {
    expect(splitRustList("a: [u8; b',' as usize], b: X<{ '(' }>, c: &'a Y, d: Z<'a', '\\''>, e: \"x, 'y\", f")).toEqual([
      "a: [u8; b',' as usize]", " b: X<{ '(' }>", " c: &'a Y", " d: Z<'a', '\\''>", " e: \"x, 'y\"", " f",
    ]);
  });
});

describe("a function whose list goes over many lines", () => {
  const list = Array.from({ length: 12 }, (_, i) => `    kit_${i}: Kit,`).join("\n");

  it("has the bounds and the body that stand behind it", () => {
    const { functions, classes } = analyze(`pub async fn play<R>(\n    club: R,\n${list}\n)\nwhere\n    R: ClubRepo,\n{\n}\n
pub trait Side {\n    fn warm_up(\n        &self,\n${list}\n    ) {\n    }\n    fn play(\n        &self,\n${list}\n    );\n}\n`);
    expect(functions[0]!.params[0]).toMatchObject({ name: "club", type: "ClubRepo" });
    expect(functions[0]!.params).toHaveLength(13);
    expect(classes[0]!.methods.map((m) => [m.name, m.defaultBody])).toEqual([["warm_up", true], ["play", undefined]]);
  });
});
