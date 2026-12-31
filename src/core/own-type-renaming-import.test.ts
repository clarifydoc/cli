import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { scanFiles, type Scan } from "./scan-testkit.js";

/**
 * A file declares `Club` and imports another `Club` as `AwayClub`: the two names stand for the two classes, and an alias of a
 * library's `Club` for none of the project's. Each caller is named by what it writes: `own…` the file's own, `away…` the
 * imported one, `kit…` the library's.
 */
interface Case { language: string; own: string; away: string; files: Record<string, string>; callers: string[] }

const CASES: Case[] = [
  {
    language: "TypeScript", own: "src/match.ts", away: "src/away/club.ts",
    files: {
      "package.json": `{ "name": "league" }`,
      "src/away/club.ts": "export class Club { train() { return 1; } static open() { return 2; } }\n",
      "src/match.ts": `import { Club as AwayClub } from "./away/club";
import { Club as KitClub } from "football-kit";
export class Club { train() { return 3; } static open() { return 4; } }
export function ownParam(c: Club) { c.train(); }
export function ownLocal() { const c = new Club(); c.train(); }
export function ownStatic() { Club.open(); }
function makeOwn(): Club { return new Club(); }
export function ownReturn() { const c = makeOwn(); c.train(); }
export function awayParam(c: AwayClub) { c.train(); }
export function awayLocal() { const c = new AwayClub(); c.train(); }
export function awayStatic() { AwayClub.open(); }
export function kitParam(c: KitClub) { c.train(); }
export function kitStatic() { KitClub.open(); }
export class OwnField { private c: Club; go() { this.c.train(); } }
export class AwayField { private c: AwayClub; go() { this.c.train(); } }
export class KitField { private c: KitClub; go() { this.c.train(); } }
export class OwnBase extends Club { go() { this.train(); } }
export class AwayBase extends AwayClub { go() { this.train(); } }
export class KitBase extends KitClub { go() { this.train(); } }
export function kitHeir(c: KitBase) { c.train(); }
`,
    },
    callers: ["ownParam", "ownLocal", "ownStatic", "ownReturn", "awayParam", "awayLocal", "awayStatic", "kitParam", "kitStatic", "OwnField", "AwayField", "KitField", "OwnBase", "AwayBase", "KitBase", "kitHeir"],
  },
  {
    language: "Python", own: "match.py", away: "away/club.py",
    files: {
      "away/__init__.py": "",
      "away/club.py": "class Club:\n    def train(self):\n        return 1\n",
      "match.py": `from away.club import Club as AwayClub
from football_kit import Club as KitClub

class Club:
    def train(self):
        return 3

def ownParam(c: Club):
    c.train()

def ownLocal():
    c = Club()
    c.train()

def awayParam(c: AwayClub):
    c.train()

def awayLocal():
    c = AwayClub()
    c.train()

class OwnField:
    def __init__(self, c: Club):
        self.c = c
    def go(self):
        self.c.train()

class AwayField:
    def __init__(self, c: AwayClub):
        self.c = c
    def go(self):
        self.c.train()

class AwayBase(AwayClub):
    def go(self):
        self.train()

class KitBase(KitClub):
    def go(self):
        self.train()
`,
    },
    callers: ["ownParam", "ownLocal", "awayParam", "awayLocal", "OwnField", "AwayField", "AwayBase", "KitBase"],
  },
  {
    language: "PHP", own: "src/Match.php", away: "src/Away/Club.php",
    files: {
      "composer.json": `{ "name": "league/league", "autoload": { "psr-4": { "League\\\\": "src/" } } }`,
      "src/Away/Club.php": "<?php\nnamespace League\\Away;\nclass Club { public function train() { return 1; } }\n",
      "src/Match.php": `<?php
namespace League;
use League\\Away\\Club as AwayClub;
use League\\Away;
use Football\\Kit\\Club as KitClub;
class Club { public function train() { return 3; } }
class Season {
  public function ownParam(Club $c) { $c->train(); }
  public function ownLocal() { $c = new Club(); $c->train(); }
  public function awayParam(AwayClub $c) { $c->train(); }
  public function awayLocal() { $c = new AwayClub(); $c->train(); }
  public function makeOwn(): Club { return new Club(); }
  public function ownReturn() { $c = $this->makeOwn(); $c->train(); }
  public function makeOwnPath(): \\League\\Club { return new Club(); }
  public function ownPathReturn() { $c = $this->makeOwnPath(); $c->train(); }
  public function makeAwayPath(): \\League\\Away\\Club { return new AwayClub(); }
  public function awayPathReturn() { $c = $this->makeAwayPath(); $c->train(); }
  public function awayPathChain() { $this->makeAwayPath()->train(); }
  public function makeAwayPart(): ?Away\\Club { return null; }
  public function awayPartReturn() { $c = $this->makeAwayPart(); $c->train(); }
  /** @return \\League\\Away\\Club */
  public function makeAwayDoc() { return new AwayClub(); }
  public function awayDocReturn() { $c = $this->makeAwayDoc(); $c->train(); }
  public function makeKitPath(): \\Football\\Kit\\Club { return new KitClub(); }
  public function kitPathReturn() { $c = $this->makeKitPath(); $c->train(); }
}
class OwnField { private Club $c; public function go() { $this->c->train(); } }
class AwayField { private AwayClub $c; public function go() { $this->c->train(); } }
class KitBase extends KitClub { public function go() { $this->train(); } }
`,
    },
    callers: ["ownParam", "ownLocal", "awayParam", "awayLocal", "ownReturn", "ownPathReturn", "awayPathReturn", "awayPathChain", "awayPartReturn", "awayDocReturn", "kitPathReturn", "OwnField", "AwayField", "KitBase"],
  },
  {
    language: "Kotlin", own: "Match.kt", away: "Club.kt",
    files: {
      "Club.kt": "package league.away\nclass Club { fun train() {}\n  companion object { fun open() {} }\n}\n",
      "Match.kt": `package league.home
import league.away.Club as AwayClub
class Club { fun train() {}
  companion object { fun open() {} }
}
fun ownParam(c: Club) { c.train() }
fun ownLocal() {
  val c = Club()
  c.train()
}
fun ownStatic() { Club.open() }
fun awayParam(c: AwayClub) { c.train() }
fun awayStatic() { AwayClub.open() }
fun makeAway(): league.away.Club { return TODO() }
fun awayPath() {
  val c = makeAway()
  c.train()
}
class OwnField(private val c: Club) { fun go() { c.train() } }
class AwayField(private val c: AwayClub) { fun go() { c.train() } }
`,
    },
    callers: ["ownParam", "ownLocal", "ownStatic", "awayParam", "awayStatic", "awayPath", "OwnField", "AwayField"],
  },
  {
    language: "Scala", own: "Match.scala", away: "Club.scala",
    files: {
      "Club.scala": "package league.away\nclass Club { def train(): Unit = {} }\n",
      "Match.scala": `package league.home
import league.away.{Club => AwayClub}
import football.kit.{Club => KitClub}
class Club { def train(): Unit = {} }
class Season {
  def ownParam(c: Club): Unit = { c.train() }
  def awayParam(c: AwayClub): Unit = { c.train() }
}
class OwnField(c: Club) { def go(): Unit = { c.train() } }
class AwayField(c: AwayClub) { def go(): Unit = { c.train() } }
class KitBase extends KitClub { def go(): Unit = { this.train() } }
`,
    },
    callers: ["ownParam", "awayParam", "OwnField", "AwayField", "KitBase"],
  },
  {
    language: "Rust", own: "src/lineup.rs", away: "src/away.rs",
    files: {
      "Cargo.toml": `[package]\nname = "league"\nversion = "0.1.0"\n[dependencies]\nfootball_kit = "1"\n`,
      "src/lib.rs": "mod away;\nmod lineup;\n",
      "src/away.rs": "pub struct Club;\nimpl Club {\n  pub fn train(&self) {}\n  pub fn open() {}\n}\n",
      "src/lineup.rs": `use crate::away;
use crate::away::Club as AwayClub;
use football_kit::Club as KitClub;
pub struct Club;
impl Club {
  pub fn train(&self) {}
  pub fn open() {}
}
pub fn ownParam(c: &Club) { c.train(); }
pub fn ownStatic() { Club::open(); }
pub fn awayParam(c: &AwayClub) { c.train(); }
pub fn awayStatic() { AwayClub::open(); }
pub fn awayPathStatic() { crate::away::Club::open(); }
pub fn awayModuleStatic() { away::Club::open(); }
impl From<i32> for football_kit::Club { fn from(size: i32) -> Self { football_kit::Club::new(size) } }
impl Default for Club { fn default() -> Self { Club } }
pub fn ownImplement() { football_kit::Club::from(1); }
pub fn kitDefault() { football_kit::Club::default(); }
pub fn kitParam(c: &KitClub) { c.train(); }
pub fn kitStatic() { KitClub::open(); }
pub struct OwnField { c: Club }
impl OwnField { pub fn go(&self) { self.c.train(); } }
pub struct AwayField { c: AwayClub }
impl AwayField { pub fn go(&self) { self.c.train(); } }
mod tests {
  use super::Club as HomeClub;
  fn ownRenamed(c: &HomeClub) { c.train(); }
}
`,
    },
    callers: ["ownParam", "ownStatic", "awayParam", "awayStatic", "awayPathStatic", "awayModuleStatic", "ownImplement", "kitDefault", "kitParam", "kitStatic", "OwnField", "AwayField", "ownRenamed"],
  },
  {
    language: "Dart", own: "lib/match.dart", away: "lib/away/club.dart",
    files: {
      "pubspec.yaml": "name: league\ndependencies:\n  football_kit: ^1.0.0\n",
      "lib/away/club.dart": "class Club {\n  Club();\n  Club.founded(int year);\n  void train() {}\n  static void open() {}\n}\n",
      "lib/match.dart": `import 'away/club.dart' as away;
import 'package:football_kit/football_kit.dart' as kit;
class Club {
  Club();
  Club.founded(int year);
  void train() {}
  static void open() {}
}
void ownNew() { final c = new Club(); c.train(); }
void ownStatic() { Club.open(); }
void ownParam(Club c) { c.train(); }
void awayNew() { final c = new away.Club(); c.train(); }
void awayBare() { final c = away.Club(); c.train(); }
void awayStatic() { away.Club.open(); }
void awayParam(away.Club c) { c.train(); }
void awayNamed() { final c = away.Club.founded(1); c.train(); }
void ownNamed() { final c = Club.founded(1); c.train(); }
void kitNew() { final c = new kit.Club(); c.train(); }
void kitStatic() { kit.Club.open(); }
class OwnBase extends Club {
  void go() { this.train(); }
}
class AwayBase extends away.Club {
  void go() { this.train(); }
}
class KitBase extends kit.Club {
  void go() { this.train(); }
}
class AwayField {
  final away.Club c;
  AwayField(this.c);
  void go() { c.train(); }
}
`,
    },
    callers: ["ownNew", "ownStatic", "ownParam", "ownNamed", "awayNew", "awayBare", "awayStatic", "awayParam", "awayNamed", "kitNew", "kitStatic", "OwnBase", "AwayBase", "KitBase", "AwayField"],
  },
  {
    language: "Go", own: "stadium/pitch/club.go", away: "turf/go-pitch/club.go",
    files: {
      "go.mod": "module example.com/league\n\ngo 1.22\n\nrequire example.org/vendor/pitch v1.0.0\n",
      "turf/go-pitch/club.go": "package pitch\n\ntype Club struct{}\n\nfunc (c *Club) Train(name string) error { return nil }\n",
      "stadium/pitch/away.go": `package pitch

import "example.com/league/turf/go-pitch"

func (c *Club) away() *pitch.Club { return nil }
func (c *Club) awayReturn() error { club := c.away(); return club.Train("a") }
func awayParam(c *pitch.Club) error { return c.Train("a") }
`,
      "stadium/pitch/club.go": `package pitch

import "example.org/vendor/pitch"

type Club struct{}

func (c *Club) Train(name string) error { return nil }
func (c *Club) kit() (*pitch.Club, error) { return nil, nil }
func (c *Club) kitReturn() error { club, _ := c.kit(); return club.Train("a") }
func (c *Club) own() *Club { return c }
func (c *Club) ownReturn() error { club := c.own(); return club.Train("a") }
func kitParam(c *pitch.Club) error { return c.Train("a") }
func ownParam(c *Club) error { return c.Train("a") }
`,
    },
    callers: ["kitReturn", "kitParam", "ownReturn", "ownParam", "awayReturn", "awayParam"],
  },
  {
    language: "C#", own: "Match.cs", away: "Club.cs",
    files: {
      "League.csproj": `<Project Sdk="Microsoft.NET.Sdk"></Project>\n`,
      "Club.cs": "namespace League.Away { public class Club { public void Train() {} public static void Open() {} } }\n",
      "Match.cs": `using AwayClub = League.Away.Club;
using KitClub = Football.Kit.Club;
namespace League.Home {
  public class Club { public void Train() {} public static void Open() {} }
  public class Season {
    public void ownParam(Club c) { c.Train(); }
    public void ownLocal() { var c = new Club(); c.Train(); }
    public void ownStatic() { Club.Open(); }
    public Club MakeOwn() { return null; }
    public void ownReturn() { var c = MakeOwn(); c.Train(); }
    public void awayParam(AwayClub c) { c.Train(); }
    public void awayStatic() { AwayClub.Open(); }
    public League.Away.Club MakeAway() { return null; }
    public void awayPath() { var c = MakeAway(); c.Train(); }
    public void kitParam(KitClub c) { c.Train(); }
    public void kitLocal() { var c = new KitClub(); c.Train(); }
    public void kitStatic() { KitClub.Open(); }
  }
  public class OwnField { private Club c; public void Go() { c.Train(); } }
  public class AwayField { private AwayClub c; public void Go() { c.Train(); } }
  public class KitField { private KitClub c; public void Go() { c.Train(); } }
  public class AwayBase : AwayClub { public void Go() { Train(); } }
}
`,
    },
    callers: ["ownParam", "ownLocal", "ownStatic", "ownReturn", "awayParam", "awayStatic", "awayPath", "kitParam", "kitLocal", "kitStatic", "OwnField", "AwayField", "KitField", "AwayBase"],
  },
  {
    language: "VB.NET", own: "Match.vb", away: "Club.vb",
    files: {
      "Club.vb": "Namespace League.Away\n  Public Class Club\n    Public Sub Train()\n    End Sub\n  End Class\nEnd Namespace\n",
      "Match.vb": `Imports AwayClub = League.Away.Club
Namespace League.Home
  Public Class Club
    Public Sub Train()
    End Sub
  End Class
  Public Class Season
    Public Sub ownParam(c As Club)
      c.Train()
    End Sub
  End Class
End Namespace
`,
    },
    callers: ["ownParam"],
  },
];

