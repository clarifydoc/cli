import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { scanFiles, type Scan } from "./scan-testkit.js";

/**
 * A type or a construction written through its object (`e: HomeTable.Entry`, `new HomeTable.Entry(1)`) is the class that object
 * nests, in a file that declares an `Entry` of its own too. (Real-repo shapes.)
 */
describe("Scala types written through their object", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles({
      "src/main/scala/league/Tables.scala": `package league

object HomeTable {
  case class Entry(a: Int) {
    def rank(): Int = a
  }
  object Entry {
    def make(a: Int): Entry = Entry(a)
  }
}

object AwayTable {
  case class Entry(a: Int) {
    def rank(): Int = a + 1
  }
}

trait Badges {
  case class Badge(a: Int) {
    def size(): Int = a
  }
}

object Kit extends Badges

object Rules {
  case class Pause(a: Int) {
    def longer(): Int = a
  }
  case class CupRules(wait: Pause)
  object CupRules {
    def create(a: Int): CupRules = CupRules(Pause(a))
  }
}
`,
      "src/main/scala/league/OneLine.scala": `package league
object HomeCup { case class Tie(a: Int) { def goals(): Int = a } }
object AwayCup { case class Tie(a: Int) { def goals(): Int = a + 1 } }
object Trophy { case class Shelf(a: Int) { def width(): Int = a } }
object Stand {
  object Row { case class Seat(a: Int) { def number(): Int = a } }
}
`,
      "src/main/scala/league/cup/Use.scala": `package league.cup

import league.{HomeTable, AwayTable => Away, HomeCup, AwayCup, Trophy, Stand, Kit}
import vendor.Lib

class Entry(a: Int) {
  def rank(): Int = 0
}
class Badge(a: Int) {
  def size(): Int = 0
}
class Tie(a: Int) {
  def goals(): Int = 0
}

object Use {
  def paramHome(e: HomeTable.Entry) = e.rank()
  def paramAway(e: Away.Entry) = e.rank()
  def newHome() = new HomeTable.Entry(1).rank()
  def newAway() = new Away.Entry(1).rank()
  def localHome() = {
    val e = new HomeTable.Entry(1)
    e.rank()
  }
  def inherited(e: Kit.Badge) = e.size()
  def paramLib(e: Lib.Entry) = e.rank()
  def newLib() = new Lib.Entry(1).rank()
  def both() = new HomeTable.Entry(1).rank() + new Entry(1).rank()
  def bare(e: Entry) = e.rank()
  def tieHome(e: HomeCup.Tie) = e.goals()
  def tieAway() = new AwayCup.Tie(1).goals()
  def shelf(e: Trophy.Shelf) = e.width()
  def seat(e: Stand.Row.Seat) = e.number()
}

class Keeper(e: HomeTable.Entry) {
  def go() = e.rank()
}
`,
      "src/main/scala/league/cup/Settings.scala": `package league.cup

import league.Rules

object Settings {
  def chain(cfg: Rules.CupRules) = cfg.wait.longer()
  def create() = Rules.CupRules.create(3)
}
`,
    });
  }, 60_000);
  afterAll(() => scan?.done());

  const reached = (caller: string, member: string) =>
    scan.summary.symbolLinks!.filter((l) => l.sourceSymbol === caller && l.targetSymbol.endsWith(`.${member}`)).map((l) => `${l.targetFile.split("/").pop()}:${l.targetLine}`).sort();

  it("takes a parameter, a field and a local to the object's class", () => {
    expect(reached("Use.paramHome", "rank")).toEqual(["Tables.scala:5"]);
    expect(reached("Use.localHome", "rank")).toEqual(["Tables.scala:5"]);
    expect(reached("Keeper.go", "rank")).toEqual(["Tables.scala:5"]);
  });

  it("takes a member of a construction to the object's class", () => {
    expect(reached("Use.newHome", "rank")).toEqual(["Tables.scala:5"]);
    expect(reached("Use.both", "rank")).toEqual(["Tables.scala:5", "Use.scala:7"]);
  });

  it("reads an object under the name its import gives it", () => {
    expect(reached("Use.paramAway", "rank")).toEqual(["Tables.scala:14"]);
    expect(reached("Use.newAway", "rank")).toEqual(["Tables.scala:14"]);
  });

  it("finds a class the object inherits", () => {
    expect(reached("Use.inherited", "size")).toEqual(["Tables.scala:20"]);
  });

  it("finds a class written on its object's own line", () => {
    expect(reached("Use.tieHome", "goals")).toEqual(["OneLine.scala:2"]);
    expect(reached("Use.tieAway", "goals")).toEqual(["OneLine.scala:3"]);
    expect(reached("Use.shelf", "width")).toEqual(["OneLine.scala:4"]);
    expect(reached("Use.seat", "number")).toEqual(["OneLine.scala:6"]);
  });

  it("takes a library's class for no class of the file", () => {
    expect(reached("Use.paramLib", "rank")).toEqual([]);
    expect(reached("Use.newLib", "rank")).toEqual([]);
  });

  it("leaves the bare name to the file's own class", () => {
    expect(reached("Use.bare", "rank")).toEqual(["Use.scala:7"]);
  });

  it("follows a member read on such a value, and a call on the companion object", () => {
    expect(reached("Settings.chain", "longer")).toEqual(["Tables.scala:28"]);
    expect(reached("Settings.create", "create")).toEqual(["Tables.scala:32"]);
  });
});

