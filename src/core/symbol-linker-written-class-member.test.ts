/**
 * A call that writes a class of another file (`Warmup.plan()`, `kits.Warmup.plan()`): its member is the one that class
 * declares or inherits, never the one a sibling class of the file declares (real-repo FP).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { scanFiles, type Scan } from "./scan-testkit.js";

const PYTHON = {
  "py/base.py": `class Training:
    @classmethod
    def plan(cls, name):
        return name
`,
  "py/kits.py": `from base import Training


class KitTraining(Training):
    @classmethod
    def plan(cls, name):
        return name

    @classmethod
    def draw(cls, name):
        return name


class Warmup(Training):
    pass


class Stranger:
    pass


class Outsider(SomewhereElse):
    pass


class Local:
    @classmethod
    def tally(cls, name):
        return name


class LocalChild(Local):
    pass


class Nearer(KitTraining):
    @classmethod
    def draw(cls, name):
        return name


class Nearest(Nearer):
    pass


class Drills(Training):
    pass


class Friendly(Drills, KitTraining):
    pass


class Borrowed(Training):
    draw = KitTraining.draw


class Patched(Training):
    pass


Patched.draw = KitTraining.draw


class Registry(type):
    def find(cls, name):
        return name


class Listed(metaclass=Registry):
    pass


class Rebound:
    pass


Rebound = chosen(KitTraining)


class Outer:
    class Kit:
        def size(self):
            return 1

    Kit = chosen(KitTraining)


def side():
    class Made:
        @classmethod
        def field(cls, name):
            return name
    return Made


class OnSide(side()):
    pass
`,
  "py/main.py": `import kits
from kits import Warmup, Stranger, Outsider, LocalChild, Nearest, Friendly, Borrowed, Patched, Listed, Rebound, Outer, OnSide
from kits import Warmup as Drill


${[
    ["named", "Warmup.plan"], ["on_module", "kits.Warmup.plan"], ["renamed", "Drill.plan"], ["lacking", "Warmup.draw"],
    ["stranger", "Stranger.plan"], ["stranger_on_module", "kits.Stranger.plan"], ["outsider", "Outsider.plan"],
    ["local", "LocalChild.tally"], ["local_on_module", "kits.LocalChild.tally"], ["nearest", "Nearest.draw"],
    ["diamond", "Friendly.plan"], ["borrowed", "Borrowed.draw"], ["patched", "Patched.draw"], ["listed", "Listed.find"],
    ["built", "kits.Warmup().plan"], ["rebound", "Rebound.draw"], ["attribute", "Outer.Kit.draw"], ["on_side", "OnSide.field"],
  ].map(([fn, call]) => `def ${fn}():\n    ${call}("a")\n`).join("\n\n")}
def shadowed(kits):
    kits.Warmup.plan("a")
`,
};

/** Members a class gets from a statement, a decorator or a base that is a value; `Bare` beside each gets none. */
const GIVEN = {
  "given/plans.py": `from given.away import Short


class KitTraining:
    @classmethod
    def draw(cls, name):
        return name

    @classmethod
    def paint(cls, name):
        return name


class Bare:
    pass


class SetByName:
    pass


setattr(SetByName, "draw", KitTraining.draw)


class SetInLoop:
    pass


for each in (SetInLoop,):
    each.draw = KitTraining.draw


class InTuple:
    draw, paint = KitTraining.draw, KitTraining.paint


class InBlock:
    if True:
        draw = KitTraining.draw


class Chosen:
    pass


if fast():
    Chosen = KitTraining


class Late:
    pass


def swap():
    global Late
    Late = KitTraining


def with_draw(cls):
    cls.draw = KitTraining.draw
    return cls


@with_draw
class Decorated:
    pass


class Handed:
    pass


with_draw(Handed)


class Mixed:
    pass


away.mix(Mixed, [KitTraining])


class Registry(type):
    def find(cls, name):
        return name


@six.add_metaclass(Registry)
class Listed:
    pass


class OldListed:
    __metaclass__ = Registry


@dataclass
class Plain:
    pass


class FarBase(Short):
    pass


class FarOther(Other):
    pass


class BySecond(Bare, SetByName):
    pass


library.register(Bare)
`,
  "given/away.py": `from given.plans import KitTraining


class Pitch:
    pass


Short = KitTraining
Other = Pitch


def mark(cls):
    return cls


class Bare:
    pass


mark(Bare)
`,
  "given/main.py": `import given.plans
from given.plans import Mixed, Bare, SetByName, SetInLoop, InTuple, InBlock, Chosen, Late, Decorated, Handed, Listed, OldListed, Plain, FarBase, FarOther, BySecond


${["Mixed", "Bare", "SetByName", "SetInLoop", "InTuple", "InBlock", "Chosen", "Late", "Decorated", "Handed", "Plain", "FarBase", "FarOther", "BySecond"]
    .map((c) => `def on_${c}():\n    ${c}.draw("a")\n`).join("\n\n")}

def other_name():
    SetByName.paint("a")


def on_Listed():
    Listed.find("a")


def on_OldListed():
    OldListed.find("a")
`,
  "given/sheets.js": `import { Training } from "./training.js";
export class Sheet extends Training { static shut(n) { return n; } static move(n) { return n; } static plan(n) { return n; } }
export class Bare {}
export class Assigned {}
Assigned.shut = Sheet.shut;
export class ByIndex {}
ByIndex["shut"] = Sheet.shut;
export class Merged {}
Object.assign(Merged, { shut: Sheet.shut });
export class Under {}
Object.setPrototypeOf(Under, Sheet);
export class InStatic { static { this.shut = Sheet.shut; } }
class Panel { constructor() { this.shut = Sheet.shut; } }
export default new Panel();
function withShut(cls) { cls.shut = Sheet.shut; return cls; }
export class Handed {}
withShut(Handed);
export class Mixed {}
applyMixins(Mixed, [Sheet]);
class Warmup extends Training {}
class Inner extends Training { static plan(n) { return n; } }
export { Inner as Warmup, Warmup as Inner };
`,
  "given/training.js": `export class Training { static plan(n) { return n; } }\n`,
  "given/shoes.js": `export class Kit { save(n) { return n; } }
export class Shoe { kit = new Kit(); }
export default new Shoe();
`,
  "given/cards.ts": `export class Sheet { static shut(n: string) { return n; } }
function withShut(cls: any) { cls.shut = Sheet.shut; return cls; }
@withShut
export class Decorated {}
@Component({ parts: [Sheet] })
export class Drawn {}
export class Cast {}
(Cast as any).shut = Sheet.shut;
export class Spaced {}
export namespace Spaced { export const shut = Sheet.shut; }
`,
  "given/main.js": `import * as sheets from "./sheets.js";
import panel, { Bare, Assigned, ByIndex, Merged, Under, InStatic, Handed, Mixed, Warmup, Warmup as Drill } from "./sheets.js";
import shoe from "./shoes.js";
import { Decorated, Drawn, Cast, Spaced } from "./cards";
${["Bare", "Assigned", "ByIndex", "Merged", "Under", "InStatic", "Handed", "Mixed", "Decorated", "Drawn", "Cast", "Spaced"].map((c) => `export function on${c}() { ${c}.shut("a"); }`).join("\n")}
export function onAssignedMove() { Assigned.move("a"); }
export function onModule() { sheets.Assigned.shut("a"); }
export function onPanel() { panel.shut("a"); }
export function onShoe() { shoe.save("a"); }
export function exported() { Warmup.plan("a"); }
export function exportedOnModule() { sheets.Warmup.plan("a"); }
export function exportedRenamed() { Drill.plan("a"); }
`,
  "given/Plans.scala": `package derby.plans

object KitTraining {
  def draw(n: String): String = n
  def paint(n: String): String = n
}

object Valued {
  val draw = KitTraining.draw _
}

object Paired {
  val (draw, paint) = (KitTraining.draw _, KitTraining.paint _)
}

object Exported {
  export KitTraining.*
}

object Bare {
  val size = 1
}
`,
  "given/Main.scala": `package derby.game
import derby.plans.{Valued, Paired, Exported, Bare}
class Main {
  def valued() = Valued.draw("a")
  def paired() = Paired.draw("a")
  def exported() = Exported.draw("a")
  def bare() = Bare.draw("a")
}
`,
  "given/plans.zig": `pub const KitTraining = struct {
    pub fn draw(n: u8) u8 {
        return n;
    }
};

pub const Used = struct {
    pub usingnamespace KitTraining;
};

pub const Held = struct {
    pub const draw = KitTraining.draw;
};

pub const Bare = struct {
    size: u8,
};
`,
  "given/main.zig": `const plans = @import("plans.zig");

pub fn used() void {
    _ = plans.Used.draw(1);
}

pub fn held() void {
    _ = plans.Held.draw(1);
}

pub fn bare() void {
    _ = plans.Bare.draw(1);
}
`,
  "given/benches.coffee": `class KitTraining
  @draw: (n) -> n
class Assigned
Assigned.draw = KitTraining.draw
class Extended
  @extend KitTraining
class Bare
module.exports = {KitTraining, Assigned, Extended, Bare}
`,
  "given/main.coffee": `{Assigned, Extended, Bare} = require './benches'
assigned = -> Assigned.draw 1
extended = -> Extended.draw 1
bare = -> Bare.draw 1
`,
};

