/**
 * What a Swift call of a property's name means: the property only where its value can take the call (a closure, a type
 * with `callAsFunction`), else the method of the name.
 */
import { describe, it, expect } from "vitest";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeFile } from "../../../core/file-analyzer.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import type { FileAnalysis } from "../../../types/analysis.js";

async function analyze(files: Record<string, string>, languages: Record<string, string> = {}): Promise<FileAnalysis[]> {
  const root = await mkdtemp(join(tmpdir(), "swift-property-calls-"));
  const out = await mkdtemp(join(tmpdir(), "swift-property-calls-out-"));
  const done: FileAnalysis[] = [];
  for (const [rel, src] of Object.entries(files)) {
    await writeFile(join(root, rel), src);
    const result = await analyzeFile({
      file: { absolutePath: join(root, rel), relativePath: rel, language: (languages[rel] ?? "swift") as never },
      frameworkIds: [], projectId: "root", outputOpts: { outputDir: out, pretty: false }, verbose: false, projectRoot: root, tsconfigAliases: new Map(),
    } as never);
    done.push(result!.analysis);
  }
  return done;
}

/** `Type.member@file:line` of every link of a call written `callName`. */
const targets = (a: FileAnalysis[], callName: string): string[] =>
  buildSymbolLinks(a).filter((l) => l.callName === callName).map((l) => `${l.targetSymbol.replace(/\(.*/, "")}@${l.targetFile}:${l.targetLine}`);

/** A `Board` with `member` in its body, over a `Screen` and a protocol that declare methods. */
const board = (member: string, more: Record<string, string> = {}) => analyze({
  "Board.swift": `final class Board: Screen, Caching {\n${member}\n}\n`,
  "Screen.swift": `class Pitch {}
class Crest {}
class Screen {
    func whistle(at minute: Int) -> Crest { Crest() }
}
extension Screen {
    func crest(for day: Int, on pitch: Pitch) -> Crest { Crest() }
}
protocol Caching {}
extension Caching {
    func hasSquad(for day: Int) -> Bool { true }
}
`,
  ...more,
});

describe("a call of the property it is written in", () => {
  it.each([
    ["the superclass's method", "    var whistle: Crest { whistle(at: 3) }", "whistle", ["Screen.whistle@Screen.swift:4"]],
    ["a method of the superclass's extension", "    var crest: Crest {\n        self.crest(for: 1, on: pitch)\n    }", "self.crest", ["Screen.crest@Screen.swift:7"]],
    ["a method of a protocol's extension", "    var hasSquad: Bool { hasSquad(for: 1) }", "hasSquad", ["Caching.hasSquad@Screen.swift:11"]],
    ["the method beside it", "    func anthem(for day: Int) -> Crest { Crest() }\n    var anthem: Crest { anthem(for: 1) }", "anthem", ["Board.anthem@Board.swift:2"]],
    ["the method declared after it", "    var anthem: Crest { anthem(for: 1) }\n    func anthem(for day: Int) -> Crest { Crest() }", "anthem", ["Board.anthem@Board.swift:3"]],
  ])("reaches %s", async (_, member, call, expected) => {
    expect(targets(await board(member), call)).toEqual(expected);
  });

  it.each([
    ["a project class", "Crest"],
    ["a value of the library", "String"],
    ["a library class", "UIImage"],
    ["a type nobody declares", "Anthem?"],
  ])("links nothing where no method of the name is read (%s)", async (_, type) => {
    expect(targets(await board(`    var anthem: ${type} {\n        self.anthem(for: 2)\n    }`), "self.anthem")).toEqual([]);
  });

  it("reaches the method in the type's extension in another file, with and without labels", async () => {
    const extension = { "Board+Anthem.swift": "extension Board {\n    func anthem(for day: Int) -> String { \"\" }\n    func motto(_ day: Int) -> String { \"\" }\n}\n" };
    const a = await board("    var anthem: String { anthem(for: 2) }\n    var motto: String { motto(2) }", extension);
    expect(targets(a, "anthem")).toEqual(["Board.anthem@Board+Anthem.swift:2"]);
    expect(targets(a, "motto")).toEqual(["Board.motto@Board+Anthem.swift:3"]);
  });
});

