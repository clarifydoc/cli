import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { scanFiles, type Scan } from "./scan-testkit.js";

/**
 * A bare construction (`Match(3)`, no `new`) under a single-type or brace import links the class that import names,
 * also in a file with no object wildcard import and where another package declares a namesake (E-628).
 */
const FILES: Record<string, string> = {
  "build.sbt": `lazy val root = project.in(file("."))\n`,
  "src/main/scala/com/example/league/Match.scala": `package com.example.league

case class Match(goals: Int)
`,
  "src/main/scala/com/example/league/Club.scala": `package com.example.league

class Club(val name: String)
`,
  "src/main/scala/com/example/cars/Match.scala": `package com.example.cars

case class Match(speed: Int)
`,
  "src/main/scala/com/example/app/Single.scala": `package com.example.app

import com.example.league.Match

object Single { def first = Match(3) }
`,
  "src/main/scala/com/example/app/Braced.scala": `package com.example.app

import com.example.league.{Club, Match}

object Braced { def first = Match(3) }
`,
  "src/main/scala/com/example/app/Renamed.scala": `package com.example.app

import com.example.league.{Club => Team}

object Renamed { def first = Team("a") }
`,
  "src/main/scala/com/example/app/Bare.scala": `package com.example.app

object Bare { def first = Match(2) }
`,
  "src/main/scala/com/example/app/Library.scala": `package com.example.app

import org.thirdparty.Match

object Library { def first = Match(2) }
`,
};

describe("Scala bare construction under a single-type import", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles(FILES);
  });
  afterAll(async () => {
    await scan.done();
  });

  const into = (caller: string): string[] =>
    scan.summary.symbolLinks!.filter((x) => x.sourceSymbol === caller).map((x) => `${x.callName}>${x.targetFile.split("/").slice(-2).join("/")}`).sort();

  it("links the class the single-type or brace import names, not its namesake", () => {
    expect(into("Single.first")).toEqual(["Match>league/Match.scala"]);
    expect(into("Braced.first")).toEqual(["Match>league/Match.scala"]);
    expect(into("Renamed.first")).toEqual(["Team>league/Club.scala"]);
  });

  it("links nothing for an unimported namesake or a library's class", () => {
    expect(into("Bare.first")).toEqual([]);
    expect(into("Library.first")).toEqual([]);
  });
});