const TYPESCRIPT = {
  "ts/base.ts": `export class Training { static plan(n: string) { return n; } }\n`,
  "ts/kits.ts": `import { Training } from "./base";
export class KitTraining extends Training {
  static plan(n: string) { return n; }
  static draw(n: string) { return n; }
}
export class Warmup extends Training {}
export class Stranger {}
export default class Main extends Training {}
export class Fixture { static tally(n: string) { return n; } }
export class CupFixture extends Fixture {}
export interface Referee { whistle(n: string): string }
export const Referee = KitTraining;
export interface Linesman { flag(n: string): string }
export const Linesman = chosen(KitTraining);
export function timed(Base: any) {
  class Timed extends Base { static clock(n: string) { return n; } }
  return Timed;
}
export class Evening extends timed(Training) {}
export class Dusk extends timed(KitTraining) {}
`,
  "ts/main.ts": `import * as kits from "./kits";
import Main, { Warmup, Warmup as Drill, Stranger, CupFixture, Referee, Linesman, Evening, Dusk } from "./kits";
export function named() { Warmup.plan("a"); }
export function onModule() { kits.Warmup.plan("a"); }
export function renamed() { Drill.plan("a"); }
export function byDefault() { Main.plan("a"); }
export function stranger() { Stranger.draw("a"); }
export function local() { CupFixture.tally("a"); }
export function valueOfTheName() { Referee.draw("a"); }
export function madeBase() { Evening.clock("a"); }
export function chosen() { Linesman.draw("a"); }
export function overMadeBase() { Dusk.draw("a"); }
`,
};

