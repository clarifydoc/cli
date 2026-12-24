import { describe, expect, it } from "vitest";
import { CharStream, Token } from "antlr4ng";
import { readC } from "../../extractors/plugins/c/antlr.js";
import { readCpp } from "../../extractors/plugins/cpp/antlr.js";
import { readGo } from "../../extractors/plugins/go/antlr.js";
import { readLua } from "../../extractors/plugins/lua/antlr.js";
import { readRust } from "../../extractors/plugins/rust/antlr.js";
import { SourceStream } from "./source-stream.js";

const RUST = `pub fn season() {
    // cup
    assert_eq!(Club::new(1).size(), 3);
    assert!(load_squad(Garage::open(2).cars()));
    log::info!(target: "league", "{}", club.name());
}
macro_rules! season_of { ($name:ident) => { impl $name { pub fn kick(&self) { self.ball.roll(); } } } }
cfg_cup! { pub fn final_match() { whistle(); } }
`;
const CPP = `struct Club { Club(int id); int size(); operator bool() const; };
// cup
int season() {
  auto* c = new league::Club(1);
  auto b = std::make_unique<Club>(2);
  return c->size() + b->size() + load<Club>(3);
}
Club::operator bool() const { return check(); }
`;
const C = `#define KICK(b) roll(b)
/* cup */
int season(struct club *c) {
  KICK(ball(c));
  return c->size(c) + load(c);
}
`;
const GO = `package league

// cup
func season(c *Club) int {
	return c.Size() + load[Club](c).Total()
}
`;
const LUA = `-- cup
function season(c)
  return c:size() + load(c).total()
end
`;

describe("a source with an emoji", () => {
  it.each([
    ["Rust", readRust, RUST],
    ["C++", readCpp, CPP],
    ["C", readC, C],
    ["Go", readGo, GO],
    ["Lua", readLua, LUA],
  ] as const)("reads as the same %s source without one", (_, read, source) => {
    const plain = read(source);
    expect(plain.functions.flatMap((f) => f.calls).length).toBeGreaterThan(1);
    expect(plain.syntaxErrors).toBe(0);
    expect(read(source.replace("cup", "🏆🏆🏆"))).toEqual(plain);
  });

  it("keeps a character literal one character", () => {
    const read = readRust("fn cup() { hold('🏆'); assert!(Club::new(1).won('🏆')); }");
    expect(read.syntaxErrors).toBe(0);
    expect(read.functions[0]!.calls.map((c) => c.name)).toEqual(["Club.new().won", "hold", "Club.new"]);
  });
});

describe("SourceStream", () => {
  const text = "a🏆é\ud83c";

  it("walks characters at the string's own offsets", () => {
    const stream = new SourceStream(text);
    const seen: Array<[number, number]> = [];
    for (; stream.LA(1) !== Token.EOF; stream.consume()) seen.push([stream.index, stream.LA(1)]);
    expect(seen).toEqual([[0, 0x61], [1, 0x1f3c6], [3, 0xe9], [4, 0xd83c]]);
    expect(stream.index).toBe(text.length);
    expect(() => stream.consume()).toThrow("cannot consume EOF");
    expect([-1, -2, -3, -4, -5].map((k) => stream.LA(k))).toEqual([0xd83c, 0xe9, 0x1f3c6, 0x61, Token.EOF]);
    stream.seek(0);
    expect([1, 2, 3, 4, 5, 6].map((k) => stream.LA(k))).toEqual([0x61, 0x1f3c6, 0xe9, 0xd83c, Token.EOF, Token.EOF]);
    expect(stream.getTextFromRange(1, 2)).toBe("🏆");
  });

  it("is antlr4ng's own stream for a source without an emoji", () => {
    const [ours, theirs] = [new SourceStream("né 1.5"), CharStream.fromString("né 1.5")];
    for (let i = 0; i <= 6; i++) {
      ours.seek(i);
      theirs.seek(i);
      for (const k of [-7, -2, -1, 0, 1, 2, 7]) expect(ours.LA(k)).toBe(theirs.LA(k));
      for (const stop of [i - 1, i, 5, 9]) expect(ours.getTextFromRange(i, stop)).toBe(theirs.getTextFromRange(i, stop));
    }
    expect(ours.size).toBe(theirs.size);
  });
});
