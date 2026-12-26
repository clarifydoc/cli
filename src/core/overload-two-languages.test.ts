import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { scanFiles, type Scan } from "./scan-testkit.js";

/**
 * Two languages call the overloads of one class. The rules of a class's language read what is handed to it: only Kotlin's
 * know `(Club, Club) -> Int` for a function of two, whichever language the class was read after and whichever calls it.
 */
const FILES = {
  "src/main/java/com/example/league/Board.java": `package com.example.league;

public class Board {
  public String show(String name) { return name; }
  public String show(int seats) { return "seats"; }
  public String show(Integer kit) { return "kit"; }
  public String show(long crowd) { return "crowd"; }
  public String show(Club club) { return "club"; }
  public String rank(String name) { return name; }
  public String rank(int place) { return "place"; }
}
`,
  "src/main/java/com/example/league/Club.java": "package com.example.league;\n\npublic class Club {\n}\n",
  "src/main/kotlin/com/example/league/Stand.kt": `package com.example.league

class Stand {
  fun show(seats: Int): String = "seats"
  fun show(crowd: Long): String = "crowd"
  fun show(club: Club): String = "club"
  fun order(by: (Club) -> Int): String = "one"
  fun order(by: (Club, Club) -> Int): String = "two"
}
`,
  "src/main/kotlin/com/example/league/KickOff.kt": `package com.example.league

fun kickOff(board: Board, stand: Stand, seats: Int, crowd: Long, club: Club) {
  board.show(crowd)
  board.show(club)
  board.rank("late")
  stand.show(seats)
  stand.show(crowd)
  stand.show(club)
  stand.order { one, two -> 1 }
  board.rank(7)
}
`,
  "src/main/java/com/example/league/Late.java": `package com.example.league;

public class Late {
  void play(Board board, Stand stand, int seats, long crowd, Integer kit, Club club) {
    board.show(seats);
    board.show(crowd);
    board.show(kit);
    board.show(club);
    board.rank("late");
    stand.show(seats);
    stand.show(crowd);
    stand.show(club);
    stand.order((one, two) -> 1);
    board.rank(7);
  }
}
`,
};

describe("overloads of one class, called from two languages", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles(FILES);
  });
  afterAll(() => scan.done());

  const targetsFrom = (file: string) =>
    scan.summary.symbolLinks
      .filter((l) => l.sourceFile.endsWith(file) && /^(?:board|stand)\./.test(l.callName))
      .map((l) => `${l.sourceLine} ${l.callName} > ${l.targetFile.split("/").pop()}:${l.targetLine}${l.confidence === "AMBIGUOUS" ? " ?" : ""}`)
      .sort((a, b) => parseInt(a) - parseInt(b));

  it("are chosen for each call by the types it passes", () => {
    expect(targetsFrom("KickOff.kt")).toEqual([
      "4 board.show > Board.java:7",
      "5 board.show > Board.java:8",
      "6 board.rank > Board.java:9",
      "7 stand.show > Stand.kt:4",
      "8 stand.show > Stand.kt:5",
      "9 stand.show > Stand.kt:6",
      "10 stand.order > Stand.kt:8",
      "11 board.rank > Board.java:10",
    ]);
    expect(targetsFrom("Late.java")).toEqual([
      "5 board.show > Board.java:5",
      "6 board.show > Board.java:7",
      "7 board.show > Board.java:6",
      "8 board.show > Board.java:8",
      "9 board.rank > Board.java:9",
      "10 stand.show > Stand.kt:4",
      "11 stand.show > Stand.kt:5",
      "12 stand.show > Stand.kt:6",
      "13 stand.order > Stand.kt:8",
      "14 board.rank > Board.java:10",
    ]);
  });
});

/**
 * Only the supertypes of Java's library lead these calls to their overloads. The linker reads the C# file first: what it
 * keeps of that language's types must not answer for the Java calls.
 */
const SUPERTYPES = {
  "away/Stand.cs": `using System.Collections.Generic;

public class Stand {
  public void Hold(IEnumerable<string> names) {}
  public void Hold(int seats) {}
  void Open(List<string> names) {
    Hold(names);
  }
}
`,
  "home/com/example/league/Board.java": `package com.example.league;

import java.util.ArrayList;
import java.util.Collection;

public class Board {
  public String show(Collection<String> names) { return "names"; }
  public String show(Number seats) { return "seats"; }
  public String show(CharSequence name) { return "name"; }
  void play(ArrayList<String> names, Integer seats, String name) {
    show(names);
    show(seats);
    show(name);
  }
}
`,
};

describe("overloads that take supertypes, beside a class of another language", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles(SUPERTYPES);
  });
  afterAll(() => scan.done());

  it("are chosen by the type rules of the caller's language", () => {
    const shown = scan.summary.symbolLinks
      .filter((l) => l.callName === "show")
      .map((l) => `${l.sourceLine} > ${l.targetLine} ${l.confidence}`)
      .sort();
    expect(shown).toEqual(["11 > 7 EXTRACTED", "12 > 8 EXTRACTED", "13 > 9 EXTRACTED"]);
  });
});
