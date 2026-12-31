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
