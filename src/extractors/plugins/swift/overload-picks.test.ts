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
  ])("takes the one of the argument's kind: %s", async (_what, body, line) => {
    expect(picks(await garage(body), "garage.find", "Mechanic.run")).toEqual([`Garage.find@${line} INFERRED`]);
  });

  it("ties where a nearer name hides the typed one, and where nothing types the argument", async () => {
    const tie = (l: string[]) => l.map((x) => x.replace(/^.* /, ""));
    expect(tie(picks(await garage("if let car = pick() { garage.find(plate: car) }"), "garage.find", "Mechanic.run"))).toEqual(["AMBIGUOUS/4"]);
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
