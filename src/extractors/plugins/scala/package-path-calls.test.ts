import { describe, it, expect } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";

/**
 * A call or construction written through a full package path keeps the path (`com.example.league.Fixtures.open()`),
 * so it binds the written package's class, never the namesake of the caller's own package; a library path and a
 * package no file declares bind no project namesake.
 */
type L = { sourceFile: string; sourceLine: number; callName: string; targetFile: string; confidence: string; strategy: string };

const fixtures = (pkg: string, n: number): string =>
  `package ${pkg}\n\nobject Fixtures {\n  def open(): Int = ${n}\n  def schedule(): Int = ${n}\n}\n\nclass Kickoff(val id: Int) {\n  def whistle(): Int = id\n}\n`;

const FILES: Record<string, string> = {
  "build.sbt": 'name := "league"\n',
  "src/main/scala/com/example/league/Fixtures.scala": fixtures("com.example.league", 1),
  "src/main/scala/com/example/cars/Fixtures.scala": fixtures("com.example.cars", 2),
  "src/main/scala/com/example/cars/Referee.scala": [
    "package com.example.cars",
    "",
    "class Referee {",
    "  def run(): Int = {",
    "    com.example.league.Fixtures.schedule()",
    "    com.example.league.Fixtures.open()",
    "    val k = new com.example.league.Kickoff(1)",
    "    Fixtures.schedule()",
    "  }",
    "  def library(): Unit = {",
    "    java.util.Fixtures.schedule()",
    "    com.example.nowhere.Fixtures.schedule()",
    "  }",
    "}",
    "",
  ].join("\n"),
};

describe("Scala: a call through a full package path", () => {
  it("links the written package's class EXTRACTED, a noise-named member too, and keeps the bare call on the caller's package", async () => {
    const s = await scanFiles(FILES);
    try {
      const links = (s.summary.symbolLinks ?? []) as unknown as L[];
      const at = (line: number) => links.filter((l) => l.sourceFile.endsWith("cars/Referee.scala") && l.sourceLine === line);
      expect(at(5)).toEqual([expect.objectContaining({ callName: "com.example.league.Fixtures.schedule", targetFile: "src/main/scala/com/example/league/Fixtures.scala", confidence: "EXTRACTED" })]);
      expect(at(6)).toEqual([expect.objectContaining({ callName: "com.example.league.Fixtures.open", targetFile: "src/main/scala/com/example/league/Fixtures.scala", confidence: "EXTRACTED" })]);
      expect(at(7)).toEqual([expect.objectContaining({ callName: "com.example.league.Kickoff", targetFile: "src/main/scala/com/example/league/Fixtures.scala", confidence: "EXTRACTED" })]);
      expect(at(8)).toEqual([expect.objectContaining({ callName: "Fixtures.schedule", targetFile: "src/main/scala/com/example/cars/Fixtures.scala" })]);
      // A library's package and one no file declares are no project namesake's.
      expect(at(11)).toEqual([]);
      expect(at(12)).toEqual([]);
    } finally {
      await s.done();
    }
  }, 120_000);

  it("reads a path written from an enclosing package (chained package clauses) as that package's class", async () => {
    const s = await scanFiles({
      "build.sbt": 'name := "league"\n',
      "src/main/scala/com/example/league/models/Table.scala":
        "package com.example.league.models\n\nobject Table {\n  def rank(n: Int): Int = n\n}\nobject Standings {\n  def top(n: Int): Int = n\n}\n",
      "src/main/scala/com/example/cars/Table.scala": "package com.example.cars\n\nobject Table {\n  def rank(n: Int): Int = n + 1\n}\n",
      "src/main/scala/com/example/cars/Referee.scala": [
        "package com.example",
        "package cars",
        "",
        "class Referee {",
        "  def relative(): Int = league.models.Table.rank(2)",
        "  def unique(): Int = league.models.Standings.top(2)",
        "}",
        "",
      ].join("\n"),
    });
    try {
      const links = (s.summary.symbolLinks ?? []) as unknown as L[];
      const at = (line: number) => links.filter((l) => l.sourceFile.endsWith("cars/Referee.scala") && l.sourceLine === line);
      const models = "src/main/scala/com/example/league/models/Table.scala";
      expect(at(5)).toEqual([expect.objectContaining({ targetFile: models })]);
      expect(at(6)).toEqual([expect.objectContaining({ targetFile: models })]);
    } finally {
      await s.done();
    }
  }, 120_000);
});
