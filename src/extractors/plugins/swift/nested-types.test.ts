import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { ProjectAnalysis } from "../../../types/analysis.js";
import { scanFiles as scan } from "../../../core/scan-testkit.js";

const targets = (summary: ProjectAnalysis, from: string, callName: string): string[] =>
  summary.symbolLinks.filter((l) => (l.sourceSymbol === from || l.sourceSymbol.endsWith(`.${from}`)) && l.callName === callName).map((l) => `${l.targetFile}:${l.targetSymbol}:${l.strategy}`);

describe("Swift nested types are named by their path", () => {
  let summary: ProjectAnalysis;
  let done: () => Promise<void>;
  beforeAll(async () => {
    ({ summary, done } = await scan({
      "Sources/League.swift": `struct League {
    class Table {
        func rank() {}
    }
    func build() { let t = Table(); t.rank() }
}
`,
      "Sources/Cup.swift": `struct Cup {
    class Table {
        func rank() {}
        func seed() {}
    }
}
`,
      "Sources/Use.swift": `class Coach {
    func run() {
        let t = League.Table()
        t.rank()
        let u: Cup.Table = Cup.Table()
        u.seed()
        var w: League.Table? = nil
        w?.rank()
    }
}
`,
    }));
  });
  afterAll(async () => done());

  it("keeps two nested types of one leaf name apart", () => {
    expect(targets(summary, "Coach.run", "t.rank")).toEqual(["Sources/League.swift:League.Table.rank:injection"]);
    expect(targets(summary, "Coach.run", "u.seed")).toEqual(["Sources/Cup.swift:Cup.Table.seed:injection"]);
    expect(targets(summary, "Coach.run", "w.rank")).toEqual(["Sources/League.swift:League.Table.rank:injection"]);
  });
  it("resolves a construction through the path, and a bare name inside the nesting type", () => {
    expect(targets(summary, "Coach.run", "League.Table")).toEqual(["Sources/League.swift:League.Table:constructor"]);
    expect(targets(summary, "Coach.run", "Cup.Table")).toEqual(["Sources/Cup.swift:Cup.Table:constructor"]);
    expect(targets(summary, "League.build", "t.rank")).toEqual(["Sources/League.swift:League.Table.rank:injection"]);
  });
});

describe("Swift types nested in the caller's own class", () => {
  let summary: ProjectAnalysis;
  let done: () => Promise<void>;
  beforeAll(async () => {
    ({ summary, done } = await scan({
      "Sources/MatchScreen.swift": `class MatchScreen {
    let header: Header
    func show() {
        Sizes.margin(1)
        Sizes.Badge.width(2)
        Sizes.Badge.shadow(3)
        Sizes.Badge.tint(4)
        Sizes.Badge(side: 5)
        header.open()
        header.badge.pin()
    }
    enum Sizes {
        static func margin(_ step: Int) {}
        struct Badge {
            init(side: Int) {}
            static func width(_ step: Int) {}
        }
    }
}
extension MatchScreen {
    class Header {
        let badge: Badge
        func open() {}
    }
}
class Badge {
    func pin() {}
    static func shadow(_ step: Int) {}
}
`,
      "Sources/MatchSizes.swift": `extension MatchScreen.Sizes.Badge {
    static func tint(_ step: Int) {}
}
`,
      "Sources/ClubScreen.swift": `class ClubScreen {
    enum Sizes {
        static func margin(_ step: Int) {}
        enum Badge {
            static func width(_ step: Int) {}
            static func shadow(_ step: Int) {}
        }
    }
    class Header {
        func open() {}
    }
}
`,
      "Sources/Coach.swift": `class Coach {
    func run() {
        Sizes.margin(1)
        Sizes.Badge.width(2)
    }
}
`,
    }));
  });
  afterAll(async () => done());

  it("are the head of a static call before any namesake", () => {
    expect(targets(summary, "MatchScreen.show", "Sizes.margin")).toEqual(["Sources/MatchScreen.swift:MatchScreen.Sizes.margin:class-name"]);
    expect(targets(summary, "MatchScreen.show", "Sizes.Badge.width")).toEqual(["Sources/MatchScreen.swift:MatchScreen.Sizes.Badge.width:class-name"]);
    expect(targets(summary, "MatchScreen.show", "Sizes.Badge.tint")).toEqual(["Sources/MatchSizes.swift:MatchScreen.Sizes.Badge.tint:class-name"]);
    expect(targets(summary, "MatchScreen.show", "Sizes.Badge")).toEqual(["Sources/MatchScreen.swift:MatchScreen.Sizes.Badge.init:constructor"]);
  });
  it("leave a member the nested type lacks, and a caller outside the class, without a namesake's", () => {
    expect(targets(summary, "MatchScreen.show", "Sizes.Badge.shadow")).toEqual([]);
    expect(targets(summary, "Coach.run", "Sizes.margin")).toEqual([]);
    expect(targets(summary, "Coach.run", "Sizes.Badge.width")).toEqual([]);
  });
  it("are the type of a property that names them bare", () => {
    expect(targets(summary, "MatchScreen.show", "header.open")).toEqual(["Sources/MatchScreen.swift:MatchScreen.Header.open:injection"]);
    expect(targets(summary, "MatchScreen.show", "header.badge.pin")).toEqual(["Sources/MatchScreen.swift:Badge.pin:injection"]);
  });
});

