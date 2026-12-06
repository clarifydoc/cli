import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { scanFiles, type Scan } from "./scan-testkit.js";
import { extractImportsWithSpec } from "../extractors/plugins/shared/regex-base.js";
import { scalaSpec } from "../extractors/plugins/scala/index.js";

/**
 * A Scala import of an object's members (`import util.Fmt._`, `import util.Fmt.{format, tally => count}`,
 * `import util.Fmt.render`) puts them in bare scope, so a bare call reaches the object's member, a noise-named one
 * (`format`) included; a namesake object nothing imports, and a file with no import, link nothing (E-595).
 */
const FILES: Record<string, string> = {
  "build.sbt": `lazy val root = project.in(file("."))\n`,
  "src/main/scala/util/Fmt.scala": `package util

object Fmt {
  def format(score: Int): String = score.toString
  def render(score: Int): String = score.toString
  def tally(score: Int): Int = score
}
`,
  "src/main/scala/util/Other.scala": `package util

object Other {
  def format(name: String): String = name
  def render(name: String): String = name
}
`,
  "src/main/scala/league/Wild.scala": `package league

import util.Fmt._

class Wild {
  def show(n: Int) = {
    render(n)
    format(n)
  }
}
`,
  "src/main/scala/league/Named.scala": `package league

import util.Fmt.{format, tally => count}

class Named {
  def show(n: Int) = {
    format(n)
    count(n)
  }
}
`,
  "src/main/scala/league/Single.scala": `package league

import util.Fmt.format

class Single {
  def show(n: Int) = format(n)
}
`,
  "src/main/scala/league/Bare.scala": `package league

class Bare {
  def show(n: Int) = {
    format(n)
  }
}
`,
  "src/main/scala/league/Library.scala": `package league

import java.text.Format.format

class Library {
  def show(n: Int) = format(n)
}
`,
};

describe("Scala object member imports", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles(FILES);
  });
  afterAll(async () => {
    await scan.done();
  });

  const link = (caller: string, name: string): string | null => {
    const l = scan.summary.symbolLinks!.find((x) => x.sourceSymbol === caller && x.callName === name);
    return l ? `${l.targetSymbol} ${l.confidence}` : null;
  };

  it("links a wildcard import's members, noise-named or not", () => {
    expect(link("Wild.show", "render")).toBe("Fmt.render INFERRED");
    expect(link("Wild.show", "format")).toBe("Fmt.format INFERRED");
  });

  it("links the names a selector list or a single import names, under an alias too", () => {
    expect(link("Named.show", "format")).toBe("Fmt.format EXTRACTED");
    expect(link("Named.show", "count")).toBe("Fmt.tally EXTRACTED");
    expect(link("Single.show", "format")).toBe("Fmt.format EXTRACTED");
  });

  it("links nothing for a file with no import, and nothing for a library's import (the namesake object decoys)", () => {
    expect(link("Bare.show", "format")).toBeNull();
    expect(link("Library.show", "format")).toBeNull();
  });
});

describe("Scala import scopes", () => {
  const scopes = (...lines: string[]) => extractImportsWithSpec(lines, scalaSpec).map((i) => i.inScope ?? null);

  it("states the module and the lowercase names an import brings in", () => {
    expect(scopes(
      "import util.Fmt._",
      "import util.Fmt.*",
      "import util.Fmt.{format, Club, tally => count}",
      "import util.Fmt.{format, _}",
      "import util.Fmt.format",
      "import util.Fmt.Club",
      "import util.Fmt.{format => _, render}",
    )).toEqual([
      { module: "util.Fmt" },
      { module: "util.Fmt" },
      { module: "util.Fmt", names: ["format", "tally"] },
      { module: "util.Fmt" },
      { module: "util.Fmt", names: ["format"] },
      null,
      { module: "util.Fmt", names: ["render"] },
    ]);
  });
});
