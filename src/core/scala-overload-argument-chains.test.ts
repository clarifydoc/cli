import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { scanFiles, type Scan } from "./scan-testkit.js";

/**
 * An overload argument whose calls end in the library (a for-comprehension, `RClub.find(id).map(…)`, an `OptionT` opened by
 * `value`) is typed by the wrapper the library keeps, a member of a generic class by the type argument its receiver is
 * declared with; an argument nothing types stays a tie (real-repo shapes, invented names).
 */
const FILES: Record<string, string> = {
  "build.sbt": `lazy val root = project.in(file("."))\n`,
  "src/main/scala/league/Archive.scala": `package league

import doobie._
import fs2.Stream

trait Archive[F[_]] {
  def transact[A](prg: ConnectionIO[A]): F[A]

  def transact[A](prg: Stream[ConnectionIO, A]): Stream[F, A]
}
`,
  "src/main/scala/league/RClub.scala": `package league

import cats.data._
import doobie._
import fs2.Stream

final case class RClub(id: Int, name: String)

object RClub {
  def find(id: Int): ConnectionIO[Option[RClub]] = sql"x".query[RClub].option
  def all(league: Int): Stream[ConnectionIO, RClub] = sql"x".query[RClub].stream
  def remove(id: Int): ConnectionIO[Int] = sql"x".update.run
  def lookup(id: Int): OptionT[ConnectionIO, RClub] = OptionT(find(id))
  def fetch[A](id: Int): A = ???
  def undeclared(id: Int) = sql"x"
  def boxed(id: Int): Crate[RClub] = ???
}

/** The project's own type with a mapped member of its own. */
trait Crate[A] {
  def map(f: A => Int) = sql"x"
}
`,
  "src/main/scala/league/OClub.scala": `package league

class OClub[F[_]](archive: Archive[F]) {
  def yielded(id: Int) = {
    val io = for {
      n <- RClub.remove(id)
      m <- RClub.remove(n)
    } yield n + m
    archive.transact(io)
  }

  def yieldedStream(id: Int) = {
    val io = for {
      c <- RClub.all(id)
      d <- RClub.all(c.id)
    } yield d
    archive.transact(io)
  }

  def inline(id: Int) =
    archive.transact(for {
      n <- RClub.remove(id)
    } yield n)

  def mapped(id: Int) =
    archive.transact(
      RClub
        .find(id)
        .map(c => c.map(x => x.name))
    )

  def streamed(id: Int) =
    archive.transact(RClub.all(id).map(_.name).take(3))

  def compiled(id: Int) =
    archive.transact(RClub.all(id).compile.toList)

  def opened(id: Int) =
    archive.transact(RClub.lookup(id).value)

  def called(id: Int) = {
    val io = RClub.remove(id)
    archive.transact(io)
  }

  def traversed(ids: List[Int]) =
    archive.transact(ids.traverse(id => RClub.remove(id)))

  def generic(id: Int) =
    archive.transact(RClub.fetch(id))

  def undeclared(id: Int) =
    archive.transact(RClub.undeclared(id).map(_.x))

  def library(id: Int) =
    archive.transact(Stream.emits(id).map(_.x))

  def ownMap(id: Int) =
    archive.transact(RClub.boxed(id).map(_.id))

  def looped(id: Int) = {
    val io = for (n <- RClub.remove(id)) println(n)
    archive.transact(io)
  }

  def summed(id: Int) = {
    val io = RClub.remove(id).map(_ + 1) |+| other
    archive.transact(io)
  }
}
`,
  "src/main/scala/league/OKit.scala": `package league

class Squad(ids: List[Int]) {
  def traverse(f: Int => ConnectionIO[Int]): Stream[ConnectionIO, Int] = ???
}

/** A name bound again between the call and its \`def\` is no longer the outer one. */
class OKit[F[_]](archive: Archive[F]) {
  def matched(id: Int, kit: Option[Stream[ConnectionIO, Int]]) = {
    val prg = RClub.find(id).map(_ => 1)
    kit match {
      case Some(prg) => archive.transact(prg)
      case None =>
        archive.transact(prg)
    }
  }

  def generated(id: Int, kits: List[Stream[ConnectionIO, Int]]) = {
    val prg = RClub.find(id).map(_ => 1)
    for (prg <- kits) yield archive.transact(prg)
  }

  def handed(id: Int, kits: List[Stream[ConnectionIO, Int]]) = {
    val prg = RClub.find(id).map(_ => 1)
    kits.map(prg => archive.transact(prg.map(_ + 1)))
  }

  def paired(prg: ConnectionIO[Int], kits: List[(Int, Stream[ConnectionIO, Int])]) =
    kits.map { case (n, prg) => archive.transact(prg) }

  def inside(id: Int, kits: List[Int]) = {
    val prg = RClub.remove(id).map(_ => 1)
    kits.map(n => archive.transact(prg))
  }

  def again(kits: List[Int]) =
    kits.map { prg =>
      val prg = RClub.remove(1).map(_ => 1)
      archive.transact(prg)
    }

  def ownTraverse(squad: Squad) =
    archive.transact(squad.traverse(id => RClub.remove(id)))

  def ownTraverseLocal(squad: Squad) = {
    val prg = squad.traverse(id => RClub.remove(id))
    archive.transact(prg)
  }

  def traversedTwice(ids: List[Int]) = {
    val prg = ids.traverse(id => RClub.remove(id)).map(_.sum)
    archive.transact(prg)
  }

  def restTraversed(ids: List[Int]) = ids match {
    case first :: rest => archive.transact(rest.traverse(n => RClub.remove(n)))
  }

  def anyTraverse(id: Int) =
    archive.transact(ids(id).traverse(n => RClub.remove(n)))
}
`,
  "src/main/scala/league/Season.scala": `package league

trait Attached[R] {
  def value: R
}
final case class Held[N, R](kept: R, note: N)
sealed trait TransferResult
sealed trait AddResult

trait Season[F[_]] {
  def update(id: Int): F[Attached[TransferResult]]
  def add(id: Int): F[Held[String, AddResult]]
}

object Report {
  def basic(r: TransferResult, m: String): String = m
  def basic(r: AddResult, m: String): String = m
  def basic(e: Either[Throwable, _], m: String): String = m
}

class Desk[F[_]](season: Season[F]) {
  def updated(id: Int) =
    for {
      res <- season.update(id)
      out <- Ok(Report.basic(res.value, "Updated"))
    } yield out

  def added(id: Int) =
    for {
      res <-
        season
          .add(id)
      out <- Ok(Report.basic(res.kept, "Added"))
    } yield out

  def tried(id: Int) =
    for {
      res <- season.add(id).attempt
      out <- Ok(Report.basic(res, "Tried"))
    } yield out

  def wild(res: Attached[_]) = Report.basic(res.value, "Wild")

  def open[R](res: Attached[R]) = Report.basic(res.value, "Open")

  def note(res: Held[String, AddResult]) = Report.basic(res.note, "Note")
}
`,
  "src/main/scala/league/Bench.scala": `package league

trait Bench {
  def size: Int
}

object Bench {
  def picked(n: Int): Bench =
    Squads.of(n).map(squad =>
      new Bench {
        def size = squad.count
        def spare = squad
      }
    )

  def drawn(empty: Bench): Bench =
    new Bench {
      def size = empty.count
    }

  def empty: Bench = ???
  def squad: Bench = ???
  def reset(n: Int): Bench = if (n > 0) squad else empty

  def closed(rows: List[Bench]): Int = {
    val all = rows.map(squad => squad.size)
    def held = squad
    all.sum
  }

  def paired(rows: List[(Int, Bench)]) =
    rows.map { case (n, empty) =>
      new Bench {
        def size = empty.count
      }
    }
}
`,
  "src/main/scala/league/Crew.scala": `package league

import vendor.Roster

trait Named {
  def label: String = "n"
}
class Crew(id: Int) extends Named
object Crew {
  def label: String = "companion"
  def spare(): Int = 1
}
class Youth(id: Int) extends Roster
object Youth {
  def spare: Int = 3
  def used: Int = spare
}
final case class Span(nanos: Long) {
  def millis: Long = nanos / 1000
}
object Span {
  def millis(n: Long): Span = Span(n * 1000)
  implicit def ranking: Rank[Span] =
    new Rank[Span] {
      def ranked(a: Span): Int = 1
    }
}
object Solo {
  def spare: Int = 4
}

class Kitchen {
  def shown(c: Crew): String = c.label
  def called(c: Crew): Int = c.spare()
  def library(y: Youth): Int = y.spare
  def ofObject: String = Crew.label
  def ofObjectCall: Int = Crew.spare()
  def solo: Int = Solo.spare
  def timed(s: Span): Long = s.millis
  def ordered(s: Span): Int = s.ranked(s)
}
`,
};

