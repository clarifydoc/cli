/**
 * A class its declaration marks `private` (a Java nested class, a Kotlin file-private class) is nameable in its own file
 * only: another file's generic type argument or type reference of that name means a class elsewhere, not this one
 * (real-repo FP: a wildcard-imported `Task` taken for a private nested helper of an unrelated module).
 */
import { describe, it, expect } from "vitest";
import { buildSymbolLinks } from "./symbol-linker.js";
import { aggregateTypeBlast } from "./data-model-blast.js";
import { analyzeEach } from "./scan-testkit.js";

const files = {
  "cache/Pantry.java": "package com.example.cache;\n\npublic class Pantry {\n  private static class Task {\n    void run() {}\n  }\n  void go() { new Task().run(); }\n}\n",
  "build/Plugin.java": [
    "package com.example.build;", "", "import org.example.lib.*;", "",
    "public class Plugin {",
    "  void apply(Object project) {",
    "    project.getTasks().getByName(\"start\").doLast(new Action<Task>() {",
    "      public void execute(Task t) { t.run(); }",
    "    });",
    "  }",
    "}", "",
  ].join("\n"),
  "build/Rally.java": [
    "package com.example.build;", "", "import org.example.lib.*;", "",
    "public class Rally {",
    "  void apply(Object project) {",
    "    project.getTasks().doLast(new Action<Job>() { public void execute(Job t) {} });",
    "  }",
    "}", "",
  ].join("\n"),
  "cache/Pit.java": "package com.example.cache;\n\npublic class Pit {\n  private static class Job { void run() {} }\n}\n",
};

describe("a private class outside its file", () => {
  it("is no target of a type argument, a type reference or a lookalike", async () => {
    const a = await analyzeEach(files, { language: "java" });
    const links = buildSymbolLinks(a).filter((l) => l.sourceFile === "build/Plugin.java").map((l) => `${l.callName} -> ${l.targetFile}`);
    expect(links.filter((x) => x.startsWith("new Action<Task>"))).toEqual([]);
    const blast = aggregateTypeBlast(a);
    const used = [...blast.entries()].flatMap(([file, rows]) => rows.map((r) => `${file}::${r.typeName}:${[...r.usedByFiles].join(",")}`));
    expect(used.filter((u) => u.startsWith("cache/Pantry.java::Task") && u.includes("build/Plugin.java"))).toEqual([]);
  });

  it("is no target of a static call through the bare class name", async () => {
    const f = {
      "cache/Pantry.java": "package com.example.cache;\n\npublic class Pantry {\n  private static class Task {\n    public static void make() {}\n  }\n  void go() { Task.make(); }\n}\n",
      "build/Plugin.java": "package com.example.build;\n\nimport org.example.lib.*;\n\npublic class Plugin {\n  void apply() { Task.make(); }\n}\n",
    };
    const links = buildSymbolLinks(await analyzeEach(f, { language: "java" }));
    const of = (file: string) => links.filter((l) => l.sourceFile === file && l.callName === "Task.make").map((l) => l.targetFile);
    expect(of("build/Plugin.java")).toEqual([]);
    expect(of("cache/Pantry.java")).toEqual(["cache/Pantry.java"]);
  });

  it("a Kotlin class with a private constructor is a public class (real-repo FP)", async () => {
    const f = {
      "league/Fixtures.kt": "package com.example.league\n\nclass Fixtures private constructor() {\n  companion object {\n    fun default(): Fixtures = Fixtures()\n  }\n}\n",
      "league/Season.kt": "package com.example.league\n\nclass Season {\n  fun open() { Fixtures.default() }\n}\n",
    };
    const links = buildSymbolLinks(await analyzeEach(f, { language: "kotlin" }));
    expect(links.filter((l) => l.sourceFile === "league/Season.kt" && l.callName === "Fixtures.default").map((l) => l.targetFile)).toEqual(["league/Fixtures.kt"]);
  });

  it("keeps its own file's reference to it", async () => {
    const a = await analyzeEach(files, { language: "java" });
    const own = buildSymbolLinks(a).filter((l) => l.sourceFile === "cache/Pantry.java").map((l) => `${l.callName} -> ${l.targetFile}`);
    expect(own).toContain("new Task -> cache/Pantry.java");
  });

  it("a nested class not marked private is still the target of the type argument (control)", async () => {
    const open = { ...files, "cache/Pit.java": files["cache/Pit.java"].replace("private static", "public static") };
    const link = async (f: Record<string, string>) =>
      buildSymbolLinks(await analyzeEach(f, { language: "java" })).filter((l) => l.sourceFile === "build/Rally.java").map((l) => `${l.callName} -> ${l.targetFile}`);
    expect(await link(open)).toContain("new Action<Job> -> cache/Pit.java");
    expect(await link(files)).not.toContain("new Action<Job> -> cache/Pit.java");
  });
});