describe("a call of a property from another member", () => {
  it.each([
    ["a closure", "(Int) -> Void"],
    ["an optional closure", "((Int) -> Void)?"],
    ["an alias of one", "Move"],
    ["a type nobody declares", "OpenStandAction"],
    ["a type with callAsFunction", "Ball"],
    ["an optional of one", "Ball?"],
    ["a protocol whose extension declares it", "any Kickable"],
    ["a class inheriting it", "MatchBall"],
    ["a library type a project extension declares it on", "Decimal"],
  ])("keeps %s", async (_, type) => {
    const a = await board(`    var play: ${type} { stored }\n    func start() { play(3) }`, {
      "Ball.swift": `typealias Move = (Int) -> Void
class Ball { func callAsFunction(_ n: Int) {} }
class MatchBall: Ball {}
protocol Kickable {}
extension Kickable { func callAsFunction(_ n: Int) {} }
extension Decimal { func callAsFunction(_ n: Int) {} }
`,
    });
    expect(targets(a, "play")).toEqual(["Board.play@Board.swift:2"]);
  });

  it.each([
    ["an alias of a closure, and a nested class", "typealias Kickoff = (Int) -> Void\nstruct Kits { final class Kickoff {} }", "var move: Kickoff { stored }\n    func start() { move(3) }"],
    ["an alias of that alias, and a class", "typealias Move = (Int) -> Void\ntypealias Kickoff = Move\nstruct Kits { final class Kickoff {} }", "var move: Kickoff { stored }\n    func start() { move(3) }"],
    ["the type's own alias of a closure, and a class", "final class Kickoff {}", "typealias Kickoff = (Int) -> Void\n    var move: Kickoff { stored }\n    func start() { self.move(3) }"],
    ["a nested type with callAsFunction, and a class", "struct Kickoff {}", "struct Kickoff { func callAsFunction(_ n: Int) {} }\n    var move: Kickoff { stored }\n    func start() { move(3) }"],
    ["a type parameter, and a class", "final class Kickoff {}\nstruct Bay<Kickoff> {}", "var move: Kickoff { stored }\n    func start() { move(3) }"],
    ["a protocol's associated type, and a class", "final class Kickoff {}\nprotocol Pitch { associatedtype Kickoff }", "var move: Kickoff { stored }\n    func start() { move(3) }"],
  ])("decides nothing by a name with two meanings: %s", async (_, types, members) => {
    const a = await analyze({ "Types.swift": `${types}\n`, "Board.swift": `final class Board {\n    ${members}\n}\n` });
    expect(targets(a, members.includes("self.") ? "self.move" : "move")).toEqual([expect.stringContaining("Board.move@Board.swift")]);
  });

  it.each([
    ["class", "struct Result { func callAsFunction(_ n: Int) {} }", "Result"],
    ["nested class", "enum League { struct Range { func callAsFunction(_ n: Int) {} } }", "League.Range"],
    ["alias", "typealias Date = (Int) -> Void", "Date"],
  ])("takes a %s of the project named like a library type for the project's", async (_, types, type) => {
    const a = await analyze({ "Types.swift": `${types}\n`, "Board.swift": `final class Board {\n    var move: ${type} { stored }\n    func start() { move(3) }\n}\n` });
    expect(targets(a, "move")).toEqual(["Board.move@Board.swift:2"]);
  });

  it.each([
    ["a class of another language", { "Handler.ts": "export class Handler { post(n: number) {} }\n" }],
    ["a class nested in another type", { "Net.swift": "enum Net { final class Handler { func post(n: Int) {} } }\n" }],
    ["a class of the module", { "Handler.swift": "final class Handler { func post(n: Int) {} }\n" }],
  ])("decides nothing by the name of its type, which %s bears too", async (_, files) => {
    const a = await analyze({
      "Board.swift": "import LeagueKit\nstruct Board {\n    let kit: LeagueKit.Kit\n    var handler: Handler { kit.handler }\n    func start() { handler(3) }\n}\nstruct Hall {\n    let board: Board\n    func start() { board.handler(3) }\n}\n",
      ...files,
    }, { "Handler.ts": "typescript" });
    expect([...targets(a, "handler"), ...targets(a, "board.handler")]).toEqual(["Board.handler@Board.swift:4", "Board.handler@Board.swift:4"]);
  });

  it.each([
    ["a list", "{ () -> [Player] in\n        []\n    }", "", "squad()"],
    ["a dictionary, on one line", "{ () -> [String: Int] in [:] }", "", "squad()"],
    ["a value, its `in` on the next line", "{ () -> String\n        in \"\"\n    }", "", "squad()"],
    ["a list, past a capture list", "{ [weak self] () -> [Player] in\n        []\n    }", "lazy ", "squad()"],
    ["a list it may throw instead of", "{ () throws -> [Player] in\n        []\n    }", "", "squad()"],
    ["a list, of a value handed over", "{ (n: Int) -> [Player] in\n        []\n    }", "", "squad(1)"],
    ["a list, made by a value that takes a closure", "Move { () -> [Player] in\n        []\n    }", "", "squad()"],
  ])("keeps a property that holds a closure giving %s", async (_, closure, modifier, call) => {
    const a = await board(`    ${modifier}var squad = ${closure}\n    func start() { ${call} }`, { "Player.swift": "struct Player {}\nstruct Move {\n    let run: () -> [Player]\n    func callAsFunction() -> [Player] { run() }\n}\n" });
    expect(targets(a, "squad")).toEqual(["Board.squad@Board.swift:2"]);
  });

  it("keeps the static closure and one read through another type", async () => {
    const a = await analyze({ "Board.swift": "struct Player {}\nfinal class Board {\n    static var all = { () -> [Player] in\n        []\n    }\n    var squad = { () -> [Player] in\n        []\n    }\n    func start() { _ = Board.all() }\n}\nstruct Hall {\n    let board = Board()\n    func start() { _ = board.squad() }\n}\n" });
    expect([...targets(a, "Board.all"), ...targets(a, "board.squad")]).toEqual(["Board.all@Board.swift:3", "Board.squad@Board.swift:6"]);
  });

  it("does not take a property its closure's result fills for that closure", async () => {
    expect(targets(await board("    lazy var squad: [Player] = { () -> [Player] in\n        []\n    }()\n    func start() { squad(3) }"), "squad")).toEqual([]);
  });

  it("decides nothing by a library type where the project adds the call to one", async () => {
    const a = await board("    var clubs: [Club] { stored }\n    var seats: Int { 1 }\n    func start() { _ = clubs(1); _ = seats(1) }", { "Ext.swift": "extension FixedWidthInteger {\n    func callAsFunction(_ n: Int) -> Int { n }\n}\nextension Array {\n    func callAsFunction(_ n: Int) -> Int { n }\n}\n" });
    expect([...targets(a, "clubs"), ...targets(a, "seats")]).toEqual(["Board.clubs@Board.swift:2", "Board.seats@Board.swift:3"]);
  });

  it("keeps a property of a @dynamicCallable type", async () => {
    const a = await board("    var whistle: Whistle { stored }\n    func start() { whistle(3) }", { "Whistle.swift": "@dynamicCallable\nstruct Whistle {\n    func dynamicallyCall(withArguments all: [Int]) {}\n}\n" });
    expect(targets(a, "whistle").filter((t) => t.includes("Board.swift"))).toEqual(["Board.whistle@Board.swift:2"]);
  });

  it("keeps an Objective-C message that reads it, never one that hands it a value", async () => {
    const a = await analyze({
      "Board.swift": "import Foundation\n@objc public class Board: NSObject {\n    @objc public var motto: String { \"\" }\n    @objc public var isOpen: Bool { true }\n}\n",
      "Hall.m": "#import \"App-Swift.h\"\n@implementation Hall\n- (void)close:(Board *)board {\n    NSString *m = [board motto];\n    if ([board isOpen]) { [board motto:3]; }\n}\n@end\n",
    }, { "Hall.m": "objc" });
    expect(buildSymbolLinks(a).filter((l) => l.sourceFile === "Hall.m").map((l) => `${l.sourceLine} ${l.targetSymbol}`)).toEqual(["4 Board.motto", "5 Board.isOpen"]);
  });

  it.each(["String", "Int?", "[Club]", "[String: Club]", "(Club, Int)", "CGFloat", "Set<Club>"])("links no property of type %s", async (type) => {
    expect(targets(await board(`    var play: ${type} { stored }\n    func start() { play(3) }`), "play")).toEqual([]);
  });

  it("keeps a labelled call of a property whose type declares the labels", async () => {
    const a = await board("    var ball: Ball { ball(to: 1) }\n    func start() { ball(to: 3) }", { "Ball.swift": "struct Ball {\n    func callAsFunction(to n: Int) -> Ball { self }\n}\n" });
    expect(targets(a, "ball")).toEqual(["Board.ball@Board.swift:2", "Board.ball@Board.swift:2"]);
  });

  it("does not take the labelled call of a function its body nests for the property itself", async () => {
    expect(targets(await board("    var anthem: UIImage {\n        func play() { anthem(for: 2) }\n        return stored\n    }"), "anthem")).toEqual([]);
  });

  it("keeps a closure property its own body calls again", async () => {
    expect(targets(await board("    var replay: (Int) -> Void {\n        { n in self.replay(n - 1) }\n    }"), "self.replay")).toEqual(["Board.replay@Board.swift:2"]);
  });

  it("does not take an enum's case for a property of that name (real-repo FP: `Badge.text(…)`)", async () => {
    const a = await analyze({ "Badge.swift": "enum Badge {\n    case text(String)\n    var text: String { \"\" }\n}\n", "Club.swift": "final class Club {\n    func badge() -> Badge { Badge.text(\"a\") }\n}\n" });
    expect(targets(a, "Badge.text")).toEqual([]);
  });
});

