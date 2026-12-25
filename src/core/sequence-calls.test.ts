import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { analysisReader } from "./changed-symbols.js";
import { scanFiles, type Scan } from "./scan-testkit.js";
import { callsInRunOrder, type RecordedBody } from "./sequence-calls.js";
import { sequenceReading, type FileSource } from "./sequence-frames.js";
import { buildSequence } from "./sequence.js";
import type { CallInfo, SymbolLink } from "../types/analysis.js";

/** A call the linker gave no target is no step, though another call of its name has one. */
const FILES: Record<string, string> = {
  "vb/Stand.vb": `Public Class Keeper
  Public Function Goals(n As Integer) As Integer
    Return n
  End Function
End Class

Public Class Stand
  Public Function Review(a As Keeper, b As Object) As Integer
    With a
      .Goals(1)
    End With
    With b
      .Goals(2)
    End With
    Return 0
  End Function
End Class
`,
  "ts/keeper.ts": `export class Keeper {
  goals(n: number) { return n; }
}
export class Kit {
  dye(colour: string): Kit { return this; }
  stitch(): Kit { return this; }
}
`,
  "ts/stand.ts": `import { Keeper, Kit } from "./keeper";
export function review(keeper: Keeper, stranger: any) {
  keeper.goals(1);
  stranger.goals(2);
  stranger.goals(3);
  keeper.goals(4);
}
export function oneLine(keeper: Keeper, stranger: any) {
  stranger.goals(1); keeper.goals(2); keeper?.goals(3);
}
export class Garage {
  constructor(private keeper: Keeper) {}
  goals(n: number) {
    return this.keeper.goals(n);
  }
  climb(n: number): number {
    return n > 0 ? this.climb(n - 1) : 0;
  }
}
export function outer(keeper: Keeper, other: any) {
  keeper.goals(1);
  function inner(spare: Keeper) {
    spare.goals(2);
  }
  inner(keeper);
}
export function sew() {
  return new Kit()
    .dye("red (home)")
    .stitch();
}
`,
  "ts/coach.ts": `import { Keeper } from "./keeper";
export class Coach {
  constructor(private keeper: Keeper) {}
  goals = async (n: number) => {
    for (const x of [1, 2]) {
      await this.keeper
        .goals(x);
    }
    return await this.keeper.goals(n);
  };
}
export class Scout {
  constructor(private keeper: Keeper) {}
  async goals<T>(n: T) {
    await this.keeper
      .goals(1);
    return await this.keeper.goals(2);
  }
}
export function goals(n: number) { return n; }
export function mix(keeper: Keeper, other: any) {
  goals(1);
  other.goals(2);
  keeper.goals(3);
  goals(4);
  return { goals(n: number) { return n; } };
}
`,
  "js/actions.js": `export function dropPlayer(id) {
  return { type: "DROP", id };
}
`,
  "js/Bench.jsx": `import React from "react";
import { connect } from "react-redux";
import { dropPlayer } from "./actions";
class Bench extends React.Component {
  warm() {
    this.props.dropPlayer(1);
    this.props.rival.dropPlayer(2);
    this.props.dropPlayer(3);
  }
  cool() {
    dropPlayer(4).dropPlayer(5);
  }
  render() { return <button onClick={() => this.warm()} />; }
}
export default connect(null, { dropPlayer })(Bench);
`,
  "ts/board.ts": `import mitt from "mitt";
import { Keeper } from "./keeper";
export const board = mitt();
export function showGoal(): void { console.log("goal"); }
export function showCard(): void { console.log("card"); }
export const SHOWN = { GOAL: "goal", CARD: "card" };
board.on(SHOWN.GOAL, showGoal);
board.on(SHOWN.CARD, showCard);
export function play(): void {
  board.emit(SHOWN.GOAL);
  board.emit(SHOWN.CARD);
}
`,
  "dart/bench.dart": `class Glove {
  int goals(int n) {
    return n;
  }
}

class Bench {
  int rest(Glove keeper) { return keeper.goals(1); } int swap(Glove keeper) { return keeper.goals(2); }
  int warm(Glove keeper) { return keeper.goals(3) + keeper.goals(4); }
}
`,
  "rb/pitch.rb": `class Stadium
  def initialize(name)
    @name = name
  end

  def seats
    @name.size
  end
end

class Season
  def open(home, rest)
    first = Stadium.new(home)
    rest.each { |away| Stadium.new(away).seats }
    first.seats
  end
end
`,
  "py/season.py": `class Player:
    def goals(self, n):
        return n


def season(stranger):
    new_keeper = Player()
    keeper = stranger.find()
    keeper.goals(1)
    keeper.goals(2)
    new_keeper.goals(3)
`,
  "go/rank.go": `package league

func Count(n int) int { return n }
func count(n int) int { return n }
func check(a int, b int) int { return a + b }
func review() int {
	x := count(1)
	return x + check(Count(2), count(3))
}
`,
  "cs/ClubReader.cs": `namespace League;
public class Club { public Club() {} }
public class ClubReader {
  public Club Load(string text) {
    if (text == "") return new Club();
    return Serializer.Read<Club>(text) ?? new Club();
  }
}
`,
  "cs/SeasonController.cs": `using MediatR;
namespace League;
public record PlayMatch(int Id) : IRequest<int>;
public record CancelMatch(int Id) : IRequest<int>;
public record GoalScored(int N) : INotification;
public class PlayMatchHandler : IRequestHandler<PlayMatch, int> {
  public Task<int> Handle(PlayMatch request, CancellationToken ct) => Task.FromResult(request.Id);
}
public class CancelMatchHandler : IRequestHandler<CancelMatch, int> {
  public Task<int> Handle(CancelMatch request, CancellationToken ct) => Task.FromResult(0);
}
public class GoalScoredHandler : INotificationHandler<GoalScored> {
  public Task Handle(GoalScored notification, CancellationToken ct) => Task.CompletedTask;
}
public class SeasonController {
  private readonly IMediator _mediator;
  private readonly Whistle _whistle;
  public SeasonController(IMediator mediator, Whistle whistle) { _mediator = mediator; _whistle = whistle; }
  public async Task<int> Play(PlayMatch home, PlayMatch away, CancellationToken ct) {
    var a = await _mediator.Send(home, ct);
    _whistle.Send(ct);
    return a + await _mediator.Send(away, ct);
  }
  public async Task<int> Either(PlayMatch home, CancelMatch away, CancellationToken ct) {
    var a = await _mediator.Send(home, ct);
    return a + await _mediator.Send(away, ct);
  }
  public async Task<int> Unhandled(PlayMatch home, Whistle spare, CancellationToken ct) {
    var a = await _mediator.Send(home, ct);
    await _mediator.Send(spare, ct);
    return a;
  }
  public async Task Score(int n, Whistle spare, CancellationToken ct) {
    await _mediator.Publish(new GoalScored(n), ct);
    var last = new GoalScored(n);
    await _mediator.Publish(last, ct);
    await _mediator.Publish(spare, ct);
  }
}
`,
  "rb/report.rb": `class Report
  def self.for_club(id)
    { goals: id }
  end

  def self.rank(id)
    id
  end
end
`,
  "rb/spec/report_spec.rb": `RSpec.describe Report do
  it "reads two clubs" do
    expect(described_class.for_club(1)[:goals]).to eq(1)
    expect(described_class.for_club(2)[:goals]).to eq(2)
  end

  it "compares two ranks" do
    expect(described_class.rank(1) <=> described_class.rank(2)).to eq(-1)
  end
end
`,
  "kt/Bay.kt": `package com.example.garage
class Mechanic { fun hours(n: Int): Int { return n } }
class Garage(private val mechanic: Mechanic) {
  fun review(all: List<Int>, day: Int, stranger: org.other.Stranger) {
    mechanic.hours(1)
    stranger.hours(4)
    when (day) {
      1 -> stranger.hours(2)
      2 -> mechanic.hours(3)
    }
    all.map { n -> stranger.hours(n) }
  }
}
`,
  "java/Bench.java": `package com.example.league;
import java.util.List;
class Bootroom { int boots(int n) { return n; } }
class Kitroom { int boots(int n) { return n; } Kitroom of(int n) { return this; } }
class Dugout {
  private final Kitroom kitroom = new Kitroom();
  List<Integer> twice(List<Bootroom> home, List<Bootroom> away) {
    List<Integer> a = home.stream().map(k -> k.boots(1)).toList();
    int b = kitroom.of(2).boots(2);
    return away.stream().map(k->k.boots(3)).toList();
  }
}
`,
  "java/PitchTest.java": `package com.example.league;
class PitchTest {
  Glove glove = new Glove();
  void reuse() {
    check(glove.goals(1));
    Stepper.create(glove.goals(2))
      .expect(3)
      .goals();
  }
  int over(int a) { return glove.goals(a); }
  int over(int a, int b) { return over(a) + over(b); }
}
`,
  "java/Pitch.java": `package com.example.league;
class Glove {
  int goals(int n) { return n; }
  static int count(int n) { return n; }
}
class Pitch {
  int review(Glove keeper, Stranger stranger) {
    int a = keeper.goals(1);
    int b = stranger.goals(2);
    int c = Tally.count(3) + Glove.count(4);
    return keeper.goals(5);
  }
}
`,
  "py/bench.py": `class Bench:
    def goals(self, n):
        return n


class Stand:
    def __init__(self, bench: Bench):
        self.bench = bench

    def goals(self, n):
        return self.bench.goals(n)


def review(keeper: Bench, stranger):
    keeper.goals(1)
    stranger.goals(2)
    keeper.goals(3)
    stranger.goals(4)
`,
  "cpp/whistle.cpp": `struct Whistle {
  int blow(int n) { return n; }
  static int make(int n) { return n; }
};
int review(Whistle* keeper, Stranger* stranger) {
  keeper->blow(1);
  stranger->blow(2);
  Tally::make(3);
  Whistle::make(4);
  return keeper->blow(5);
}
`,
};