describe("Scala overload arguments typed through the library", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles(FILES);
  });
  afterAll(async () => {
    await scan.done();
  });

  const links = (caller: string, callee: string): string[] =>
    scan.summary.symbolLinks!.filter((l) => l.sourceSymbol === caller && l.callName === callee).map((l) => (l.confidence === "AMBIGUOUS" ? `tie of ${l.overloadsFit}` : l.targetSymbol));
  const EFFECT = ["Archive.transact(ConnectionIO[A])"];
  const STREAM = ["Archive.transact(Stream[ConnectionIO,A])"];

  it("types a for-comprehension by its first generator's wrapper", () => {
    expect(links("OClub.yielded", "archive.transact")).toEqual(EFFECT);
    expect(links("OClub.yieldedStream", "archive.transact")).toEqual(STREAM);
    expect(links("OClub.inline", "archive.transact")).toEqual(EFFECT);
  });

  it("types a chain through the library members that keep or open the wrapper", () => {
    for (const caller of ["mapped", "compiled", "opened", "called", "traversed"]) expect(links(`OClub.${caller}`, "archive.transact"), caller).toEqual(EFFECT);
    expect(links("OClub.streamed", "archive.transact")).toEqual(STREAM);
  });

  it("leaves a tie where a hop states nothing, a type parameter, a member of the project's own type or more than one chain", () => {
    for (const caller of ["generic", "undeclared", "library", "ownMap", "looped", "summed"]) expect(links(`OClub.${caller}`, "archive.transact"), caller).toEqual(["tie of 2"]);
  });

  it("binds a generic class's member to the type argument its receiver is declared with", () => {
    expect(links("Desk.updated", "Report.basic")).toEqual(["Report.basic(TransferResult,String)"]);
    expect(links("Desk.added", "Report.basic")).toEqual(["Report.basic(AddResult,String)"]);
    expect(links("Desk.tried", "Report.basic")).toEqual(["Report.basic(Either[Throwable,_],String)"]);
    for (const caller of ["wild", "open"]) expect(links(`Desk.${caller}`, "Report.basic"), caller).toEqual(["tie of 3"]);
    expect(links("Desk.note", "Report.basic")).not.toContain("Report.basic(AddResult,String)");
  });

  it("types no argument by an outer name that a pattern, a generator or a lambda binds again", () => {
    expect(links("OKit.matched", "archive.transact")).toEqual(["tie of 2", ...EFFECT]);
    for (const caller of ["generated", "handed", "paired"]) expect(links(`OKit.${caller}`, "archive.transact"), caller).toEqual(["tie of 2"]);
    for (const caller of ["inside", "again"]) expect(links(`OKit.${caller}`, "archive.transact"), caller).toEqual(EFFECT);
  });

  it("reads a traverse by the project type's own declaration, a library's by what its lambda returns", () => {
    for (const caller of ["ownTraverse", "ownTraverseLocal"]) expect(links(`OKit.${caller}`, "archive.transact"), caller).toEqual(STREAM);
    expect(links("OKit.traversedTwice", "archive.transact")).toEqual(EFFECT);
    // Nothing types the receiver, and a class of the project has a `traverse` of its own.
    for (const caller of ["anyTraverse", "restTraversed"]) expect(links(`OKit.${caller}`, "archive.transact"), caller).toEqual(["tie of 2"]);
  });

  it("reaches a companion object's member by the type's name, never on a value of the type", () => {
    const of = (caller: string) => scan.summary.symbolLinks!.filter((l) => l.sourceSymbol === `Kitchen.${caller}`).map((l) => l.targetSymbol);
    expect(["shown", "called", "library"].flatMap(of).filter((t) => t !== "Named.label")).toEqual([]);
    expect(["ofObject", "ofObjectCall", "solo"].map(of)).toEqual([["Crew.label"], ["Crew.spare"], ["Solo.spare"]]);
    expect(links("Youth.used", "spare")).toEqual(["Youth.spare"]);
    // The class's getter, not the object's method of the name; a member of an implicit instance the object builds.
    const line = (text: string) => FILES["src/main/scala/league/Crew.scala"]!.split("\n").findIndex((l) => l.includes(text)) + 1;
    expect(scan.summary.symbolLinks!.filter((l) => l.sourceSymbol === "Kitchen.timed").map((l) => l.targetLine)).toEqual([line("def millis: Long")]);
    expect(of("ordered")).toEqual(["Span.ranking.ranked"]);
  });

  it("links a bare getter of a companion object, never one a parameter around the reader shadows", () => {
    expect(links("Bench.reset", "empty")).toEqual(["Bench.empty"]);
    const readers = scan.summary.symbolLinks!.filter((l) => l.sourceFile.endsWith("Bench.scala") && (l.callName === "squad" || l.callName === "empty"));
    // `closed` binds the name in a lambda that ends above the `def` reading the getter.
    expect(readers.map((l) => `${l.sourceSymbol} ${l.callName}`).sort()).toEqual(["Bench.closed.held squad", "Bench.reset empty", "Bench.reset squad"]);
  });
});

