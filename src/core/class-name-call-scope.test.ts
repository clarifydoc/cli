/**
 * `Checks.ok()` in the languages whose packages hold top-level classes only (Java, Kotlin, Groovy, Scala): the class is one
 * the file's package or an import puts in scope. A namesake of another package is no target where the name can only be a
 * library's, and a nested namesake is none beside the class an import brings.
 */
import { describe, it, expect } from "vitest";
import { analyzeEach } from "./scan-testkit.js";
import { buildSymbolLinks } from "./symbol-linker.js";
import type { Language, SubProject } from "../types/analysis.js";

const LANGUAGES: Record<string, Language> = { java: "java", kt: "kotlin", groovy: "groovy", scala: "scala" };
const language = (rel: string): Language => LANGUAGES[rel.split(".").pop()!]!;

/** The links of `file` as `callName -> target file name target symbol`; with `projects`, each top folder is one of them. */
async function linksOf(files: Record<string, string>, file: string, projects: SubProject[] = []): Promise<string[]> {
  const projectOf = projects.length > 0 ? (rel: string) => rel.split("/")[0]! : undefined;
  return buildSymbolLinks(await analyzeEach(files, { language, projectOf }), projects)
    .filter((l) => l.sourceFile === file && l.relation !== "reference")
    .map((l) => `${l.callName} -> ${l.targetFile.split("/").slice(-2).join("/")} ${l.targetSymbol}`);
}

describe("a class only a library import can bring", () => {
  const CHECKS = { "src/com/example/support/Checks.java": "package com.example.support;\npublic class Checks {\n  public static void ok() {}\n}\n" };
  const OK = ["Checks.ok -> support/Checks.java Checks.ok"];
  const java = (head: string, body = "  void go() { Checks.ok(); }\n"): string => `${head}\nclass Pit {\n${body}}\n`;
  const inLeague = (imports: string, body?: string): Promise<string[]> => {
    const pit = "src/com/example/league/Pit.java";
    return linksOf({ ...CHECKS, [pit]: java(`package com.example.league;\n${imports}`, body) }, pit);
  };

  it("Java: a library's package wildcard names no class of a package the file neither shares nor imports", async () => {
    expect(await inLeague("import org.thirdparty.*;")).toEqual([]);
  });

  it("Java: nor does a member named like a store's", async () => {
    const store = { "src/com/example/stock/Store.java": "package com.example.stock;\npublic class Store {\n  public static void save(int a) {}\n}\n" };
    const pit = "src/com/example/league/Pit.java";
    const source = (imports: string): string => java(`package com.example.league;\n${imports}`, "  void go() { Store.save(3); }\n");
    expect(await linksOf({ ...store, [pit]: source("import org.thirdparty.*;") }, pit)).toEqual([]);
    expect(await linksOf({ ...store, [pit]: source("import com.example.stock.*;") }, pit)).toEqual(["Store.save -> stock/Store.java Store.save"]);
  });

  it("Java: the project's package wildcard beside it does", async () => {
    expect(await inLeague("import org.thirdparty.*;\nimport com.example.support.*;")).toEqual(OK);
  });

  it("Java: a class of the file's own package", async () => {
    const pit = "src/com/example/support/Pit.java";
    expect(await linksOf({ ...CHECKS, [pit]: java("package com.example.support;\nimport org.thirdparty.*;") }, pit)).toEqual(OK);
  });

  it("Java: the full path needs no import", async () => {
    expect(await inLeague("import org.thirdparty.*;", "  void go() { com.example.support.Checks.ok(); }\n")).toEqual(["com.example.support.Checks.ok -> support/Checks.java Checks.ok"]);
  });

  it("Java: a file without a package line is judged by no package", async () => {
    expect(await linksOf({ ...CHECKS, "src/Pit.java": java("import org.thirdparty.*;") }, "src/Pit.java")).toEqual(OK);
  });

  it("Java: a parameter of the name is a value, judged by its type", async () => {
    const files = {
      ...CHECKS,
      "src/com/example/league/Whistle.java": "package com.example.league;\nclass Whistle {\n  void ok() {}\n}\n",
      "src/com/example/league/Pit.java": java("package com.example.league;", "  void go(Whistle Checks) { Checks.ok(); }\n"),
    };
    expect(await linksOf(files, "src/com/example/league/Pit.java")).toEqual(["Checks.ok -> league/Whistle.java Whistle.ok"]);
  });

  it.each([
    ["src/com/example/league/Pit.kt", "package com.example.league\nimport org.thirdparty.*\nclass Pit {\n  fun go() { Checks.ok() }\n}\n"],
    ["src/com/example/league/Pit.groovy", "package com.example.league\nimport org.thirdparty.*\nclass Pit {\n  void go() { Checks.ok() }\n}\n"],
    ["src/Pit.groovy", "import static org.thirdparty.Checks.*\nclass Pit {\n  void go() { Checks.ok() }\n}\n"],
  ])("%s: the same", async (pit, source) => {
    expect(await linksOf({ ...CHECKS, [pit]: source }, pit)).toEqual([]);
  });

  it("Scala: a wildcard of a library's object", async () => {
    const pit = "src/com/example/league/Pit.scala";
    const checks = { "src/com/example/support/Checks.scala": "package com.example.support\nobject Checks {\n  def ok(): Unit = {}\n}\n" };
    const scala = (imports: string): string => `package com.example.league\n${imports}\nclass Pit {\n  def go(): Unit = { Checks.ok() }\n}\n`;
    expect(await linksOf({ ...checks, [pit]: scala("import org.thirdparty.Checks._") }, pit)).toEqual([]);
    expect(await linksOf({ ...checks, [pit]: scala("import com.example.support._") }, pit)).toEqual(["Checks.ok -> support/Checks.scala Checks.ok"]);
  });
});

