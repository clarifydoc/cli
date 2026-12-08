import { describe, it, expect } from "vitest";
import { scanFiles } from "./scan-testkit.js";
import type { ClassGraph } from "../types/analysis.js";

/**
 * A static call written through a full package path (`com.example.league.Fixtures.schedule()`) references its class
 * as `Fixtures.schedule()` does: the class graph draws the edge to the class of the written package, never to a
 * namesake of the caller's own package, and a package no file declares is a library's class, never the project's (nor
 * another language's namesake).
 */
const WEB = "export class Fixtures {\n  schedule(): number { return 1; }\n}\n";
const scala = (pkg: string, n: number): string =>
  `package ${pkg}\n\nobject Fixtures {\n  def schedule(): Int = ${n}\n  object Kickoff {\n    def whistle(): Int = ${n}\n  }\n}\n`;
const groovy = (pkg: string, n: number): string =>
  `package ${pkg}\n\nclass Fixtures {\n  static int schedule(int round) { ${n} }\n  static class Kickoff {\n    static int whistle(int n) { n }\n  }\n}\n`;

const CASES: Array<[string, Record<string, string>, string, string]> = [
  [
    "Scala",
    {
      "build.sbt": 'name := "league"\n',
      "web/Fixtures.ts": WEB,
      "src/main/scala/com/example/league/Fixtures.scala": scala("com.example.league", 1),
      "src/main/scala/com/example/cars/Fixtures.scala": scala("com.example.cars", 2),
      "src/main/scala/com/example/cars/Referee.scala": [
        "package com.example.cars",
        "",
        "class Referee {",
        "  def run(): Int = com.example.league.Fixtures.schedule()",
        "  def nested(): Int = com.example.league.Fixtures.Kickoff.whistle()",
        "}",
        "",
        "class Umpire {",
        "  def run(): Int = com.example.nowhere.Fixtures.schedule()",
        "}",
        "",
      ].join("\n"),
    },
    "src/main/scala/com/example",
    "Referee.scala",
  ],
  [
    "Groovy",
    {
      "build.gradle": "apply plugin: 'groovy'\n",
      "web/Fixtures.ts": WEB,
      "src/main/groovy/org/example/league/Fixtures.groovy": groovy("org.example.league", 1),
      "src/main/groovy/org/example/cars/Fixtures.groovy": groovy("org.example.cars", 2),
      "src/main/groovy/org/example/cars/Referee.groovy": [
        "package org.example.cars",
        "",
        "class Referee {",
        "  int run() { org.example.league.Fixtures.schedule(3) }",
        "  int nested() { org.example.league.Fixtures.Kickoff.whistle(3) }",
        "}",
        "",
        "class Umpire {",
        "  int run() { org.example.nowhere.Fixtures.schedule(4) }",
        "}",
        "",
      ].join("\n"),
    },
    "src/main/groovy/org/example",
    "Referee.groovy",
  ],
];

describe("a static call through a full package path in the class graph", () => {
  it.each(CASES)("%s: the edge goes to the written package's class, a library path's to no project class", async (_lang, files, base, referee) => {
    const s = await scanFiles(files);
    try {
      const graph = s.summary.classGraph as ClassGraph;
      const from = (cls: string): string[] =>
        graph.edges.filter((e) => e.source === `${base}/cars/${referee}::${cls}`).map((e) => e.target).sort();
      const ext = referee.slice(referee.indexOf("."));
      const league = `${base}/league/Fixtures${ext}::`;
      const cars = `${base}/cars/Fixtures${ext}::`;
      const referees = from("Referee");
      expect(referees.some((t) => t.startsWith(league))).toBe(true);
      expect(referees.some((t) => t.startsWith(cars))).toBe(false);
      // `com.example.nowhere.Fixtures` is no class of the project, in its language or another.
      const umpires = from("Umpire");
      expect(umpires.length).toBeGreaterThan(0);
      expect(umpires.every((t) => t.startsWith("::"))).toBe(true);
    } finally {
      await s.done();
    }
  }, 120_000);
});
