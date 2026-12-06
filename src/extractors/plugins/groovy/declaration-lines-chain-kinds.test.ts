/**
 * E-657: a method's own declaration line inside a body is no call; an argument that is a call result states its chain; a trailing
 * closure fits a one-method interface and no concrete class; a property read off a construction goes through the getter.
 */
import { describe, expect, it } from "vitest";
import { analyzeEach, scanFiles } from "../../../core/scan-testkit.js";
import { constructedChain, methodArguments } from "./construction-args.js";

const LEAGUE = "src/main/java/com/example/league";
const FILES: Record<string, string> = {
  "pom.xml": "<project></project>\n",
  [`${LEAGUE}/Action.java`]: `package com.example.league;
public interface Action<T> {
  void execute(T value) throws Exception;
  default Action<T> then(Action<T> next) { return next; }
  static <T> Action<T> noop() { return v -> { }; }
}
`,
  [`${LEAGUE}/KickoffOptions.java`]: `package com.example.league;
public class KickoffOptions { }
`,
  [`${LEAGUE}/Referee.java`]: `package com.example.league;
public interface Referee {
  static String value(String key) { return key; }
  static String value(String key, KickoffOptions options) { return key; }
  static String value(String key, Action<String> config) { return key; }
}
`,
  [`${LEAGUE}/Match.java`]: `package com.example.league;
public class Match {
  public void kick(int power) { }
  public void kick(String note, int power) { }
}
`,
  [`${LEAGUE}/Scanner.java`]: `package com.example.league;
public class Scanner {
  public static void scan(String path) { }
  public static void scan(Match match) { }
  public static void scan(KickoffOptions options) { }
}
`,
  "src/test/groovy/com/example/league/RefereeSpec.groovy": `package com.example.league

class RefereeSpec {
  Match match(String name) { new Match() }

  def run() {
    Referee.value("yaml") { builder -> builder.toString() }
    Referee.value("yaml", new KickoffOptions())
    Scanner.scan(match("x"))
    def sub = new Match() {
      void kick(int power) {
        println power
      }
    }
  }
}
`,
};

const spec = "src/test/groovy/com/example/league/RefereeSpec.groovy";

describe("Groovy declaration lines, chain kinds and closure arguments (E-657)", () => {
  it("records no call for a method declared inside a body, and keeps the calls inside its parameter list", async () => {
    const [a] = await analyzeEach({ "Spec.groovy": "class Spec {\n  def run(r) {\n    def sub = new Object() {\n      void kick(int power) {\n        println power\n      }\n      String name(String n = fallback()) { n }\n    }\n    r.kick(1)\n  }\n}\n" }, { language: "groovy" });
    const names = a!.classes[0]!.methods[0]!.calls.map((c) => c.name);
    expect(names).not.toContain("kick");
    expect(names).not.toContain("name");
    expect(names).toContain("r.kick");
    expect(names).toContain("fallback");
  });

  it("links no self call for the declaration line of an anonymous class's method", async () => {
    const scan = await scanFiles(FILES);
    try {
      const links = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === spec && l.callName === "kick");
      expect(links).toEqual([]);
    } finally {
      await scan.done();
    }
  });

  it("states a call result as a chain kind, and a closure as a lambda kind", () => {
    const read = (text: string) => methodArguments(text, text.indexOf("(") + 1);
    expect(read(`Scanner.scan(file("a.txt"))`)).toEqual({ argCount: 1, argKinds: [`.file("a.txt")`] });
    expect(read(`r.add(club.name, other.items.first())`)).toEqual({ argCount: 2, argKinds: [".club.name", ".other.items.first()"] });
    expect(read(`r.add(a ? b : c)`)).toEqual({ argCount: 1 });
    expect(read(`r.add(list[0])`)).toEqual({ argCount: 1 });
    expect(read(`r.add(club?.name)`)).toEqual({ argCount: 1 });
    expect(read(`r.add(make("a)"))`)).toEqual({ argCount: 1 });
    expect(read(`r.value("k") { a, b -> a }`)).toEqual({ argCount: 2, argKinds: ["string", "->2"] });
    expect(read(`r.value("k") { -> 1 }`)).toEqual({ argCount: 2, argKinds: ["string", "->0"] });
    expect(read(`r.value("k", { x -> x })`)).toEqual({ argCount: 2, argKinds: ["string", "->1"] });
  });

  it("reads a chain off a construction, its arguments left out", () => {
    expect(constructedChain("new Pitch(System.getProperty(\"dir\")).absoluteFile")).toBe("new Pitch().absoluteFile");
    expect(constructedChain("new Pitch(p).next().home;")).toBe("new Pitch().next().home");
    expect(constructedChain("new Pitch(p)")).toBeNull();
    expect(constructedChain("new Pitch(p).home + 1")).toBeNull();
    expect(constructedChain("new Pitch(p)?.home")).toBeNull();
    expect(constructedChain("new Pitch(p")).toBeNull();
  });

  it("types an argument that is a call result by the call's declared result", async () => {
    const scan = await scanFiles(FILES);
    try {
      const java = FILES[`${LEAGUE}/Scanner.java`]!.split("\n");
      const reach = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === spec && l.callName === "Scanner.scan").map((l) => ({ line: java[l.targetLine - 1]!.trim(), confidence: l.confidence }));
      expect(reach).toEqual([{ line: "public static void scan(Match match) { }", confidence: "INFERRED" }]);
    } finally {
      await scan.done();
    }
  });

  it("links a trailing closure to the one-method interface parameter, never to the options class", async () => {
    const scan = await scanFiles(FILES);
    try {
      const java = FILES[`${LEAGUE}/Referee.java`]!.split("\n");
      const reach = (line: number) => (scan.summary.symbolLinks ?? [])
        .filter((l) => l.sourceFile === spec && l.sourceLine === line && l.callName === "Referee.value")
        .map((l) => `${l.confidence} ${java[l.targetLine - 1]!.trim()}`);
      expect(reach(7)).toEqual(["INFERRED static String value(String key, Action<String> config) { return key; }"]);
      expect(reach(8)).toEqual(["INFERRED static String value(String key, KickoffOptions options) { return key; }"]);
    } finally {
      await scan.done();
    }
  });

  it("types a local by a property read off a construction, through the getter", async () => {
    const scan = await scanFiles({
      "pom.xml": "<project></project>\n",
      "src/test/groovy/com/example/league/Env.groovy": `package com.example.league

class Pitch {
  Pitch getHome() { this }
  File getFile() { null }
  void mark(String note) { }
}

class Other {
  void mark(String note) { }
}

class Env {
  def run() {
    def home = new Pitch().home
    home.mark("a")
    def file = new Pitch().file
    file.mark("b")
  }
}
`,
    });
    try {
      const links = (scan.summary.symbolLinks ?? []).filter((l) => l.callName.endsWith(".mark"));
      expect(links.map((l) => `${l.callName} ${l.targetSymbol}`)).toEqual(["home.mark Pitch.mark"]);
    } finally {
      await scan.done();
    }
  });
});
