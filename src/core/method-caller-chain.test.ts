import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";
import type { ProjectAnalysis } from "../types/analysis.js";

/**
 * A call heading a chain in a method (`kitType(p).label()`) reaches the top-level function of the caller's file when
 * the method's class, with its ancestors, declares no member of the name: the chain links on that function's declared
 * result, as it does from a free function. A member of the name, inherited too, is still the call's target; an argument
 * that cannot be the function's declared parameter (an `Int` where a `String` is declared) leaves the call to another
 * function of the name; the same holds for a free function's call (a C++ `next(it)` over an iterator).
 */
const FILES: Record<string, string> = {
  "ts/club.ts": `export class Kind {
  label(): string { return "home"; }
}

function kitType(player: string): Kind {
  return new Kind();
}

export class Club {
  findKit(player: string): string {
    return kitType(player).label();
  }
}
`,
  "py/club.py": `class Kind:
    def label(self):
        return "home"


def kit_type(player) -> Kind:
    return Kind()


class Club:
    def find_kit(self, player):
        return kit_type(player).label()
`,
  "cpp/club.cpp": `#include <vector>

struct Boot {
  int lace();
};

Boot* next(Boot* boot) { return boot; }

int Boot::lace() { return 1; }

int libraryNext(std::vector<int>::iterator it) {
  return next(it)->lace();
}

int ownNext(Boot* boot) {
  return next(boot)->lace();
}

int mixedNext(std::vector<int>::iterator it, Boot* boot) {
  next(it);
  return next(boot)->lace();
}
`,
  "kt/build.gradle.kts": `plugins { kotlin("jvm") version "1.9.0" }\n`,
  "kt/src/main/kotlin/Club.kt": `package com.example.league

class Kind {
    fun label(): String = "home"
}

class Badge {
    fun label(): String = "badge"
}

fun kitType(player: String): Kind = Kind()

open class BaseClub {
    fun kitType(player: String): Badge = Badge()
}

class Club {
    fun findKit(player: String): String = kitType(player).label()
}

class Academy : BaseClub() {
    fun findKit(player: String): String = kitType(player).label()
}

class Stadium {
    fun findKit(): String = kitType(5).label()
}
`,
};

describe("a method's chain headed by a top-level function of its file", () => {
  let dir = "";
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-method-chain-"));
    for (const [rel, text] of Object.entries(FILES)) {
      await mkdir(dirname(join(dir, rel)), { recursive: true });
      await writeFile(join(dir, rel), text);
    }
    await analyze({ projectRoot: dir, outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    summary = await loadReportSummary(join(dir, "out"));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const target = (file: string, from: string) =>
    summary.symbolLinks.filter((l) => l.sourceFile === file && l.sourceSymbol === from && /\.(label|lace)$/.test(l.callName)).map((l) => `${l.targetFile}:${l.targetSymbol}`);

  it("links the chain on the function's declared result", () => {
    expect(target("ts/club.ts", "Club.findKit")).toEqual(["ts/club.ts:Kind.label"]);
    expect(target("py/club.py", "Club.find_kit")).toEqual(["py/club.py:Kind.label"]);
    expect(target("kt/src/main/kotlin/Club.kt", "Club.findKit")).toEqual(["kt/src/main/kotlin/Club.kt:Kind.label"]);
  });

  it("types nothing where the call's argument cannot be the function's parameter", () => {
    expect(target("kt/src/main/kotlin/Club.kt", "Stadium.findKit")).toEqual([]);
  });

  it("types nothing from a free function whose argument cannot be the function's parameter, and keeps a fitting one", () => {
    expect(target("cpp/club.cpp", "libraryNext")).toEqual([]);
    expect(target("cpp/club.cpp", "ownNext")).toEqual(["cpp/club.cpp:Boot.lace"]);
    expect(target("cpp/club.cpp", "mixedNext")).toEqual(["cpp/club.cpp:Boot.lace"]);
  });

  it("keeps an inherited member of the name as the call's target", () => {
    expect(target("kt/src/main/kotlin/Club.kt", "Academy.findKit")).toEqual(["kt/src/main/kotlin/Club.kt:Badge.label"]);
  });
});
