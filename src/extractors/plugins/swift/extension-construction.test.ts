import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { ProjectAnalysis } from "../../../types/analysis.js";
import { scanFiles as scan } from "../../../core/scan-testkit.js";
import { extractWithRegex } from "../../../core/regex-extractor.js";

/** What the calls written `callName` in `from` link to: `file:line symbol`. */
const targets = (summary: ProjectAnalysis, from: string, callName: string): string[] =>
  summary.symbolLinks.filter((l) => l.sourceSymbol === from && l.callName === callName).map((l) => `${l.targetFile}:${l.targetLine} ${l.targetSymbol}`);

describe("a construction never lands on an `extension` part of the type", () => {
  let summary: ProjectAnalysis;
  let done: () => Promise<void>;
  beforeAll(async () => {
    ({ summary, done } = await scan({
      "App/Club.swift": `struct Club {
    let name: String
    init(name: String) { self.name = name }
}
struct Kit {
    let shirt: String
}
extension Kit: Equatable {}
func dress() -> Kit { Kit(shirt: "red") }
`,
      "App/Club+Title.swift": `extension Club {
    func title() -> String { name }
    static func home() -> Club { Club(name: "Home") }
}
`,
      "App/Badge.swift": `#if os(iOS)
struct Badge {
    let club: String
}
#else
struct Badge {
    let club: String
    init(club: String) { self.club = club }
}
#endif
`,
      "App/Badge+Home.swift": `extension Badge {
    static func home() -> Badge { Badge(club: "Rovers") }
}
`,
      "App/Kit+Number.swift": `extension Kit {
    init(number: Int) { self.init(shirt: String(number)) }
    static func spare() -> Kit { Kit(number: 12) }
    static func plain() -> Kit { Kit(shirt: "white") }
}
`,
      "App/Sizes.swift": `extension CGSize {
    func half() -> CGSize { CGSize(width: width / 2, height: height / 2) }
}
extension Color {
    init(hex: String) { self.init(red: 0, green: 0, blue: 0) }
}
`,
      "App/Screen.swift": `struct Screen {
    func layout(club: Club) {
        let size = CGSize(width: 1, height: 2)
        let tint = Color(hex: "fff")
        let plain = Color(red: 0, green: 0, blue: 0)
    }
}
`,
      "Tests/ClubTests.swift": `final class ClubTests: XCTestCase {
    func testClubTitle() {
        let club = Club(name: "Rovers")
        let kit = Kit(shirt: "red")
    }
}
private extension Club {
    var short: String { name }
}
extension Kit {
    var plain: Bool { true }
}
`,
    }));
  });
  afterAll(async () => done());

  it("a library's type the project only extends: no link", () => {
    expect(targets(summary, "Screen.layout", "CGSize")).toEqual([]);
    expect(targets(summary, "CGSize.half", "CGSize")).toEqual([]);
  });
  it("the initializer an extension adds to a library's type, for the labels it takes only", () => {
    expect(targets(summary, "Screen.layout", "Color")).toEqual(["App/Sizes.swift:5 Color.init"]);
  });
  it("a project type extended in the caller's file or its own: the declaration", () => {
    expect(targets(summary, "Club.home", "Club")).toEqual(["App/Club.swift:3 Club.init"]);
    expect(targets(summary, "dress", "Kit")).toEqual(["App/Club.swift:5 Kit"]);
    expect(targets(summary, "ClubTests.testClubTitle", "Club")).toEqual(["App/Club.swift:3 Club.init"]);
    expect(targets(summary, "ClubTests.testClubTitle", "Kit")).toEqual(["App/Club.swift:5 Kit"]);
  });
  it("a type written once per `#if` branch: the branch writing the initializer", () => {
    expect(targets(summary, "Badge.home", "Badge")).toEqual(["App/Badge.swift:8 Badge.init"]);
  });
  it("a part's own initializer where its labels fit, the type's implicit one where they do not", () => {
    expect(targets(summary, "Kit.spare", "Kit")).toEqual(["App/Kit+Number.swift:2 Kit.init"]);
    expect(targets(summary, "Kit.plain", "Kit")).toEqual(["App/Club.swift:5 Kit"]);
  });
});

