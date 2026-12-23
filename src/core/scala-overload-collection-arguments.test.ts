import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { scanFiles, type Scan } from "./scan-testkit.js";

/**
 * A Scala `List(a, b)` argument is a `List`, so it fits `get(keys: List[K])` exactly and no longer ties with `get(key: K)`,
 * whose `K` the class leaves open. The overrides an anonymous instance in the companion writes are no candidates of a call on a
 * `Roster`, which two classes implement too (real-repo shape, names invented).
 */
describe("Scala overloads by a standard collection argument", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles({
      "src/main/scala/league/Roster.scala": `package league

case class Shirt(number: Int)
case class Standing(points: Int)

trait Roster[K, V] {
  def get(keys: List[K]): Map[K, V]
  def get(key: K): Option[V]
}

object Roster {
  def empty[K, V]: Roster[K, V] = new Roster[K, V] {
    override def get(keys: List[K]): Map[K, V] = Map.empty
    override def get(key: K): Option[V] = None
  }
}

class LiveRoster[K, V](live: Map[K, V]) extends Roster[K, V] {
  override def get(keys: List[K]): Map[K, V] = live.filter(e => keys.contains(e._1))
  override def get(key: K): Option[V] = live.headOption.map(_._2)
}

class SavedRoster[K, V](saved: Map[K, V]) extends Roster[K, V] {
  override def get(keys: List[K]): Map[K, V] = saved
  override def get(key: K): Option[V] = saved.values.headOption
}

trait League {
  val standings: Roster[Shirt, Standing]
}

object Season {
  def viaList(league: League, a: Shirt, b: Shirt): Unit = league.standings.get(List(a, b))
  def viaKey(league: League, a: Shirt): Unit = league.standings.get(a)
}
`,
    });
  });
  afterAll(() => scan.done());

  const link = (caller: string) => scan.summary.symbolLinks!.find((l) => l.sourceSymbol === caller && l.callName === "league.standings.get");

  it("picks the collection overload for a List argument", () => {
    expect(link("Season.viaList")?.targetSymbol).toBe("Roster.get(List[K])");
    expect(link("Season.viaList")?.confidence).not.toBe("AMBIGUOUS");
  });

  it("keeps the key overload for a Shirt argument", () => {
    expect(link("Season.viaKey")?.targetSymbol).toBe("Roster.get(K)");
  });
});