describe("Swift bare constructions of a type the caller's class nests", () => {
  let summary: ProjectAnalysis;
  let done: () => Promise<void>;
  beforeAll(async () => {
    ({ summary, done } = await scan({
      "Sources/MatchScreen.swift": `class Header {
    init() {}
    func own() {}
}
class Badge {
    init() {}
}
class MatchScreen {
    class Header {
        init() {}
        func own() {}
    }
    struct Badge {
        let side: Int
    }
    private class Whistle {
        init() {}
    }
    func show() {
        let made = Header()
        made.own()
        Badge(side: 1)
        Badge.init(side: 2)
    }
    func swap(Header: () -> Void) {
        Header()
    }
    func fill<Badge: Drawable>(_ kind: Badge.Type) {
        _ = Badge()
    }
    class Row {
        func fill() {
            _ = Header()
        }
    }
}
extension MatchScreen.Row {
    func refill() {
        _ = Header()
    }
}
class Coach {
    func plan() {
        _ = Header()
    }
}
func kickoff() {
    _ = Header()
}
`,
      "Sources/CupScreen.swift": `class CupScreen: MatchScreen {
    func open() {
        let made = Header()
        made.own()
        _ = Whistle()
    }
}
extension CupScreen {
    func reopen() {
        _ = Header()
    }
}
class Whistle {
    init() {}
}
private typealias Slot = LeagueScreen.Slot
extension LeagueScreen {
    struct Slot {
        init(title: String) {}
    }
    enum Rank {
        case first
        init() { self = .first }
    }
    func sort() {
        _ = Rank(place: 1)
        _ = Rank()
    }
}
extension LeagueScreen.Slot {
    static func home() -> Slot {
        Slot(title: "home")
    }
}
extension LeagueScreen.Rank {
    init?(place: Int) { self = .first }
}
class LeagueScreen {
    func draw() {
        class Header {
            init() {}
        }
        _ = Header()
    }
}
`,
      "Sources/Steward.swift": `private struct Slot {}
class Steward {}
`,
    }));
  });
  afterAll(async () => done());
  const links = (from: string, callName: string): string[] =>
    summary.symbolLinks.filter((l) => l.sourceSymbol === from && l.callName === callName).map((l) => `${l.targetFile}:${l.targetLine}:${l.targetSymbol}:${l.confidence}`);
  const NESTED = "Sources/MatchScreen.swift:10:MatchScreen.Header.init:INFERRED";

  it("reach the nested type before a top-level namesake", () => {
    expect(links("MatchScreen.show", "Header")).toEqual([NESTED]);
    expect(links("MatchScreen.show", "made.own")[0]).toContain(":11:MatchScreen.Header.own:");
    expect(links("MatchScreen.Row.fill", "Header")).toEqual([NESTED]);
  });
  it("reach a nested type without an initializer at its declaration, `.init` too", () => {
    expect(links("MatchScreen.show", "Badge")).toEqual(["Sources/MatchScreen.swift:13:MatchScreen.Badge:INFERRED"]);
    expect(links("MatchScreen.show", "Badge.init")).toEqual(["Sources/MatchScreen.swift:13:MatchScreen.Badge:INFERRED"]);
  });
  it("reach the type a superclass nests, unless it is private to another file", () => {
    expect(links("CupScreen.open", "Header")).toEqual([NESTED]);
    expect(links("CupScreen.open", "made.own")[0]).toContain(":11:MatchScreen.Header.own:");
    expect(links("CupScreen.reopen", "Header")).toEqual([NESTED]);
    expect(links("CupScreen.open", "Whistle")[0]).toContain("Sources/CupScreen.swift:13:Whistle:");
  });
  it("reach the initializer an extension of the nested type adds where the call fits it", () => {
    const ranks = summary.symbolLinks.filter((l) => l.sourceSymbol === "LeagueScreen.sort" && l.callName === "Rank");
    expect(ranks.map((l) => l.targetLine).sort()).toEqual([23, 36]);
    expect(links("LeagueScreen.Slot.home", "Slot")).toEqual(["Sources/CupScreen.swift:19:LeagueScreen.Slot.init:INFERRED"]);
  });
  it("reach the type the function itself declares, and none for a parameter of the name", () => {
    expect(links("LeagueScreen.draw", "Header")[0]).toContain("Sources/CupScreen.swift:41:LeagueScreen.Header.init:EXTRACTED");
    expect(links("MatchScreen.swap", "Header").filter((l) => l.includes("MatchScreen.Header"))).toEqual([]);
    expect(links("MatchScreen.fill", "Badge").filter((l) => l.includes("MatchScreen.Badge"))).toEqual([]);
  });
  it("keep the top-level type outside the class, and in an extension of the nested type alone", () => {
    for (const from of ["Coach.plan", "kickoff", "MatchScreen.Row.refill"])
      expect(links(from, "Header").map((l) => l.split(":").slice(0, 3).join(":"))).toEqual(["Sources/MatchScreen.swift:1:Header"]);
  });
});

