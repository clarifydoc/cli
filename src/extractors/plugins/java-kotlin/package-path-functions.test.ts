import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";

/** A Kotlin call written through its package reaches what the package itself declares: a top-level function, a class of a one-name package. */
type L = { sourceFile: string; sourceLine: number; callName: string; targetFile: string; targetSymbol: string; targetLine: number; confidence: string; strategy: string };

const main = "src/main/kotlin/";
const FILES: Record<string, string> = {
  "build.gradle.kts": 'plugins { kotlin("jvm") }\n',
  [`${main}com/example/league/Whistle.kt`]: `package com.example.league

fun whistle(n: Int) = n
fun whistle(name: String) = name
fun kickoff(n: Int, then: () -> Unit = {}) = n
private fun secret() = 1
fun Club.cheer() = 1
class Club(val name: String)
`,
  [`${main}com/example/league/Draw.kt`]: "package com.example.league\n\nfun draw(round: Int, seed: Long) = 1\n",
  [`${main}com/example/league/LateDraw.kt`]: "package com.example.league\n\nfun draw(round: Int, seed: () -> Long) = 2\n",
  [`${main}com/example/league/Toss.kt`]: "package com.example.league\n\nexpect fun toss(): Int\n",
  [`${main}com/example/league/TossImpl.kt`]: "package com.example.league\n\nactual fun toss(): Int = 1\n",
  [`${main}league/Kit.kt`]: "package league\n\nclass Kit(val n: Int)\nfun hoist(n: Int) = n\n",
  "src/test/kotlin/com/example/league/Helper.kt": "package com.example.league\n\nfun onlyInTests() = 1\nfun check() { com.example.league.onlyInTests() }\n",
  // The caller's own package holds a namesake of each.
  [`${main}league/home/Names.kt`]: "package league.home\n\nclass Kit(val n: Int)\nfun hoist(n: Int) = n\nfun whistle(n: Int) = n\n",
  [`${main}league/home/Caller.kt`]: `package league.home

class Caller {
  fun whistle(n: Int) = n
  fun run() {
    com.example.league.whistle(1)
    com.example.league.whistle("a")
    com.example.league.kickoff(1) { }
    com.example.league.draw(1) { 2L }
    com.example.league.toss()
    league.Kit(3)
    league.hoist(4)
    com.example.league.Club("b")
  }
  fun nothing() {
    org.vendor.whistle(1)
    vendor.Kit(1)
    com.example.league.secret()
    com.example.league.cheer()
    com.example.league.missing()
    com.example.league.whistle(1, 2)
    com.example.league.onlyInTests()
    league.missing()
  }
}
`,
};
const HOLDER = "class Holder { fun Kit(n: Int) = n; fun hoist(n: Int) = n }";
/** Files in which `league` is a value or an object: the package is never meant. */
const HELD: Record<string, string> = {
  Param: `${HOLDER}\nfun go(league: Holder) { league.hoist(4); league.Kit(3) }`,
  Local: `${HOLDER}\nfun make() = Holder()\nfun go() { val league = make(); league.hoist(4); league.Kit(3) }`,
  Lambda: "fun go(xs: Unknown) { xs.each { league -> league.hoist(4); league.Kit(3) } }",
  Destructured: "fun go(xs: Unknown) { val (league, n) = xs; league.hoist(4); league.Kit(3) }",
  Loop: "fun go(xs: Unknown) { for (league in xs) { league.hoist(4); league.Kit(3) } }",
  Nested: `${HOLDER}\nfun go() { fun inner(league: Holder) { league.hoist(4); league.Kit(3) } }`,
  Property: "val league = unknown()\nfun go() { league.hoist(4); league.Kit(3) }",
  Imported: "import org.vendor.league\nfun go() { league.hoist(4); league.Kit(3) }",
  Aliased: "import org.vendor.Cup as league\nfun go() { league.hoist(4); league.Kit(3) }",
};
/** The same where another file declares it. */
const BESIDE: Record<string, string> = {
  "top/Top.kt": "package league.top\n\nval league: Unknown = unknown()\n",
  "top/Beside.kt": "package league.top\n\nfun go() { league.hoist(4); league.Kit(3) }\n",
  "globbed/Glob.kt": "package league.globbed\n\nimport league.top.*\n\nfun go() { league.hoist(4); league.Kit(3) }\n",
};
/**
 * A class of the project has a member `league`, so a receiver around the call may be of that class: each a project of its own, its
 * member's declaration and the calling code.
 */
