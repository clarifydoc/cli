import { describe, it, expect } from "vitest";
import { analyzeEach, scanFiles } from "../../../core/scan-testkit.js";

/**
 * A static call or construction written through a full package path keeps the path (`org.example.league.Fixtures.open()`),
 * as Java names it, so it binds the written package's class, never the namesake of the caller's own package; a library path
 * and a package no file declares bind no project namesake.
 */
type L = { sourceFile: string; sourceLine: number; callName: string; targetFile: string; confidence: string; argCount?: number };

const fixtures = (pkg: string, n: number): string =>
  `package ${pkg}\n\nclass Fixtures {\n  static int open() { ${n} }\n  static int schedule(int round) { ${n} }\n}\n\nclass Kickoff {\n  Kickoff(int id) {}\n}\n`;

const FILES: Record<string, string> = {
  "build.gradle": "apply plugin: 'groovy'\n",
  "src/main/groovy/org/example/league/Fixtures.groovy": fixtures("org.example.league", 1),
  "src/main/groovy/org/example/cars/Fixtures.groovy": fixtures("org.example.cars", 2),
  "src/main/groovy/org/example/cars/Referee.groovy": [
    "package org.example.cars",
    "",
    "class Referee {",
    "  def run() {",
    "    org.example.league.Fixtures.schedule(3)",
    "    org.example.league.Fixtures.open()",
    "    def k = new org.example.league.Kickoff(1)",
    "    Fixtures.schedule(4)",
    "  }",
    "  def library() {",
    "    java.util.Fixtures.schedule(5)",
    "    org.example.nowhere.Fixtures.schedule(6)",
    "    new org.example.nowhere.Kickoff(2)",
    "  }",
    "}",
    "",
  ].join("\n"),
};

describe("Groovy: a call through a full package path", () => {
  it("links the written package's class EXTRACTED, a noise-named member too, and keeps the bare call on the caller's package", async () => {
    const s = await scanFiles(FILES);
    try {
      const links = (s.summary.symbolLinks ?? []) as unknown as L[];
      const at = (line: number) => links.filter((l) => l.sourceFile.endsWith("cars/Referee.groovy") && l.sourceLine === line);
      const league = "src/main/groovy/org/example/league/Fixtures.groovy";
      expect(at(5)).toEqual([expect.objectContaining({ callName: "org.example.league.Fixtures.schedule", targetFile: league, confidence: "EXTRACTED" })]);
      expect(at(6)).toEqual([expect.objectContaining({ callName: "org.example.league.Fixtures.open", targetFile: league, confidence: "EXTRACTED" })]);
      expect(at(7)).toEqual([expect.objectContaining({ callName: "org.example.league.Kickoff", targetFile: league, confidence: "EXTRACTED" })]);
      expect(at(8)).toEqual([expect.objectContaining({ callName: "Fixtures.schedule", targetFile: "src/main/groovy/org/example/cars/Fixtures.groovy" })]);
      // A library's package and one no file declares are no project namesake's.
      expect(at(11)).toEqual([]);
      expect(at(12)).toEqual([]);
      expect(at(13)).toEqual([]);
    } finally {
      await s.done();
    }
  }, 120_000);

  it("states the arguments of a call through a package path", async () => {
    const referee = "src/main/groovy/org/example/cars/Referee.groovy";
    const [fa] = await analyzeEach({ [referee]: FILES[referee]! }, { language: "groovy" });
    const calls = fa!.classes.flatMap((c) => c.methods.flatMap((m) => m.calls));
    expect(calls.find((c) => c.name === "org.example.league.Fixtures.schedule")).toMatchObject({ argCount: 1, argKinds: ["int"] });
  }, 120_000);
});
