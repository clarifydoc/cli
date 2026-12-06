/**
 * E-646: a `def` local takes the class its initializer constructs only when that is the whole initializer; Groovy's
 * default imports bind a bare `File` to the library over a nested project namesake; a method call states its argument
 * count, so `referee.register(x)` reaches the overload of that arity.
 */
import { describe, expect, it } from "vitest";
import { analyzeEach, scanFiles } from "../../../core/scan-testkit.js";
import { methodArguments } from "./construction-args.js";

const LEAGUE = "src/main/java/com/example/league";
const FILES = {
  "pom.xml": "<project></project>\n",
  [`${LEAGUE}/Fixtures.java`]: `package com.example.league;
public class Fixtures {
  public static final class File {
    public File(String name, int seats) { }
    public void kick() { }
  }
}
`,
  [`${LEAGUE}/Referee.java`]: `package com.example.league;
public class Referee {
  public void whistle() { }
}
`,
  [`${LEAGUE}/RefereeBuilder.java`]: `package com.example.league;
public class RefereeBuilder {
  public Garage build() { return null; }
  public void whistle() { }
}
`,
  [`${LEAGUE}/Garage.java`]: `package com.example.league;
public class Garage {
  public void whistle() { }
}
`,
  [`${LEAGUE}/Register.java`]: `package com.example.league;
public class Register {
  public void add(Object car) { }
  public void add(String club, Object car) { }
  public void add(String club, Object car, int seats) { }
}
`,
  "src/test/groovy/com/example/other/MatchSpec.groovy": `package com.example.other
import com.example.league.*
class MatchSpec {
  def run(register, car) {
    def file = new File("tigers", 2)
    file.kick()
    def made = new RefereeBuilder().build()
    made.whistle()
    def whole = new Referee()
    whole.whistle()
    register.add(car)
    def reg = new Register()
    reg.add("tigers", car)
    reg.add("tigers", car, 3)
  }
  def close(car) {
    def reg = new Register()
    reg.add("tigers", car) { it }
  }
}
`,
};

describe("Groovy locals, default imports and method arity (E-646)", () => {
  it("types a def local by a whole construction, and one built through a call by what that call returns, never by the builder", async () => {
    const scan = await scanFiles(FILES);
    try {
      const links = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile.endsWith("MatchSpec.groovy") && l.callName.endsWith("whistle"));
      expect(links.map((l) => `${l.sourceLine} ${l.callName} ${l.targetFile.split("/").pop()}`)).toEqual(["8 made.whistle Garage.java", "10 whole.whistle Referee.java"]);
    } finally {
      await scan.done();
    }
  });

  it("binds a bare default-imported name to the library over a nested project namesake", async () => {
    const scan = await scanFiles(FILES);
    try {
      const links = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile.endsWith("MatchSpec.groovy") && (l.sourceLine === 5 || l.sourceLine === 6));
      expect(links).toEqual([]);
    } finally {
      await scan.done();
    }
  });

  it("keeps the nested class when the file imports it or the class it sits in is extended", async () => {
    const imported = await scanFiles({
      ...FILES,
      "src/test/groovy/com/example/other/MatchSpec.groovy": FILES["src/test/groovy/com/example/other/MatchSpec.groovy"].replace("import com.example.league.*", "import com.example.league.Fixtures.File"),
    });
    try {
      const links = (imported.summary.symbolLinks ?? []).filter((l) => l.sourceFile.endsWith("MatchSpec.groovy") && l.sourceLine === 5 && l.callName === "File");
      expect(links.length).toBe(1);
      expect(links[0]!.targetFile).toMatch(/Fixtures\.java$/);
    } finally {
      await imported.done();
    }
    const extended = await scanFiles({
      ...FILES,
      "src/test/groovy/com/example/other/MatchSpec.groovy": FILES["src/test/groovy/com/example/other/MatchSpec.groovy"]
        .replace("import com.example.league.*", "import com.example.league.Fixtures")
        .replace("class MatchSpec {", "class MatchSpec extends Fixtures {"),
    });
    try {
      const links = (extended.summary.symbolLinks ?? []).filter((l) => l.sourceFile.endsWith("MatchSpec.groovy") && l.sourceLine === 5 && l.callName === "File");
      expect(links.length).toBe(1);
    } finally {
      await extended.done();
    }
  });

  it("links a method call to the overload of its arity, a trailing closure counted", async () => {
    const scan = await scanFiles(FILES);
    try {
      const java = FILES[`${LEAGUE}/Register.java`].split("\n");
      const reach = (line: number) => (scan.summary.symbolLinks ?? [])
        .filter((l) => l.sourceFile.endsWith("MatchSpec.groovy") && l.sourceLine === line && l.callName === "reg.add")
        .map((l) => java[l.targetLine - 1]!.trim());
      expect(reach(13)).toEqual(["public void add(String club, Object car) { }"]);
      expect(reach(14)).toEqual(["public void add(String club, Object car, int seats) { }"]);
      // `add("tigers", car) { … }` passes three arguments: the closure is the last.
      expect(reach(18)).toEqual(["public void add(String club, Object car, int seats) { }"]);
    } finally {
      await scan.done();
    }
  });

  it("states a method call's arguments, a trailing closure as one more, and none for a map or a spread", () => {
    const read = (text: string) => methodArguments(text, text.indexOf("(") + 1);
    expect(read(`r.register("foo")`)).toEqual({ argCount: 1, argKinds: ["string"] });
    expect(read(`r.first(type, Function.identity())`)).toEqual({ argCount: 2, argKinds: ["@type", ".Function.identity()"] });
    expect(read(`chain.get("x") { render "y" }`)).toEqual({ argCount: 2, argKinds: ["string", "->"] });
    expect(read(`chain.all() { }`)).toEqual({ argCount: 1, argKinds: ["->"] });
    expect(read(`r.run()`)).toEqual({ argCount: 0 });
    expect(read(`render(view: "list", model: m)`)).toBeNull();
    expect(read(`r.add(*parts)`)).toBeNull();
    expect(read(`r.add(a,`)).toBeNull();
  });

  it("keeps one row per distinct call shape of a method", async () => {
    const [a] = await analyzeEach({ "Spec.groovy": "class Spec {\n  def run(r, x) {\n    r.add(x)\n    r.add(x, 1)\n    r.add(x)\n  }\n}\n" }, { language: "groovy" });
    expect(a!.classes[0]!.methods[0]!.calls.map((c) => `${c.name}/${c.argCount}`)).toEqual(["r.add/1", "r.add/2"]);
  });

  it("reads a line of many unclosed calls in linear time", async () => {
    const wide = `class Spec {\n  def run(r) {\n    ${"r.f(".repeat(30000)}\n  }\n}\n`;
    const started = Date.now();
    await analyzeEach({ "Spec.groovy": wide }, { language: "groovy" });
    expect(Date.now() - started).toBeLessThan(3000);
  });
});
