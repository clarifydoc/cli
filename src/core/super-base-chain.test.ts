/**
 * `super` walks the base chain without binding what the call does not mean: an overloaded base keeps the overload picker's
 * say, `super(Named, self)` starts at the bases of the class it names, a base written fully qualified is no project class of
 * the same last name, and a class beside its extension is one type, not twin nested classes.
 */
import { describe, it, expect } from "vitest";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { analyzeFile } from "./file-analyzer.js";
import { buildSymbolLinks } from "./symbol-linker.js";
import { dedupSymbolLinks } from "./symbol-dedup.js";
import type { FileAnalysis } from "../types/analysis.js";

async function analyze(language: string, rel: string, src: string): Promise<FileAnalysis> {
  const root = await mkdtemp(join(tmpdir(), "super-chain-"));
  const out = await mkdtemp(join(tmpdir(), "super-chain-out-"));
  await mkdir(dirname(join(root, rel)), { recursive: true });
  await writeFile(join(root, rel), src);
  const result = await analyzeFile({
    file: { absolutePath: join(root, rel), relativePath: rel, language: language as never },
    frameworkIds: [], projectId: "root", outputOpts: { outputDir: out, pretty: false }, verbose: false, projectRoot: root, tsconfigAliases: new Map(),
  } as never);
  return result!.analysis;
}

const show = (a: FileAnalysis[], callName: string): string[] =>
  buildSymbolLinks(a).filter((l) => l.callName === callName).map((l) => `${l.sourceSymbol} -> ${l.targetFile}:${l.targetSymbol}@${l.targetLine}`);

describe("super into a base that overloads the name", () => {
  it("a Swift super.init is left to the overload picker, not the last declared of the base", async () => {
    const a = await analyze("swift", "Kit.swift", `import UIKit
class Cell: UIView {
    override init(frame: CGRect) { super.init(frame: frame) }
    required init?(coder: NSCoder) { super.init(coder: coder) }
}
extension Cell {
    func paint() {}
}
class Tile: Cell {
    override init(frame: CGRect) { super.init(frame: frame) }
}
class Banner: UIView {
    func apply(_ a: Int) {}
}
class Sign: Banner {
    func render() { super.apply(1) }
}
`);
    const links = show([a], "super.init").filter((l) => l.startsWith("Tile."));
    expect(links).toHaveLength(1);
    expect(links[0]).toMatch(/Cell\.init.*@3$/);
    // the base declaring one method of the name is still reached directly
    expect(show([a], "super.apply")).toEqual(["Sign.render -> Kit.swift:Banner.apply@13"]);
  });
});

describe("super into an overload the base declares after another", () => {
  it("Swift labels and arity pick the overload wherever it is declared, and none that excludes the call", async () => {
    const a = await analyze("swift", "Kit.swift", `class Base {
    init(coder: Int) {}
    init(frame: Int) {}
    func apply(_ a: Int) {}
    func apply(_ a: Int, _ b: Int) {}
}
class Sub: Base {
    override init(frame: Int) { super.init(frame: frame) }
    func go() { super.apply(1, 2) }
    func solo() { super.apply(3) }
}
class Odd: Base {
    init(configuration: Int) { super.init(configuration: configuration) }
}
`);
    expect(show([a], "super.init").filter((l) => l.startsWith("Sub."))).toEqual(["Sub.init -> Kit.swift:Base.init@3"]);
    expect(show([a], "super.apply")).toEqual(["Sub.go -> Kit.swift:Base.apply@5", "Sub.solo -> Kit.swift:Base.apply@4"]);
    // no overload carries the label: the call is a library's, never the base's first init
    expect(show([a], "super.init").filter((l) => l.startsWith("Odd."))).toEqual([]);
  });

  it("a Java super call reaches the overload its arguments fit when that one is declared second", async () => {
    const a = await analyze("java", "Base.java", `class Base {
  void put(int a) {}
  void put(String a, int b) {}
}
class Sub extends Base {
  void run() { super.put("x", 2); }
}
`);
    expect(show([a], "super.put")).toEqual(["Sub.run -> Base.java:Base.put@3"]);
  });
});

