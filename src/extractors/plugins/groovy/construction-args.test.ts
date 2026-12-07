/**
 * E-637: a Groovy construction states its argument count and kinds, so `new ClubClient(whistle)` reaches the one-argument
 * Java constructor; an untyped property initialised by `new Club()` takes that class, under a library import too (real-repo FP shape).
 */
import { describe, expect, it } from "vitest";
import { analyzeEach, scanFiles } from "../../../core/scan-testkit.js";
import { constructedClass, constructionArguments, methodArguments } from "./construction-args.js";

const FILES = {
  "pom.xml": "<project></project>\n",
  "src/main/java/com/example/league/ClubClient.java": `package com.example.league;
public class ClubClient {
  public ClubClient() { }
  public ClubClient(Whistle whistle) { }
  public ClubClient(String name, int seats) { }
}
`,
  "src/main/java/com/example/league/Whistle.java": "package com.example.league;\npublic class Whistle {}\n",
  "src/main/java/com/example/league/Club.java": "package com.example.league;\npublic class Club { public void kickoff() {} }\n",
  "src/test/groovy/com/example/league/ClientSpec.groovy": `package com.example.league
import spock.lang.Specification
class ClientSpec extends Specification {
  def "builds"() {
    given:
    def whistle = new Whistle()
    def none = new ClubClient()
    def one = new ClubClient(whistle)
    def two = new ClubClient("tigers", 3)
    expect:
    one != null
  }
}
`,
  "src/test/groovy/com/example/league/Made.groovy": `package com.example.league
import org.thirdparty.Club
class Made {
  def made = new Club()
  def run() {
    made.kickoff()
  }
}
`,
};

describe("Groovy construction arguments (E-637)", () => {
  it("links each construction to the constructor its argument count names", async () => {
    const scan = await scanFiles(FILES);
    try {
      const java = FILES["src/main/java/com/example/league/ClubClient.java"].split("\n");
      const reach = (line: number) => (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile.endsWith("ClientSpec.groovy") && l.sourceLine === line && l.callName === "ClubClient").map((l) => java[l.targetLine - 1]!.trim());
      expect(reach(7)).toEqual(["public ClubClient() { }"]);
      expect(reach(8)).toEqual(["public ClubClient(Whistle whistle) { }"]);
      expect(reach(9)).toEqual(["public ClubClient(String name, int seats) { }"]);
    } finally {
      await scan.done();
    }
  });

  it("types a def property by its initializer: under a library import it links no project namesake", async () => {
    const scan = await scanFiles(FILES);
    try {
      const hits = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile.endsWith("Made.groovy") && l.callName.endsWith("kickoff"));
      expect(hits).toEqual([]);
    } finally {
      await scan.done();
    }
  });

  it("types it the project's class when the import names it, and without an import in the same package", async () => {
    const scan = await scanFiles({
      ...FILES,
      "src/test/groovy/com/example/league/Made.groovy": FILES["src/test/groovy/com/example/league/Made.groovy"].replace("import org.thirdparty.Club\n", ""),
    });
    try {
      const hits = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile.endsWith("Made.groovy") && l.callName.endsWith("kickoff"));
      expect(hits.length).toBe(1);
      expect(hits[0]!.targetFile).toMatch(/Club\.java$/);
    } finally {
      await scan.done();
    }
  });

  it("types a def initializer only when the construction is the whole expression", () => {
    expect(constructedClass(`new Club()`)).toBe("Club");
    expect(constructedClass(`new league.Club(1, "a") { }`)).toBe("Club");
    expect(constructedClass(`new Club() // home`)).toBe("Club");
    expect(constructedClass(`new ClubBuilder().build()`)).toBeNull();
    expect(constructedClass(`new ClubBuilder() as Club`)).toBeNull();
    expect(constructedClass(`new Club() ?: other`)).toBeNull();
    expect(constructedClass(`new Club(`)).toBeNull();
  });

  it("states no count for named arguments, a spread or a construction that continues on the next line", () => {
    const read = (text: string) => constructionArguments(text, text.indexOf("(") + 1);
    expect(read(`new Club(name: "Tigers", seats: 3)`)).toBeNull();
    expect(read(`new Club(*parts)`)).toBeNull();
    expect(read(`new Club(name,`)).toBeNull();
    expect(read(`new Club("a, b", seats)`)).toEqual({ argCount: 2, argKinds: ["string", "@seats"] });
    expect(read(`new Club(new Player(1), [1, 2], { it })`)).toEqual({ argCount: 3, argKinds: ["Player", "?", "->"] });
    expect(read(`new Club()`)).toEqual({ argCount: 0 });
    // `toString()` ends a chain in a String whatever the receiver is.
    expect(methodArguments(`builder.props(path.toString())`, 14)).toEqual({ argCount: 1, argKinds: ["string"] });
    expect(methodArguments(`builder.props(path.toFile())`, 14)).toEqual({ argCount: 1, argKinds: [".path.toFile()"] });
  });

  it("keeps one call row per distinct shape, never a second unstated row for the same construction", async () => {
    const [a] = await analyzeEach({ "Spec.groovy": "class Spec {\n  def run(whistle) {\n    new ClubClient(whistle)\n    new a.b.ClubClient()\n  }\n}\n" }, { language: "groovy" });
    const calls = a!.classes[0]!.methods[0]!.calls.map((c) => `${c.name}/${c.argCount}`);
    expect(calls).toEqual(["ClubClient/1", "a.b.ClubClient/0"]);
  });

  it("reads a line of long whitespace and a long unclosed argument list in linear time", async () => {
    const wide = `class Spec {\n  def run() {\n    new${" ".repeat(60000)}ClubClient(${"(".repeat(20000)}\n    def x = 1${" ".repeat(60000)}\n  }\n}\n`;
    const started = Date.now();
    await analyzeEach({ "Spec.groovy": wide }, { language: "groovy" });
    expect(Date.now() - started).toBeLessThan(3000);
  });
});