const JAVA = {
  "java/com/example/league/Training.java": `package com.example.league;
public class Training { public static String plan(String n) { return n; } }
`,
  "java/com/example/league/Kits.java": `package com.example.league;
public class Kits {
  public static class KitTraining extends Training {
    public static String plan(String n) { return n; }
    public static String draw(String n) { return n; }
  }
  public static class Warmup extends Training {}
  public static class Stranger {}
  public static class Home extends KitTraining {}
}
`,
  "java/com/example/cup/Main.java": `package com.example.cup;
import com.example.league.Kits;
import com.example.league.Kits.Warmup;
public class Main {
  void named() { Warmup.plan("a"); }
  void nested() { Kits.Warmup.plan("a"); }
  void stranger() { Kits.Stranger.draw("a"); }
  void home() { Kits.Home.draw("a"); }
}
`,
};

const KOTLIN = {
  "kt/Training.kt": `package com.example.drills
open class TrainingPlans {
  fun plan(n: String) = n
}
`,
  "kt/Kits.kt": `package com.example.kits

import com.example.drills.TrainingPlans

class KitTraining {
  companion object {
    fun plan(n: String): String {
      return n
    }
    fun draw(n: String): String {
      return n
    }
  }
}

class Warmup {
  companion object : TrainingPlans()
}

class Stranger {
  companion object {
    val size = 1
  }
}

open class Tallies {
  fun tally(n: String): String {
    return n
  }
}

class Cup {
  companion object Table : Tallies() {
    fun other() = 1
  }
}

class Pitch {
  fun mark(n: String): String {
    return n
  }
}

class Stadium(val name: String) {
  fun field(block: Pitch.() -> Unit) {
    Pitch().block()
  }
}
`,
  "kt/Main.kt": `package com.example.app

import com.example.kits.Warmup
import com.example.kits.Stranger
import com.example.kits.Cup
import com.example.kits.Stadium

class Main {
  fun named() { Warmup.plan("a") }
  fun stranger() { Stranger.draw("a") }
  fun local() { Cup.tally("a") }
  fun inside() {
    Stadium("a").apply {
      field {
        mark("a")
      }
    }
  }
}
`,
};

