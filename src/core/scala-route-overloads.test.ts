import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { scanFiles, type Scan } from "./scan-testkit.js";

/**
 * A call in the body of an http4s case picks the overload its arguments name, with the type each case's own binding
 * takes from the callee's declared result: a handler that binds `res` in several cases types it per case (E-606,
 * real-repo shape, invented names).
 */
const FILES: Record<string, string> = {
  "build.sbt": `lazy val root = project.in(file("."))\n`,
  "src/main/scala/league/Results.scala": `package league

object Results {
  def outcome(r: AddResult, msg: String): Result = ???
  def outcome(r: TransferResult, msg: String): Result = ???
  def outcome(e: Either[Throwable, _], msg: String): Result = ???
  def outcome(u: Update, msg: String): Result = ???
}

final case class Update(n: Int)
final case class Holder(value: Update)

sealed trait AddResult
sealed trait TransferResult
final case class Result(ok: Boolean)
`,
  "src/main/scala/league/League.scala": `package league

trait League[F[_]] {
  def transfer(club: String): F[TransferResult]
  def add(club: String): F[AddResult]
  def hold(club: String): F[Holder]
}
`,
  "src/main/scala/league/ClubRoutes.scala": `package league

import org.http4s.HttpRoutes
import org.http4s.dsl.Http4sDsl

object ClubRoutes {
  def apply[F[_]](league: League[F]): HttpRoutes[F] = HttpRoutes.of[F] {
    case GET -> Root / "holds" =>
      for {
        res <- league.hold("a")
        resp <- Ok(Results.outcome(res.value, "Held"))
      } yield resp
    case GET -> Root / "moves" =>
      for {
        res <- league.transfer("a")
        resp <- Ok(Results.outcome(res.value, "Moved"))
      } yield resp
    case POST -> Root / "clubs" =>
      for {
        res <- league.add("a")
        resp <- Ok(Results.outcome(res, "Added"))
      } yield resp
    case POST -> Root / "transfers" =>
      for {
        res <- league.transfer("a")
        resp <- Ok(Results.outcome(res, "Transferred"))
      } yield resp
    case PUT -> Root / "transfers" =>
      for {
        res <- league.transfer(
          "a"
        )
        resp <- Ok(Results.outcome(res, "Moved"))
      } yield resp
    case DELETE -> Root / "clubs" =>
      for {
        res <- league.add("a").map(identity)
        resp <- Ok(Results.outcome(res, "Removed"))
      } yield resp
  }
}
`,
};

describe("Scala overloads in http4s route bodies", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles(FILES);
  });
  afterAll(async () => {
    await scan.done();
  });

  const target = (route: string): string[] =>
    scan.summary.symbolLinks!.filter((l) => l.sourceSymbol === route && l.callName === "Results.outcome").map((l) => l.targetSymbol);

  it("reads a generator whose call wraps over lines, and leaves a name a case binds by a chain untyped", () => {
    expect(target("route:PUT /transfers")).toEqual(["Results.outcome(TransferResult,String)"]);
    const [link] = scan.summary.symbolLinks!.filter((l) => l.sourceSymbol === "route:DELETE /clubs" && l.callName === "Results.outcome");
    expect(link!.confidence).toBe("AMBIGUOUS");
  });

  it("leaves a member access on a name the case itself binds untyped (the handler's flat list may be another case's)", () => {
    const [link] = scan.summary.symbolLinks!.filter((l) => l.sourceSymbol === "route:GET /moves" && l.callName === "Results.outcome");
    expect(link!.confidence).toBe("AMBIGUOUS");
  });

  it("types a member access on a name the case binds by what that case's own call holds", () => {
    expect(target("route:GET /holds")).toEqual(["Results.outcome(Update,String)"]);
  });

  it("types a binding by the case that makes it, not by the first case of the handler", () => {
    expect(target("route:POST /clubs")).toEqual(["Results.outcome(AddResult,String)"]);
    expect(target("route:POST /transfers")).toEqual(["Results.outcome(TransferResult,String)"]);
  });
});
