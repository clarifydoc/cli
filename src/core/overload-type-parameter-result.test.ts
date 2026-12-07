import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { scanFiles, type Scan } from "./scan-testkit.js";

/**
 * An argument that is a call whose method declares its result as the method's own type parameter
 * (`def fetch[A](id: String): A`, Groovy `static <T> T fetch(Class<T> type)`) states no kind the overloads compare:
 * the placeholder is bound at the call, so it never picks the `Any` / `Object` overload over the others.
 */
const SCALA: Record<string, string> = {
  "build.sbt": `lazy val root = project.in(file("."))\n`,
  "src/main/scala/garage/store/Shelf.scala": `package garage.store

final case class Car(id: String)

class Shelf {
  def keep(c: Car): Unit = ()
  def keep(a: Any): Unit = ()
}

object Depot {
  def fetch[A](id: String): A = ???

  def fetchWrapped[A](
      id: String
  ): A = ???

  def car(id: String): Car = ???
}

class Bin {
  def take[A](id: String): A = ???
}
`,
  "src/main/scala/garage/ops/Pits.scala": `package garage.ops

import garage.store.{Bin, Depot, Shelf}

class Pits(shelf: Shelf, bin: Bin) {
  def plain(id: String): Unit = shelf.keep(Depot.fetch(id))

  def wrapped(id: String): Unit = shelf.keep(Depot.fetchWrapped(id))

  def typed(id: String): Unit = shelf.keep(Depot.car(id))

  def onReceiver(id: String): Unit = shelf.keep(bin.take(id))
}
`,
};

const GROOVY: Record<string, string> = {
  "settings.gradle": `rootProject.name = 'league'\n`,
  "build.gradle": `plugins { id 'groovy' }\n`,
  "src/main/groovy/com/example/league/Club.groovy": `package com.example.league
class Club {}
`,
  "src/main/groovy/com/example/league/Player.groovy": `package com.example.league
class Player {}
`,
  "src/main/groovy/com/example/league/Archive.groovy": `package com.example.league
class Archive {
  void save(Club c) {}
  void save(Player p) {}
  void save(Object o) {}
}
`,
  "src/main/groovy/com/example/league/Registry.groovy": `package com.example.league
class Registry {
  static <T> T fetch(Class<T> type) { null }
  static <K, V extends Club> V pick(K key) { null }
  static Club club() { new Club() }
}
`,
  "src/main/groovy/com/example/league/Locker.groovy": `package com.example.league
class Locker {
  public <T> T take(Class<T> type) { null }
}
`,
  "src/main/groovy/com/example/league/Desk.groovy": `package com.example.league
class Desk {
  Archive archive = new Archive()
  Locker locker = new Locker()
  void fetched() { archive.save(Registry.fetch(Club)) }
  void picked() { archive.save(Registry.pick('a')) }
  void typed() { archive.save(Registry.club()) }
  void taken() { archive.save(locker.take(Club)) }
}
`,
};

const linksOf = (scan: Scan, caller: string, call: string) =>
  scan.summary.symbolLinks!.filter((l) => l.sourceSymbol === caller && l.callName === call)
    .map((l) => `${l.targetSymbol}:${l.targetLine} ${l.confidence}${l.overloadsFit ? ` fit ${l.overloadsFit}` : ""}`).sort();

describe("an argument call whose result is the method's own type parameter (Scala)", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles(SCALA);
  });
  afterAll(async () => {
    await scan.done();
  });

  it("keeps the overloads a tie (one link, every overload fitting), for a call on a class and on a typed receiver", () => {
    for (const caller of ["Pits.plain", "Pits.wrapped", "Pits.onReceiver"]) {
      expect(linksOf(scan, caller, "shelf.keep"), caller).toEqual(["Shelf.keep(Any):7 AMBIGUOUS fit 2"]);
    }
  });

  it("still types the argument by a declared result that names a class", () => {
    expect(linksOf(scan, "Pits.typed", "shelf.keep")).toEqual(["Shelf.keep(Car):6 INFERRED"]);
  });
});

describe("an argument call whose result is the method's own type parameter (Groovy)", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles(GROOVY);
  });
  afterAll(async () => {
    await scan.done();
  });

  it("keeps the overloads a tie (one link, every overload fitting), for a call on a class and on a typed receiver", () => {
    for (const caller of ["Desk.fetched", "Desk.picked", "Desk.taken"]) {
      expect(linksOf(scan, caller, "archive.save"), caller).toEqual(["Archive.save:5 AMBIGUOUS fit 3"]);
    }
  });

  it("still types the argument by a declared result that names a class", () => {
    expect(linksOf(scan, "Desk.typed", "archive.save")).toEqual(["Archive.save:3 INFERRED"]);
  });
});
