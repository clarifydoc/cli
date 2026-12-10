import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { scanFiles, type Scan } from "../../../core/scan-testkit.js";

/**
 * A secondary constructor's `this(…)` runs a constructor of its own class: the link reaches the enclosing class (its
 * primary constructor), never a namesake class nested in another file's object whose secondary constructor takes the
 * count, and never the secondary constructor holding the call (real-repo FP). A method calling its own name with a count
 * it cannot take is no call of the namesake class's method either: a Scala type is never split over files.
 */
describe("Scala secondary constructor delegation", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles({
      "src/main/scala/league/ClubUtil.scala": `package league

object ClubUtil {
  case class ClubInfo(owner: String, name: String, players: List[String], staff: List[String]) {
    def this(owner: String, name: String) = this(owner, name, Nil, Nil)
    def rank(points: Int): Int = rank(points, 0)
  }
}
`,
      "src/main/scala/league/service/ClubService.scala": `package league.service

import league.ClubUtil

trait ClubService {
  case class ClubInfo(owner: String, name: String, size: Int, matches: Int, tags: Seq[String]) {
    def this(info: ClubUtil.ClubInfo, size: Int, matches: Int, tags: Seq[String]) =
      this(info.owner, info.name, size, matches, tags)
    def rank(points: Int, bonus: Int): Int = points + bonus
  }
}
`,
      "src/main/scala/garage/Garage.scala": `package garage

class Garage(val name: String, val cars: Seq[String]) {
  def this(name: String, count: Int) = this(name, Nil)
}

class Car(val make: String, val seats: Int) {
  def this(make: String) = {
    this(
      make,
      4
    )
  }
}
`,
      "src/main/scala/garage/Coach.scala": `package garage

class Coach(val make: String, val doors: Int, val seats: Int = 40) {
  def this(make: String, doors: Int, seats: Int, deck: Boolean) = this(make, doors)
  def this(make: String, doors: Int, seats: Int, deck: Boolean, rows: Int) = this(make, doors, seats, deck)
  def this() = {
    this("none", 2, 40, true, 12)
    println("built")
  }
}
`,
    });
  });
  afterAll(() => scan.done());

  const delegations = (file: string) =>
    scan.summary.symbolLinks
      .filter((l) => l.sourceFile.endsWith(file) && l.sourceSymbol.includes(".this") && l.relation !== "reference")
      .filter((l) => l.callName === "this" || /^[A-Z]/.test(l.callName))
      .map((l) => `${l.sourceLine} -> ${l.targetFile.split("/").pop()}:${l.targetLine} ${l.targetSymbol}`);

  it("links the enclosing class, not a namesake's secondary constructor of the same count", () => {
    expect(delegations("ClubUtil.scala")).toEqual(["5 -> ClubUtil.scala:4 ClubInfo"]);
  });

  it("links the enclosing class from a delegation written over several lines", () => {
    expect(delegations("ClubService.scala")).toEqual(["8 -> ClubService.scala:6 ClubInfo"]);
  });

  it("moves no unfit self call onto a namesake class's method in another file", () => {
    const rank = scan.summary.symbolLinks.filter((l) => l.sourceFile.endsWith("ClubUtil.scala") && l.callName === "rank");
    expect(rank.map((l) => `${l.targetFile.split("/").pop()}:${l.targetLine}`)).toEqual([]);
  });

  it("links an earlier secondary constructor that a chain delegates to by its count, the primary constructor otherwise", () => {
    expect(delegations("Coach.scala").sort()).toEqual([
      "4 -> Coach.scala:3 Coach",
      "5 -> Coach.scala:4 Coach.this(String,Int,Int,Boolean)",
      "7 -> Coach.scala:5 Coach.this(String,Int,Int,Boolean,Int)",
    ]);
  });

  it("never links a secondary constructor to itself, and reads a delegation in a block", () => {
    expect(delegations("Garage.scala").sort()).toEqual(["4 -> Garage.scala:3 Garage", "9 -> Garage.scala:7 Car"]);
  });
});
