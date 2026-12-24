import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { analyze } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";

const FILES: Record<string, string> = {
  "Kits.swift": `class Paint { func show() {}; func dry() {} }
class Shirt { func show() {}; func fold() {} }
typealias Painter = (Int) -> Paint
protocol Sprayed {}
extension Sprayed { func callAsFunction(_ size: Int) -> Paint { Paint() } }
struct Can: Sprayed {}
`,
  // A property a closure builds beside a method of its name: in the type, below it, in an extension, a base class, a protocol.
  "Twins.swift": `final class Club {
    let kit: Paint = { Paint() }()
    func kit(size: Int) -> Shirt { Shirt() }
    func open() { kit(size: 3).show() }
    func close() { let worn = kit(size: 4); worn.fold() }
}
final class Garage {
    func kit(size: Int) -> Shirt { Shirt() }
    func open() { kit(size: 3).show() }
    let kit: Paint = { Paint() }()
}
final class Match {
    let kit: Paint = { Paint() }()
    func open() { kit(size: 3).show() }
}
class Squad { func kit(size: Int) -> Shirt { Shirt() } }
final class Reserves: Squad {
    let kit: Paint = { Paint() }()
    func open() { kit(size: 3).show() }
}
protocol Kitted {}
extension Kitted { func kit(size: Int) -> Shirt { Shirt() } }
final class League: Kitted {
    let kit: Paint = { Paint() }()
    func open() { kit(size: 3).show() }
}
final class Referee {
    let kit: Painter = { _ in Paint() }
    func kit(size: Int) -> Shirt { Shirt() }
    func open() { kit(3).show() }
}
final class Mechanic: Squad {
    let kit: Can = { Can() }()
    func open() { kit(3).show() }
}
`,
  "Match+Kit.swift": `extension Match {
    func kit(size: Int) -> Shirt { Shirt() }
}
`,
  "Coach.swift": `final class Coach {
    func dress(club: Club, match: Match, reserves: Reserves, league: League) {
        club.kit(size: 1).show()
        match.kit(size: 1).show()
        reserves.kit(size: 1).show()
        league.kit(size: 1).show()
        club.kit.dry()
        match.kit.dry()
    }
}
`,
  // A member called on what no name spells is the literal's, the tuple field's or the wrapper's, whatever the type holds.
  "Whistle.swift": `func blow(_ name: String) -> String { name }
func whistleOf(_ run: (Any) -> Void) {}
final class Whistle {
    let trimmed: (String) -> String = { blow($0) }
    let filter: (String) -> Bool = { name in blow(name).isEmpty }
    lazy var paced: (String) -> String = { name in blow(name) }
    @Published var tone = 1
    func text() { "half".trimmed() }
    func number() { 3.trimmed() }
    func list() -> [String] { ["half", "full"].filter { !$0.isEmpty } }
    func pair(_ lap: (Int, String)) { lap.1.trimmed() }
    func wrapped() { $tone.trimmed() }
    func handed() { whistleOf { $0.trimmed() } }
    func stored() { "half".paced() }
    func both() { "half".trimmed(); trimmed("full") }
    func called() { trimmed("half"); paced("full") }
    func read() { self.trimmed("half") }
    let map: [String: (String) -> String] = { ["half": { name in blow(name) }] }()
    let faded: (String) -> String = { { name in blow(name) } }()
    func mapped() -> [String] { ["half", "full"].map { $0 } }
    func softer() { "half".faded(); faded("full") }
}
`,
  // A name the function binds itself is the function's own, from the binding to the end of its block.
  "Bench.swift": `func whistle() -> () -> Void { { } }
protocol Steward: AnyObject { var seats: Int { get }; func onGoal() }
final class Bench {
    weak var steward: Steward?
    let onGoal: () -> Void = { blow("goal") }
    func empty() { let onGoal = { }; onGoal() }
    func made() { let onGoal = whistle(); onGoal() }
    func typed() { let onGoal: () -> Void = { }; onGoal() }
    func assigned() { let onGoal: () -> Void; onGoal = { }; onGoal() }
    func paired() { let (onGoal, _) = (whistle(), 1); onGoal() }
    func unwrapped(_ held: (() -> Void)?) { guard let onGoal = held else { return }; onGoal() }
    func inner(_ held: (() -> Void)?) { if let onGoal = held { onGoal() } }
    func before() { onGoal(); let onGoal = { }; onGoal() }
    func after() {
        do { let onGoal = { }; onGoal() }
        onGoal()
    }
    func kept() { if let onGoal { onGoal() } }
    func own() { onGoal() }
    func passed() { guard let onGoal = steward?.onGoal else { return }; onGoal() }
    func nested() { func onGoal() { blow("own") }; onGoal() }
}
`,
};

