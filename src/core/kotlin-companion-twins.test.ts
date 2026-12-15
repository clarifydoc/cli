import { describe, it, expect } from "vitest";
import { scanFiles } from "./scan-testkit.js";

/**
 * A Kotlin companion member and an instance member of one name are two members, never overloads of each other:
 * `Club.create()` reaches the companion's, `club.create()` the class's own, whichever is declared first. And an
 * explicit import binds a bare call over the file's own top-level function of the name.
 */
const BUILD = `plugins { kotlin("jvm") version "1.9.0" }\n`;

const rows = (links: ReadonlyArray<{ sourceSymbol: string; sourceLine: number; callName: string; targetFile: string; targetLine: number; confidence?: string; strategy?: string }>, from: string) =>
  links
    .filter((l) => l.sourceSymbol === from && l.strategy !== "reference")
    .map((l) => `${l.sourceLine} ${l.callName} -> ${l.targetFile.split("/").pop()}:${l.targetLine} ${l.confidence}`)
    .sort();

describe("Kotlin companion and instance members of one name", () => {
  for (const order of ["instance first", "companion first"] as const) {
    it(`each call reaches its own side's member (${order})`, async () => {
      const instance = `    fun create(): Club {
        return Club(name + "!")
    }
`;
      const companion = `    companion object {
        fun create(): Club {
            return Club("x")
        }

        fun rebuild(): Club {
            return Club.create()
        }
    }
`;
      const body = order === "instance first" ? instance + "\n" + companion : companion + "\n" + instance;
      const clubKt = `package com.example.league\n\nclass Club(val name: String) {\n${body}}\n`;
      const lineOf = (needle: string, nth = 0): number => {
        const lines = clubKt.split("\n");
        const hits = lines.flatMap((l, i) => (l.includes(needle) ? [i + 1] : []));
        return hits[nth]!;
      };
      // The instance `create` is the one whose body builds from `name`.
      const instanceLine = lineOf("fun create") === lineOf("return Club(name") - 1 ? lineOf("fun create") : lineOf("fun create", 1);
      const companionLine = instanceLine === lineOf("fun create") ? lineOf("fun create", 1) : lineOf("fun create");
      const rebuildCall = lineOf("return Club.create()");
      const scan = await scanFiles({
        "build.gradle.kts": BUILD,
        "src/main/kotlin/com/example/league/Club.kt": clubKt,
        "src/main/kotlin/com/example/league/Stadium.kt": `package com.example.league

class Stadium {
    fun open(club: Club): Club {
        val a = Club.create()
        val b = club.create()
        return a
    }
}
`,
      });
      try {
        const links = scan.summary.symbolLinks!;
        // The companion's `rebuild` reaches the companion's `create`, never the instance one (no AMBIGUOUS tie).
        expect(rows(links, "Club.rebuild")).toEqual([`${rebuildCall} Club.create -> Club.kt:${companionLine} EXTRACTED`]);
        expect(rows(links, "Stadium.open")).toEqual([
          `5 Club.create -> Club.kt:${companionLine} INFERRED`,
          `6 club.create -> Club.kt:${instanceLine} INFERRED`,
        ]);
      } finally {
        await scan.done();
      }
    });
  }
});

describe("Kotlin explicit import over a same-file function", () => {
  it("a library function an import names is the call's: the same-file namesake is not linked", async () => {
    const scan = await scanFiles({
      "build.gradle.kts": BUILD,
      "src/main/kotlin/com/example/league/Referee.kt": `package com.example.league

import org.thirdparty.whistle

fun whistle(ms: Long) {
    println(ms)
}

fun kickoff() {
    whistle(1)
}
`,
    });
    try {
      expect(rows(scan.summary.symbolLinks!, "kickoff")).toEqual([]);
    } finally {
      await scan.done();
    }
  });

  it("a project function an import names is the call's, not the file's own namesake", async () => {
    const scan = await scanFiles({
      "build.gradle.kts": BUILD,
      "src/main/kotlin/com/example/garage/Tools.kt": `package com.example.garage

fun polish(car: String) {
    println(car)
}
`,
      "src/main/kotlin/com/example/league/Main.kt": `package com.example.league

import com.example.garage.polish

fun polish(car: String) {
    println(car + "!")
}

fun wash() {
    polish("estate")
}
`,
    });
    try {
      expect(rows(scan.summary.symbolLinks!, "wash")).toEqual(["10 polish -> Tools.kt:3 EXTRACTED"]);
    } finally {
      await scan.done();
    }
  });

  it("without an import of the name, the file's own function is the call's", async () => {
    const scan = await scanFiles({
      "build.gradle.kts": BUILD,
      "src/main/kotlin/com/example/league/Main.kt": `package com.example.league

import org.thirdparty.shine

fun polish(car: String) {
    println(car)
}

fun wash() {
    polish("estate")
}
`,
    });
    try {
      expect(rows(scan.summary.symbolLinks!, "wash")).toEqual(["10 polish -> Main.kt:5 EXTRACTED"]);
    } finally {
      await scan.done();
    }
  });
});