describe.each(CASES)("a file's own class beside an import of its namesake under another name: $language", ({ own, away, files, callers }) => {
  let scan: Scan;
  beforeAll(async () => { scan = await scanFiles(files); }, 60_000);
  afterAll(async () => { await scan.done(); });

  it.each(callers)("%s", (caller) => {
    const targets = (scan.summary.symbolLinks ?? [])
      .filter((l) => l.sourceFile !== away && l.sourceSymbol.split(/\.|::/).includes(caller) && /\b(train|open|from|default)$/i.test(l.targetSymbol))
      .map((l) => l.targetFile);
    expect(targets).toEqual(/^own/i.test(caller) ? [own] : /^away/i.test(caller) ? [away] : []);
  });
});

/** What stays as it is: an import that renames the class is still the way to it where the file has no class of the name. */
describe("an import renaming a class the file does not declare", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles({
      "Cargo.toml": `[package]\nname = "league"\nversion = "0.1.0"\n`,
      "src/lib.rs": "mod away;\nmod home;\nmod lineup;\n",
      "src/home.rs": "pub struct Club;\nimpl Club { pub fn train(&self) {} }\n",
      "src/away.rs": "pub struct Club;\nimpl Club { pub fn rest(&self) {} }\n",
      "src/lineup.rs": `use crate::home::Club;
impl Club { pub fn sing(&self) {} }
pub fn part(c: &Club) { c.train(); }
`,
    });
  }, 60_000);
  afterAll(async () => { await scan.done(); });

  it("and a part that only adds to the imported class is no class of the file's own", () => {
    expect((scan.summary.symbolLinks ?? []).filter((l) => l.sourceSymbol === "part").map((l) => l.targetFile)).toEqual(["src/home.rs"]);
  });
});

