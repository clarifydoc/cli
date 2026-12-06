/**
 * A Kotlin type written through its owner (`get<Garage.Bay>()`) is the class nested in that owner; a class declared in a
 * function body is its own file's alone; a top-level class of a package the file neither shares nor imports is no
 * class its bare name means (real-repo FP: test bodies each declaring their own `Config`, a mapped build module's `Color`).
 */
import { describe, it, expect } from "vitest";
import { buildSymbolLinks } from "./symbol-linker.js";
import type { FileAnalysis } from "../types/analysis.js";
import { analyzeEach } from "./scan-testkit.js";

const analyze = (files: Record<string, string>): Promise<FileAnalysis[]> => analyzeEach(files, { language: "kotlin" });

const rows = (a: FileAnalysis[], file: string) =>
  buildSymbolLinks(a).filter((l) => l.sourceFile === file).map((l) => `${l.callName} -> ${l.targetFile}::${l.targetSymbol}`);

describe("a type written through its owner in a container lookup", () => {
  const files = {
    "garage/Garage.kt": "package league.garage\n\nclass Garage {\n    interface Bay {\n        fun park(car: String)\n    }\n}\n",
    "garage/Dock.kt": "package league.garage\n\nclass Dock {\n    interface Bay {\n        fun park(boat: String)\n    }\n}\n",
    "app/Modules.kt": [
      "package league.app", "", "import league.garage.Garage", "",
      "fun wire(scope: Scope) {",
      "    scope.get<Garage.Bay>().park(\"coupe\")",
      "}", "",
    ].join("\n"),
  };

  it("links the nested class the written path names, though the import names the owner only", async () => {
    const r = rows(await analyze(files), "app/Modules.kt");
    expect(r).toContain("scope.get<Garage.Bay>().park -> garage/Garage.kt::Bay.park");
  });
});

describe("a class declared inside a function body", () => {
  const files = {
    "league/Match.kt": "package league\n\ndata class Config(val rounds: Int)\n",
    "league/sub/MatchTest.kt": [
      "package league.sub", "",
      "class MatchTest {",
      "    init {",
      "        test(\"rounds\") {",
      "            data class Config(val rounds: Int)",
      "            val config = Config(3)",
      "        }",
      "    }",
      "}", "",
    ].join("\n"),
  };

  it("records its name on the file", async () => {
    const a = await analyze(files);
    expect(a.find((x) => x.filePath === "league/sub/MatchTest.kt")?.localTypes).toEqual(["Config"]);
    expect(a.find((x) => x.filePath === "league/Match.kt")?.localTypes).toBeUndefined();
  });

  it("is the class the bare name means: another package's top-level namesake is no constructor target", async () => {
    const r = rows(await analyze(files), "league/sub/MatchTest.kt");
    expect(r.filter((x) => x.startsWith("Config ->"))).toEqual([]);
  });
});

describe("a top-level class of a package the file does not share or import", () => {
  const files = {
    "league/Club.kt": "package league\n\nclass Club(val name: String)\n",
    "other/Fan.kt": "package other\n\nclass Fan {\n    fun cheer() = Club(\"home\")\n}\n",
    "same/Referee.kt": "package league\n\nclass Referee {\n    fun call() = Club(\"home\")\n}\n",
    "wild/Coach.kt": "package wild\n\nimport league.*\n\nclass Coach {\n    fun pick() = Club(\"home\")\n}\n",
  };

  it("is no candidate for a bare constructor call", async () => {
    const a = await analyze(files);
    expect(rows(a, "other/Fan.kt").filter((x) => x.startsWith("Club ->"))).toEqual([]);
  });

  it("stays the candidate of its own package and of a wildcard import", async () => {
    const a = await analyze(files);
    expect(rows(a, "same/Referee.kt").filter((x) => x.startsWith("Club ->"))).toHaveLength(1);
    expect(rows(a, "wild/Coach.kt").filter((x) => x.startsWith("Club ->"))).toHaveLength(1);
  });
});

describe("a Scala import relative to the package clause", () => {
  it("keeps the class a relative import names visible", async () => {
    const a = await analyzeEach({
      "src/league/club/Club.scala": "package com.example.league.club\n\nclass Club(val name: String)\n",
      "src/other/Club.scala": "package com.example.other\n\nclass Club(val name: String)\n",
      "src/league/Season.scala": "package com.example.league\n\nimport club.Club\n\nclass Season {\n  def open() = new Club(\"home\")\n  def wild() = Club(\"away\")\n}\n",
    }, { language: "scala" });
    expect(rows(a, "src/league/Season.scala").filter((x) => x.includes("Club ->") && x.includes("league/club/Club.scala")).length).toBeGreaterThan(0);
  });
});

describe("two visible namesakes beside an invisible one", () => {
  it("still lets the visible ones be chosen among (the invisible one never wins)", async () => {
    const a = await analyze({
      "a/Club.kt": "package league.a\n\nclass Club(val name: String)\n",
      "a/Club2.kt": "package league.a\n\nclass Club(val name: String)\n",
      "b/Club.kt": "package league.a\n\nclass Club(val name: String)\n",
      "z/Club.kt": "package league.z\n\nclass Club(val name: String)\n",
      "app/Fan.kt": "package app\n\nimport league.a.*\n\nclass Fan {\n    fun cheer() = Club(\"home\")\n}\n",
    });
    expect(rows(a, "app/Fan.kt").filter((x) => x.startsWith("Club ->") && x.includes("z/Club.kt"))).toEqual([]);
  });
});

describe("a Kotlin cast written through its package", () => {
  const files = {
    "league/ScoreBoard.kt": "package com.example.league\n\nclass ScoreBoard {\n    fun reload() {}\n}\n",
    "league/LeagueApp.kt": "package com.example.league\n\nclass LeagueApp {\n    lateinit var scoreBoard: ScoreBoard\n}\n",
    "other/ScoreBoard.kt": "package com.example.other\n\nclass ScoreBoard {\n    fun reload() {}\n}\n",
    "screen/Show.kt": [
      "package com.example.screen", "",
      "fun show(context: Any) {",
      "    val app = context.applicationContext as com.example.league.LeagueApp",
      "    app.scoreBoard.reload()",
      "}", "",
    ].join("\n"),
    "screen/Hide.kt": [
      "package com.example.screen", "",
      "fun hide(context: Any) {",
      "    val app = context.applicationContext as? com.example.league.Other",
      "    app.scoreBoard.reload()",
      "}", "",
    ].join("\n"),
  };

  it("counts as the package's visibility: the field's type links, never the namesake's", async () => {
    const r = rows(await analyze(files), "screen/Show.kt").filter((x) => x.startsWith("app.scoreBoard.reload"));
    expect(r).toEqual(["app.scoreBoard.reload -> league/ScoreBoard.kt::ScoreBoard.reload"]);
  });

  it("a cast to another class of the package makes no LeagueApp field visible", async () => {
    const r = rows(await analyze(files), "screen/Hide.kt").filter((x) => x.startsWith("app.scoreBoard.reload"));
    expect(r).toEqual([]);
  });
});