describe("the parameters of a property's body", () => {
  it("are none, whatever stands in parentheses on its line", async () => {
    const [a] = await analyze({
      "Board.swift": `final class Board {
    var size: Int { width(of: 3) }
    var pair: (club: Int, seat: Int) { (1, 2) }
    var level = depth(of: 3) { didSet { redraw() } }
    var play: (Int) -> Void { stored }
}
`,
    });
    const read = a!.classes[0]!.methods.map((m) => `${m.name}(${m.params.map((p) => p.name).join()})${m.property ? " property" : ""}`);
    expect(read).toEqual(["size() property", "pair() property", "level() property", "play(Int)"]);
  });

  it("are those of the closure it holds, which a call fills without labels", async () => {
    const a = await analyze({ "Board.swift": "struct Player { func celebrate() {} }\nfinal class Board {\n    var onScore = { (player: Player, goals: Int) in\n        player.celebrate()\n    }\n    lazy var onEnd = { [weak self] (player: Player) in\n        player.celebrate()\n    }\n    static var onStart = { (player: Player) in player.celebrate() }\n    func start(p: Player) {\n        onScore(p, 1)\n        onEnd(p)\n        Board.onStart(p)\n    }\n    func wrong(p: Player) { onScore(player: p, goals: 1) }\n}\n" });
    const read = a[0]!.classes.find((c) => c.name === "Board")!.methods.filter((m) => m.name.startsWith("on")).map((m) => `${m.name}(${m.params.map((p) => `${p.argumentLabel ?? p.name} ${p.name}: ${p.type}`).join(", ")})`);
    expect(read).toEqual(["onScore(_ player: Player, _ goals: Int)", "onEnd(_ player: Player)", "onStart(_ player: Player)"]);
    expect(buildSymbolLinks(a).filter((l) => /onScore|onEnd|onStart/.test(l.callName ?? "")).map((l) => `${l.sourceSymbol} ${l.targetSymbol}:${l.targetLine}`)).toEqual(["Board.start Board.onScore:3", "Board.start Board.onEnd:6", "Board.start Board.onStart:9"]);
  });

  it("tell a call of the closure from one of a method of its name, which keeps its calls", async () => {
    const a = await analyze({
      "Board.swift": `struct Player { func run() {} }
final class Board {
    var score = { (n: Int) -> Int in n }
    func score(_ p: Player) { p.run() }
    var pass = { () -> [Player] in [] }
    func pass(to p: Player) { p.run() }
    lazy var rest: Player = { Player() }()
    func rest(for p: Player) { p.run() }
    func start() {
        _ = score(3)
        score(Player())
        _ = pass()
        pass(to: Player())
        rest(for: Player())
    }
}
`,
    });
    const links = buildSymbolLinks(a).filter((l) => /^(?:score|pass|rest)$/.test(l.callName ?? ""));
    expect(links.map((l) => `${l.sourceLine} ${l.targetSymbol}:${l.targetLine}`).sort((x, y) => parseInt(x) - parseInt(y))).toEqual(
      ["10 Board.score:3", "11 Board.score:4", "12 Board.pass:5", "13 Board.pass:6", "14 Board.rest:8"]);
  });

  it("are only a list the closure writes, wherever it stands, never what its body or its captures call", async () => {
    const [a] = await analyze({
      "Board.swift": `final class Board {
    lazy var bar: Bar = { self.makeBar(for: 1) }()
    lazy var seats = {
        width(of: 3)
    }
    lazy var onRest = { [kit = kit(for: 3)] (player: Player) in player.rest() }
    var onLast: @Sendable (Player) -> Void = {
        (player: Player) in
        player.rest()
    }
    var onPick = { (home ?? away).show() }
    var onKick: (Int) -> Void = { n in kick(n) }
    lazy var squad: [Player] = { (n: Int) -> [Player] in load(n) }(3)
}
`,
    });
    const read = a!.classes[0]!.methods.map((m) => `${m.name}(${m.params.map((p) => p.name).join()})${m.heldClosure ? " held" : ""}${m.property ? " property" : ""}`);
    expect(read).toEqual(["bar() property", "seats() held property", "onRest(player) held", "onLast(player) held", "onPick() held property", "onKick(Int) held", "squad(n) property"]);
  });

  it("stay as read where a method of the name is declared on the line, which the call still reaches", async () => {
    const a = await analyze({ "Board.swift": "final class Board {\n    var crest: Int { crest(for: 1) }; func crest(for day: Int) -> Int { day }\n}\n" });
    expect(targets(a, "crest")).toEqual(["Board.crest@Board.swift:2"]);
  });
});