/** A type that one file declares is found by its name, with the name of its module or without. */
describe("a type of one file written through its module", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles({
      "pubspec.yaml": "name: league\n",
      "lib/away/club.dart": "class Club {\n  void train() {}\n}\n",
      "lib/away.dart": "export 'away/club.dart';\n",
      "lib/match.dart": `import 'away/club.dart' as away;
void written() { final c = new away.Club(); c.train(); }
class Heir extends away.Club {
  void go() { this.train(); }
}
`,
      "lib/season.dart": `import 'package:league/away.dart' as league;
void passedOn() { final c = new league.Club(); c.train(); }
`,
      "src/Away/Coach.php": "<?php\nnamespace League\\Away;\nclass Coach { public function rest() {} }\n",
      "src/Season.php": `<?php
namespace League;
class Season {
  public function hired(): \\League\\Away\\Coach { return null; }
  public function pathed() { $c = $this->hired(); $c->rest(); }
}
`,
      "go.mod": "module example.com/league\n\ngo 1.22\n",
      "turf/go-pitch/pitch.go": "package pitch\n\ntype Pitch struct{}\n\nfunc (p *Pitch) Mow() {}\n",
      "cup/cup.go": `package cup

import "example.com/league/turf/go-pitch"

func mown(p *pitch.Pitch) { p.Mow() }
`,
    });
  }, 60_000);
  afterAll(async () => { await scan.done(); });

  it.each([
    ["written", /\btrain$/, "lib/away/club.dart"], ["Heir.go", /\btrain$/, "lib/away/club.dart"], ["passedOn", /\btrain$/, "lib/away/club.dart"],
    ["Season.pathed", /\brest$/, "src/Away/Coach.php"], ["mown", /\bMow$/, "turf/go-pitch/pitch.go"],
  ])("%s", (caller, member, file) => {
    expect((scan.summary.symbolLinks ?? []).filter((l) => l.sourceSymbol === caller && member.test(l.targetSymbol)).map((l) => l.targetFile)).toEqual([file]);
  });
});