describe("Swift names nearer to a bare construction than the type a class nests", () => {
  let summary: ProjectAnalysis;
  let done: () => Promise<void>;
  beforeAll(async () => {
    ({ summary, done } = await scan({
      "Sources/League.swift": `class Panel {
    init() {}
}
class League {
    class Medal {
        init() {}
    }
    class Badge {
        init() {}
    }
    struct Row {
        init() {}
    }
    func count() {
        func Badge() -> Int {
            return 1
        }
        _ = Badge()
    }
    func award() {
        _ = Badge()
    }
    struct Table {
        func Row() -> Int {
            return 1
        }
        func body() {
            _ = Row()
        }
    }
    class Final: Ceremony {
        func close() {
            _ = Row()
        }
    }
    class Cup {
        typealias Medal = Panel
        func hand() {
            _ = Medal()
        }
    }
    func own() {
        _ = Row()
        _ = Medal()
    }
}
class Ceremony {
    func Row() -> Int {
        return 1
    }
}
`,
      "Sources/Cups.swift": `class CupLeague: League {
    typealias Medal = Panel
    func hand() {
        _ = Medal()
    }
}
class YouthCupLeague: CupLeague {
    func youth() {
        _ = Medal()
    }
}
class FriendlyLeague: League {
    typealias Medal = Int
    func friendly() {
        _ = Medal()
    }
}
class PlainLeague: League {
    func plain() {
        _ = Medal()
    }
}
`,
    }));
  });
  afterAll(async () => done());
  const reached = (from: string, callName: string): string[] =>
    summary.symbolLinks.filter((l) => l.sourceSymbol === from && l.callName === callName).map((l) => l.targetSymbol);

  it("are a function the caller declares and a method of a class nearer than the type", () => {
    expect(reached("League.count", "Badge")).not.toContain("League.Badge.init");
    expect(reached("League.Table.body", "Row")).toEqual(["League.Table.Row"]);
    expect(reached("League.Final.close", "Row")).toEqual(["Ceremony.Row"]);
    expect(reached("League.award", "Badge")).toEqual(["League.Badge.init"]);
    expect(reached("League.own", "Row")).toEqual(["League.Row.init"]);
  });
  it("are an alias of the caller's class and of its superclass", () => {
    for (const from of ["League.Cup.hand", "CupLeague.hand", "YouthCupLeague.youth"]) expect(reached(from, "Medal"), from).toEqual(["Panel.init"]);
    expect(reached("FriendlyLeague.friendly", "Medal")).not.toContain("League.Medal.init");
    for (const from of ["PlainLeague.plain", "League.own"]) expect(reached(from, "Medal"), from).toEqual(["League.Medal.init"]);
  });
});

