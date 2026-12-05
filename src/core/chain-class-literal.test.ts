import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";
import type { ProjectAnalysis } from "../types/analysis.js";

/**
 * A call on the result of a generic lookup handed a class literal (`registry.get(Club.class).getName()`) links on the
 * literal's class when the overload taking a `Class<T>` is the one called; the overload taking a `TypeToken<T>`
 * binds nothing, and a call handed no literal keeps the callee's own declared result.
 */
const J = "src/main/java/com/example/league/";
const FILES: Record<string, string> = {
  "pom.xml": `<project><modelVersion>4.0.0</modelVersion><groupId>com.example</groupId><artifactId>league</artifactId><version>1</version></project>\n`,
  [`${J}Registry.java`]: `package com.example.league;

public interface Registry {
  <T> T get(Class<T> type);
  <T> T get(TypeToken<T> token);
  <T> T require(Class<T> type);
  Object lookup(String key);
}
`,
  [`${J}TypeToken.java`]: `package com.example.league;

public class TypeToken<T> {
}
`,
  [`${J}Club.java`]: `package com.example.league;

public class Club {
  public String getName() { return "x"; }
}
`,
  [`${J}Kickoff.java`]: `package com.example.league;

public class Kickoff {
  private final Registry registry;

  public Kickoff(Registry registry) { this.registry = registry; }

  public String viaParam(Registry other) {
    return other.get(Club.class).getName();
  }

  public String viaField() {
    return this.registry.require(Club.class).getName();
  }

  public String viaToken(Registry other, TypeToken<Club> token) {
    return other.get(token).getName();
  }

  public String viaPlain(Registry other) {
    return other.lookup("club").toString();
  }

  public Club own() {
    return pick(Club.class);
  }

  public String viaOwn() {
    return pick(Club.class).getName();
  }

  private <T> T pick(Class<T> type) { return null; }
}
`,
  "src/main/java/com/example/other/Lookup.java": `package com.example.other;

import com.example.league.Registry;
import org.thirdparty.Club;

public class Lookup {
  public String viaQualified(Registry registry) {
    return registry.get(org.thirdparty.Club.class).getName();
  }
}
`,
  "kt/build.gradle.kts": `plugins { kotlin("jvm") version "1.9.0" }\n`,
  "kt/src/main/kotlin/Kick.kt": `package com.example.league

import kotlin.reflect.KClass

class Squad {
    fun title(): String = "squad"
}

class Locator {
    fun <T : Any> find(type: KClass<T>): T = error("none")
    fun <T : Any> findJava(type: Class<T>): T = error("none")
    fun <T : Any> find(token: Array<T>): T = error("none")
}

class Kick {
    fun run(locator: Locator): String = locator.find(Squad::class).title()

    fun runJava(locator: Locator): String = locator.findJava(Squad::class.java).title()
}
`,
};

describe("a chain whose first call is handed a class literal", () => {
  let dir = "";
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-class-literal-"));
    for (const [rel, text] of Object.entries(FILES)) {
      await mkdir(dirname(join(dir, rel)), { recursive: true });
      await writeFile(join(dir, rel), text);
    }
    await analyze({ projectRoot: dir, outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    summary = await loadReportSummary(join(dir, "out"));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const target = (file: string, from: string, leaf: string) =>
    summary.symbolLinks.filter((l) => l.sourceFile === file && l.sourceSymbol === from && l.callName.endsWith(leaf)).map((l) => `${l.targetFile}:${l.targetSymbol}`);

  it("types a call on a parameter, a field and an own method by the literal's class", () => {
    expect(target(`${J}Kickoff.java`, "Kickoff.viaParam", ".getName")).toEqual([`${J}Club.java:Club.getName`]);
    expect(target(`${J}Kickoff.java`, "Kickoff.viaField", ".getName")).toEqual([`${J}Club.java:Club.getName`]);
    expect(target(`${J}Kickoff.java`, "Kickoff.viaOwn", ".getName")).toEqual([`${J}Club.java:Club.getName`]);
  });

  it("types nothing through the TypeToken overload or a call with no literal", () => {
    expect(target(`${J}Kickoff.java`, "Kickoff.viaToken", ".getName")).toEqual([]);
    expect(target(`${J}Kickoff.java`, "Kickoff.viaPlain", ".toString")).toEqual([]);
  });

  it("types nothing where the literal is written through a package (a library's class beside the project's namesake)", () => {
    expect(target("src/main/java/com/example/other/Lookup.java", "Lookup.viaQualified", ".getName")).toEqual([]);
  });

  it("reads a Kotlin KClass literal the same way", () => {
    expect(target("kt/src/main/kotlin/Kick.kt", "Kick.run", ".title")).toEqual(["kt/src/main/kotlin/Kick.kt:Squad.title"]);
    expect(target("kt/src/main/kotlin/Kick.kt", "Kick.runJava", ".title")).toEqual(["kt/src/main/kotlin/Kick.kt:Squad.title"]);
  });
});
