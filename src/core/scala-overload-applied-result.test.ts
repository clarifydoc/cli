import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { scanFiles, type Scan } from "./scan-testkit.js";
import { checkPatch, type PatchCheck } from "./patch-check.js";

/**
 * A call's later list is not always the callee's own: it may fill a context list (`save(m)(ec)`) or be handed to the result
 * (`rows(m)(0)`, `guard { … }` on a getter). Counting lists alone then picked the unrelated curried overload as a sure
 * link, and a getter applied to a block lost its link (real-repo shapes with invented names).
 */
const DESK = `package league

import scala.concurrent.ExecutionContext

case class Match(id: Int)
case class Club(id: Int)
case class Ctx(id: Int)
class Guard { def apply(f: Match => Int): Int = 1 }
class Plain { def size: Int = 1 }

object Desk {
  def save(c: Club)(n: Int): String = "b"
  def save(m: Match)(implicit ec: ExecutionContext): String = "a"
  def play(c: Club)(n: Int): String = "b"
  def play(m: Match)(using k: Ctx): String = "a"
  def rows(c: Club)(limit: Int): Int = 2
  def rows(m: Match): Vector[Int] = Vector(1)
  def seats(c: Club)(limit: Int): Int = 2
  def seats(m: Match): Plain = new Plain
  def stand(c: Club)(limit: Int): Int = 2
  def stand(m: Match): Match => Int = null
  def wall(a: Match, b: Club): Int = 2
  def wall: Guard = new Guard
  def field(name: String, n: Int): Unit = ()
  def field: Match => Unit = m => ()
  def tall(role: String)(f: Match => Int): Int = 2
  def tall: Guard = new Guard
  def act: Match => Unit = m => ()
  def act(name: String): Unit = ()
  def span(a: Int, b: Int): Int = 3
  def span: Int = 3
  def text(f: Match => String): Unit = ()
  def text(body: => String): Unit = ()
  def attempt[T](f: => T): T = f
  def attempt[T](n: Int)(f: => T): T = f
  def open[F[_]: Tag](m: Match, n: Int): List[Int] = Nil
  def open[F[_]: Tag](m: Match): List[Int] = Nil
  def done(f: Plain): Unit = ()
  def done(body: => Unit): Unit = ()
  def stop(name: String): Unit = ()
  def stop(body: => Unit): Unit = ()
  def note(e: Club) /* (x) */ (text: String): Unit = ()
  def note(e: Match): Unit = ()
  def same(e: Club)(t: String): Int = 1; def same(e: Match): Int = 2
}

class Gates {
  def twin(a: Match, b: Match): Int = 2
  def twin: Guard = new Guard
}

object Decoy {
  def save(c: Club)(n: Int): String = "b"
  def rows(c: Club): String = "b"
  def wall(a: Match): Int = 2
  def field(c: Club): Unit = ()
  def twin(a: Match): Int = 2
}
`;

const CALLER = `package league

import scala.concurrent.ExecutionContext

class Caller(lib: ext.Lib) extends Gates {
  def save(ec: ExecutionContext) = lib.matches.map { x => Desk.save(x)(ec) }
  def play(k: Ctx) = lib.matches.map { x => Desk.play(x)(using k) }
  def rows() = lib.matches.map { x => Desk.rows(x)(0) }
  def seats() = lib.matches.map { x => Desk.seats(x)(0) }
  def stand() = lib.matches.map { x => Desk.stand(x)(3) }
  def wall() = Desk.wall { m => m.id }
  def wallCase() = Desk.wall { case m => m.id }
  def wallTwice(m: Match) = Desk.wall(m)(m)
  def field(m: Match) = Desk.field { m }
  def tall() = Desk.tall { m => m.id }
  def act(m: Match) = Desk.act { m }
  def span(m: Match) = Desk.span { m }
  def text() = Desk.text { "x" }
  def attempt() = Desk.attempt { 3 }
  def open(m: Match) = Desk.open[Plain](m, 3)
  def done() = Desk.done(shout())
  def shout(): Unit = ()
  def stop(m: Match) = Desk.stop { m }
  def own() = twin { m => m.id }
  def note() = lib.matches.map { x => Desk.note(x)("t") }
  def same() = lib.matches.map { x => Desk.same(x)("t") }
}
`;

