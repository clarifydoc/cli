/**
 * Swift value-flow facts through the real per-file pipeline and the linker: a function value in a local, a stored
 * closure property, an array or dictionary of closures, a returned function and an `@escaping` parameter kept by
 * an initializer — each beside a namesake that must link nothing.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import type { FileAnalysis } from "../../../types/analysis.js";
import { analyzeEach } from "../../../core/scan-testkit.js";

async function analyzeAll(files: Record<string, string>, projectOf: (rel: string) => string = () => "root"): Promise<FileAnalysis[]> {
  return analyzeEach(files, { language: "swift", projectOf });
}

const flow = (analyses: FileAnalysis[]): string[] =>
  buildSymbolLinks(analyses)
    .filter((l) => l.strategy === "value-flow")
    .map((l) => `${l.sourceSymbol}: ${l.callName} -> ${l.targetFile}::${l.targetSymbol}`)
    .sort();

describe("Swift value flow", () => {
  let links: string[];
  beforeAll(async () => {
    const analyses = await analyzeAll({
      "Sources/Actions.swift": `func saveClub() {}
func loadClub() {}
func retireClub() {}
func loanClub() {}
`,
      "Sources/Wiring.swift": `func wrapper(_ cb: @escaping () -> Void) {
    cb()
}

func localCopy() {
    let f = saveClub
    let g = f
    wrapper(g)
}

func makeHandler() -> () -> Void {
    return retireClub
}

func viaFactory() {
    let h = makeHandler()
    h()
}

func viaArray() {
    var handlers: [() -> Void] = [saveClub]
    handlers.append(loadClub)
    for h in handlers {
        h()
    }
}

final class Registry {
    var table: [String: () -> Void] = ["save": saveClub]
    func fire() {
        table["save"]?()
    }
}

final class Editor {
    var onSave: (() -> Void)?
    var onClose: (() -> Void)?
    init(done: @escaping () -> Void) {
        self.onClose = done
    }
    func fire() {
        onSave?()
        onClose?()
    }
}

final class Lookalike {
    var onSave: (() -> Void)?
    func fire() {
        onSave?()
    }
}

final class Printer {
    func onSave() {}
    func run() {
        onSave()
    }
}

func assemble() {
    let editor = Editor(done: loanClub)
    editor.onSave = { [weak editor] in loadClub() }
    editor.fire()
}
`,
    });
    links = flow(analyses);
  });

  it("follows a local copied and handed to an @escaping wrapper", () => {
    expect(links).toContain("wrapper: cb -> Sources/Actions.swift::saveClub");
    expect(links.filter((l) => l.startsWith("wrapper:"))).toHaveLength(1);
  });

  it("follows a returned function", () => {
    expect(links).toContain("viaFactory: h -> Sources/Actions.swift::retireClub");
  });

  it("follows the elements of an array and a dictionary", () => {
    expect(links).toContain("viaArray: h -> Sources/Actions.swift::saveClub");
    expect(links).toContain("viaArray: h -> Sources/Actions.swift::loadClub");
    expect(links).toContain("Registry.fire: table[] -> Sources/Actions.swift::saveClub");
  });

  it("joins a closure property set through a typed local and run in the type's own method", () => {
    expect(links.filter((l) => l.startsWith("Editor.fire: onSave"))).toEqual(["Editor.fire: onSave -> Sources/Actions.swift::loadClub"]);
  });

  it("joins an @escaping initializer argument kept in a property", () => {
    expect(links).toContain("Editor.fire: onClose -> Sources/Actions.swift::loanClub");
  });

  it("keeps a namesake property of another type, and a method of the same name, apart", () => {
    expect(links.filter((l) => l.startsWith("Lookalike.fire:"))).toEqual([]);
    expect(links.filter((l) => l.startsWith("Printer.run:"))).toEqual([]);
  });

  it("binds an argument label to the parameter that label names, never by position or by internal name", async () => {
    const analyses = await analyzeAll({
      "Sources/Hooks.swift": `func onFullTime() {}
func onKickoff() {}
func onSubstitution() {}
func onWhistle() {}
`,
      "Sources/Schedule.swift": `func schedule(when: Int, callback handler: @escaping () -> Void, fallback: (() -> Void)? = nil) {
    handler()
    fallback?()
}

func scheduleTwo(_ first: @escaping () -> Void, callback: (() -> Void)? = nil) {
    callback?()
    first()
}

func plan() {
    schedule(when: 1, callback: onFullTime, fallback: onKickoff)
    scheduleTwo(onWhistle, callback: onSubstitution)
    schedule(when: 2, handler: onWhistle)
}
`,
    });
    const found = flow(analyses);
    expect(found).toContain("schedule: handler -> Sources/Hooks.swift::onFullTime");
    expect(found).toContain("schedule: fallback -> Sources/Hooks.swift::onKickoff");
    expect(found.filter((l) => l.startsWith("schedule: handler"))).toHaveLength(1);
    expect(found).toContain("scheduleTwo: first -> Sources/Hooks.swift::onWhistle");
    expect(found).toContain("scheduleTwo: callback -> Sources/Hooks.swift::onSubstitution");
    // `handler:` is the internal name, not a label a caller may write: it binds nothing.
    expect(found.some((l) => l.endsWith("::onWhistle") && l.startsWith("schedule:"))).toBe(false);
  });
});

describe("Swift value flow through a typealias'd function type", () => {
  it("recognises a typealias of the same file or another, never a class of that name", async () => {
    const found = flow(await analyzeAll({
      "Sources/Types.swift": `typealias ClubTask = (Club) -> Void
final class Club {}
final class Squad {}
`,
      "Sources/Actions.swift": `func saveClub(_ c: Club) {}
func loadClub(_ c: Club) {}
func retireClub(_ c: Club) {}
`,
      "Sources/Editor.swift": `typealias LocalTask = () -> Void
func localOne() {}
final class Editor {
    var onSave: ClubTask
    var onLoad: LocalTask?
    var onRetire: ClubTask?
    init(onSave: @escaping ClubTask) {
        self.onSave = onSave
    }
    func fire(_ c: Club) {
        onSave(c)
        onLoad?()
        onRetire?(c)
    }
}
final class Lookalike {
    var onSave: Squad
    init(onSave: Squad) { self.onSave = onSave }
    func fire(_ c: Club) {
        onSave(c)
    }
}
func assemble() {
    let e = Editor(onSave: saveClub)
    e.onLoad = localOne
    e.onRetire = retireClub
    e.fire(Club())
}
`,
    }));
    expect(found).toContain("Editor.fire: onSave -> Sources/Actions.swift::saveClub");
    expect(found).toContain("Editor.fire: onLoad -> Sources/Editor.swift::localOne");
    expect(found).toContain("Editor.fire: onRetire -> Sources/Actions.swift::retireClub");
    expect(found.filter((l) => l.startsWith("Lookalike.fire:"))).toEqual([]);
  });
});

describe("Swift value flow: a name two sub-projects declare differently", () => {
  it("reads the name in the file's own sub-project, never a pool across sub-projects", async () => {
    const found = flow(await analyzeAll({
      "league/Sources/Kick.swift": `typealias Kick = (Player) -> Void
final class Player {}
`,
      "cup/Sources/Kick.swift": `final class Kick {
    func callAsFunction(_ p: Player) {}
}
final class Player {}
`,
      "cup/Sources/Actions.swift": `func scoreGoal(_ p: Player) {}
`,
      "cup/Sources/Own.swift": `final class OwnTaker {
    var onKick: Kick
    init(onKick: Kick) { self.onKick = onKick }
    func fire(_ p: Player) {
        onKick(p)
    }
}
func ownWire() {
    OwnTaker(onKick: Kick()).fire(Player())
}
`,
      "arena/Sources/Stray.swift": `func scoreGoal(_ p: Player) {}
final class StrayTaker {
    var onKick: Kick
    init(onKick: @escaping Kick) { self.onKick = onKick }
    func fire(_ p: Player) {
        onKick(p)
    }
}
func strayWire() {
    StrayTaker(onKick: scoreGoal).fire(Player())
}
`,
      "league/Sources/Own.swift": `func scoreGoal(_ p: Player) {}
final class LeagueTaker {
    var onKick: Kick
    init(onKick: @escaping Kick) { self.onKick = onKick }
    func fire(_ p: Player) {
        onKick(p)
    }
}
func leagueWire() {
    LeagueTaker(onKick: scoreGoal).fire(Player())
}
`,
    }, (rel) => rel.split("/")[0]!));
    expect(found.filter((l) => l.startsWith("OwnTaker.fire:") || l.startsWith("StrayTaker.fire:"))).toEqual([]);
    expect(found).toContain("LeagueTaker.fire: onKick -> league/Sources/Own.swift::scoreGoal");
  });
});

describe("Swift value flow: an alias in another SwiftPM target", () => {
  const files = {
    "Sources/LeagueCore/Kick.swift": `public typealias Kick = (Player) -> Void
public final class Player {}
`,
    "Sources/Cup/Kick.swift": `public final class Kick {
    func callAsFunction(_ p: Player) {}
}
`,
    "Sources/LeagueApp/Board.swift": `import LeagueCore
func scoreGoal(_ p: Player) {}
final class Board {
    var onKick: Kick
    init(onKick: @escaping Kick) { self.onKick = onKick }
    func run(_ p: Player) {
        onKick(p)
    }
}
func start() {
    Board(onKick: scoreGoal).run(Player())
}
`,
    "Sources/CupApp/Stand.swift": `import Cup
func cheer(_ p: Player) {}
final class Stand {
    var onKick: Kick
    init(onKick: Kick) { self.onKick = onKick }
    func run(_ p: Player) {
        onKick(p)
    }
}
func open() {
    Stand(onKick: Kick()).run(Player())
}
`,
    "Sources/Loose/Loose.swift": `func scoreGoal(_ p: Player) {}
final class Loose {
    var onKick: Kick
    init(onKick: @escaping Kick) { self.onKick = onKick }
    func run(_ p: Player) {
        onKick(p)
    }
}
func wire() {
    Loose(onKick: scoreGoal).run(Player())
}
`,
  };
  it("reads the name in the module the file imports, never a namesake of a target it does not", async () => {
    const found = flow(await analyzeAll(files));
    expect(found).toContain("Board.run: onKick -> Sources/LeagueApp/Board.swift::scoreGoal");
    expect(found.filter((l) => l.startsWith("Stand.run:"))).toEqual([]);
    // A file importing nothing, in a package where the name is both an alias and a class, keeps today's answer.
    expect(found.filter((l) => l.startsWith("Loose.run:"))).toEqual([]);
  });
  it("sees the module across SwiftPM packages", async () => {
    const found = flow(await analyzeAll(files, (rel) => (rel.startsWith("Sources/LeagueCore") ? "core" : "app")));
    expect(found).toContain("Board.run: onKick -> Sources/LeagueApp/Board.swift::scoreGoal");
    expect(found.filter((l) => l.startsWith("Loose.run:"))).toEqual([]);
  });
});

describe("Swift value flow: closures of several calls and typed properties", () => {
  let links: string[];
  beforeAll(async () => {
    const analyses = await analyzeAll({
      "Sources/Other.swift": `func logGoal(_ n: Int) {}
func startClock() {}
`,
      "Sources/League.swift": `func startClock() {}
func logGoal(_ n: Int) {}
func notifyFans(_ n: Int) {}
func a1() {}
func a2() {}
func a3() {}
func a4() {}
func a5() {}

typealias SubstituteAction = () -> Void

class Scoreboard {
    var sink: ((Int) -> Void)?
    func tick() { sink?(1) }
}

class Crowd {
    var sink: ((Int) -> Void)?
    func tick() { sink?(1) }
}

struct Row {
    let action: SubstituteAction?
    init(action: SubstituteAction?) { self.action = action }
    func whistle() {}
}

func render(_ row: Row) {
    row.action?()
}

func wire() {
    let b = Scoreboard()
    b.sink = { n in logGoal(n); notifyFans(n) }
    let c = Crowd()
    c.sink = { n in a1(); a2(); a3(); a4(); a5() }
    let row = Row(action: startClock)
    render(row)
}

func keep(_ row: Row) {
    row.whistle()
}
`,
    });
    links = flow(analyses);
  });

  it("holds every call of a closure of two or three project calls, and drops one of five", () => {
    expect(links).toContain("Scoreboard.tick: sink -> Sources/League.swift::logGoal");
    expect(links).toContain("Scoreboard.tick: sink -> Sources/League.swift::notifyFans");
    expect(links.filter((l) => l.startsWith("Crowd.tick"))).toEqual([]);
    expect(links.filter((l) => l.includes("Other.swift"))).toEqual([]);
  });

  it("runs a function-typed property through a parameter typed by the struct, never a method", () => {
    expect(links).toContain("render: row.action -> Sources/League.swift::startClock");
    expect(links.filter((l) => l.startsWith("keep:"))).toEqual([]);
  });
});

describe("Swift value flow: a function-typed property run through a parameter typed by a struct of another file", () => {
  let links: string[];
  beforeAll(async () => {
    const analyses = await analyzeAll({
      "Sources/Clock.swift": `func startClock() {}
func stopClock() {}
`,
      "Sources/Row.swift": `struct Row {
    let action: () -> Void
    let onStop: (() -> Void)?
    init(action: @escaping () -> Void, onStop: (() -> Void)?) {
        self.action = action
        self.onStop = onStop
    }
    func whistle() {}
}
struct Whistle {
    func action() {}
}
`,
      "Sources/League.swift": `func render(_ row: Row) {
    row.action()
    row.onStop?()
    row.whistle()
}

func blow(_ w: Whistle) {
    w.action()
}

func wire() {
    render(Row(action: startClock, onStop: stopClock))
}
`,
    });
    links = flow(analyses);
  });

  it("runs the property the struct's initializer was given, through ?() too", () => {
    expect(links).toContain("render: row.action -> Sources/Clock.swift::startClock");
    expect(links).toContain("render: row.onStop -> Sources/Clock.swift::stopClock");
    expect(links).not.toContain("render: row.action -> Sources/Clock.swift::stopClock");
  });

  it("a method of the struct and a namesake method of another type link nothing", () => {
    expect(links.filter((l) => l.startsWith("render: row.whistle") || l.startsWith("blow:"))).toEqual([]);
  });
});

describe("Swift value flow: a memberwise initializer binds a labelled argument to the property", () => {
  let links: string[];
  beforeAll(async () => {
    const analyses = await analyzeAll({
      "Sources/Clock.swift": `func startClock() {}
func stopClock() {}
`,
      "Sources/Kit.swift": `struct Kit {
    let onKick: () -> Void
    var label: String
}
struct Spare {
    let onKick: () -> Void
}
func kickOff(_ kit: Kit) {
    kit.onKick()
}
func sparePlay(_ spare: Spare) {
    spare.onKick()
}
func wire() {
    kickOff(Kit(onKick: startClock, label: "home"))
    sparePlay(Spare(onKick: stopClock))
}
`,
    });
    links = flow(analyses);
  });

  it("runs the closure a labelled argument gave the property, and not the other struct's", () => {
    expect(links).toContain("kickOff: kit.onKick -> Sources/Clock.swift::startClock");
    expect(links).not.toContain("kickOff: kit.onKick -> Sources/Clock.swift::stopClock");
    expect(links).toContain("sparePlay: spare.onKick -> Sources/Clock.swift::stopClock");
  });
});

describe("Swift closures stored in a property", () => {
  it("runs the property a constructor is handed: its code is the closure itself (real-repo miss)", async () => {
    const analyses = await analyzeAll({
      "Sources/Whistle.swift": `typealias FoulRule = (String) -> Bool

func isRough(_ text: String) -> Bool { return text.isEmpty }

enum FoulRules {
    static var strict: FoulRule = { text in
        return isRough(text)
    }
}

final class Whistle {
    var rule: FoulRule

    init(rule: @escaping FoulRule) {
        self.rule = rule
    }

    func blow(_ text: String) -> Bool {
        return rule(text)
    }
}

final class Referee {
    func start() {
        _ = Whistle(rule: FoulRules.strict)
    }
}
`,
    });
    expect(flow(analyses)).toContain("Whistle.blow: rule -> Sources/Whistle.swift::FoulRules.strict");
  });
});

describe("Swift stores through an inout parameter", () => {
  /** Per function, the variables whose stores are marked as going into what the name refers to. */
  const stored = async (source: string): Promise<Record<string, string[]>> => {
    const [analysis] = await analyzeAll({ "Sources/Bench.swift": source });
    return Object.fromEntries(analysis!.functions.map((f) => [f.name, [...new Set((f.valueFlow ?? []).flatMap((x) => ("to" in x && x.to.into ? [x.to.name] : [])))]]));
  };

  it("are marked by the name the signature declares inout, a function type's label included", async () => {
    expect(await stored(`func cheer() {}
func swap(into slot: inout () -> Void) { slot = cheer }
func keep(_ slot: @escaping () -> Void) -> () -> Void { var slot = slot; slot = cheer; return slot }
func trade(_ edit: (_ slot: inout () -> Void) -> Void, _ slot: @escaping () -> Void) -> () -> Void { var slot = slot; slot = cheer; edit(&slot); return slot }
func lend(_ edit: (_ held: inout () -> Void) -> Void, _ slot: @escaping () -> Void) -> () -> Void { var slot = slot; slot = cheer; edit(&slot); return slot }
`)).toEqual({ cheer: [], swap: ["slot"], keep: [], trade: ["slot"], lend: [] });
  });

  it("are left alone for a name that is no plain word", async () => {
    expect(await stored(`func cheer() {}
func swap(into größe: inout () -> Void) { größe = cheer }
`)).toEqual({ cheer: [], swap: [] });
  });
});

