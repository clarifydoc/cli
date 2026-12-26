import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { scanFiles, type Scan } from "./scan-testkit.js";

/**
 * Which of two same-named classes of one file a name means, scope by scope (`namedTwin`): nested, inherited, imported, by
 * path; and the readers beside the calls (injected members, an interface's implementations, the class graph). (Real-repo
 * shapes.)
 */
describe("the twin a written name means", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles({
      "src/heirs/Heirs.scala": `package league.heirs

object Home {
  class Referee { def whistle(n: Int): Boolean = n > 1 }
}
object Away {
  class Referee { def whistle(n: Int): Boolean = n > 2 }
}
object Cup {
  class Referee { def whistle(n: Int): Boolean = n > 9 }
  class Round extends Away.Referee { def go(): Boolean = whistle(1) }
  class Final extends Referee { def go(): Boolean = whistle(1) }
}
class Friendly extends Home.Referee { def go(): Boolean = whistle(1) }
`,
      "src/benches/Benches.scala": `package league.benches

case class Seat(row: Int) { def label(): String = "top" }

trait Bench {
  case class Seat(row: Int) { def label(): String = "bench" }
}
class Dugout extends Bench {
  def add() = Seat(1)
  def read(seat: Seat) = seat.label()
}
class Captain(seat: Seat) extends Bench {
  def call() = seat.label()
}
class Terrace {
  def add() = Seat(1)
  def read(seat: Seat) = seat.label()
}
`,
      "src/nested/Nested.scala": `package league.nested

object Home {
  object Desk {
    case class Tag(n: Int)
  }
}
object Away {
  object Desk {
    case class Card(n: Int) { def rank(): Int = n }
  }
  def issue() = new Desk.Card(1)
  def copy() = Desk.Card(1)
}
`,
      "src/paths/Paths.scala": `package league.paths

object Goal { def none(): Int = 0 }
object Match {
  case class Goal(minute: Int) { def rank(): Int = minute }
}
object Report {
  def first() = new Match.Goal(1).rank()
}
`,
      "src/imports/Imports.scala": `package league.imports

object HomeTable {
  case class Entry(points: Int) { def label(): Int = points }
}
object AwayTable {
  case class Entry(points: Int) { def label(): Int = -points }
}
object Named {
  import HomeTable.Entry
  def add() = Entry(1)
  def read(entry: Entry) = entry.label()
}
object Wild {
  import HomeTable._
  def add() = Entry(1)
  def read(entry: Entry) = entry.label()
}
object Renamed {
  import HomeTable.{Entry => Row}
  def read() = new Row(1).label()
}
`,
      "src/locals/Locals.scala": `package league.locals

object Ground {
  def plan(): Int = {
    case class Gate(n: Int) { def open(): Int = n }
    object Stand {
      case class Gate(n: Int) { def open(): Int = -n }
      def pick(): Int = new Gate(1).open()
    }
    Stand.pick()
  }
}
`,
      "src/traits/Traits.scala": `package league.traits

object HomeSide {
  trait Kit {
    def wash(): Int
    def fold(): Int
  }
  class Shirt(n: Int) extends Kit {
    def wash(): Int = n
    def fold(): Int = n
  }
  class Laundry(kit: Kit) { def run(): Int = kit.wash() }
}
object AwaySide {
  trait Kit {
    def wash(): Int
  }
  class Shorts(n: Int) extends Kit {
    def wash(): Int = n + 1
  }
  class Basket(kit: Kit) { def run(): Int = kit.wash() }
}
`,
      "src/garage/model/Bays.scala": `package com.example.garage

trait BayComponent {
  class Bays(tag: String) {
    def cars(): Int = 1
  }
}

case class Bays(cars: Int)
`,
      "src/garage/service/Plan.scala": `package com.example.service

object Plan {
  def open() = new com.example.garage.Bays(2)
}
`,
      "src/garage/model/Repos.scala": `package com.example.garage

object HomeBranch {
  class Repo(n: Int) { def cars(): Int = n }
}
object AwayBranch {
  class Repo(n: Int) { def cars(): Int = -n }
}
`,
      "src/garage/service/Mechanic.scala": `package com.example.service

import com.example.garage.{AwayBranch, HomeBranch}

class Mechanic(home: HomeBranch.Repo, away: AwayBranch.Repo) {
  def homeCars(): Int = home.cars()
  def awayCars(): Int = away.cars()
}
`,
    });
  });
  afterAll(() => scan.done());

  /** The links of `caller` in `file` as `Target:line confidence`. */
  const links = (file: string, caller: string): string[] =>
    scan.summary
      .symbolLinks!.filter((l) => l.sourceFile.endsWith(`/${file}`) && l.sourceSymbol === caller)
      .map((l) => `${l.targetSymbol}:${l.targetLine} ${l.confidence}`)
      .sort();

  it("inherits the member of the class the header names by path, not of the one beside it", () => {
    expect(links("Heirs.scala", "Round.go")).toEqual(["Away.Referee.whistle:7 INFERRED"]);
    expect(links("Heirs.scala", "Final.go")).toEqual(["Cup.Referee.whistle:10 INFERRED"]);
    expect(links("Heirs.scala", "Friendly.go")).toEqual(["Home.Referee.whistle:4 INFERRED"]);
  });

  it("finds a class nested in a trait the scope extends before a top-level one", () => {
    expect(links("Benches.scala", "Dugout.add")).toEqual(["Bench.Seat:6 EXTRACTED"]);
    expect(links("Benches.scala", "Dugout.read")).toEqual(["Bench.Seat.label:6 INFERRED"]);
    expect(links("Benches.scala", "Captain.call")).toEqual(["Bench.Seat.label:6 INFERRED"]);
    expect(links("Benches.scala", "Terrace.add")).toEqual(["Seat:3 EXTRACTED"]);
    expect(links("Benches.scala", "Terrace.read")).toEqual(["Seat.label:3 INFERRED"]);
  });

  it("finds a class nested in the twin object around the line", () => {
    expect(links("Nested.scala", "Away.issue")).toEqual(["Card:10 INFERRED"]);
    expect(links("Nested.scala", "Away.copy")).toEqual(["Card:10 INFERRED"]);
  });

  it("reads a construction by path as that object's class, beside a top-level object of the name", () => {
    expect(links("Paths.scala", "Report.first")).toEqual(["Match.Goal.rank:5 EXTRACTED", "Match.Goal:5 INFERRED"]);
  });

  it("follows an import, a wildcard and an alias written inside an object of the same file", () => {
    expect(links("Imports.scala", "Named.add")).toEqual(["HomeTable.Entry:4 EXTRACTED"]);
    expect(links("Imports.scala", "Named.read")).toEqual(["HomeTable.Entry.label:4 INFERRED"]);
    expect(links("Imports.scala", "Wild.add")).toEqual(["HomeTable.Entry:4 EXTRACTED"]);
    expect(links("Imports.scala", "Wild.read")).toEqual(["HomeTable.Entry.label:4 INFERRED"]);
    expect(links("Imports.scala", "Renamed.read")).toContainEqual(expect.stringMatching(/^HomeTable\.Entry\.label:4 /));
  });

  it("takes the class of the nearer object before the one a function around it declares", () => {
    expect(links("Locals.scala", "Stand.pick").map((l) => l.split(" ")[0]!.split(":")[1])).toEqual(["7", "7"]);
  });

  it("fans each twin trait out to its own implementation", () => {
    expect(links("Traits.scala", "HomeSide.Kit.wash")).toEqual(["Shirt.wash:9 INFERRED"]);
    expect(links("Traits.scala", "HomeSide.Kit.fold")).toEqual(["Shirt.fold:10 INFERRED"]);
    expect(links("Traits.scala", "AwaySide.Kit.wash")).toEqual(["Shorts.wash:19 INFERRED"]);
    expect(links("Traits.scala", "Laundry.run")).toEqual(["Shirt.wash:9 INFERRED"]);
    expect(links("Traits.scala", "Basket.run")).toEqual(["Shorts.wash:19 INFERRED"]);
  });

  it("draws the class graph's edges onto the twin each source sees", () => {
    const edges = scan.summary
      .classGraph!.edges.filter((e) => e.target.includes("Traits.scala"))
      .map((e) => `${e.source.split("::")[1]} -> ${e.target.split("::")[1]}`)
      .sort();
    expect(edges).toEqual(["Basket -> AwaySide.Kit", "Laundry -> HomeSide.Kit", "Shirt -> HomeSide.Kit", "Shorts -> AwaySide.Kit"]);
  });

  it("links a construction to the class its package path names, though only the other states a constructor", () => {
    expect(links("Plan.scala", "Plan.open")).toEqual(["Bays:9 EXTRACTED"]);
  });

  it("reads an injected member by the path its type is written with", () => {
    expect(links("Mechanic.scala", "Mechanic.homeCars")).toEqual(["HomeBranch.Repo.cars:4 INFERRED"]);
    expect(links("Mechanic.scala", "Mechanic.awayCars")).toEqual(["AwayBranch.Repo.cars:7 INFERRED"]);
  });
});
