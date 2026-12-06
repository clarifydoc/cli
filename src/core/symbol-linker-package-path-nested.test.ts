import { describe, it, expect, afterAll } from "vitest";
import { scanFiles } from "./scan-testkit.js";

/**
 * A call written through a full package or namespace path to a class nested in another class
 * (`com.example.league.Fixtures.Kickoff.open()`, `League.Fixtures.Kickoff.Open()`) is that nested class's member;
 * the nested namesake of another owner and the same owner of another package are never its guess.
 */
type L = { sourceFile: string; sourceLine: number; callName: string; targetFile: string; targetSymbol: string; confidence: string; strategy: string };

const JAVA: Record<string, string> = {
  "src/com/example/league/Fixtures.java": [
    "package com.example.league;",
    "public class Fixtures {",
    "  public static class Kickoff {",
    "    public static Kickoff open() { return new Kickoff(); }",
    "    public int time() { return 1; }",
    "  }",
    "}",
    "",
  ].join("\n"),
  "src/com/example/league/Garage.java": [
    "package com.example.league;",
    "public class Garage {",
    "  public static class Kickoff {",
    "    public static Kickoff open() { return new Kickoff(); }",
    "    public int time() { return 2; }",
    "  }",
    "}",
    "",
  ].join("\n"),
  "src/com/example/cars/Fixtures.java": [
    "package com.example.cars;",
    "public class Fixtures {",
    "  public static class Kickoff {",
    "    public static Kickoff open() { return new Kickoff(); }",
    "    public int time() { return 3; }",
    "  }",
    "}",
    "",
  ].join("\n"),
  "src/com/example/ref/Referee.java": [
    "package com.example.ref;",
    "import com.example.cars.Fixtures;",
    "public class Referee {",
    "  public void run() {",
    "    com.example.league.Fixtures.Kickoff.open();",
    "    com.example.cars.Fixtures.Kickoff.open();",
    "    com.example.league.Fixtures.Kickoff.open().time();",
    "    com.example.nowhere.Fixtures.Kickoff.open();",
    "    var k = Fixtures.Kickoff.open();",
    "    k.time();",
    "    var p = com.example.league.Fixtures.Kickoff.open();",
    "    p.time();",
    "    com.example.nowhere.Fixtures.Kickoff.open().time();",
    "  }",
    "}",
    "",
  ].join("\n"),
};

const CS: Record<string, string> = {
  "Scout.cs": [
    "namespace League.Ref {",
    "  public class Scout {",
    "    public void Look() {",
    "      Fixtures.Kickoff.Open().Time();",
    "      var k = Fixtures.Kickoff.Open();",
    "      k.Time();",
    "    }",
    "  }",
    "}",
    "",
  ].join("\n"),
  "Fixtures.cs": [
    "namespace League {",
    "  public static class Fixtures {",
    "    public class Kickoff {",
    "      public static Kickoff Open() { return new Kickoff(); }",
    "      public int Time() { return 1; }",
    "    }",
    "  }",
    "}",
    "",
  ].join("\n"),
  "Garage.cs": [
    "namespace League {",
    "  public static class Garage {",
    "    public class Kickoff {",
    "      public static Kickoff Open() { return new Kickoff(); }",
    "      public int Time() { return 2; }",
    "    }",
    "  }",
    "}",
    "",
  ].join("\n"),
  "CarFixtures.cs": [
    "namespace Cars {",
    "  public static class Fixtures {",
    "    public class Kickoff {",
    "      public static Kickoff Open() { return new Kickoff(); }",
    "      public int Time() { return 3; }",
    "    }",
    "  }",
    "}",
    "",
  ].join("\n"),
  "Referee.cs": [
    "namespace Ref {",
    "  public class Referee {",
    "    public void Run() {",
    "      League.Fixtures.Kickoff.Open();",
    "      Cars.Fixtures.Kickoff.Open();",
    "      League.Fixtures.Kickoff.Open().Time();",
    "      var k = League.Fixtures.Kickoff.Open();",
    "      k.Time();",
    "      Nowhere.Fixtures.Kickoff.Open();",
    "    }",
    "  }",
    "}",
    "",
  ].join("\n"),
};

const BUILDERS: Record<string, string> = {
  "src/a/Fixtures.java": [
    "package a;",
    "import lombok.Builder;",
    "public class Fixtures {",
    "  @Builder",
    "  public static class Kickoff { String name; }",
    "  @Builder",
    "  public static class Whistle { String name; }",
    "}",
    "",
  ].join("\n"),
  "src/b/Referee.java": [
    "package b;",
    "import a.Fixtures;",
    "public class Referee {",
    "  void run() {",
    "    Fixtures.Kickoff.builder().name(null).build();",
    "  }",
    "}",
    "",
  ].join("\n"),
  "src/c/Scout.java": [
    "package c;",
    "public class Scout {",
    "  void run() {",
    "    a.Fixtures.Kickoff.builder().name(null).build();",
    "  }",
    "}",
    "",
  ].join("\n"),
};