describe("a sequence draws the calls the analysis linked", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles(FILES);
  }, 60_000);
  afterAll(() => scan?.done());

  /** The lines the calls of a function are drawn at, by callee. */
  const drawn = async (file: string, symbol: string) => {
    const { sources } = await sequenceReading(scan.root, [file], analysisReader(scan.out));
    const src = sources.get(file)!;
    const links = scan.summary.symbolLinks.filter((l) => l.sourceFile === file && l.sourceSymbol === symbol && l.relation !== "reference" && !l.navigational);
    return callsInRunOrder(src, src.functions.get(symbol)!, symbol, links).map((c) => `${c.link.targetSymbol}@${Math.floor(c.pos / 100000)}`);
  };

  it.each([
    ["a With block over another object", "vb/Stand.vb", "Stand.Review", ["Keeper.Goals@10"]],
    ["another receiver, however often it is called", "ts/stand.ts", "review", ["Keeper.goals@3", "Keeper.goals@6"]],
    ["another receiver of the same line", "ts/stand.ts", "oneLine", ["Keeper.goals@9", "Keeper.goals@9"]],
    ["what the call of the name gave", "js/Bench.jsx", "Bench.cool", ["dropPlayer@11"]],
    ["a type the project does not declare", "java/Pitch.java", "Pitch.review", ["Glove.goals@8", "Glove.count@10", "Glove.goals@11"]],
    ["an untyped parameter", "py/bench.py", "review", ["Bench.goals@15", "Bench.goals@17"]],
    ["a pointer and a static member", "cpp/whistle.cpp", "review", ["Whistle.blow@6", "Whistle.make@9", "Whistle.blow@10"]],
  ])("leaves out a call on %s", async (_what, file, symbol, expected) => {
    expect(await drawn(file, symbol)).toEqual(expected);
  });

  it.each([
    ["ts/stand.ts", "Garage.goals", ["Keeper.goals@14"]],
    ["ts/stand.ts", "Garage.climb", ["Garage.climb@17"]],
    ["py/bench.py", "Stand.goals", ["Bench.goals@11"]],
    ["java/PitchTest.java", "PitchTest.over(int,int)", ["PitchTest.over(int)@11", "PitchTest.over(int)@11"]],
    ["ts/coach.ts", "mix", ["goals@22", "Keeper.goals@24", "goals@25"]],
  ])("takes no declaration for a call: %s %s", async (file, symbol, expected) => {
    expect(await drawn(file, symbol)).toEqual(expected);
  });

  it.each([
    ["an arrow function of the name", "ts/coach.ts", "Coach.goals", ["Keeper.goals@7", "Keeper.goals@9"]],
    ["a generic method of the name", "ts/coach.ts", "Scout.goals", ["Keeper.goals@16", "Keeper.goals@17"]],
    ["the row of a chain that ends in the name lines below", "java/PitchTest.java", "PitchTest.reuse", ["Glove.goals@5", "Glove.goals@6"]],
    ["a namesake in other letter case", "go/rank.go", "review", ["count@7", "Count@8", "count@8", "check@8"]],
    ["a type argument of the name", "cs/ClubReader.cs", "ClubReader.Load", ["Club.Club@5", "Club.Club@6"]],
    ["the name its member is bound to", "js/Bench.jsx", "Bench.warm", ["dropPlayer@6", "dropPlayer@8"]],
    ["an index of its result", "rb/spec/report_spec.rb", "Report › reads two clubs", ["Report.for_club@3", "Report.for_club@4"]],
    ["an operator on its result", "rb/spec/report_spec.rb", "Report › compares two ranks", ["Report.rank@8", "Report.rank@8"]],
    ["the arrow of a lambda", "java/Bench.java", "Dugout.twice", ["Bootroom.boots@8", "Kitroom.of@9", "Kitroom.boots@9", "Bootroom.boots@10"]],
    ["the arrow of a branch", "kt/Bay.kt", "Garage.review", ["Mechanic.hours@5", "Mechanic.hours@9"]],
  ])("keeps a call beside %s", async (_what, file, symbol, expected) => {
    expect(await drawn(file, symbol)).toEqual(expected);
  });

  it("draws a call told apart by its argument alone at its own link", async () => {
    expect((await drawn("ts/board.ts", "play")).filter((c) => c.startsWith("show"))).toEqual(["showGoal@10", "showCard@11"]);
  });

  it.each([
    ["the message is a parameter", "Play", ["PlayMatchHandler.Handle@20", "PlayMatchHandler.Handle@22"]],
    ["the type of the message tells two apart", "Either", ["PlayMatchHandler.Handle@25", "CancelMatchHandler.Handle@26"]],
    ["another message has no handler", "Unhandled", ["PlayMatchHandler.Handle@29"]],
    ["the message was built on a line before", "Score", ["GoalScoredHandler.Handle@34", "GoalScoredHandler.Handle@36"]],
  ])("draws a dispatch at its own call where %s", async (_what, method, expected) => {
    expect((await drawn("cs/SeasonController.cs", `SeasonController.${method}`)).filter((c) => c.includes(".Handle@"))).toEqual(expected);
  });

  it("draws a construction whose row holds less than it writes", async () => {
    expect(await drawn("rb/pitch.rb", "Season.open")).toEqual(["Stadium.initialize@13", "Stadium.initialize@14", "Stadium.seats@14", "Stadium.seats@15"]);
  });

  it("a one-line function has a span, unless another one shares its line", async () => {
    const file = "dart/bench.dart";
    expect(await drawn(file, "Bench.warm")).toEqual(["Glove.goals@9", "Glove.goals@9"]);
    const { sources } = await sequenceReading(scan.root, [file], analysisReader(scan.out));
    expect([...sources.get(file)!.functions.keys()].sort()).toEqual(["Bench.warm", "Glove.goals"]);
  });

  it("a call on `keeper` is none on `new_keeper`", async () => {
    expect(await drawn("py/season.py", "season")).toEqual(["Player@7", "Player.goals@11"]);
  });

  it("leaves a call only a nested function makes to that function", async () => {
    expect(await drawn("ts/stand.ts", "outer")).toEqual(["Keeper.goals@21", "outer.inner@25"]);
  });

  it("draws each call of a chain at its own name, past the brackets before it", async () => {
    expect(await drawn("ts/stand.ts", "sew")).toEqual(["Kit@28", "Kit.dye@29", "Kit.stitch@30"]);
  });

  it("the diagram holds one step for the one linked call", async () => {
    const file = "vb/Stand.vb";
    const { frames, sources } = await sequenceReading(scan.root, [file], analysisReader(scan.out));
    const text = buildSequence(scan.summary, { file, symbol: "Stand.Review", title: "review" }, { frames, sources });
    expect(text.match(/->>\w+: Goals\(\)/g)).toHaveLength(1);
  });
});

