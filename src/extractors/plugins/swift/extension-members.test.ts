import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import type { ProjectAnalysis } from "../../../types/analysis.js";
import { swiftLibrarySupertypes } from "./library-types.js";

/**
 * Members a typed receiver reaches through extensions: a protocol extension's default reached through a protocol
 * refining it, and a project extension of a library type (`String`, `NSAttributedString`, `UIView`) reached from a
 * value of that type or of a library subclass. `Referee` and `Garage` declare namesakes that must never be reached;
 * `LeagueStats` extends `String` too, but the caller does not import it.
 */
const FILES: Record<string, string> = {
  "Package.swift": `// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "League",
    targets: [
        .target(name: "LeagueShared"),
        .target(name: "LeagueStats"),
        .target(name: "LeagueKit", dependencies: ["LeagueShared"]),
        .target(name: "LeagueApp", dependencies: ["LeagueKit", "LeagueShared", "LeagueStats"]),
    ]
)
`,
  "Sources/LeagueKit/Fixture.swift": `import Foundation

public protocol Fixture {
    var actions: [String]? { get }

    func isLive(id: String) -> Bool
}

extension Fixture {
    public func isLive(id: String) -> Bool {
        return actions?.contains(id) ?? false
    }
}

public protocol TextFixture: Fixture {
    var text: String? { get }
}

public protocol MediaFixture: Fixture {
    var media: [String] { get }
}
`,
  "Sources/LeagueKit/CupFixture.swift": `import Foundation

public class LeagueFixture: TextFixture, MediaFixture {
    public var actions: [String]?
    public var text: String?
    public var media: [String] = []
}

public class CupFixture: LeagueFixture {
}
`,
  "Sources/LeagueKit/Archive.swift": `import Foundation

public protocol Archive {
    func keep(_ block: @escaping (String) -> Void, completion: (() -> Void)?)
}

public extension Archive {
    func keep<T>(_ block: @escaping (String) -> T, completion: ((T) -> Void)?) {
        keep({ _ in }, completion: nil)
    }
}
`,
  "Sources/LeagueShared/String+Club.swift": `import Foundation

extension String {
    public func nonEmptyClubName() -> String? {
        return isEmpty ? nil : self
    }

    public func replacingOccurrences(of club: Character) -> String {
        return self
    }

    public func padded(to width: Int) -> String {
        return self
    }

    public func padded(with fill: Character, count: Int) -> String {
        return self
    }
}
`,
  "Sources/LeagueShared/NSAttributedString+Trophy.swift": `import Foundation

extension NSAttributedString {
    @objc public func trimTrophyLines() -> NSAttributedString {
        return self
    }
}
`,
  "Sources/LeagueShared/UIView+Pitch.swift": `import UIKit

extension UIView {
    public func pinToPitch() {
    }
}
`,
  "Sources/LeagueStats/String+Stats.swift": `import Foundation

extension String {
    func statLine() -> String {
        return self
    }
}
`,
  "Sources/LeagueApp/Crest.swift": `import Foundation

struct Crest {
    func draw(title: String) -> String {
        return title.crestLine()
    }
}

private extension String {
    func crestLine() -> String {
        return "[" + self + "]"
    }
}
`,
  "Sources/LeagueApp/Decoy.swift": `import Foundation

class Referee {
    func isLive(id: String) -> Bool { return false }
    func trimTrophyLines() -> String { return "" }
    func paint() {}
}

class Garage {
    func isLive(id: String) -> Bool { return true }
    func trimTrophyLines() -> String { return "x" }
    func paint() {}
}
`,
  "Sources/LeagueApp/Board.swift": `import UIKit
import LeagueKit
import LeagueShared

class Board {
    var nickname: String?

    func show(fixture: CupFixture, items: [Any]) -> Bool {
        guard let cup = items.first as? CupFixture else {
            return false
        }
        return cup.isLive(id: "replay") && fixture.isLive(id: "final")
    }

    func caption(text: String) -> NSAttributedString {
        let banner = NSMutableAttributedString(string: text)
        return banner.trimTrophyLines()
    }

    func label(text: String) -> String {
        let button = UIButton()
        button.pinToPitch()
        return (nickname?.nonEmptyClubName() ?? "") + text.statLine()
    }

    func archive(store: Archive) {
        store.keep({ _ in }, completion: nil)
    }

    func crest(title: String) -> String {
        return title.crestLine()
    }

    func rename(text: String) -> String {
        return text.replacingOccurrences(of: "a", with: "b")
    }

    func strip(text: String) -> String {
        return text.replacingOccurrences(of: "c")
    }

    func pad(text: String) -> String {
        return text.padded(with: "-", count: 3)
    }

    func dress(cell: ClubCell) {
        cell.pinToPitch()
    }

    func referee(ref: Referee) -> Bool {
        return ref.isLive(id: "kickoff")
    }

    func repaint() {
        let scoreboard = makeScoreboard()
        scoreboard.paint()
    }

    func makeScoreboard() -> Scoreboard {
        return Scoreboard()
    }
}

class Scoreboard {
    func paint() {}
}

class ClubCell: UITableViewCell {
}

class Stand {
    private(set) weak var scoreboard: Scoreboard? {
        didSet {
            scoreboard?.paint()
        }
    }

    func show(for club: String) {
        let scoreboard = self.scoreboard(for: club)
        scoreboard.paint()
    }

    private func scoreboard(for club: String) -> Scoreboard {
        return Scoreboard()
    }
}

struct Scorer {
    let name: String

    init(name: String) {
        self.name = name.nonEmptyClubName() ?? "anon"
    }

    init(player: PlayerRecord) {
        self.name = player.fullName.nonEmptyClubName() ?? "anon"
    }
}
`,
};

