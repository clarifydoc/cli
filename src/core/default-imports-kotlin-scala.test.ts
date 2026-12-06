/**
 * E-659: a bare `Pair(…)` (Kotlin) or `Option(…)` (Scala) is the language's default import, never a project class nested under
 * the same name that the file neither imports nor reaches through a glob or a superclass.
 */
import { describe, expect, it } from "vitest";
import { scanFiles } from "./scan-testkit.js";

const KT = "src/main/kotlin/com/example";
const SC = "src/main/scala/com/example";

const FILES: Record<string, string> = {
  "pom.xml": "<project></project>\n",
  [`${KT}/league/Fixtures.kt`]: `package com.example.league

class Fixtures {
  class Result(val ok: Boolean) { fun kick() {} }
  class Pair(val a: Int, val b: Int) { fun kick() {} }
}

open class Kickoff {
  class Lazy(val a: Int)
}

typealias Verdict = Fixtures.Result
`,
  [`${KT}/other/Bare.kt`]: `package com.example.other

class Bare {
  fun go() {
    val p = Pair(1, 2)
    val r = Result(true)
  }
}
`,
  [`${KT}/other/Imported.kt`]: `package com.example.other

import com.example.league.Fixtures.Pair

class Imported {
  fun go() {
    val p = Pair(1, 2)
  }
}
`,
  [`${KT}/other/Glob.kt`]: `package com.example.other

import com.example.league.Fixtures.*

class Glob {
  fun go() {
    val r = Result(true)
  }
}
`,
  [`${KT}/other/Heir.kt`]: `package com.example.other

import com.example.league.Kickoff

class Heir : Kickoff() {
  fun go() {
    val l = Lazy(1)
  }
}
`,
  [`${SC}/league/Fixtures.scala`]: `package com.example.league

class Fixtures {
  class Option(val ok: Boolean)
  class Match(val a: Int)
}
`,
  [`${SC}/other/Bare.scala`]: `package com.example.other

class Bare {
  def go(): Unit = {
    val o = Option(3)
    val m = new Match(1)
  }
}
`,
  [`${SC}/other/Imported.scala`]: `package com.example.other

import com.example.league.Fixtures.Option

class Imported {
  def go(): Unit = {
    val o = new Option(true)
  }
}
`,
};

describe("default imports of Kotlin and Scala (E-659)", () => {
  const linksOf = async (files: Record<string, string>) => {
    const scan = await scanFiles(files);
    try {
      return (scan.summary.symbolLinks ?? []).filter((l) => l.relation !== "reference").map((l) => `${l.sourceFile.split("/").pop()}:${l.sourceLine} ${l.callName} -> ${l.targetSymbol}`);
    } finally {
      await scan.done();
    }
  };

  it("binds a bare default-imported name to the library over a nested project namesake", async () => {
    const links = await linksOf(FILES);
    expect(links.filter((l) => l.startsWith("Bare.kt"))).toEqual([]);
    expect(links.filter((l) => l.startsWith("Bare.scala") && l.includes("Option"))).toEqual([]);
  }, 120_000);

  it("keeps the nested class an import, a glob, a superclass or a type alias reaches, and a name the list lacks", async () => {
    const links = await linksOf(FILES);
    expect(links).toContain("Imported.kt:7 Pair -> Fixtures.Pair.constructor");
    expect(links).toContain("Glob.kt:7 Result -> Fixtures.Result.constructor");
    expect(links).toContain("Heir.kt:7 Lazy -> Kickoff.Lazy.constructor");
    expect(links).toContain("Bare.scala:6 Match -> Match");
    expect(links).toContain("Imported.scala:7 Option -> Option");
  }, 120_000);
});