describe("Python two-argument super", () => {
  it("a class the call names and nothing declares starts no walk", async () => {
    const a = await analyze("python", "league.py", `class Table:
    def rank(self):
        return 1


class Cup(Table):
    def rank(self):
        return super(Unknown, self).rank()
`);
    expect(show([a], "super(Unknown, self).rank")).toEqual([]);
  });

  it("super(Named, self) starts the walk at the bases of Named", async () => {
    const a = await analyze("python", "league.py", `class Table:
    def rank(self):
        return 1


class Season(Table):
    def rank(self):
        return 2


class Cup(Season):
    def rank(self):
        return super(Season, self).rank()
`);
    expect(show([a], "super(Season, self).rank")).toEqual(["Cup.rank -> league.py:Table.rank@2"]);
  });

  it("super(Named, self) in a module-level function names its own start, with no class holding the call", async () => {
    const a = await analyze("python", "club.py", `class Base:
    def save(self):
        return 1


class Club(Base):
    def save(self):
        return 2


def club_save(self):
    return super(Club, self).save()
`);
    expect(show([a], "super(Club, self).save")).toEqual(["club_save -> club.py:Base.save@2"]);
  });
});

describe("Java base written fully qualified", () => {
  it("a library type of a project class's name is not that class", async () => {
    const user = await analyze("java", "src/main/java/com/example/league/domain/Player.java", `package com.example.league.domain;
public class Player {
    public boolean equals(Object o) { return true; }
}
`);
    const sub = await analyze("java", "src/main/java/com/example/league/security/Squad.java", `package com.example.league.security;
import com.example.league.domain.Player;
public class Squad extends org.example.lib.Player {
    public boolean equals(Object o) { return super.equals(o); }
    Player own;
}
`);
    expect(show([user, sub], "super.equals")).toEqual([]);
    const plain = await analyze("java", "src/main/java/com/example/league/security/Bench.java", `package com.example.league.security;
import com.example.league.domain.Player;
public class Bench extends com.example.league.domain.Player {
    public boolean equals(Object o) { return super.equals(o); }
}
`);
    expect(show([user, plain], "super.equals")).toHaveLength(1);
  });
});

describe("a class beside its extension", () => {
  it("each overloaded caller of a member the type and its extension both declare keeps its own link", async () => {
    const a = await analyze("swift", "Club.swift", `class Club {
    func tick() {}
    func play(_ a: Int) { tick() }
    func play(_ a: String) { tick() }
}
extension Club {
    func tick(_ n: Int) {}
}
`);
    expect(dedupSymbolLinks(buildSymbolLinks([a])).filter((l) => l.callName === "tick").map((l) => `${l.sourceLine} -> ${l.targetLine}`)).toEqual(["3 -> 2", "4 -> 2"]);
  });

  it("overloaded callers holding a local type of one name keep one link, as one caller", async () => {
    const a = await analyze("cpp", "frame.hpp", `class Frame {
 public:
  int finish() {
    struct Ticket {
      bool ready() { return false; }
    };
    ready();
    return 0;
  }

  int transform(int a) {
    struct Ticket {
      bool ready() { return true; }
    };
    ready();
    return 1;
  }

  int transform(char a) {
    struct Ticket {
      bool ready() { return true; }
    };
    ready();
    return 2;
  }
};
`);
    const links = dedupSymbolLinks(buildSymbolLinks([a])).filter((l) => l.callName === "ready" && l.sourceSymbol === "Frame.transform");
    expect(links).toHaveLength(1);
  });

  it("the overloads of a C++ class defined out of line each keep their call of its member", async () => {
    const a = await analyze("cpp", "club.cc", `class Club {
 public:
  void tick();
  void play(int a);
  void play(const char* a);
};
void Club::tick() {}
void Club::play(int a) { tick(); }
void Club::play(const char* a) { tick(); }
`);
    expect(dedupSymbolLinks(buildSymbolLinks([a])).filter((l) => l.callName === "tick").map((l) => l.sourceLine)).toEqual([8, 9]);
  });
});

