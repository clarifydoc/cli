/**
 * Each overload of a caller keeps its own link to a callee it shares with a sibling overload: a later call of a sibling
 * never folds an earlier one into its row, and a guess never stands beside its own overload's settled row. The overloads of
 * a member of a class part in another file than its class are told apart as the functions of the file are (last block). Through the per-file pipeline, then both dedupes.
 */
import { describe, it, expect } from "vitest";
import { buildSymbolLinks } from "./symbol-linker.js";
import { dedupSymbolLinks } from "./symbol-dedup.js";
import { qualifyNestedSymbols } from "./owner-paths.js";
import type { Language, ProjectAnalysis } from "../types/analysis.js";
import { analyzeEach } from "./scan-testkit.js";

async function rows(files: Record<string, string>, language: Language, callName: RegExp): Promise<string[]> {
  const analyses = await analyzeEach(files, { language });
  const symbolLinks = dedupSymbolLinks(buildSymbolLinks(analyses)).filter((l) => l.relation !== "reference" && callName.test(l.callName));
  qualifyNestedSymbols({ symbolLinks } as unknown as ProjectAnalysis, analyses);
  return symbolLinks.map((l) => `${l.sourceSymbol}@${l.sourceLine} -> ${l.targetSymbol}@${l.targetLine}`).sort();
}

describe("overloads of one caller reaching one callee overload", () => {
  it("Java: a later sibling overload's call keeps the earlier overload's link (real-repo FP)", async () => {
    const r = await rows({
      "league/Ticket.java": [
        "package league;",
        "import java.io.InputStream;",
        "class Ticket {",
        "  int findSeat(String name) { return 1; }",
        "  void sell(int seat, InputStream x, int price) { }",
        "  void sell(String name, InputStream x, int price) { sell(findSeat(name), x, price); }",
        "  void sell(int seat, InputStream x, long price) { sell(seat, x, (int) price); }",
        "}",
      ].join("\n"),
    }, "java", /^sell$/);
    expect(r).toEqual([
      "Ticket.sell(String,InputStream,int)@6 -> Ticket.sell(int,InputStream,int)@5",
      "Ticket.sell(int,InputStream,long)@7 -> Ticket.sell(int,InputStream,int)@5",
    ]);
  });

  it("Java: two calls of one overload's body stay one link", async () => {
    const r = await rows({
      "league/Ticket.java": [
        "package league;",
        "class Ticket {",
        "  void sell(int seat) { }",
        "  void sell(String name) { sell(1); sell(2); }",
        "}",
      ].join("\n"),
    }, "java", /^sell$/);
    expect(r).toEqual(["Ticket.sell(String)@4 -> Ticket.sell(int)@3"]);
  });

  it("Kotlin: secondary constructors reaching one overload each keep their row", async () => {
    const r = await rows({
      "league/Club.kt": [
        "package league",
        "class Club(val name: String) {",
        "  fun rename(n: String) { }",
        "  fun rename(n: Int) { }",
        "  constructor(id: Int) : this(\"x\") { rename(\"a\") }",
        "  constructor(id: Long) : this(\"y\") { rename(\"b\") }",
        "}",
      ].join("\n"),
    }, "kotlin", /^rename$/);
    expect(r).toEqual([
      "Club.constructor(Int)@5 -> Club.rename(String)@3",
      "Club.constructor(Long)@6 -> Club.rename(String)@3",
    ]);
  });

  it("Swift: every initializer handing the construction to one overload keeps its row, two calls in one body stay one", async () => {
    const r = await rows({
      "league/Club.swift": [
        "class Club {",
        "  init(size: Int) {}",
        "  init(name: String) { self.init(size: 1) }",
        "  init(coder: Coder, away: Bool) {",
        "    if away { self.init(size: 2) } else { self.init(size: 3) }",
        "  }",
        "}",
      ].join("\n"),
    }, "swift", /init$/);
    expect(r).toEqual(["Club.init(Coder,Bool)@5 -> Club.init(Int)@2", "Club.init(String)@3 -> Club.init(Int)@2"]);
  });

  it("Scala: every overload keeps its row to the overload chosen", async () => {
    const r = await rows({
      "league/Table.scala": [
        "package league",
        "class Table {",
        "  def rank(points: Int): Int = points",
        "  def rank(points: Int, goals: Int): Int = points + goals",
        "  def show(name: String): Int = { rank(1) }",
        "  def show(place: Int): Int = { rank(2) }",
        "}",
      ].join("\n"),
    }, "scala", /^rank$/);
    expect(r).toEqual(["Table.show(Int)@6 -> Table.rank(Int)@3", "Table.show(String)@5 -> Table.rank(Int)@3"]);
  });

  it("C++: a tie among the callee's overloads is listed once for the overloads of the caller", async () => {
    const r = await rows({
      "garage/car.cc": [
        "class Car {",
        " public:",
        "  void shift(long gear);",
        "  void shift(short gear);",
        "  void drive(int speed);",
        "  void drive(const char* road);",
        "};",
        "void Car::shift(long gear) {}",
        "void Car::shift(short gear) {}",
        "void Car::drive(int speed) { shift(lever()); }",
        "void Car::drive(const char* road) { shift(lever()); }",
      ].join("\n"),
    }, "cpp", /^shift$/);
    expect(r).toHaveLength(1);
  });
});