describe("Swift types nested in the caller's own class, declared in another package", () => {
  it("keep a member this package's own extension does not hold", async () => {
    const { summary, done } = await scan({
      "Modules/Package.swift": `// swift-tools-version:5.9\nimport PackageDescription\nlet package = Package(name: "LeagueKit", targets: [.target(name: "LeagueKit")])\n`,
      "Modules/Sources/LeagueKit/League.swift": `public class League {
    public enum Table {
        case home
        public static func draw() {}
    }
}
`,
      "App/Package.swift": `// swift-tools-version:5.9\nimport PackageDescription\nlet package = Package(name: "App", dependencies: [.package(path: "../Modules")], targets: [.target(name: "App", dependencies: ["LeagueKit"])])\n`,
      "App/Sources/App/LeagueApp.swift": `import LeagueKit
extension League.Table {
    static func appRows(_ n: Int) {}
}
extension League {
    func show() {
        Table.appRows(1)
        Table.draw()
    }
}
`,
    });
    try {
      expect(targets(summary, "League.show", "Table.appRows")).toEqual(["App/Sources/App/LeagueApp.swift:League.Table.appRows:class-name"]);
      expect(targets(summary, "League.show", "Table.draw")).toEqual(["Modules/Sources/LeagueKit/League.swift:League.Table.draw:class-name"]);
    } finally {
      await done();
    }
  });
});

describe("a Swift class its own file extends", () => {
  it("keeps the member another package's extension adds to it", async () => {
    const { summary, done } = await scan({
      "Modules/Package.swift": `// swift-tools-version:5.9\nimport PackageDescription\nlet package = Package(name: "WhistleKit", targets: [.target(name: "WhistleKit")])\n`,
      "Modules/Sources/WhistleKit/Whistle.swift": `open class Whistle {
    public init() {}
}
private extension Whistle {
    func tune() {}
}
`,
      "App/Whistle+Match.swift": `import WhistleKit
extension Whistle {
    func blowKickoff() {}
}
`,
      "App/Referee.swift": `import WhistleKit
class Referee {
    let whistle = Whistle()
    func start() { whistle.blowKickoff() }
}
`,
    });
    try {
      expect(targets(summary, "Referee.start", "whistle.blowKickoff")).toEqual(["App/Whistle+Match.swift:Whistle.blowKickoff:injection"]);
    } finally {
      await done();
    }
  });
  it("keeps the properties it declares and those its base hands down", async () => {
    const { summary, done } = await scan({
      "Sources/MatchRemote.swift": `class RemoteBase {
    var leagueApi: LeagueApi
}
class MatchRemote: RemoteBase {
    var clubApi: ClubApi
}
extension MatchRemote {
    var cupApi: CupApi { CupApi() }
}
extension MatchRemote {
    func fetch() {}
}
`,
      "Sources/Apis.swift": `class LeagueApi { func cancel() {} }
class ClubApi { func cancel() {} }
class CupApi { func cancel() {} }
`,
      "Sources/MatchStore.swift": `class MatchStore {
    var remote: MatchRemote?
    func stop() {
        remote?.leagueApi.cancel()
        remote?.clubApi.cancel()
        remote?.cupApi.cancel()
    }
}
class CupRemote: MatchRemote {
    func stop() {
        clubApi.cancel()
        cupApi.cancel()
        leagueApi.cancel()
    }
}
`,
    });
    try {
      for (const from of ["MatchStore.stop", "CupRemote.stop"]) {
        const head = from === "MatchStore.stop" ? "remote." : "";
        expect(targets(summary, from, `${head}leagueApi.cancel`)).toEqual(["Sources/Apis.swift:LeagueApi.cancel:injection"]);
        expect(targets(summary, from, `${head}clubApi.cancel`)).toEqual(["Sources/Apis.swift:ClubApi.cancel:injection"]);
        expect(targets(summary, from, `${head}cupApi.cancel`)).toEqual(["Sources/Apis.swift:CupApi.cancel:injection"]);
      }
    } finally {
      await done();
    }
  });
});