describe("a function-local class named like its own base", () => {
  // A class name binds only after its body: `class Club(Club)` extends an earlier `Club`, never itself.
  it("starts the walk at the top-level namesake, not at itself", async () => {
    const a = await analyze("python", "club.py", `class Club:
    def kick(self):
        return 1


def home():
    class Club(Club):
        def kick(self):
            return super().kick()
    return Club()


def away():
    class Club:
        def train(self):
            return 3
    return Club()
`);
    expect(show([a], "super().kick")).toEqual(["Club.kick -> club.py:Club.kick@2"]);
  });

  it("has no base in the file where no earlier namesake stands", async () => {
    const a = await analyze("python", "club.py", `def home():
    class Club(Club):
        def kick(self):
            return super().kick()
    return Club()


def away():
    class Club:
        def kick(self):
            return 3
    return Club()
`);
    expect(show([a], "super().kick")).toEqual([]);
  });

  it("takes the module-level class that rebinds an imported name, not the import", async () => {
    const league = await analyze("python", "league.py", `class Club:
    def kick(self):
        return 0
`);
    const test = await analyze("python", "test_club.py", `from league import Club


class Club(Club):
    def kick(self):
        return 1


def test_override():
    class Club(Club):
        def kick(self):
            return super().kick() + 1
    assert Club().kick() == 2
`);
    expect(show([league, test], "super().kick")).toEqual(["Club.kick -> test_club.py:Club.kick@5"]);
  });

  it("walks into the imported base where the file declares no earlier namesake", async () => {
    const league = await analyze("python", "league.py", `class Club:
    def kick(self):
        return 0
`);
    const test = await analyze("python", "test_club.py", `from league import Club


def test_extra_goal():
    class Club(Club):
        def kick(self):
            return super().kick() + 1
    assert Club().kick() == 1


def test_own_goal():
    class Club(Club):
        def kick(self):
            return super().kick() - 1
    assert Club().kick() == -1
`);
    expect(show([league, test], "super().kick")).toEqual(["Club.kick -> league.py:Club.kick@2", "Club.kick -> league.py:Club.kick@2"]);
  });
});