const SCALA = {
  "sc/Training.scala": `package derby.base
trait Plans {
  def plan(n: String): String = n
}
`,
  "sc/Kits.scala": `package derby.kits

import derby.base.Plans

object KitTraining {
  def plan(n: String): String = n
  def draw(n: String): String = n
}

trait Tallies {
  def tally(n: String): String = n
}

object Warmup extends Plans

class Warmup(n: String)

object Cup extends Tallies

case class Cup(n: String)

object Stranger {
  val size = 1
}
`,
  "sc/Main.scala": `package derby.app
import derby.kits.{Warmup, Cup, Stranger}
class Main {
  def named() = Warmup.plan("a")
  def local() = Cup.tally("a")
  def stranger() = Stranger.draw("a")
}
`,
};

const RUST = {
  "Cargo.toml": `[package]\nname = "league"\nversion = "0.1.0"\n`,
  "src/kits.rs": `pub trait Planner { fn plan(n: u8) -> u8 { n } }
pub struct KitTraining;
impl KitTraining { pub fn new(n: u8) -> Self { KitTraining } }
#[derive(Builder)]
pub struct Sprint { pub size: u8 }
impl Planner for Sprint {}
pub type Short = KitTraining;
pub trait Ranked { fn rank(n: u8) -> u8 { n } }
impl<T> Ranked for T {}
`,
  "src/main.rs": `mod kits;
use crate::kits::{Sprint, Short, Planner, Ranked};
fn generated() { Sprint::new(1); }
fn by_trait() { Sprint::plan(1); }
fn short() { Short::new(1); }
fn for_all() { Sprint::rank(1); }
fn main() { generated(); by_trait(); short(); for_all(); }
`,
};

const ELIXIR = {
  "ex/kits.ex": `defmodule League.Kits do
  def wash(name), do: name
end
`,
  "ex/main.ex": `defmodule League.Main do
  alias League.Kits, as: K

  def named(name) do
    K.wash(name)
  end
end
`,
};

let scan: Scan;
let rust: Scan;
let given: Scan;
beforeAll(async () => {
  scan = await scanFiles({ ...PYTHON, ...TYPESCRIPT, ...JAVA, ...KOTLIN, ...SCALA, ...ELIXIR });
  rust = await scanFiles(RUST);
  given = await scanFiles(GIVEN);
});
afterAll(async () => {
  await scan.done();
  await rust.done();
  await given.done();
});

