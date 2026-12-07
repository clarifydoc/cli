import { describe, it, expect } from "vitest";
import { scanFiles } from "./scan-testkit.js";

/**
 * A static call written through a whole package path that no project package spells (`java.nio.file.Files.copy(…)`) is that
 * library class's: the project's one method of the leaf, on another class, is no guess for it. A head the caller's own
 * field holds is a value, so the guess stands there.
 */
type L = { sourceFile: string; sourceLine: number; callName: string; targetFile: string; strategy: string };

const FILES: Record<string, string> = {
  "build.gradle": "apply plugin: 'groovy'\n",
  "src/main/groovy/com/example/garage/PitchTools.groovy": "package com.example.garage\n\nclass PitchTools {\n  static void markLines(String a, String b) {}\n}\n",
  "src/main/groovy/com/example/garage/Referee.groovy": "package com.example.garage\n\nclass Referee {\n  def run() {\n    java.nio.file.Paths.markLines(\"a\", \"b\")\n  }\n}\n",
  "src/main/java/com/example/garage/Coach.java": "package com.example.garage;\n\npublic class Coach {\n  void run() {\n    java.nio.file.Paths.markLines(\"a\", \"b\");\n  }\n}\n",
  "src/main/groovy/com/example/garage/Steward.groovy": "package com.example.garage\n\nclass Steward {\n  def java\n  def run() {\n    java.nio.file.Paths.markLines(\"a\", \"b\")\n  }\n}\n",
  "src/main/scala/com/example/garage/Scout.scala": "package com.example.garage\n\nclass Scout {\n  def run(): Unit = {\n    java.nio.file.Paths.markLines(\"a\", \"b\")\n  }\n}\n",
};

describe("a call through a library's package path", () => {
  it("links no project namesake method by name alone, unless the head is the caller's field", async () => {
    const s = await scanFiles(FILES);
    try {
      const links = (s.summary.symbolLinks ?? []) as unknown as L[];
      const from = (file: string) => links.filter((l) => l.sourceFile.endsWith(file) && l.callName.endsWith("markLines"));
      expect(from("Referee.groovy")).toEqual([]);
      expect(from("Coach.java")).toEqual([]);
      expect(from("Scout.scala")).toEqual([]);
      expect(from("Steward.groovy")).toEqual([expect.objectContaining({ targetFile: "src/main/groovy/com/example/garage/PitchTools.groovy" })]);
    } finally {
      await s.done();
    }
  }, 120_000);
});
