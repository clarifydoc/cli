import { describe, it, expect } from "vitest";
import { scanFiles } from "./scan-testkit.js";

/**
 * A single-member import (`import a.b.Helpers.shout`) makes its `(reference)` row the way the brace form does, and a
 * Kotlin star import of an object (`import a.Fixtures.*`) brings the object's members into bare scope as Scala's
 * `import Fixtures._` does (E-629). A star import of a package brings in no object member.
 */
describe("Scala single-member import reference", () => {
  it("links the member from the import line, beside the call", async () => {
    const scan = await scanFiles({
      "build.sbt": `lazy val root = project.in(file("."))\n`,
      "src/main/scala/league/Helpers.scala": `package league
object Helpers { def shout(s: String): String = s.toUpperCase }
`,
      "src/main/scala/league/Other.scala": `package league
object Other { def shout(s: String): String = s }
`,
      "src/main/scala/cup/Use.scala": `package cup
import league.Helpers.shout
object Use { def go = shout("x") }
`,
    });
    try {
      const rows = scan.summary.symbolLinks!.filter((x) => x.sourceFile.endsWith("Use.scala")).map((x) => `${x.sourceSymbol}:${x.callName}>${x.targetSymbol}`).sort();
      expect(rows).toEqual(["(reference):shout>Helpers.shout", "Use.go:shout>Helpers.shout"]);
    } finally { await scan.done(); }
  });
});

describe("Kotlin object star import", () => {
  it("brings the object's members into scope; a package star import links no namesake object member", async () => {
    const scan = await scanFiles({
      "src/league/Fixtures.kt": `package league
object Fixtures { fun kickoff(): Int = 1 }
`,
      "src/league/Rival.kt": `package league
object Rival { fun kickoff(): Int = 2 }
`,
      "src/cup/Use.kt": `package cup
import league.Fixtures.*
class Use { fun go() = kickoff() }
`,
      "src/cup/Plain.kt": `package cup
import league.*
class Plain { fun go() = kickoff() }
`,
    });
    try {
      const into = (caller: string) => scan.summary.symbolLinks!.filter((x) => x.sourceSymbol === caller).map((x) => `${x.callName}>${x.targetSymbol}`);
      expect(into("Use.go")).toEqual(["kickoff>Fixtures.kickoff"]);
      expect(into("Plain.go")).toEqual([]);
    } finally { await scan.done(); }
  });
});

describe("Kotlin object star import beside a same-package function", () => {
  it("keeps the link on the package's own top-level function, which shadows a star import", async () => {
    const scan = await scanFiles({
      "src/league/Fixtures.kt": `package league
object Fixtures { fun kickoff(): Int = 1 }
`,
      "src/cup/Pkg.kt": `package cup
fun kickoff(): Int = 7
`,
      "src/cup/Use.kt": `package cup
import league.Fixtures.*
class Use { fun go() = kickoff() }
`,
    });
    try {
      const into = scan.summary.symbolLinks!.filter((x) => x.sourceSymbol === "Use.go").map((x) => `${x.callName}>${x.targetFile}`);
      expect(into).toEqual(["kickoff>src/cup/Pkg.kt"]);
    } finally { await scan.done(); }
  });
});