describe("a head that may be no bare class name", () => {
  it("Groovy: the last names of an owner path (real-repo FP)", async () => {
    const pit = "src/com/example/league/Pit.groovy";
    // `Script` alone is a class the language imports by default.
    const files = {
      "src/com/example/garage/Garage.java": "package com.example.garage;\npublic abstract class Garage {\n  public static abstract class Script {\n    public static void start() {}\n  }\n}\n",
      [pit]: "package com.example.league\nimport com.example.garage.Garage\nclass Pit {\n  void go() { use(Garage.Script.start()) }\n}\n",
    };
    expect(await linksOf(files, pit)).toEqual(["Script.start -> garage/Garage.java Script.start"]);
  });

  it("Scala: a package object's value may name the class", async () => {
    const pit = "src/com/example/league/Pit.scala";
    const files = {
      "src/com/example/support/Checks.scala": "package com.example.support\nobject Checks {\n  def ok(): Unit = {}\n}\n",
      "src/com/example/league/package.scala": "package com.example\npackage object league {\n  val Checks = com.example.support.Checks\n}\n",
      [pit]: "package com.example.league\nclass Pit {\n  def go(): Unit = Checks.ok()\n}\n",
    };
    expect(await linksOf(files, pit)).toEqual(["Checks.ok -> support/Checks.scala Checks.ok"]);
  });

  it("Scala: a value an import names or brings may be the project's class (real-repo FN)", async () => {
    const files = {
      "src/com/example/support/Checks.scala": "package com.example.support\nobject Checks {\n  def ok(): Unit = {}\n}\n",
      "src/com/example/league/package.scala": "package com.example\npackage object league {\n  val Checks = com.example.support.Checks\n}\n",
      "src/com/example/model/Clubs.scala": "package com.example.model\ntrait ClubPart {\n  object Clubs {\n    def all(): Unit = {}\n  }\n}\nobject Profile extends ClubPart\n",
    };
    const at = async (imports: string, call: string, head = "class Pit"): Promise<string[]> => {
      const pit = "src/com/example/cup/Pit.scala";
      return linksOf({ ...files, [pit]: `package com.example.cup\n${imports}\n${head} {\n  def go(): Unit = { ${call} }\n}\n` }, pit);
    };
    const checks = ["Checks.ok -> support/Checks.scala Checks.ok"], clubs = ["Clubs.all -> model/Clubs.scala Clubs.all"];
    expect(await at("import com.example.league.Checks", "Checks.ok()")).toEqual(checks);
    expect(await at("import com.example.league.{Checks}", "Checks.ok()")).toEqual(checks);
    expect(await at("import com.example.model.Profile.Clubs", "Clubs.all()")).toEqual(clubs);
    expect(await at("", "import part.Clubs\n    Clubs.all()", "class Pit(val part: com.example.model.ClubPart)")).toEqual(clubs);
    // A library's path is none of them.
    expect(await at("import org.thirdparty.Checks", "Checks.ok()")).toEqual([]);
  });

  it("Groovy: a class inherited over two steps brings its nested classes, one the language imports by default too", async () => {
    const file = "src/com/example/league/Pit.groovy";
    const files = {
      "src/com/example/garage/Garage.groovy": "package com.example.garage\nclass Garage {\n  static class Script {\n    static void start() {}\n  }\n}\n",
      "src/com/example/garage/Bay.groovy": "package com.example.garage\nclass Bay extends Garage {\n}\n",
      [file]: "package com.example.league\nimport com.example.garage.Bay\nclass Pit extends Bay {\n  void go() { Script.start() }\n}\n",
    };
    expect(await linksOf(files, file)).toEqual(["Script.start -> garage/Garage.groovy Script.start"]);
  });

  it("Kotlin: a type alias of the package names it", async () => {
    const pit = "src/com/example/league/Pit.kt";
    const files = {
      "src/com/example/support/Checks.kt": "package com.example.support\nobject Checks {\n  fun ok() {}\n}\n",
      "src/com/example/league/Names.kt": "package com.example.league\ntypealias Checks = com.example.support.Checks\n",
      [pit]: "package com.example.league\nclass Pit {\n  fun go() { Checks.ok() }\n}\n",
    };
    expect(await linksOf(files, pit)).toEqual(["Checks.ok -> support/Checks.kt Checks.ok"]);
  });
});

