/**
 * Which of a type's Swift overloads a call means past its labels: what its arguments are, its trailing closures one by
 * one, the side (type or instance) a member stands on, and a definition that takes nothing.
 */
import { describe, it, expect } from "vitest";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { analyzeFile } from "../../../core/file-analyzer.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import type { FileAnalysis } from "../../../types/analysis.js";

async function analyze(files: Record<string, string>): Promise<FileAnalysis[]> {
  const root = await mkdtemp(join(tmpdir(), "swift-picks-"));
  const out = await mkdtemp(join(tmpdir(), "swift-picks-out-"));
  const done: FileAnalysis[] = [];
  for (const [rel, src] of Object.entries(files)) {
    await mkdir(dirname(join(root, rel)), { recursive: true });
    await writeFile(join(root, rel), src);
    const result = await analyzeFile({
      file: { absolutePath: join(root, rel), relativePath: rel, language: "swift" as never },
      frameworkIds: [], projectId: "root", outputOpts: { outputDir: out, pretty: false }, verbose: false, projectRoot: root, tsconfigAliases: new Map(),
    } as never);
    done.push(result!.analysis);
  }
  return done;
}

/** The links of the calls `from` writes: `Type.member@line CONFIDENCE`, with `/n` for a tie of n. */
const picks = (a: FileAnalysis[], callName: string, from: string): string[] =>
  buildSymbolLinks(a).filter((l) => l.callName === callName && l.sourceSymbol.replace(/\(.*/, "") === from).map((l) => `${l.targetSymbol}@${l.targetLine} ${l.confidence}${l.overloadsFit ? `/${l.overloadsFit}` : ""}`);

describe("Swift overloads that differ in their parameters' types alone", () => {
  const GARAGE = `final class Car {}

final class Garage {
    func find(plate: Int) {}
    func find(plate: String) {}
    func find(plate: Car) {}
    func find(plate: [Car]) {}
}
`;
  const garage = (body: string) => analyze({ "Garage.swift": GARAGE, "Mechanic.swift": `final class Mechanic {
    let spare: Car
    func run(_ garage: Garage, _ car: Car, _ name: String, _ bay: Int, _ any: Any) {
        ${body}
    }
}
` });

  it.each([
    ["a number", "garage.find(plate: 4)", 4],
    ["a negative number", "garage.find(plate: -4)", 4],
    ["a string", 'garage.find(plate: "a")', 5],
    ["a parameter", "garage.find(plate: car)", 6],
    ["an unwrapped parameter", "garage.find(plate: bay)", 4],
    ["a field", "garage.find(plate: spare)", 6],
    ["a typed local", "let other: String = title()\n        garage.find(plate: other)", 5],
    ["a construction", "garage.find(plate: Car())", 6],
    ["a conversion", "garage.find(plate: String(bay))", 5],
    ["a cast", "garage.find(plate: any as! Car)", 6],
    ["a value and a number", "garage.find(plate: 2 * bay)", 4],
  ])("takes the one of the argument's kind: %s", async (_what, body, line) => {
    expect(picks(await garage(body), "garage.find", "Mechanic.run")).toEqual([`Garage.find@${line} INFERRED`]);
  });

  it("ties where a nearer name hides the typed one, and where nothing types the argument", async () => {
    const tie = (l: string[]) => l.map((x) => x.replace(/^.* /, ""));
    expect(tie(picks(await garage("if let car = pick() { garage.find(plate: car) }"), "garage.find", "Mechanic.run"))).toEqual(["AMBIGUOUS/4"]);
    expect(tie(picks(await garage("garage.find(plate: bay - seat)"), "garage.find", "Mechanic.run"))).toEqual(["AMBIGUOUS/4"]);
    expect(tie(picks(await garage("if let bay = pick() { garage.find(plate: bay - 1) }"), "garage.find", "Mechanic.run"))).toEqual(["AMBIGUOUS/4"]);
    expect(tie(picks(await garage("garage.find(plate: any.plate)"), "garage.find", "Mechanic.run"))).toEqual(["AMBIGUOUS/4"]);
  });

  it("a library type the project only extends is the library's: a number may be written for it", async () => {
    const files = { "Paint.swift": `extension UIColor {
    convenience init(_ shade: Int, alpha: CGFloat) {
        self.init(red: 0, green: 0, blue: 0, alpha: alpha)
    }
    convenience init(_ shade: Int) {
        self.init(shade, alpha: 1)
    }
    convenience init(_ name: String, alpha: CGFloat = 1.0) {
        self.init(white: 0, alpha: alpha)
    }
}
`, "Half.swift": `extension CGFloat {
    var half: CGFloat { self / 2 }
}
` };
    expect(picks(await analyze(files), "self.init", "UIColor.init")).toEqual(["UIColor.init@2 EXTRACTED"]);
  });

  it("a class written as a literal, and a protocol a value's type conforms to, take the value", async () => {
    const a = await analyze({ "Badge.swift": `protocol Printable {}
extension String: Printable {}
struct Crest: ExpressibleByStringLiteral {
    init(stringLiteral value: String) {}
}
final class Kit {}
final class Printer {
    func press(_ badge: Printable) {}
    func press(_ badge: Kit) {}
    func stamp(_ crest: Crest) {}
    func stamp(_ kit: Kit) {}
}
final class Shop {
    func run(_ printer: Printer) {
        printer.press("a")
        printer.stamp("b")
    }
}
` });
    expect(picks(a, "printer.press", "Shop.run")).toEqual(["Printer.press@8 INFERRED"]);
    expect(picks(a, "printer.stamp", "Shop.run")).toEqual(["Printer.stamp@10 INFERRED"]);
  });

  it("a type name the project declares no class of is known by its spelling", async () => {
    const a = await analyze({ "ClubStore.swift": `import Foundation
open class ClubStore: NSObject {
    public typealias QueuedBlock = (_ id: NSNumber) -> Void
    public typealias DoneBlock = (_ object: AnyObject, _ response: HTTPURLResponse?) -> Void
    open func post(_ path: String, fields: [String: AnyObject]?, queued: QueuedBlock? = nil, done: @escaping DoneBlock) {}
}
extension ClubStore: ClubStoring {
    public func post(_ path: String, fields: [String: NSObject]?, queued: ((NSNumber) -> Void)?, done: @escaping (Any, HTTPURLResponse?) -> Void) {
        post(path, fields: fields, queued: queued, done: done as DoneBlock)
    }
}
` });
    expect(picks(a, "post", "ClubStore.post")).toEqual(["ClubStore.post@5 EXTRACTED"]);
  });

  it.each([
    ["at the top", "struct Tag { var colour: Int }\n"],
    ["in another type", "struct Shirt {\n    struct Tag { var colour: Int }\n}\n"],
  ])("a path to an alias inside a type is no class of the alias's name %s", async (_where, tag) => {
    const a = await analyze({ "Ticket.swift": `struct Ticket {
    typealias Tag = String
    init(title: String, seat: Int = 0, tag: String? = nil) {}
}
extension Ticket {
    init(error: Error, title: String? = nil) { self.init(title: "a") }
}
`, "Tag.swift": tag, "Gate.swift": `final class Gate {
    func open() {
        let tag: Ticket.Tag = "north"
        let ticket = Ticket(title: "a", tag: tag)
        print(ticket)
    }
}
` });
    expect(picks(a, "Ticket", "Gate.open")).toEqual(["Ticket.init@3 INFERRED"]);
  });

  it("a local holds what the call after its construction gives, not the class constructed", async () => {
    const a = await analyze({ "Match.swift": `class Fixture: NSObject {}
class Match: Fixture {}
class MatchBuilder {
    func build() -> Match { Match() }
}
extension RemoteMatch: Hashable {}
struct Report {
    init(from match: Fixture) {}
    init(from match: RemoteMatch, extras: [Int] = []) {}
}
struct Desk {
    func write() {
        let match = MatchBuilder().build()
        let report = Report(from: match)
        print(report)
    }
}
` });
    expect(picks(a, "Report", "Desk.write")).toEqual(["Report.init@8 EXTRACTED"]);
  });
});

describe("Swift trailing closures and argument counts", () => {
  it("a second trailing closure fills the parameter of its label", async () => {
    const a = await analyze({ "Poster.swift": `struct Poster<Content: View> {
    init(url: URL?, size: Int = 1, content: @escaping (Phase) -> Content) {}
    init<I, P>(url: URL?, size: Int = 1, content: @escaping (Image) -> I, placeholder: @escaping () -> P) {}
}
struct Wall {
    func both() {
        Poster(url: nil) { image in image } placeholder: { Color.red }
    }
    func one() {
        Poster(url: nil) { phase in phase.image }
    }
}
` });
    expect(picks(a, "Poster", "Wall.both")).toEqual(["Poster.init@3 EXTRACTED"]);
    expect(picks(a, "Poster", "Wall.one")).toEqual(["Poster.init@2 EXTRACTED"]);
  });

  it("an unlabeled argument no parameter takes refuses the definition, a lone one that takes nothing included", async () => {
    const a = await analyze({ "Board.swift": `struct Board {
    init(label: () -> Text, note: () -> Text) {}
    init(_ title: String, crest: String) {}
}
struct Row {
    func padding() {}
    var shade: Color { .red }
}
class Season { func reload(_ hard: Bool) {} }
final class Cup: Season {
    func reload() {}
    func again() { self.reload(true) }
}
struct Page {
    func body(_ stack: Stack) {
        Board("a", crest: "b")
        stack.padding(16)
        stack.shade(2)
    }
}
` });
    expect(picks(a, "Board", "Page.body")).toEqual(["Board.init@3 EXTRACTED"]);
    expect(picks(a, "self.reload", "Cup.again")).toEqual(["Season.reload@9 INFERRED"]);
    expect(picks(a, "stack.padding", "Page.body")).toEqual([]);
    expect(picks(a, "stack.shade", "Page.body")).toEqual([]);
  });

  it("a call hands its arguments to the value of the type's own computed property", async () => {
    const a = await analyze({ "Toolbar.swift": `struct Toolbar {
    var body: some View {
        layout {
            Text("a")
        }
    }
    private var layout: AnyLayout {
        AnyLayout(HStackLayout())
    }
}
` });
    expect(picks(a, "layout", "Toolbar.body")).toEqual(["Toolbar.layout@7 EXTRACTED"]);
  });

  it("a call hands its arguments to the value of a computed property outside every type, and of one inside a function", async () => {
    const a = await analyze({ "Whistle.swift": `typealias Whistle = (Int) -> Void
var blow: Whistle { { _ in } }
struct Horn { func callAsFunction(_ n: Int) {} }
var horn: Horn { Horn() }
func rest() {}
func start() {
    blow(3)
    horn(3)
    rest(3)
}
final class Team {
    func warm() {
        var local: Whistle { { _ in } }
        local(3)
    }
}
`, "Far.swift": "func far() {\n    blow(4)\n}\n" });
    expect(picks(a, "blow", "start")).toEqual(["blow@2 EXTRACTED"]);
    expect(picks(a, "horn", "start")).toEqual(["horn@4 EXTRACTED"]);
    expect(picks(a, "rest", "start")).toEqual([]);
    expect(picks(a, "local", "Team.warm").map((l) => l.replace(/^.*@/, "@"))).toEqual(["@13 EXTRACTED"]);
    expect(picks(a, "blow", "far").map((l) => l.split(" ")[0])).toEqual(["blow@2"]);
  });

  it("a property and a method of one name: the call writing the method's label is the method's, the other the property's", async () => {
    const a = await analyze({ "Team.swift": `typealias Step = (Int) -> Void
final class Team {
    var plan: Step { { _ in } }
    func plan(for day: String) {}
    #if os(iOS)
    var tactic: Step { { _ in } }
    #else
    var tactic: Step { { n in print(n) } }
    #endif
    func third() { tactic(3) }
    func first() { plan(3) }
    func second() { plan(for: "x") }
}
` });
    expect(picks(a, "plan", "Team.first").map((l) => l.replace(/^.*@/, "@"))).toEqual(["@3 EXTRACTED"]);
    expect(picks(a, "tactic", "Team.third")).toHaveLength(1);
    expect(picks(a, "plan", "Team.second").map((l) => l.replace(/^.*@/, "@"))).toEqual(["@4 EXTRACTED"]);
  });

  it("reads a parameter list wrapped over many lines", async () => {
    const wide = Array.from({ length: 16 }, (_, i) => `        seat${i}: Int = 0`).join(",\n");
    const a = await analyze({ "Stand.swift": `struct Stand {
    init(
        name: String,
${wide}
    ) {}
}
`, "Ground.swift": `struct Ground {
    func build() {
        let s = Stand(name: "a", seat15: 3)
        print(s)
    }
}
` });
    expect(picks(a, "Stand", "Ground.build")).toEqual(["Stand.init@2 INFERRED"]);
  });

  it("labels no initializer of an extension takes build the type through its implicit one", async () => {
    const a = await analyze({ "Header.swift": `struct Header<Actions: View> {
    var title: String
    var actions: () -> Actions
}
extension Header where Actions == EmptyView {
    init(plain: String) {}
}
`, "Screen.swift": `struct Screen {
    func body() {
        Header(title: "a") { Button() }
    }
    func other() {
        Header(plain: "b")
    }
}
` });
    expect(picks(a, "Header", "Screen.body")).toEqual(["Header@1 INFERRED"]);
    expect(picks(a, "Header", "Screen.other")).toEqual(["Header.init@6 INFERRED"]);
  });

  it("an initializer inherited from a library's superclass builds the class, whose own is a convenience one", async () => {
    const a = await analyze({ "Avatar.swift": `class Avatar: UIImageView {
    convenience init() { self.init(frame: .zero) }
    func round() {}
}
final class Badge {
    init(name: String) {}
}
final class Flag: UIView {
    convenience init(shade: Int) { self.init(frame: .zero) }
}
`, "Row.swift": "final class Row {\n    func make(p: UIImage) {\n        let v = Avatar(image: p)\n        let b = Badge(image: p)\n        let f = Flag()\n    }\n}\n" });
    expect(picks(a, "Avatar", "Row.make").map((l) => l.split(" ")[0])).toEqual(["Avatar@1"]);
    expect(picks(a, "Flag", "Row.make").map((l) => l.split(" ")[0])).toEqual(["Flag@8"]);
    expect(picks(a, "Badge", "Row.make")).toEqual([]);
    expect(picks(a, "self.init", "Avatar.init")).toEqual([]);
  });

  it("a class whose extension in the file adds a conformance still climbs to the first protocol's method", async () => {
    const a = await analyze({ "BarConfiguring.swift": `public protocol BarConfiguring {}
public extension BarConfiguring {
    func configureBar(title: String, close: Bool) {}
}
`, "ClubController.swift": `class ClubController: UIViewController, BarConfiguring {
    func load() { configureBar() }
    private func configureBar() {
        configureBar(title: "a", close: true)
    }
}
extension ClubController: MenuDelegate {
    func menu() {}
}
` });
    expect(picks(a, "configureBar", "ClubController.configureBar")).toEqual(["BarConfiguring.configureBar@3 INFERRED"]);
    expect(picks(a, "configureBar", "ClubController.load")).toEqual(["ClubController.configureBar@3 EXTRACTED"]);
  });
});

describe("Swift type members beside instance members of one name", () => {
  it("a call through the type reaches the static one, a call on a value the instance one", async () => {
    const a = await analyze({ "Shot.swift": `final class Shot {
    func path(for name: String) -> String {
        Shot.path(for: name)
    }
    static func path(for name: String) -> String { name }
    func run() -> String { path(for: "a") }
}
final class Fan {
    func look(_ shot: Shot) { print(shot.path(for: "b")) }
    func name() { print(Shot.path(for: "c")) }
    func fresh() { print(Shot().path(for: "d")) }
}
` });
    expect(picks(a, "Shot.path", "Shot.path")).toEqual(["Shot.path@5 EXTRACTED"]);
    expect(picks(a, "path", "Shot.run")).toEqual(["Shot.path@2 EXTRACTED"]);
    expect(picks(a, "shot.path", "Fan.look")).toEqual(["Shot.path@2 INFERRED"]);
    expect(picks(a, "Shot.path", "Fan.name").map((l) => l.split(" ")[0])).toEqual(["Shot.path@5"]);
    expect(picks(a, "Shot.path", "Fan.fresh").map((l) => l.split(" ")[0])).toEqual(["Shot.path@2"]);
  });

  it("a tie of static overloads beside an instance one rests where the type's own lookup does, on the last", async () => {
    const a = await analyze({ "Tint.swift": `final class Tint {
    func shade(from d: Data) -> Int? {
        guard let pixels = Self.shrink(d) else { return nil }
        return Self.shade(from: pixels)
    }
    static func shrink(_ d: Data) -> CGImage? { return nil }
    static func shade(from image: UIImage) -> Int? {
        guard let pixels = image.cgImage else { return nil }
        return shade(from: pixels)
    }
    static func shade(from pixels: CGImage) -> Int? { return 1 }
}
` });
    expect(picks(a, "Self.shade", "Tint.shade").map((l) => l.replace(/^.*@/, "@"))).toEqual(["@11 AMBIGUOUS/2"]);
    expect(picks(a, "shade", "Tint.shade").map((l) => l.replace(/^.*@/, "@"))).toEqual(["@11 AMBIGUOUS/2"]);
  });

  it("the `class` of a declaration written on one line is no modifier of its members", async () => {
    const [club] = await analyze({ "Club.swift": `class Club { func train() {}; static func rest() {} }
class Cup {
    class func open() {}
    public static override func draw() {}
    static private(set) var size: Int { 1 }
    func play() {}
}
` });
    expect(club!.classes.flatMap((c) => c.methods.map((m) => [m.name, m.classLevel ?? false]))).toEqual([["train", false], ["rest", true], ["open", true], ["draw", true], ["size", true], ["play", false]]);
  });

  it("a static twin leaves the member the one of its name in the project", async () => {
    const a = await analyze({ "Event.swift": `final class Event {
    static func tallyScore(_ event: Event) -> Int { event.tallyScore() }
    func tallyScore() -> Int { 1 }
}
`, "Feed.swift": `import League
final class Feed {
    func sum() { for event in rows() { print(event.tallyScore()) } }
}
` });
    expect(picks(a, "event.tallyScore", "Feed.sum")).toEqual(["Event.tallyScore@3 AMBIGUOUS"]);
  });

  it("a static function calls what a protocol's extension gives the type, and one declared inside it", async () => {
    const a = await analyze({ "Lift.swift": `protocol Lifting {}
extension Lifting {
    static func lift(_ n: Int) -> Int { n }
}
`, "Bay.swift": `struct Bay: Lifting {
    static func raise() -> Int { lift(1) }
    static func parse(_ rows: [String]) -> Int {
        func add(_ row: String) {}
        for row in rows { add(row) }
        return 0
    }
}
` });
    expect(picks(a, "lift", "Bay.raise")).toEqual(["Lifting.lift@3 INFERRED"]);
    expect(picks(a, "add", "Bay.parse")).toEqual(["Bay.add@4 EXTRACTED"]);
  });
});

describe("Swift overloads of one label told apart by the member an argument reads", () => {
  const GARAGE = `struct Bay {
    let plate: String
    let seats: Int64
}

final class Garage {
    func find(plate: Int) {}
    func find(plate: String) {}
    func find(plate: Int64) {}
}
`;
  const COMMENTED = "extension Garage {\n    struct Gate {\n        let number: Int  // the gate's own\n        let lamps: Int64 /* in all */\n        let name: String // = the club's\n    }\n}\n";
  const garage = (body: string, more = "") => analyze({ "Garage.swift": GARAGE + COMMENTED, "Mechanic.swift": `import Foundation

${more}final class Mechanic {
    let garage: Garage
    let spare: Bay
    func run(_ id: NSNumber, _ other: NSNumber?, _ bay: Bay?, _ name: NSString, _ gate: Garage.Gate) {
        ${body}
    }
}
` });

  it.each([
    ["the wide number of a boxed one", "garage.find(plate: id.int64Value)", 9],
    ["the plain number of a boxed one", "garage.find(plate: id.intValue)", 7],
    ["the text of a boxed number that may be nil", "garage.find(plate: other!.stringValue)", 8],
    ["a library string's length", "garage.find(plate: name.length)", 7],
    ["a field of the project's type", "garage.find(plate: bay!.plate)", 8],
    ["an unwrapped field", "garage.find(plate: bay!.seats)", 9],
    ["a field read through self", "garage.find(plate: self.spare.seats)", 9],
    ["a field with a comment after its type", "garage.find(plate: gate.number)", 7],
    ["a field with a comment block after its type", "garage.find(plate: gate.lamps)", 9],
    ["a field whose comment holds a sign", "garage.find(plate: gate.name)", 8],
  ])("takes the one of the member's type: %s", async (_what, body, line) => {
    expect(picks(await garage(body), "garage.find", "Mechanic.run")).toEqual([`Garage.find@${line} INFERRED`]);
  });

  it("keeps the library's member where the project extends the boxed type, and takes the project's own", async () => {
    const more = "extension NSNumber {\n    var badge: String { stringValue }\n}\n\n";
    expect(picks(await garage("garage.find(plate: id.int64Value)", more), "garage.find", "Mechanic.run")).toEqual(["Garage.find@9 INFERRED"]);
    expect(picks(await garage("garage.find(plate: id.badge)", more), "garage.find", "Mechanic.run")).toEqual(["Garage.find@8 INFERRED"]);
  });

  it.each([
    ["a member nothing declares", "garage.find(plate: id.shirt)"],
    ["a value a nearer binding holds", "if let id = pick() { garage.find(plate: id.int64Value) }"],
    ["a value a closure is handed", "each { id in garage.find(plate: id.int64Value) }"],
  ])("ties on %s", async (_what, body) => {
    expect(picks(await garage(body), "garage.find", "Mechanic.run").map((l) => l.replace(/^.* /, ""))).toEqual(["AMBIGUOUS/3"]);
  });

  it("an overload handing on a member of its own parameter stays tied: one of another type, or the next of its own", async () => {
    for (const call of ["play(car.trailer)", "play(car.trailer!)", "play(car.trailer.trailer)"]) {
      const src = `final class League {\n    func play(_ car: UICar) {\n        ${call}\n    }\n    func play(_ badge: Badge) {}\n}\nfinal class Badge {}\n`;
      expect(picks(await analyze({ "League.swift": src }), "play", "League.play"), call).toEqual(["League.play@5 AMBIGUOUS/2"]);
    }
  });

  it("an overload handing on the raw value of its own parameter calls its sibling", async () => {
    const src = "final class League {\n    func play(_ kind: Kind?) { play(kind?.rawValue) }\n    func play(_ name: Label) {}\n}\n";
    expect(picks(await analyze({ "League.swift": src }), "play", "League.play")).toEqual(["League.play@3 EXTRACTED"]);
  });
});

describe("Swift overloads told apart by the closure an argument is", () => {
  const league = (overloads: string[], body: string, more = "") => analyze({ "League.swift": `final class League {
${overloads.map((o) => `    ${o} {}\n`).join("")}}
${more}`, "Referee.swift": `final class Referee {
    let league: League
    func run<T>(_ block: @escaping (Match) throws -> T, _ calm: @escaping (Match) -> T) {
        ${body}
    }
}
` });
  const picked = async (...args: Parameters<typeof league>) => picks(await league(...args), "league.play", "Referee.run").map((l) => l.replace("League.play@", "").replace(" INFERRED", ""));

  const DONE = ["func play(_ day: Int, done: (() -> Void)?)", "func play(_ day: Int, done: @escaping (Result<Int, Error>) -> Void)", "func play(_ day: Int, done: (Int, Int) -> Void)"];
  it.each([
    ["reads nothing", "league.play(1, done: { whistle() })", "2"],
    ["reads `$0`", "league.play(1, done: { note($0) })", "3"],
    ["reads `$1`", "league.play(1, done: { note($1) })", "4"],
    ["names its parameters", "league.play(1, done: { home, away in note(home) })", "4"],
    ["ignores its parameter", "league.play(1, done: { _ in whistle() })", "3"],
    ["captures", "league.play(1, done: { [weak self] result in self?.note(result) })", "3"],
    ["holds a closure reading `$0`", "league.play(1, done: { each { note($0) } })", "2"],
    ["reads `$0` in what it defers", "league.play(1, done: { defer { note($0) } })", "3"],
    ["trails the call", "league.play(1) { note($0) }", "3"],
    ["trails the call, reading nothing", "league.play(1) { whistle() }", "2"],
  ])("by the parameters it takes: one that %s", async (_what, body, line) => {
    expect(await picked(DONE, body)).toEqual([line]);
  });

  it("a second trailing closure is its own label's argument", async () => {
    const two = ["func play(kick: () -> Void, end: () -> Void)", "func play(kick: () -> Void, end: (Int) -> Void)"];
    expect(await picked(two, "league.play { whistle() } end: { note($0) }")).toEqual(["3"]);
    expect(await picked(two, "league.play { whistle() } end: { whistle() }")).toEqual(["2"]);
  });

  it("a function that may throw is no argument of a parameter whose function may not (real-repo FP)", async () => {
    const save = ["func play<T>(_ block: (Match) -> T, done: ((T) -> Void)?)", "func play<T>(_ block: (Match) throws -> T, done: ((Result<T, Error>) -> Void)?)", "func play(_ block: (Match) -> Void, done: (() -> Void)?)"];
    expect(await picked(save, "league.play(block, done: { note($0) })")).toEqual(["3"]);
    // One that may not throw fills both, and `{ }` neither: `$0` leaves the two that hand a value on.
    expect(await picked(save, "league.play(calm, done: { note($0) })")).toEqual(["2 AMBIGUOUS/2"]);
    const typed = ["func play(_ block: (Match) throws(Foul) -> Int)", "func play(_ block: (Match) throws(Never) -> String)"];
    expect(await picked(typed, "league.play(block)")).toEqual(["2"]);
  });

  it.each([
    ["writes a `try`", "{ try note(match($0)) }", "^3$"],
    ["throws", "{ guard $0.isOpen else { throw Foul.late } }", "^3$"],
    ["says so", "{ match throws in note(match) }", "^3$"],
    ["iterates over what may throw", "{ for try await goal in $0 { note(goal) } }", "^3$"],
    ["catches its errors", "{ do { try kick($0) } catch { whistle() } }", "AMBIGUOUS/2"],
    ["ends its errors", "{ note(try? kick($0)) }", "AMBIGUOUS/2"],
    ["hands a `try` to an argument the callee may evaluate", "{ checkCalm(try kick($0)) }", "AMBIGUOUS/2"],
    ["hands a `try` to a macro", "{ match in #check(try kick(match) == 1) }", "AMBIGUOUS/2"],
    ["throws in what it defers", "{ defer { do { try kick($0) } catch {} } }", "AMBIGUOUS/2"],
    ["writes a `try` around the call", "{ match in try note(try kick(match)) }", "^3$"],
    ["holds a closure that throws", "{ note($0); later { try kick() } }", "AMBIGUOUS/2"],
  ])("a closure that throws is no argument of a parameter whose function may not (real-repo FP): one that %s", async (_what, closure, line) => {
    expect(await picked(["func play(_ kick: (Match) -> Void)", "func play(_ kick: (Match) throws -> Int)"], `league.play(${closure})`)).toEqual([expect.stringMatching(line)]);
  });

  it("a function of a pair an alias names takes a closure of two before a type that takes anything", async () => {
    expect(await picked(["func play(_ kick: (Score) -> Void)", "func play(_ kick: Any)"], "league.play({ home, away in note(home) })", "typealias Score = (home: Int, away: Int)\n")).toEqual(["2"]);
  });

  it("a closure fills no value, list, metatype or type of the project", async () => {
    const other = "struct Match {}\nprotocol Scoring { func score() }\n";
    for (const type of ["Match", "String", "[Match]", "Match.Type", "[String: Match]", "Scoring", "(Int, Int)"]) {
      expect(await picked([`func play(_ kick: ${type})`, "func play(_ kick: (Match) -> Void)"], "league.play({ note($0) })", other), type).toEqual(["3"]);
    }
  });

  it.each([
    ["an alias of a function type", ["func play(_ kick: Whistle)", "func play(_ kick: (Int) -> Void)"], "{ note($0) }", "typealias Whistle = (Match) -> Void\n"],
    ["a type nothing declares", ["func play(_ kick: Kickoff)", "func play(_ kick: (Int) -> Void)"], "{ note($0) }", ""],
    ["a function of one pair", ["func play(_ kick: ((Int, Int)) -> Void)", "func play(_ kick: (Int, Int) -> Void)"], "{ home, away in note(home) }", ""],
    ["a function of one pair an alias names", ["func play(_ kick: (Score) -> Void)", "func play(_ kick: (Int, Int) -> Void)"], "{ home, away in note(home) }", "typealias Score = (home: Int, away: Int)\n"],
    ["a function of one pair an alias inside a type names", ["func play(_ kick: (Match.Score) -> Void)", "func play(_ kick: (Int, Int) -> Void)"], "{ home, away in note(home) }", "enum Match {\n    typealias Score = (home: Int, away: Int)\n}\n"],
    ["a function of nothing an alias of Void names", ["func play(_ kick: (Nothing) -> Void)", "func play(_ kick: () -> Int)"], "{ whistle() }", "typealias Nothing = Void\n"],
    ["a function of nothing written as one of Void", ["func play(_ kick: (Void) -> Void)", "func play(_ kick: () -> Int)"], "{ whistle() }", ""],
    ["a function of a type parameter", ["func play<T>(_ kick: (T) -> Void)", "func play(_ kick: () -> Int)"], "{ whistle() }", ""],
  ])("ties beside %s", async (_what, overloads, closure, more) => {
    expect(await picked(overloads, `league.play(${closure})`, more)).toEqual([expect.stringMatching(/AMBIGUOUS\/2$/)]);
  });
});

describe("a Swift function value passed to overloads that take a function", () => {
  it("takes the count it is declared with: only a closure written out fills a type parameter's function with any (real-repo FP)", async () => {
    const src = `final class League {
    func save(_ done: (() -> Void)?) {}
    func save<T>(_ done: ((T) -> Void)?) {}
    func open(_ then: () -> Void, _ later: (() -> Void)?) {
        save(then)
        self.save(later)
    }
    func close() { save { whistle() } }
}
`;
    const a = await analyze({ "League.swift": src });
    expect(picks(a, "save", "League.open")).toEqual(["League.save@2 EXTRACTED"]);
    expect(picks(a, "self.save", "League.open")).toEqual(["League.save@2 EXTRACTED"]);
    // `{ }` fills `(T) -> Void` with a `T` of `Void` too: the overload that writes `() -> Void` is called before it.
    expect(picks(a, "save", "League.close")).toEqual(["League.save@2 EXTRACTED"]);
  });

  it("an empty closure's call is the overload written `() -> Void`, not the one a type parameter would fill", async () => {
    const picksOf = async (overloads: string[], call: string) => picks(await analyze({ "League.swift": `final class League {\n${overloads.map((o) => `    ${o} {}\n`).join("")}    func close() { ${call} }\n}\n` }), "save", "League.close");
    const generic = "func save<T>(_ day: Int, done: ((T) -> Void)?)";
    expect(await picksOf([generic, "func save(_ day: Int, done: @escaping (() -> Void))"], "save(pick()) { whistle() }")).toEqual(["League.save@3 EXTRACTED"]);
    expect(await picksOf([generic, "func save(_ day: Int, done: (() -> ())?)"], "save(pick()) { whistle() }")).toEqual(["League.save@3 EXTRACTED"]);
    // `$0` is a value handed on; a result the body may not give, or another argument the two type apart, leaves the tie.
    expect(await picksOf([generic, "func save(_ day: Int, done: (() -> Void)?)"], "save(pick()) { note($0) }")).toEqual(["League.save@2 EXTRACTED"]);
    expect(await picksOf([generic, "func save(_ day: Int, done: () -> Int)"], "save(pick()) { whistle() }")).toEqual([expect.stringMatching(/AMBIGUOUS\/2$/)]);
    expect(await picksOf([generic, "func save(_ club: Club, done: () -> Void)"], "save(pick()) { whistle() }")).toEqual([expect.stringMatching(/AMBIGUOUS\/2$/)]);
  });

  it.each([
    ["awaits", "(T) async -> Void", "() -> Void", "{ await load() }"],
    ["may await", "(T) -> Void", "() async -> Void", "{ whistle() }"],
    ["returns a value", "(T) -> U", "() -> Void", "{ return shirt() }"],
    ["hands a `try` to what may evaluate it", "(T) throws -> Void", "() -> Void", "{ checkCalm(try kick()) }"],
  ])("a closure whose body may fill the type parameter's function only leaves the tie: one that %s", async (_what, open, written, closure) => {
    const a = await analyze({ "League.swift": `final class League {\n    func save<T, U>(_ done: @escaping ${open}) {}\n    func save(_ done: @escaping ${written}) {}\n    func close() { save ${closure} }\n}\n` });
    expect(picks(a, "save", "League.close")).toEqual([expect.stringMatching(/AMBIGUOUS\/2$/)]);
  });
});

describe("a Swift call written in an overload of its own name (real-repo FP)", () => {
  /** What `League.play` calls under `callName` when `body` stands in the overload on line 2, `more` holding the others from line 4. */
  const inside = async (first: string, body: string, more: string[], callName = "play") =>
    picks(await analyze({ "League.swift": `final class League {\n    ${first} {\n        ${body}\n    }\n${more.map((o) => `    ${o} {}`).join("\n")}\n}\n` }), callName, "League.play");

  it("rests on another overload while the arguments tie it with its own, the first of them", async () => {
    for (const call of ["play(pick())", "self.play(pick())"]) {
      const src = `final class League {\n    func play(_ name: String) {}\n    func play(_ car: Car) {}\n    func play(_ day: Int) { ${call} }\n}\n`;
      expect(picks(await analyze({ "League.swift": src }), call.replace(/\(.*/, ""), "League.play"), call).toEqual(["League.play@2 AMBIGUOUS/3"]);
    }
    expect(await inside("func play(_ day: Int)", "play(pick())", ["func play(_ name: String)"])).toEqual(["League.play@5 AMBIGUOUS/2"]);
    // The last overload, which a call rests on until its arguments are read, takes another label: the link rests anew.
    expect(await inside("func play(_ day: Int)", "play(pick())", ["func play(_ name: String)", "func play(at bay: Int)"])).toEqual(["League.play@5 AMBIGUOUS/2"]);
  });

  it("rests on the overload that declares a function where it passes a closure, never on a library's type", async () => {
    const src = (last: string) => `final class League {\n    func play(_ goal: Encodable) { play { kick() } }\n    func play(_ goal: Any) { play { kick() } }\n${last}    func play(_ goal: () throws -> Goal) {}\n    func play(_ goal: Whistling) {}\n}\n`;
    expect(picks(await analyze({ "League.swift": src("") }), "play", "League.play")).toEqual(["League.play@4 AMBIGUOUS/4"]);
    expect(picks(await analyze({ "League.swift": src("    func play<T>(_ goal: (T) -> Void) {}\n") }), "play", "League.play")).toEqual(["League.play@4 AMBIGUOUS/5"]);
  });

  it("rests neither of two overloads that forward on itself", async () => {
    const src = "final class League {\n    func play(_ name: String) {}\n    func play(_ car: Car) { play(pick()) }\n    func play(_ day: Int) { play(pick()) }\n}\n";
    expect(picks(await analyze({ "League.swift": src }), "play", "League.play")).toEqual(["League.play@4 AMBIGUOUS/3", "League.play@2 AMBIGUOUS/3"]);
  });

  it.each([
    ["the arguments name it", "func play(_ day: Int)", "play(4)", ["func play(_ name: String)"]],
    ["a value less one names it", "func play(_ day: Int)", "play(day - 1)", ["func play(_ name: String)", "func play(_ share: Double)"]],
    ["the labels name it", "func play(day: Int, late: Bool = false)", "play(day: pick())", ["func play(name: String)"]],
    ["it leaves a default no other overload has", "func play(_ day: Int, _ late: Bool = false)", "play(pick())", ["func play(_ name: String, at bay: Int)"]],
    ["its own trailing closure names it", "func play(after day: Int, _ done: @escaping () -> Void)", "play(after: 1) { whistle() }", ["func play(after day: Int)"]],
    ["it is the only one", "func play(_ day: Int)", "play(pick())", []],
    ["the namesake is another count's", "func play(_ day: Int)", "play(day - 1)", ["func play(_ day: Int, _ name: String)"]],
  ])("keeps its own overload where %s", async (_what, first, body, more) => {
    expect(await inside(first, body, more)).toEqual([expect.stringMatching(/^League\.play@2 (INFERRED|EXTRACTED)$/)]);
  });
});

describe("Swift overloads of one type its extensions in other folders add", () => {
  const files = (run: string): Record<string, string> => ({
    "Kit/Garage.swift": `class Car {}
class Garage {
    init(_ bays: Int) {}
    func park(_ bay: Int) {}
    func park(_ type: Int.Type) {}
    func wash(_ load: Any) {}
}
`,
    "Kit/Names/Garage+Name.swift": `extension Garage {
    convenience init(_ name: String) { self.init(2) }
    convenience init(_ type: Bool.Type) { self.init(3) }
    func park(_ name: String) { park(4) }
    func park(_ type: Bool.Type) {}
    private func park(_ flag: Bool) {}
}
`,
    "Kit/Cars/Garage+Car.swift": `extension Garage {
    convenience init(_ car: Car) { self.init(5) }
    convenience init(_ type: String.Type) { self.init(6) }
    convenience init(_ done: @escaping () -> Void) { self.init(7) }
    func park(_ car: Car) {}
    func park(_ type: String.Type) {}
}
`,
    "Kit/Mechanic.swift": `class Mechanic {
    let garage: Garage
    func run(car: Car, spare: Spare) { ${run} }
}
`,
  });
  const reached = async (run: string): Promise<string[]> => buildSymbolLinks(await analyze(files(run)))
    .filter((l) => l.sourceSymbol.startsWith("Mechanic.run"))
    .map((l) => `${l.targetFile.replace(/^.*[/+]/, "")}:${l.targetLine} ${l.confidence}`);

  it.each([
    ["the text's", "garage.park(\"home\")", "Name.swift:4"],
    ["the class's", "garage.park(car)", "Car.swift:5"],
    ["a type's, of two folders' ones", "garage.park(String.self)", "Car.swift:6"],
    ["the declaration's", "garage.park(1)", "Garage.swift:4"],
    ["the declaration's metatype one", "garage.park(Int.self)", "Garage.swift:5"],
    ["the text's initializer", "_ = Garage(\"home\")", "Name.swift:2"],
    ["the class's initializer", "_ = Garage(car)", "Car.swift:2"],
    ["the closure's initializer", "_ = Garage({ print(\"in\") })", "Car.swift:4"],
    ["a type's initializer", "_ = Garage(Bool.self)", "Name.swift:3"],
    ["the declaration's initializer", "_ = Garage(1)", "Garage.swift:3"],
  ])("a call reaches %s, as in one file", async (_what, run, expected) => {
    expect(await reached(run)).toEqual([`${expected} INFERRED`]);
  });

  it("a call stays where no argument says which part is meant, or the one that takes it is private there", async () => {
    for (const run of ["garage.park(spare)", "garage.park(pick())", "garage.park(true)"]) expect(await reached(run), run).toEqual([expect.stringMatching(/^Garage\.swift:/)]);
    expect(await reached("garage.wash(\"car\")")).toEqual(["Garage.swift:6 INFERRED"]);
  });

  it("a part hands on to the declaration's own, never to itself", async () => {
    const links = buildSymbolLinks(await analyze(files(""))).filter((l) => l.sourceFile.includes("+")).map((l) => `${l.sourceLine} ${l.callName} -> ${l.targetFile}:${l.targetLine}`);
    expect([...new Set(links)].sort()).toEqual([
      "2 self.init -> Kit/Garage.swift:3", "3 self.init -> Kit/Garage.swift:3", "4 park -> Kit/Garage.swift:4", "4 self.init -> Kit/Garage.swift:3",
    ]);
  });
});
