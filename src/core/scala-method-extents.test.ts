import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { scanFiles, type Scan } from "./scan-testkit.js";

/**
 * E-668: a body-less `def` or an indented one followed by siblings ends on its own last line, so a sibling is no member
 * of it, and a method only the companion object declares has an enclosing callable (real-repo shapes, renamed).
 */
const FILES: Record<string, string> = {
  "build.sbt": `lazy val root = project.in(file("."))\n`,
  "src/main/scala/com/example/league/Squad.scala": `package com.example.league

trait Squad {
  def build: String =
    describe(this)

  /** Sign a player. */
  def sign(p: Player): Squad

  /** Sign a player by name. */
  def signNamed(name: String): Squad =
    sign(Player(name))

  def release(p: Player): Squad

  def release(name: String, loan: Boolean): Squad =
    release(Player(name))

  def describe(s: Squad): String = "squad"
}

final case class Player(name: String)
`,
  "src/main/scala/com/example/league/Board.scala": `package com.example.league

final case class Box[A](value: A) {
  def release(n: Int): Int = n
}

final case class Club(name: String) {
  def relegate(level: Int): Club = this
  def release(p: String): Club = this
}

object Board {
  def apply(): Board = new Board
}

class Board {
  def load(id: String): Box[Club] = ???

  def run(id: String): Box[Club] =
    for {
      club <- load(id)
      next = club.relegate(2)
      other = club.release("x")
    } yield next
}
`,
  "src/main/scala/com/example/league/Car.scala": `package com.example.league

class Car(val name: String) {
  def start(): Unit = println(name)
}

object Car {
  def shut(c: Car): Unit = {
    val x: Car = c
    x.start()
  }
}
`,
};

describe("extents of body-less and indented defs followed by siblings", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles(FILES);
  });
  afterAll(async () => {
    await scan.done();
  });

  it("each def ends on its own last line: no member's id nests in a sibling's", () => {
    const callers = new Set(scan.summary.symbolLinks!.map((l) => l.sourceSymbol));
    expect([...callers].filter((id) => id.startsWith("Squad.")).sort()).toEqual(["Squad.build", "Squad.release(String,Boolean)", "Squad.signNamed"]);
  });

  it("a method only the companion object declares types its locals", () => {
    const links = scan.summary.symbolLinks!.filter((l) => l.sourceSymbol === "Car.shut" && l.callName === "x.start");
    expect(links.map((l) => `${l.targetSymbol}`)).toEqual(["Car.start"]);
  });
});

describe("a generator over a project's wrapper binds the element, in a class whose companion object comes first", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles(FILES);
  });
  afterAll(async () => {
    await scan.done();
  });

  it("types the bound value by the wrapper's argument, never the wrapper", () => {
    const links = scan.summary.symbolLinks!.filter((l) => l.sourceSymbol === "Board.run" && l.callName.startsWith("club."));
    expect(links.map((l) => `${l.callName}>${l.targetSymbol}`).sort()).toEqual(["club.release>Club.release", "club.relegate>Club.relegate"]);
  });
});
