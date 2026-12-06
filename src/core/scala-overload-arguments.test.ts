import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { scanFiles, type Scan } from "./scan-testkit.js";

/**
 * A Scala call reaches the overload its arguments name: by count, by a literal's type, and by the type a
 * for-comprehension binding takes from the callee's declared result (`F[TransferResult]`); where nothing tells the
 * overloads of one arity apart the link rests on one of them, AMBIGUOUS (E-606, real-repo shape).
 */
const FILES: Record<string, string> = {
  "build.sbt": `lazy val root = project.in(file("."))\n`,
  "src/main/scala/league/Results.scala": `package league

object Results {
  def outcome(r: AddResult, msg: String): Result = ???
  def outcome(r: TransferResult, msg: String): Result = ???
  def outcome(e: Either[Throwable, _], msg: String): Result = ???
  def tally(n: Int): Int = n
  def tally(n: Int, extra: Int): Int = n + extra
  def label(text: String): String = text
  def label(n: Int): String = n.toString
  def total(xs: Int*): Int = xs.sum
  def outcome(r: Update, msg: String): Result = ???
  def outcome(r: Box[Update], msg: String): Result = ???
  def apply2(f: Int => Int): Int = f(1)
  def apply2(s: String): Int = 0
  def fn(f: Int => Int): Int = f(1)
  def fn(f: Int => Int, g: Int): Int = f(g)
}

final case class Update(n: Int)
final case class Box[A](value: A)
final case class Twin[A, B](first: A, second: B)

sealed trait AddResult
sealed trait TransferResult
final case class Result(ok: Boolean)
`,
  "src/main/scala/league/League.scala": `package league

trait League[F[_]] {
  def update(club: String): F[TransferResult]
  def add(club: String): F[AddResult]
}

class Boxed {
  def find(club: String): Box[Update] = ???
  def both(club: String): Twin[Update, Club] = ???
}
`,
  "src/main/scala/league/Routes.scala": `package league

class Routes[F[_]](league: League[F]) {
  def save(club: String) = {
    for { res <- league.update(club) } yield Results.outcome(res, "Saved")
  }
  def create(club: String) = {
    for { res <- league.add(club) } yield Results.outcome(res, "Added")
  }
  def unknown(club: String) = {
    for { res <- outside.run(club) } yield Results.outcome(res, "Other")
  }
  def boxed(club: String, svc: Boxed) = {
    for { r <- svc.find(club) } yield Results.outcome(r, "x")
  }
  def twinned(club: String, svc: Boxed) = {
    for { r <- svc.both(club) } yield Results.outcome(r, "x")
  }
  def lambdas() = {
    Results.apply2(x => x + 1)
    Results.fn(x => x + 1)
  }
  def counts() = {
    Results.tally(1)
    Results.tally(1, 2)
    Results.label("a")
    Results.label(3)
    Results.total(1, 2, 3)
  }
}
`,
};

describe("Scala overloads", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles(FILES);
  });
  afterAll(async () => {
    await scan.done();
  });

  const from = (caller: string) => scan.summary.symbolLinks!.filter((l) => l.sourceSymbol === caller && l.callName.startsWith("Results."));

  it("links the overload a generator's binding takes its type from", () => {
    expect(from("Routes.save").map((l) => l.targetSymbol)).toEqual(["Results.outcome(TransferResult,String)"]);
    expect(from("Routes.create").map((l) => l.targetSymbol)).toEqual(["Results.outcome(AddResult,String)"]);
  });

  it("rests an untyped argument's link on one of the tied overloads, AMBIGUOUS", () => {
    const [link] = from("Routes.unknown");
    expect(link!.confidence).toBe("AMBIGUOUS");
  });

  it("types a generator over a project wrapper by the wrapper's one type argument, never by the wrapper", () => {
    expect(from("Routes.boxed").map((l) => l.targetSymbol)).toEqual(["Results.outcome(Update,String)"]);
  });

  it("leaves a generator over a wrapper of several type arguments untyped", () => {
    expect(from("Routes.twinned").map((l) => l.confidence)).toEqual(["AMBIGUOUS"]);
  });

  it("picks the overload a lambda argument and a function-typed parameter name", () => {
    const targets = from("Routes.lambdas").map((l) => l.targetSymbol).sort();
    expect(targets).toEqual(["Results.apply2(Int=>Int)", "Results.fn(Int=>Int)"]);
  });

  it("picks by count, by a literal's type, and takes a repeated parameter", () => {
    const targets = from("Routes.counts").map((l) => l.targetSymbol).sort();
    expect(targets).toEqual(["Results.label(Int)", "Results.label(String)", "Results.tally(Int)", "Results.tally(Int,Int)", "Results.total"]);
  });
});
