import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { scanFiles, type Scan } from "./scan-testkit.js";

/** A class field and its companion object's value of one name but another type: each scope keeps its own. */
describe("Scala companion pairs with a name typed twice", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles({
      "src/main/scala/league/Car.scala": `package league

class Garage { def open(): Int = 1 }
class Shed { def lock(): Int = 2 }
class Car(val garage: Garage) {
  def park(): Int = garage.open()
}
object Car {
  val garage: Shed = new Shed
  def shut(): Int = garage.lock()
}
object Mechanic {
  def look(c: Car): Int = c.garage.open()
}
`,
      "src/main/scala/league/Result.scala": `package league

class Referee { def whistle(): Int = 3 }
object Win {
  case class Final(referee: Referee) { def end(): Int = referee.whistle() }
}
object Loss {
  case object Final
}
`,
    });
  });
  afterAll(() => scan.done());

  const targets = (caller: string, callee: string): string[] =>
    scan.summary.symbolLinks!.filter((l) => l.sourceSymbol === caller && l.callName === callee).map((l) => l.targetSymbol).sort();

  it("types a bare read in the object by the object's value", () => {
    expect(targets("Car.shut", "garage.lock")).toEqual(["Shed.lock"]);
  });
  it("types a bare read in the class by the class's field", () => {
    expect(targets("Car.park", "garage.open")).toEqual(["Garage.open"]);
  });
  it("keeps a nested class's fields where a same-named object of another owner has none", () => {
    expect(targets("Win.Final.end", "referee.whistle")).toEqual(["Referee.whistle"]);
  });
  it("leaves a read that names only the type to neither declaration (no wrong link)", () => {
    expect(targets("Mechanic.look", "c.garage.open")).not.toContain("Shed.open");
  });
});
