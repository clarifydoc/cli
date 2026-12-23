/**
 * A method is named by its whole selector: `[club sign:p fee:f]` is a send of `sign:fee:`, never of `sign:` or
 * `sign:until:`, and a class's own `+ x` is no `- x`.
 */
import { describe, it, expect } from "vitest";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeFile } from "../../../core/file-analyzer.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import type { FileAnalysis } from "../../../types/analysis.js";
import { objcParams } from "./receivers.js";

async function analyze(files: Record<string, string>): Promise<FileAnalysis[]> {
  const root = await mkdtemp(join(tmpdir(), "objc-selectors-"));
  const out = await mkdtemp(join(tmpdir(), "objc-selectors-out-"));
  const done: FileAnalysis[] = [];
  for (const [rel, src] of Object.entries(files)) {
    await writeFile(join(root, rel), src);
    const result = await analyzeFile({
      file: { absolutePath: join(root, rel), relativePath: rel, language: (rel.endsWith(".swift") ? "swift" : "objc") as never },
      frameworkIds: [], projectId: "root", outputOpts: { outputDir: out, pretty: false }, verbose: false, projectRoot: root, tsconfigAliases: new Map(),
    } as never);
    done.push(result!.analysis);
  }
  return done;
}

const picks = (a: FileAnalysis[], callName: string, from: string): string[] =>
  buildSymbolLinks(a).filter((l) => l.callName === callName && l.sourceSymbol.replace(/\(.*/, "") === from).map((l) => `${l.targetSymbol.replace(/\(.*/, "")}@${l.targetLine}${l.overloadsFit ? `/${l.overloadsFit}` : ""}`);

const CLUB = `@implementation Club
- (void)sign:(Player *)player {
}
- (void)sign:(Player *)player fee:(NSNumber *)fee {
}
- (void)sign:(Player *)player until:(NSDate *)date {
}
- (void)sign:(Player *)player
         fee:(NSNumber *)fee
       until:(NSDate *)date {
}
- (NSString *)crest {
  return nil;
}
+ (NSString *)crest {
  return nil;
}
@end
`;

describe("Objective-C selectors", () => {
  it("states each parameter's piece of the selector", () => {
    const labels = (line: string) => objcParams([line], 0)!.map((p) => p.argumentLabel ?? p.name);
    expect(labels("- (void)sign:(Player *)p fee:(NSNumber *)f until:(NSDate *)until {")).toEqual(["_", "fee", "until"]);
    expect(labels("- (void)move:(int)x :(int)y {")).toEqual(["_", "_"]);
    expect(labels("- (void)refresh {")).toEqual([]);
  });

  it("reads a parameter whose type nests brackets, one without a type, and no colon outside the selector", () => {
    const read = (line: string) => objcParams([line], 0)!.map((p) => [p.argumentLabel ?? p.name, p.name, p.type]);
    expect(read("- (void)load:(void (^)(void (^)(int), NSError *))block with:(id)x {")).toEqual([["_", "block", "void (^)(void (^)(int), NSError *)"], ["with", "x", "id"]]);
    expect(read("- (void)plain:thing next:other {")).toEqual([["_", "thing", null], ["next", "other", null]]);
    expect(read("- (void)tag:(NSString *) __unused name to:(int)bay {")).toEqual([["_", "name", "NSString"], ["to", "bay", "int"]]);
    expect(read("- (int)bay:(int)a /* was: (int)b */ { return a ? 1 : (int)c; }")).toEqual([["_", "a", "int"]]);
    expect(read("- (void)sign:(int)a fee:(int)b NS_SWIFT_NAME(sign(_:fee:));")).toEqual([["_", "a", "int"], ["fee", "b", "int"]]);
  });

  it("states a send's arguments and the later pieces of its selector", async () => {
    const [coach] = await analyze({ "Coach.m": `@implementation Coach
- (void)run:(Club *)club {
  [club sign:p fee:[self feeOf:p] until:d];
  [club refresh];
  [NSString stringWithFormat:@"%@ %@", a, b];
}
@end
` });
    const calls = Object.fromEntries(coach!.classes[0]!.methods[0]!.calls.map((c) => [c.name, [c.argCount, c.argLabels]]));
    expect(calls["club.sign"]).toEqual([3, ["fee", "until"]]);
    expect(calls["self.feeOf"]).toEqual([1, undefined]);
    expect(calls["club.refresh"]).toEqual([0, undefined]);
    expect(calls["NSString.stringWithFormat"]).toEqual([1, undefined]);
  });

  it.each([
    ["[club sign:nil];", 2],
    ["[club sign:nil fee:nil];", 4],
    ["[club sign:nil until:nil];", 6],
    ["[club sign:nil fee:nil until:nil];", 8],
  ])("%s reaches the method of the whole selector", async (send, line) => {
    const a = await analyze({ "Club.m": CLUB, "Coach.m": `@implementation Coach\n- (void)run:(Club *)club {\n  ${send}\n}\n@end\n` });
    expect(picks(a, "club.sign", "Coach.run")).toEqual([`Club.sign@${line}`]);
  });

  it("a selector the class does not declare reaches none of its methods", async () => {
    const a = await analyze({ "Club.m": CLUB, "Coach.m": "@implementation Coach\n- (void)run:(Club *)club {\n  [club sign:nil on:nil];\n}\n@end\n" });
    expect(picks(a, "club.sign", "Coach.run")).toEqual([]);
  });

  it("a send to the class reaches its `+` method, one to a value the `-` one", async () => {
    const a = await analyze({ "Club.m": CLUB, "Coach.m": "@implementation Coach\n- (void)run:(Club *)club {\n  [club crest];\n}\n- (void)load {\n  [Club crest];\n}\n@end\n" });
    expect(picks(a, "club.crest", "Coach.run")).toEqual(["Club.crest@12"]);
    expect(picks(a, "Club.crest", "Coach.load")).toEqual(["Club.crest@15"]);
  });

  it("a protocol's requirement is implemented by the method of its whole selector", async () => {
    const a = await analyze({ "PosterDelegate.h": `@protocol PosterDelegate
- (UIView *)poster:(Poster *)poster captionFor:(Photo *)photo;
- (CGFloat)poster:(Poster *)poster zoomFor:(Photo *)photo;
@end
`, "Gallery.m": `@interface Gallery : UIViewController <PosterDelegate>
@end
@implementation Gallery
- (CGFloat)poster:(Poster *)poster zoomFor:(Photo *)photo {
  return 1;
}
- (UIView *)poster:(Poster *)poster captionFor:(Photo *)photo {
  return nil;
}
@end
` });
    const fanout = buildSymbolLinks(a).filter((l) => l.strategy === "interface-fanout").map((l) => `${l.sourceLine}->${l.targetLine}`);
    expect(fanout.sort()).toEqual(["2->7", "3->4"]);
  });

  it.each([
    ["the error of a throwing one", "[club save:data error:&error]", "Club.save@2"],
    ["the completion of an async one", "[club load:3 completionHandler:^(NSInteger n) { }]", "Club.load@3"],
    ["the name `@objc` gives it", "[club kickoff:3]", "Club.kickoff@4"],
    ["the labels it shares, among overloads", "[club sign:3 fee:4]", "Club.sign@6"],
  ])("a send of a Swift method by the selector Swift exports reaches it: %s", async (_what, send, target) => {
    const a = await analyze({ "Club.swift": `@objc class Club: NSObject {
    @objc func save(_ data: Data) throws {}
    @objc func load(_ id: Int) async -> Int { return id }
    @objc(kickoff:) func kickoff(minute: Int) {}
    @objc func sign(_ player: Int) {}
    @objc func sign(_ player: Int, fee: Int) {}
}
`, "Referee.m": `@implementation Referee\n- (void)whistle:(Club *)club {\n  ${send};\n}\n@end\n` });
    expect(picks(a, send.replace(/^\[club (\w+).*/s, "club.$1"), "Referee.whistle")).toEqual([target]);
  });

  it("a Swift call writes the imported name's labels, which refuse no selector", async () => {
    const a = await analyze({ "Club.m": `@implementation Club
- (void)transferPlayer:(Player *)player toClub:(Club *)club {
}
@end
`, "Desk.swift": "final class Desk {\n    func run(_ club: Club) {\n        club.transferPlayer(p, to: other)\n    }\n}\n" });
    expect(picks(a, "club.transferPlayer", "Desk.run")).toEqual(["Club.transferPlayer@2"]);
  });
});
