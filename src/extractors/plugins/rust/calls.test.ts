import { describe, it, expect } from "vitest";
import { extractCallsFromBody } from "../shared/regex-base.js";
import { rustSpec } from "./index.js";

const calls = (src: string) => {
  const lines = src.split("\n");
  return extractCallsFromBody(lines, 0, lines.length, rustSpec.lineCommentPrefixes, rustSpec.callPatterns).map((c) => c.name);
};

describe("rust path calls", () => {
  it("records `Type::f(` once, qualified — never a bare twin of its member", () => {
    const names = calls(`    let orig = CommentView::read(&mut context.pool(), id).await?;`);
    expect(names).toContain("CommentView.read");
    expect(names).not.toContain("read");
  });

  it("still records a plain call on the same line", () => {
    expect(calls(`    let n = count(items) + Foo::bar(x);`)).toEqual(expect.arrayContaining(["count", "Foo.bar"]));
  });
});

describe("rust associated functions", () => {
  it("keeps a noise-named associated function, its type as the receiver (`Invoice::open`, `Club::new`)", () => {
    const lines = ["    let i = Invoice::open(3);", "    let c = Club::new();"];
    const out = extractCallsFromBody(lines, 0, lines.length, rustSpec.lineCommentPrefixes, rustSpec.callPatterns);
    expect(out.map((c) => [c.name, c.receiverType])).toEqual([["Invoice.open", "Invoice"], ["Club.new", "Club"]]);
  });
});

describe("Rust methods on a struct literal written over lines", () => {
  it("names the struct type's method, receiver typed (real-repo FP)", async () => {
    const { extractWithRegex } = await import("../../../core/regex-extractor.js");
    const src = `pub async fn list_reports(pool: &mut DbPool<'_>) -> LeagueResult<Json<Vec<Report>>> {
  let reports = MatchReportQuery {
    club_id,
    unresolved_only,
  }
  .list(&mut pool, &view)
  .await?;
  Ok(Json(reports))
}`;
    const a = extractWithRegex(src, "src/reports/list.rs", "rust");
    const call = a.functions.find((f) => f.name === "list_reports")!.calls.find((c) => c.name.endsWith("list"));
    expect(call).toMatchObject({ name: "MatchReportQuery.list", receiverType: "MatchReportQuery" });
  });

  it("reads no struct out of the block of a `match`, an `if` or a `for`", async () => {
    const { extractWithRegex } = await import("../../../core/regex-extractor.js");
    const calls = (head: string) =>
      extractWithRegex(`fn wash_all(club: Club) {\n  ${head} {\n    a,\n  }\n  .wash();\n}`, "src/wash.rs", "rust").functions[0]!.calls.filter((c) => c.name.endsWith("wash")).map((c) => [c.name, c.receiverType]);
    for (const head of ["match KIND", "if club == HOME", "for player in SQUAD"]) expect(calls(head), head).not.toContainEqual([expect.stringMatching(/^(?:KIND|HOME|SQUAD)\./), expect.anything()]);
    for (const head of ["let kit = Kit", "match clean(Kit"]) expect(calls(head), head).toEqual([["Kit.wash", "Kit"]]);
  });

  it("names it among the tokens of a macro too", async () => {
    const { extractWithRegex } = await import("../../../core/regex-extractor.js");
    const src = `async fn my_club(pool: &mut DbPool<'_>) -> LeagueResult<Club> {
  let (players, squads) = try_both!(pool => (
    |pool| PlayerView::of_club(pool, 1),
    |pool| SquadQuery {
      club: Some(1),
      ..Default::default()
    }
    .list(pool)
  ))?;
}`;
    const calls = extractWithRegex(src, "src/clubs/mine.rs", "rust").functions[0]!.calls;
    expect(calls.find((c) => c.name.endsWith("list"))).toMatchObject({ name: "SquadQuery.list", receiverType: "SquadQuery", line: 8 });
  });
});