describe("a package or import line the reader has to understand", () => {
  const call = (lang: string): string => (lang === "scala" ? "class Pit {\n  def go(): Unit = { Checks.ok() }\n}\n" : lang === "kt" ? "class Pit {\n  fun go() { Checks.ok() }\n}\n" : "class Pit {\n  void go() { Checks.ok() }\n}\n");
  const checks = (lang: string, clause: string): string =>
    `${clause}\n${lang === "groovy" ? "class Checks {\n  static void ok() {}\n}\n" : `object Checks {\n  ${lang === "scala" ? "def ok(): Unit = {}" : "fun ok() {}"}\n}\n`}`;

  it.each([
    ["groovy", "package com.example.support /* the shared ones */", "import com.example.support.* // all of them"],
    ["groovy", "package com.example.support; // the shared ones", "import com.example.support.Checks /* one */"],
    ["scala", "package com.example.support // the shared ones", "import com.example.support._ // all of them"],
    ["scala", "package com.example.`support`", "import com.example.`support`.Checks"],
    ["scala", "package com.example.support", "import org.thirdparty.Whistle, com.example.support.Checks"],
    ["scala", "package com.example.support", "import com.example.support.{\n  Checks,\n  Whistle // no more\n}"],
    ["kt", "package com.example.`in`.support", "import com.example.`in`.support.Checks"],
    ["kt", "package com.example.`in`", "import com.example.`in`.*"],
  ])("%s: `%s`, `%s`", async (lang, clause, imports) => {
    const pit = `src/com/example/league/Pit.${lang}`;
    const files = { [`src/com/example/support/Checks.${lang}`]: checks(lang, clause), [pit]: `package com.example.league\n${imports}\n${call(lang)}` };
    expect(await linksOf(files, pit)).toEqual([`Checks.ok -> support/Checks.${lang} Checks.ok`]);
  });
});