/** What leads to the file's own class though a renamed import or a longer path stands in between. */
describe("a file's own class behind a wrapper or a namespace", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles({
      "Cargo.toml": `[package]\nname = "league"\nversion = "0.1.0"\n[dependencies]\nbench = "2"\n`,
      "src/lib.rs": "mod away;\nmod match_day;\n",
      "src/away.rs": "pub struct Club;\nimpl Club { pub fn train(&self) {} }\n",
      "src/match_day.rs": `use bench::{Seat, Club as Held};
pub struct Club { size: i32 }
impl Club { pub fn train(&self) {} }
fn seated(seat: &Seat) -> Result<Held<'_, Club>, String> { seat.get() }
pub fn returned(seat: &Seat) -> Result<(), String> {
    let held = seated(seat)?;
    held.train();
    Ok(())
}
pub fn passed(held: Held<'_, Club>) { held.train(); }
pub fn elsewhere(held: Held<'_, crate::away::Club>) { held.train(); }
pub fn alone(held: Held) { held.train(); }
`,
      "kit/whistle.h": `#pragma once
namespace league {
namespace detail {
class Whistle {
 public:
  int blow();
};
}  // namespace detail
detail::Whistle whistleOf(int value);
}
`,
      "kit/whistle.cc": `#include "whistle.h"
namespace league {
int detail::Whistle::blow() { return 1; }
detail::Whistle whistleOf(int value) { return detail::Whistle(); }
int halfTime(int value) {
  auto whistle = whistleOf(value);
  return whistle.blow();
}
}
`,
    });
  }, 60_000);
  afterAll(async () => { await scan.done(); });

  const targets = (caller: string, member: RegExp) => (scan.summary.symbolLinks ?? []).filter((l) => l.sourceSymbol === caller && member.test(l.targetSymbol)).map((l) => l.targetFile);

  it("a library's type of that name, renamed, passes its calls through to the class it holds", () => {
    expect(["returned", "passed"].map((caller) => targets(caller, /train$/))).toEqual([["src/match_day.rs"], ["src/match_day.rs"]]);
  });

  it("but not where it holds another file's class, or none", () => {
    expect(["elsewhere", "alone"].flatMap((caller) => targets(caller, /train$/))).not.toContain("src/match_day.rs");
  });

  it("a result written from the namespace around it is the class of that namespace", () => {
    expect(targets("halfTime", /blow$/)).toEqual(["kit/whistle.cc"]);
  });
});

