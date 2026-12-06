import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { scanFiles, type Scan } from "./scan-testkit.js";

/**
 * Scala name binding: a single-type import of a name (`import com.example.league.Match`) beats an object's wildcard
 * import (`import Fixtures._`), and a wildcard brings in only what the object declares directly (E-616).
 */
const FILES: Record<string, string> = {
  "build.sbt": `lazy val root = project.in(file("."))\n`,
  "src/main/scala/com/example/league/Match.scala": `package com.example.league

case class Match(minutes: Int)
object Match {
  def kickoff(m: Int): Match = Match(m)
}
`,
  "src/main/scala/com/example/league/Fixtures.scala": `package com.example.league

object Fixtures {
  object Attr {
    case class Match(label: String)
  }
  case class Round(n: Int)
}
`,
  "src/main/scala/com/example/league/Verdict.scala": `package com.example.league

sealed trait Verdict {
  def reason: String
}

object Verdict {
  case class Upheld(reason: String) extends Verdict
  case class Overruled(reason: String) extends Verdict
}
`,
  "src/main/scala/com/example/other/Panel.scala": `package com.example.other

import com.example.league.Verdict._

class Panel {
  def decide(): Unit = {
    val a = Upheld("late")
  }
}
`,
  "src/main/scala/com/example/other/Reporter.scala": `package com.example.other

import com.example.league.Match
import com.example.league.Fixtures._

class Reporter {
  def run(): Unit = {
    val a = Match(3)
    val b = Round(1)
  }
}
`,
  "src/main/scala/com/example/other/Stand.scala": `package com.example.other

import com.example.league.Fixtures.Attr._

class Stand {
  def run(): Unit = {
    val a = Match("x")
  }
}
`,
  "src/main/scala/com/example/other/Scorer.scala": `package com.example.other

import com.example.league.Fixtures._

class Scorer {
  def run(): Unit = {
    val a = Match(3)
    val b = Round(1)
  }
}
`,
  "src/main/scala/com/example/league/Friendlies.scala": `package com.example.league

object Friendlies {
  case class Match(label: String)
}
`,
  "src/main/scala/com/example/other/Renamer.scala": `package com.example.other

import com.example.league.{Match => Game}
import com.example.league.Friendlies._

class Renamer {
  def run(): Unit = {
    val a = Game(3)
  }
}
`,
};

describe("Scala import precedence", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles(FILES);
  });
  afterAll(async () => {
    await scan.done();
  });

  const into = (caller: string, name: string): string[] =>
    scan.summary.symbolLinks!.filter((x) => x.sourceSymbol === caller && x.callName === name).map((x) => `${x.targetFile.split("/").pop()}:${x.targetSymbol}`);

  it("a single-type import decides before an object wildcard: Fixtures.Attr.Match is not Match", () => {
    expect(into("Reporter.run", "Match")).toEqual(["Match.scala:Match"]);
    expect(into("Reporter.run", "Round")).toEqual(["Fixtures.scala:Round"]);
  });

  it("a wildcard brings in what the object declares directly, not a class nested one level further down", () => {
    expect(into("Scorer.run", "Match")).toEqual([]);
    expect(into("Scorer.run", "Round")).toEqual(["Fixtures.scala:Round"]);
  });

  it("a companion trait of the same name does not hide the object's members", () => {
    expect(into("Panel.decide", "Upheld")).toEqual(["Verdict.scala:Upheld"]);
  });

  it("a wildcard of a nested object brings in that object's own classes", () => {
    expect(into("Stand.run", "Match")).toEqual(["Fixtures.scala:Match"]);
  });

  it("an aliased single-type import of a project class beats a wildcard namesake", () => {
    expect(into("Renamer.run", "Game")).toEqual(["Match.scala:Match"]);
  });
});