describe("what a call gives where a closure and functions bear one name", () => {
  const kinds = `class Theme { func show() {} }
class Crest { func show() {} }
class Strip {
    func callAsFunction(_ size: Int) -> Theme { Theme() }
}
typealias Printer = (Int) -> Theme
`;
  const kit = (body: string, more = "") => analyze({
    "Kinds.swift": kinds,
    "Kit.swift": `class Kit {
    let badge: (Int) -> Theme = { size in
        return Theme()
    }
    let alias: Printer = { size in Theme() }
    let strip: Strip = {
        return Strip()
    }()
    let made: Theme = { (size: Int) -> Theme in
        return Theme()
    }(3)
    static let paint: (Int) -> Theme = { size in
        return Theme()
    }
    func badge(for size: Int) -> Crest { Crest() }
    func badge(like size: Int) -> Theme { Theme() }
    func alias(for size: Int) -> Crest { Crest() }
    func strip(for size: Int) -> Crest { Crest() }
    func made(for size: Int) -> Crest { Crest() }
    static func paint(for size: Int) -> Crest { Crest() }
    func use() {
        ${body}
    }
}
${more}`,
  });
  const shown = async (body: string, more?: string) =>
    buildSymbolLinks(await kit(body, more)).filter((l) => /(^|\.)show$/.test(l.callName ?? "")).map((l) => l.targetSymbol);

  it.each([
    ["badge(for: 1).show()", ["Crest.show"]],
    ["badge(like: 1).show()", ["Theme.show"]],
    ["self.badge(for: 1).show()", ["Crest.show"]],
    ["let kept = badge(for: 1)\n        kept.show()", ["Crest.show"]],
    ["alias(for: 1).show()", ["Crest.show"]],
    ["strip(for: 1).show()", ["Crest.show"]],
    ["made(for: 1).show()", ["Crest.show"]],
    ["made.show()", ["Theme.show"]],
    ["Kit.paint(for: 1).show()", ["Crest.show"]],
  ])("is what the function taking the labels gives: %s", async (body, expected) => {
    expect(await shown(body)).toEqual(expected);
  });

  it.each([
    "badge(1).show()",
    "alias(1).show()",
    "strip(1).show()",
    "badge(against: 1).show()",
    "badge(for: 1).show(); badge(2).show()",
  ])("is no function's without its labels, nor where two calls of the line disagree: %s", async (body) => {
    expect(await shown(body)).toEqual([]);
  });

  it("is the function's through a value of the type and in a subclass", async () => {
    expect(await shown("", `class Desk {
    let kit: Kit
    init(kit: Kit) { self.kit = kit }
    func use() { kit.badge(for: 1).show() }
}
class AwayKit: Kit {
    func use2() { badge(for: 1).show() }
}
`)).toEqual(["Crest.show", "Crest.show"]);
  });
});