describe("a function-local class whose base is written through a qualifier", () => {
  // `league.Club` names the module's class: never the file's own namesake, nor one a function of the file declares.
  const leaguePy = `class Club:
    def kick(self):
        return 0


class Ground:
    def kick(self):
        return 0
`;
  const leagueJs = `export class Club {
  kick() { return 0; }
}

export class Ground {
  kick() { return 0; }
}
`;

  it("Python: walks into the module's class, not the file's top-level namesake", async () => {
    const league = await analyze("python", "league.py", leaguePy);
    const club = await analyze("python", "club.py", `import league


class Club:
    def kick(self):
        return 1


def home():
    class Club(league.Club):
        def kick(self):
            return super().kick()
    return Club()


def away():
    class Club:
        def kick(self):
            return 2
    return Club()
`);
    expect(show([league, club], "super().kick")).toEqual(["Club.kick -> league.py:Club.kick@2"]);
  });

  it("JavaScript: walks into the namespace import's class, not the file's exported namesake", async () => {
    const league = await analyze("javascript", "league.js", leagueJs);
    const club = await analyze("javascript", "club.js", `import * as league from './league';

export class Club {
  kick() { return 1; }
}

export function home() {
  class Club extends league.Club {
    kick() { return super.kick(); }
  }
  return new Club();
}
`);
    expect(show([league, club], "super.kick")).toEqual(["Club.kick -> league.js:Club.kick@2"]);
  });

  it("TypeScript: a base named like classes other functions declare is still the module's", async () => {
    const league = await analyze("typescript", "league.ts", leagueJs);
    const club = await analyze("typescript", "club.ts", `import * as league from './league';

export function home() {
  class Club extends league.Ground {
    play() { return super.kick(); }
  }
  return new Club();
}

export function away() {
  class Ground {
    kick() { return 2; }
  }
  return new Ground();
}

export function cup() {
  class Ground {
    kick() { return 3; }
  }
  return new Ground();
}
`);
    expect(show([league, club], "super.kick")).toEqual(["Club.play -> league.ts:Ground.kick@6"]);
  });

  it("JavaScript: a base written through a module is not the function's own namesake", async () => {
    const league = await analyze("javascript", "league.js", leagueJs);
    const club = await analyze("javascript", "club.js", `import * as league from './league';

export function home() {
  class Ground {
    kick() { return 4; }
  }
  class Club extends league.Ground {
    play() { return super.kick(); }
  }
  return new Club();
}

export function away() {
  class Ground {
    kick() { return 2; }
  }
  return new Ground();
}
`);
    expect(show([league, club], "super.kick")).toEqual(["Club.play -> league.js:Ground.kick@6"]);
  });

  it("Python: a base written through a class of the file is the namesake that class holds", async () => {
    const club = await analyze("python", "club.py", `class Outer:
    class Club:
        def kick(self):
            return 9


class Club:
    def kick(self):
        return 1


def home():
    class Club(Outer.Club):
        def kick(self):
            return super().kick()
    return Club()


def away():
    class Club:
        def kick(self):
            return 2
    return Club()
`);
    expect(show([club], "super().kick")).toEqual(["Club.kick -> club.py:Club.kick@3"]);
  });

  // The module declares the name at its top level and again inside a function: `league.Club` is the top-level one.
  const leagueTwinsPy = `class Club:
    def kick(self):
        return 0


def cup():
    class Club:
        def kick(self):
            return 9
    return Club()
`;

  it("Python: a module declaring the name twice gives its top-level class, not a function's own", async () => {
    const league = await analyze("python", "league.py", leagueTwinsPy);
    const club = await analyze("python", "club.py", `import league


class Club:
    def kick(self):
        return 1


def home():
    class Club(league.Club):
        def kick(self):
            return super().kick()
    return Club()
`);
    expect(show([league, club], "super().kick")).toEqual(["Club.kick -> league.py:Club.kick@2"]);
  });

  it("Python: the same where every namesake of the file is a function's own", async () => {
    const league = await analyze("python", "league.py", leagueTwinsPy);
    const club = await analyze("python", "club.py", `import league


def home():
    class Club(league.Club):
        def kick(self):
            return super().kick()
    return Club()


def away():
    class Club:
        def kick(self):
            return 2
    return Club()
`);
    expect(show([league, club], "super().kick")).toEqual(["Club.kick -> league.py:Club.kick@2"]);
  });

  it("JavaScript: a module declaring the name twice gives its exported class, not a function's own", async () => {
    const league = await analyze("javascript", "league.js", `export class Club {
  kick() { return 0; }
}

export function cup() {
  class Club {
    kick() { return 9; }
  }
  return new Club();
}
`);
    const club = await analyze("javascript", "club.js", `import * as league from './league';

export class Club {
  kick() { return 1; }
}

export function home() {
  class Club extends league.Club {
    kick() { return super.kick(); }
  }
  return new Club();
}
`);
    expect(show([league, club], "super.kick")).toEqual(["Club.kick -> league.js:Club.kick@2"]);
  });

  it("Python: a qualifier rooted at a module is not the file's class of the inner name", async () => {
    const league = await analyze("python", "league.py", `class Outer:
    class Club:
        def kick(self):
            return 0
`);
    const club = await analyze("python", "club.py", `import league


class Outer:
    class Club:
        def kick(self):
            return 1


def home():
    class Club(league.Outer.Club):
        def kick(self):
            return super().kick()
    return Club()
`);
    expect(show([league, club], "super().kick").filter((l) => l.includes("club.py:"))).toEqual([]);
  });

  it("Python: a qualifier a named import binds to a package is no project class", async () => {
    const pitch = await analyze("python", "pitch.py", `class Form:
    def kick(self):
        return 0
`);
    const club = await analyze("python", "club.py", `from turf import forms


def home():
    class Form:
        def kick(self):
            return 1

    class Club(forms.Form):
        def play(self):
            return super().kick()
    return Club()


def away():
    class Form:
        def kick(self):
            return 2
    return Form()
`);
    expect(show([pitch, club], "super().kick")).toEqual([]);
  });
});

describe("super where no base of the project declares the name", () => {
  it("is no call to the method it stands in, whatever base the file declares beside the class", async () => {
    const a = await analyze("python", "garage.py", `from pitkit import Workshop

class Garage(Workshop):
    def wash(self):
        pass

class Paddock(Garage):
    def open(self):
        super().open()
        super().wash()
`);
    expect(show([a], "super().open")).toEqual([]);
    expect(show([a], "super().wash")).toEqual(["Paddock.open -> garage.py:Garage.wash@4"]);
  });
});