describe("a call through a package path to a nested class", () => {
  const done: Array<() => Promise<void>> = [];
  afterAll(async () => {
    for (const d of done) await d();
  });
  const run = async (files: Record<string, string>) => {
    const scan = await scanFiles(files);
    done.push(scan.done);
    return (scan.summary.symbolLinks ?? []) as unknown as L[];
  };
  const at = (links: L[], file: string, line: number, name: string) => links.find((l) => l.sourceFile === file && l.sourceLine === line && l.callName.startsWith(name));

  it("Java: links the nested class's member, by package", async () => {
    const links = await run(JAVA);
    const f = "src/com/example/ref/Referee.java";
    expect(at(links, f, 5, "com.example.league.Fixtures.Kickoff.open")).toMatchObject({ targetFile: "src/com/example/league/Fixtures.java", targetSymbol: "Fixtures.Kickoff.open", confidence: "EXTRACTED", strategy: "deep-qualified" });
    expect(at(links, f, 6, "com.example.cars.Fixtures.Kickoff.open")).toMatchObject({ targetFile: "src/com/example/cars/Fixtures.java", targetSymbol: "Fixtures.Kickoff.open", confidence: "EXTRACTED", strategy: "deep-qualified" });
    expect(at(links, f, 8, "com.example.nowhere")?.strategy).not.toBe("class-name");
    expect(at(links, f, 8, "com.example.nowhere")?.confidence).not.toBe("EXTRACTED");
  }, 120_000);

  it("Java: a chain from a full package path is as certain as the written path; a var from a nested factory is typed", async () => {
    const links = await run(JAVA);
    const f = "src/com/example/ref/Referee.java";
    expect(at(links, f, 7, "com.example.league.Fixtures.Kickoff.open().time")).toMatchObject({ targetFile: "src/com/example/league/Fixtures.java", targetSymbol: "Fixtures.Kickoff.time", confidence: "EXTRACTED", strategy: "deep-qualified" });
    // The import binds `Fixtures` to the cars package; the path written in full does not go through it.
    expect(at(links, f, 10, "k.time")).toMatchObject({ targetFile: "src/com/example/cars/Fixtures.java", targetSymbol: "Fixtures.Kickoff.time" });
    expect(at(links, f, 12, "p.time")).toMatchObject({ targetFile: "src/com/example/league/Fixtures.java", targetSymbol: "Fixtures.Kickoff.time" });
    // A package no declaration bears out confirms nothing.
    expect(at(links, f, 13, "com.example.nowhere.Fixtures.Kickoff.open().time")?.confidence).not.toBe("EXTRACTED");
  }, 120_000);

  it("C#: links the nested class's member, types the var and the chain", async () => {
    const links = await run(CS);
    const f = "Referee.cs";
    expect(at(links, f, 4, "League.Fixtures.Kickoff.Open")).toMatchObject({ targetFile: "Fixtures.cs", targetSymbol: "Fixtures.Kickoff.Open", confidence: "INFERRED", strategy: "class-name" });
    expect(at(links, f, 5, "Cars.Fixtures.Kickoff.Open")).toMatchObject({ targetFile: "CarFixtures.cs", targetSymbol: "Fixtures.Kickoff.Open", strategy: "class-name" });
    expect(at(links, f, 6, "League.Fixtures.Kickoff.Open().Time")).toMatchObject({ targetFile: "Fixtures.cs", targetSymbol: "Fixtures.Kickoff.Time" });
    expect(at(links, f, 8, "k.Time")).toMatchObject({ targetFile: "Fixtures.cs", targetSymbol: "Fixtures.Kickoff.Time" });
    expect(at(links, f, 9, "Nowhere")?.strategy).not.toBe("class-name");
    // Written through the enclosing namespace's tail, with a namesake nested in another owner.
    expect(at(links, "Scout.cs", 4, "Fixtures.Kickoff.Open().Time")).toMatchObject({ targetFile: "Fixtures.cs", targetSymbol: "Fixtures.Kickoff.Time" });
    expect(at(links, "Scout.cs", 6, "k.Time")).toMatchObject({ targetFile: "Fixtures.cs", targetSymbol: "Fixtures.Kickoff.Time" });
  }, 120_000);

  it("types a builder chain on an imported owner's nested class, as certain as the written path", async () => {
    const links = await run(BUILDERS);
    expect(at(links, "src/b/Referee.java", 5, "Fixtures.Kickoff.builder().name(null).build")).toMatchObject({ targetSymbol: "Fixtures.Kickoff.KickoffBuilder.build", confidence: "EXTRACTED", strategy: "deep-qualified" });
    // Written through the full package path, the file the path names is the one read for the declarers.
    expect(at(links, "src/c/Scout.java", 4, "a.Fixtures.Kickoff.builder().name(null).build")).toMatchObject({ targetSymbol: "Fixtures.Kickoff.KickoffBuilder.build", confidence: "EXTRACTED", strategy: "deep-qualified" });
  }, 120_000);
});
