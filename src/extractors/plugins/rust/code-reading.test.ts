import { describe, it, expect } from "vitest";
import { extractWithRegex } from "../../../core/regex-extractor.js";

const analyze = (src: string) => extractWithRegex(src, "src/league.rs", "rust");
const fn = (src: string, name: string) => {
  const a = analyze(src);
  return [...a.functions, ...a.classes.flatMap((c) => c.methods)].find((f) => f.name === name)!;
};
const callNames = (src: string, name: string) => fn(src, name).calls.map((c) => c.name);

describe("Rust source is read as code before braces are counted and calls read", () => {
  it("ends a function at its own brace, past raw strings, strings across lines, chars and lifetimes", () => {
    const src = [
      "struct Club;", // 1
      "impl Club {", // 2
      "    fn render<'a>(&self, name: &'a str) -> &'a str {", // 3
      '        let tpl = r#"{ "club": "}" }"#;', // 4
      "        let open = '{';", // 5
      '        let note = "multi {', // 6
      '            line";', // 7
      "        lineup(tpl, open, note)", // 8
      "    }", // 9
      "    fn score(&self) -> u8 { tally() }", // 10
      "}", // 11
    ].join("\n");
    expect(fn(src, "render").endLine).toBe(9);
    expect(callNames(src, "render")).toContain("lineup");
    const club = analyze(src).classes.find((c) => c.name === "Club")!;
    expect(club.methods.map((m) => m.name)).toEqual(["render", "score"]);
  });

  it("reads no call out of a keyword, an attribute or a closure trait", () => {
    const src = [
      "fn table(rows: Vec<Row>) -> impl Fn(u8) -> u8 {",
      "    let (home, away) = split(rows);",
      "    #[cfg(test)]",
      "    let total = match (home, away) { _ => 0 };",
      "    for x in (0..total) { count(x); }",
      "    move |g| g",
      "}",
    ].join("\n");
    const names = callNames(src, "table");
    expect(names).toEqual(expect.arrayContaining(["split", "count"]));
    for (const k of ["let", "match", "cfg", "in", "Fn"]) expect(names).not.toContain(k);
  });

  it("reads a turbofish call as the call it is", () => {
    const src = ["fn load(body: &str) {", "    let n = body.parse::<u32>();", "    let v = Vec::<u8>::new();", "    decode::<Match, Vec<u8>>(body);", "}"].join("\n");
    expect(callNames(src, "load")).toEqual(expect.arrayContaining(["body.parse", "Vec.new", "decode"]));
  });

  it("reads no field where a method is called with its types", () => {
    const own = analyze("impl Club {\n    fn run(&self, kit: &Kit) {\n        self.pick::<8>(1); self.bag.sort::<Kit>(); kit.name::<Vec<u8>>(kit.size); kit.wash ::<u8>();\n    }\n}").classes[0]!.methods[0]!;
    expect(own.fieldReads?.map((r) => `${r.receiver}.${r.member}`)).toEqual(["this.bag", "kit.size"]);
  });

  it("names a method called on a call's result as the chain", () => {
    const src = ["fn sign(id: u32) {", "    Club::new(id).register(3);", "    transfer_service().complete();", "}"].join("\n");
    expect(callNames(src, "sign")).toEqual(expect.arrayContaining(["Club.new().register", "transfer_service().complete"]));
  });

  it("finds no function in a comment or a string", () => {
    const src = ["/*", "fn retired() {}", "*/", 'const TPL: &str = "', "fn generated() {}", '";', "fn active() {}"].join("\n");
    expect(analyze(src).functions.map((f) => f.name)).toEqual(["active"]);
  });
});

