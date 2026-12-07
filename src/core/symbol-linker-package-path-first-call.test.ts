import { describe, it, expect } from "vitest";
import { scanFiles } from "./scan-testkit.js";

/**
 * E-666: the first call of a call written through a full package path links EXTRACTED when the path's leading run is a package a
 * file declares (as an import would), where a path no declaration bears out, a shadowed head and a namespace a language completes
 * from the caller's own stay guesses.
 */
type L = { sourceFile: string; sourceLine: number; callName: string; targetFile: string; targetSymbol: string; confidence: string; strategy: string };

const FILES: Record<string, string> = {
  "pom.xml": "<project></project>\n",
  "src/main/java/com/example/league/Fixtures.java": "package com.example.league;\npublic class Fixtures {\n  public static Fixtures open() { return new Fixtures(); }\n  public Fixtures next() { return this; }\n}\n",
  "src/main/java/com/example/cars/Fixtures.java": "package com.example.cars;\npublic class Fixtures {\n  public static Fixtures open() { return new Fixtures(); }\n  public Fixtures next() { return this; }\n}\n",
  "src/main/java/com/example/cars/Referee.java": [
    "package com.example.cars;",
    "public class Referee {",
    "  void run(String com) {",
    "    com.example.league.Fixtures.open();",
    "    com.example.league.Fixtures f = new com.example.league.Fixtures();",
    "    com.example.nowhere.Fixtures.open();",
    "    new com.example.nowhere.Fixtures();",
    "  }",
    "  void other() {",
    "    com.example.league.Fixtures.open();",
    "    new com.example.league.Fixtures();",
    "  }",
    "}",
    "",
  ].join("\n"),
  "src/main/kotlin/com/example/kt/Scout.kt": [
    "package com.example.kt",
    "class Scout {",
    "  fun run() {",
    "    com.example.league.Fixtures.open()",
    "    val f = com.example.league.Fixtures()",
    "  }",
    "}",
    "",
  ].join("\n"),
};

describe("a call through a full package path (E-666)", () => {
  const scan = async (files: Record<string, string>): Promise<{ links: L[]; done: () => Promise<void> }> => {
    const s = await scanFiles(files);
    return { links: (s.summary.symbolLinks ?? []) as unknown as L[], done: s.done };
  };
  const at = (links: L[], file: string, line: number, name: string) => links.find((l) => l.sourceFile.endsWith(file) && l.sourceLine === line && l.callName.startsWith(name));

  it("links the first call and a construction EXTRACTED to the class of the declared package, never the caller's namesake", async () => {
    const { links, done } = await scan(FILES);
    try {
      const f = "cars/Referee.java";
      expect(at(links, f, 10, "com.example.league.Fixtures.open")).toMatchObject({ targetFile: "src/main/java/com/example/league/Fixtures.java", confidence: "EXTRACTED", strategy: "deep-qualified" });
      expect(at(links, f, 11, "new com.example.league.Fixtures")).toMatchObject({ targetFile: "src/main/java/com/example/league/Fixtures.java", confidence: "EXTRACTED", strategy: "constructor" });
      // Kotlin writes the same path (Scala and Groovy keep it too: their plugins' package-path-calls tests).
      expect(at(links, "kt/Scout.kt", 4, "com.example.league.Fixtures.open")).toMatchObject({ targetFile: "src/main/java/com/example/league/Fixtures.java", confidence: "EXTRACTED" });
      expect(at(links, "kt/Scout.kt", 5, "com.example.league.Fixtures")).toMatchObject({ targetFile: "src/main/java/com/example/league/Fixtures.java", confidence: "EXTRACTED" });
    } finally {
      await done();
    }
  }, 120_000);

  it("keeps a guess for a path no declared package bears out, and for a head a parameter shadows", async () => {
    const { links, done } = await scan(FILES);
    try {
      const f = "cars/Referee.java";
      expect(at(links, f, 6, "com.example.nowhere")?.confidence).not.toBe("EXTRACTED");
      expect(at(links, f, 7, "new com.example.nowhere")?.confidence).not.toBe("EXTRACTED");
      // `com` is a parameter of `run`: the path may be its members.
      expect(at(links, f, 4, "com.example.league.Fixtures.open")?.confidence).not.toBe("EXTRACTED");
      expect(at(links, f, 5, "new com.example.league.Fixtures")?.confidence).not.toBe("EXTRACTED");
    } finally {
      await done();
    }
  }, 120_000);

  it("keeps C#'s namespace path, which the caller's own namespaces complete, a guess", async () => {
    const { links, done } = await scan({
      "Fixtures.cs": "namespace League {\n  public static class Fixtures {\n    public static int Open() { return 1; }\n  }\n}\n",
      "Referee.cs": "namespace Ref {\n  public class Referee {\n    public void Run() {\n      League.Fixtures.Open();\n    }\n  }\n}\n",
    });
    try {
      expect(at(links, "Referee.cs", 4, "League.Fixtures.Open")?.confidence).not.toBe("EXTRACTED");
    } finally {
      await done();
    }
  }, 120_000);
  it("keeps the guess when the head is a field of the caller's class", async () => {
    const { links, done } = await scan({
      ...FILES,
      "src/main/java/com/example/cars/Garage.java": "package com.example.cars;\npublic class Garage {\n  Holder com;\n  void go() {\n    com.example.league.Fixtures.open();\n    new com.example.league.Fixtures();\n  }\n}\n",
      "src/main/java/com/example/cars/Holder.java": "package com.example.cars;\npublic class Holder {\n  Fixtures example;\n}\n",
    });
    try {
      expect(at(links, "cars/Garage.java", 5, "com.example.league.Fixtures.open")?.confidence).not.toBe("EXTRACTED");
      expect(at(links, "cars/Garage.java", 6, "new com.example.league.Fixtures")?.confidence).not.toBe("EXTRACTED");
    } finally {
      await done();
    }
  });
});