/** A path that the linker cannot follow says nothing about whose class it names. */
describe("a file's own class written through a path of its own crate", () => {
  let scan: Scan;
  const CLUB = "pub struct Club;\nimpl Club { pub fn open() {} }\n";
  beforeAll(async () => {
    scan = await scanFiles({
      "Cargo.toml": `[package]\nname = "league"\nversion = "0.1.0"\n[dependencies]\nfootball_kit = "1"\n`,
      "src/lib.rs": `extern crate self as kit;
macro_rules! hand_on { ($module:ident) => { pub use $module::Club; }; }
pub mod v1 { mod home; pub use home::Club; }
#[path = "odd/place.rs"]
pub mod side;
mod named;
hand_on!(named);
mod cup;
mod away;
mod library;
`,
      "src/v1/home.rs": `${CLUB}pub fn fromCrate() { crate::v1::Club::open(); }\npub fn fromSuper() { super::Club::open(); }\n`,
      "src/odd/place.rs": `${CLUB}pub fn movedModule() { crate::side::Club::open(); }\n`,
      "src/named.rs": `${CLUB}pub fn throughMacro() { crate::Club::open(); }\npub fn throughOwnName() { kit::Club::open(); }\n`,
      "src/cup.rs": "pub mod home;\n",
      "src/cup/home.rs": `use super::*;\n${CLUB}pub fn globModule() { home::Club::open(); }\n`,
      "src/away.rs": CLUB,
      "src/library.rs": `use football_kit::ground;
${CLUB}pub fn library() { football_kit::Club::open(); }
pub fn libraryModule() { ground::Club::open(); }
pub fn neighbour() { crate::away::Club::open(); }
`,
    });
  }, 60_000);
  afterAll(async () => { await scan.done(); });

  const targets = (caller: string) => (scan.summary.symbolLinks ?? []).filter((l) => l.sourceSymbol === caller && /\bopen$/.test(l.targetSymbol)).map((l) => l.targetFile);

  it.each([
    ["fromCrate", "src/v1/home.rs"], ["fromSuper", "src/v1/home.rs"], ["movedModule", "src/odd/place.rs"], ["throughMacro", "src/named.rs"],
    ["throughOwnName", "src/named.rs"], ["globModule", "src/cup/home.rs"],
  ])("%s keeps its link", (caller, file) => {
    expect(targets(caller)).toEqual([file]);
  });

  it("but a library's path, or one that leads to another file, is not the own class's", () => {
    expect(["library", "libraryModule", "neighbour"].map(targets)).toEqual([[], [], ["src/away.rs"]]);
  });
});

