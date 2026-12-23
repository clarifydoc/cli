/**
 * Where a language's argument labels bind (`bindingLabels`), a call's labels choose the definition in order: a label
 * names a later parameter than the one before, a required parameter is never passed over, the definition filled without
 * defaults wins, and a call whose labels fit no definition of the name links to none of them, a lone one included.
 */
import { describe, it, expect } from "vitest";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { analyzeFile } from "./file-analyzer.js";
import { buildSymbolLinks } from "./symbol-linker.js";
import type { FileAnalysis } from "../types/analysis.js";

async function analyze(rel: string, src: string, language = "swift"): Promise<FileAnalysis> {
  const root = await mkdtemp(join(tmpdir(), "label-binding-"));
  const out = await mkdtemp(join(tmpdir(), "label-binding-out-"));
  await mkdir(dirname(join(root, rel)), { recursive: true });
  await writeFile(join(root, rel), src);
  const result = await analyzeFile({
    file: { absolutePath: join(root, rel), relativePath: rel, language: language as never },
    frameworkIds: [], projectId: "root", outputOpts: { outputDir: out, pretty: false }, verbose: false, projectRoot: root, tsconfigAliases: new Map(),
  } as never);
  return result!.analysis;
}

const links = (a: FileAnalysis[], callName: string, from?: string): string[] =>
  buildSymbolLinks(a).filter((l) => l.callName === callName && (!from || l.sourceSymbol.startsWith(from))).map((l) => `${l.targetSymbol}@${l.targetLine} ${l.confidence}`);

describe("Swift labels choose in order", () => {
  it("a one-label call is no call of an overload that merely holds the label, nor of one naming them in another order", async () => {
    const a = await analyze("Club.swift", `final class Club {
    func move(to stadium: String, by days: Int = 0) {}
    func move(by days: Int) {}
    func sign(player: String, fee: Int) {}
    func sign(fee: Int, player: String) {}
    func train(drill: Int, intensity: Int = 1) {}
    func train(drill: Int) {}
}

final class Coach {
    func run(_ club: Club) {
        club.move(by: 3)
        club.sign(fee: 1, player: "a")
        club.train(drill: 2)
    }
}
`);
    expect(links([a], "club.move")).toEqual(["Club.move@3 INFERRED"]);
    expect(links([a], "club.sign")).toEqual(["Club.sign@5 INFERRED"]);
    // filled without a default: the exact one, not the first declared
    expect(links([a], "club.train")).toEqual(["Club.train@7 INFERRED"]);
  });

  it("a call whose labels fit no definition links to none, a lone one or the caller itself included", async () => {
    const a = await analyze("Kit.swift", `final class Club {
    func transfer(player: String) {}
}

extension Double {
    init(meters: Int) {
        self.init(meters)
    }
    init(yards: Int, feet: Int) {
        self.init(yards: yards)
    }
}

final class Coach {
    func run(_ club: Club) {
        club.transfer(fee: 2)
        club.transfer(player: "b")
    }
}
`);
    // only the call naming `player` reaches the lone definition
    expect(buildSymbolLinks([a]).filter((l) => l.callName === "club.transfer").map((l) => l.sourceLine)).toEqual([17]);
    // the library's initializer, never the extension's own
    expect(links([a], "self.init")).toEqual([]);
  });

  it("a keyword label written in backticks is that label (real-repo FP)", async () => {
    const a = await analyze("Squad.swift", `final class Squad {
    private func setActive(_ active: Bool, \`for\` player: String) {}
    func rest(_ player: String) {
        setActive(false, for: player)
    }
}
`);
    expect(links([a], "setActive")).toEqual(["Squad.setActive@2 EXTRACTED"]);
  });

  it("a variadic parameter fills without a default, and a literal is no array", async () => {
    const a = await analyze("Log.swift", `final class Log {
    func note(_ text: String, ids: [Int]) {}
    func note(_ text: String, ids: Int...) {}
    func run() {
        note("a", ids: 1)
    }
}
`);
    expect(links([a], "note")).toEqual(["Log.note@3 EXTRACTED"]);
  });

  it("super.init(configuration:) reaches the base's initializer filled without defaults (real-repo FP)", async () => {
    const a = await analyze("Screen.swift", `import UIKit

protocol Signing {}

class Screen: UIViewController, Signing {
    init(configuration: Int) { super.init(nibName: nil, bundle: nil) }
    init(url: String = "", configuration: Int, source: String? = nil) { super.init(nibName: nil, bundle: nil) }
    required init?(coder: NSCoder) { fatalError() }
}

final class CheckoutScreen: Screen {
    init(price: Int) {
        super.init(configuration: price)
    }
}
`);
    expect(links([a], "super.init", "CheckoutScreen")).toEqual(["Screen.init@6 INFERRED"]);
  });

  it("a trailing closure fills the parameter past the last label; without one the call is another's", async () => {
    const a = await analyze("Board.swift", `final class Board {
    func load(id: Int, then done: @escaping () -> Void) {}
}

final class Referee {
    func check(_ board: Board) {
        board.load(id: 1) { }
    }
    func skip(_ board: Board) {
        board.load(id: 2)
    }
}
`);
    expect(buildSymbolLinks([a]).filter((l) => l.callName === "board.load").map((l) => l.sourceSymbol)).toEqual(["Referee.check"]);
  });
});

