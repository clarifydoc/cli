/**
 * What a name means where Python nests classes: a bare `Kit` is never the one another class nests, `self.Kit` is what the
 * class or its nearest base holds under the name (a nested class, or whatever a class-body statement binds), a base or a
 * name written through an import is the import's. Every shape sits beside a namesake that must not link.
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
  "club.py": `class Kit:
    def wash(self): ...


class Club:
    class Kit:
        def wash(self): ...
        def fold(self): ...

    class Rim:
        def spin(self): ...

    def bare(self):
        Kit()


def bare():
    k = Kit()
    k.wash()
    k.fold()


def typed(k: Kit):
    k.wash()
`,
  "bound.py": `import away
from away import Home
from club import Club


class Pair(Club):
    Kit, Other = make()

    def go(self):
        self.Kit()


class Loop(Club):
    for Kit in rows:
        pass

    def go(self):
        self.Kit()


class Blank(Club):
    class Kit: ...

    def go(self):
        self.Kit()


class Alias(Club):
    Kit = Home.Kit

    def go(self):
        self.Kit().wash()


class Path(Club):
    Kit = away.Kit

    def go(self):
        self.Kit().wash()


class Heir(Path):
    def go(self):
        self.Kit().wash()


class Rows(Club):
    seats = [Kit for Kit in rows]

    def go(self):
        self.Kit().wash()


def through_class():
    Path.Kit()
    Heir.Kit()
    Pair.Kit()
`,
  "away.py": `class Kit:
    def wash(self): ...


class Home:
    class Kit:
        def wash(self): ...


class Base:
    def spin(self): ...
`,
  "named.py": `import club as c
from club import Club as Side, Kit as SpareKit

Kit = Side.Kit


class Junior(Side):
    if FAST:
        class Kit: ...

    def go(self):
        self.Kit()


class Senior(Side):
    Kit: type = SpareKit

    def go(self):
        self.Kit().wash()


def aliased():
    Kit().wash()


def through_module(k: "c.Club.Kit"):
    c.Kit()
    c.Club.Kit()
    k.wash()
`,
  "twins.py": `class Home:
    class Bag:
        def pack(self): ...

    def __init__(self):
        self.bag = self.Bag()

    def go(self):
        self.bag.pack()


class Away:
    class Bag:
        def pack(self): ...

    def __init__(self):
        self.bag = self.Bag()
        self.lent = Home.Bag()

    def go(self):
        self.bag.pack()

    def lend(self):
        self.lent.pack()


class Junior(Home):
    def go(self):
        self.bag.pack()


class Senior(Home):
    class Bag:
        def pack(self): ...

    def go(self):
        self.bag.pack()


class Stranger:
    def __init__(self):
        self.bag = self.Bag()

    def go(self):
        self.bag.pack()


def built():
    b = Home.Bag()
    b.pack()


def stated(b: Home.Bag):
    b.pack()
`,
  "bases.py": `import away
import library
from library import Badge


class Holder:
    class Badge:
        def shine(self): ...


class Base:
    def spin(self): ...


class Polished(Badge):
    def go(self):
        self.shine()


class Junior(away.Base):
    def go(self):
        self.spin()


class Senior(library.Base):
    def go(self):
        self.spin()
`,
  "boots.py": `class Boot:
    def lace(self): ...


class Shelf:
    class Boot:
        def lace(self): ...
`,
  "sandals.py": "class Sandal:\n    def lace(self): ...\n",
  "star.py": `from boots import *


class Studded(Boot):
    def go(self):
        self.lace()
`,
  "guarded.py": `try:
    from boots import Boot
except ImportError:
    from sandals import Sandal as Boot


class Studded(Boot):
    def go(self):
        self.lace()


def tie(boot: Boot):
    boot.lace()
`,
  "visit.py": "class Session:\n    def spin_fast(self): ...\n",
  "visits.py": `import library
import visit as v


def through_value(client):
    with client.Session() as visit:
        visit.spin_fast()


def through_library():
    with library.Session() as visit:
        visit.spin_fast()


def through_module():
    with v.Session() as visit:
        visit.spin_fast()
`,
  "rack.py": "class Rack:\n    def snap_shut(self): ...\n",
  "record.py": `from rack import Rack


def queried():
    rack = Rack.objects.create()
    rack.snap_shut()
`,
  "local.py": `from club import Club


def first():
    class Card(Club):
        class Rim:
            size: int

    Card.Rim()


def second():
    class Card(Club):
        def play(self): ...

    Card.Rim()
`,
  "cup/__init__.py": `from library import seat as library_seat
from . import seat
from .bay import bay
try:
    from . import draw
except ImportError:
    draw = None
if (lap := make()):
    pass
for pit in rows:
    pass


def own():
    seat.pick()
    draw.pick()
    lap.pick()
`,
  "cup/seat.py": "def pick(): ...\n",
  "cup/bay.py": "def pick(): ...\ndef bay(): ...\n",
  "cup/draw.py": "def pick(): ...\n",
  "cup/lap.py": "def pick(): ...\n",
  "cup/pit.py": "def pick(): ...\n",
  "cup/grid.py": "def pick(): ...\n",
  "cup/rank.py": "def pick(): ...\ndef rank(): ...\n",
  "app.py": `from cup import seat, bay, draw, lap, pit, grid
from cup import rank as ranking


def a(): seat.pick()
def b(): bay.pick()
def c(): draw.pick()
def d(): lap.pick()
def e(): pit.pick()
def f(): grid.pick()
def g(): ranking.rank()
def h(): ranking.pick()
`,
  "held.py": `class Match:
    def kickoff(self): ...

    @property
    def runner(self):
        return pick_runner()


class Garage:
    def kickoff(self): ...


class Final(Match):
    def own(self):
        run = getattr(self, "kickoff", None)
        run()


def fallback(): ...


def named(match: Match):
    run = getattr(match, "kickoff", fallback)
    run()


def read(match: Match):
    run = match.kickoff
    run()


def untyped(match):
    run = getattr(match, "kickoff", None)
    run()


def computed(match: Match, name):
    run = getattr(match, name, None)
    run()


def rebound(match: Match):
    match = other()
    run = match.kickoff
    run()


def of_property(match: Match):
    run = match.runner
    run()
`,
  "stand/box/__init__.py": "",
  "stand/box/seat.py": "def pick(): ...\n",
  "stand/__init__.py": "",
  "team/__init__.py": `try:
    from stand import box
except ImportError:
    box = None


def reserve():
    box.seat.pick()
`,
  "strap.py": `class Strap:
    def pull(self): ...
`,
  "headers.py": `from library import Strap


class Bag:
    class Strap:
        def pull(self): ...
        def turn(self) -> "Bag.Strap": ...

    first: Strap
    rows: list[Strap]
    last = Strap()

    def __init__(self, own: Strap):
        self.own = own
        self.other = Strap()

    def cut(self) -> Strap: ...

    def go(self, straps: list[Strap]):
        for s in straps:
            s.pull()
        for r in self.rows:
            r.pull()
        self.first.pull()
        self.last.pull()
        self.own.pull()
        self.other.pull()
        self.cut().pull()

    def inside(self):
        def bare(b: Strap):
            b.pull()


def outside(o: Strap):
    o.pull()
`,
  "beside.py": `from strap import *


class Lace:
    def tie(self): ...


class Shoe:
    class Lace:
        def tie(self): ...

    class Strap:
        def pull(self): ...

    def go(self, lace: Lace, strap: Strap):
        lace.tie()
        strap.pull()

    def cut(self) -> Lace: ...


class Glove:
    def early(self, later: Lace):
        later.tie()

    class Lace:
        def tie(self): ...

    def late(self, lace: Lace):
        lace.tie()


def of_shoe(shoe: Shoe, lace: Lace):
    shoe.cut().tie()
    lace.tie()


def of_star(strap: Strap):
    strap.pull()


class Fitting:
    def try_on(self):
        class Buckle(Lace):
            def clip(self): ...

        Buckle().tie()
`,
  "families.py": `import away
import library


class Base:
    def spin(self): ...
    def stop(self): ...


class Own(Base):
    def go(self):
        self.spin()


class Away(away.Base):
    def go(self):
        self.spin()
        self.stop()


class Foreign(library.Base):
    def go(self):
        self.spin()
`,
  "pit.py": "from visit import Session\n",
  "pits.py": `import pit
import visit
from library import things


class Runner:
    def __init__(self):
        self.visit = visit

    def go(self):
        with self.visit.Session() as v:
            v.spin_fast()


def handed_on():
    with pit.Session() as v:
        v.spin_fast()


def stated(runner: Runner):
    with runner.visit.Session() as v:
        v.spin_fast()


def of_library():
    with things.Session() as v:
        v.spin_fast()


def made_by_library():
    client = things.make()
    with client.Session() as v:
        v.spin_fast()
`,
  "narrowed.py": `from held import Garage, Match


class CupMatch(Match):
    def kickoff(self): ...


def asked(match: Match):
    if isinstance(match, CupMatch):
        run = match.kickoff
        run()


def sent_back(match: Match):
    if not isinstance(match, CupMatch):
        return
    run = getattr(match, "kickoff", None)
    run()


def matched(match: Match):
    match match:
        case CupMatch():
            run = match.kickoff
            run()


def captured(match: Match, other):
    match other:
        case Garage() as match:
            run = match.kickoff
            run()


def another(match: Match, other):
    if isinstance(other, CupMatch):
        run = match.kickoff
        run()
`,
  "draws.py": `from typing import Optional
from held import Garage, Match


async def drawn() -> tuple[Match, tuple[Garage, Match]]: ...
def every() -> tuple[Match, ...]: ...
def perhaps() -> Optional[tuple[Match, Garage]]: ...
def either() -> tuple[Match, Garage] | tuple[Garage, Match]: ...


async def awaited():
    a, (b, c) = await drawn()
    a.kickoff()
    b.kickoff()
    c.kickoff()


def variadic():
    d, *e = every()
    d.kickoff()
    e.kickoff()


def optional():
    f, g = perhaps()
    f.kickoff()
    g.kickoff()


def of_two():
    h, i = either()
    h.kickoff()
`,
};

describe("Python nested classes and the names around them", () => {
  let dir: string;
  let summary: ProjectAnalysis;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "clarifydoc-py-nested-"));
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

  /** `caller: call -> file:symbol@line` of the links out of `file`. */
  const links = (file: string): string[] => summary.symbolLinks
    .filter((l) => l.sourceFile === file && l.relation !== "reference")
    .map((l) => `${l.sourceSymbol}: ${l.callName} -> ${l.targetFile}:${l.targetSymbol}`)
    .sort();

  it("reads a bare name as the file's own class, never the one another class nests (real-repo FP)", () => {
    expect(links("club.py")).toEqual([
      "Club.bare: Kit -> club.py:Kit",
      "bare: Kit -> club.py:Kit",
      "bare: k.wash -> club.py:Kit.wash",
      "typed: k.wash -> club.py:Kit.wash",
    ]);
  });

  it("reads self.Kit as what the class body binds last under the name, else the nearest base's", () => {
    expect(links("bound.py")).toEqual([
      "Alias.go: self.Kit -> away.py:Home.Kit",
      "Alias.go: self.Kit().wash -> away.py:Home.Kit.wash",
      "Heir.go: self.Kit -> away.py:Kit",
      "Heir.go: self.Kit().wash -> away.py:Kit.wash",
      "Path.go: self.Kit -> away.py:Kit",
      "Path.go: self.Kit().wash -> away.py:Kit.wash",
      "Rows.go: self.Kit -> club.py:Club.Kit",
      "Rows.go: self.Kit().wash -> club.py:Club.Kit.wash",
      "through_class: Heir.Kit -> away.py:Kit",
      "through_class: Path.Kit -> away.py:Kit",
    ]);
  });

  it("follows a module alias and the name a module was imported under to the nested class", () => {
    expect(links("named.py")).toEqual([
      "Senior.go: self.Kit -> club.py:Kit",
      "Senior.go: self.Kit().wash -> club.py:Kit.wash",
      "aliased: Kit -> club.py:Club.Kit",
      "aliased: Kit().wash -> club.py:Club.Kit.wash",
      "through_module: c.Club.Kit -> club.py:Club.Kit",
      "through_module: c.Kit -> club.py:Kit",
      "through_module: k.wash -> club.py:Club.Kit.wash",
    ]);
  });

  it("types a member made from self.Bag by the class that has the member, and tells two nested namesakes apart", () => {
    expect(links("twins.py")).toEqual([
      "Away.__init__: Home.Bag -> twins.py:Home.Bag",
      "Away.__init__: self.Bag -> twins.py:Away.Bag",
      "Away.go: self.bag.pack -> twins.py:Away.Bag.pack",
      "Away.lend: self.lent.pack -> twins.py:Home.Bag.pack",
      "Home.__init__: self.Bag -> twins.py:Home.Bag",
      "Home.go: self.bag.pack -> twins.py:Home.Bag.pack",
      "Junior.go: self.bag.pack -> twins.py:Home.Bag.pack",
      "Senior.go: self.bag.pack -> twins.py:Senior.Bag.pack",
      "built: Home.Bag -> twins.py:Home.Bag",
      "built: b.pack -> twins.py:Home.Bag.pack",
      "stated: b.pack -> twins.py:Home.Bag.pack",
    ]);
  });

  it("extends the class the import or the qualifier names, never the file's namesake (real-repo FP)", () => {
    expect(links("bases.py")).toEqual(["Junior.go: self.spin -> away.py:Base.spin"]);
    expect(links("star.py")).toEqual(["Studded.go: self.lace -> boots.py:Boot.lace"]);
    expect(links("guarded.py")).toEqual(["Studded.go: self.lace -> boots.py:Boot.lace", "tie: boot.lace -> boots.py:Boot.lace"]);
  });

  it("guesses no project class for a with item a value or a library constructs, and keeps the other guesses", () => {
    expect(links("visits.py").filter((l) => l.includes("spin_fast"))).toEqual(["through_module: visit.spin_fast -> visit.py:Session.spin_fast"]);
    expect(links("record.py")).toEqual(["queried: rack.snap_shut -> rack.py:Rack.snap_shut"]);
  });

  it("keeps the guess for a with item whose maker it cannot place: a module that hands the class on, a typed value", () => {
    expect(links("pits.py").filter((l) => l.includes("spin_fast"))).toEqual([
      "Runner.go: v.spin_fast -> visit.py:Session.spin_fast",
      "handed_on: v.spin_fast -> visit.py:Session.spin_fast",
      "stated: v.spin_fast -> visit.py:Session.spin_fast",
    ]);
  });

  it("reads a bare name in a header or a class body as the class nested there, and in a function as the module's", () => {
    expect(links("headers.py").filter((l) => l.includes("pull"))).toEqual([
      "Bag.go: r.pull -> headers.py:Bag.Strap.pull",
      "Bag.go: s.pull -> headers.py:Bag.Strap.pull",
      "Bag.go: self.cut().pull -> headers.py:Bag.Strap.pull",
      "Bag.go: self.first.pull -> headers.py:Bag.Strap.pull",
      "Bag.go: self.last.pull -> headers.py:Bag.Strap.pull",
      "Bag.go: self.own.pull -> headers.py:Bag.Strap.pull",
    ]);
    expect(links("beside.py")).toEqual([
      "Fitting.try_on: Buckle -> beside.py:Fitting.try_on.Buckle",
      "Fitting.try_on: Buckle().tie -> beside.py:Lace.tie",
      "Glove.early: later.tie -> beside.py:Lace.tie",
      "Glove.late: lace.tie -> beside.py:Glove.Lace.tie",
      "Shoe.go: lace.tie -> beside.py:Shoe.Lace.tie",
      "Shoe.go: strap.pull -> beside.py:Shoe.Strap.pull",
      "of_shoe: lace.tie -> beside.py:Lace.tie",
      "of_shoe: shoe.cut -> beside.py:Shoe.cut",
      "of_shoe: shoe.cut().tie -> beside.py:Shoe.Lace.tie",
      "of_star: strap.pull -> strap.py:Strap.pull",
    ]);
  });

  it("judges each class by its own base: one that extends the file's does not lend it to one that extends an import's", () => {
    expect(links("families.py")).toEqual(["Away.go: self.spin -> away.py:Base.spin", "Own.go: self.spin -> families.py:Base.spin"]);
  });

  it("states a nested class it does not report as a name of its owner, and reads no class another function holds", () => {
    expect(links("local.py")).toEqual(["second: Card.Rim -> club.py:Club.Rim"]);
  });

  it("reads a name imported from a package as its module only where the package binds nothing else under it", () => {
    expect(links("cup/__init__.py")).toEqual(["own: draw.pick -> cup/draw.py:pick", "own: seat.pick -> cup/seat.py:pick"]);
    // The block's `box = None` is what the import falls back to.
    expect(links("team/__init__.py")).toEqual(["reserve: box.seat.pick -> stand/box/seat.py:pick"]);
    expect(links("app.py")).toEqual([
      "a: seat.pick -> cup/seat.py:pick",
      "c: draw.pick -> cup/draw.py:pick",
      "f: grid.pick -> cup/grid.py:pick",
      "g: ranking.rank -> cup/rank.py:rank",
      "h: ranking.pick -> cup/rank.py:pick",
    ]);
  });

  it("runs the member a name took from a typed value or getattr, and its default", () => {
    expect(links("held.py")).toEqual([
      "Final.own: run -> held.py:Match.kickoff",
      "named: fallback -> held.py:fallback",
      "named: run -> held.py:Match.kickoff",
      "named: run -> held.py:fallback",
      "read: run -> held.py:Match.kickoff",
    ]);
  });

  it("runs no member of the written type where the body asks a value for its class", () => {
    expect(links("narrowed.py").filter((l) => l.includes("run"))).toEqual(["another: run -> held.py:Match.kickoff"]);
  });

  it("types what an awaited, a variadic and an optional tuple unpack to, and nothing of a starred name or a union", () => {
    expect(links("draws.py").filter((l) => l.includes("kickoff"))).toEqual([
      "awaited: a.kickoff -> held.py:Match.kickoff",
      "awaited: b.kickoff -> held.py:Garage.kickoff",
      "awaited: c.kickoff -> held.py:Match.kickoff",
      "optional: f.kickoff -> held.py:Match.kickoff",
      "optional: g.kickoff -> held.py:Garage.kickoff",
      "variadic: d.kickoff -> held.py:Match.kickoff",
    ]);
  });
});
