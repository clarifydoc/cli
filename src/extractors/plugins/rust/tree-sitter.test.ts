import { beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { readWithParser } from "../../../core/file-analyzer.js";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { ensureLanguagesLoaded } from "../../registry.js";
import { readRust } from "./antlr.js";
import { RUST_READER_VERSION, readRustTreeSitter } from "./tree-sitter.js";

beforeAll(async () => {
  await ensureLanguagesLoaded(["rust"]);
});

// The forms where tree-sitter-rust's tree and the ANTLR grammar's differ, each read as the ANTLR reader reads it.
const SHAPES: Record<string, string> = {
  // A macro's arguments are a flat token tree to both grammars; those that are expressions are parsed on their own.
  macroArguments: `impl Club {
    fn announce(&self) {
        println!("{} plays {}", self.captain.name(), rank::of(&self.squad));
        assert_eq!(self.points(), 3, "after {}", self.last_match().unwrap().date());
        tokio::select! {
            goal = self.goals.recv() => self.cheer(goal),
            _ = whistle.wait() => stop_match(),
        }
        vec![self.keeper(); 2]
    }
}
`,
  // Items a macro wraps, also in the braces of \`cfg_if!\`'s branches, and a bare signature handed to one.
  itemMacros: `cfg_league! {
    pub fn kick_off(club: &Club) { club.warm_up(); }
    impl Club { fn rest(&self) { self.coach.call() } }
}
cfg_if! {
    if #[cfg(feature = "cup")] { fn draw() { cup::draw() } } else { fn draw() { league::draw() } }
}
define_match!(fn total(goals: u8) -> u8);
`,
  // The functions a \`macro_rules!\` arm writes out; one named by a metavariable is none the source names.
  templates: `macro_rules! referee {
    ($name:ident, $body:block, $($card:expr),*) => {
        pub fn $name() { whistle::blow(); }
        fn book() { $( ledger::add($card); )* $body }
        impl Referee for $name { fn stop(&self) { self.clock.stop(); } }
    };
}
`,
  // What a procedural macro writes is not code the crate runs.
  generated: `fn derive_club(input: TokenStream) -> TokenStream {
    let name = parse(input).ident();
    quote! { impl Club for #name { fn kick(&self) { self.ball().roll() } } }.into()
}
`,
  // A chain on a block: its first method stands on no name.
  blockTail: `fn pick(club: Club) -> Player {
    match club.kind() { Kind::Cup => cup::squad(), _ => league::squad() }.first().unwrap().clone()
}
async fn wait(club: Club) -> Result<Player, Error> {
    async move { club.sign().await }.await?.register().stamp()
}
`,
  // Names with a type in them, raw names, and a value called \`raw\`.
  paths: `fn sign(raw: Vec<u8>) {
    <Club as Ranked>::rank(&raw);
    <Club>::promote(raw.len(), &raw.first());
    Vec::<Player>::with_capacity(4).push(league::r#type::pick::<Keeper>(1));
    r#match::kick_off();
    let hash = Digest::digest(&raw );
    crate::store::save(hash)
}
`,
  // A nested fn keeps its own calls; comments, strings and patterns hold none.
  nesting: `fn outer(event: Event) {
    // self.ghost();
    let banner = "club.ghost() // kick()";
    fn inner() { helper::run() }
    match event { Event::Goal(Player { name, .. }) if name.is_captain() => cheer(name), Event::Foul(_) => {} }
    inner();
    let score = |x: u8| tally::add(x);
    score(1);
}
`,
  // What the nearest of several bindings of a name states of it.
  nearest: `impl League {
    fn play(&self, club: &Club, clubs: Vec<Club>) -> Option<u8> {
        club.enter();
        for club in clubs.iter().filter(|club| club.ready()) { club.kick(); }
        for (at, club) in self.tables.iter().enumerate() { club.place(at); }
        if let Some(club) = self.guests.get(&1) { club.greet(); }
        let club = Arc::clone(&self.host);
        club.close();
        match self.find_club() { Ok(club) => club.win(), Err(_) => return None }
        let club: Option<&Cup> = None;
        self.with(move |club| club.draw());
        while let Some((club, _)) = self.queue.pop() { club.leave(); }
        Some(0)
    }
}
`,
  // Places asked out of order over lines of different lengths: the column is counted from the call's own line.
  chainOverLines: `async fn renew(&self, season: u32) {
    if let Some(club) = self.league.clubs(season, true).find(|club| club.is_active()).map(|club| club.squad())
        .filter(|squad| squad.len() > 10)
    { club.sign(self
        .scout.report(season)); }
    let new_club = self.league_service.upgrade()?.club_service()?.fetch(season)
        .await?;
}
`,
  // A binding called `this`, which the nearest-binding rule leaves alone.
  boundThis: `fn hold(this: Guard) { let this = Cup::new(this); this.raise(); }
fn relay(self_: Arc<Club>) {
    let this = self_.clone();
    spawn(async move { this.play().await });
    let this = self_.clone();
    spawn(async move { this.rest().await });
}
`,
  // A literal's text blanked by its UTF-16 units: `é` is one, `⚽` one, `🏆` two.
  wideCharLiterals: `fn split(x: Club, y: Club) {
    let club = x; club.kick();
    if y.ready() { let club = y.part('é'); club.kick(); }
    if y.ready() { let club = y.part('⚽'); club.kick(); }
    if y.ready() { let club = y.part('🏆'); club.kick(); }
}
`,
  // A bodiless `type` beside a function in the braces of an item macro.
  macroAssociatedType: `impl League {
    seasons!(type Cup; fn draw() { cup::draw() });
}
`,
  // Function values through locals, fields, statics and returns.
  valueFlow: `static ON_GOAL: Slot<fn()> = Slot::new();
struct Coach { cheer: fn(u8) }
impl Coach {
    fn train(&mut self, score: fn(u8)) -> fn(u8) {
        let cheer = score;
        self.cheer = cheer;
        run(cheer, |goals| tally(goals));
        ON_GOAL.set(whistle);
        Coach { cheer: score };
        if self.ready() { score } else { self.cheer }
    }
}
`,
};

describe("Rust through tree-sitter (WebAssembly)", () => {
  for (const [name, source] of Object.entries(SHAPES)) {
    it(`reads ${name} as the ANTLR reader does`, () => {
      const parsed = readRustTreeSitter(source);
      expect(parsed.syntaxErrors).toBe(0);
      expect(parsed.functions.length).toBeGreaterThan(0);
      expect(parsed).toEqual(readRust(source));
    });
  }

  const callsOf = (source: string, fn: string): string[] => readRustTreeSitter(source).functions.find((f) => f.name === fn)!.calls.map((c) => c.name);

  it("names no call a comment, a string, a pattern or a generating macro writes", () => {
    expect(callsOf(SHAPES.nesting!, "outer")).toEqual(["name.is_captain", "cheer", "inner", "tally::add", "score"]);
    expect(callsOf(SHAPES.nesting!, "inner")).toEqual(["helper::run"]);
    expect(callsOf(SHAPES.generated!, "derive_club").some((name) => name.includes("ball"))).toBe(false);
    expect(readRustTreeSitter(SHAPES.generated!).functions.map((f) => f.name)).toEqual(["derive_club"]);
  });

  it("keeps a metavariable out of the names", () => {
    const { functions } = readRustTreeSitter(SHAPES.templates!);
    expect(functions.map((f) => f.name)).toEqual(["book", "stop"]);
    expect(functions.flatMap((f) => f.calls.map((c) => c.name))).toEqual(["ledger::add", "clock.stop"]);
  });

  it("leaves out a macro arm that is no list of items, and reads the rest of the file", () => {
    const source = "macro_rules! ranked {\n    ($t:ty, $body:block) => { impl Ranked for $t { fn rank(&self) {} } $body.finish() };\n}\nfn kickoff(m: &Match) { m.start(); }\n";
    const { functions, syntaxErrors } = readRustTreeSitter(source);
    expect(syntaxErrors).toBe(0);
    expect(functions.map((f) => [f.name, f.calls.map((c) => c.name)])).toEqual([["kickoff", ["m.start"]]]);
  });

  // The ANTLR grammar reads `a && b` as the value matched: tree-sitter ends it at the `&&`.
  it("ends the value a let chain matches at the `&&`", () => {
    const source = `fn play(club: Club, host: Option<Club>) {
    if let Some(club) = host.squad.first() && club.ready() { club.kick(); }
}
`;
    const kick = readRustTreeSitter(source).functions[0]!.calls.find((c) => c.name === "club.kick")!;
    expect(kick.receiverFrom).toEqual({ from: "host.squad.first()", element: true, iterator: "dereferenced", awaited: true });
  });

  it("answers a name bound over itself level after level without doubling the work", () => {
    const nested = `fn a() { ${"if let Some(x) = x.get(1) { ".repeat(60)}x.kick(); ${"}".repeat(60)} }`;
    expect(callsOf(nested, "a")).toContain("x.kick");
    const shallow = `fn a() { ${"if let Some(x) = x.get(1) { ".repeat(20)}x.kick(); ${"}".repeat(20)} }`;
    expect(readRustTreeSitter(shallow)).toEqual(readRust(shallow));
  });

  // Read once per name or call, the `let` or the line would cost its length each time (seconds, not milliseconds).
  it("reads a long match in a `let` and a long line in linear time", () => {
    const arms = Array.from({ length: 3000 }, (_, i) => `Cmd::V${i}(x${i}) => self.handle(x${i}),`).join("\n");
    const started = performance.now();
    expect(callsOf(`impl Club { fn a(&self) { let v = match self.next() { ${arms} }; } }`, "a")).toEqual(["self.next", "self.handle"]);
    expect(callsOf(`fn b(club: Club) { ${"club.kick(); ".repeat(20000)} }`, "b")).toEqual(["club.kick"]);
    expect(performance.now() - started).toBeLessThan(3000);
  });

  it("reports a syntax error for a form the grammar does not parse: the patterns read the file, or ANTLR where it is switched on", async () => {
    const source = `unsafe mod pitch {}
fn stop() { whistle(1) }
`;
    expect(readRustTreeSitter(source).syntaxErrors).toBeGreaterThan(0);
    expect(await readWithParser("rust", source, "src/referee.rs")).toEqual({ frontEnd: { parser: "tree-sitter", grammar: "rust", fallback: "syntax-errors", syntaxErrors: 1 } });
    vi.stubEnv("CLARIFYDOC_FEATURES", "antlr:rust");
    const read = await readWithParser("rust", source, "src/referee.rs");
    vi.unstubAllEnvs();
    expect(read).toEqual({ parsed: readRust(source), frontEnd: { parser: "antlr", grammar: "rust" } });
  });

  // The foreign block of Rust 2024: a rule of our copy of the grammar.
  it("reads a foreign block marked `unsafe` as one that is not", () => {
    const block = (head: string, [safe, unsafe]: [string, string]) => {
      const source = `${head}{
    #[link_name = "kick_v2"]
    pub ${safe}fn kick(ball: *const u8, ...) -> i32;
    pub(crate) ${unsafe}fn pass(to: Player);
    ${safe}fn safe(kit: u8) -> Safe;
    ${safe}static LEAGUE: u32;
    pub ${unsafe}static mut GOALS: u8;
    type Club;
}
pub unsafe extern "C" fn whistle(safe: Kit) { unsafe { kick(1) }; safe.wash(); safe(2); safe::run(); let safe = safe!(3); pass(safe) }
`;
      return extractWithRegex(source, "src/pitch.rs", "rust", undefined, readRustTreeSitter(source));
    };
    const plain = block('extern "C" ', ["", ""]);
    expect(plain.functions.find((f) => f.name === "whistle")!.calls.map((c) => c.name)).toEqual(expect.arrayContaining(["kick", "safe.wash", "safe", "safe::run", "pass"]));
    expect(plain.packageVariables).toEqual([{ name: "GOALS", line: 7 }]);
    for (const head of ['unsafe extern "C" ', "unsafe extern ", 'pub unsafe extern "system" ']) {
      expect(readRustTreeSitter(`${head}{ safe fn kick(); }`).syntaxErrors).toBe(0);
      expect(block(head, ["", ""])).toEqual(plain);
      expect(block(head, ["safe ", "unsafe "])).toEqual(plain);
    }
  });

  it("reads the next file after one nested deeper than the stack", () => {
    const deep = `fn a(x0: Club) { ${Array.from({ length: 4000 }, (_, i) => `let y = x${i % 3}; let x${(i + 1) % 3} = y;`).join(" ")} y.kick(); }`;
    expect(() => readRustTreeSitter(deep)).toThrow();
    expect(callsOf("fn b(club: Club) { club.rest(); }", "b")).toEqual(["club.rest"]);
  });

  it("reads a file it parses with tree-sitter", async () => {
    const read = await readWithParser("rust", "fn win(club: Club) { club.celebrate() }", "src/win.rs");
    expect(read?.frontEnd).toEqual({ parser: "tree-sitter", grammar: "rust" });
    expect(read?.parsed?.functions.map((f) => [f.name, f.calls.map((c) => c.name)])).toEqual([["win", ["club.celebrate"]]]);
  });

  it("loads a module built from this version of the crate", () => {
    const crate = readFileSync(new URL("../../../../native/rust-reader/src/lib.rs", import.meta.url), "utf8");
    expect(crate).toContain(`const READER_VERSION: u32 = ${RUST_READER_VERSION};`);
    expect(readRustTreeSitter("").syntaxErrors).toBe(0);
  });
});