describe("a namesake of a library's type in a module the caller does not import", () => {
  it("an initializer it does not write is the library's", async () => {
    const { summary, done } = await scan({
      "Package.swift": `// swift-tools-version:5.5
import PackageDescription
let package = Package(name: "League", targets: [.target(name: "Design"), .target(name: "App")])
`,
      "Sources/Design/Button.swift": `struct Button {
    let title: String
    init(club: String) { title = club }
}
`,
      "Sources/App/Button+Style.swift": `import SwiftUI
extension Button {
    func clubStyle() -> some View { self }
}
`,
      "Sources/App/Screen.swift": `import SwiftUI
struct Screen: View {
    var body: some View { Button("Sign") { } }
}
`,
    });
    expect(targets(summary, "Screen.body", "Button")).toEqual([]);
    await done();
  });
});

describe("an `extension` in another folder than the type", () => {
  let summary: ProjectAnalysis;
  let done: () => Promise<void>;
  beforeAll(async () => {
    ({ summary, done } = await scan({
      "Model/Club.swift": `class Club {
    init(name: String) {}
}
struct Kit { let number: Int }
extension Kit {
    init(shirt: String) { self.init(number: 1) }
}
enum Bay: Int { case first = 1 }
`,
      "Screens/Extras.swift": `extension Club {
    func title() -> String { "" }
    convenience init(id: Int) { self.init(name: "") }
}
extension Kit {
    init(label: String) { self.init(number: 1) }
}
extension Bay { func open() {} }
extension Referee { func warn() {} }
extension Color { init(hex: Int) {} }
extension Font { func big() {} }
`,
      "More/Extras.swift": "extension Font { func small() {} }\nextension Color { func tint() {} }\n",
      "North/Referee.swift": "struct Referee { init(name: String) {} }\n",
      "South/Referee.swift": "struct Referee { init(name: String) {} }\n",
      "Table/Table.swift": `struct Table {
    func named() { let c = Club(name: "Rovers") }
    func byId() { let c = Club(id: 3) }
    func numbered() { let k = Kit(number: 4) }
    func labelled() { let k = Kit(label: "home") }
    func dressed() { let k = Kit(shirt: "red") }
    func raw() { let b = Bay(rawValue: 1) }
    func whistle() { let r = Referee(name: "x") }
    func paint() { let c = Color(red: 3) }
    func write() { let f = Font(size: 3) }
}
`,
    }));
  });
  afterAll(async () => done());

  it("leaves the type the one declaration of its name (real-repo gap)", () => {
    expect(targets(summary, "Table.named", "Club")).toEqual(["Model/Club.swift:2 Club.init"]);
    expect(targets(summary, "Table.numbered", "Kit")).toEqual(["Model/Club.swift:4 Kit"]);
    expect(targets(summary, "Table.dressed", "Kit")).toEqual(["Model/Club.swift:6 Kit.init"]);
  });
  it("gives the call the initializer whose labels it writes, and the type where nobody writes one", () => {
    expect(targets(summary, "Table.byId", "Club")).toEqual(["Screens/Extras.swift:3 Club.init"]);
    expect(targets(summary, "Table.labelled", "Kit")).toEqual(["Screens/Extras.swift:6 Kit.init"]);
    expect(targets(summary, "Table.raw", "Bay")).toEqual(["Model/Club.swift:8 Bay"]);
  });
  it("decides nothing between two declarations, and links no library type the project only extends", () => {
    expect(targets(summary, "Table.whistle", "Referee")).toEqual([]);
    expect(targets(summary, "Table.paint", "Color")).toEqual([]);
    expect(targets(summary, "Table.write", "Font")).toEqual([]);
  });
});