/** An object two packages declare: the import, or the package written in front, says which one a path means. */
describe("Scala types written through an object another package also declares", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles({
      "src/main/scala/league/Tables.scala": `package league

object HomeTable {
  case class Entry(a: Int) {
    def rank(): Int = a
  }
}
`,
      "src/main/scala/league/cup/Tables.scala": `package league.cup

object HomeTable {
  case class Entry(a: Int) {
    def rank(): Int = -1
  }
}
`,
      "src/main/scala/league/Clubs.scala": `package league

case class Player(a: Int) {
  def rename(): Int = a
}
object Types {
  type Player = league.Player
  type Loop = Types.Loop
}
`,
      "src/main/scala/league/Ops.scala": `package league

object Ops {
  implicit class PlayerOps(val p: Player) {
    def glove(): Int = 1
  }
}
`,
      "src/main/scala/league/cup/Renamed.scala": `package league.cup

import league.{HomeTable => LeagueTable}

object Renamed {
  def param(e: LeagueTable.Entry) = e.rank()
  def built() = new LeagueTable.Entry(1).rank()
  def own(e: HomeTable.Entry) = e.rank()
}
`,
      "src/main/scala/league/Lines.scala": `package league
object HomeRow { case class Seat(a: Int) { def number(): Int = a } }
`,
      "src/main/scala/league/hall/Both.scala": `package league.hall

import league.{HomeRow => LeagueRow}
import league._

object Both {
  def wild(s: HomeRow.Seat) = s.number()
}
`,
      "src/main/scala/league/cup/Imported.scala": `package league.cup

import league.HomeTable

class Imported(k: HomeTable.Entry) {
  def param(e: HomeTable.Entry) = e.rank()
  def built() = new HomeTable.Entry(1).rank()
  def field() = k.rank()
}
`,
      "src/main/scala/league/cup/Written.scala": `package league.cup

object Written {
  def whole(e: league.HomeTable.Entry) = e.rank()
  def built() = new league.HomeTable.Entry(1).rank()
  def own(e: HomeTable.Entry) = e.rank()
}
`,
      "src/main/scala/league/hall/Library.scala": `package league.hall

import vendor.kit.HomeTable

class Entry(a: Int) {
  def rank(): Int = 0
}
object Library {
  def param(e: HomeTable.Entry) = e.rank()
  def built() = new HomeTable.Entry(1).rank()
}
`,
      "src/main/scala/league/hall/Visitor.scala": `package league.hall

import vendor.kit.HomeTable

object Visitor {
  def param(e: HomeTable.Entry) = e.rank()
  def built() = new HomeTable.Entry(1).rank()
}
`,
      "src/main/scala/league/hall/Aliased.scala": `package league.hall

import league.Types
import league.Ops._

case class Kit(p: Types.Player)
class Aliased(k: Kit) {
  def param(p: Types.Player) = p.rename()
  def read() = k.p.rename()
  def extended(p: Types.Player) = p.glove()
  def loop(p: Types.Loop) = p.rename()
}
`,
    });
  }, 60_000);
  afterAll(() => scan?.done());

  const reached = (caller: string, member: string) =>
    scan.summary.symbolLinks!.filter((l) => l.sourceSymbol === caller && l.targetSymbol.endsWith(`.${member}`)).map((l) => l.targetFile.replace("src/main/scala/league/", "")).sort();

  it("takes an owner renamed on import from the package it is imported from", () => {
    expect(reached("Renamed.param", "rank")).toEqual(["Tables.scala"]);
    expect(reached("Renamed.built", "rank")).toEqual(["Tables.scala"]);
    expect(reached("Renamed.own", "rank")).toEqual(["cup/Tables.scala"]);
    // The import's rename hides nothing a wildcard brings.
    expect(reached("Both.wild", "number")).toEqual(["Lines.scala"]);
  });

  it("takes an imported owner before the one of the file's own package", () => {
    expect(reached("Imported.param", "rank")).toEqual(["Tables.scala"]);
    expect(reached("Imported.built", "rank")).toEqual(["Tables.scala"]);
    expect(reached("Imported.field", "rank")).toEqual(["Tables.scala"]);
  });

  it("takes an owner written with its package from that package", () => {
    expect(reached("Written.whole", "rank")).toEqual(["Tables.scala"]);
    expect(reached("Written.built", "rank")).toEqual(["Tables.scala"]);
    expect(reached("Written.own", "rank")).toEqual(["cup/Tables.scala"]);
  });

  it("takes an owner a library exports for no object of the project", () => {
    for (const caller of ["Library.param", "Library.built", "Visitor.param", "Visitor.built"]) expect(reached(caller, "rank")).toEqual([]);
  });

  it("follows the type an object names for another", () => {
    expect(reached("Aliased.param", "rename")).toEqual(["Clubs.scala"]);
    expect(scan.summary.symbolLinks!.find((l) => l.sourceSymbol === "Aliased.read" && l.targetSymbol === "Player.rename")?.confidence).toBe("INFERRED");
    expect(reached("Aliased.extended", "glove")).toEqual(["Ops.scala"]);
    expect(reached("Aliased.loop", "rename")).toEqual([]);
  });
});
