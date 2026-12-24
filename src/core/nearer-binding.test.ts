/**
 * A receiver is typed by the nearest binding of its name, in every language: a lambda parameter, a loop variable, a caught
 * error or a block's local takes the name over, a binding that states no type leaves the call untyped, and the outer
 * parameter's type holds again once the binder has closed or where nothing binds the name anew.
 */
import { describe, it, expect } from "vitest";
import { scanFiles } from "./scan-testkit.js";

/** Each caller's calls that link a member of a type, as `sign -> Player`, a guess with a `?`. */
async function linksOf(files: Record<string, string>): Promise<Record<string, string[]>> {
  const scan = await scanFiles(files);
  try {
    const out: Record<string, string[]> = {};
    for (const l of [...(scan.summary.symbolLinks ?? [])].sort((a, b) => (a.sourceLine ?? 0) - (b.sourceLine ?? 0))) {
      const [owner, member] = l.targetSymbol.split(".");
      if (!member || /^(?:Club|Player|Slugged)\./.test(l.sourceSymbol)) continue;
      (out[l.sourceSymbol.split(".").pop()!] ??= []).push(`${member} -> ${owner}${l.confidence === "AMBIGUOUS" ? " ?" : ""}`);
    }
    return out;
  } finally {
    await scan.done();
  }
}