describe("Scala overloads where a list is the result's or the context's", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles({
      "build.sbt": `lazy val root = project.in(file("."))\n`,
      "src/main/scala/league/Desk.scala": DESK,
      "src/main/scala/league/Caller.scala": CALLER,
    });
  });
  afterAll(() => scan.done());

  const links = (caller: string) =>
    scan.summary.symbolLinks!
      .filter((l) => l.sourceSymbol.replace(/\(.*$/, "") === `Caller.${caller}` && /^(?:Desk\.|twin$)/.test(l.callName))
      .map((l) => `${l.targetSymbol}${l.overloadsFit ? ` ${l.confidence} of ${l.overloadsFit}` : ""}`);

  /** The declarations a caller's links reach, as written: two overloads of different counts share one symbol. */
  const reached = (caller: string) =>
    scan.summary.symbolLinks!
      .filter((l) => l.sourceSymbol.replace(/\(.*$/, "") === `Caller.${caller}` && /^(?:Desk\.|twin$)/.test(l.callName))
      .map((l) => DESK.split("\n")[l.targetLine - 1]!.trim());

  it("keeps a tie where the later list may fill an implicit list", () => {
    expect(links("save")).toEqual([expect.stringMatching(/^Desk\.save\((?:Match|Club)\) AMBIGUOUS of 2$/)]);
  });

  it("counts no list written `(using …)`", () => {
    expect(links("play")).toEqual(["Desk.play(Match)"]);
  });

  it("keeps a tie where the later list may be handed to the result, none where the result takes none", () => {
    expect(links("rows")).toEqual([expect.stringMatching(/^Desk\.rows\((?:Match|Club)\) AMBIGUOUS of 2$/)]);
    expect(links("stand")).toEqual([expect.stringMatching(/^Desk\.stand\((?:Match|Club)\) AMBIGUOUS of 2$/)]);
    expect(links("seats")).toEqual(["Desk.seats(Club)"]);
  });

  it("links a getter whose result takes the block or the lists, where no overload can be the call's", () => {
    expect(reached("wall")).toEqual(["def wall: Guard = new Guard"]);
    expect(reached("wallCase")).toEqual(["def wall: Guard = new Guard"]);
    expect(reached("wallTwice")).toEqual(["def wall: Guard = new Guard"]);
    expect(reached("field")).toEqual(["def field: Match => Unit = m => ()"]);
    expect(reached("own")).toEqual(["def twin: Guard = new Guard"]);
  });

  it("links the getter over an overload a function misfits, and ties it with one a conversion may reach", () => {
    expect(reached("tall")).toEqual(["def tall: Guard = new Guard"]);
    expect(links("act")).toEqual([expect.stringMatching(/^Desk\.act.* AMBIGUOUS of 2$/)]);
  });

  it("counts an overload with parameters by them, whatever its type parameters hold", () => {
    expect(reached("open")).toEqual(["def open[F[_]: Tag](m: Match, n: Int): List[Int] = Nil"]);
  });

  it("links no getter whose result takes no list", () => {
    expect(links("span")).toEqual([]);
  });

  it("reads the literal or variable a block holds alone, a discarded value fitting a `Unit` one", () => {
    expect(links("text")).toEqual(["Desk.text(=>String)"]);
    expect(links("attempt")).toEqual([expect.stringMatching(/ AMBIGUOUS of 2$/)]);
    expect(links("done")).toEqual(["Desk.done(=>Unit)"]);
    expect(links("stop")).toEqual(["Desk.stop(=>Unit)"]);
  });

  it("counts the lists past a comment, and of two overloads on one line", () => {
    expect(links("note")).toEqual(["Desk.note(Club)"]);
    expect(links("same")).toEqual(["Desk.same"]);
  });

  it("reports no argument count for a getter handed a list, and one for a getter whose result takes none", async () => {
    const path = "src/main/scala/league/Late.scala";
    const text = "package league\n\nobject Late {\n  def a() = Desk.act { m => m.id }\n  def b() = Desk.rest { m => m.id }\n  def c() = Desk.total(3)\n}\n";
    const more = "package league\n\nobject Desk {\n  def act: Guard = new Guard\n  def rest: Guard = new Guard\n  def total: Int = 3\n}\n";
    const out: PatchCheck = await checkPatch(scan.root, scan.out, scan.summary.symbolLinks!, new Map([[path, text], ["src/main/scala/league/Desk.scala", more]]));
    expect(out.arity.map((a) => `${a.call} ${a.passed}`)).toEqual(["Desk.total 1"]);
  });
});

