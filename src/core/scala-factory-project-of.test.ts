import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { scanFiles, type Scan } from "./scan-testkit.js";

/** A project companion's own `of` may build another type: `Type.of(…)` is a `Type` only when no project class has the name. */
const FILES: Record<string, string> = {
  "build.sbt": `lazy val root = project.in(file("."))\n`,
  "src/main/scala/com/example/league/Club.scala": `package com.example.league

class Club { def sponsor(): String = "" }

class Team { def lineup(): String = "" }

object Club {
  def of(name: String): Team = new Team
}
`,
  "src/main/scala/com/example/league/Registry.scala": `package com.example.league

object Registry {
  val main = Club.of("a")

  def other(): String = main.sponsor()

  def lineups(): String = main.lineup()
}
`,
};

describe("a field built by the factory of a project companion", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles(FILES);
  });
  afterAll(async () => {
    await scan.done();
  });

  it("is not typed as the companion's class", () => {
    const typed = scan.summary.symbolLinks!.filter((l) => l.sourceSymbol === "Registry.other" && l.targetSymbol === "Club.sponsor" && l.confidence !== "AMBIGUOUS");
    expect(typed).toEqual([]);
  });
});
