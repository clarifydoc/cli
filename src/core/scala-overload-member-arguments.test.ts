import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { scanFiles, type Scan } from "./scan-testkit.js";

/**
 * A Scala argument written as a member access (`club.id`), a call chain, `Some(x)`, `None`, a construction `Referee(…)` or
 * a generated message's `parseFrom` is typed where the project declares it, so the call reaches the overload that
 * takes it (E-606, real-repo shapes with invented names).
 */
const FILES: Record<string, string> = {
  "build.sbt": `lazy val root = project.in(file("."))\n`,
  "src/main/scala/league/Board.scala": `package league

object Board {
  def select(c: Stat[_], cs: Stat[_]*): Seq[Expr] = Seq.empty
  def select(seq: Seq[Stat[_]], seqs: Seq[Stat[_]]*): Seq[Expr] = Seq.empty
  def select(e: Expr, es: Expr*): Seq[Expr] = Seq.empty
  def count(c: Stat[_]): Expr = ???
  def record(who: Throwable): Int = 0
  def record(who: String): Int = 1
  def record[A](who: A): Int = 2
  def name(who: String, tag: Option[String]): Int = 0
  def name(who: String, tag: String): Int = 1
  def load(pb: Proto.Club): Int = 0
  def load(pb: Proto.Match): Int = 1
}

final case class Stat[A](name: String)
trait Expr
object Proto {
  class Club
  class Match
}
`,
  "src/main/scala/league/Club.scala": `package league

final case class RClub(id: String, kind: Kind, name: String) {
  def label: String = name
}

object RClub {
  final case class Table(alias: Option[String]) {
    val id = Stat[String]("id")
    val name = Stat[String]("name")
    val all: Seq[Stat[_]] = Seq(id, name)
  }

  val T = Table(None)
  def as(alias: String): Table = Table(Some(alias))
}

final case class Kind(v: String) { def asString: String = v }
final case class Referee(id: String, name: String)
final case class FoulError(msg: String) extends Throwable(msg)
`,
  "src/main/scala/league/Query.scala": `package league

import league.Board._

object Query {
  def columns() = {
    val c = RClub.as("c")
    select(c.id, c.name)
  }
  def all() = {
    val c = RClub.as("c")
    select(c.all)
  }
  def expr() = {
    val c = RClub.as("c")
    select(count(c.id))
  }
  def errors() = record(FoulError("x"))
  def values(referee: Referee) = record(referee.name)
  def options(club: RClub) = {
    name("a", Some("b"))
    name("a", None)
    name("a", "b")
  }
  def messages(bytes: Array[Byte]) = load(Proto.Club.parseFrom(bytes))
  def companion(m: RClub) = m.kind.asString
}
`,
};

describe("Scala overloads by member and applied arguments", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles(FILES);
  });
  afterAll(async () => {
    await scan.done();
  });

  const targets = (caller: string, callee: string): string[] =>
    scan.summary.symbolLinks!.filter((l) => l.sourceSymbol === caller && l.callName === callee).map((l) => l.targetSymbol).sort();

  it("types a member access by the field's inferred type (an applied companion)", () => {
    expect(targets("Query.columns", "select")).toEqual(["Board.select(Stat[_],Stat[_]*)"]);
  });

  it("types a member access by the field's declared type", () => {
    expect(targets("Query.all", "select")).toEqual(["Board.select(Seq[Stat[_]],Seq[Stat[_]]*)"]);
  });

  it("types a bare call chain by the callee's declared result", () => {
    expect(targets("Query.expr", "select")).toEqual(["Board.select(Expr,Expr*)"]);
  });

  it("types a construction by the project class and a declared field by its type", () => {
    expect(targets("Query.errors", "record")).toEqual(["Board.record(Throwable)"]);
    expect(targets("Query.values", "record")).toEqual(["Board.record(String)"]);
  });

  it("reads Some and None as an Option, a message's parseFrom as the message", () => {
    const [link] = scan.summary.symbolLinks!.filter((l) => l.sourceSymbol === "Query.options" && l.callName === "name");
    expect(link!.targetSymbol).toMatch(/^Board\.name\(/);
    expect(targets("Query.messages", "load")).toEqual(["Board.load(Proto.Club)"]);
  });

  it("reads a companion pair as one type: the object's applied member and the case class's fields both answer", () => {
    expect(targets("Query.companion", "m.kind.asString")).toEqual(["Kind.asString"]);
  });
});
