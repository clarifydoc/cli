import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { basename, dirname, join } from "path";
import type { FileAnalysis, ProjectAnalysis } from "../types/analysis.js";
import { analyze } from "./analyzer.js";
import { declarationsAbove, inheritanceIndex, overridesBelow, overridesOfMethods, type OverrideRow } from "./overrides.js";
import { loadReportSummary } from "./report-payload.js";

/** Hierarchies whose classes write the overloads of one name in another order than the type above them. */
const FILES: Record<string, string> = {
  "referee/Whistle.java": `package referee;
public interface Whistle {
  void blow(int seconds);
  void blow(String reason);
  default void blow() {}
}
`,
  "referee/Referee.java": `package referee;
public class Referee implements Whistle {
  public void blow() {}
  public void blow(String reason) {}
  public void blow(int seconds) {}
}
`,
  "referee/HeadReferee.java": `package referee;
public class HeadReferee extends Referee {
  public void blow(String reason, boolean loud) {}
  @Override public void blow(int seconds) {}
}
`,
  "league/Rules.java": `package league;
public interface Rules {
  static Rules of(int minutes) { return new HomeRules(); }
  int minutes(int half);
}
`,
  "league/HomeRules.java": `package league;
public class HomeRules implements Rules {
  public static Rules of(int minutes) { return new HomeRules(); }
  public int minutes(int half) { return 45; }
}
`,
  "garage/Bay.cs": `namespace Garage;
public interface IBay {
  object Take();
  T Take<T>();
}
public class Bay : IBay {
  public T Take<T>() { return default; }
  public object Take() { return null; }
}
`,
  "coach/coach.py": `from typing import overload


class Coach:
    def pick(self, a):
        return a


class HeadCoach(Coach):
    @overload
    def pick(self, a: int) -> int: ...
    @overload
    def pick(self, a: str) -> str: ...
    def pick(self, a):
        return a
`,
  "kick/Kicker.swift": `protocol Kicker {
  func kick(at goal: Int)
  func kick(to player: String)
}
extension Kicker {
  func kick(to player: String) {}
}
class Striker: Kicker {
  func kick(to player: String) {}
  func kick(at goal: Int) {}
}
`,
  "card/Card.cs": `using Count = System.Int32;
namespace Card;
public class Booking {
  public virtual void Show(int minute) {}
  public virtual void Show(string reason) {}
}
public class RedCard : Booking {
  public override void Show(string reason) {}
  public override void Show(Count minute) {}
  public void Show(Player player) {}
}
public class YellowCard : Booking {
  public override void Show(Count minute) {}
}
public class Desk {
  public void Handle(Report message) {}
}
public class MatchDesk : Desk {
  public void Handle(GoalEvent message) {}
  public void Handle(CardEvent message) {}
}
`,
  "seat/Board.java": `package seat;
public interface Board {
  void set(int value);
  void set(String value);
  void set(double value);
}
interface NumberBoard extends Board {
  void set(Number value);
}
class Row {
  void take(int seat) {}
  void take(String name) {}
}
class LongRow extends Row {
  @Override void take(String name) {}
  void take(SeatKind seat) {}
}
`,
  "kick/Penalty.swift": `typealias Count = Int
class Penalty {
  func take(_ seconds: Int) {}
  func take(_ corner: String) {}
}
class Panenka: Penalty {
  override func take(_ count: Count) {}
}
`,
  "rule/Rule.java": `package rule;
public class Rule {
  public void make(Goal goal) {}
}
class NameRule extends Rule {
  @Override public void make(Goal goal) {}
  public void make(String name, Card card) {}
}
`,
  "siren/siren.rs": `pub trait Siren {
    fn wail(&self);
}

fn both_sirens_wail() {
    struct QuietSiren;
    struct LoudSiren;
    impl Siren for QuietSiren {
        fn wail(&self) {}
    }
    impl Siren for LoudSiren {
        fn wail(&self) {}
    }
}
`,
  "siren/horn.py": `from abc import ABC, abstractmethod


class Horn(ABC):
    @property
    @abstractmethod
    def pitch(self): ...

    @pitch.setter
    @abstractmethod
    def pitch(self, value): ...


class LoudHorn(Horn):
    @property
    def pitch(self):
        return 2

    @pitch.setter
    def pitch(self, value):
        self.value = value
`,
};