describe("a call the line-based reading states without its arguments", () => {
  /** The files with every call's arguments left unread. */
  const unread = async (files: Record<string, string>): Promise<FileAnalysis[]> => {
    const read = await analyze(files);
    for (const a of read) for (const fn of [...a.functions, ...a.classes.flatMap((c) => c.methods)]) for (const call of fn.calls) {
      delete call.argCount;
      delete call.argLabels;
    }
    return read;
  };

  it("is the method's of another file, never the property's no call can mean", async () => {
    const a = await unread({
      "Board.swift": `class Board {
    let title: String = { return "home" }()
    var motto: String { "away" }
    let print: (Int) -> Theme = { size in
        return Theme()
    }
    func use() {
        title(for: 1)
        motto(for: 1)
        print(1)
    }
}
class Theme {}
`,
      "Titles.swift": "extension Board {\n    func title(for minute: Int) {}\n}\n",
    });
    expect(targets(a, "title")).toEqual(["Board.title@Titles.swift:2"]);
    expect(targets(a, "motto")).toEqual([]);
    expect(targets(a, "print")).toEqual(["Board.print@Board.swift:4"]);
  });

  it("keeps a property of a project type, whose value may take a call", async () => {
    const a = await unread({ "Board.swift": `class Board {
    var title: Theme { Theme() }
    func use() { title() }
}
struct Theme {}
` });
    expect(targets(a, "title")).toEqual(["Board.title@Board.swift:2"]);
  });
});
