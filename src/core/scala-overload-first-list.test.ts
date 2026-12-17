import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { scanFiles, type Scan } from "./scan-testkit.js";

/**
 * Calls whose arguments are not one plain list: a spread (`xs: _*`), a curried call (`pay(m)("a")`), a block. Each took the
 * last overload declared, as a sure link; the first parameter list chooses, and what no argument tells is a tie
 * (real-repo shapes with invented names: `desk.warn(ex)("late")`, `wide(first, rest: _*)`).
 */
const DESK = `package league

case class Match(id: Int)
case class Club(id: Int)

object Desk {
  def book(seats: Match*): String = "a"
  def book(seats: List[Match]): String = "b"
  def wide(first: Match, rest: Match*): Int = 1
  def wide(all: List[Match]): Int = 2
  def pay(m: Match)(note: String): String = "a"
  def pay(c: Club)(note: String): String = "b"
  def pay(note: String): String = "c"
  def warn(e: Throwable)(msg: => String): Unit = ()
  def warn(msg: => String): Unit = ()
  def note(text: => String): Unit = ()
  def note(e: Throwable)(text: => String): Unit = ()
  def note(m: Match)(text: => String)(implicit c: Club): Unit = ()
  def log(text: => String)(implicit c: Club): Unit = ()
  def log(e: Throwable)(text: => String)(implicit c: Club): Unit = ()
  def each(f: Match => Unit): Unit = ()
  def each(f: (Match, Club) => Unit): Unit = ()
  def each(name: String): Unit = ()
  def span: Int = 3
  def span(n: Int): Int = n
}

object OtherDesk {
  def book(seats: Match*): String = "decoy"
  def pay(m: Match)(note: String): String = "decoy"
}
`;

const CALLER = `package league

object Caller {
  def spread(xs: List[Match]): String = Desk.book(xs: _*)
  def spreadPast(m: Match, xs: List[Match]): Int = Desk.wide(m, xs: _*)
  def curriedMatch(m: Match): String = Desk.pay(m)("a")
  def curriedClub(c: Club): String = Desk.pay(c)("a")
  def warnLate(ex: IllegalStateException): Unit = Desk.warn(ex)("late")
  def warnBlock(): Unit = Desk.warn(new RuntimeException("x")) { "late" }
  def untyped(all: Any): Unit = all.recover { ex => Desk.warn(ex)("late") }
  def untypedLists(all: Any): Unit = all.recover { ex => Desk.note(ex)("late") }
  def context(all: Any): Unit = all.recover { ex => Desk.log(ex)("late") }
  def interpolated(m: Match): Unit = Desk.log(s"late \${m.id}")
  def one(): Unit = Desk.each { m => () }
  def two(): Unit = Desk.each { (m, c) => () }
  def cased(): Unit = Desk.each { case m => () }
  def getter(): Int = Desk.span + 1
}
`;

/** The grammar reads `given` as a keyword everywhere, so the patterns read this file and count no argument. */
const REFUSED = `package league

object Refused {
  def pay(c: Club): String = Desk.pay(c)("a")
  def getter(): Int = Desk.span + 1
  def listed(xs: List[Int]): List[Int] =
    for {
      x <- xs
      given = x
    } yield given
}
`;

describe("Scala overloads by a call's first parameter list", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles({
      "build.sbt": `lazy val root = project.in(file("."))\n`,
      "src/main/scala/league/Desk.scala": DESK,
      "src/main/scala/league/Caller.scala": CALLER,
      "src/main/scala/league/Refused.scala": REFUSED,
    });
  });
  afterAll(() => scan.done());

  const links = (caller: string, holder = "Caller") =>
    scan.summary.symbolLinks!
      .filter((l) => l.sourceSymbol === `${holder}.${caller}` && l.callName.startsWith("Desk."))
      .map((l) => `${l.targetSymbol}${l.overloadsFit ? ` ${l.confidence} of ${l.overloadsFit}` : ""}`);

  it("takes the repeated parameter for a spread, at its position", () => {
    expect(links("spread")).toEqual(["Desk.book(Match*)"]);
    expect(links("spreadPast")).toEqual(["Desk.wide(Match,Match*)"]);
  });

  it("chooses a curried call's overload by its first list", () => {
    expect(links("curriedMatch")).toEqual(["Desk.pay(Match)"]);
    expect(links("curriedClub")).toEqual(["Desk.pay(Club)"]);
    expect(links("warnLate")).toEqual(["Desk.warn(Throwable)"]);
    expect(links("warnBlock")).toEqual(["Desk.warn(Throwable)"]);
  });

  it("takes the overload declaring as many lists where the first list tells nothing, else a tie of those", () => {
    expect(links("untyped")).toEqual(["Desk.warn(Throwable)"]);
    expect(links("untypedLists")).toEqual([expect.stringMatching(/^Desk\.note\((?:Throwable|Match)\) AMBIGUOUS of 2$/)]);
  });

  it("counts no implicit list, which a call leaves out", () => {
    expect(links("context")).toEqual(["Desk.log(Throwable)"]);
  });

  it("takes the text parameter for an interpolated string", () => {
    expect(links("interpolated")).toEqual(["Desk.log(=>String)"]);
  });

  it("reads a block as one argument: a lambda by its parameters, a case block a tie of the function types", () => {
    expect(links("one")).toEqual(["Desk.each(Match=>Unit)"]);
    expect(links("two")).toEqual(["Desk.each((Match,Club)=>Unit)"]);
    expect(links("cased")).toEqual(["Desk.each(Match=>Unit) AMBIGUOUS of 2"]);
  });

  it("keeps a parameterless read on the getter, no tie with an overload of its name", () => {
    expect(links("getter")).toEqual(["Desk.span"]);
  });

  it("ties every overload for a call the reading could not count, and no getter read", () => {
    expect(links("pay", "Refused")).toEqual([expect.stringMatching(/^Desk\.pay\(.* AMBIGUOUS of 3$/)]);
    expect(links("getter", "Refused")).toEqual(["Desk.span"]);
  });
});