describe("callsInRunOrder", () => {
  const row = (name: string, line: number, extra: Partial<CallInfo> = {}): CallInfo => ({ name, kind: "internal", target: null, line, ...extra });
  const link = (callName: string, sourceLine: number, extra: Partial<SymbolLink> = {}): SymbolLink =>
    ({ sourceFile: "a.ts", sourceSymbol: "review", sourceLine, callName, targetFile: "b.ts", targetSymbol: "Keeper.goals", targetLine: 1, confidence: "EXTRACTED", relation: "calls", ...extra }) as SymbolLink;
  const lines = (text: string, calls: CallInfo[] | undefined, links: SymbolLink[], nested: RecordedBody[] = []): number[] => {
    const own = text.split("\n");
    const src: FileSource = { lines: own, functions: new Map(), ...(calls ? { bodies: [{ symbol: "review", name: "review", line: 1, endLine: own.length, calls }, ...nested] } : {}) };
    return callsInRunOrder(src, { line: 1, endLine: own.length }, "review", links).map((c) => Math.floor(c.pos / 100000));
  };
  /** The same with the callee, and the column where asked. */
  const steps = (text: string, calls: CallInfo[], links: SymbolLink[], nested: RecordedBody[] = [], columns = false): string[] => {
    const own = text.split("\n");
    const src: FileSource = { lines: own, functions: new Map(), bodies: [{ symbol: "review", name: "review", line: 1, endLine: own.length, calls }, ...nested] };
    return callsInRunOrder(src, { line: 1, endLine: own.length }, "review", links).map((c) => `${Math.floor(c.pos / 100000)}${columns ? `:${c.pos % 100000}` : ""} ${c.link.targetSymbol}`);
  };
  const body = "function review() {\n  keeper.goals(1);\n  keeper.goals(2);\n  other.goals(3);\n}";

  it("draws every site written like the link where the analysis has no rows for the function", () => {
    expect(lines(body, undefined, [link("keeper.goals", 2)])).toEqual([2, 3]);
    expect(lines(body, [], [link("keeper.goals", 2)])).toEqual([2, 3]);
  });

  it("a site no row speaks of is another call where it is written otherwise: the front end records none for a name it takes for a library's", () => {
    expect(lines(body, [row("keeper.goals", 2)], [link("keeper.goals", 2)])).toEqual([2, 3]);
    expect(lines(body, [row("keeper.goals", 2), row("other.goals", 4)], [link("keeper.goals", 2)])).toEqual([2, 3]);
  });

  it("a row without a column decides nothing where its line holds two calls of the name written otherwise", () => {
    const text = "function review() {\n  a[0].keeper.goals(1); b[0].keeper.goals(2);\n}";
    expect(lines(text, [row("goals", 2)], [link("keeper.goals", 9)])).toEqual([2, 2]);
  });

  it("a link spelled otherwise than its row stands for it", () => {
    expect(lines(body, [row("this.keeper.goals", 2), row("other.goals", 4)], [link("Keeper.goals", 2)])).toEqual([2, 3]);
  });

  it("a link kept for one of two spellings of a call stands for both", () => {
    const text = "function review() {\n  keeper?.goals(1);\n  keeper!.goals(2);\n}";
    expect(lines(text, [row("keeper?.goals", 2), row("keeper!.goals", 3)], [link("keeper?.goals", 2)])).toEqual([2, 3]);
  });

  it("a link kept for one of two letter cases of a receiver stands for both", () => {
    const text = "function review() {\n  keeper.goals(1);\n  Keeper{}.goals(2);\n}";
    expect(lines(text, [row("keeper.goals", 2), row("Keeper{}.goals", 3)], [link("Keeper.goals", 3)])).toEqual([2, 3]);
    const links = [link("Keeper.goals", 3), link("club.bench(2).goals", 9, { targetSymbol: "Bench.goals" })];
    expect(lines(text, [row("keeper.goals", 2), row("Keeper{}.goals", 3)], links).filter((l) => l < 9)).toEqual([2, 3]);
  });

  it("draws a call again beside a link of its name on another receiver", () => {
    const text = "function review() {\n  keeper.goals(1);\n  club.bench(2).goals(3);\n  keeper.goals(4);\n  other.goals(5);\n}";
    const links = [link("keeper.goals", 2), link("club.bench(2).goals", 3, { targetSymbol: "Bench.goals" })];
    expect(lines(text, undefined, links)).toEqual([2, 3, 4]);
    // Two rows of one spelling, one of them unresolved: the third site is not decided by its row, but by its text.
    expect(lines(text, [row("keeper.goals", 2, { receiverType: "Keeper" }), row("club.bench(2).goals", 3), row("keeper.goals", 9)], links)).toEqual([2, 3, 4]);
  });

  it("a row of a linked row's name is left out only where it states another callee", () => {
    const at = (extra: Partial<CallInfo>) => lines(body, [row("keeper.goals", 2, { receiverType: "Keeper" }), row("keeper.goals", 3, extra), row("other.goals", 4)], [link("keeper.goals", 2)]);
    // The linker keeps one link per name and target, so the second row may have been linked as well.
    expect(at({})).toEqual([2, 3]);
    expect(at({ receiverUntyped: true, receiverType: "Keeper" })).toEqual([2, 3]);
    // A nearer `keeper` of no known type states no callee.
    expect(at({ receiverUntyped: true })).toEqual([2, 3]);
    for (const other of [{ receiverType: "Stranger" }, { receiverRebound: true }, { boundLocally: true }] as const) expect(at(other)).toEqual([2]);
  });

  it.each([
    [[2, 3], "Fault", "error::Fault"],
    [[2, 3], "Fault", "league.error.Fault"],
    [[2, 3], "Box<Keeper>", "Box<Coach>"],
    [[2, 3], "Map<league.Club, Keeper>", "Map<Club, Keeper>"],
    [[2], "error::Fault", "league::Fault"],
    [[2], "Fault", "DefaultFault"],
    [[2], "List<Keeper>", "List<Coach>"],
  ])("draws %j for receivers of the types %s and %s", (expected, one, two) => {
    const at = lines(body, [row("keeper.goals", 2, { receiverType: one }), row("keeper.goals", 3, { receiverType: two }), row("other.goals", 4)], [link("keeper.goals", 2, one.startsWith("Box") ? { targetSymbol: "Box.goals" } : {})]);
    expect(at).toEqual(expected);
  });

  it("a site reaching what its argument names draws that link, and no site handed something else does", () => {
    const text = "function review() {\n  show(new CardShown());\n  show(new GoalScored(1));\n  show(\n    new CardShown(),\n  );\n  show(new Whistle());\n}";
    const links = [link("show(GoalScored)", 3, { targetSymbol: "Board.goal" }), link("show(CardShown)", 2, { targetSymbol: "Board.card" })];
    expect(steps(text, [row("show", 2), row("CardShown", 2)], links)).toEqual(["2 Board.card", "3 Board.goal", "4 Board.card"]);
    expect(steps(text, [row("show", 2)], links.slice(0, 1))).toEqual(["3 Board.goal"]);
    // A name says nothing of what it holds.
    expect(steps("function review() {\n  const shown = new CardShown();\n  show(shown);\n}", [row("show", 3)], links.slice(1))).toEqual(["3 Board.card"]);
  });

  it.each([
    // A variable, a member and a result may hold what the link names, whatever stands beside them.
    ["shown, options", 2], ["$shown, [], true", 2], ["this.last", 2], ["$this->make(n), ct", 2], ["Bench.Last, ct", 2], ["(shown), new Options()", 2], ["request.ToCard(new Whistle())", 2],
    // A value written in place is itself.
    ["new CardShown(2), ct", 2], ["n > 1 ? new CardShown(2) : last", 2], ["App\\CardShown::class", 2],
    ["new GoalScored(2), ct", 1], ["(new GoalScored(2)).loud()", 1], ["event: new GoalScored(2)", 1], ["GoalScored::class", 1], ["GoalScored.class, ct", 1],
  ])("reads what a call is handed: show(%s) is drawn as %j calls", (handed, count) => {
    const text = `function review() {\n  show(new CardShown(1));\n  show(${handed});\n}`;
    expect(steps(text, [row("show", 2)], [link("show(CardShown)", 2, { targetSymbol: "Board.card" })])).toHaveLength(count);
  });

  it("a constant another one is handed for tells the calls apart", () => {
    const at = (handed: string) => lines(`function review() {\n  run(Jobs.Clean);\n  run(${handed});\n}`, [row("run", 2)], [link("run(${Jobs.Clean})", 2)]);
    expect(at("Jobs.Clean")).toEqual([2, 3]);
    expect(at("this.job")).toEqual([2, 3]);
    expect(at("Jobs.Wash")).toEqual([2]);
  });

  it("a link standing where its message was made, on a line without a call of the name, is a call elsewhere", () => {
    const text = "function review() {\n  const shown = new CardShown(1);\n  bus.show(shown);\n  horn.show(2);\n  bus.show(other);\n}";
    const links = [link("show(CardShown)", 2, { targetSymbol: "Board.card" })];
    const at = (...kinds: string[][]) => lines(text, kinds.map((argKinds, i) => row(["bus.show", "horn.show", "bus.show"][i]!, i + 3, argKinds.length ? { argKinds } : {})), links);
    // The kinds of the arguments tell: `horn` is another object, and `other` of `bus` may be one.
    expect(at(["league.CardShown"], ["int"], [])).toEqual([3, 5]);
    // Nothing tells which.
    expect(at([], [], [])).toEqual([3, 4, 5]);
    // The construction broken over lines stands on the line of its argument.
    const broken = "function review() {\n  bus.show(\n    new CardShown(1),\n  );\n  bus.show(new GoalScored(1));\n}";
    expect(lines(broken, [row("bus.show", 2), row("bus.show", 5)], [link("show(CardShown)", 3)])).toEqual([2]);
  });

  it("a link on a line without a row of its name is that line's call, and leaves rows elsewhere undecided", () => {
    const text = "function review() {\n  each(first, saves);\n  each(rest, cards);\n  each(all, saves);\n}";
    const links = [link("each", 2, { targetSymbol: "saves" }), link("each", 3, { targetSymbol: "cards" })];
    expect(steps(text, [row("each", 2, { column: 2 })], links)).toEqual(["2 saves", "3 cards"]);
    // A request to a route that ends like the call is no call of the name.
    const request = [link("each", 2, { targetSymbol: "each" }), link("GET /clubs/each/{id}", 4, { targetSymbol: "route" })];
    expect(steps(text, [row("each", 2, { column: 2 })], request).filter((c) => c.endsWith("each"))).toEqual(["2 each", "3 each", "4 each"]);
  });

  it("tells a call apart from one its receiver is called in", () => {
    const text = 'function review() {\n  ticket.stamp(1);\n  ticket.stamp(2);\n  ticket("b").stamp(3);\n  ticket.stamp(4);\n}';
    const links = [link("ticket.stamp", 2, { targetSymbol: "Ticket.stamp" }), link("ticket().stamp", 4, { targetSymbol: "Stub.stamp" })];
    expect(steps(text, [row("ticket.stamp", 2), row("ticket().stamp", 4)], links)).toEqual(["2 Ticket.stamp", "3 Ticket.stamp", "4 Stub.stamp", "5 Ticket.stamp"]);
    const cast = "function review() {\n  ((Keeper)bench[0]).goals(1);\n  ((Coach)bench[1]).goals(2);\n  ((Keeper)bench[0]).goals(3);\n}";
    expect(lines(cast, [row("((Keeper)bench[0]).goals", 2), row("((Coach)bench[1]).goals", 3)], [link("((Keeper)bench[0]).goals", 2)])).toEqual([2, 4]);
  });

  it("reads the declaration behind a call of its name on one line, not a call in a condition", () => {
    const nested: RecordedBody = { symbol: "review.goals", name: "goals", line: 2, endLine: 2, calls: [] };
    const at = (text: string, bodies = [nested]) => steps(`function review() {\n${text}\n}`, [row("goals", 2, { column: 2 })], [link("goals", 2, { targetSymbol: "review.goals" })], bodies, true);
    expect(at("  goals(1); function goals(n) { return n; } goals(2);")).toEqual(["2:2 review.goals", "2:44 review.goals"]);
    expect(at("  ok ? goals(1) : tie(() => { goals(2); }); function goals(n) { return n; }", [nested, { ...nested, symbol: "rest.goals" }])).toEqual(["2:7 review.goals", "2:30 review.goals"]);
  });

  it.each([
    // The name before its parameters is the declaration's, whatever stands before it.
    "fun List<Club>.goals(n) {", "Club<T>::goals(n) {", "func (k *goals[T]) goals(n) {", "goals goals(n) {", "def goals(n):", "procedure TClub.goals(n)", "goals = function goals(n) {", "goals: async function* goals(n) {", "goals = memo<Club>(function goals(n) {",
    // Named otherwise, so the first `goals(` is a call.
    "goals = (n) => {", "goals = memo(() => {", "goals: async (n) => {", "goals<T extends Club>(n) {", "func goals[T any](n) {", "goals := func(n) {", 'it("goals", () => {', "def goals", "def goals do",
  ])("tells the declared name from the first call of the name: %s", (head) => {
    const nested: RecordedBody = { symbol: "Keeper.goals", name: "goals", line: 1, endLine: 3, calls: [] };
    expect(lines(`${head}\n  a(1); keeper.goals(2);\n}`, [row("a", 2)], [link("keeper.goals", 9)], [nested])).toEqual([2]);
  });

  it("a chain's row, or a value handed on, is no other call of its line", () => {
    const chain = "function review() {\n  keeper.goals(1);\n  keeper.goals(2).goals('(').goals(4);\n}";
    expect(lines(chain, [row("keeper.goals", 2, { column: 2 }), row("keeper.goals().goals().goals", 3, { column: 2 })], [link("keeper.goals", 2)])).toEqual([2, 3]);
    const value = "function review() {\n  keeper.goals(1);\n  same(other.goals, keeper.goals(2));\n}";
    expect(lines(value, [row("keeper.goals", 2, { column: 2 }), row("other.goals", 3, { column: 7, passed: "argument" })], [link("keeper.goals", 2)])).toEqual([2, 3]);
  });

  it("reads the receiver after a colon, an arrow and a comparison", () => {
    const text = "function review() {\n  keeper.goals(1);\n  return { best: keeper.goals(2), later: () => keeper.goals(3), more: 1 > keeper.goals(4), rest: () => other.goals(5) };\n}";
    const links = [link("keeper.goals", 2), link("club.bench().goals", 10, { targetSymbol: "Bench.goals" })];
    expect(lines(text, [row("keeper.goals", 2), row("other.goals", 9)], links).filter((l) => l < 9)).toEqual([2, 3, 3, 3]);
  });

  it("a statement handed a block is a call, a member of an object literal is none", () => {
    const text = (before: string) => `function review() {\n  keeper.goals(1);\n  goals(2);\n  ${before}\n  goals(3) {\n    a();\n  }\n}`;
    const read = (before: string) => lines(text(before), [row("keeper.goals", 2), row("goals", 3)], [link("keeper.goals", 2), link("goals", 3, { targetSymbol: "goals" })]);
    expect(read("tie();")).toEqual([2, 3, 5]);
    expect(read("return {")).toEqual([2, 3]);
  });

  it("a link of a row's name on a line without such a row leaves the row undecided", () => {
    const text = "function review() {\n  submit(keeper);\n  keeper.goals(1);\n  keeper.goals(2);\n}";
    expect(lines(text, [row("submit", 2), row("keeper.goals", 3)], [link("keeper.goals", 2)])).toEqual([3, 4]);
  });

  it.each([
    // The link's name leaves the start of the receiver out, or resolves it.
    [[2, 3], "this.board.keeper.goals(1);\n  this.board.keeper.goals(2);", "keeper.goals"],
    [[2, 3], "described_class.goals(1);\n  described_class.goals(2);", "Keeper.goals"],
    // A call without parentheses is no site, but shows how its name is written.
    [[3], "let(:best) { described_class.goals }\n  described_class.goals(2);", "Keeper.goals"],
    [[3, 4], "best = 1;\n  league.Keeper.goals(2);\n  Keeper.goals(3);", "Keeper.goals"],
    // A class has its member whatever its type arguments are.
    [[2, 3], "Shelf<Glove>.goals(1);\n  Shelf<Box<Shirt>>.goals(2);", "goals"],
    // Another receiver or class is another call.
    [[2], "described_class.goals(1);\n  Coach.goals(2);", "Keeper.goals"],
    [[2], "keeper.goals(1);\n  bench.newkeeper.goals(2);", "keeper.goals"],
    [[2], "keeper.goals(1);\n  List<keeper>.goals(2);", "keeper.goals"],
    [[2], "keeper.goals(1);\n  override fun goals(n) {", "keeper.goals"],
    // A receiver that is not read says nothing.
    [[2, 3], "Keeper{}.goals(1);\n  Keeper{best: 1}.goals(2);", "Keeper.goals"],
  ])("draws %j of the sites no row speaks of: %s", (expected, calls, name) => {
    expect(lines(`function review() {\n  ${calls}\n}`, [row("tie", 1)], [link(name, 2)])).toEqual(expected);
  });

  it("a name with a block after it is the call of the one function linked, and of neither of two", () => {
    const text = "function review() {\n  row(1);\n  Column {\n    row(2) { tie() }\n  }\n}";
    expect(lines(text, [row("row", 2)], [link("row", 2)])).toEqual([2, 4]);
    expect(lines(text, [row("row", 2), row("shirt.row", 9)], [link("row", 2), link("shirt.row", 9, { targetSymbol: "Shirt.row" })])).toEqual([2, 9]);
  });

  it("draws each call of a chain once, its receiver typed or written over lines", () => {
    const parts = ["Sheet<Card>.fresh().with(1).with", "Sheet<Card>.fresh().with(1).with(2).with", "Sheet<Card>.fresh().with"];
    const at = (text: string) => steps(text, parts.map((name) => row(name, 2, { column: 2 })), parts.map((name) => link(name, 2)), [], true);
    expect(at("function review() {\n  Sheet<Card>.fresh().with(1).with(2).with(3);\n}")).toEqual(["2:22 Keeper.goals", "2:30 Keeper.goals", "2:38 Keeper.goals"]);
    expect(at("function review() {\n  Sheet<Card>.fresh()\n    .with(1)\n    .with(2)\n    .with(3);\n}")).toEqual(["3:5 Keeper.goals", "4:5 Keeper.goals", "5:5 Keeper.goals"]);
  });

  it.each([
    ["written alike", 'keep(kit.of("boot").wash(1), kit.of("glove").wash(2));', ['kit.of("boot").wash', 'kit.of("glove").wash'], ["2:22 Keeper.goals", "2:47 Keeper.goals"]],
    ["of a chain too long to compare", `sheet\n    .with("${"a".repeat(3000)}")\n    .with("${"b".repeat(3000)}")\n    .with(3);`, ["sheet.with(1).with(2).with", "sheet.with(1).with", "sheet.with"], ["3:5 Keeper.goals", "4:5 Keeper.goals", "5:5 Keeper.goals"]],
  ])("draws each of several calls %s once", (_what, calls, names, expected) => {
    const text = `function review() {\n  ${calls}\n}`;
    expect(steps(text, names.map((name) => row(name, 2, { column: 2 })), names.map((name) => link(name, 2)), [], true)).toEqual(expected);
  });

  it("the row of a call by a computed name is not the row of the call that computes it", () => {
    const text = "function review() {\n  club.{self::nameOf(1)}(a);\n  club.{self::nameOf(2)}(b);\n}";
    const rows = [row("self::nameOf", 2, { column: 8 }), row("club.self::nameOf(2)", 3, { column: 2 })];
    expect(lines(text, rows, [link("self.nameOf", 2, { targetSymbol: "Board.nameOf" })])).toEqual([2, 3]);
  });

  it.each<[string, string, [string, string, number?][], string[]]>([
    ["a call with type arguments ends its chain", "squad.keep(1)\n    .load<Club>(2);", [["squad.keep", "Squad.keep"], ["squad.keep(1).load", "Squad.load"]], ["Squad.keep", "Squad.load"]],
    ["a call without parentheses starts one", "Stadium.seats.rows(1);", [["Stadium.seats.rows", "Seats.rows"], ["Stadium.seats", "Stadium.seats"]], ["Stadium.seats", "Seats.rows"]],
    ["its next call is handed another one", "Stadium.seats.rows(Pitch.rows(1));", [["Stadium.seats.rows", "Seats.rows"], ["Pitch.rows", "Pitch.rows"], ["Stadium.seats", "Stadium.seats"]], ["Stadium.seats", "Pitch.rows", "Seats.rows"]],
    ["that one stands on a line of its own", "Stadium.seats.rows(\n    Pitch.rows(1),\n  );", [["Stadium.seats.rows", "Seats.rows"], ["Pitch.rows", "Pitch.rows", 3], ["Stadium.seats", "Stadium.seats"]], ["Stadium.seats", "Pitch.rows", "Seats.rows"]],
    ["two of them stand in one", "squad.keep(1).load<Club>(2).best<Player>(3);", [["squad.keep(1).load(2).best", "Squad.best"], ["squad.keep(1).load", "Squad.load"], ["squad.keep", "Squad.keep"]], ["Squad.keep", "Squad.load", "Squad.best"]],
    ["another chain on the line says nothing of it", "Stadium.seats; Pitch.rows(1);", [["Stadium.seats", "Stadium.seats"], ["Pitch.rows", "Pitch.rows"]], ["Pitch.rows", "Stadium.seats"]],
  ])("keeps the order of a chain where %s", (_what, call, chain, expected) => {
    const text = `function review() {\n  ${call}\n}`;
    expect(steps(text, chain.map(([name, , line = 2]) => row(name, line, { column: 2 })), chain.map(([name, targetSymbol, line = 2]) => link(name, line, { targetSymbol }))).map((step) => step.split(" ")[1])).toEqual(expected);
  });

  it("the row of a chain stands on the line of its first member, not of its receiver", () => {
    const text = "function review() {\n  self\n    .board\n    .open(1);\n  self\n    .bench\n    .open(2);\n}";
    const calls = [["board.open", 3], ["bench.open", 6]] as const;
    const read = steps(text, calls.map(([name, line]) => row(name, line, { column: 5 })), calls.map(([name, line]) => link(name, line, { targetSymbol: name })), [], true);
    expect(read).toEqual(["4:5 board.open", "7:5 bench.open"]);
  });

  it("a dispatch in a chain broken over lines stands at its own call, each time", () => {
    const text = "function review() {\n  await bus\n    .send(new PlayMatch(1));\n  await bus\n    .send(new PlayMatch(2));\n  bus.close();\n}";
    const rows = [row("bus.send", 2, { column: 8, argKinds: ["PlayMatch"] }), row("PlayMatch", 3), row("bus.close", 6)];
    const links = [link("send(PlayMatch)", 3, { targetSymbol: "PlayMatchHandler.handle" }), link("bus.close", 6, { targetSymbol: "Bus.close" })];
    expect(steps(text, rows, links)).toEqual(["3 PlayMatchHandler.handle", "5 PlayMatchHandler.handle", "6 Bus.close"]);
  });

  it("a dispatch drawn at one call leaves the other calls of its sender to another message", () => {
    const text = "function review(play) {\n  bus.send(play);\n  bus.send(new StopMatch(1));\n}";
    const links = [link("send(PlayMatch)", 1, { targetSymbol: "PlayMatchHandler.handle" }), link("send(StopMatch)", 3, { targetSymbol: "StopMatchHandler.handle" })];
    expect(steps(text, [row("bus.send", 2, { argKinds: ["play"] })], links)).not.toContain("2 StopMatchHandler.handle");
  });

  it("two functions of one symbol share their links, so their rows too", () => {
    const text = "function review() {\n  keeper.goals(1);\n}";
    const twin: RecordedBody = { symbol: "review", name: "review", line: 8, endLine: 10, calls: [row("keeper.goals", 9)] };
    expect(lines(text, [row("keeper.goals", 2)], [link("keeper.goals", 9)], [twin])).toEqual([2]);
  });
});