describe("overrides of an overloaded method", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  const classesOf = async (f: string): Promise<FileAnalysis | null> => JSON.parse(await readFile(join(dir, "out", `${f}.json`), "utf-8").catch(() => "null"));
  const read = async (way: typeof overridesBelow, file: string, symbol: string, links = summary.symbolLinks ?? []) => rowsOf(await way(inheritanceIndex(summary.classGraph), links, file, symbol, classesOf));
  const rowsOf = (rows: OverrideRow[]) => rows.map((r) => `${r.symbol} ${basename(r.file)}:${r.line}`);

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "clarifydoc-overload-rows-"));
    for (const [f, text] of Object.entries(FILES)) {
      await mkdir(dirname(join(dir, "src", f)), { recursive: true });
      await writeFile(join(dir, "src", f), text);
    }
    await analyze({ projectRoot: join(dir, "src"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    summary = await loadReportSummary(join(dir, "out"));
  }, 60_000);
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it("names the overload answering the traced one, once and at its own line, up and down", async () => {
    expect(await read(overridesBelow, "referee/Whistle.java", "Whistle.blow(int)")).toEqual(["Referee.blow(int) Referee.java:5"]);
    expect(await read(overridesBelow, "referee/Whistle.java", "Whistle.blow(String)")).toEqual(["Referee.blow(String) Referee.java:4"]);
    expect(await read(declarationsAbove, "referee/Referee.java", "Referee.blow(int)")).toEqual(["Whistle.blow(int) Whistle.java:3"]);
    expect(await read(declarationsAbove, "referee/HeadReferee.java", "HeadReferee.blow(int)")).toEqual(["Referee.blow(int) Referee.java:5", "Whistle.blow(int) Whistle.java:3"]);
  });

  it("lists nothing for an overload the other class declares no counterpart of", async () => {
    expect(await read(overridesBelow, "referee/Referee.java", "Referee.blow()")).toEqual([]);
    expect(await read(overridesBelow, "referee/Referee.java", "Referee.blow(String)")).toEqual([]);
    expect(await read(declarationsAbove, "referee/HeadReferee.java", "HeadReferee.blow(String,boolean)")).toEqual([]);
  });

  it("lists nothing for a static an interface writes a body for, up or down", async () => {
    expect(await read(overridesBelow, "league/Rules.java", "Rules.of")).toEqual([]);
    expect(await read(declarationsAbove, "league/HomeRules.java", "HomeRules.of")).toEqual([]);
    expect(await read(overridesBelow, "league/Rules.java", "Rules.minutes")).toEqual(["HomeRules.minutes HomeRules.java:4"]);
  });

  it("names every overload that overrides one where the asked name states none", async () => {
    expect(await read(overridesBelow, "referee/Referee.java", "Referee.blow")).toEqual(["HeadReferee.blow(int) HeadReferee.java:4"]);
    expect(await read(overridesBelow, "referee/Whistle.java", "Whistle.blow")).toEqual([
      "Referee.blow() Referee.java:3", "Referee.blow(String) Referee.java:4", "Referee.blow(int) Referee.java:5",
    ]);
  });

  it("keeps two overloads one id spells apart by line", async () => {
    expect(await read(overridesBelow, "garage/Bay.cs", "IBay.Take")).toEqual(["Bay.Take Bay.cs:7", "Bay.Take Bay.cs:8"]);
  });

  it("names the body, not a typing stub above it, in a language with no overloads", async () => {
    expect(await read(overridesBelow, "coach/coach.py", "Coach.pick")).toEqual(["HeadCoach.pick coach.py:14"]);
  });

  it("lists a protocol's requirement above a method, never the default an extension gives", async () => {
    expect(await read(declarationsAbove, "kick/Kicker.swift", "Striker.kick(String)")).toEqual(["Kicker.kick Kicker.swift:3"]);
  });

  it("pairs an overload whose type is spelled through an alias with the requirement left over", async () => {
    expect(await read(declarationsAbove, "card/Card.cs", "RedCard.Show(Count)")).toEqual(["Booking.Show(int) Card.cs:4"]);
    expect(await read(declarationsAbove, "card/Card.cs", "YellowCard.Show")).toEqual(["Booking.Show(int) Card.cs:4"]);
    expect(await read(overridesBelow, "card/Card.cs", "Booking.Show(int)")).toEqual(["RedCard.Show(Count) Card.cs:9", "YellowCard.Show Card.cs:13"]);
    expect(await read(overridesBelow, "card/Card.cs", "Booking.Show(string)")).toEqual(["RedCard.Show(string) Card.cs:8"]);
    expect(await read(declarationsAbove, "card/Card.cs", "RedCard.Show(Player)")).toEqual([]);
    // Two overloads under one name for their parameter: neither is told to be the requirement's.
    expect(await read(overridesBelow, "card/Card.cs", "Desk.Handle")).toEqual([]);
    // Java gives no type a second name, so `SeatKind` is no `int` whatever the parameter is called.
    expect(await read(declarationsAbove, "seat/Board.java", "LongRow.take(SeatKind)")).toEqual([]);
  });

  it("lists every requirement it cannot tell from another only for a method that says it overrides", async () => {
    expect(await read(declarationsAbove, "kick/Penalty.swift", "Panenka.take")).toEqual(["Penalty.take(Int) Penalty.swift:3", "Penalty.take(String) Penalty.swift:4"]);
    expect(await read(declarationsAbove, "seat/Board.java", "NumberBoard.set")).toEqual([]);
    expect(await read(overridesBelow, "seat/Board.java", "Board.set(int)")).toEqual([]);
  });

  it("keeps the overload that fits beside a fan-out link to one taking other arguments", async () => {
    const link = { sourceFile: "rule/Rule.java", sourceSymbol: "Rule.make", sourceLine: 3, callName: "make", targetFile: "rule/Rule.java", targetSymbol: "NameRule.make(String,Card)", targetLine: 7, confidence: "INFERRED", strategy: "implements", relation: "implements" } as never;
    expect(await read(overridesBelow, "rule/Rule.java", "Rule.make", [link])).toEqual(["NameRule.make(Goal) Rule.java:6", "NameRule.make(String,Card) Rule.java:7"]);
    expect(await read(declarationsAbove, "rule/Rule.java", "NameRule.make(Goal)", [link])).toEqual(["Rule.make Rule.java:3"]);
  });

  it("keeps the methods of two types local to one function apart, with no fan-out link to name them", async () => {
    const rows = await read(overridesBelow, "siren/siren.rs", "Siren.wail", []);
    expect(rows.map((r) => r.replace(/^.* /, ""))).toEqual(["siren.rs:9", "siren.rs:12"]);
  });

  it("lists a property once, whichever accessor a fan-out link names", async () => {
    const link = { sourceFile: "siren/horn.py", sourceSymbol: "Horn.pitch", sourceLine: 7, callName: "pitch", targetFile: "siren/horn.py", targetSymbol: "LoudHorn.pitch", targetLine: 16, confidence: "INFERRED", strategy: "implements", relation: "implements" };
    expect(await read(overridesBelow, "siren/horn.py", "Horn.pitch", [link, { ...link, targetLine: 20 }] as never)).toHaveLength(1);
  });

  it("names the line of every fan-out link", async () => {
    const links = (summary.symbolLinks ?? []).filter((l) => l.relation === "implements");
    expect(links.length).toBeGreaterThan(5);
    for (const l of links) {
      expect(await read(overridesBelow, l.sourceFile, l.sourceSymbol)).toContain(`${l.targetSymbol} ${basename(l.targetFile)}:${l.targetLine}`);
      expect(await read(declarationsAbove, l.targetFile, l.targetSymbol)).toContain(`${l.sourceSymbol} ${basename(l.sourceFile)}:${l.sourceLine}`);
    }
  });

  it("judges a changed signature by the overrides of its own overload", async () => {
    const before = new Map([["referee/Whistle.java", (await classesOf("referee/Whistle.java"))!]]);
    const below = await overridesOfMethods(summary.classGraph, summary.symbolLinks ?? [], before, classesOf);
    expect(Object.fromEntries([...below].map(([k, rows]) => [k.replace(/^.*::/, ""), rowsOf(rows)]))).toEqual({
      "Whistle.blow(int)": ["Referee.blow(int) Referee.java:5"],
      "Whistle.blow(String)": ["Referee.blow(String) Referee.java:4"],
      "Whistle.blow()": ["Referee.blow() Referee.java:3"],
    });
  });
});
