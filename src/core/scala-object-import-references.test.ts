import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { scanFiles, type Scan } from "./scan-testkit.js";

/**
 * `import Helpers.{trim, shout => yell}` names members of a project object: each is a reference link from the import
 * line to the member, aliased ones too. A library object's members and a namesake object nothing imports link nothing
 * (E-626).
 */
const FILES: Record<string, string> = {
  "build.sbt": `lazy val root = project.in(file("."))\n`,
  "src/main/scala/com/example/league/Helpers.scala": `package com.example.league

object Helpers {
  def trim(s: String): String = s.trim
  def shout(s: String): String = s.toUpperCase
  def whisper(s: String): String = s.toLowerCase
}
`,
  "src/main/scala/com/example/league/Other.scala": `package com.example.league

object Other {
  def trim(s: String): String = s
}
`,
  "src/main/scala/com/example/league/Referee.scala": `package com.example.league

import Helpers.{trim, shout => yell}

case class Referee(name: String) {
  def label: String = yell(trim(name))
}
`,
  "src/main/scala/com/example/cup/Scorer.scala": `package com.example.cup

import com.example.league.Helpers.{trim, whisper}

class Scorer {
  def label(s: String): String = trim(whisper(s))
}
`,
  "src/main/scala/com/example/league/whistle/Whistle.scala": `package com.example.league.whistle

object Whistle {
  def blow(times: Int): Int = times
}
`,
  "src/main/scala/com/example/league/whistle/Backend.scala": `package com.example.league.whistle

import org.thirdparty.whistle.{Whistle => Raw}

class Backend {
  def run(): Int = Raw.blow(1)
}
`,
  "src/main/scala/com/example/cup/Library.scala": `package com.example.cup

import org.thirdparty.Helpers.{trim, shout}

class Library {
  def label(s: String): String = trim(shout(s))
}
`,
};

describe("Scala import-line references of object members", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles(FILES);
  });
  afterAll(async () => {
    await scan.done();
  });

  const refs = (file: string): string[] =>
    scan.summary.symbolLinks!
      .filter((x) => x.sourceSymbol === "(reference)" && x.sourceFile.endsWith(file))
      .map((x) => `${x.callName}>${x.targetSymbol}@${x.targetFile.split("/").pop()}`)
      .sort();

  it("a brace import of a project object's members reference-links each, an alias too", () => {
    expect(refs("Referee.scala")).toEqual(["trim>Helpers.trim@Helpers.scala", "yell>Helpers.shout@Helpers.scala"]);
  });

  it("a qualified brace import of members links them; a library object's links nothing", () => {
    expect(refs("Scorer.scala")).toEqual(["trim>Helpers.trim@Helpers.scala", "whisper>Helpers.whisper@Helpers.scala"]);
    expect(refs("Library.scala")).toEqual([]);
  });

  it("a library import under a package of the same name below the importer's links no project object", () => {
    expect(refs("Backend.scala")).toEqual([]);
  });
});