describe("Swift calls beside a property a closure is held by", () => {
  let dir: string;
  const links: Record<string, string[]> = {};
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "clarifydoc-swift-let-"));
    await mkdir(join(dir, "app"));
    for (const [name, text] of Object.entries(FILES)) await writeFile(join(dir, "app", name), text);
    const before = process.env.CLARIFYDOC_FEATURES;
    try {
      for (const reader of ["grammar", "patterns"]) {
        process.env.CLARIFYDOC_FEATURES = reader === "grammar" ? "" : "no-tree-sitter:swift";
        await analyze({ projectRoot: join(dir, "app"), outputDir: join(dir, reader), lsp: false, gitHistory: false });
        const summary = await loadReportSummary(join(dir, reader));
        links[reader] = summary.symbolLinks.map((l) => `${l.sourceSymbol} ${l.callName} -> ${l.targetSymbol.replace(/\(.*$/, "")}:${l.targetFile.split("/").pop()}:${l.targetLine}`);
      }
    } finally {
      if (before === undefined) delete process.env.CLARIFYDOC_FEATURES;
      else process.env.CLARIFYDOC_FEATURES = before;
    }
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  /** `caller call -> target:line` of the links whose caller is one of `type`'s members, sorted. */
  const of = (reader: string, type: string, pick: RegExp): string[] => links[reader]!.filter((l) => l.startsWith(`${type}.`) && pick.test(l)).sort();

  const SHOWN = ["Club.open", "Garage.open", "Match.open", "Reserves.open", "League.open"];

  it("types what a call of the name gives by the method, wherever the type gets it, never by the property no call takes", () => {
    for (const caller of SHOWN) expect(of("grammar", caller.split(".")[0]!, /\)\.show -> /), caller).toEqual([`${caller} kit().show -> Shirt.show:Kits.swift:2`]);
    expect(of("grammar", "Club", /worn\.fold/)).toEqual(["Club.close worn.fold -> Shirt.fold:Kits.swift:2"]);
    expect(of("grammar", "Coach", /\)\.show -> /)).toEqual(["club", "league", "match", "reserves"].map((o) => `Coach.dress ${o}.kit().show -> Shirt.show:Kits.swift:2`));
    // Reading the property is no call of it, and a property that holds a function may be what the call means.
    expect(of("grammar", "Coach", /\.dry -> /)).toEqual(["Coach.dress club.kit.dry -> Paint.dry:Kits.swift:1", "Coach.dress match.kit.dry -> Paint.dry:Kits.swift:1"]);
    expect(of("grammar", "Referee", /\)\.show -> /)).toEqual([]);
    expect(of("grammar", "Mechanic", /\)\.show -> /)).toEqual([]);
    expect(of("grammar", "Mechanic", / kit -> /)).toEqual(["Mechanic.open kit -> Mechanic.kit:Twins.swift:33"]);
  });

  for (const reader of ["grammar", "patterns"]) {
    it(`links a call of the name to the method, a part's, a base's and a protocol's too (${reader})`, () => {
      const called = (type: string): string[] => of(reader, type, /^\S+ (?:\w+\.)?kit -> /);
      expect(called("Garage")).toEqual(["Garage.open kit -> Garage.kit:Twins.swift:8"]);
      expect(called("Match")).toEqual(["Match.open kit -> Match.kit:Match+Kit.swift:2"]);
      expect(called("Reserves")).toEqual(["Reserves.open kit -> Squad.kit:Twins.swift:16"]);
      expect(called("League")).toEqual(["League.open kit -> Kitted.kit:Twins.swift:22"]);
      expect(called("Coach")).toEqual([
        "Coach.dress club.kit -> Club.kit:Twins.swift:3",
        "Coach.dress league.kit -> Kitted.kit:Twins.swift:22",
        "Coach.dress match.kit -> Match.kit:Match+Kit.swift:2",
        "Coach.dress reserves.kit -> Squad.kit:Twins.swift:16",
      ]);
    });

    it(`links no member called on a literal, a tuple field, a wrapper or \`$0\` to a property of the caller's type (${reader})`, () => {
      const callers = of(reader, "Whistle", /^\S+ (?:self\.)?(?:trimmed|filter|paced|map|faded) -> /).map((l) => l.split(" -> ")[0]);
      expect(callers).toEqual(["Whistle.both trimmed", "Whistle.called paced", "Whistle.called trimmed", "Whistle.read self.trimmed", "Whistle.softer faded"]);
    });
  }

  it("links no call of a name the function binds itself to the property, before the binding and past its block it does", () => {
    const calling = of("grammar", "Bench", / onGoal -> /);
    expect(calling).toEqual(["after", "before", "kept", "nested", "own"].map((m) => `Bench.${m} onGoal -> blow:Whistle.swift:1`));
    // Another object's member of the name is what the call runs.
    expect(of("grammar", "Bench", /steward\.onGoal -> /)).toEqual(["Bench.passed steward.onGoal -> Steward.onGoal:Bench.swift:2"]);
  });
});
