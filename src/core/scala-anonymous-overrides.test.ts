import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { scanFiles, type Scan } from "./scan-testkit.js";

/**
 * A method written inside another method of its class (the override of an anonymous instance a companion's factory
 * returns) is that method's own scope: the reference link to the declared type rests on the trait's overloads, never on it.
 */
const FILES: Record<string, string> = {
  "build.sbt": `lazy val root = project.in(file("."))\n`,
  "src/main/scala/com/example/league/Roster.scala": `package com.example.league

trait Roster[K, V] {
  def put(values: Map[K, V]): Unit
  def get(keys: List[K]): Map[K, V]
  def get(key: K): Option[V] = get(List(key)).get(key)
}

object Roster {
  def empty[K, V] = new Roster[K, V] {
    override def get(keys: List[K]): Map[K, V] = Map.empty
    override def put(values: Map[K, V]): Unit = ()
  }
}
`,
  "src/main/scala/com/example/league/MemRoster.scala": `package com.example.league

class MemRoster[K, V] extends Roster[K, V] {
  override def get(keys: List[K]): Map[K, V] = Map.empty
  override def put(values: Map[K, V]): Unit = ()
}
`,
  "src/main/scala/com/example/league/LoggedRoster.scala": `package com.example.league

class LoggedRoster[K, V] extends Roster[K, V] {
  override def get(keys: List[K]): Map[K, V] = Map.empty
  override def put(values: Map[K, V]): Unit = ()
}
`,
  "src/main/scala/com/example/league/Club.scala": `package com.example.league

trait Club {
  def roster: Roster[String, Int]
}
class MemClub extends Club {
  val roster = new MemRoster[String, Int]()
}
`,
  "src/main/scala/com/example/league/Coach.scala": `package com.example.league

class Coach(club: Club) {
  def pick(): Unit = {
    val found = club.roster.get(List("a", "b"))
    println(found)
  }
}
`,
};

describe("Scala anonymous instance overrides", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles(FILES);
  });
  afterAll(async () => {
    await scan.done();
  });

  it("the link to the declared type is a trait overload, never the factory's anonymous override", () => {
    const declared = scan.summary.symbolLinks!.filter((x) => x.sourceSymbol === "Coach.pick" && x.callName === "club.roster.get" && x.targetFile.endsWith("/Roster.scala"));
    expect(declared.length).toBeGreaterThan(0);
    for (const l of declared) expect(l.targetLine).toBe(5);
    expect(declared[0]!.targetSymbol).not.toContain("empty");
  });
});