describe("Swift labels: what the label test leaves alone", () => {
  it("a parameter written after an attribute keeps its label (`@ViewBuilder content:`)", async () => {
    const a = await analyze("Board.swift", `import SwiftUI

final class Board {
    func section<V: View>(title: String, @ViewBuilder content: () -> V) {}
    func panel<H: View>(@ViewBuilder header: () -> H, footer: String) {}
    func score(goals: Int, @Sendable callback: @escaping () -> Void) {}
}

final class Referee {
    func whistle(_ board: Board) {
        board.section(title: "a", content: { Text("x") })
        board.panel(header: { Text("h") }, footer: "f")
        board.score(goals: 2, callback: {})
    }
}
`);
    expect(a.classes[0]!.methods.map((m) => m.params.map((p) => p.name).join())).toEqual(["title,content", "header,footer", "goals,callback"]);
    expect(links([a], "board.section")).toEqual(["Board.section@4 INFERRED"]);
    expect(links([a], "board.panel")).toEqual(["Board.panel@5 INFERRED"]);
    expect(links([a], "board.score")).toEqual(["Board.score@6 INFERRED"]);
  });

  it("the overload filled without defaults passes over one differing by defaulted parameters alone, not one of other types", async () => {
    const a = await analyze("Office.swift", `import Foundation

final class BoxOffice {
    func book(with request: URLRequest, handler: () -> Void) {}
    func book(with request: URLRequest, done: @escaping () -> Void) {}
    func book(with url: URL?, seats: Int = 1, done: @escaping () -> Void) {}
}

final class Fan {
    func again(_ office: BoxOffice, _ url: URL) {
        office.book(with: url) { print("in") }
    }
    func guess(_ office: BoxOffice) {
        let made = venue()
        office.book(with: made) { print("in") }
    }
}
`);
    const picks = (from: string) => buildSymbolLinks([a]).filter((l) => l.callName === "office.book" && l.sourceSymbol === from).map((l) => [l.targetLine, l.confidence, l.overloadsFit]);
    // `url: URL` is the `URL?` overload's argument, whatever its default leaves
    expect(picks("Fan.again")).toEqual([[6, "INFERRED", undefined]]);
    // `URLRequest` or `URL?`: nothing types `made`, so the three stay tied
    expect(picks("Fan.guess").map(([, ...tie]) => tie)).toEqual([["AMBIGUOUS", 3]]);
  });

  it("a function named with its labels is a reference to it, and a closure property called under a function's name writes none", async () => {
    const a = await analyze("Match.swift", `import Foundation

final class Referee {
    static func award(for team: String, minute: Int) -> Int { 0 }
}

final class Match {
    func play(scorer: (String, Int) -> Int) {}
    func run() {
        play(scorer: Referee.award(for:minute:))
    }
}

final class Fixture {
    let kickoff: (Date, Int) -> Date?
    init(kickoff: @escaping (Date, Int) -> Date?) { self.kickoff = kickoff }
    func next(_ date: Date, _ round: Int) {
        guard let when = kickoff(date, round) else { return }
        print(when)
    }
}

final class Calendar2 {
    func make() -> Fixture {
        Fixture(
            kickoff: { now, round in
                Self.kickoff(for: now, round: round)
            }
        )
    }
    static func kickoff(for date: Date, round: Int) -> Date? { nil }
}
`);
    expect(links([a], "Referee.award")).toEqual(["Referee.award@4 EXTRACTED"]);
    expect(links([a], "kickoff", "Fixture")).toEqual(["Calendar2.kickoff@31 INFERRED"]);
  });

  it("a closure property initialized in place is called with no labels (real-repo FP)", async () => {
    const a = await analyze("Bench.swift", `enum Step { case home, away }

final class BenchModel {
    var navigate: (Step) -> Void = { _ in }
}

final class BenchScreen {
    let model = BenchModel()
    func tap() {
        model.navigate(.home)
    }
}
`);
    expect(links([a], "model.navigate")).toEqual(["BenchModel.navigate@4 INFERRED"]);
  });

  it("a construction passing nothing of a class over a library supertype reaches the initializer it overrides (real-repo FP)", async () => {
    const row = await analyze("ScoreRow.swift", `import UIKit

final class ScoreRow: UIView {
    override init(frame: CGRect) {
        super.init(frame: frame)
    }
    required init?(coder: NSCoder) {
        fatalError()
    }
}

final class Garage {
    init(cars: Int) {}
    init(vans: Int) {}
}
`);
    const board = await analyze("Scoreboard.swift", `final class Scoreboard {
    func build() {
        let row = ScoreRow()
        let garage = Garage()
        print(row, garage)
    }
}
`);
    const a = [row, board];
    expect(links(a, "ScoreRow")).toEqual(["ScoreRow.init@4 INFERRED"]);
    // A class over no supertype has no argument-free initializer to inherit.
    expect(links(a, "Garage")).toEqual([]);
  });

  it("an extension of the class in its own file leaves the construction passing nothing on its initializer (real-repo shape)", async () => {
    const row = await analyze("LineupRow.swift", `import UIKit

protocol Themed {
    func paint()
}

final class LineupRow: UIView {
    override init(frame: CGRect) {
        super.init(frame: frame)
    }
    required init?(coder: NSCoder) {
        fatalError()
    }
}

private extension LineupRow {
    func reset() {}
}

final class KitCell: UITableViewCell {
    override init(style: UITableViewCell.CellStyle, reuseIdentifier: String?) {
        super.init(style: style, reuseIdentifier: reuseIdentifier)
    }
    required init?(coder: NSCoder) {
        fatalError()
    }
}

extension KitCell: Themed {
    func paint() {}
}

class Stand {
    init(seats: Int) {}
    init(rows: Int) {}
}

final class Terrace: Stand {
    init(steps: Int) { super.init(seats: steps) }
    init(rails: Int) { super.init(rows: rails) }
}

extension Terrace: Themed {
    func paint() {}
}
`);
    const board = await analyze("Matchday.swift", `final class Matchday {
    func build() {
        let row = LineupRow()
        let cell = KitCell()
        let terrace = Terrace()
        let named = LineupRow(name: "x")
        print(row, cell, terrace, named)
    }
}
`);
    const a = [row, board];
    expect(links(a, "LineupRow", "Matchday")).toEqual(["LineupRow.init@8 INFERRED"]);
    expect(links(a, "KitCell", "Matchday")).toEqual(["KitCell.init@21 INFERRED"]);
    // A supertype the project declares, with no argument-free initializer: the extension changes nothing.
    expect(links(a, "Terrace", "Matchday")).toEqual([]);
  });

  it("a library supertype the project only extends is still a library's (real-repo shape)", async () => {
    const row = await analyze("GoalRow.swift", `import UIKit

final class GoalRow: UIView {
    override init(frame: CGRect) {
        super.init(frame: frame)
    }
    required init?(coder: NSCoder) {
        fatalError()
    }
}
`);
    const helpers = await analyze("UIView+Pitch.swift", `import UIKit

extension UIView {
    func pin() {}
}
`);
    const board = await analyze("Matchday.swift", `final class Matchday {
    func build() {
        let row = GoalRow()
        print(row)
    }
}
`);
    expect(links([row, helpers, board], "GoalRow", "Matchday")).toEqual(["GoalRow.init@4 INFERRED"]);
  });

  it("a library supertype an Objective-C category extends is still a library's (real-repo shape)", async () => {
    const cell = await analyze("RefereeCell.swift", `import UIKit

final class RefereeCell: UITableViewCell {
    override init(style: UITableViewCell.CellStyle, reuseIdentifier: String?) {
        super.init(style: style, reuseIdentifier: reuseIdentifier)
    }
    required init?(coder: NSCoder) {
        fatalError()
    }
}
`);
    const category = await analyze("UITableViewCell+Sizing.m", `#import <UIKit/UIKit.h>

@interface UITableViewCell (Sizing)
- (void)fitWidth:(CGFloat)width;
@end

@implementation UITableViewCell (Sizing)
- (void)fitWidth:(CGFloat)width {}
@end
`, "objc");
    const board = await analyze("Matchday.swift", `final class Matchday {
    func build() {
        let cell = RefereeCell()
        print(cell)
    }
}
`);
    expect(links([cell, category, board], "RefereeCell", "Matchday")).toEqual(["RefereeCell.init@4 INFERRED"]);
  });

  it("an initializer declared only in an extension of the class is never the one a construction passing nothing runs", async () => {
    const whistle = await analyze("Whistle.swift", `import Foundation

final class Whistle: NSObject {
    var pitch = 0
    var loud = false
}

extension Whistle {
    convenience init(pitch: Int) {
        self.init()
        self.pitch = pitch
    }
    convenience init(pitch: Int, loud: Bool) {
        self.init()
        self.loud = loud
    }
}
`);
    const flag = await analyze("CornerFlag.swift", `import UIKit

final class CornerFlag: UIView {
    var tint = 0
}

extension CornerFlag {
    convenience init(color: Int) {
        self.init(frame: .zero)
        tint = color
    }
    convenience init(color: Int, size: Int) {
        self.init(frame: .zero)
    }
}
`);
    const board = await analyze("Matchday.swift", `final class Matchday {
    func build() {
        let w = Whistle()
        let f = CornerFlag()
        print(w, f)
    }
}
`);
    const a = [whistle, flag, board];
    // The supertype's own argument-free initializer runs: neither extension's initializer is the call's, the class is what it builds.
    expect(links(a, "Whistle", "Matchday")).toEqual(["Whistle@3 INFERRED"]);
    expect(links(a, "CornerFlag", "Matchday")).toEqual(["CornerFlag@3 INFERRED"]);
  });

  it("a call its class's overloads misfit climbs to the supertype's through \`self.\`, and to one taking no arguments", async () => {
    const a = await analyze("League.swift", `class Player {
    func shoot(power: Int) {}
    func shoot(angle: Int) {}
}

final class Striker: Player {
    override func shoot(power: Int) {}
    func play() {
        self.shoot(angle: 4)
    }
}

class Season {
    func reset() {}
}

final class Cup: Season {
    func reset(hard: Bool) {}
    func run(_ c: Cup) {
        c.reset()
        self.reset()
    }
}
`);
    expect(links([a], "self.shoot")).toEqual(["Player.shoot@3 INFERRED"]);
    expect(links([a], "c.reset")).toEqual(["Season.reset@14 INFERRED"]);
    expect(links([a], "self.reset")).toEqual(["Season.reset@14 INFERRED"]);
  });

  it("a call its class's own definitions misfit moves to the type's extension in another file that its labels fit", async () => {
    const finder = await analyze("Finder.swift", `final class Finder {
    func fetch(term: String) {}
}
`);
    const loader = await analyze("Loader.swift", `extension Finder {
    func fetch(term: String, limit: Int = 10, site: String) {}
}
`);
    const coach = await analyze("Coach.swift", `final class Coach {
    func run(_ finder: Finder) {
        finder.fetch(term: "a", site: "b")
    }
}
`);
    expect(buildSymbolLinks([finder, loader, coach]).filter((l) => l.callName === "finder.fetch").map((l) => `${l.targetFile}:${l.targetLine} ${l.confidence}`)).toEqual(["Loader.swift:2 INFERRED"]);
  });

  it("a parameter written below a comment in the list is still one the call's labels fit (real-repo FP)", async () => {
    const a = await analyze("Kit.swift", `final class Kit {}

extension Kit {
    static func fixture(
        club: String = "home",
        size: Int = 1,
        // \`sponsor(name:)\` checks the key, as the shop omits the rest.
        sponsor: [String: Int] = [:]
    ) -> Kit {
        Kit()
    }
}

final class Shop {
    func stock() {
        let kit = Kit.fixture(
            club: "away",
            sponsor: [:]
        )
        print(kit)
    }
}
`);
    expect(a.classes.flatMap((c) => c.methods).find((m) => m.name === "fixture")!.params.map((p) => p.name)).toEqual(["club", "size", "sponsor"]);
    expect(links([a], "Kit.fixture")).toEqual(["Kit.fixture@4 EXTRACTED"]);
  });
});