describe("Swift members from extensions", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-swift-extension-members-"));
    for (const [rel, text] of Object.entries(FILES)) {
      await mkdir(dirname(join(dir, "repo", rel)), { recursive: true });
      await writeFile(join(dir, "repo", rel), text);
    }
    await analyze({ projectRoot: join(dir, "repo"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    summary = await loadReportSummary(join(dir, "out"));
  }, 180_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const linksOf = (symbol: string, callName: string) =>
    summary.symbolLinks
      .filter((l) => l.sourceSymbol === symbol && l.callName === callName)
      .map((l) => `${l.targetFile}:${l.targetLine} ${l.targetSymbol} ${l.confidence} ${l.strategy}`);

  it("reaches a protocol extension's member through a protocol the class's protocols refine", () => {
    expect(linksOf("Board.show", "cup.isLive")).toEqual(["Sources/LeagueKit/Fixture.swift:10 Fixture.isLive INFERRED injection"]);
    expect(linksOf("Board.show", "fixture.isLive")).toEqual(["Sources/LeagueKit/Fixture.swift:10 Fixture.isLive INFERRED injection"]);
    expect(linksOf("Board.referee", "ref.isLive")).toEqual(["Sources/LeagueApp/Decoy.swift:4 Referee.isLive INFERRED injection"]);
  });

  it("keeps a generic extension overload apart from the requirement it shares labels with", () => {
    // The requirement takes a `Void` closure, the extension's overload a generic one: two members, so the call is a tie.
    expect(linksOf("Board.archive", "store.keep")).toEqual([
      "Sources/LeagueKit/Archive.swift:8 Archive.keep(@escaping(String)->T,((T)->Void)?) AMBIGUOUS injection",
    ]);
  });

  it("reaches an extension of a library superclass from a library subclass", () => {
    expect(linksOf("Board.caption", "banner.trimTrophyLines")).toEqual([
      "Sources/LeagueShared/NSAttributedString+Trophy.swift:4 NSAttributedString.trimTrophyLines INFERRED injection",
    ]);
    expect(linksOf("Board.label", "button.pinToPitch")).toEqual(["Sources/LeagueShared/UIView+Pitch.swift:4 UIView.pinToPitch INFERRED injection"]);
  });

  it("types a String parameter and field by the project's extension of String", () => {
    expect(linksOf("Board.label", "nickname.nonEmptyClubName")).toEqual([
      "Sources/LeagueShared/String+Club.swift:4 String.nonEmptyClubName INFERRED injection",
    ]);
    expect(linksOf("Scorer.init(String)", "name.nonEmptyClubName")).toEqual([
      "Sources/LeagueShared/String+Club.swift:4 String.nonEmptyClubName INFERRED injection",
    ]);
  });

  it("keeps a library type's own method that shares its name with an extension overload the call does not fit", () => {
    // Foundation's `replacingOccurrences(of:with:)`: no typed link to the project's one-label overload.
    expect(linksOf("Board.rename", "text.replacingOccurrences").filter((l) => !l.includes(" AMBIGUOUS "))).toEqual([]);
    expect(linksOf("Board.strip", "text.replacingOccurrences")).toEqual([
      "Sources/LeagueShared/String+Club.swift:8 String.replacingOccurrences INFERRED injection",
    ]);
  });

  it("picks the extension overload the call's labels and count fit", () => {
    expect(linksOf("Board.pad", "text.padded")).toEqual(["Sources/LeagueShared/String+Club.swift:16 String.padded(Character,Int) INFERRED injection"]);
  });

  it("reaches an extension of a library base from a project subclass of it", () => {
    expect(linksOf("Board.dress", "cell.pinToPitch")).toEqual([
      "Sources/LeagueShared/UIView+Pitch.swift:4 UIView.pinToPitch INFERRED injection",
    ]);
  });

  it("reaches a private extension's member from its own file only", () => {
    expect(linksOf("Crest.draw", "title.crestLine")).toEqual(["Sources/LeagueApp/Crest.swift:10 String.crestLine INFERRED injection"]);
    expect(linksOf("Board.crest", "title.crestLine")).toEqual([]);
  });

  it("never reaches an extension of a module the caller does not import", () => {
    expect(linksOf("Board.label", "text.statLine")).toEqual([]);
  });

  it("lets a member read off a library-typed head take an extension of a library type by its unique name", () => {
    expect(linksOf("Scorer.init(PlayerRecord)", "player.fullName.nonEmptyClubName")).toEqual([
      "Sources/LeagueShared/String+Club.swift:4 String.nonEmptyClubName AMBIGUOUS unique-global",
    ]);
  });

  it("types a local bound to a bare call of the caller's own method", () => {
    expect(linksOf("Board.repaint", "scoreboard.paint")).toEqual(["Sources/LeagueApp/Board.swift:65 Scoreboard.paint INFERRED injection"]);
  });

  it("types a local bound to the caller's own method that shares its name with a property", () => {
    expect(linksOf("Stand.show", "scoreboard.paint")).toEqual(["Sources/LeagueApp/Board.swift:65 Scoreboard.paint INFERRED injection"]);
  });

  it("states the library superclasses of Foundation and UIKit classes nearest first", () => {
    expect(swiftLibrarySupertypes("NSMutableAttributedString")).toEqual(["NSAttributedString"]);
    expect(swiftLibrarySupertypes("UIButton")).toEqual(["UIControl", "UIView", "UIResponder"]);
    expect(swiftLibrarySupertypes("Club")).toBeUndefined();
  });
});