describe("an `extension` of a library's type beside a type another file keeps to itself", () => {
  it("adds nothing to it, and no other file builds it", async () => {
    const { summary, done } = await scan({
      "Rows/Row.swift": `private struct Label { let title: String }
fileprivate class Badge { init(title: String) {} }
private struct Crest { let title: String }
struct Row { func own() { let l = Label(title: "x") } }
`,
      "Styles/Label+Bold.swift": "extension Label { func bold() {} }\nextension Badge { func bold() {} }\n",
      "Screens/Screen.swift": `struct Screen {
    func sign() { let l = Label(title: "Kick") }
    func pin() { let b = Badge(title: "Kick") }
    func wear() { let c = Crest(title: "Kick") }
}
`,
    });
    expect(["sign", "pin", "wear"].flatMap((m) => summary.symbolLinks.filter((l) => l.sourceSymbol === `Screen.${m}`))).toEqual([]);
    expect(targets(summary, "Row.own", "Label")).toEqual(["Rows/Row.swift:1 Label"]);
    await done();
  });
});

describe("an `extension` of a library's type beside a namesake of another app", () => {
  it("adds nothing to that app's type: the call stays the library's", async () => {
    const manifest = (name: string): string => `import PackageDescription\nlet package = Package(name: "${name}", targets: [])\n`;
    const { summary, done } = await scan({
      "Home/Package.swift": manifest("Home"),
      "Home/Styles/Button+Bold.swift": "extension Button { func bold() {} }\n",
      "Home/Views/Screen.swift": 'import SwiftUI\nstruct Screen {\n    func body() { let b = Button("Kick") }\n}\n',
      "Away/Package.swift": manifest("Away"),
      "Away/Model/Button.swift": "struct Button { init(_ title: String) {} }\n",
    });
    expect(targets(summary, "Screen.body", "Button")).toEqual([]);
    await done();
  });
});

describe("types of Objective-C and Swift parts", () => {
  let summary: ProjectAnalysis;
  let done: () => Promise<void>;
  beforeAll(async () => {
    ({ summary, done } = await scan({
      "App/ClubService.h": `@interface ClubService : NSObject
- (instancetype)initWithLeague:(NSString *)league;
@end
`,
      "App/ClubService.m": `#import "ClubService.h"
@implementation ClubService
- (instancetype)initWithLeague:(NSString *)league {
    return [super init];
}
@end
`,
      "App/ClubService+Transfers.swift": `extension ClubService {
    func transfers() -> [String] { [] }
}
`,
      "App/UILabel+Badge.h": `@interface UILabel (Badge)
- (void)showBadge;
@end
`,
      "App/UILabel+Badge.m": `#import "UILabel+Badge.h"
@implementation UILabel (Badge)
- (void)showBadge {}
@end
`,
      "App/Screen.swift": `struct Screen {
    func load() {
        let service = ClubService(league: "north")
        let label = UILabel()
    }
}
`,
      "App/Panel.m": `#import "UILabel+Badge.h"
@implementation Panel
- (void)build {
    UILabel *label = [UILabel new];
}
@end
`,
    }));
  });
  afterAll(async () => done());

  it("a class Objective-C declares and Swift extends: the file implementing it", () => {
    expect(targets(summary, "Screen.load", "ClubService")).toEqual(["App/ClubService.m:2 ClubService"]);
  });
  it("a category of a library's class builds nothing", () => {
    expect(summary.symbolLinks.filter((l) => l.targetSymbol === "UILabel")).toEqual([]);
  });
});

describe("a library's class a Swift extension and an Objective-C category add to", () => {
  it("has the members of both: the category is no declaration of the class (real-repo gap)", async () => {
    const { summary, done } = await scan({
      "Kit.swift": `extension NSArray {
    func lineup() -> NSArray { self }
    func sort(_ value: Any) {
        if let squad = value as? NSArray {
            squad.lineup()
        }
    }
}
`,
      "NSArray+Bench.m": `#import "NSArray+Bench.h"
@implementation NSArray (Bench)
- (NSArray *)bench { return self; }
@end
`,
      "Match.m": `#import "NSArray+Bench.h"
@implementation Match
- (void)start:(NSArray *)players {
    [players bench];
}
@end
`,
    });
    expect(targets(summary, "NSArray.sort", "squad.lineup")).toEqual(["Kit.swift:2 NSArray.lineup"]);
    expect(targets(summary, "Match.start", "players.bench")).toEqual(["NSArray+Bench.m:3 NSArray.bench"]);
    await done();
  });
});