/** What the calls of `caller` in `file` link: `file Class.member CONFIDENCE`. */
const links = (file: string, caller: string, of = scan): string[] =>
  of.summary.symbolLinks!.filter((l) => l.sourceFile === file && l.sourceSymbol === caller).map((l) => `${l.targetFile} ${l.targetSymbol} ${l.confidence}`);

describe("the member of a class a call writes", () => {
  it("is the one the class inherits, not a sibling's override of it", () => {
    for (const caller of ["named", "on_module", "renamed", "built"]) expect(links("py/main.py", caller).filter((l) => l.includes(".plan ")), caller).toEqual(["py/base.py Training.plan INFERRED"]);
    for (const caller of ["named", "onModule", "renamed", "byDefault"]) expect(links("ts/main.ts", caller), caller).toEqual(["ts/base.ts Training.plan INFERRED"]);
    for (const caller of ["Main.named", "Main.nested"]) {
      expect(links("java/com/example/cup/Main.java", caller), caller).toEqual(["java/com/example/league/Training.java Training.plan INFERRED"]);
    }
    expect(links("kt/Main.kt", "Main.named")).toEqual(["kt/Training.kt TrainingPlans.plan INFERRED"]);
    expect(links("sc/Main.scala", "Main.named")).toEqual(["sc/Training.scala Plans.plan INFERRED"]);
    expect(links("src/main.rs", "by_trait", rust)).toEqual(["src/kits.rs Planner.plan INFERRED"]);
  });

  it("links nothing where no class of its family declares the member, a library's base included", () => {
    for (const caller of ["lacking", "stranger", "stranger_on_module", "outsider"]) expect(links("py/main.py", caller), caller).toEqual([]);
    expect(links("ts/main.ts", "stranger")).toEqual([]);
    expect(links("java/com/example/cup/Main.java", "Main.stranger")).toEqual([]);
    expect(links("kt/Main.kt", "Main.stranger")).toEqual([]);
    expect(links("sc/Main.scala", "Main.stranger")).toEqual([]);
    expect(links("src/main.rs", "generated", rust)).toEqual([]);
  });

  it("stays the one of a base in the same file", () => {
    expect(links("py/main.py", "local")).toEqual(["py/kits.py Local.tally EXTRACTED"]);
    expect(links("py/main.py", "local_on_module")).toEqual(["py/kits.py Local.tally EXTRACTED"]);
    expect(links("ts/main.ts", "local")).toEqual(["ts/kits.ts Fixture.tally EXTRACTED"]);
    expect(links("java/com/example/cup/Main.java", "Main.home")).toEqual(["java/com/example/league/Kits.java Kits.KitTraining.draw EXTRACTED"]);
    expect(links("ex/main.ex", "League.Main.named").map((l) => l.split(" ")[1])).toEqual(["League.Kits.wash"]);
    expect(links("kt/Main.kt", "Main.local").map((l) => l.split(" ")[1])).toEqual(["Tallies.tally"]);
    expect(links("sc/Main.scala", "Main.local").map((l) => l.split(" ")[1])).toEqual(["Tallies.tally"]);
  });

  it("is the nearest base's, and of two bases the one overriding what the other inherits", () => {
    expect(links("py/main.py", "nearest")).toEqual(["py/kits.py Nearer.draw INFERRED"]);
    expect(links("py/main.py", "diamond")).toEqual(["py/kits.py KitTraining.plan EXTRACTED"]);
  });

  it("leaves the member found in the file where the class holds a value under the name or is not what the name means", () => {
    expect(links("py/main.py", "borrowed")).toEqual(["py/kits.py KitTraining.draw EXTRACTED"]);
    expect(links("py/main.py", "patched")).toEqual(["py/kits.py KitTraining.draw EXTRACTED"]);
    for (const caller of ["rebound", "attribute"]) expect(links("py/main.py", caller), caller).toEqual(["py/kits.py KitTraining.draw EXTRACTED"]);
    expect(links("py/main.py", "on_side").map((l) => l.split(" ")[1])).toEqual(["side.Made.field"]);
    expect(links("py/main.py", "listed").map((l) => l.split(" ")[1])).toEqual(["Registry.find"]);
    for (const caller of ["valueOfTheName", "chosen", "overMadeBase"]) {
      expect(links("ts/main.ts", caller).map((l) => l.split(" ")[1]), caller).toEqual(["KitTraining.draw"]);
    }
    expect(links("ts/main.ts", "madeBase").map((l) => l.split(" ")[1])).toEqual(["timed.Timed.clock"]);
    expect(links("src/main.rs", "for_all", rust).map((l) => l.split(" ")[1])).toEqual(["Ranked.rank"]);
    expect(links("src/main.rs", "short", rust).map((l) => l.split(" ")[1])).toEqual(["KitTraining.new"]);
  });

  it("rules out no class for a bare name in the block of an object without the member: a nearer object may be unnamed", () => {
    expect(links("kt/Main.kt", "Main.inside").map((l) => l.split(" ")[1])).toContain("Pitch.mark");
  });

  it("says no more than the call where a parameter hides the module", () => {
    expect(links("py/main.py", "shadowed").map((l) => l.split(" ")[2])).toEqual(["AMBIGUOUS"]);
  });

  const targets = (file: string, caller: string): string[] => links(file, caller, given).map((l) => l.split(" ")[1]!);

  it("stays the one found where a statement, a decorator or a metaclass gives the class the member (Python)", () => {
    for (const c of ["Mixed", "SetByName", "SetInLoop", "InTuple", "InBlock", "Chosen", "Late", "Decorated", "Handed", "FarBase", "BySecond"]) {
      expect(targets("given/main.py", `on_${c}`), c).toEqual(["KitTraining.draw"]);
    }
    for (const c of ["Listed", "OldListed"]) expect(targets("given/main.py", `on_${c}`), c).toEqual(["Registry.find"]);
    for (const caller of ["on_Bare", "on_Plain", "on_FarOther", "other_name"]) expect(targets("given/main.py", caller), caller).toEqual([]);
  });

  it("stays the one found where a statement, a static block or a merged namespace gives the class the member (JavaScript)", () => {
    for (const c of ["Assigned", "ByIndex", "Merged", "Under", "InStatic", "Handed", "Mixed", "Decorated", "Cast", "Spaced", "Module", "Panel"]) {
      expect(targets("given/main.js", `on${c}`), c).toEqual(["Sheet.shut"]);
    }
    for (const c of ["Bare", "Drawn", "AssignedMove", "Shoe"]) expect(targets("given/main.js", `on${c}`), c).toEqual([]);
  });

  it("stays the one found where the class holds it as a value or takes over another type's members", () => {
    for (const caller of ["valued", "paired", "exported"]) expect(targets("given/Main.scala", `Main.${caller}`), caller).toEqual(["KitTraining.draw"]);
    for (const caller of ["used", "held"]) expect(targets("given/main.zig", caller), caller).toEqual(["KitTraining.draw"]);
    for (const caller of ["assigned", "extended"]) expect(targets("given/main.coffee", caller), caller).toEqual(["KitTraining.draw"]);
    expect(targets("given/Main.scala", "Main.bare")).toEqual([]);
    expect(targets("given/main.zig", "bare")).toEqual([]);
    expect(targets("given/main.coffee", "bare")).toEqual([]);
  });

  it("is looked up in the class the module exports under the name", () => {
    for (const caller of ["exported", "exportedOnModule", "exportedRenamed"]) expect(targets("given/main.js", caller), caller).toEqual(["Inner.plan"]);
  });
});
