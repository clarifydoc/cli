import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { analyzeEach, scanFiles, type Scan } from "../../../core/scan-testkit.js";
import type { SymbolLink } from "../../../types/analysis.js";
import "./meta.js";

/**
 * Three readings of a Scala object's members: a local read off a member (`val SC = Club.T`) is typed by that member; a
 * bare name inside an anonymous instance (`new Drill[Int] { … }`) is that instance's own member first, never a namesake
 * another instance of the class writes; the `val` parameters of a class nested in an object are the nested class's
 * fields, not the object's.
 */
const FILES: Record<string, string> = {
  "build.sbt": 'name := "league"\n',
  "src/main/scala/league/Sheet.scala": `package league

import cats.data.NonEmptyList

case class Column[A](name: String)

case class Club(id: Long, name: String)

object Club {
  final case class Sheet(alias: Option[String]) {
    val id = Column[Long]("id")
    val name = Column[String]("name")
    val all = NonEmptyList
      .of[Column[_]](id, name)
    def size(): Int = 2
  }

  val T = Sheet(None)
}

class Garage {
  def size(): Int = 4
}

object Dsl {
  def select(c: Column[_], cs: Column[_]*): String = c.name
  def select(seq: NonEmptyList[Column[_]]): String = "all"
}

object Fixtures {
  import Dsl._

  def listing(): String = {
    val SC = Club.T
    select(SC.all)
  }

  def measured(): Int = {
    val SC = Club.T
    SC.size()
  }
}
`,
  "src/main/scala/league/Referee.scala": `package league

trait Referee[F] {
  def whistle(reason: String): Unit
  def deputy: Referee[F]
}

object Referee {
  def plain(minute: Int): Referee[Int] =
    new Referee[Int] {
      def whistle(reason: String): Unit =
        println(reason)

      def deputy = this
    }

  def lifted(minute: Int): Referee[String] =
    new Referee[String] {
      def whistle(reason: String): Unit =
        deputy.whistle(reason)

      val deputy = plain(minute)
    }
}
`,
  "src/main/scala/league/Coach.scala": `package league

trait Drill[A] {
  def convert(name: String): A
  def validate(name: String): Boolean
}

class Coach {
  private def sprints =
    new Drill[Int] {
      def convert(name: String): Int = name.length
      def validate(name: String): Boolean =
        convert(name) > 0
    }

  private def passes =
    new Drill[String] {
      override def convert(name: String): String = name
      override def validate(name: String): Boolean = name.nonEmpty
    }

  def warmup(name: String): Int = convert(name)

  def convert(name: String): Int = 0
}
`,
  "src/main/scala/league/Manager.scala": `package league

class Manager {
  def convert(name: String): Int = name.length

  def sprints(name: String): Drill[Int] = {
    val drill = new Drill[Int] {
      def convert(name: String): Int = 2
      def validate(name: String): Boolean = name.nonEmpty
    }
    val n = convert(name)
    drill
  }
}

class Whistle {
  def blow(n: Int): Int = n
}

class Linesman extends Whistle {
  def start(): Int = {
    def blow(n: Int): Int = n + 1
    blow(3)
  }
  def finish(): Int = blow(4)
}
`,
  "src/main/scala/league/Steward.scala": `package league

trait Gate {
  def open(): Unit
  def ticket: String
}

object Steward {
  def north(): Gate =
    new Gate {
      def open(): Unit = println(ticket)
      def ticket = "north"
    }

  def south(): Gate =
    new Gate {
      def open(): Unit = println(ticket)
      def ticket = "south"
    }
}
`,
  "src/main/scala/league/Pit.scala": `package league

trait Engine { def start(): Unit }

object Pit {

  class Bay(
      val engine: Engine,
      val slot: Int,
      private val label: String
  ) {
    val code: String = label
  }

  class Crew[A](
      val car: A,
      val mechanics: List[Engine]
  ) {
    def go(): Unit = ()
  }

  val opened: Int = 1
}
`,
  "src/main/scala/league/Table.scala": `package league

object Table {
  def rounds(club: String, n: Int, m: Int): List[String] = {
    def rounds(i: Int, j: Int, acc: List[String]): List[String] =
      if (i > 0) rounds(i - 1, j, acc) else acc
    rounds(n, m, Nil)
  }

  def standings(n: Int): List[String] = {
    def rounds(i: Int, acc: List[String]): List[String] =
      if (i > 0) {
        rounds(i - 1, acc :+ "round")
      } else {
        acc
      }

    rounds(n, Nil).reverse
  }

  def rounds(club: String, other: String): List[String] = Nil
}
`,
  "src/main/scala/league/Locker.scala": `package league

trait Locker {
  def close(): Unit
}

trait Turnstile {
  def close(): Unit
  def count(): Int
}

trait Vault extends Locker {
  override def close(): Unit = ()
}

trait Sealed extends Locker {
  def latest(): Turnstile
}

case class NightVault(size: Int) extends Vault with Sealed {
  override def latest(): Turnstile =
    new Turnstile {
      override def close(): Unit = ()
      override def count(): Int = size
    }
}
`,
  "src/main/scala/league/Kiosk.scala": `package league

trait Barrier {
  def close(): Unit
  def open(n: Int): Int
}

abstract class Post(width: Int) extends Barrier

class Kiosk {
  def open(n: Int): Int = n

  def serve(): Barrier = {
    def ticket(): Barrier = new Barrier { def close(): Unit = () }
    ticket()
  }

  def tiered(k: Int): Barrier = {
    val b = new Barrier {
      @inline def open(n: Int): Int = n + 2
      def close(): Unit = ()
    }
    open(k)
    b
  }

  def builder(k: Int): Barrier = {
    val b = new Post(open(k)) {
      def close(): Unit = ()
      def open(n: Int): Int = n + 1
    }
    b
  }
}
`,
};

