import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { scanFiles, type Scan } from "./scan-testkit.js";

/**
 * Two overloads of one arity whose first parameter differs only by its generic wrapper (`ConnectionIO[A]` beside
 * `Stream[ConnectionIO, A]`): an argument that is a call states its kind through the callee's declared result, so the
 * call reaches the overload of that wrapper, and the interface redirect follows (real-repo shape).
 */
const FILES: Record<string, string> = {
  "build.sbt": `lazy val root = project.in(file("."))\n`,
  "src/main/scala/league/archive/Archive.scala": `package league.archive

import doobie._
import fs2.Stream

trait Archive[F[_]] {

  def transact[A](prg: ConnectionIO[A]): F[A]

  def transact[A](prg: Stream[ConnectionIO, A]): Stream[F, A]
}
`,
  "src/main/scala/league/archive/ArchiveImpl.scala": `package league.archive

import doobie._
import fs2.Stream

final class ArchiveImpl[F[_]](xa: Transactor[F]) extends Archive[F] {

  def transact[A](prg: ConnectionIO[A]): F[A] =
    prg.transact(xa)

  def transact[A](prg: fs2.Stream[ConnectionIO, A]): fs2.Stream[F, A] =
    prg.transact(xa)
}
`,
  "src/main/scala/league/archive/RClub.scala": `package league.archive

import doobie._
import fs2.Stream

final case class RClub(id: String, name: String)

object RClub {
  def findByName(name: String): ConnectionIO[Option[RClub]] =
    sql"select".query[RClub].option

  def streamAll(league: String): Stream[ConnectionIO, RClub] =
    sql"select".query[RClub].stream

  def countAll: ConnectionIO[Int] =
    sql"select".query[Int].unique

  def pick(id: String): ConnectionIO[Option[RClub]] =
    sql"select".query[RClub].option

  def pick(league: Int): Stream[ConnectionIO, RClub] =
    sql"select".query[RClub].stream

  def updateName(
      id: String,
      name: String
  ): ConnectionIO[Int] = {
    sql"update".update.run
  }

  def streamByLeague(
      league: String,
      chunk: Int
  ): Stream[ConnectionIO, RClub] =
    sql"select".query[RClub].stream
}
`,
  "src/main/scala/league/ops/OClub.scala": `package league.ops

import league.archive.{RClub, Archive}

final class OClub[F[_]](archive: Archive[F]) {

  def find(name: String): F[Option[RClub]] =
    archive.transact(RClub.findByName(name))

  def all(league: String): fs2.Stream[F, RClub] =
    archive.transact(RClub.streamAll(league))

  def count: F[Int] =
    archive.transact(RClub.countAll)

  def rename(id: String, name: String): F[Int] =
    archive.transact(RClub.updateName(id, name))

  def byLeague(league: String) =
    archive.transact(
      RClub.streamByLeague(league, 100)
    )

  def picked(id: String) =
    archive.transact(RClub.pick(id))

  def unknown(prg: Any) =
    archive.transact(outside.run(prg))

  def emitted(xs: List[RClub]) =
    archive.transact(Stream.emits(xs))
}
`,
  "src/main/scala/league/ops/Garage.scala": `package league.ops

object Gate {
  def open(): Unit = ()

  private def configure(
      bay: Int,
      label: String
  ): org.example.doors.Gate = {
    org.example.doors.Gate.create(bay)
  }

  def start(bay: Int): Unit = {
    val gate = configure(bay, "north")
    gate.open()
  }
}
`,
  "src/main/scala/league/ops/Ledger.scala": `package league.ops

final class Ledger {
  def transact(amount: Int): Int = amount
}

final class Garage(ledger: Ledger) {
  def pay(n: Int): Int = ledger.transact(n)
}
`,
};

describe("Scala overloads that differ by a generic wrapper", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles(FILES);
  });
  afterAll(async () => {
    await scan.done();
  });

  const links = (caller: string) =>
    scan.summary.symbolLinks!.filter((l) => l.sourceSymbol === caller && l.callName === "archive.transact")
      .map((l) => `${l.targetSymbol} ${l.confidence}${l.overloadsFit ? ` ${l.overloadsFit}` : ""}`).sort();

  it("links the overload whose wrapper the argument call's declared result names", () => {
    expect(links("OClub.find")).toEqual(["Archive.transact(ConnectionIO[A]) INFERRED", "ArchiveImpl.transact(ConnectionIO[A]) INFERRED"]);
    expect(links("OClub.all")).toEqual(["Archive.transact(Stream[ConnectionIO,A]) INFERRED", "ArchiveImpl.transact(fs2.Stream[ConnectionIO,A]) INFERRED"]);
  });

  it("reads the result of a def whose parameter list wraps over lines", () => {
    expect(links("OClub.rename")).toEqual(["Archive.transact(ConnectionIO[A]) INFERRED", "ArchiveImpl.transact(ConnectionIO[A]) INFERRED"]);
    expect(links("OClub.byLeague")).toEqual(["Archive.transact(Stream[ConnectionIO,A]) INFERRED", "ArchiveImpl.transact(fs2.Stream[ConnectionIO,A]) INFERRED"]);
  });

  it("types a parameterless method read without parentheses, one of a class and its companion object, by its declared result", () => {
    expect(links("OClub.count")).toEqual(["Archive.transact(ConnectionIO[A]) INFERRED", "ArchiveImpl.transact(ConnectionIO[A]) INFERRED"]);
  });

  it("leaves a tie where no one declared result of a project class's method types the argument", () => {
    for (const caller of ["OClub.picked", "OClub.unknown", "OClub.emitted"]) {
      expect(links(caller).every((l) => l.endsWith(" AMBIGUOUS 2"))).toBe(true);
      expect(links(caller)).toHaveLength(2);
    }
  });

  it("never types a result written through a library package as the project class of its name", () => {
    expect(scan.summary.symbolLinks!.filter((l) => l.sourceSymbol === "Gate.start" && l.callName === "gate.open")).toEqual([]);
  });

  it("never links a namesake on another class", () => {
    const ledger = scan.summary.symbolLinks!.filter((l) => l.callName === "ledger.transact").map((l) => l.targetSymbol);
    expect(ledger).toEqual(["Ledger.transact"]);
    expect(scan.summary.symbolLinks!.some((l) => l.callName === "archive.transact" && l.targetSymbol === "Ledger.transact")).toBe(false);
  });
});