describe("a Rust function with type parameters", () => {
  const params = (src: string, name = "play") => fn(src, name).params.map((p) => `${p.name}: ${p.type}`);

  // One with a single bound stands for that: `done: F` is a `Fn(u8)`.
  it("has the parameters behind them, whatever brackets stand before the list", () => {
    expect(params("pub(crate) fn play<T>(kit: T, club: Club) {}")).toEqual(["kit: T", "club: Club"]);
    expect(params("fn play<F: Fn(u8), G: FnOnce(Kit) -> Vec<u8>>(done: F, club: &Club) {}")).toEqual(["done: Fn(u8)", "club: Club"]);
    expect(params("pub(in crate::league) fn play<const N: usize = { 1 << 2 }>(kits: [Kit; N]) {}")).toEqual(["kits: [Kit; N]"]);
    expect(params("fn play<T>(kit: T) {} pub(crate) fn stop<T>(ball: T) {}")).toEqual(["kit: T"]);
    expect(params("impl Club {\n    pub(super) fn play<T: Into<String>>(&self, name: T) {}\n}")).toEqual(["name: Into<String>"]);
  });

  it("has them where the type parameters go over several lines", () => {
    const src = ["pub fn play<", "    T: Fn(Kit) -> Kit, // was (ball: Ball)", "    U,", ">(", "    done: T,", "    club: Club,", ") {", "    club.open();", "}"];
    expect(params(src.join("\n"))).toEqual(["done: Fn(Kit) -> Kit", "club: Club"]);
    expect(params("pub(crate) fn play<T>\n(kit: T) {}")).toEqual(["kit: T"]);
  });

  it("has them behind a bracket that is a character", () => {
    for (const sign of [">", "<", "{", "}", "\\'"]) expect([sign, params(`pub fn play<'a, T: Letter<'${sign}'>>(kit: &'a Kit) -> Club {}`)]).toEqual([sign, ["kit: Kit"]]);
    expect(params("fn play<const N: char = { '}' }>(kit: Kit) {}")).toEqual(["kit: Kit"]);
    expect(fn("fn play<T: Letter<'>'>>(kit: Kit) -> Club {}", "play").returnType).toBe("Club");
  });

  it("has none where the list is empty or never ends", () => {
    expect(params("pub(crate) fn play<T>() { let x = kick(ball: Ball); }")).toEqual([]);
    expect(params("fn play<T: Fn(u8)>(kit: Kit\n{\n    let club: Club = 1;\n}")).toEqual([]);
    expect(params("fn play<T: Fn(kit: Kit)\n{\n}")).toEqual([]);
  });

  it("gives what stands behind its own arrow", () => {
    const gives = (line: string) => fn(line, "play").returnType;
    expect(gives("fn play<F: Fn(u8) -> u8>(done: F) -> Club {}")).toBe("Club");
    expect(gives("fn play<F: Fn(u8) -> u8>(done: F) {}")).toBeNull();
    expect(gives("fn play<F>(done: F) -> Club where F: Fn(u8) -> u8 {}")).toBe("Club");
    expect(gives("fn play<T>(kit: T) -> Vec<T> {}")).toBe("Vec<T>");
  });
});

describe("A Rust value that says no type", () => {
  const run = (body: string, head = "fn run(club: &Club)") => fn(`${head} {\n    ${body}\n}`, "run");

  // `Default::default()` is of the type that its place asks for, and no value of a type named `Default`.
  it("is the default of whatever is asked for", () => {
    for (const path of ["Default", "std::default::Default", "core::default::Default"]) {
      expect(run(`let mut kit = ${path}::default();`).localTypes ?? []).toEqual([]);
      expect(run(`let kit = Arc::new(${path}::default()); let ball = &${path}::default();`).localTypes ?? []).toEqual([]);
    }
    expect(run("let kit = Kit::new(); let own = kit; kit = Default::default(); let last = kit;").localTypes?.map((l) => l.name)).not.toContain("last");
  });

  it("is not one that names its type", () => {
    expect(run("let kit: Kit = Default::default();").localTypes).toEqual([{ name: "kit", type: "Kit" }]);
    expect(run("let kit = Kit::default(); let ball = league::Default { size: 1 };").localTypes).toEqual([{ name: "kit", type: "Kit" }, { name: "ball", type: "league::Default" }]);
  });
});

describe("What stands behind a `//` in a string of a Rust line", () => {
  const locals = (body: string[], head = "fn run(club: &mut Club)") => (fn([`${head} {`, ...body, "}"].join("\n"), "run").localTypes ?? []).map((l) => `${l.name}: ${l.type || l.from || l.aliasOf}`);

  it("is read for the types of names", () => {
    expect(locals(['    let url = "https://league.test"; let kit: Kit = pick();'])).toEqual(["kit: Kit"]);
    expect(locals(['    let kit = load("https://league.test").await;'])).toEqual(['kit: load("")']);
    expect(locals(['    let kit: Kit = pick("//"); let kit: Ball = pick("//");'])).toEqual([]);
  });

  it("is read for the blocks of the body", () => {
    const body = ["    if on {", "        let ball: Ball = pick(); let ball: Kit = pick();", '        if url.starts_with("https://") {', "            kick();", "        }", "        let own = ball;", "    }"];
    expect(locals(body)).toEqual(["own: Kit"]);
  });

  it("is read for what is stored and read", () => {
    const stored = fn('fn run(club: &mut Club) {\n    log("https://league.test"); club.name = club.city;\n}', "run");
    expect(stored.fieldWrites).toEqual([{ member: "name", receiver: "club", line: 2 }]);
    expect(stored.fieldReads?.map((r) => r.member)).toEqual(["city"]);
  });

  it("is a body of a trait's function where it is one", () => {
    const own = analyze('trait Club {\n    fn site(&self, at: [u8; "//".len()]) -> u8 { 1 }\n    fn name(&self) -> u8;\n}').classes[0]!.methods;
    expect(own.map((m) => [m.name, m.defaultBody ?? false])).toEqual([["site", true], ["name", false]]);
  });

  it("is no code where the string or the comment goes on", () => {
    expect(locals(["    /* let kit: Kit = pick();", "       let ball: Ball = pick(); */", "    let car: Car = pick(); // let bay: Bay = pick();"])).toEqual(["car: Car"]);
    expect(locals(['    let text = "a', '        "; let kit: Kit = pick();'])).toEqual(["kit: Kit"]);
    expect(locals(['    let text = r#"', "        let kit: Kit = pick();", '    "#;'])).toEqual([]);
    expect(locals(["    let car = b\"kit\";", "    let ball = b'k';"])).toEqual([]);
  });
});