describe("a class name several files declare", () => {
  const FILES = {
    "src/com/example/garage/Shop.java": "package com.example.garage;\npublic class Shop {\n  public static class Mechanic {\n    public static void tune() {}\n  }\n}\n",
    "src/com/example/shop/Mechanic.java": "package com.example.shop;\npublic class Mechanic {\n  public static void tune() {}\n}\n",
  };
  const NESTED = "garage/Shop.java Mechanic.tune";
  // Beside the nesting file, so the nearest path is the wrong one.
  const PIT = "src/com/example/garage/pit/Pit.java";
  const pit = (imports: string, head = "class Pit", call = "Mechanic.tune()"): Promise<string[]> =>
    linksOf({ ...FILES, [PIT]: `package com.example.garage.pit;\n${imports}\n${head} {\n  void go() { ${call}; }\n}\n` }, PIT);

  it("is the top-level class of an imported package, not a nested namesake that sits nearer", async () => {
    expect(await pit("import com.example.shop.*;")).toEqual(["Mechanic.tune -> shop/Mechanic.java Mechanic.tune"]);
  });

  it.each([
    ["the import naming it", "import com.example.garage.Shop.Mechanic;", undefined, undefined],
    ["a wildcard of its owner", "import com.example.garage.Shop.*;", undefined, undefined],
    ["the owner's subclass", "import com.example.garage.Shop;", "class Pit extends Shop", undefined],
    ["the owner written before it", "import com.example.garage.Shop;", undefined, "Shop.Mechanic.tune()"],
  ])("is the nested class through %s", async (_, imports, head, call) => {
    expect((await pit(imports, head, call)).map((l) => l.split(" -> ")[1])).toEqual([NESTED]);
  });

  it.each(["java", "kt", "groovy"])("%s: is the imported package's class, not one another file of the caller's package nests", async (lang) => {
    const file = `src/com/example/garage/Pit.${lang}`;
    const pits = (head: string): string => `package com.example.garage\nimport com.example.shop.*\n${head} {\n  ${lang === "kt" ? "fun" : "void"} go() { Mechanic.tune() }\n}\n`;
    expect(await linksOf({ ...FILES, [file]: pits("class Pit") }, file)).toEqual(["Mechanic.tune -> shop/Mechanic.java Mechanic.tune"]);
    // The nested one through inheritance.
    expect((await linksOf({ ...FILES, [file]: pits(lang === "kt" ? "class Pit : Shop()" : "class Pit extends Shop") }, file)).map((l) => l.split(" -> ")[1])).toContain(NESTED);
  });

  it("Scala: is the class of the file's package, wherever the file sits", async () => {
    const mechanic = (pkg: string): string => `package ${pkg}\nobject Mechanic {\n  def tune(): Unit = {}\n}\n`;
    const file = "src/com/example/garage/bay/Pit.scala";
    const files = {
      "src/com/example/garage/Mechanic.scala": mechanic("com.example.garage"),
      "src/com/example/league/Mechanic.scala": mechanic("com.example.league"),
      [file]: "package com.example.league\nclass Pit {\n  def go(): Unit = { Mechanic.tune() }\n}\n",
    };
    expect(await linksOf(files, file)).toEqual(["Mechanic.tune -> league/Mechanic.scala Mechanic.tune"]);
  });

  it("Scala: is the nested class a wildcard of its owner brings, not one a referenced sub-project nests (real-repo FP)", async () => {
    const file = "pit/src/com/example/pit/Pit.scala";
    const files: Record<string, string> = {
      "bay/src/com/example/bay/Notes.scala": "package com.example.bay\nobject Notes {\n  final case class Kit(a: Int, b: Int)\n}\n",
      "pit/src/com/example/pit/Basic.scala": "package com.example.pit\nobject Basic {\n  final case class Kit(a: Int)\n  object Kit {\n    def find(a: Int): Int = a\n  }\n}\n",
      [file]: "package com.example.pit\nimport com.example.pit.Basic._\nobject Pit {\n  def go(): Int = Kit.find(3)\n}\n",
    };
    const projects: SubProject[] = [
      { id: "bay", name: "bay", root: "bay", kind: "sbt", markers: [] },
      { id: "pit", name: "pit", root: "pit", kind: "sbt", markers: [], references: [{ project: "bay", file: "build.sbt" }] },
    ];
    expect(await linksOf(files, file, projects)).toEqual(["Kit.find -> pit/Basic.scala Kit.find"]);
    // A wildcard written relative to the package reaches it too.
    files[file] = files[file]!.replace("com.example.pit.Basic._", "Basic._");
    expect(await linksOf(files, file, projects)).toEqual(["Kit.find -> pit/Basic.scala Kit.find"]);
  });

  it("Scala: is the nested class a wildcard of its owner brings, not a namesake nested beside the caller", async () => {
    const file = "src/com/example/pit/Pit.scala";
    const nest = (pkg: string, owner: string): string =>
      `package com.example.${pkg}\nobject ${owner} {\n  final case class Kit(a: Int)\n  object Kit {\n    def find(a: Int): Int = a\n  }\n}\n`;
    const files = {
      "src/com/example/pit/Notes.scala": nest("pit", "Notes"),
      "src/com/example/yard/Basic.scala": nest("yard", "Basic"),
      [file]: "package com.example.pit\nimport com.example.yard.Basic._\nobject Pit {\n  def go(): Int = Kit.find(3)\n}\n",
    };
    expect(await linksOf(files, file)).toEqual(["Kit.find -> yard/Basic.scala Kit.find"]);
  });
});

