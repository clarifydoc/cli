import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { scanFiles, type Scan } from "./scan-testkit.js";

/**
 * A call inside the second overload of a method sees that overload's parameters, not the first one's: a receiver the
 * first overload takes as an `int` is still typed by the `Pit` the second takes (real-repo FP of a Scala companion's
 * overloads, invented names; Java, Kotlin and C# overloads of one class scoped the same way).
 */
const FILES: Record<string, string> = {
  "build.sbt": `lazy val root = project.in(file("."))\n`,
  "src/main/scala/league/Capacity.scala": `package league

sealed trait Capacity { def seats: Int }

object Capacity {
  case class StandSize(seats: Int) extends Capacity
}
`,
  "src/main/scala/league/Stadium.scala": `package league

import league.Capacity.StandSize

case class Stadium(name: String, seats: StandSize)

object Stadium {
  def missing(name: String, seats: Int): Stadium = ???
  def missing(name: String, seats: StandSize): Stadium = missing(name, seats.seats)
}
`,
  "src/main/java/league/Garage.java": `package league;
public class Garage {
  void park(Car car, int pit) {
    car.drive();
  }
  void park(Car car, Pit pit) {
    pit.service(car);
  }
}
class Car { void drive() {} }
class Pit { void service(Car c) {} }
`,
  "src/main/kotlin/league/Workshop.kt": `package league
class Workshop {
  fun park(car: Racer, bay: Int) {
    car.drive()
  }
  fun park(car: Racer, bay: Bay) {
    bay.service(car)
  }
}
class Racer { fun drive() {} }
class Bay { fun service(c: Racer) {} }
`,
  "src/Depot.cs": `namespace League;
public class Depot {
  void Park(Lorry lorry, int dock) { lorry.Drive(); }
  void Park(Lorry lorry, Dock dock) {
    dock.Service(lorry);
  }
}
public class Lorry { public void Drive() {} }
public class Dock { public void Service(Lorry l) {} }
`,
};

describe("overload bodies scope their own parameters", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles(FILES);
  });
  afterAll(async () => {
    await scan.done();
  });

  const reached = (file: string, callName: string): string[] =>
    scan.summary.symbolLinks!.filter((l) => l.sourceFile.endsWith(file) && l.callName === callName).map((l) => l.targetSymbol);

  it("Scala: a companion's second overload types the member it reads off its own parameter", () => {
    expect(reached("Stadium.scala", "seats.seats")).toEqual(["Capacity.seats"]);
  });

  it("Java: the second overload's parameter types its receiver", () => {
    expect(reached("Garage.java", "pit.service")).toEqual(["Pit.service"]);
  });

  it("Kotlin: the second overload's parameter types its receiver", () => {
    expect(reached("Workshop.kt", "bay.service")).toEqual(["Bay.service"]);
  });

  it("C#: the second overload's parameter types its receiver", () => {
    expect(reached("Depot.cs", "dock.Service")).toEqual(["Dock.Service"]);
  });

  it("the first overload keeps its own parameters (a pick toward the last overload would lose these)", () => {
    expect(reached("Garage.java", "car.drive")).toEqual(["Car.drive"]);
    expect(reached("Workshop.kt", "car.drive")).toEqual(["Racer.drive"]);
    expect(reached("Depot.cs", "lorry.Drive")).toEqual(["Lorry.Drive"]);
  });
});