let scan: Scan;
beforeAll(async () => {
  scan = await scanFiles(FILES);
}, 120_000);
afterAll(async () => scan?.done());

/** The links of one caller (of one relation), as `call -> target:line confidence`. */
function linksOf(file: string, caller: string, relation?: SymbolLink["relation"]): string[] {
  return (scan.summary.symbolLinks ?? [])
    .filter((l: SymbolLink) => l.sourceFile === `src/main/scala/league/${file}` && l.sourceSymbol === caller && (!relation || l.relation === relation))
    .map((l) => `${l.callName} -> ${l.targetSymbol}:${l.targetLine} ${l.confidence}`);
}

describe("Scala anonymous instances and member reads", () => {
  it("types a local read off a member, so the overload and the method are the member type's", () => {
    expect(linksOf("Sheet.scala", "Fixtures.listing")).toEqual(["select -> Dsl.select(NonEmptyList[Column[_]]):27 INFERRED"]);
    // The namesake `Garage.size` is no candidate: the local is a `Sheet`.
    expect(linksOf("Sheet.scala", "Fixtures.measured")).toEqual(["SC.size -> Sheet.size:15 INFERRED"]);
  });

  it("states the member read as the local's initializer", async () => {
    const [analysis] = await analyzeEach({ "src/main/scala/league/Sheet.scala": FILES["src/main/scala/league/Sheet.scala"]! }, { language: "scala" });
    const fn = analysis!.classes.flatMap((c) => c.methods).find((m) => m.name === "measured")!;
    expect(fn.localTypes).toEqual([{ name: "SC", type: "", from: "Club.T", member: true }]);
  });

  it("reads a bare name inside an anonymous instance as the instance's own member first", () => {
    expect(linksOf("Coach.scala", "Coach.sprints.validate")).toEqual(["convert -> Coach.sprints.convert:11 EXTRACTED"]);
    // Outside both instances the class's own `convert` is the one, no longer tied with the instances' overrides.
    expect(linksOf("Coach.scala", "Coach.warmup")).toEqual(["convert -> Coach.convert:24 EXTRACTED"]);
    expect(linksOf("Steward.scala", "Steward.north.open")).toEqual(["ticket -> Steward.north.ticket:12 EXTRACTED"]);
    expect(linksOf("Steward.scala", "Steward.south.open")).toEqual(["ticket -> Steward.south.ticket:18 EXTRACTED"]);
  });

  it("reaches an instance's member only from inside the instance, not from the rest of the method building it", () => {
    // `convert(name)` after the instance's body is the class's own method, no longer the instance's override.
    // The instance's own `convert` is only handed on.
    expect(linksOf("Manager.scala", "Manager.sprints", "calls")).toEqual(["convert -> Manager.convert:4 EXTRACTED"]);
    expect(linksOf("Manager.scala", "Manager.sprints", "passes")).toEqual(["convert -> Manager.sprints.convert:8 EXTRACTED", "validate -> Manager.sprints.validate:9 EXTRACTED"]);
  });

  it("reaches a one-line local def building an instance from the method around it", () => {
    // The instance's `{` and its member share the local def's line: the def is the method's local, no member of its own instance.
    expect(linksOf("Kiosk.scala", "Kiosk.serve")).toEqual(["ticket -> Kiosk.serve.ticket:14 EXTRACTED"]);
  });

  it("keeps an annotated member and a constructor argument apart from the instance's body", () => {
    const open = (caller: string) => linksOf("Kiosk.scala", caller, "calls").filter((l) => l.startsWith("open ->"));
    // `@inline def open` is still the instance's member: `open(k)` after the body is the class's own.
    expect(open("Kiosk.tiered")).toEqual(["open -> Kiosk.open:11 EXTRACTED"]);
    // `new Post(open(k)) {`: the argument sits before the body's `{`, so the class's own method is the one it calls.
    expect(open("Kiosk.builder")).toEqual(["open -> Kiosk.open:11 EXTRACTED"]);
  });

  it("takes the inherited method for a bare call no local def is in reach of", () => {
    expect(linksOf("Manager.scala", "Linesman.start")).toEqual(["blow -> Linesman.start.blow:22 EXTRACTED"]);
    expect(linksOf("Manager.scala", "Linesman.finish")).toEqual(["blow -> Whistle.blow:17 INFERRED"]);
  });

  it("never reaches another instance's member for a value the instance declares itself", () => {
    expect(linksOf("Referee.scala", "Referee.lifted.whistle").filter((l) => l.startsWith("deputy ->"))).toEqual([]);
  });

  it("reaches a local def from its own recursive call and from the function around it", () => {
    // Each local is reached by its own recursion, never by the other's nor by the class's overloads.
    expect(linksOf("Table.scala", "Table.standings.rounds")).toEqual(["rounds -> Table.standings.rounds:11 EXTRACTED"]);
    expect(linksOf("Table.scala", "Table.standings")).toEqual(["rounds -> Table.standings.rounds:11 EXTRACTED"]);
    expect(linksOf("Table.scala", "Table.rounds.rounds")).toEqual(["rounds -> Table.rounds.rounds:5 EXTRACTED"]);
  });

  it("never fans an interface out onto an anonymous instance's member of a class that inherits the method", () => {
    // `NightVault` inherits `Vault.close`; the `close` written in `latest` is the turnstile's.
    const fanned = (scan.summary.symbolLinks ?? []).filter((l: SymbolLink) => l.strategy === "interface-fanout" && l.callName === "close");
    expect(fanned.map((l) => `${l.sourceSymbol} -> ${l.targetSymbol}`).filter((l) => l.includes("latest"))).toEqual(["Turnstile.close -> NightVault.latest.close"]);
  });

  it("keeps a nested class's constructor fields off the object around it", async () => {
    const [analysis] = await analyzeEach({ "src/main/scala/league/Pit.scala": FILES["src/main/scala/league/Pit.scala"]! }, { language: "scala" });
    const props = (name: string) => analysis!.classes.find((c) => c.name === name)?.properties.map((p) => p.name);
    expect(props("Pit")).toEqual(["opened"]);
    expect(props("Bay")).toEqual(["engine", "slot", "label", "code"]);
    expect(props("Crew")).toEqual(["car", "mechanics"]);
  });

  it("keeps a nested class's wrapped factory field off the object around it", async () => {
    const [analysis] = await analyzeEach({ "src/main/scala/league/Sheet.scala": FILES["src/main/scala/league/Sheet.scala"]! }, { language: "scala" });
    const club = analysis!.classes.find((c) => c.name === "Club" && c.line === 9)!;
    expect(club.properties.map((p) => p.name)).toEqual(["T"]);
    const sheet = analysis!.classes.find((c) => c.name === "Sheet")!;
    expect(sheet.properties.map((p) => p.name)).toContain("all");
  });
});
