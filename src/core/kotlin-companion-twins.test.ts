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

  for (const order of ["instance first", "companion first"] as const) {
    it(`a bare call runs on its caller's side: the companion's own member from the companion (${order})`, async () => {
      const instance = `    fun create(): Club {
        return Club(name + "!")
    }

    fun refresh(): Club {
        return create()
    }
`;
      const companion = `    companion object {
        fun create(): Club {
            return Club("x")
        }

        fun rebuild(): Club {
            return create()
        }
    }
`;
      const body = order === "instance first" ? instance + "\n" + companion : companion + "\n" + instance;
      const clubKt = `package com.example.league\n\nclass Club(val name: String) {\n${body}}\n`;
      const lines = clubKt.split("\n");
      const at = (needle: string): number => lines.findIndex((l) => l.includes(needle)) + 1;
      const instanceLine = at('return Club(name + "!")') - 1;
      const companionLine = at('return Club("x")') - 1;
      const scan = await scanFiles({ "build.gradle.kts": BUILD, "src/main/kotlin/com/example/league/Club.kt": clubKt });
      try {
        const links = scan.summary.symbolLinks!;
        expect(rows(links, "Club.rebuild")).toEqual([`${companionLine + 5} create -> Club.kt:${companionLine} EXTRACTED`]);
        expect(rows(links, "Club.refresh")).toEqual([`${instanceLine + 5} create -> Club.kt:${instanceLine} EXTRACTED`]);
      } finally {
        await scan.done();
      }
    });
  }

  it("an instance caller's bare call reaches the companion's member only where the arguments choose it", async () => {
    const scan = await scanFiles({
      "build.gradle.kts": BUILD,
      "src/main/kotlin/com/example/league/Player.kt": `package com.example.league

class Player(val name: String) {
    fun sign(): Player {
        return Player(name)
    }

    fun renew(): Player {
        return sign(7)
    }

    companion object {
        fun sign(years: Int): Player {
            return Player("p" + years)
        }

        fun draft(): Player {
            return sign(2)
        }
    }
}
`,
      "src/main/kotlin/com/example/league/Car.kt": `package com.example.league

class Car(val name: String) {
    fun make(n: Int): Car {
        return Car(name + n)
    }

    fun tune(): Car {
        return make("sport")
    }

    fun retune(): Car {
        return make(3)
    }

    companion object {
        fun make(label: String): Car {
            return Car(label)
        }

        fun factory(): Car {
            return make("estate")
        }
    }
}
`,
    });
    try {
      const links = scan.summary.symbolLinks!;
      expect(rows(links, "Player.renew")).toEqual(["9 sign -> Player.kt:13 EXTRACTED"]);
      expect(rows(links, "Player.draft")).toEqual(["18 sign -> Player.kt:13 EXTRACTED"]);
      expect(rows(links, "Car.tune")).toEqual(["9 make -> Car.kt:17 EXTRACTED"]);
      expect(rows(links, "Car.retune")).toEqual(["13 make -> Car.kt:4 EXTRACTED"]);
      expect(rows(links, "Car.factory")).toEqual(["22 make -> Car.kt:17 EXTRACTED"]);
    } finally {
      await scan.done();
    }
  });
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

describe("Kotlin explicit import the arguments do not fit", () => {
  it("a call no imported function of the name can take is the file's own function's", async () => {
    const scan = await scanFiles({
      "build.gradle.kts": BUILD,
      "src/main/kotlin/com/example/garage/Tools.kt": `package com.example.garage

fun polish(coats: Int): Int {
    return coats + 1
}
`,
      "src/main/kotlin/com/example/league/Garage.kt": `package com.example.league

import com.example.garage.polish

fun polish(car: String, coats: Int): Int {
    return coats
}

fun wash(): Int {
    val a = polish("estate", 2)
    val b = polish(3)
    return a + b
}
`,
    });
    try {
      expect(rows(scan.summary.symbolLinks!, "wash")).toEqual(["10 polish -> Garage.kt:5 EXTRACTED", "11 polish -> Tools.kt:3 EXTRACTED"]);
    } finally {
      await scan.done();
    }
  });
});

