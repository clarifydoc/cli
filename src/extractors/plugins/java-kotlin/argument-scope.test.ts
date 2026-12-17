import { describe, expect, it } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";

// Which declaration of a name a Kotlin call's variable argument is: the type it has chooses among overloads.
const OVERLOADS = `package com.example.league

open class Crest {
    constructor(raw: String) { println(raw) }
    constructor(other: Crest) { println(other) }
}
interface Scorer { val label: String }
fun glaze(v: Int): Int = v
fun glaze(v: String): Int = 2
fun shine(v: Int): String = "x"
fun shine(v: String): Int = 2
`;

/** The overload each call line of `body` reaches, as `line -> declaration`. */
async function reached(body: string): Promise<string[]> {
  const text = `package com.example.league\n\n${body}`;
  const lines = text.split("\n");
  const scan = await scanFiles({
    "build.gradle.kts": 'plugins { kotlin("jvm") version "2.0.0" }\n',
    "src/main/kotlin/com/example/league/Crest.kt": OVERLOADS,
    "src/main/kotlin/com/example/league/Shadow.kt": text,
  });
  try {
    return scan.summary
      .symbolLinks!.filter((l) => l.sourceFile.endsWith("Shadow.kt") && l.targetFile.endsWith("Crest.kt") && l.strategy !== "reference" && /^(?:Crest|glaze|shine)$/.test(l.callName))
      .sort((a, b) => a.sourceLine - b.sourceLine)
      .map((l) => `${lines[l.sourceLine - 1]!.trim()} -> ${OVERLOADS.split("\n")[l.targetLine - 1]!.trim().replace(/\).*$/, ")")}`);
  } finally {
    await scan.done();
  }
}

describe("a Kotlin variable argument is the declaration its call sees", () => {
  it("a declaration's own initializer still passes the outer variable", async () => {
    expect(
      await reached(`fun crestOf(path: String): Crest {
    val path = Crest(path)
    return path
}
fun typed(v: Int): String {
    val v: String = shine(v)
    return v
}
fun after(v: Int): Int {
    val v: String = "red"
    return glaze(v)
}
fun loop(v: Int) {
    for (v: String in listOf(shine(v))) glaze(v)
}
`),
    ).toEqual([
      "val path = Crest(path) -> constructor(raw: String)",
      "val v: String = shine(v) -> fun shine(v: Int)",
      "return glaze(v) -> fun glaze(v: String)",
      "for (v: String in listOf(shine(v))) glaze(v) -> fun shine(v: Int)",
      "for (v: String in listOf(shine(v))) glaze(v) -> fun glaze(v: String)",
    ]);
  });

  it("a property of an object literal or of a local class is no local of the function", async () => {
    expect(
      await reached(`fun literal(label: Int): Int {
    val scorer = object : Scorer {
        override val label: String = "goal"
    }
    return glaze(label)
}
fun local(label: Int): Int {
    class Badge {
        val label: String = "b"
    }
    return glaze(label)
}
fun built(label: Int): Int {
    class Badge(val label: String)
    return glaze(label)
}
`),
    ).toEqual(Array(3).fill("return glaze(label) -> fun glaze(v: Int)"));
  });

  it("another block's declaration is no local of the call's", async () => {
    expect(
      await reached(`fun attempt(v: Int) {
    try { val v = "red" } catch (e: Exception) { glaze(v) }
}
fun branch(v: Int, on: Boolean) {
    if (on) { val v = "red" } else { glaze(v) }
}
`),
    ).toEqual([
      'try { val v = "red" } catch (e: Exception) { glaze(v) } -> fun glaze(v: Int)',
      'if (on) { val v = "red" } else { glaze(v) } -> fun glaze(v: Int)',
    ]);
  });

  it("a declaration of no stated type keeps the outer variable's", async () => {
    expect(
      await reached(`fun guarded(v: String?): Int {
    val v = v ?: return 0
    return glaze(v)
}
fun chained(v: String?) {
    v?.let { v -> shine(v) }
}
`),
    ).toEqual(["return glaze(v) -> fun glaze(v: String)", "v?.let { v -> shine(v) } -> fun shine(v: String)"]);
  });
});