describe("a generic class's member in Java and C#", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles({
      "pom.xml": "<project><groupId>league</groupId><artifactId>league</artifactId></project>\n",
      "src/main/java/league/Held.java": "package league;\npublic class Held<T, N> {\n  public T kept;\n  public T value() { return kept; }\n  public N note() { return null; }\n}\n",
      "src/main/java/league/Win.java": "package league;\npublic class Win { }\n",
      "src/main/java/league/Loss.java": "package league;\npublic class Loss { }\n",
      "src/main/java/league/Report.java": "package league;\npublic class Report {\n  public String basic(Win w) { return \"w\"; }\n  public String basic(Loss l) { return \"l\"; }\n}\n",
      "src/main/java/league/Desk.java": `package league;
public class Desk {
  private Report report = new Report();
  public void first(Held<Win, Loss> held) { report.basic(held.value()); }
  public void second(Held<Win, Loss> held) { report.basic(held.note()); }
  public void field(Held<Win, Loss> held) { report.basic(held.kept); }
  public void raw(Held held) { report.basic(held.value()); }
  public <T> void open(Held<T, Loss> held) { report.basic(held.value()); }
}
`,
      "garage/Garage.csproj": "<Project Sdk=\"Microsoft.NET.Sdk\"></Project>\n",
      "garage/Garage.cs": `namespace Garage;
public class Slot<T, N> { public T Kept { get; set; } public N Note() { return default; } }
public class Car { }
public class Van { }
public class Bay {
  public string Park(Car c) { return "c"; }
  public string Park(Van v) { return "v"; }
}
public class Yard {
  private Bay bay = new Bay();
  public Slot<Car, Van> Find() { return null; }
  public void Field(Slot<Car, Van> slot) { bay.Park(slot.Kept); }
  public void Local() { var slot = Find(); bay.Park(slot.Note()); }
  public void Open<T>(Slot<T, Van> slot) { bay.Park(slot.Kept); }
}
`,
    });
  });
  afterAll(async () => {
    await scan.done();
  });

  const target = (caller: string): string[] =>
    scan.summary.symbolLinks!.filter((l) => l.sourceSymbol === caller && /\.(?:basic|Park)$/.test(l.callName)).map((l) => (l.confidence === "AMBIGUOUS" ? "tie" : l.targetSymbol));

  it("binds the type parameter by its place among the class's own", () => {
    expect(["first", "second", "field"].map((m) => target(`Desk.${m}`))).toEqual([["Report.basic(Win)"], ["Report.basic(Loss)"], ["Report.basic(Win)"]]);
    expect(["Field", "Local"].map((m) => target(`Yard.${m}`))).toEqual([["Bay.Park(Car)"], ["Bay.Park(Van)"]]);
  });

  it("leaves a raw receiver and the caller's own type parameter a tie", () => {
    expect([target("Desk.raw"), target("Desk.open"), target("Yard.Open")]).toEqual([["tie"], ["tie"], ["tie"]]);
  });
});