describe("a library's class under another name", () => {
  const BOOT = "src/com/example/league/Boot";
  const files = {
    [`${BOOT}.scala`]: "package com.example.league\nclass Boot {\n  def lace(): Int = 3\n}\n",
  };
  const field = async (imports: string, more: Record<string, string> = files, type = "BigBoot"): Promise<string[]> => {
    const pit = "src/com/example/league/Pit.scala";
    const source = `package com.example.league\n${imports}\nclass Pit(inner: ${type}) {\n  def go(): Int = inner.lace()\n}\n`;
    return buildSymbolLinks(await analyzeEach({ ...more, [pit]: source }, { language }), [])
      .filter((l) => l.sourceFile === pit && l.relation !== "reference" && l.confidence !== "AMBIGUOUS").map((l) => `${l.callName} -> ${l.targetSymbol}`);
  };

  it("is not the project's class of its own name (real-repo FP)", async () => {
    expect(await field("import org.thirdparty.api.{Boot => BigBoot}")).toEqual([]);
    expect(await field("import org.thirdparty.api.{\n  Glove,\n  Boot as BigBoot\n}")).toEqual([]);
  });

  it("the project's class under another name still is", async () => {
    expect(await field("import com.example.league.{Boot => BigBoot}")).toEqual(["inner.lace -> Boot.lace"]);
    // Through an object of the file's package, written relative to it.
    const nested = { "src/com/example/league/Locker.scala": "package com.example.league\nobject Locker {\n  class Boot {\n    def lace(): Int = 3\n  }\n}\n" };
    expect(await field("import Locker.{Boot => BigBoot}", nested)).toEqual(["inner.lace -> Boot.lace"]);
    expect(await field("import Locker.Boot", nested, "Boot")).toEqual(["inner.lace -> Boot.lace"]);
  });
});
