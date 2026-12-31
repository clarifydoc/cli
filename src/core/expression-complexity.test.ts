import { describe, expect, it } from "vitest";
import { regexStructureMetrics } from "./control-flow-regex.js";

/** Decisions, cognitive complexity and nesting depth of a Rust function whose body has these lines. */
function measures(...body: string[]): [number | undefined, number, number] {
  return ofText(["fn kick(shot: Shot, home: bool) -> Result<u32, Foul> {", ...body, "}"].join("\n"));
}

function ofText(text: string): [number | undefined, number, number] {
  const lines = text.split("\n");
  const found = regexStructureMetrics(lines, "rust", { name: "kick", line: 1, endLine: lines.length })!;
  return [found.decisions, found.cognitive, found.nestingDepth];
}

describe("the complexity of a language whose constructs are expressions", () => {
  it("counts a logical operator, and no closure without parameters and no method of that name", () => {
    expect(measures("let goals = first.or_else(|| second);", "first.or(second).and(third).unwrap_or_else(|| 3)")).toEqual([0, 0, 0]);
    expect(measures("clubs.iter().map(move || rank(1)); let win = || true;", "return || 2;")).toEqual([0, 0, 0]);
    expect(measures("let win = home || away && near;", "(a) || b[0] || \"x\".is_empty() || 'c' || kick()? || 1024. > size || d")).toEqual([8, 8, 0]);
    expect(measures("\"goal\" || 'g' || 1. || home // || a", "/* || */ || b")).toEqual([4, 4, 0]);
    expect(measures("first.or_else(|| a || b)")).toEqual([1, 1, 0]);
  });

  it("counts a construct wherever its value goes", () => {
    expect(measures("let goals = if home { 2 } else { 1 };")).toEqual([1, 2, 1]);
    expect(measures("let goals = if home { 2 } else if away { 1 } else { 0 };")).toEqual([2, 3, 1]);
    expect(measures("play(match shot { Shot::High => 1, _ => 2 });")).toEqual([1, 1, 1]);
    expect(measures("shots.map(|shot| match shot { Shot::High => 1, _ => 2 });")).toEqual([1, 2, 2]);
    expect(measures("return match shot {", "Shot::High => 1,", "_ => 2,", "};")).toEqual([1, 1, 1]);
    expect(measures("Kit {", "size: match shot {", "Shot::High => 1,", "_ => if home { 1 } else { 2 },", "},", "}")).toEqual([2, 4, 2]);
    expect(measures("let kits = [if home { 1 } else { 2 }, loop { break 3; }];")).toEqual([2, 3, 1]);
  });

  it("reads a head that has a block or several lines", () => {
    expect(measures("if shots.iter().any(|shot| {", "shot.high || shot.low", "}) {", "while home { pass(); }", "}")).toEqual([3, 4, 2]);
    expect(measures("if home", "&& near", "{", "pass();", "} else if match shot { Shot::High => true, _ => false } {", "pass();", "}")).toEqual([4, 5, 2]);
    expect(measures("if let Kit { size, .. } = kit && size > 1 {", "if home { pass(); }", "}")).toEqual([3, 4, 2]);
    expect(measures("for Kit { size } in kits {", "if home { pass(); }", "}")).toEqual([2, 3, 2]);
    expect(measures("while let Some(Kit { size }) | Some(Shirt { size }) = kits.next() { pass(); }")).toEqual([1, 1, 1]);
    expect(measures("match unsafe { kick() } { 1 => if home { 1 } else { 2 }, _ => 3 }")).toEqual([2, 4, 2]);
  });

  it("takes no other word for a statement", () => {
    expect(measures("select(home);", "until = near;", "until.wait(); r#if(home); r#match = 1;", "case(1); guard(2); catch(3);")).toEqual([0, 0, 0]);
    expect(measures("let rank: for<'a> fn(&'a Club) -> bool = best;", "let win: fn(u8) -> bool = won;", "if home { pass(); }")).toEqual([1, 1, 1]);
    // An `if` behind a `let … else` begins one of its own, and the `else` of a `let` decides nothing here.
    expect(measures("let Some(kit) = kit else { return Err(Foul) };", "if home { pass(); }")).toEqual([1, 1, 1]);
  });

  it("reads the arms of a choice, on one line or on several", () => {
    expect(measures("match shot {", "1 => { for goal in goals { if home { return 4; } } 3 }", "_ => 2,", "}")).toEqual([3, 6, 3]);
    expect(measures("match shot { 1 => { 2 } 3 => { 4 } 5 if home || near => { 5 } _ => {} }")).toEqual([3, 2, 1]);
    expect(measures("match shot {", "Shot::High(a) | Shot::Low(a)", "if a > 1", "&& home =>", "{", "pass();", "}", "&&Shot::Mid => 3,", "Kit { size } => 4,", "}")).toEqual([3, 2, 1]);
    expect(measures("match shot { 1 => { 2 }.max(3), 4 => Kit { size } , 5 => if home { 1 } else { 2 } 6 => 7 }")).toEqual([2, 4, 2]);
  });

  it("nests what a closure and a function in the function hold", () => {
    expect(measures("play(|shot| if home { 1 } else { 2 }, if near { 1 } else { 2 });")).toEqual([2, 5, 2]);
    expect(measures("play(|| -> Result<u32, Foul> { if home { pass(); } Ok(1) });")).toEqual([1, 2, 2]);
    expect(measures("play(|shot| kick::<Club, Kit>(if home { 1 } else { 2 }));")).toEqual([1, 3, 2]);
    expect(measures("fn pass(home: bool) {", "if home { kick(); }", "}", "if home { kick(); }")).toEqual([2, 3, 2]);
    expect(measures("impl Kick for Player {", "fn kick(&self) { if self.home { pass(); } }", "}")).toEqual([1, 2, 2]);
  });

  it("reads one function, and none where it has no body", () => {
    expect(ofText("fn kick(shot: [u8; 3]) -> u8;")).toEqual([0, 0, 0]);
    expect(ofText("fn rest() {} fn kick() { if home { pass(); } }")).toEqual([0, 0, 0]);
    expect(ofText("fn kick(\n  é: u8,\n) where Kit: Fn(u8) -> bool {\n  if é || ü { pass() }")).toEqual([2, 2, 1]);
    expect(ofText("if home {")).toEqual([0, 0, 0]);
  });
});