describe("Swift value flow of a local named like what its value reads", () => {
  it("runs the member's closures, and never takes the local for the method that made it (real-repo FP)", async () => {
    const links = flow(await analyzeAll({
      "Sources/Board.swift": `func openGates() {}

final class Kickoff {
    var onStart: (() -> Void)?

    func begin() {
        let onStart = onStart
        onStart?()
    }
}

final class Stadium {
    func prepare(kickoff: Kickoff) {
        kickoff.onStart = { openGates() }
    }
}

final class Card { func show() {} }

final class Referee {
    static let caution: Card = { return Card() }()

    static func card(named name: String) -> Card { return caution }

    static func book() {
        let card = card(named: "yellow")
        card.show()
    }
}
`,
    }));
    expect(links).toEqual(["Kickoff.begin: onStart -> Sources/Board.swift::openGates"]);
  });
});

describe("Swift calls of a property another type's closure is stored under the name of", () => {
  const others = {
    "Ticket.swift": `struct Ticket {
    let onKick: (Int) -> Void = { n in Coach.log(n) }
    let onFoul: (Int) -> Void = { n in Coach.log(n) }
}
func onKick(_ n: Int) {}
`,
    "Pitch.swift": `class Coach {
    static func log(_ n: Int) {}
}
class Pitch {
    var onKick: (Int) -> Void { return Coach.log }
    let onFoul: (Int) -> Void
    func onFoul(by player: String) { Coach.log(1) }
    init(_ f: @escaping (Int) -> Void) { onFoul = f }
}
class Derby: Pitch {}
`,
    "Match.swift": `struct Match {
    let pitch: Pitch
    func play(p: Pitch) { p.onKick(3); pitch.onKick(4); p.onFoul(by: "Rossi") }
    func late(d: Derby) { d.onKick(5) }
}
`,
  };
  const calls = async (files: Record<string, string>): Promise<string[]> => buildSymbolLinks(await analyzeAll(files))
    .filter((l) => /\.(?:onKick|onFoul|drill)$/.test(l.callName))
    .map((l) => `${l.sourceSymbol}: ${l.callName} -> ${l.targetSymbol}:${l.targetLine}`).sort();

  it("reach the receiver's own member, whatever the other type's holds", async () => {
    expect(await calls(others)).toEqual([
      "Match.late: d.onKick -> Pitch.onKick:5",
      "Match.play: p.onFoul -> Pitch.onFoul:7",
      "Match.play: p.onKick -> Pitch.onKick:5",
      "Match.play: pitch.onKick -> Pitch.onKick:5",
    ]);
  });

  it("reach the one type that gives a protocol's requirement", async () => {
    expect(await calls({
      "Trainer.swift": `protocol Trainer { var drill: (Int) -> Void { get } }
class Coach { static func log(_ n: Int) {} }
struct Fitness: Trainer {
    let drill: (Int) -> Void = { n in Coach.log(n) }
}
struct Bench {
    func stay(t: Trainer) { t.drill(4) }
}
`,
    })).toEqual(["Bench.stay: t.drill -> Fitness.drill:4"]);
  });

  it("run what the property holds where a statement stores into it from outside, or its own type does", async () => {
    const held = ["Match.late: d.onKick -> Coach.log:2", "Match.play: p.onKick -> Coach.log:2"];
    const wired = { ...others, "Wiring.swift": "func wire(p: Pitch) { p.onKick = { n in Coach.log(n) } }\n" };
    expect((await calls(wired)).filter((l) => l.includes(".onKick "))).toEqual(held);
    const own = { ...others, "Pitch.swift": others["Pitch.swift"].replace("{ return Coach.log }", "= { n in Coach.log(n) }") };
    expect((await calls(own)).filter((l) => l.includes(".onKick "))).toEqual(held);
  });
});