describe("Swift loops over class members and call results", () => {
  let summary: ProjectAnalysis;
  let done: () => Promise<void>;
  beforeAll(async () => {
    ({ summary, done } = await scan({
      "Sources/Squad.swift": `class Squad {
    var players: [Player] = []
    func list() -> [Player] { return players }
}
class Player { func train() {} }
class Decoy { func train() {} }
`,
      "Sources/Coach.swift": `class Coach {
    var squad = Squad()
    var roster: [Player] = []
    func memberLoop() { for p in self.roster { p.train() } }
    func bareLoop() { for p in roster { p.train() } }
    func callLoop() { for q in squad.list() { q.train() } }
    func shadowed(roster: [Decoy]) { for d in roster { d.train() } }
}
class Garage { var car: Car = Car(); var n = 1; func open() { car.start() }; func close() { car.start() } }
class Car { func start() {} }
class Gate { func start() {} }
`,
    }));
  });
  afterAll(async () => done());

  it("types a loop variable over a property or a call's declared collection", () => {
    expect(targets(summary, "Coach.memberLoop", "p.train")).toEqual(["Sources/Squad.swift:Player.train:injection"]);
    expect(targets(summary, "Coach.bareLoop", "p.train")).toEqual(["Sources/Squad.swift:Player.train:injection"]);
    expect(targets(summary, "Coach.callLoop", "q.train")).toEqual(["Sources/Squad.swift:Player.train:injection"]);
  });
  it("lets a parameter of the property's name shadow it", () => {
    expect(targets(summary, "Coach.shadowed", "d.train")).toEqual(["Sources/Squad.swift:Decoy.train:injection"]);
  });
  it("keeps the properties of a class written on one line", () => {
    expect(targets(summary, "Garage.open", "car.start")).toEqual(["Sources/Coach.swift:Car.start:injection"]);
    expect(targets(summary, "Garage.close", "car.start")).toEqual(["Sources/Coach.swift:Car.start:injection"]);
  });
});

describe("Swift accessors on the regex front end", () => {
  let summary: ProjectAnalysis;
  let done: () => Promise<void>;
  beforeAll(async () => {
    const before = process.env.CLARIFYDOC_FEATURES;
    process.env.CLARIFYDOC_FEATURES = "no-tree-sitter:swift";
    try {
      ({ summary, done } = await scan({
        "Sources/Garage.swift": `class Car { func start() {} }
class Gate { func start() {} }
class Garage {
    var car: Car = Car()
    var ready: Bool {
        car.start()
        return true
    }
    var level: Int = 0 {
        didSet { car.start() }
    }
    var open: Bool { get }
}
`,
      }));
    } finally {
      if (before === undefined) delete process.env.CLARIFYDOC_FEATURES;
      else process.env.CLARIFYDOC_FEATURES = before;
    }
  });
  afterAll(async () => done());

  it("makes a computed or observed property a function of its own, but not a protocol requirement", () => {
    expect(targets(summary, "Garage.ready", "car.start")).toEqual(["Sources/Garage.swift:Car.start:injection"]);
    expect(targets(summary, "Garage.level", "car.start")).toEqual(["Sources/Garage.swift:Car.start:injection"]);
    const garage = summary.symbolLinks.filter((l) => l.sourceSymbol === "Garage.open");
    expect(garage).toEqual([]);
  });
});

describe("Objective-C construction", () => {
  let summary: ProjectAnalysis;
  let done: () => Promise<void>;
  beforeAll(async () => {
    ({ summary, done } = await scan({
      "Player.h": "@interface Player : NSObject\n- (void)train;\n@end\n@interface Coach : NSObject\n- (void)run;\n@end\n",
      "Player.m": `#import "Player.h"
@implementation Player
- (void)train {}
@end
@implementation Coach
- (void)run {
    Player *p = [[Player alloc] init];
    [p train];
    Player *q = [Player new];
    NSObject *o = [[NSObject alloc] init];
}
@end
`,
    }));
  });
  afterAll(async () => done());

  it("links init and new on a class declaring no init to the class, and leaves no alloc row", () => {
    expect(targets(summary, "Coach.run", "Player.init")).toEqual(["Player.m:Player:constructor"]);
    expect(targets(summary, "Coach.run", "Player.new")).toEqual(["Player.m:Player:constructor"]);
    expect(targets(summary, "Coach.run", "p.train")).toEqual(["Player.m:Player.train:injection"]);
    const calls = summary.symbolLinks.filter((l) => l.sourceSymbol === "Coach.run" && l.callName.endsWith(".alloc"));
    expect(calls).toEqual([]);
  });
});