describe("overloads of one caller reaching a callee declared once", () => {
  it("Java: every overload and constructor keeps its row, and one that makes no call gets none (real-repo FP)", async () => {
    const r = await rows({
      "garage/Garage.java": [
        "package garage;",
        "class Garage {",
        "  Bay bay;",
        "  Garage(int bays) { sweep(); }",
        "  Garage(int bays, String name) { sweep(); }",
        "  Garage(long bays) { this(1); }",
        "  Garage(String name) { this(2); }",
        "  void sweep() { }",
        "  void park(Car car) { sweep(); bay.lock(); }",
        "  void park(Car car, Bay bay, int hours) { sweep(); bay.lock(); }",
        "  void park(int number) { }",
        "}",
        "class Bay { void lock() { } }",
        "class Car { }",
      ].join("\n"),
    }, "java", /^(sweep|bay\.lock|new Garage)$/);
    expect(r).toEqual([
      "Garage.Garage(String)@7 -> Garage.Garage(int)@4",
      "Garage.Garage(int)@4 -> Garage.sweep@8",
      "Garage.Garage(int,String)@5 -> Garage.sweep@8",
      "Garage.Garage(long)@6 -> Garage.Garage(int)@4",
      "Garage.park(Car)@9 -> Bay.lock@13",
      "Garage.park(Car)@9 -> Garage.sweep@8",
      "Garage.park(Car,Bay,int)@10 -> Bay.lock@13",
      "Garage.park(Car,Bay,int)@10 -> Garage.sweep@8",
    ].sort());
  });

  it("Swift: both initializers and both delegate methods keep their row, beside an extension too (real-repo FP)", async () => {
    const r = await rows({
      "League/ClubList.swift": [
        "class ClubList {",
        "    init(size: Int) { refreshBadge() }",
        "    init(coder: Coder) { refreshBadge() }",
        "    func refreshBadge() {}",
        "    func list(_ list: ListView, didSelect row: Int) { refreshBadge() }",
        "    func list(_ list: ListView, willShow cell: Cell) { refreshBadge() }",
        "    func list(_ list: ListView, didHide name: String) {}",
        "}",
        "extension ClubList {",
        "    func close() { refreshBadge() }",
        "}",
      ].join("\n"),
    }, "swift", /^refreshBadge$/);
    expect(r).toEqual([
      "ClubList.close@10 -> ClubList.refreshBadge@4",
      "ClubList.init(Coder)@3 -> ClubList.refreshBadge@4",
      "ClubList.init(Int)@2 -> ClubList.refreshBadge@4",
      "ClubList.list(ListView,Cell)@6 -> ClubList.refreshBadge@4",
      "ClubList.list(ListView,Int)@5 -> ClubList.refreshBadge@4",
    ]);
  });

  it("C++: the overloads written in the class body keep their row", async () => {
    const r = await rows({
      "league/club.hpp": [
        "class Club {",
        " public:",
        "  void tick() {}",
        "  void play(int minute) { tick(); }",
        "  void play(const char* half) { tick(); }",
        "};",
      ].join("\n"),
    }, "cpp", /^tick$/);
    expect(r).toEqual(["Club.play(const char*)@5 -> Club.tick@3", "Club.play(int)@4 -> Club.tick@3"]);
  });

  it("a call the arguments do not settle is one guess for all overloads of its caller", async () => {
    const r = await rows({
      "league/Referee.java": [
        "package league;",
        "class Referee {",
        "  void note(Goal g) { }",
        "  void note(Card c) { }",
        "  void show(int minute) { note(Unknown.last()); }",
        "  void show(String half) { note(Unknown.last()); }",
        "}",
        "class Goal { }",
        "class Card { }",
      ].join("\n"),
    }, "java", /^note$/);
    expect(r).toHaveLength(1);
  });

  it("a constructor's guess stands beside a sibling's settled row, never beside its own overload's (real-repo FP)", async () => {
    const booking = (body: string[]) => ({
      "league/Booking.java": [
        "package league;",
        "class Booking {",
        "  Booking(int minute) { }",
        "  Booking(String half) { }",
        "}",
        "class LateBooking extends Booking {",
        ...body,
        "}",
      ].join("\n"),
    });
    const beside = await rows(booking(["  LateBooking(Card card) { super(Unknown.last()); }", "  LateBooking(int minute, Card card) { super(1); }"]), "java", /^new Booking$/);
    expect(beside).toEqual([
      "LateBooking.LateBooking(Card)@7 -> Booking.Booking(int)@3",
      "LateBooking.LateBooking(int,Card)@8 -> Booking.Booking(int)@3",
    ]);
    const within = await rows(booking([
      "  LateBooking(Card card) {",
      "    new Booking(Unknown.last());",
      "    new Booking(1);",
      "  }",
      "  LateBooking(int minute, Card card) { }",
    ]), "java", /^new Booking$/);
    expect(within).toEqual(["LateBooking.LateBooking(Card)@9 -> Booking.Booking(int)@3"]);
  });

  it("a method's guess stands beside a sibling overload's settled row, never beside its own overload's", async () => {
    const referee = (body: string[]) => rows({
      "league/Referee.java": ["package league;", "class Referee {", "  void note(Goal g) { }", "  void note(Card c) { }", ...body, "}", "class Goal { }", "class Card { }"].join("\n"),
    }, "java", /^note$/);
    expect(await referee(["  void show(int minute) { note(Unknown.last()); }", "  void show(Card card) { note(card); }"]))
      .toEqual(["Referee.show(Card)@6 -> Referee.note(Card)@4", "Referee.show(int)@5 -> Referee.note(Card)@4"]);
    expect(await referee(["  void show(int minute) { }", "  void show(Card card) {", "    note(Unknown.last());", "    note(card);", "  }"]))
      .toEqual(["Referee.show(Card)@8 -> Referee.note(Card)@4"]);
  });

  it("C#: a call that fits a `params` overload and a fixed one adds no row beside a sibling's call of the first (real-repo FP)", async () => {
    const r = await rows({
      "League/RefereeError.cs": [
        "namespace League;",
        "public class MatchError {",
        "  protected MatchError(string message, params object[] args) { }",
        "  protected MatchError(string message) { }",
        "}",
        "public class RefereeError : MatchError {",
        "  public RefereeError(string message, params object[] args) : base(message, args) { }",
        "  public RefereeError(string message) : base(message) { }",
        "}",
      ].join("\n"),
    }, "csharp", /^new MatchError$/);
    expect(r).toEqual(["RefereeError.RefereeError(string,object[])@7 -> MatchError.MatchError(string,object[])@3"]);
  });

  it("TypeScript: a class answering two overload signatures of an interface is reached from both", async () => {
    const r = await rows({
      "league/whistle.ts": [
        "export interface Whistle {",
        "  blow(kind: string): void;",
        "  blow(kind: string, times: number): void;",
        "}",
        "export class Referee implements Whistle {",
        "  blow(kind: string): void {}",
        "}",
        "export class Coach {",
        "  blow(kind: string): void {}",
        "}",
      ].join("\n"),
    }, "typescript", /^blow$/);
    expect(r).toEqual(["Whistle.blow(string)@2 -> Referee.blow@6", "Whistle.blow(string,number)@3 -> Referee.blow@6"]);
  });

  it("C#: constructors keep a construction whose object initializer states no argument count", async () => {
    const r = await rows({
      "Garage.cs": [
        "namespace Garage {",
        "  public class Car {",
        "    public int Doors;",
        "    public Car() { }",
        "    public Car(int doors) { }",
        "  }",
        "  public class Bay {",
        "    public Bay(int size) { var car = new Car { Doors = 2 }; }",
        "    public Bay(string name) { var car = new Car { Doors = 4 }; }",
        "    public Bay(long lift) { var car = new Car(); }",
        "  }",
        "}",
      ].join("\n"),
    }, "csharp", /Car$/);
    expect(r.map((l) => l.split(" -> ")[0])).toEqual(["Bay.Bay(int)@8", "Bay.Bay(long)@10", "Bay.Bay(string)@9"]);
  });

  it("Java: constructors keep a method reference, which states no argument count", async () => {
    const r = await rows({
      "league/Table.java": [
        "package league;",
        "import java.util.List;",
        "class Table {",
        "  Table(int size, List<String> names) { names.forEach(this::rank); }",
        "  Table(String title, List<String> names) { names.forEach(this::rank); }",
        "  void rank(String name) {}",
        "  void rank(Integer place) {}",
        "}",
      ].join("\n"),
    }, "java", /rank$/);
    expect(r).toHaveLength(2);
  });

  it("Swift: a guess that rests where a sibling's settled call does adds no row (real-repo FP)", async () => {
    const r = await rows({
      "league/ClubCheck.swift": [
        "class ClubCheck {",
        "    func same(_ left: Player, _ right: Player) -> Bool { return left.id == right.id }",
        "    func same(_ left: Squad, _ right: Squad) -> Bool {",
        "        return same(left.players, right.players)",
        "    }",
        "    func same(_ left: [Squad], _ right: [Squad]) -> Bool {",
        "        for (index, element) in left.enumerated() {",
        "            guard !same(element, right[index]) else { continue }",
        "            return false",
        "        }",
        "        return true",
        "    }",
        "    func same(_ left: [Player], _ right: [Player]) -> Bool { return left.count == right.count }",
        "}",
        "class Player { var id = 1 }",
        "class Squad { var players: [Player] = [] }",
      ].join("\n"),
    }, "swift", /^same$/);
    expect(r).toEqual(["ClubCheck.same(Squad,Squad)@4 -> ClubCheck.same([Player],[Player])@13"]);
  });

  it("VB: a call whose arguments the reading does not count is listed once, resting on one overload", async () => {
    const r = await rows({
      "Club.vb": [
        "Public Class Club",
        "    Public Sub Rename(title As String)",
        "    End Sub",
        "    Public Sub Rename(number As Integer)",
        "        Rename(\"home\")",
        "    End Sub",
        "    Public Sub Rename(number As Integer, away As Boolean)",
        "        Rename(\"away\")",
        "    End Sub",
        "End Class",
      ].join("\n"),
    }, "vb", /^Rename$/);
    expect(r).toHaveLength(1);
  });
});

