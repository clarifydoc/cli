import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { scanFiles, type Scan } from "./scan-testkit.js";

/**
 * Two objects of one Scala file may each nest a class of the same name (`HomeTable.Entry`, `AwayTable.Entry`): each class and its
 * members have an id of their own, and a name written in the file, through an import or by path means the one the language
 * finds. A class whose name the file declares once keeps its name as its id. (Real-repo shapes.)
 */
describe("Scala classes of one name in two objects", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles({
      "src/main/scala/league/Tables.scala": `package league

object HomeTable {
  case class Entry(club: String, points: Int) {
    def this(club: String) = this(club, 0)
    def label(): String = club
    def show(): String = label()
  }
  object Entry {
    def make(club: String): Entry = Entry(club, 3)
  }
  def build(): Entry = Entry.make("a")
  def rate(e: Entry): String = e.label()
  def direct(): String = new Entry("a", 1).label()
}

object AwayTable {
  case class Entry(club: String, points: Int) {
    def this(club: String) = this(club, 1)
    def label(): String = club + "!"
    def show(): String = label()
  }
  object Entry {
    def make(club: String): Entry = Entry(club, 4)
  }
  def build(): Entry = Entry.make("b")
  def rate(e: Entry): String = e.label()
  def direct(): String = new Entry("b", 1).label()
}

object CupTable {
  case class Round(club: String) {
    def label(): String = club
  }
  object Round {
    def make(club: String): Round = Round(club)
  }
}
`,
      "src/main/scala/league/OneLine.scala": `package league
object HomeCup { case class Tie(a: Int, b: Int = 0) { def this(a: Int) = this(a, 0) } }
object AwayCup { case class Tie(a: Int, b: Int = 0) { def this(a: Int) = this(a, 1) } }
object Trophy { case class Shelf(a: Int, b: Int) { def this(a: Int) = this(a, 1) } }
`,
      "src/main/scala/league/cup/ByName.scala": `package league.cup

import league.HomeTable.Entry

object ByName {
  def apply1() = Entry("x", 1)
  def make1() = Entry.make("x")
  def typed(e: Entry): String = e.label()
}
`,
      "src/main/scala/league/cup/ByAlias.scala": `package league.cup

import league.HomeTable.{Entry => Row}

object ByAlias {
  def typed(e: Row): String = e.label()
  def make1() = Row.make("x")
}
`,
      "src/main/scala/league/cup/ByWildcard.scala": `package league.cup

import league.HomeTable._

object ByWildcard {
  def make1() = Entry.make("x")
  def typed(e: Entry): String = e.label()
}
`,
      "src/main/scala/league/ByPath.scala": `package league

object ByPath {
  def home() = HomeTable.Entry("x", 1)
  def away() = AwayTable.Entry("x", 1)
  def homeLabel(): String = new HomeTable.Entry("x", 1).label()
  def awayLabel(): String = new AwayTable.Entry("x", 1).label()
  def homeTyped(e: HomeTable.Entry): String = e.label()
  def awayTyped(e: AwayTable.Entry): String = e.label()
}
`,
      "src/main/scala/league/Board.scala": `package league

object Board {
  sealed trait Draw
  object Draw {
    case class Done(n: Int)
  }
  object Replay {
    case class Done(n: Int)
  }
}
`,
      "src/main/scala/league/cup/Results.scala": `package league.cup

import league.Board.{Draw, Replay}

object Results {
  def draw() = Draw.Done(1)
  def replay() = Replay.Done(1)
}
`,
      "src/main/scala/league/model/Kits.scala": `package league.model

case class Kit(size: Int) {
  def wash(): Int = size
}

trait KitStore {
  class Kit(tag: String) {
    def wash(): Int = 0
  }
}
`,
      "src/main/scala/league/service/Laundry.scala": `package league.service

import league.model.KitStore

object Laundry {
  def run() = new league.model.Kit(3)
}

trait Shop extends KitStore {
  def sell(k: Kit): Int = k.wash()
}
`,
      "src/main/scala/league/Rules.scala": `package league

trait InnerRule {
  def check(points: Int): Boolean
}

object Both {
  object Inner extends InnerRule {
    def check(points: Int): Boolean = points > 3
  }
}
object Single {
  object Inner extends InnerRule {
    def check(points: Int): Boolean = points > 1
  }
}
object Local {
  def home(): Int = {
    case class Seat(a: Int) { def row(): Int = a }
    new Seat(1).row()
  }
  def away(): Int = {
    case class Seat(a: Int) { def row(): Int = -a }
    new Seat(1).row()
  }
}
`,
    });
  });
  afterAll(() => scan.done());

  /** The links of `caller` as `Target:line confidence`. */
  const links = (caller: string): string[] =>
    scan.summary.symbolLinks!.filter((l) => l.sourceSymbol === caller).map((l) => `${l.targetSymbol}:${l.targetLine} ${l.confidence}`).sort();

  it("links a this(…) delegation to its own class", () => {
    expect(links("HomeTable.Entry.this")).toEqual(["HomeTable.Entry:4 EXTRACTED"]);
    expect(links("AwayTable.Entry.this")).toEqual(["AwayTable.Entry:18 EXTRACTED"]);
  });

  it("does so where the whole object is one line", () => {
    expect(links("HomeCup.Tie.this")).toEqual(["HomeCup.Tie:2 EXTRACTED"]);
    expect(links("AwayCup.Tie.this")).toEqual(["AwayCup.Tie:3 EXTRACTED"]);
  });

  it("keeps the id of a class whose name is written once", () => {
    expect(links("Round.make")).toEqual(["Round:35 EXTRACTED"]);
    expect(links("Shelf.this")).toEqual(["Shelf:4 EXTRACTED"]);
    const ids = scan.summary.symbolLinks!.flatMap((l) => [l.sourceSymbol, l.targetSymbol]);
    expect(ids.filter((id) => /CupTable\.Round|Trophy\.Shelf/.test(id))).toEqual([]);
  });

  it("links a bare name, a companion's member and a receiver to the object around them", () => {
    expect(links("HomeTable.Entry.show")).toEqual(["HomeTable.Entry.label:6 EXTRACTED"]);
    expect(links("HomeTable.build")).toEqual(["HomeTable.Entry.make:10 EXTRACTED"]);
    expect(links("AwayTable.build")).toEqual(["AwayTable.Entry.make:24 EXTRACTED"]);
    expect(links("HomeTable.rate")).toEqual(["HomeTable.Entry.label:6 INFERRED"]);
    expect(links("AwayTable.rate")).toEqual(["AwayTable.Entry.label:20 INFERRED"]);
    expect(links("HomeTable.direct")).toEqual(["HomeTable.Entry.label:6 EXTRACTED", "HomeTable.Entry:4 EXTRACTED"]);
    expect(links("HomeTable.Entry.make")).toEqual(["HomeTable.Entry:4 EXTRACTED"]);
  });

  it("reads an imported name as the class the import names", () => {
    expect(links("ByName.apply1")).toEqual(["HomeTable.Entry:4 EXTRACTED"]);
    expect(links("ByName.make1")).toEqual(["HomeTable.Entry.make:10 INFERRED"]);
    expect(links("ByName.typed")).toEqual(["HomeTable.Entry.label:6 INFERRED"]);
    expect(links("ByAlias.typed")).toEqual(["HomeTable.Entry.label:6 INFERRED"]);
    expect(links("ByAlias.make1")).toEqual(["HomeTable.Entry.make:10 INFERRED"]);
    expect(links("ByWildcard.make1")).toEqual(["HomeTable.Entry.make:10 INFERRED"]);
    expect(links("ByWildcard.typed")).toEqual(["HomeTable.Entry.label:6 INFERRED"]);
  });

  it("reads a name written through its object as that object's class", () => {
    expect(links("ByPath.home")).toEqual(["HomeTable.Entry:4 INFERRED"]);
    expect(links("ByPath.away")).toEqual(["AwayTable.Entry:18 INFERRED"]);
    expect(links("ByPath.homeLabel")).toEqual(["HomeTable.Entry.label:6 INFERRED", "HomeTable.Entry:4 INFERRED"]);
    expect(links("ByPath.awayLabel")).toEqual(["AwayTable.Entry.label:20 INFERRED", "AwayTable.Entry:18 INFERRED"]);
    expect(links("ByPath.homeTyped")).toEqual(["HomeTable.Entry.label:6 INFERRED"]);
    expect(links("ByPath.awayTyped")).toEqual(["AwayTable.Entry.label:20 INFERRED"]);
  });

  it("follows an imported object to its own class", () => {
    expect(links("Results.draw").map((l) => l.split(" ")[0])).toEqual(["Draw.Done:6"]);
    expect(links("Results.replay").map((l) => l.split(" ")[0])).toEqual(["Replay.Done:9"]);
  });

  it("tells a top-level class from one nested in a trait, by its package path and by inheritance", () => {
    expect(links("Laundry.run").map((l) => l.split(" ")[0])).toEqual([expect.stringMatching(/^Kit(\.Kit)?:3$/)]);
    expect(links("Shop.sell")).toEqual(["KitStore.Kit.wash:9 INFERRED"]);
  });

  it("fans an interface's method out to the implementation in each object", () => {
    expect(links("InnerRule.check").map((l) => l.split(" ")[0])).toEqual(["Both.Inner.check:9", "Single.Inner.check:14"]);
  });

  it("links a class two functions each declare to the caller's own", () => {
    expect(links("Local.home")).toEqual(["Local.home.Seat.row:19 EXTRACTED", "Local.home.Seat:19 EXTRACTED"]);
    expect(links("Local.away")).toEqual(["Local.away.Seat.row:23 EXTRACTED", "Local.away.Seat:23 EXTRACTED"]);
  });
});
