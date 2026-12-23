/**
 * Receivers Python states away from the call: an element of a nested or starred unpacking, a member `getattr` names by a
 * literal, a class nested in the caller's or a value's class, and a module reached through its package. Every shape sits
 * beside a namesake (`garage.py`, another class's nested `Kit`, a package that binds the name itself) that must not link.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import type { FileAnalysis, ProjectAnalysis } from "../../../types/analysis.js";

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


class Wheel:
    def spin_fast(self): ...


class Badge:
    def shine(self): ...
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


def spread():
    (
        a,
        (b, c),
    ) = load()
    c.kick()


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
  // Two classes deep, and a class nested in a base of the same name.
  "academy.py": `class Academy:
    class Kit:
        class Badge:
            def shine(self): ...

        @classmethod
        def order(cls): ...

        def fold(self): ...

    class Cap:
        def __init__(self, size): ...

    def deep(self):
        badge = self.Kit.Badge()
        badge.shine()

    @classmethod
    def deep_class(cls):
        badge = cls.Kit.Badge()
        badge.shine()

    def ordered(self):
        self.Kit.order()

    def helper(self):
        def inner():
            self.Kit()
        return inner


class Visitors:
    class Kit:
        def fold(self): ...


class Juniors(Academy):
    class Kit(Academy.Kit):
        def extra(self): ...

    class Scarf(Kit):
        def wave(self): ...

    def use(self):
        kit = self.Kit()
        kit.fold()
        kit.extra()

    def wrap(self):
        scarf = self.Scarf()
        scarf.fold()


class Guests(Visitors):
    class Kit(Visitors.Kit): ...


class Loop(Circle.Kit):
    class Kit: ...


class Circle(Loop.Kit):
    class Kit: ...


def deep_param(academy: Academy):
    badge = academy.Kit.Badge()
    badge.shine()


def deep_local():
    academy = Academy()
    badge = academy.Kit.Badge()
    badge.shine()


def inherited(juniors: Juniors):
    juniors.Kit().fold()


def off_class():
    kit = Academy.Kit()
    kit.fold()


def circular(loop: Loop):
    loop.fold()
`,
  "reserves.py": `from academy import Academy


class Reserves(Academy):
    class Cap(Academy.Cap): ...

    def bare(self):
        super().Kit()

    def built(self):
        super().Cap(3)

    def named(self):
        super(Reserves, self).Kit()
`,
  // A class read off a value of a library: nothing says it is the project's one class with the method.
  "desk.py": `import broadcastlib
from garage import Wheel


class Desk:
    def __init__(self):
        self.client = broadcastlib.Client()

    def field(self):
        visit = self.client.Session()
        visit.spin_fast()

    def own(self):
        tyre = self.Tyre()
        tyre.spin_fast()


def typed(client: broadcastlib.Client):
    visit = client.Session()
    visit.spin_fast()


def untyped(client):
    visit = client.Session()
    visit.spin_fast()


def local():
    client = broadcastlib.connect()
    visit = client.Session()
    visit.spin_fast()


def pooled(pool):
    conn = pool.Connection()
    conn.spin_fast()
`,
  "people/__init__.py": "from .player import Player\n",
  "people/player.py": "class Player:\n    def score(self): ...\n",
  "forwarded.py": "from people import Player\n\n\ndef play():\n    p = Player()\n    p.score()\n",
  // The package binds two of its sub-packages' names to values.
  "league/__init__.py": "from .registry import trophy\n\nshield = make_shield()\n",
  "league/registry.py": "class Box: ...\n\n\ntrophy = Box()\n",
  "league/trophy/__init__.py": "",
  "league/trophy/draw.py": "class Draw:\n    def pick(self): ...\n\n\ndef shuffle_teams(): ...\n",
  "league/shield/__init__.py": "",
  "league/shield/draw.py": "def shuffle_teams(): ...\n",
  "league/vase/__init__.py": "",
  "league/vase/draw.py": "def shuffle_teams(): ...\n",
  "league/plate/__init__.py": "import somelib\n\nif somelib.fast:\n    draw = somelib.make_draw()\n",
  "league/plate/draw.py": "def shuffle_teams(): ...\n",
  "league/values.py": `from league import cup, plate, shield, trophy, vase

vase = make_vase()


def head_value():
    shield.draw.shuffle_teams()


def head_import():
    trophy.draw.shuffle_teams()


def head_built():
    draw = trophy.draw.Draw()
    draw.pick()


def head_here():
    vase.draw.shuffle_teams()


def in_block():
    plate.draw.shuffle_teams()


def assigned(registry):
    cup = registry[0]
    cup.draw.shuffle_teams()


def assigned_built(registry):
    cup = registry[0]
    draw = cup.draw.Draw(3)
    draw.pick()


def looped(cups):
    for cup in cups:
        cup.draw.shuffle_teams()


def entered(opener):
    with opener.best as cup:
        cup.draw.shuffle_teams()


def comprehended(cups):
    return [cup.draw.shuffle_teams() for cup in cups]


def in_lambda():
    return lambda cup: cup.draw.shuffle_teams()


def enclosing(registry):
    cup = registry[0]

    def inner():
        cup.draw.shuffle_teams()
    return inner


def imported_here():
    from league import cup
    cup.draw.shuffle_teams()
`,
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
      "spread: c.kick -> unpack.py:Ball.kick",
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
      "Outfitter.replaced: self.Kit -> garage.py:Kit",
      "Rival.built: self.Bag -> club.py:Rival.Bag.__init__",
      "Youth.inherited: self.Kit -> club.py:Club.Kit",
      "through_class: Club.Kit -> club.py:Club.Kit",
      "through_instance: Club().Kit -> club.py:Club.Kit",
      "through_local: club.Kit -> club.py:Club.Kit",
      "through_param: club.Kit -> club.py:Club.Kit",
    ]);
  });

  it("leaves a class held by another method, and a class without the name, unlinked", () => {
    expect(summary.symbolLinks.filter((l) => /^(?:Laundry\.other|Sponsor\.none|untyped)$/.test(l.sourceSymbol)).map((l) => `${l.sourceSymbol}: ${l.callName}`)).toEqual([]);
  });

  it("types what that construction makes", () => {
    expect(links("club.py", "wash", "pack")).toEqual([
      "Club.built: bag.pack -> club.py:Club.Bag.pack",
      "Club.chained: self.Kit().wash -> club.py:Club.Kit.wash",
      "Club.entered: kit.wash -> club.py:Club.Kit.wash",
      "Club.on_class: kit.wash -> club.py:Club.Kit.wash",
      "Club.own: kit.wash -> club.py:Club.Kit.wash",
      "Outfitter.replaced: kit.wash -> garage.py:Kit.wash",
      "Youth.inherited: kit.wash -> club.py:Club.Kit.wash",
      "through_class: Club.Kit().wash -> club.py:Club.Kit.wash",
      "through_instance: Club().Kit().wash -> club.py:Club.Kit.wash",
      "through_local: kit.wash -> club.py:Club.Kit.wash",
      "through_param: club.Kit().wash -> club.py:Club.Kit.wash",
    ]);
  });

  it("steps through a class nested in a nested class", () => {
    expect(links("academy.py", "shine", "order", "Badge")).toEqual([
      "Academy.deep: badge.shine -> academy.py:Academy.Kit.Badge.shine",
      "Academy.deep: self.Kit.Badge -> academy.py:Academy.Kit.Badge",
      "Academy.deep_class: badge.shine -> academy.py:Academy.Kit.Badge.shine",
      "Academy.deep_class: cls.Kit.Badge -> academy.py:Academy.Kit.Badge",
      "Academy.ordered: self.Kit.order -> academy.py:Academy.Kit.order",
      "deep_local: academy.Kit.Badge -> academy.py:Academy.Kit.Badge",
      "deep_local: badge.shine -> academy.py:Academy.Kit.Badge.shine",
      "deep_param: academy.Kit.Badge -> academy.py:Academy.Kit.Badge",
      "deep_param: badge.shine -> academy.py:Academy.Kit.Badge.shine",
    ]);
  });

  it("finds a nested class's base by the path written, never by its bare name", () => {
    expect(links("academy.py", "fold", "extra", "Kit")).toEqual([
      "Academy.helper.inner: self.Kit -> academy.py:Academy.Kit",
      "Juniors.use: kit.extra -> academy.py:Juniors.Kit.extra",
      "Juniors.use: kit.fold -> academy.py:Academy.Kit.fold",
      "Juniors.use: self.Kit -> academy.py:Juniors.Kit",
      "Juniors.wrap: scarf.fold -> academy.py:Academy.Kit.fold",
      "inherited: juniors.Kit -> academy.py:Juniors.Kit",
      "inherited: juniors.Kit().fold -> academy.py:Academy.Kit.fold",
      "off_class: Academy.Kit -> academy.py:Academy.Kit",
      "off_class: kit.fold -> academy.py:Academy.Kit.fold",
    ]);
  });

  it("links a nested class read off super() to the base's", () => {
    expect(links("reserves.py", "Kit", "Cap")).toEqual([
      "Reserves.bare: super().Kit -> academy.py:Academy.Kit",
      "Reserves.built: super().Cap -> academy.py:Academy.Cap.__init__",
      "Reserves.named: super(Reserves, self).Kit -> academy.py:Academy.Kit",
    ]);
  });

  it("never guesses a project method for a class read off an unknown value, nor takes its call for a query", async () => {
    expect(links("desk.py", "spin_fast")).toEqual([]);
    const desk = JSON.parse(await readFile(join(dir, "out", "desk.py.json"), "utf8")) as FileAnalysis;
    expect(desk.functions.find((f) => f.name === "pooled")?.calls.find((c) => c.name === "conn.spin_fast")?.kind).toBe("internal");
  });

  it("walks no package whose name a value holds: in its own package, in the file or in the function", () => {
    expect(links("league/values.py", "shuffle_teams", "pick", "Draw")).toEqual([
      "imported_here: cup.draw.shuffle_teams -> league/cup/draw.py:shuffle_teams",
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