describe("an interface method in a language with one body per name", () => {
  it("TypeScript: reaches the instance method, never a static namesake, whichever is written first", async () => {
    const r = await rows({
      "league/kit.ts": [
        "export interface Kit { create(name: string, size: number): void; wear(): void; }",
        "export class AwayKit implements Kit {",
        "  create(name: string, size: number): void {}",
        "  static create(): void {}",
        "  wear(): void {}",
        "  static wear(times: number): void {}",
        "}",
        "export class HomeKit implements Kit {",
        "  static create(): void {}",
        "  create(name: string, size: number): void {}",
        "  static wear(times: number): void {}",
        "  wear(): void {}",
        "}",
      ].join("\n"),
    }, "typescript", /^(create|wear)$/);
    expect(r).toEqual([
      "Kit.create@1 -> AwayKit.create(string,number)@3",
      "Kit.create@1 -> HomeKit.create(string,number)@10",
      "Kit.wear@1 -> AwayKit.wear()@5",
      "Kit.wear@1 -> HomeKit.wear()@12",
    ]);
  });

  it("Python: an abstract property reaches the getter, and a method the body below its typing stubs", async () => {
    const r = await rows({
      "league/kit.py": [
        "from abc import ABC, abstractmethod",
        "from typing import overload",
        "class Kit(ABC):",
        "    @property",
        "    @abstractmethod",
        "    def size(self): pass",
        "    @abstractmethod",
        "    def find(self, number): pass",
        "class HomeKit(Kit):",
        "    @property",
        "    def size(self): return 1",
        "    @size.setter",
        "    def size(self, value): pass",
        "    @overload",
        "    def find(self, number: int): ...",
        "    @overload",
        "    def find(self, number: str): ...",
        "    def find(self, *numbers): return 1",
      ].join("\n"),
    }, "python", /^(size|find)$/);
    expect(r).toEqual(["Kit.find@8 -> HomeKit.find@18", "Kit.size@6 -> HomeKit.size@11"]);
  });
});

