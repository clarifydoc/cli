/**
 * Receivers Python states away from the call: an element of a nested or starred unpacking, a member `getattr` names by a
 * literal, a class nested in the caller's or a value's class, and a module reached through its package. Every shape sits
 * beside a namesake (`garage.py`, another class's nested `Kit`, a package that binds the name itself) that must not link.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import type { ProjectAnalysis } from "../../../types/analysis.js";

const FILES: Record<string, string> = {
  "pyproject.toml": '[project]\nname = "league"\n',
  // The namesakes: none of these is ever a target.
  "garage.py": `class Stadium:
    def close(self): ...


class Referee:
    def close(self): ...


class Match:
    def kickoff(self): ...


class Kit:
    def wash(self): ...


class Draw:
    def pick(self): ...


class Player:
    def score(self): ...


def shuffle_teams(): ...


def sort_points(): ...
`,
  "unpack.py": `from typing import Tuple


class Stadium:
    def close(self): ...


class Referee:
    def whistle(self): ...


class Ball:
    def kick(self): ...


def load() -> Tuple[Stadium, Tuple[Referee, Ball]]: ...


def row() -> tuple[Stadium, Referee, Ball]: ...


def guess():
    return 1


def nested():
    a, (b, c) = load()
    a.close()
    b.whistle()
    c.kick()


def bracketed():
    (a, b) = load()
    a.close()
    b.whistle()


def head():
    first, *rest = row()
    first.close()
    rest.whistle()


def tail():
    *rest, last = row()
    last.kick()


def unstated():
    a, (b, c) = guess()
    b.whistle()


def attribute(box):
    a, (box.b, c) = load()
    c.kick()
`,
  "members.py": `class Match:
    def kickoff(self): ...

    def replay(self):
        getattr(self, "kickoff")()


def start(match: Match):
    getattr(match, 'kickoff')()


def fallback(match: Match):
    getattr(match, "kickoff", None)()


def computed(match: Match, name):
    getattr(match, name)()


def formatted(match: Match, n):
    getattr(match, f"kickoff{n}")()


def untyped(thing):
    getattr(thing, "kickoff")()
`,
  "club.py": `from garage import Kit as SpareKit


class Club:
    class Kit:
        def wash(self): ...

        def __enter__(self):
            return self

        def __exit__(self, *a): ...

    class Bag:
        def __init__(self, size): ...

        def pack(self): ...

    def own(self):
        kit = self.Kit()
        kit.wash()

    def chained(self):
        self.Kit().wash()

    def built(self):
        bag = self.Bag(3)
        bag.pack()

    @classmethod
    def on_class(cls):
        kit = cls.Kit()
        kit.wash()

    def entered(self):
        with self.Kit() as kit:
            kit.wash()


class Rival:
    class Kit:
        def wash(self): ...

    class Bag:
        def __init__(self, size): ...

    def built(self):
        self.Bag(4)


class Youth(Club):
    def inherited(self):
        kit = self.Kit()
        kit.wash()


class Sponsor:
    def none(self):
        kit = self.Kit()
        kit.wash()


class Outfitter(Club):
    Kit = SpareKit

    def replaced(self):
        kit = self.Kit()
        kit.wash()


class Laundry:
    def local(self):
        class Towel:
            def wash(self): ...
        return Towel()

    def other(self):
        towel = self.Towel()
        towel.wash()


def through_instance():
    Club().Kit().wash()


def through_class():
    Club.Kit().wash()


def through_local():
    club = Club()
    kit = club.Kit()
    kit.wash()


def through_param(club: Club):
    club.Kit().wash()


def untyped(club):
    kit = club.Kit()
    kit.wash()
`,
  "people/__init__.py": "from .player import Player\n",
  "people/player.py": "class Player:\n    def score(self): ...\n",
  "forwarded.py": "from people import Player\n\n\ndef play():\n    p = Player()\n    p.score()\n",
  "league/__init__.py": "",
  "league/cup/__init__.py": "",
  "league/cup/draw.py": `class Draw:
    def __init__(self, n): ...

    def pick(self): ...


def shuffle_teams(): ...
`,
  "league/tables/__init__.py": "from . import standings\nfrom .standings import *\n",
  "league/tables/standings.py": "def sort_points(): ...\n",
  // The index file binds each sub-module's name to something else.
  "league/rally/__init__.py": "from .board import board\nfrom somelib import stage\n\npace = make_pace()\n",
  "league/rally/board.py": "class board: ...\n\n\ndef sort_points(): ...\n",
  "league/rally/stage.py": "def sort_points(): ...\n",
  "league/rally/pace.py": "def sort_points(): ...\n",
  "league/report.py": `from . import cup, rally, tables
from league import cup as c


def plain():
    cup.draw.shuffle_teams()


def renamed():
    c.draw.shuffle_teams()


def built():
    draw = cup.draw.Draw(3)
    draw.pick()


def forwarded():
    tables.standings.sort_points()


def bound_class():
    rally.board.sort_points()


def bound_library():
    rally.stage.sort_points()


def bound_value():
    rally.pace.sort_points()


def missing():
    cup.lots.shuffle_teams()


def shadowed(cup):
    cup.draw.shuffle_teams()
`,
};

describe("Python receiver shapes", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "clarifydoc-py-shapes-"));
    for (const [f, text] of Object.entries(FILES)) {
      await mkdir(dirname(join(dir, "proj", f)), { recursive: true });
      await writeFile(join(dir, "proj", f), text);
    }
    await analyze({ projectRoot: join(dir, "proj"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    summary = await loadReportSummary(join(dir, "out"));
  }, 60_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  /** `caller: call -> file:symbol` of the links out of `file` whose call name ends in one of `leaves`. */
  const links = (file: string, ...leaves: string[]): string[] => summary.symbolLinks
    .filter((l) => l.sourceFile === file && l.relation !== "reference" && leaves.includes(l.callName.split(".").pop()!))
    .map((l) => `${l.sourceSymbol}: ${l.callName} -> ${l.targetFile}:${l.targetSymbol}`)
    .sort();

  it("types each name of a nested, bracketed or starred unpacking by its position in the declared tuple", () => {
    expect(links("unpack.py", "close", "whistle", "kick")).toEqual([
      "bracketed: a.close -> unpack.py:Stadium.close",
      "head: first.close -> unpack.py:Stadium.close",
      "nested: a.close -> unpack.py:Stadium.close",
      "nested: b.whistle -> unpack.py:Referee.whistle",
      "nested: c.kick -> unpack.py:Ball.kick",
      "tail: last.kick -> unpack.py:Ball.kick",
    ]);
  });

  it("reads getattr with a literal name as a call of that member, and no other getattr", () => {
    expect(links("members.py", "kickoff")).toEqual([
      "Match.replay: self.kickoff -> members.py:Match.kickoff",
      "fallback: match.kickoff -> members.py:Match.kickoff",
      "start: match.kickoff -> members.py:Match.kickoff",
    ]);
  });

  it("links the construction of a nested class to the owner's or its base's own, never a namesake's", () => {
    expect(links("club.py", "Kit", "Bag")).toEqual([
      "Club.built: self.Bag -> club.py:Club.Bag.__init__",
      "Club.chained: self.Kit -> club.py:Club.Kit",
      "Club.entered: self.Kit -> club.py:Club.Kit",
      "Club.on_class: cls.Kit -> club.py:Club.Kit",
      "Club.own: self.Kit -> club.py:Club.Kit",
      "Rival.built: self.Bag -> club.py:Rival.Bag.__init__",
      "Youth.inherited: self.Kit -> club.py:Club.Kit",
      "through_instance: Club().Kit -> club.py:Club.Kit",
      "through_local: club.Kit -> club.py:Club.Kit",
      "through_param: club.Kit -> club.py:Club.Kit",
    ]);
  });

  it("leaves a class held by another method, and one the class's own attribute replaces, unlinked", () => {
    expect(summary.symbolLinks.filter((l) => /^(?:Laundry\.other|Outfitter\.replaced|Sponsor\.none|untyped)$/.test(l.sourceSymbol)).map((l) => `${l.sourceSymbol}: ${l.callName}`)).toEqual([]);
  });

  it("types what that construction makes", () => {
    expect(links("club.py", "wash", "pack")).toEqual([
      "Club.built: bag.pack -> club.py:Club.Bag.pack",
      "Club.chained: self.Kit().wash -> club.py:Club.Kit.wash",
      "Club.entered: kit.wash -> club.py:Club.Kit.wash",
      "Club.on_class: kit.wash -> club.py:Club.Kit.wash",
      "Club.own: kit.wash -> club.py:Club.Kit.wash",
      "Youth.inherited: kit.wash -> club.py:Club.Kit.wash",
      "through_class: Club.Kit().wash -> club.py:Club.Kit.wash",
      "through_instance: Club().Kit().wash -> club.py:Club.Kit.wash",
      "through_local: kit.wash -> club.py:Club.Kit.wash",
      "through_param: club.Kit().wash -> club.py:Club.Kit.wash",
    ]);
  });

  it("follows a package's re-exported class past a namesake", () => {
    expect(links("forwarded.py", "score")).toEqual(["play: p.score -> people/player.py:Player.score"]);
  });

  it("walks an imported package to the module inside it, unless the package binds the name to something else", () => {
    expect(links("league/report.py", "shuffle_teams", "sort_points", "Draw", "pick")).toEqual([
      "built: cup.draw.Draw -> league/cup/draw.py:Draw.__init__",
      "built: draw.pick -> league/cup/draw.py:Draw.pick",
      "forwarded: tables.standings.sort_points -> league/tables/standings.py:sort_points",
      "plain: cup.draw.shuffle_teams -> league/cup/draw.py:shuffle_teams",
      "renamed: c.draw.shuffle_teams -> league/cup/draw.py:shuffle_teams",
    ]);
  });
});
