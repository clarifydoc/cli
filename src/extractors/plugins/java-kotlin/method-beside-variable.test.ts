import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";

/**
 * Java keeps variables and methods apart: `load(squad)` beside a local, a parameter or a loop variable `load` calls the
 * method of the class. Kotlin does not: there a bare call of a local runs the value it holds. (real-repo FN)
 */
describe("a Java method called beside a variable of its name", () => {
  let scan: Awaited<ReturnType<typeof scanFiles>>;
  beforeAll(async () => {
    scan = await scanFiles({
      "java/src/main/java/com/example/league/SquadFiles.java": `package com.example.league;

import static com.example.league.Whistle.whistle;
import java.nio.file.Path;
import java.util.List;
import java.util.function.Supplier;

public final class SquadFiles {
  static void load(Path sheet, int bench) {
    whistle(sheet);
  }

  static Supplier<Path> load(Path sheet) {
    return () -> {
      Path load = sheet.getParent();
      load(load, 7);
      return load;
    };
  }

  static void kickoff(Path load, List<Path> sheets) {
    load(load, 9);
    for (Path whistle : sheets) whistle(whistle);
  }
}
`,
      "java/src/main/java/com/example/league/Whistle.java": `package com.example.league;

import java.nio.file.Path;

public final class Whistle {
  static void whistle(Path sheet) { }
}
`,
      "kotlin/src/main/kotlin/com/example/garage/Bay.kt": `package com.example.garage

fun tow(car: String) {}

fun serve(car: String) {
  val tow = { c: String -> println(c) }
  tow(car)
}
`,
    });
  }, 60_000);
  afterAll(() => scan?.done());

  const calls = (source: string): string[] =>
    scan.summary.symbolLinks!.filter((l) => l.sourceSymbol === source && l.relation === "calls").map((l) => `${l.sourceLine} ${l.targetSymbol}`).sort();

  it("links the overload its arguments fit, from a lambda and beside a parameter", () => {
    expect(calls("SquadFiles.load(Path)")).toEqual(["16 SquadFiles.load(Path,int)"]);
    expect(calls("SquadFiles.kickoff")).toEqual(["22 SquadFiles.load(Path,int)", "23 Whistle.whistle"]);
  });

  it("leaves a Kotlin local called by its name to the value it holds", () => {
    expect(calls("serve").filter((c) => c.endsWith(" tow"))).toEqual([]);
  });
});