describe("Rust members by the patterns", () => {
  const read = async (body: string) => {
    const { extractWithRegex } = await import("../../../core/regex-extractor.js");
    const fn = extractWithRegex(`fn play(club: Club) {\n${body}\n}\n`, "src/league.rs", "rust").functions.find((f) => f.name === "play")!;
    return fn.calls.map((c) => `${c.name} ${c.line}:${c.column}`);
  };

  it("names a member on a line of its own by the chain that it goes on", async () => {
    expect(await read("    club.keep()\n        // the coach\n\n        .train(3)\n        .rest();")).toEqual(["club.keep().train 2:4", "club.keep().train().rest 2:4", "club.keep 2:4"]);
    expect(await read("    club\n        .train(warm(1).up());\n    club.\n        rest();")).toEqual(["warm().up 3:15", "club.train 2:4", "warm 3:15", "club.rest 4:4"]);
    expect(await read("    self.squad\n        .find(1)\n        .kick();")).toEqual(["squad.find().kick 2:9", "squad.find 2:9"]);
  });

  it("never reads a member of something without a name as a function", async () => {
    expect(await read(`    self.0.shoot();\n    gate()?.lift(1);\n    "lap".trimmed();\n    match club { _ => 1 }.odd();\n    club.squad[0]\n        .head();`)).toEqual(["gate 3:4"]);
    // A range selects no member.
    expect(await read("    for i in 0..total(3) { let k = Kit { ..spare(4) }; }")).toEqual(["total 2:16", "spare 2:43", "Kit 2:35"]);
  });

  it("names a member of a struct literal by the type", async () => {
    expect(await read("    league::Club { goals: 1 }.kick();\n    Kit {\n        size: Size { of: 3 },\n    }\n    .wash();")).toEqual(["Club.kick 2:30", "Kit.wash 6:5", "league::Club 2:4", "Kit 3:4", "Size 4:14"]);
  });

  it("leaves what a nested function and a nested type say to them", async () => {
    expect(await read("    struct Cup(u32);\n    enum Card { Red(u8) }\n    fn lift(cup: Cup) {\n        polish(cup);\n    }\n    lift(Cup(1));")).toEqual(["lift 7:4", "Cup 7:9"]);
  });

  it("reads no call in a pattern, a string or the end of a path", async () => {
    expect(await read([
      "    let Lineup(home, away) = pick(1);",
      "    if let Some(Cup(year)) = won() { polish(year); }",
      "    match card { Red(n) | Card::Blue(n) => show(n), Red(n) if n > 1 => {} }",
      "    routes(|Path(id): Path<u32>| kick(id));",
      "    for i in (0..goals(3)).rev() {}",
      '    run("select count(*) from squad(1) ${bench(2)}");',
      "    rest(&laps[..cup::rounds(1)]);",
    ].join("\n"))).toEqual(["pick 2:29", "won 3:29", "polish 3:37", "show 4:43", "routes 5:4", "kick 5:33", "goals 6:17", "run 7:4", "rest 8:4"]);
  });

  it("reads a path from the root without its leading `::`", async () => {
    expect(await read([
      "    { ::rank(1); }",
      "    let g = (::league::goals(2));",
      "    let m = x(&mut ::league::cup::draw(1), a > ::cup::laps());",
      "    match club { _ => ::serde_json::from_str(&a) }",
      "    ::league::Club::sign(1);",
      "    return ::league::rest(2);",
    ].join("\n"))).toEqual(["rank 2:8", "league::goals 3:15", "league::cup::draw 4:21", "cup::laps 4:49", "x 4:12", "serde_json::from_str 5:24", "Club.sign 6:6", "league::rest 7:13"]);
    // What stands behind the end of a type is a part of its path.
    expect(await read("    Vec<Kit>::wash(1);\n    (a)::rest(2);")).toEqual([]);
  });

  it("reads a call behind type arguments with brackets of their own", async () => {
    expect(await read("    HashMap::<u8, Vec<(u8, u8)>>::with_capacity(1);\n    Squad::<fn(u8) -> u8>::fresh();\n    pick::<(u8, u8)>(1);")).toEqual(["HashMap.with_capacity 2:4", "Squad.fresh 3:4", "pick 4:4"]);
  });

  it("takes an expression with a call in it for no pattern", async () => {
    expect(await read("    let f = Kit(rank(1)) | Kit(2);\n    keep(Cup(total(1)) | Cup(2));\n    match club { Card(Red(n)) | Card(ref (n)) => show(n), _ => {} }")).toEqual(["Kit 2:12", "rank 2:16", "keep 3:4", "Cup 3:9", "total 3:13", "show 4:49"]);
  });

  it("goes on behind the block of a nested item", async () => {
    expect(await read([
      "    fn quick() -> u8 { lap(1) } rank(1);",
      "    struct Cup { goals: u8 } total(2); struct Card(u8); fn slow<F>(f: F) where F: Fn(u8) -> u8 {",
      "        lap(2)",
      "    } fn calm() {",
      "        lap(3)",
      "    } finish(3);",
      "    keep(4);",
    ].join("\n"))).toEqual(["rank 2:32", "total 3:29", "finish 7:6", "keep 8:4"]);
  });

  it("takes the block of a `match` for no struct literal", async () => {
    expect(await read("    match KIND { _ => 1 }.wash();\n    if n == league::LIMIT { a }.rest();\n    if ready(Kit { size: 1 }.dry()) {}")).toEqual(["ready 4:7", "Kit.dry 4:29", "Kit 4:13"]);
  });

  it("joins the member of a tuple's field, and nothing to a number", async () => {
    expect(await read("    let t = x.0.\n        train(3);\n    laps! { 2.\n        rank(3), 0..3.\n        total(4) }")).toEqual(["rank 5:8", "total 6:8"]);
  });

  it("spells a metavariable as the parser does", async () => {
    expect(await read("    macro_rules! rest { ($club:ident) => { $club.sleep(); $crate::league::pause(); struct $club(u8); } }")).toEqual(["crate::league::pause 2:59", "_club.sleep 2:43"]);
  });
});