/**
 * A kind that misfits an overload's parameter proves nothing in Scala: an implicit conversion takes `3` or `"late"` to a
 * class, an alias names the class (`type Row = Match`), a compound type (`Match with Squad`) is each of its parts. Beside a
 * getter whose result takes the list, such an overload stays in a tie; a function passed for a `String` stays the getter's.
 * A result that takes only an `Int` index (`String`, a `Seq`) takes no other argument, so the overload is the call's.
 */
const BOARD = `package league

import scala.language.implicitConversions

case class Match(id: Int)
class Length(val px: Int)
class Note(val s: String)
trait Squad { def players: Int }
object Units { implicit def toLength(i: Int): Length = new Length(i) }
object Note { implicit def fromString(s: String): Note = new Note(s) }
class Guard { def apply(f: Match => Int): Int = 1 }

class Board {
  type Row = Match
  def names: Seq[String] = Nil
  def names(l: Length): Board = this
  def row: Seq[Match] = Nil
  def row(r: Row): Board = this
  def mark: Seq[Match] = Nil
  def mark(s: Squad): Board = this
}

object Pitch {
  def title: Guard = new Guard
  def title(n: Note): Int = 1
  def crest: String = "a"
  def crest(n: Note): Int = 1
  def label: List[Match] = Nil
  def label(n: Note): Int = 1
  def wide: Guard = new Guard
  def wide(a: Note, b: Note): Int = 1
  def lean: Guard = new Guard
  def lean(s: String): Int = 1
  def seq: List[Match] = Nil
  def seq(a: Int, b: Int): Int = 1
  def pick: Seq[Match] = Nil
  def pick(c: Note)(n: Int): Int = 1
}
`;

const COACH = `package league

import Units._

class Coach(b: Board) {
  def names() = b.names(3)
  def row(m: Match) = b.row(m)
  def mark(m: Match with Squad) = b.mark(m)
  def title() = Pitch.title("late")
  def titleBlock() = Pitch.title { "late" }
  def crest() = Pitch.crest("late")
  def label() = Pitch.label("late")
  def wide() = Pitch.wide("a", "b")
  def lean() = Pitch.lean { m => m.id }
  def seq() = Pitch.seq(0)
  def seqText() = Pitch.seq("late")
  def pick() = Pitch.pick(0)
}
`;

describe("Scala getter beside an overload a kind alone misfits", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles({
      "build.sbt": `lazy val root = project.in(file("."))\n`,
      "src/main/scala/league/Board.scala": BOARD,
      "src/main/scala/league/Coach.scala": COACH,
    });
  });
  afterAll(() => scan.done());

  /** What a caller's links reach, as written, with the tie's size. */
  const reached = (caller: string) =>
    scan.summary.symbolLinks!
      .filter((l) => l.sourceSymbol.replace(/\(.*$/, "") === `Coach.${caller}` && /^(?:b|Pitch)\./.test(l.callName))
      .map((l) => `${BOARD.split("\n")[l.targetLine - 1]!.trim()}${l.overloadsFit ? ` ${l.confidence} of ${l.overloadsFit}` : ""}`);

  it("ties the getter with an overload an implicit conversion may reach", () => {
    expect(reached("names")).toEqual([expect.stringMatching(/^def names.* AMBIGUOUS of 2$/)]);
    expect(reached("title")).toEqual([expect.stringMatching(/^def title.* AMBIGUOUS of 2$/)]);
    expect(reached("titleBlock")).toEqual([expect.stringMatching(/^def title.* AMBIGUOUS of 2$/)]);
    expect(reached("wide")).toEqual([expect.stringMatching(/^def wide.* AMBIGUOUS of 2$/)]);
  });

  it("links the overload where the getter's result takes only an index", () => {
    expect(reached("row")).toEqual(["def row(r: Row): Board = this"]);
    expect(reached("mark")).toEqual(["def mark(s: Squad): Board = this"]);
    expect(reached("crest")).toEqual(["def crest(n: Note): Int = 1"]);
    expect(reached("label")).toEqual(["def label(n: Note): Int = 1"]);
  });

  it("keeps the getter over a value parameter given a function or an overload short of a list, and for an index alone", () => {
    expect(reached("lean")).toEqual(["def lean: Guard = new Guard"]);
    expect(reached("seq")).toEqual(["def seq: List[Match] = Nil"]);
    expect(reached("seqText")).toEqual([]);
    expect(reached("pick")).toEqual(["def pick: Seq[Match] = Nil"]);
  });
});