describe("overloads of one member written apart from its class", () => {
  it("C++: each out-of-line constructor overload keeps its call of a member (real-repo FP)", async () => {
    const r = await rows({
      "garage/whistle.hpp": [
        "namespace garage {",
        "class whistle {",
        "public:",
        "  whistle();",
        "  whistle(const char* tune);",
        "  whistle(int length);",
        "  void tune(const char* t);",
        "  void tune(int length);",
        "private:",
        "  void init(const char* t, int n);",
        "};",
        "}",
      ].join("\n"),
      "garage/whistle.cpp": [
        "#include \"whistle.hpp\"",
        "namespace garage {",
        "whistle::whistle() { init(\"\", 0); }",
        "whistle::whistle(const char* tune) { init(tune, 1); }",
        "whistle::whistle(int length) { init(\"\", length); }",
        "void whistle::tune(const char* t) { init(t, 1); }",
        "void whistle::tune(int length) { init(\"\", length); }",
        "void whistle::init(const char* t, int n) { }",
        "}",
      ].join("\n"),
    }, "cpp", /^init$/);
    expect(r).toEqual([
      "whistle.tune(const char*)@6 -> whistle.init@8",
      "whistle.tune(int)@7 -> whistle.init@8",
      "whistle.whistle()@3 -> whistle.init@8",
      "whistle.whistle(const char*)@4 -> whistle.init@8",
      "whistle.whistle(int)@5 -> whistle.init@8",
    ]);
  });
});
