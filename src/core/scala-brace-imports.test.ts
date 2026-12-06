import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { scanFiles, type Scan } from "./scan-testkit.js";

/**
 * A brace import of a library (`import org.thirdparty.{Match => Game, Club}`) binds each name it lists to a class no
 * project file declares, under its alias too: the name links no project namesake. The same braces over a project
 * package (`import com.example.league.{Club}`) keep the project class (E-615).
 */
const FILES: Record<string, string> = {
  "build.sbt": `lazy val root = project.in(file("."))\n`,
  "src/main/scala/com/example/league/Match.scala": `package com.example.league

case class Match(minutes: Int)
`,
  "src/main/scala/com/example/league/Club.scala": `package com.example.league

case class Club(name: String)
`,
  "src/main/scala/com/example/league/Extra.scala": `package com.example.league

case class Extra(n: Int)
`,
  "src/main/scala/com/example/league/Game.scala": `package com.example.league

case class Game(n: Int)
`,
  "src/main/scala/com/example/cup/Library.scala": `package com.example.cup

import org.thirdparty.{Match => Game, Club, Extra}
import com.example.league.Match

object Library {
  def make() = {
    val g = Game(1)
    val c = Club("fc")
    val e = Extra(2)
    val m = Match(3)
  }
}
`,
  "src/main/scala/com/example/cup/Own.scala": `package com.example.cup

import com.example.league.{Club, Extra}

object Own {
  def make() = {
    val c = Club("fc")
    val e = Extra(2)
  }
}
`,
  "src/main/scala/com/example/cup/Absolute.scala": `package com.example.cup

import _root_.com.example.league.{Club, Extra}

object Absolute {
  def make() = {
    val c = Club("fc")
    val e = Extra(2)
  }
}
`,
  "src/main/scala/com/example/cup/Renamed.scala": `package com.example.cup

import com.example.league.{Club => Team}

object Renamed {
  def make() = Team("fc")
}
`,
};

describe("Scala brace imports of a library class", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles(FILES);
  });
  afterAll(async () => {
    await scan.done();
  });

  const into = (caller: string): string[] =>
    scan.summary.symbolLinks!.filter((x) => x.sourceSymbol === caller).map((x) => `${x.callName}>${x.targetFile.split("/").pop()}`).sort();

  it("a listed or renamed library class links no project namesake", () => {
    expect(into("Library.make")).toEqual(["Match>Match.scala"]);
  });

  it("the same braces over a project package keep the project class, a rename too", () => {
    expect(into("Own.make")).toEqual(["Club>Club.scala", "Extra>Extra.scala"]);
    expect(into("Absolute.make")).toEqual(["Club>Club.scala", "Extra>Extra.scala"]);
    expect(into("Renamed.make")).toEqual(["Team>Club.scala"]);
  });
});

describe("the same rule for Kotlin and Java imports (the shared resolver)", () => {
  it("Kotlin: a renamed library class links no project namesake; a renamed project class still links", async () => {
    const files = {
      "src/com/example/league/Club.kt": `package com.example.league
class Club(val name: String)
`,
      "src/com/example/cup/Library.kt": `package com.example.cup
import org.thirdparty.Club as Team
class Library { fun make() = Team("x") }
`,
      "src/com/example/cup/Own.kt": `package com.example.cup
import com.example.league.Club as Team
class Own { fun make() = Team("x") }
`,
    };
    const scan = await scanFiles(files);
    try {
      const into = (caller: string) => scan.summary.symbolLinks!.filter((x) => x.sourceSymbol === caller).map((x) => `${x.callName}>${x.targetFile.split("/").pop()}`);
      expect(into("Library.make")).toEqual([]);
      expect(into("Own.make")).toEqual(["Team>Club.kt"]);
    } finally { await scan.done(); }
  });

  it("Kotlin: a star import of an object that nests a namesake does not move the single-type import's link", async () => {
    const scan = await scanFiles({
      "src/com/example/league/Match.kt": `package com.example.league
class Match(val minutes: Int)
`,
      "src/com/example/league/Fixtures.kt": `package com.example.league
object Fixtures {
    object Attr {
        class Match(val label: String)
    }
    fun replay(n: Int): Int = n
}
`,
      "src/com/example/cup/Reporter.kt": `package com.example.cup
import com.example.league.Match
import com.example.league.Fixtures.*
class Reporter { fun run() = Pair(Match(3), replay(1)) }
`,
    });
    try {
      const into = scan.summary.symbolLinks!.filter((x) => x.sourceSymbol === "Reporter.run").map((x) => `${x.callName}>${x.targetFile.split("/").pop()}`).sort();
      expect(into.filter((l) => l.startsWith("Match"))).toEqual(["Match>Match.kt"]);
    } finally { await scan.done(); }
  });
});