describe("Rust qualified-self calls are no bare calls (E-587)", () => {
  const SRC = `pub fn split(b: &[u8], club: &Club) -> u32 {
    let n = <[u8]>::chunks(b, 2).count() as u32;
    n + <Club as Ranked>::rank(club) + <Club>::rank(club) + <[u8]>::chunk(b) + <T as Referee::Whistle<u8>>::blow(x) + <Club as Ranked>::Kit::import(x) + <Kit as ::league::Ranked>::seed()
}
`;
  // The trait's member, with a named self type as the fallback (its own impl, for a trait the project lacks); `Self`, a generic parameter and a reference state none.
  const EXPECTED = [["Ranked.rank", "Ranked", "Club.rank", "Club"], ["Club.rank", "Club", undefined, undefined], ["Whistle.blow", "Referee::Whistle", undefined, undefined], ["Ranked.seed", "league::Ranked", "Kit.seed", "Kit"]];
  const shape = (c: { name: string; receiverType?: string; fallbackName?: string; fallbackReceiverType?: string }) => [c.name, c.receiverType, c.fallbackName, c.fallbackReceiverType];
  it("regex reading: the trait's or the type's member, a slice's member is no call", async () => {
    const { extractWithRegex } = await import("../../../core/regex-extractor.js");
    const fn = extractWithRegex(SRC, "src/league.rs", "rust").functions.find((f) => f.name === "split")!;
    expect(fn.calls.map(shape)).toEqual(expect.arrayContaining(EXPECTED));
    expect(fn.calls.map((c) => c.name)).not.toContain("rank");
    expect(fn.calls.map((c) => c.name)).not.toContain("chunk");
    expect(fn.calls.map((c) => c.name)).not.toContain("chunks");
    expect(fn.calls.map((c) => c.name)).toContain("Referee::Whistle.blow".replace("Referee::Whistle", "Whistle"));
  });

  it("ANTLR reading: the same calls", async () => {
    const { readRust } = await import("./antlr.js");
    const fn = readRust(SRC).functions.find((f) => f.name === "split")!;
    expect(fn.calls.map(shape)).toEqual(expect.arrayContaining(EXPECTED));
    const names = fn.calls.map((c) => c.name);
    for (const bare of ["rank", "chunk", "chunks", "blow", "import"]) expect(names).not.toContain(bare);
  });

  it("states no fallback for `Self`, a generic parameter or a reference", async () => {
    const { extractWithRegex } = await import("../../../core/regex-extractor.js");
    const { readRust } = await import("./antlr.js");
    for (const self of ["Self", "T", "&str"]) {
      const src = `fn f(x: u8) -> u8 { <${self} as Ranked>::rank(x) }\n`;
      for (const fn of [extractWithRegex(src, "src/league.rs", "rust").functions[0]!, readRust(src).functions[0]!]) {
        expect(fn.calls.map(shape)).toEqual([["Ranked.rank", "Ranked", undefined, undefined]]);
      }
    }
  });

  it("`<Self as Ranked>::rank` names the trait as the fallback; a std path binds no project type (E-599)", async () => {
    const { extractWithRegex } = await import("../../../core/regex-extractor.js");
    const { readRust } = await import("./antlr.js");
    const src = `fn f(e: &dyn Error) -> u8 { std::error::Error::source(e); <Self as Ranked>::rank(e); <T as core::fmt::Display>::fmt(e); Club::new(); core::Match::new() }\n`;
    for (const fn of [extractWithRegex(src, "src/league.rs", "rust").functions[0]!, readRust(src).functions[0]!]) {
      const byName = new Map(fn.calls.map((c) => [c.name, c]));
      expect(byName.get("Ranked.rank")?.fallbackTrait).toBe("Ranked");
      expect(byName.get("std::error::Error::source")?.receiverType).toBeUndefined();
      expect(byName.get("core::fmt::Display::fmt")?.receiverType).toBeUndefined();
      expect(byName.has("Error.source")).toBe(false);
      expect(byName.get("Club.new")?.receiverType).toBe("Club");
      // `use league::game as core;`: a crate renamed `core` is no library path.
      expect(byName.get("Match.new")?.receiverType).toBe("core::Match");
    }
  });

  it("an arrow inside a type closes no angle bracket", async () => {
    const { extractWithRegex } = await import("../../../core/regex-extractor.js");
    const { readRust } = await import("./antlr.js");
    const { readRustTreeSitter } = await import("./tree-sitter.js");
    const src = `fn f() { <fn() -> u8 as Ranked>::rank(1); <Kit<fn() -> u8> as Ranked<fn() -> Club>>::seed(2); <Kit<fn() -> u8>>::wash(3) }\n`;
    for (const fn of [extractWithRegex(src, "src/league.rs", "rust").functions[0]!, readRust(src).functions[0]!, readRustTreeSitter(src).functions[0]!]) {
      // The patterns take the `fn()` of a type for a call.
      const calls = fn.calls.filter((c) => c.name !== "fn");
      expect(calls.map(shape)).toEqual([["Ranked.rank", "Ranked", undefined, undefined], ["Ranked.seed", "Ranked", "Kit.seed", "Kit"], ["Kit.wash", "Kit", undefined, undefined]]);
    }
  });

  it("regex reading: an arrow inside the self type does not hide the path", async () => {
    const { extractWithRegex } = await import("../../../core/regex-extractor.js");
    const fn = extractWithRegex(`fn f() { <fn() -> u8>::helper(); }\n`, "src/league.rs", "rust").functions.find((x) => x.name === "f")!;
    expect(fn.calls.map((c) => c.name)).not.toContain("helper");
  });

  it("links neither to a free function of the method's name", async () => {
    const { extractWithRegex } = await import("../../../core/regex-extractor.js");
    const fn = extractWithRegex(`fn chunk(v: &[u8]) -> usize { v.len() }\nfn f(b: &[u8]) -> usize { <[u8]>::chunk(b) }\n`, "src/league.rs", "rust").functions.find((x) => x.name === "f")!;
    expect(fn.calls).toEqual([]);
  });
});