/** `namespace\Club` is the class of the namespace the file is in, whatever its imports call `Club`. */
describe("a result written from the namespace of its file", () => {
  let scan: Scan;
  const club = (space: string, name = "Club") => `<?php\nnamespace ${space};\nclass ${name} { public function train() {} }\n`;
  beforeAll(async () => {
    scan = await scanFiles({
      "src/Away/Club.php": club("League\\Away"),
      "src/Home/Club.php": club("League\\Home"),
      "src/Home/Sub/Kit.php": club("League\\Home\\Sub", "Kit"),
      "src/Other/Kit.php": club("League\\Other", "Kit"),
      "src/Home/Season.php": `<?php
namespace League\\Home;
use League\\Away\\Club;
class Season {
  public function own(): namespace\\Club { return null; }
  public function kit(): ?namespace\\Sub\\Kit { return null; }
  public function beside(): namespace\\Coach { return null; }
  public function ofOwn() { $c = $this->own(); $c->train(); }
  public function chained() { $this->own()->train(); }
  public function ofKit() { $c = $this->kit(); $c->train(); }
  public function ofSameFile() { $c = $this->beside(); $c->train(); }
  public function handed(namespace\\Club $c) { $c->train(); }
}
class Coach { public function train() {} }
`,
    });
  }, 60_000);
  afterAll(async () => { await scan.done(); });

  it.each([
    ["ofOwn", "src/Home/Club.php"], ["chained", "src/Home/Club.php"], ["ofKit", "src/Home/Sub/Kit.php"], ["ofSameFile", "src/Home/Season.php"], ["handed", "src/Home/Club.php"],
  ])("%s", (caller, file) => {
    const links = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceSymbol === `Season.${caller}` && /\btrain$/.test(l.targetSymbol));
    expect(links.map((l) => [l.targetFile, l.confidence])).toEqual([[file, "INFERRED"]]);
  });
});