describe("Kotlin explicit import whose function cannot take the argument's kind", () => {
  const TOOLS = `package com.example.garage

typealias Paint = String

class Car(val plate: String)

fun polish(coats: Int): Int = coats
fun wax(paint: Paint): Int = 1
fun park(car: Car): Int = 1
fun rinse(litres: Double): Int = 1
fun score(goals: Int?): Int = 1
fun kick(times: Int = 1, after: () -> Unit): Int = 1
fun tow(car: Car): Int = 1
`;
  /** Scans a league file that imports every function of `TOOLS` and declares its own, and gives the calls of `work` as `call -> file:line`. */
  const work = async (own: string, body: string, more: Record<string, string> = {}, imports = "") => {
    const head = `package com.example.league

import com.example.garage.polish
import com.example.garage.wax
import com.example.garage.park
import com.example.garage.rinse
import com.example.garage.score
import com.example.garage.kick
import com.example.garage.tow
${imports}
`;
    const text = `${head}${own}\n${body}`;
    const lines = text.split("\n");
    const scan = await scanFiles({
      "build.gradle.kts": BUILD,
      "src/main/kotlin/com/example/garage/Tools.kt": TOOLS,
      "src/main/kotlin/com/example/league/Garage.kt": text,
      ...more,
    });
    try {
      return scan.summary
        .symbolLinks!.filter((l) => l.sourceSymbol.split(".").pop() === "work" && l.strategy !== "reference")
        .map((l) => {
          const file = l.targetFile.split("/").pop()!;
          const at = file === "Garage.kt" ? lines[l.targetLine - 1] : (more[l.targetFile] ?? TOOLS).split("\n")[l.targetLine - 1];
          return `${lines[l.sourceLine - 1]!.trim()} -> ${file}: ${at!.trim().replace(/ = .*$/, "")} ${l.confidence}`;
        });
    } finally {
      await scan.done();
    }
  };

  it("gives way to the file's own function, and keeps every call it can take", async () => {
    const rows = await work(
      `class Player(val goals: Int)
fun polish(car: String): Int = 1
fun park(player: Player): Int = 1
fun rinse(litres: Int): Int = 1
fun score(goals: String): Int = 1
fun kick(label: String): Int = 1
`,
      `fun work(car: String, coats: Int, player: Player) {
    polish("estate")
    polish(3)
    park(player)
    rinse(2)
    rinse(2.5)
    score("three")
    score(null)
    kick("off")
    kick { }
}
fun workOn() {}
`,
    );
    expect(rows).toEqual([
      'polish("estate") -> Garage.kt: fun polish(car: String): Int EXTRACTED',
      "polish(3) -> Tools.kt: fun polish(coats: Int): Int EXTRACTED",
      "park(player) -> Garage.kt: fun park(player: Player): Int EXTRACTED",
      "rinse(2) -> Garage.kt: fun rinse(litres: Int): Int EXTRACTED",
      "rinse(2.5) -> Tools.kt: fun rinse(litres: Double): Int EXTRACTED",
      'score("three") -> Garage.kt: fun score(goals: String): Int EXTRACTED',
      "score(null) -> Tools.kt: fun score(goals: Int?): Int EXTRACTED",
      'kick("off") -> Garage.kt: fun kick(label: String): Int EXTRACTED',
      "kick { } -> Tools.kt: fun kick(times: Int EXTRACTED",
    ]);
  });

  it("an argument of an unknown or narrowed type refuses nothing: the import keeps the call", async () => {
    const rows = await work(
      "fun polish(car: String): Int = 1\nfun wax(coats: Int): Int = 1\nfun score(goals: String): Int = 1\n",
      `fun work(any: Any, car: String) {
    if (any is Int) polish(any)
    score(car.length)
    wax("red")
    wax(3)
}
`,
    );
    // The alias `Paint` is a `String`.
    expect(rows).toEqual([
      "if (any is Int) polish(any) -> Tools.kt: fun polish(coats: Int): Int EXTRACTED",
      "score(car.length) -> Tools.kt: fun score(goals: Int?): Int EXTRACTED",
      'wax("red") -> Tools.kt: fun wax(paint: Paint): Int EXTRACTED',
      "wax(3) -> Garage.kt: fun wax(coats: Int): Int EXTRACTED",
    ]);
  });

  it("a lambda's parameter is its own variable, not the function's parameter of the name", async () => {
    const own = "fun polish(car: String): Int = 1\n";
    expect(await work(own, "fun work(item: String) {\n    listOf(1).forEach { item: Int -> polish(item) }\n}\n")).toEqual([
      "listOf(1).forEach { item: Int -> polish(item) } -> Tools.kt: fun polish(coats: Int): Int EXTRACTED",
    ]);
  });

  describe("a variable that may be another one of the name refuses nothing: the import keeps the call", () => {
    const own = "fun polish(car: String): Int = 1\nclass Car(val label: Int)\n";
    const untyped = "listOf(1).forEach { item -> polish(item) }";
    const inYard = (line: string) => `class Yard(val label: String) {\n    fun work(car: Car) {\n        ${line}\n    }\n}\n`;
    // One scan per test: five of them in one ran past its time limit on a busy machine.
    it.each([
      ["a lambda's untyped parameter over a parameter", untyped, `fun work(item: String) {\n    ${untyped}\n}\n`],
      ["a lambda's untyped parameter over a local", untyped, `fun work() {\n    val item = "red"\n    ${untyped}\n}\n`],
      ["a property read in `with`", "with(car) { polish(label) }", inYard("with(car) { polish(label) }")],
      ["a property read in `apply`", "car.apply { polish(label) }", inYard("car.apply { polish(label) }")],
      ["a property read in an extension", "polish(label)", "class Yard(val label: String) {\n    fun Car.work() {\n        polish(label)\n    }\n}\n"],
    ])("%s", async (_, line, caller) => {
      expect(await work(own, caller)).toEqual([`${line} -> Tools.kt: fun polish(coats: Int): Int EXTRACTED`]);
    });
  });

  it("two classes of one name in two packages are two types, unless one extends the other", async () => {
    expect(await work("class Car(val name: String)\nfun park(car: Car): Int = 1\n", "fun work(car: Car) {\n    park(car)\n}\n")).toEqual(["park(car) -> Garage.kt: fun park(car: Car): Int EXTRACTED"]);
    expect(await work("class Car(plate: String) : com.example.garage.Car(plate)\nfun tow(plate: String): Int = 1\n", "fun work(car: Car) {\n    tow(car)\n}\n")).toEqual(["tow(car) -> Tools.kt: fun tow(car: Car): Int EXTRACTED"]);
  });

  it("the imported package's file that takes the call wins, then the class's member, then the caller's package", async () => {
    const more = {
      "src/main/kotlin/com/example/garage/Fold.kt": "package com.example.garage\n\nfun fold(size: Int): Int = 1\nfun scrub(size: Int): Int = 1\nfun save(size: Int): Int = 1\n",
      "src/main/kotlin/com/example/garage/Unfold.kt": "package com.example.garage\n\nfun fold(label: String): Int = 1\n",
      "src/main/kotlin/com/example/league/Beside.kt": "package com.example.league\n\nfun scrub(label: String): Int = 1\n",
    };
    const imports = "import com.example.garage.fold\nimport com.example.garage.scrub\nimport com.example.garage.save\n";
    expect(
      await work(
        "fun fold(on: Boolean): Int = 1\n",
        'class Bay {\n    fun save(): Int = 1\n    fun work() {\n        fold("map")\n        fold(3)\n        fold(true)\n        scrub("floor")\n        save()\n        save(2)\n    }\n}\n',
        more,
        imports,
      ),
    ).toEqual([
      'fold("map") -> Unfold.kt: fun fold(label: String): Int EXTRACTED',
      "fold(3) -> Fold.kt: fun fold(size: Int): Int EXTRACTED",
      "fold(true) -> Garage.kt: fun fold(on: Boolean): Int EXTRACTED",
      'scrub("floor") -> Beside.kt: fun scrub(label: String): Int EXTRACTED',
      "save() -> Garage.kt: fun save(): Int EXTRACTED",
      "save(2) -> Fold.kt: fun save(size: Int): Int EXTRACTED",
    ]);
  });

  it("a capitalised function of a project package named like a library's root (`io.`) is the one its import names", async () => {
    const more = { "src/main/kotlin/io/example/stadium/Crest.kt": "package io.example.stadium\n\nfun Crest(size: Int) {}\n" };
    expect(await work("", "fun work() {\n    Crest(3)\n}\n", more, "import io.example.stadium.Crest\n")).toEqual(["Crest(3) -> Crest.kt: fun Crest(size: Int) {} EXTRACTED"]);
  });

  it("a library import keeps the call, unless the file's own function plainly takes a class only the project knows", async () => {
    const own = "class Player(val goals: Int)\nfun best(a: Player, b: Player): Player = a\nfun whistle(ms: Long) {}\n";
    const imports = "import org.thirdparty.best\nimport org.thirdparty.whistle\n";
    expect(await work(own, "fun work(a: Player, b: Player) {\n    best(a, b)\n    best(1, 2)\n    whistle(1)\n}\n", {}, imports)).toEqual(["best(a, b) -> Garage.kt: fun best(a: Player, b: Player): Player INFERRED"]);
  });
});