describe("a receiver is typed by the nearest binding of its name", () => {
  it("TypeScript: callback parameters, loops, catch clauses and block constants", async () => {
    expect(await linksOf({
      "src/club.ts": "export class Club { sign(): void {} save(): void {} }\nexport class Player { sign(): void {} save(): void {} }\n",
      "src/pit.ts": `import { Club, Player } from "./club";
declare function all(): any[];
export function unknown(club: Club) {
  all().forEach((club) => club.sign());
}
export function element(club: Club, players: Player[]) {
  players.forEach((club) => club.sign());
}
export function typed(club: Club) {
  all().forEach((club: Player) => club.sign());
}
export function after(club: Club) {
  all().forEach((club) => club.sign());
  club.save();
}
export function captured(club: Club) {
  all().forEach((other) => club.sign());
}
export function loop(club: Club) {
  for (const club of all()) {
    club.sign();
  }
}
export function caught(club: Club) {
  try {
    all();
  } catch (club) {
    club.sign();
  }
}
export function block(club: Club) {
  {
    const club = all()[0];
    club.sign();
  }
}
export function destructured(club: Club) {
  all().forEach(({ club }) => club.sign());
}
export function reassigned(club: Club) {
  club = all()[0];
  club.sign();
}
export function siblings(club: Club, players: Player[]) {
  all().forEach((club) => club.sign());
  players.forEach((club) => club.save());
}
`,
    })).toEqual({
      element: ["sign -> Player"],
      typed: ["sign -> Player"],
      after: ["save -> Club"],
      captured: ["sign -> Club"],
      reassigned: ["sign -> Club"],
      siblings: ["save -> Player"],
    });
  });

  it("Python: loops, comprehensions, handlers and the assignment that reaches the call", async () => {
    expect(await linksOf({
      "league/clubs.py": "class Club:\n    def sign(self):\n        pass\n\n    def save(self):\n        pass\n\n\nclass Player:\n    def sign(self):\n        pass\n\n    def save(self):\n        pass\n",
      "league/pit.py": `from league.clubs import Club, Player
from thirdparty import load


def loop(club: Club):
    for club in load():
        club.sign()


def element(club: Club, players: list[Player]):
    for club in players:
        club.sign()


def comprehension(club: Club):
    signed = [club.sign() for club in load()]
    club.save()


def caught(club: Club):
    try:
        load()
    except ValueError as club:
        club.sign()


def opened(club: Club):
    with load() as club:
        club.sign()


def assigned(club: Club):
    club = load()
    club.sign()


def before(club: Club):
    club.save()
    club = load()
    club.sign()


def built(club: Club):
    club = Player()
    club.sign()


def defaulted(club: Club | None = None):
    if club is None:
        club = load()
        club.sign()
    club.save()


def kept(club: Club):
    club = club or load()
    club.sign()


def both(club: Club, home):
    if home:
        club = load()
    else:
        club = load().first()
    club.sign()


def left(club: Club, home):
    if home:
        club = load()
        return club.sign()
    club.save()


def nested(club: Club):
    def inner(club):
        club.sign()
    inner(None)
`,
    })).toEqual({
      element: ["sign -> Player"],
      comprehension: ["save -> Club"],
      before: ["save -> Club"],
      built: ["sign -> Player"],
      defaulted: ["save -> Club"],
      kept: ["sign -> Club"],
      left: ["save -> Club"],
      nested: ["inner -> nested"],
    });
  });

  it("Go: a function literal's parameter of no named type", async () => {
    expect(await linksOf({
      "go.mod": "module example.com/league\n\ngo 1.22\n",
      "club.go": "package league\n\ntype Club struct{}\n\nfunc (c Club) Sign() {}\n\nfunc (c Club) Save() {}\n\ntype Player struct{}\n\nfunc (p Player) Sign() {}\n\nfunc (p Player) Save() {}\n",
      "pit.go": `package league

import "example.com/thirdparty"

func unknown(club Club) {
	thirdparty.Each(func(club interface{ Sign() }) {
		club.Sign()
	})
	club.Save()
}

func library(club Club) {
	thirdparty.Each(func(club *thirdparty.Club) {
		club.Sign()
	})
}

func typed(club Club) {
	thirdparty.Each(func(club Player) {
		club.Sign()
	})
}

func captured(club Club) {
	thirdparty.Each(func(other interface{ Sign() }) {
		club.Sign()
	})
}
`,
    })).toEqual({ unknown: ["Save -> Club"], typed: ["Sign -> Player"], captured: ["Sign -> Club"] });
  });

  it("Java: lambda parameters, loops and an anonymous class's method over a field or parameter", async () => {
    const types = (name: string): string => `package league;\n\npublic class ${name} {\n  public void sign() {\n  }\n\n  public void save() {\n  }\n}\n`;
    expect(await linksOf({
      "league/Club.java": types("Club"),
      "league/Player.java": types("Player"),
      "league/Pit.java": `package league;

import java.util.List;
import thirdparty.Desk;

public class Pit {
  private Club club;
  private List<Player> players;

  void unknown() {
    Desk.all().forEach(club -> club.sign());
  }

  void parameter(Club held) {
    Desk.all().forEach(held -> held.sign());
    held.save();
  }

  void element() {
    players.forEach(club -> club.sign());
  }

  void typed() {
    Desk.all().forEach((Player club) -> club.sign());
  }

  void captured() {
    Desk.all().forEach(other -> club.sign());
  }

  void qualified() {
    Desk.all().forEach(club -> this.club.sign());
  }

  void loop() {
    for (var club : Desk.all()) {
      club.sign();
    }
  }

  void caught() {
    try {
      Desk.open();
    } catch (Exception club) {
      club.sign();
    }
  }

  void anonymous(Club held) {
    Desk.on(new Handler() {
      public void run(Desk held) {
        held.sign();
      }
    });
    held.save();
  }
}
`,
    })).toEqual({
      parameter: ["save -> Club"],
      element: ["sign -> Player"],
      typed: ["sign -> Player"],
      captured: ["sign -> Club"],
      qualified: ["sign -> Club"],
      anonymous: ["save -> Club"],
    });
  });

  it("Kotlin: lambdas, scope functions, catch clauses and block values", async () => {
    expect(await linksOf({
      "league/Club.kt": "package league\n\nclass Club {\n    fun sign() {}\n    fun save() {}\n}\n\nclass Player {\n    fun sign() {}\n    fun save() {}\n}\n",
      "league/Pit.kt": `package league

fun unknown(club: Club) {
    all().forEach { club -> club.sign() }
    club.save()
}

fun element(club: Club, players: List<Player>) {
    players.forEach { club -> club.sign() }
}

fun typed(club: Club) {
    all().forEach { club: Player -> club.sign() }
}

fun captured(club: Club) {
    all().forEach { other -> club.sign() }
}

fun handed(club: Club?) {
    club?.let { club -> club.sign() }
}

fun narrowed(club: Club?) {
    val club = club ?: return
    club.sign()
}

fun loop(club: Club) {
    for (club in all()) {
        club.sign()
    }
}

fun caught(club: Club) {
    try {
        all()
    } catch (club: Exception) {
        club.sign()
    }
}

fun block(club: Club) {
    run {
        val club = one()
        club.sign()
    }
    club.save()
}
`,
    })).toEqual({
      unknown: ["save -> Club"],
      element: ["sign -> Player"],
      typed: ["sign -> Player"],
      captured: ["sign -> Club"],
      handed: ["sign -> Club"],
      narrowed: ["sign -> Club"],
      block: ["save -> Club"],
    });
  });

  it("C#: lambdas over a parameter or a field, anonymous delegates, and the extension the stated type takes", async () => {
    expect(await linksOf({
      "League/Club.cs": "namespace League\n{\n    public class Club\n    {\n        public void Sign() { }\n        public void Save() { }\n    }\n    public class Player\n    {\n        public void Sign() { }\n        public void Save() { }\n    }\n}\n",
      "League/Squads.cs": "using System.Collections.Generic;\nnamespace League\n{\n    public static class Squads\n    {\n        public static void Trim(this List<Club> clubs) { }\n    }\n}\n",
      "League/Pit.cs": `using System.Collections.Generic;
using Thirdparty;

namespace League
{
    public class Pit
    {
        private Club held;

        public void Unknown(Club club)
        {
            Desk.All().ForEach(club => club.Sign());
            club.Save();
        }

        public void Element(Club club, List<Player> players)
        {
            players.ForEach(club => club.Sign());
        }

        public void Typed(Club club)
        {
            Desk.All().ForEach((Player club) => club.Sign());
        }

        public void Captured(Club club)
        {
            Desk.All().ForEach(other => club.Sign());
        }

        public void Field()
        {
            Desk.All().ForEach(held => held.Sign());
        }

        public void Qualified()
        {
            Desk.All().ForEach(held => this.held.Sign());
        }

        public void Anonymous(Club club)
        {
            Desk.On(delegate(Player club) { club.Sign(); });
        }

        public void Extended(List<Club> clubs)
        {
            Desk.On((List<Club> clubs) => { clubs.Trim(); });
        }
    }
}
`,
    })).toEqual({
      Unknown: ["Save -> Club"],
      Element: ["Sign -> Player"],
      Typed: ["Sign -> Player"],
      Captured: ["Sign -> Club"],
      Qualified: ["Sign -> Club"],
      Anonymous: ["Sign -> Player"],
      Extended: ["Trim -> Squads"],
    });
  });

  it("PHP: closures, loops and catch clauses", async () => {
    expect(await linksOf({
      "src/Club.php": "<?php\nnamespace League;\nclass Club\n{\n    public function sign() {}\n    public function save() {}\n}\n",
      "src/Player.php": "<?php\nnamespace League;\nclass Player\n{\n    public function sign() {}\n    public function save() {}\n}\n",
      "src/Pit.php": `<?php
namespace League;

class Pit
{
    public function unknown(Club $club)
    {
        array_map(fn($club) => $club->sign(), all());
        $club->save();
    }

    public function typed(Club $club)
    {
        all()->each(function (Player $club) {
            $club->sign();
        });
    }

    public function captured(Club $club)
    {
        array_map(fn($other) => $club->sign(), all());
    }

    public function handed(Club $club)
    {
        return function () use ($club) {
            $club->sign();
        };
    }

    public function loop(Club $club)
    {
        foreach (all() as $club) {
            $club->sign();
        }
    }

    /** @param Player[] $players */
    public function element(Club $club, array $players)
    {
        foreach ($players as $club) {
            $club->sign();
        }
    }

    public function caught(Club $club)
    {
        try {
            all();
        } catch (\\Exception $club) {
            $club->sign();
        }
    }
}
`,
    })).toEqual({
      unknown: ["save -> Club"],
      typed: ["sign -> Player"],
      captured: ["sign -> Club"],
      handed: ["sign -> Club"],
      element: ["sign -> Player"],
    });
  });

  it("Swift: closures, loops, bindings that unwrap the name, and the extension the stated type takes", async () => {
    expect(await linksOf({
      "Sources/Club.swift": "class Club {\n  func sign() {}\n  func save() {}\n}\nclass Player {\n  func sign() {}\n  func save() {}\n}\nextension String {\n  func slugged() -> String { return self }\n}\n",
      "Sources/Pit.swift": `class Pit {
  func unknown(club: Club) {
    all().forEach { club in
      club.sign()
    }
    club.save()
  }
  func element(club: Club, players: [Player]) {
    players.forEach { club in
      club.sign()
    }
  }
  func typed(club: Club) {
    all().forEach { (club: Player) in
      club.sign()
    }
  }
  func captured(club: Club) {
    all().forEach { other in
      club.sign()
    }
  }
  func unwrapped(club: Club?) {
    guard let club = club else {
      return
    }
    club.sign()
  }
  func optional(club: Club) {
    if let club = one() {
      club.sign()
    }
  }
  func loop(club: Club) {
    for club in all() {
      club.sign()
    }
  }
  func block(club: Club) {
    do {
      let club = one()
      club.sign()
    }
    club.save()
  }
  func extended(club: String) {
    all().forEach { (club: String) in
      club.slugged()
    }
  }
}
`,
    })).toEqual({
      unknown: ["save -> Club"],
      element: ["sign -> Player"],
      typed: ["sign -> Player"],
      captured: ["sign -> Club"],
      unwrapped: ["sign -> Club"],
      block: ["save -> Club"],
      extended: ["slugged -> String"],
    });
  });

  it("Scala: function literals, generators and case patterns", async () => {
    expect(await linksOf({
      "src/Club.scala": "package league\n\nclass Club {\n  def sign(): Unit = {}\n  def save(): Unit = {}\n}\n\nclass Player {\n  def sign(): Unit = {}\n  def save(): Unit = {}\n}\n",
      "src/Pit.scala": `package league

class Pit {
  def unknown(club: Club): Unit = {
    all().foreach(club => club.sign())
    club.save()
  }
  def element(club: Club, players: List[Player]): Unit = {
    players.foreach(club => club.sign())
  }
  def typed(club: Club): Unit = {
    all().foreach((club: Player) => club.sign())
  }
  def captured(club: Club): Unit = {
    all().foreach(other => club.sign())
  }
  def generated(club: Club): Unit = {
    for (club <- all()) club.sign()
  }
  def generatedElement(club: Club, players: List[Player]): Unit = {
    for (club <- players) club.sign()
  }
  def matched(club: Club): Unit = {
    one() match {
      case Some(club) => club.sign()
    }
  }
  def block(club: Club): Unit = {
    {
      val club = one()
      club.sign()
    }
    club.save()
  }
}
`,
    })).toEqual({
      unknown: ["save -> Club"],
      element: ["sign -> Player"],
      typed: ["sign -> Player"],
      captured: ["sign -> Club"],
      generatedElement: ["sign -> Player"],
      block: ["save -> Club"],
    });
  });

  it("Rust: closures, loops, patterns and a shadowing let", async () => {
    expect(await linksOf({
      "Cargo.toml": '[package]\nname = "league"\nversion = "0.1.0"\n',
      "src/lib.rs": `pub trait Slugged {
    fn slugged(&self) -> String;
}

impl Slugged for String {
    fn slugged(&self) -> String {
        self.clone()
    }
}

pub struct Club;

impl Club {
    pub fn sign(&self) {}
    pub fn save(&self) {}
}

pub struct Player;

impl Player {
    pub fn sign(&self) {}
    pub fn save(&self) {}
}

pub fn unknown(club: Club) {
    all().for_each(|club| club.sign());
    club.save();
}

pub fn element(club: Club, players: Vec<Player>) {
    players.iter().for_each(|club| club.sign());
}

pub fn typed(club: Club) {
    all().for_each(|club: Player| club.sign());
}

pub fn captured(club: Club) {
    all().for_each(|other| club.sign());
}

pub fn each(club: Club) {
    for club in all() {
        club.sign();
    }
}

pub fn shadowed(club: Club) {
    let club = one();
    club.sign();
}

pub fn matched(club: Club) {
    if let Some(club) = one() {
        club.sign();
    }
}

pub fn cloned(club: Club) {
    let club = club.clone();
    club.sign();
}

pub fn block(club: Club) {
    {
        let club = one();
        club.sign();
    }
    club.save();
}

pub fn extended(club: String) {
    let run = |club: String| {
        club.slugged();
    };
}
`,
    })).toEqual({
      unknown: ["save -> Club"],
      element: ["sign -> Player"],
      typed: ["sign -> Player"],
      captured: ["sign -> Club"],
      cloned: ["sign -> Club"],
      block: ["save -> Club"],
      extended: ["slugged -> String"],
    });
  });

  it("C++: lambdas, range loops, block locals and init captures", async () => {
    expect(await linksOf({
      "src/pit.cpp": `#include <vector>
#include <memory>
class Club {
 public:
  void sign() {}
  void save() {}
};
class Player {
 public:
  void sign() {}
  void save() {}
};
class Pit {
 public:
  void unknown(Club& club) {
    each(all(), [](auto& club) {
      club.sign();
    });
    club.save();
  }
  void typed(Club* club) {
    each(all(), [](std::shared_ptr<Player> club) {
      club->sign();
    });
    club->save();
  }
  void captured(Club& club) {
    each(all(), [&](auto& other) {
      club.sign();
    });
  }
  void moved(Club* club) {
    each(all(), [club = std::move(club)]() {
      club->sign();
    });
  }
  void element(Club& club, std::vector<Player>& players) {
    for (auto& club : players) {
      club.sign();
    }
  }
  void found(Club* club) {
    if (auto* club = find()) {
      club->sign();
    }
  }
  void block(Club& club) {
    {
      Player club;
      club.sign();
    }
  }
};
`,
    })).toEqual({
      unknown: ["save -> Club"],
      typed: ["sign -> Player", "save -> Club"],
      captured: ["sign -> Club"],
      moved: ["sign -> Club"],
      element: ["sign -> Player"],
      block: ["sign -> Player"],
    });
  });

  it("Objective-C: blocks, fast enumeration and block locals", async () => {
    const type = (name: string): string => `@interface ${name} : NSObject\n- (void)sign;\n- (void)save;\n@end\n@implementation ${name}\n- (void)sign {\n  NSLog(@"a");\n}\n- (void)save {\n  NSLog(@"b");\n}\n@end\n`;
    expect(await linksOf({
      "Pit.m": `#import <Foundation/Foundation.h>
${type("Club")}${type("Player")}@interface Pit : NSObject
@end
@implementation Pit
- (void)unknown:(Club *)club {
  [self each:^(id club) {
    [club sign];
  }];
  [club save];
}
- (void)typed:(Club *)club {
  [self each:^(Player *club) {
    [club sign];
  }];
}
- (void)captured:(Club *)club {
  [self each:^(int other) {
    [club sign];
  }];
}
- (void)loop:(Club *)club {
  for (id club in self.all) {
    [club sign];
  }
}
- (void)element:(Club *)club {
  for (Player *club in self.all) {
    [club sign];
  }
}
- (void)block:(Club *)club {
  if (1) {
    Player *club = [self one];
    [club sign];
  }
  [club save];
}
@end
`,
    })).toEqual({
      unknown: ["save -> Club"],
      typed: ["sign -> Player"],
      captured: ["sign -> Club"],
      element: ["sign -> Player"],
      block: ["sign -> Player", "save -> Club"],
    });
  });

  // The other ways a binding states what it holds.
  it("PHP: the docblock above a loop types its variable", async () => {
    expect(await linksOf({
      "src/Club.php": "<?php\nnamespace League;\nclass Club\n{\n    public function sign() {}\n}\n",
      "src/Player.php": "<?php\nnamespace League;\nclass Player\n{\n    public function sign() {}\n}\n",
      "src/Pit.php": `<?php
namespace League;
class Pit
{
    public function documented(Club $club, array $squad)
    {
        /** @var Player $club */
        foreach ($squad["list"] as $club) {
            $club->sign();
        }
    }
    public function other(Club $club, array $squad)
    {
        /** @var Player $rival */
        foreach ($squad["list"] as $club) {
            $club->sign();
        }
    }
}
`,
    })).toEqual({ documented: ["sign -> Player"] });
  });

  it("Swift: a declared closure, an observed object, an associated value, an indexed loop and a value of the name itself", async () => {
    expect(await linksOf({
      "Sources/Club.swift": "class Club {\n  func sign() {}\n  func promoted() -> Player { return Player() }\n}\nclass Player {\n  func sign() {}\n}\nextension String {\n  func slugged() -> String { return self }\n}\nextension Array {\n  func paired() {}\n}\nextension NSString {\n  func shortened() {}\n}\n",
      "Sources/Seats.swift": "struct Seats {\n  let rows: [String]\n}\n",
      "Sources/Pit.swift": `enum Card {
  case shown(Player, Int)
  case bench([Player])
  case stand(Seats)
  case hidden
}
class Pit {
  func enqueue(_ work: @escaping (Player) async throws -> Void) {
  }
  private func later(_ work: @escaping @Sendable (Player) async -> Void) {
  }
  func twice(_ work: @escaping (Player) -> Void) {
  }
  func twice(_ work: @escaping (Club) -> Void, after: Int) {
  }
  func declared(club: Club) {
    enqueue { club in
      club.sign()
    }
  }
  func modified(club: Club) {
    later { club in
      club.sign()
    }
  }
  func kept(title: String?) {
    guard let title else { return }
    title.shortened()
  }
  func benched(card: Card) {
    switch card {
    case .stand(let players):
      players.fill()
    case .bench(let players):
      players.paired()
    }
  }
  func seated(card: Card, other: Card) {
    switch (card, other) {
    case (.stand(let players), .stand(let guests)):
      players.rows.paired()
    case (.bench(let players), .bench(let guests)):
      players.paired()
    }
  }
  func overloaded(club: Club) {
    twice { club in
      club.sign()
    }
  }
  func observed(club: Club) {
    club.observe(\\.rank, options: []) { club, _ in
      club.sign()
    }
  }
  func shown(club: Club, card: Card) {
    switch card {
    case .shown(let club, _):
      club.sign()
    case .hidden:
      break
    }
  }
  func indexed(club: Club, names: [String]) {
    for (index, club) in names.enumerated() {
      club.slugged()
    }
  }
  func listed(clubs: Set<Club>) {
    let clubs = Array(clubs)
    clubs.paired()
  }
  func rebound(club: Club) {
    let club = club.promoted()
    club.sign()
  }
  func qualified(club: League.Club) {
    let club = club.promoted()
  }
}
`,
    })).toEqual({
      declared: ["enqueue -> Pit", "sign -> Player"],
      modified: ["later -> Pit", "sign -> Player"],
      kept: ["shortened -> NSString ?"],
      benched: ["paired -> Array ?"],
      seated: ["paired -> Array ?", "paired -> Array ?"],
      overloaded: ["twice(@escaping(Player)->Void) -> Pit"],
      observed: ["sign -> Club"],
      shown: ["sign -> Player"],
      indexed: ["slugged -> String"],
      listed: ["paired -> Array"],
      rebound: ["promoted -> Club", "sign -> Player"],
      qualified: ["promoted -> Club"],
    });
  });

  it("Scala: generators over an effect, and a value of the instance the method builds", async () => {
    expect(await linksOf({
      "src/Club.scala": "package league\n\nclass Club {\n  def sign(): Unit = {}\n}\n\nclass Player {\n  def sign(): Unit = {}\n}\n\ntrait Table[F[_]] {\n  def club(id: Int): F[Club]\n  def player(id: Int): F[Player]\n}\n",
      "src/Pit.scala": `package league

class Pit[F[_]](table: Table[F]) {
  def drawn(id: Int) = {
    id match {
      case 1 =>
        for {
          found <- table.club(id)
          _ <- ok(found.sign())
        } yield ()
      case 2 =>
        for {
          found <- table.player(id)
          _ <- ok(found.sign())
        } yield ()
    }
  }
}
`,
    })).toEqual({ drawn: ["club -> Table", "sign -> Club", "player -> Table", "sign -> Player"] });
  });

  it("Rust: a tuple matched place by place", async () => {
    expect(await linksOf({
      "Cargo.toml": '[package]\nname = "league"\nversion = "0.1.0"\n',
      "src/lib.rs": `pub struct Club;

impl Club {
    pub fn sign(&self) {}
}

pub struct Player;

impl Player {
    pub fn sign(&self) {}
}

pub fn kept(club: Club, player: Player) {
    match (club, player) {
        (club, _) => club.sign(),
    }
}

pub fn swapped(club: Club, player: Player) {
    match (player, club) {
        (club, _) => club.sign(),
    }
}
`,
    })).toEqual({ kept: ["sign -> Club"], swapped: ["sign -> Player"] });
  });

  it("C++: a type name the function declares", async () => {
    expect(await linksOf({
      "src/pit.cpp": `class Club {
 public:
  void sign() {}
};
class Player {
 public:
  void sign() {}
};
class Pit {
 public:
  void aliased(Club& club) {
    using Signed = Player;
    each([](Signed& club) {
      club.sign();
    });
  }
};
`,
    })).toEqual({ aliased: ["sign -> Player"] });
  });
});