/** A longer path through an import prefix starts at the class of the imported library, not at the file's own of that name. */
describe.each(["", " show Club"])("a chain through an import prefix%s", (show) => {
  let scan: Scan;
  const CLUB = `class Club {
  Player train() => Player();
  static Club open() => Club();
  static final Club first = Club();
  final Club rival = Club();
}
class Player { void kick() {} }
`;
  // Two more classes with the names of the members: a member's name alone does not say which one is meant.
  const NAMESAKES = "class Kit { void train() {} void kick() {} }\nclass Boot { void train() {} void kick() {} }\n";
  beforeAll(async () => {
    scan = await scanFiles({
      "pubspec.yaml": "name: league\ndependencies:\n  football_kit: ^1.0.0\n",
      "lib/away/club.dart": NAMESAKES + CLUB,
      "lib/match.dart": `import 'away/club.dart' as away${show};
import 'package:football_kit/football_kit.dart' as kit${show};
${CLUB}void called() { away.Club.open().train(); }
void calledTwice() { away.Club.open().train().kick(); }
void held() { away.Club.first.train(); }
void heldTwice() { away.Club.first.rival.train(); }
void built() { away.Club().train().kick(); }
void builtField() { away.Club().rival.train(); }
void ownCalled() { Club.open().train(); }
void ownHeld() { Club.first.train(); }
void library() { kit.Club.open().train(); }
void libraryHeld() { kit.Club.first.train(); }
`,
      "lib/season.dart": `import 'away/club.dart' as away${show};
import 'package:football_kit/football_kit.dart' as kit${show};
class Season { void go() { away.Club.first.train(); } }
class KitSeason { void go() { kit.Club.first.train(); } }
`,
    });
  }, 60_000);
  afterAll(async () => { await scan.done(); });

  const targets = (caller: string, member: string) => (scan.summary.symbolLinks ?? []).filter((l) => l.sourceSymbol === caller && l.targetSymbol.endsWith(member)).map((l) => `${l.targetFile} ${l.targetSymbol}`);

  it.each([["called", "Club.train"], ["calledTwice", "Player.kick"], ["held", "Club.train"], ["heldTwice", "Club.train"], ["built", "Player.kick"], ["builtField", "Club.train"]])("%s", (caller, member) => {
    expect(targets(caller, member.slice(member.indexOf(".") + 1))).toEqual([`lib/away/club.dart ${member}`]);
  });

  it("the class of the chain is one that the caller refers to, a library's is not", () => {
    const edges = (scan.summary.classGraph?.edges ?? []).filter((e) => e.source.startsWith("lib/season.dart::")).map((e) => `${e.source} ${e.target}`);
    expect(edges.filter((e) => e.includes("/club.dart") || e.includes("/match.dart"))).toEqual(["lib/season.dart::Season lib/away/club.dart::Club"]);
  });

  it("the file's own class keeps the chains without the prefix, and a library's class has none", () => {
    expect([targets("ownCalled", "train"), targets("ownHeld", "train"), targets("library", "train"), targets("libraryHeld", "train")]).toEqual([
      ["lib/match.dart Club.train"], ["lib/match.dart Club.train"], [], [],
    ]);
  });
});