describe("an Objective-C category whose parentheses stand on the next line", () => {
  it("is a part, a class with its members' block there is none (real-repo FP)", () => {
    const parts = (text: string): unknown[] => extractWithRegex(text, "App/Kit.h", "objc").classes.map((c) => [c.name, !!(c.extension || c.addsMethods)]);
    expect(parts("@interface NSArray <__covariant Player>\n(Lineup)\n- (void)kick;\n@end\n")).toEqual(parts("@interface NSArray <__covariant Player> (Lineup)\n- (void)kick;\n@end\n"));
    expect(parts("@interface Club : NSObject\n- (void)kick;\n@end\n")).toEqual([["Club", false]]);
  });
});

describe("an initializer several extensions of a library's type add (real-repo regression)", () => {
  it("is the caller's file's, else its module's, else the one a guess names", async () => {
    const { summary, done } = await scan({
      "Kit/Sources/Kit/Theme.swift": `extension Color {
    init(hex: UInt) { self.init(white: 0) }
    static let grass = Color(hex: 0x00ff00)
}
`,
      "Kit/Sources/Kit/Badge.swift": `struct Badge {
    func tint() -> Color { Color(hex: 0xff0000) }
}
`,
      "Kit/Sources/Kit/Fonts.swift": "extension Font {\n    init(crest: String) { self.init() }\n}\n",
      "Kit/Sources/Kit/Sizes.swift": "extension Font {\n    init(crest: Int) { self.init() }\n}\n",
      "Kit/Sources/Kit/Bench.swift": "extension Font {\n    var bold: Font { self }\n}\nstruct Bench {\n    func paint() -> Font { Font(crest: 4) }\n}\n",
      "Apps/Stadium/Theme.swift": `extension Color {
    init(hex: String) { self.init(white: 1) }
    func seat() -> Color { Color(hex: "fff") }
}
`,
    });
    expect(targets(summary, "Badge.tint", "Color")).toEqual(["Kit/Sources/Kit/Theme.swift:2 Color.init"]);
    // Two of one module, told apart by the argument's type alone: one of them, never as certain, nor the caller's file's bare part.
    expect(targets(summary, "Bench.paint", "Font")).toEqual(["Kit/Sources/Kit/Fonts.swift:2 Font.init"]);
    expect(summary.symbolLinks.filter((l) => l.sourceSymbol === "Bench.paint" && l.callName === "Font").map((l) => l.confidence)).toEqual(["AMBIGUOUS"]);
    expect(targets(summary, "Color.seat", "Color")).toEqual(["Apps/Stadium/Theme.swift:2 Color.init"]);
    await done();
  });
});

describe("a type written in a documentation block", () => {
  it("is no class, and nests nothing under it (real-repo FP)", () => {
    const a = extractWithRegex(`/**
 Table is a view model:

     struct WarningRow: LeagueTableLine {
         let title: String
     }
 */
public struct Table {
    public init(rows: [Row]) {}
}
`, "App/Table.swift", "swift");
    expect(a.classes.map((c) => c.name)).toEqual(["Table"]);
  });
  it("is kept where a string or a regex literal only looks like a comment's start, or after the block's end on a line", () => {
    const names = (text: string): string[] => extractWithRegex(text, "App/Kit.swift", "swift").classes.map((c) => c.name.split("::").pop()!);
    const tail = "struct Kit { let shirt: String }\nstruct Car {\n    let wheels: Int\n}\n";
    expect(names(`let label = "a \\(crest("/*")) b"\n${tail}`)).toEqual(["Kit", "Car"]);
    expect(names(`let mark = #/ /* /#\n${tail}`)).toEqual(["Kit", "Car"]);
    expect(names("/* struct Old {\n } */ struct Club { let name: String }\n")).toEqual(["Club"]);
  });
});