/** `linksOf`, the calls of `sign` alone: what a case reads its value from is no part of its answer. */
const signsOf = async (files: Record<string, string>): Promise<Record<string, string[]>> =>
  Object.fromEntries(Object.entries(await linksOf(files)).map(([caller, links]) => [caller, links.filter((l) => l.startsWith("sign "))] as const).filter(([, links]) => links.length > 0));

/** One file of functions, one per case: its body in `wrap`, all of which bind `club` nearer than the `Club` around them. */
const casesOf = (cases: Record<string, string>, wrap: (name: string, body: string) => string): string => Object.entries(cases).map(([name, body]) => wrap(name, body)).join("\n");
const eachSigns = (cases: Record<string, string>, unknown: readonly string[] = []): Record<string, string[]> =>
  Object.fromEntries(Object.keys(cases).filter((name) => !unknown.includes(name)).map((name) => [name, ["sign -> Player"]]));

describe("what a nearer binding is bound to gives its type", () => {
  it("Rust: what a collection, a guard, a path call or a method taking the closure hands it", async () => {
    const cases = {
      keyed: "let club = desk.inner.players.get(name).unwrap(); club.sign();",
      keyed_or: "let club = desk.inner.players.get(name).ok_or_else(|| 1)?; club.sign();",
      keyed_let: "if let Some(club) = desk.inner.players.get(name) { club.sign(); }",
      indexed: "let club = &desk.inner.bench[0]; club.sign();",
      first: "let club = desk.inner.bench.first().unwrap(); club.sign();",
      values: "for club in desk.inner.players.values() { club.sign(); }",
      pairs: "for (_, club) in &desk.inner.players { club.sign(); }",
      field: "let before = admit(1)?; let club = before.admitted.clone(); club.sign();",
      guard: "let club = lock_player(raw); club.sign();",
      path_map: "crate::model::find_player(\"a\").map(|club| club.sign());",
      path_let: "let club = model::find_player(\"a\").unwrap(); club.sign();",
      handed: "crew.go(spare, move |mut club, n| async move { club.sign(); });",
      handed_ref: "crew.size(spare, |club| club.sign());",
      aliased: "let held = spare.clone(); let run = move || { let club = held.clone(); club.sign(); };",
      side_by_side: "let a_held = spare.clone(); let a = move || {\n    let spare = a_held.clone(); }; let b_held = spare.clone(); let b = move || {\n    let spare = b_held.clone(); spare.sign(); };",
      try_lock: "let Ok(club) = raw.try_lock() else { return Ok(()); }; club.sign();",
      weak: "let w = Rc::downgrade(&shared); let run = move || { if let Some(club) = Weak::upgrade(&w) { club.sign(); } };",
      second: "maybe.map_or_else(String::new, |club| club.sign());",
      library: "let club = desk.anything().unwrap(); club.sign();",
    };
    const params = "club: &Club, desk: &Desk, crew: &Crew, spare: Player, raw: &Arc<Mutex<Player>>, shared: Rc<Player>, maybe: Option<Player>, name: &str";
    expect(await signsOf({
      "Cargo.toml": '[package]\nname = "league"\n',
      "src/main.rs": "mod model;\nmod pit;\n",
      "src/model.rs": `use std::collections::BTreeMap;
use std::sync::{Mutex, MutexGuard};
pub struct Club;
impl Club { pub fn sign(&self) {} }
pub struct Player { pub rank: u32 }
impl Player { pub fn sign(&self) {} }
pub struct Inner { pub players: BTreeMap<String, Player>, pub bench: Vec<Player> }
pub struct Desk { pub inner: Inner }
pub struct Admission { pub admitted: Player }
pub fn admit(n: u32) -> Result<Admission, String> { Err(String::new()) }
pub fn lock_player(p: &Mutex<Player>) -> MutexGuard<'_, Player> { p.lock().unwrap() }
pub fn find_player(n: &str) -> Option<Player> { None }
pub struct Crew;
impl Crew {
    pub fn go<F, Fut>(&self, player: Player, launch: F) -> u32 where F: FnOnce(Player, u32) -> Fut { 1 }
    pub fn size(&self, p: Player, f: impl Fn(&Player) -> usize) {}
}
`,
      "src/pit.rs": `use std::rc::{Rc, Weak};
use std::sync::{Arc, Mutex};
use crate::model;
use crate::model::{admit, find_player, lock_player, Club, Crew, Desk, Player};
${casesOf(cases, (name, body) => `pub fn ${name}(${params}) -> Result<(), String> {\n    ${body.replace(/; /g, ";\n    ")}\n    Ok(())\n}`)}
`,
    })).toEqual(eachSigns(cases, ["library"]));
  });

  it("Rust: a type named by the path of another crate is no project namesake", async () => {
    expect(await signsOf({
      "Cargo.toml": '[package]\nname = "league"\n',
      "src/main.rs": "mod desk;\nmod model;\nmod pit;\nmod squad;\n",
      "src/model.rs": "pub struct Club;\nimpl Club { pub fn sign(&self) {} }\n",
      "src/squad.rs": "pub struct Player;\nimpl Player { pub fn sign(&self) {} }\n",
      "src/desk.rs": `use crate::model::Club;
pub fn foreign(club: &Club, list: Vec<u32>) {
    list.iter().for_each(|club: rally_kit::Player| club.sign());
}
`,
      "src/pit.rs": `use crate::model::Club;
pub fn own(club: &Club, list: Vec<u32>) {
    list.iter().for_each(|club: crate::squad::Player| club.sign());
}
`,
    })).toEqual({ own: ["sign -> Player"] });
  });

  it("C#: what a loop, a pattern, a using, an out variable or a case inside a lambda binds", async () => {
    const cases = {
      Loop: "foreach (var club in league.Players) { club.sign(); }",
      Typed: "foreach (Player club in league.Players) { club.sign(); }",
      Pattern: "if (y is Player club) { club.sign(); }",
      Using: "using (var club = Player.Build()) { club.sign(); }",
      UsingLine: "using var club = Player.Build(); club.sign();",
      OutVar: 'if (league.ById.TryGetValue("a", out Player club)) { club.sign(); }',
      Caught: "try { } catch (Player club) { club.sign(); }",
      Case: "switch (y) { case Player club: club.sign(); break; }",
      Arm: "var r = y switch { Player club => club.sign(), _ => false };",
      Counted: "for (Player club = Player.Build(); club != null; ) { club.sign(); }",
      Negated: "if (y is not Player club) return; club.sign();",
      Anywhere: "while (y is Player club) { club.sign(); }",
      Unstated: 'league.ById.TryGetValue("a", out var club); club.sign();',
    };
    expect(await signsOf({
      "src/League.cs": `using System.Collections.Generic;
namespace Rally
{
    public class Club { public bool sign() => true; }
    public class Player { public bool sign() => true; public static Player Build() => null; }
    public class League { public List<Player> Players; public Dictionary<string, Player> ById; public void Each(System.Action<object> c) { } }
    public class Pit
    {
${casesOf(cases, (name, body) => `        public void ${name}(Club club, League league)\n        {\n            league.Each(y =>\n            {\n                ${body}\n            });\n        }`)}
        public void Closed(Club club, League league)
        {
            league.Each(y =>
            {
                if (league.Players.Count > 0) { if (y is Player club) { } }
                club.sign();
            });
        }
    }
}
`,
    })).toEqual({ ...eachSigns(cases, ["Unstated"]), Closed: ["sign -> Club"] });
  });

  it("PHP: a docblock inside the block states its variable from there on", async () => {
    expect(await signsOf({
      "src/pit.php": `<?php
class Club { function sign() {} }
class Player { function sign() {} }
class League { function go() {} }
class Pit {
    function looped(Club $club, League $l) {
        foreach ($l->go() as $club) {
            /** @var Player $club */
            $club->sign();
        }
    }
    function overLocal(League $l) {
        $club = new Club();
        foreach ($l->go() as $club) {
            /** @var Player $club */
            $club->sign();
        }
    }
    function closure(Club $club, League $l) {
        $l->each(function ($club) {
            /** @var Player $club */
            $club->sign();
        });
    }
    function assigned(Club $club, League $l) {
        $l->each(function ($x) {
            /** @var Player $club */
            $club = $x->go();
            $club->sign();
        });
    }
}
`,
    })).toEqual({ looped: ["sign -> Player"], overLocal: ["sign -> Player"], closure: ["sign -> Player"], assigned: ["sign -> Player"] });
  });

  it("TypeScript: a set or an array built with its element type, and a type that may be absent", async () => {
    const cases = {
      built: "const signed = new Set<Player>(); signed.forEach((club) => { club.sign(); });",
      annotated: "const signed: Set<Player> = new Set(); signed.forEach((club) => { club.sign(); });",
      array: "const signed = new Array<Player>(); signed.forEach((club) => { club.sign(); });",
      looped: "const signed = new Set<Player>(); for (const club of signed) { club.sign(); }",
      nullable: "all((club: Player | null) => { club.sign(); });",
      optional: "all((club: Player | undefined) => { club.sign(); });",
      mixed: "all((club: Player | Garage) => { club.sign(); });",
    };
    expect(await signsOf({
      "src/club.ts": "export class Club { sign(): void {} }\nexport class Player { sign(): void {} }\nexport class Garage { sign(): void {} }\n",
      "src/pit.ts": `import { Club, Garage, Player } from "./club";
declare function all(run: (x: any) => void): any[];
${casesOf(cases, (name, body) => `export function ${name}(club: Club) {\n  ${body}\n}`)}
`,
    })).toEqual(eachSigns(cases, ["mixed"]));
  });

  it("Kotlin: a callback handed the index before the element", async () => {
    const cases = {
      indexed: "l.players.forEachIndexed { i, club -> club.sign() }",
      mapped: "l.players.mapIndexed { index, club -> club.sign() }",
      called: "l.all().forEachIndexed { i, club -> club.sign() }",
    };
    expect(await signsOf({
      "src/Pit.kt": `package rally
class Club { fun sign() {} }
class Player { fun sign() {} }
class League(val players: List<Player>) {
    fun all(): List<Player> = players
}
class Pit {
${casesOf(cases, (name, body) => `    fun ${name}(club: Club, l: League) {\n        ${body}\n    }`)}
}
`,
    })).toEqual(eachSigns(cases));
  });

  it("Java: a value read off a parameter that is itself the nearer binding of its name", async () => {
    expect(await signsOf({
      "src/Pit.java": `package rally;
class Club { void sign() {} }
class Player { void sign() {} }
class League { Player get() { return null; } }
class Pit {
    void nested(Club club, Club l) {
        new Object() {
            void go(Object o, League l) {
                var club = l.get();
                club.sign();
            }
        };
    }
}
`,
    })).toEqual({ nested: ["sign -> Player"] });
  });

  it("C++: the initializer of an `auto` and the container a range loop walks", async () => {
    const cases = {
      walked: "for (auto& club : l.players) { club.sign(); }",
      pointers: "for (auto* club : l.refs) { club->sign(); }",
      returned: "for (const auto& club : l.all()) { club.sign(); }",
      condition: "if (auto* club = l.get()) { club->sign(); }",
      called: "{ auto club = l.get(); club->sign(); }",
      constructed: "{ auto club = Player(); club.sign(); }",
      shared: "{ auto club = std::make_shared<Player>(); club->sign(); }",
      created: "{ auto* club = new Player(); club->sign(); }",
      cast: "{ auto* club = static_cast<Player*>(l.x()); club->sign(); }",
      unread: "for (auto& [k, club] : l.byId) { club.sign(); }",
    };
    expect(await signsOf({
      "src/pit.cpp": `#include <vector>
class Club { public: void sign() {} };
class Player { public: void sign() {} };
class League {
public:
    std::vector<Player> players;
    std::vector<Player*> refs;
    std::map<std::string, Player> byId;
    Player* get() { return nullptr; }
    std::vector<Player> all() { return players; }
};
${casesOf(cases, (name, body) => `void ${name}(Club& club, League l) {\n    ${body}\n}`)}
`,
    })).toEqual(eachSigns(cases, ["unread"]));
  });

  it("Swift: a type nested in the class, read past the member of a rebound parameter", async () => {
    expect(await signsOf({
      "Sources/Pit.swift": `import Foundation
final class Whistle { func sign(_ s: String) {} }
final class Pit {
  final class Runner {
    let whistle: Whistle
    init(whistle: Whistle) { self.whistle = whistle }
  }
  func rebound(_ runner: Runner) {
    runner.whistle.sign("b")
    let timer = DispatchWorkItem { [weak runner] in
      guard let runner, self.active === runner else { return }
    }
  }
}
`,
    })).toEqual({ rebound: ["sign -> Whistle"] });
  });
});