const CALLS = "league.hoist(4); league.Kit(3)";
const MEMBER: Record<string, [declared: string, caller: string]> = {
  "own constructor property": ["", `class Field(val league: Unknown) { fun go() { ${CALLS} } }`],
  "inherited property": ["open class Base { val league: Unknown = unknown() }", `class Heir : Base() { fun go() { ${CALLS} } }`],
  "property the outer class inherits": ["open class Base { val league: Unknown = unknown() }", `class Outer : Base() {\n  inner class Within {\n    fun go() { ${CALLS} }\n  }\n}`],
  "property of a base's companion": ["open class Base {\n  companion object { val league: Unknown = unknown() }\n}", `class Heir : Base() { fun go() { ${CALLS} } }`],
  "property of the extended type": ["class Game { val league: Unknown = unknown() }", `fun Game.go() { ${CALLS} }`],
  "property of a scope function's receiver": ["class Game(val league: Unknown)", `fun go(g: Game) { with(g) { ${CALLS} }; g.apply { ${CALLS} } }`],
  "property of a builder lambda's receiver": ["interface Game { val league: Unknown }", `fun build(block: Game.() -> Unit) {}\nfun go() { build { ${CALLS} } }`],
  "object of the caller's package": ["object league { fun hoist(n: Int) = n }", `fun go() { ${CALLS} }`],
};

describe("Kotlin calls written through a package", () => {
  let links: L[] = [];
  let done: () => Promise<void> = async () => {};
  beforeAll(async () => {
    const s = await scanFiles({
      ...FILES,
      ...Object.fromEntries(Object.entries(HELD).map(([name, body]) => [`${main}league/held${name.toLowerCase()}/${name}.kt`, `package league.held${name.toLowerCase()}\n\n${body}\n`])),
      ...Object.fromEntries(Object.entries(BESIDE).map(([path, body]) => [`${main}league/${path}`, body])),
    });
    links = (s.summary.symbolLinks ?? []) as unknown as L[];
    done = s.done;
  }, 120_000);
  afterAll(() => done());
  const caller = (from: number, to: number) => links
    .filter((l) => l.sourceFile.endsWith("home/Caller.kt") && l.sourceLine >= from && l.sourceLine <= to)
    .sort((a, b) => a.sourceLine - b.sourceLine)
    .map((l) => `${l.sourceLine} ${l.targetFile.slice(main.length)}:${l.targetLine} ${l.targetSymbol} ${l.confidence}`);

  it("reaches the package's function that takes the call, and the class of a one-name package, never a namesake in reach", () => {
    expect(caller(5, 14)).toEqual([
      "6 com/example/league/Whistle.kt:3 whistle(Int) EXTRACTED",
      "7 com/example/league/Whistle.kt:4 whistle(String) EXTRACTED",
      "8 com/example/league/Whistle.kt:5 kickoff EXTRACTED",
      "9 com/example/league/LateDraw.kt:3 draw EXTRACTED",
      // A multiplatform declaration and its implementation: either may be meant.
      "10 com/example/league/Toss.kt:3 toss AMBIGUOUS",
      "11 league/Kit.kt:3 Kit.constructor EXTRACTED",
      "12 league/Kit.kt:4 hoist EXTRACTED",
      "13 com/example/league/Whistle.kt:8 Club.constructor EXTRACTED",
    ]);
  });

  it("links nothing for a library's path, a private, extension or missing name, a count no overload takes, or a test's helper", () => {
    expect(caller(15, 24)).toEqual([]);
    expect(links.filter((l) => l.targetSymbol === "onlyInTests").map((l) => l.sourceFile)).toEqual(["src/test/kotlin/com/example/league/Helper.kt"]);
  });

  it.each([...Object.keys(HELD).map((name) => `${name}.kt`), "top/Beside.kt", "globbed/Glob.kt"])("never takes a nearer `league` for the package: %s", (file) => {
    expect(links.filter((l) => l.sourceFile.endsWith(`/${file}`) && l.targetFile === `${main}league/Kit.kt`)).toEqual([]);
  });

  it.each(Object.entries(MEMBER))("leaves a head alone that a receiver around the call may hold: %s", async (_shape, [declared, caller]) => {
    const kit = `${main}league/Kit.kt`;
    const s = await scanFiles({
      "build.gradle.kts": FILES["build.gradle.kts"]!,
      [kit]: FILES[kit]!,
      [`${main}league/cup/Declared.kt`]: `package league.cup\n\n${declared}\n`,
      [`${main}league/cup/Caller.kt`]: `package league.cup\n\n${caller}\n`,
    });
    try {
      expect(((s.summary.symbolLinks ?? []) as unknown as L[]).filter((l) => l.targetFile === kit)).toEqual([]);
    } finally {
      await s.done();
    }
  });
});
