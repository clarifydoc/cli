import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { scanFiles, type Scan } from "./scan-testkit.js";

/**
 * A Scala class and its companion object are one type to a field lookup: the object's `val T = Squad(None)` types
 * `T.shirt` (and `Player.T.label` from another file), and the case class's own fields still answer `p.rival`, and an instance read of a name the object
 * declares too stays the class's field (real-repo shape: 171 `select(T.x)` ties).
 */
describe("Scala companion pairs", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles({
      "src/main/scala/league/Board.scala": `package league

trait Column[A]
trait Expr
class Rival
class ShirtColumn extends Column[Int]
class NameColumn extends Column[String]
case class Squad(alias: Option[String]) {
  val shirt = new ShirtColumn
  val label = new NameColumn
}
object Board {
  def pick(e: Expr): String = "expr"
  def pick(c: Column[_]): String = "column"
  def pick(r: Rival): String = "rival"
  def show(e: Expr): String = "expr"
  def show(r: Rival): String = "rival"
  def show(c: Column[_]): String = "column"
}
`,
      "src/main/scala/league/Player.scala": `package league

case class Player(id: Int, rival: Rival)

object Player {
  val T = Squad(None)
  def shirts(): String = Board.pick(T.shirt)
}

object Scout {
  def labels(p: Player): String = Board.show(p.rival)
}

object Training {
  def shirts(): String = Board.pick(Player.T.label)
}
`,
      "src/main/scala/league/Kit.scala": `package league

case class Kit(shirt: Rival)
object Kit { val shirt = new ShirtColumn }

object Laundry {
  def wash(k: Kit): String = Board.show(k.shirt)
}
`,
    });
  });
  afterAll(() => scan.done());

  const targets = (caller: string, callee: string): string[] =>
    scan.summary.symbolLinks!.filter((l) => l.sourceSymbol === caller && l.callName === callee).map((l) => l.targetSymbol).sort();

  it("types a companion object's applied member", () => {
    expect(targets("Player.shirts", "Board.pick")).toEqual(["Board.pick(Column[_])"]);
    expect(targets("Training.shirts", "Board.pick")).toEqual(["Board.pick(Column[_])"]);
  });

  it("still answers a case class's field beside the object's members", () => {
    expect(targets("Scout.labels", "Board.show")).toEqual(["Board.show(Rival)"]);
  });

  it("keeps an instance read on the class's field where the object declares the name too", () => {
    expect(targets("Laundry.wash", "Board.show")).toEqual(["Board.show(Rival)"]);
  });
});
