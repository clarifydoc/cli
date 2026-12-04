import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";
import type { ProjectAnalysis } from "../types/analysis.js";

/**
 * A name a generic declaration binds (`function pick<Player>(p: Player)`, `def pick[Player]`, Java `<Player> void pick`)
 * is a placeholder inside it: no type reference to, and no class-graph edge into, a project class of that name. A real
 * `Player` outside the generic scope still is one.
 */
const FILES: Record<string, string> = {
  "models.ts": `export class Player { name = ""; }
export class Car { wheels = 4; }
`,
  "generic.ts": `import { Player, Car } from "./models";
export function pick<Player>(p: Player): Player { return p; }
export class Squad<Car> {
  items: Car[] = [];
  add(c: Car): void { this.items.push(c); }
  find<Player>(p: Player): Player { const q: Player = p; return q; }
}
export function real(p: Player): Car { return new Car(); }
export class Roster<Player> { static make(p: Player): void {} }
export class Pool<Car> { static spare: Car | null = null; held: Car | null = null }
export type Unwrap<T> = T extends (infer Car)[] ? Car : never;
export type Keyed<T> = { [Player in keyof T]: Player };
export interface Maker { make: <Car>(c: Car) => Car; build<Player>(p: Player): Player; new <Car>(c: Car): Maker; <Player>(p: Player): Player }
export const onPlayer: <Car>(c: Car) => Car = (c) => c;
export function pull<T>(x: T extends (infer Player)[] ? Player : never): void {}
`,
  "models.py": `class Player:
    name: str = ""

class Car:
    wheels: int = 4
`,
  "generic.py": `from models import Player, Car

def pick[Player](p: Player) -> Player:
    return p

class Squad[Car]:
    items: list[Car]
    def add(self, c: Car) -> None:
        self.items.append(c)

def real(p: Player) -> Car:
    return Car()

class Pit:
    garage: Car
`,
  "Player.java": `public class Player { }
`,
  "Car.java": `public class Car { }
`,
  "Generic.java": `import java.util.List;
public class Generic<Car> {
  private List<Car> items;
  public <Player> Player pick(Player p) { Player q = p; return q; }
  public Player real(Player p) { return p; }
  public class Inner { private Car held; }
  public static Car spare(Car c) { return c; }
  public static class Nested { private Car kept; }
}
`,
  "models.go": `package league

type Player struct{ Name string }
type Car struct{ Wheels int }
`,
  "generic.go": `package league

func Pick[Player any](p Player) Player { return p }

type Squad[Car any] struct { Items []Car }

func (s *Squad[Car]) Add(c Car) {}

func (s *Squad[C]) Renamed(c C) {}

func Real(p Player) Car { return Car{} }
`,
  "walk.go": `package league

func Walk[Player interface{ ~int | ~string }](x Player) Player { return x }
`,
  "Car.kt": `class Car
`,
  "Outer.kt": `class Outer<Car> {
  class Nested { val kept: Car? = null }
  inner class Inner { val held: Car? = null }
}
`,
  "impl.rs": `use crate::models::Car;

pub trait Describe {}
pub struct Squad2<T> { item: T }
impl Describe for Squad2<Car> {
    fn describe(&self, c: Car) {}
}
`,
  "models.rs": `pub struct Player { pub name: String }
pub struct Car { pub wheels: u32 }
`,
  "generic.rs": `use crate::models::{Player, Car};

pub fn pick<Player>(p: Player) -> Player { p }

pub struct Squad<Car> { items: Vec<Car> }

impl<Car> Squad<Car> {
    pub fn add(&mut self, c: Car) {}
}

pub struct Garage { cars: Vec<Car> }

pub fn real(p: Player) -> Car { todo!() }
`,
  "Models.swift": `class Player { var name = "" }
class Car { var wheels = 4 }
`,
  "Generic.swift": `func pick<Player>(_ p: Player) -> Player { return p }

struct Squad<Car> {
  var items: [Car] = []
  func add(_ c: Car) {}
}

func real(_ p: Player) -> Car { return Car() }
`,
  "Player.cs": `class Player { }
`,
  "Car.cs": `class Car { }
`,
  "Generic.cs": `class Generic<Car> {
  public Car Held;
  public Player Pick<Player>(Player p) { return p; }
  public Player Real(Player p) { return p; }
  public static Car Spare(Car c) { return c; }
}
`,
};

describe("generic type parameters are not type references", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-generic-tp-"));
    for (const [rel, text] of Object.entries(FILES)) {
      await mkdir(dirname(join(dir, "repo", rel)), { recursive: true });
      await writeFile(join(dir, "repo", rel), text);
    }
    await analyze({ projectRoot: join(dir, "repo"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    summary = await loadReportSummary(join(dir, "out"));
  }, 180_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  /** `source->target` class-graph edges leaving a node declared in `file` (a file's own functions are the file node). */
  const edges = (file: string): string[] => {
    const nodes = new Map((summary.classGraph?.nodes ?? []).map((n) => [n.id, n]));
    return (summary.classGraph?.edges ?? [])
      .filter((e) => nodes.get(e.source)?.filePath === file)
      .map((e) => `${nodes.get(e.source)?.name}->${nodes.get(e.target)?.name}`)
      .sort();
  };

  it("TypeScript: skips a placeholder named like a class, keeps the real use", () => {
    // `real` alone reaches the classes (its parameter, return and `new`); `pick`, `Squad` and `find` reach none.
    expect(edges("generic.ts")).toEqual(["Pool->Car", "Roster->Player", "generic.ts->Car", "generic.ts->Player"]);
  });

  it("Python: skips a PEP 695 placeholder, keeps the real use and one row per field", () => {
    expect(edges("generic.py")).toEqual(["Pit->Car", "generic.py->Car", "generic.py->Player"]);
  });

  it("Python: counts a class-body annotation once, as the field", () => {
    const nodes = new Map((summary.classGraph?.nodes ?? []).map((n) => [n.id, n]));
    const edge = (summary.classGraph?.edges ?? []).find((e) => nodes.get(e.source)?.name === "Pit" && nodes.get(e.target)?.name === "Car");
    expect(edge?.byKind).toEqual({ field: 1 });
  });

  it("Java: skips the method's and the class's placeholders", () => {
    // `Inner` sees the outer `Car`; a `static` `Nested` does not, and neither does a `static` method.
    expect(edges("Generic.java")).toEqual(["Generic->Car", "Generic->Player", "Nested->Car"]);
  });

  it("C#: skips the method's and the class's placeholders", () => {
    // Each closed generic type has its own statics: a `static` method sees the class's `Car` too.
    expect(edges("Generic.cs")).toEqual(["Generic->Player"]);
  });

  it("Go: skips a generic function's, a generic type's and its receiver's placeholders", () => {
    expect(edges("generic.go")).toEqual(["generic.go->Car", "generic.go->Player"]);
  });

  it("Go: a constraint written as an interface does not hide the placeholder or leak edges", () => {
    expect(edges("walk.go")).toEqual([]);
  });

  it("Kotlin: an `inner` class sees the outer parameters, a plain nested class does not", () => {
    expect(edges("Outer.kt")).toEqual(["Nested->Car"]);
  });

  it("Rust: an impl with no parameter list of its own keeps its real types", () => {
    expect(edges("impl.rs")).toContain("Squad2->Car");
  });

  it("Rust: skips fn, struct and impl placeholders, keeps a plain struct's real field type", () => {
    expect(edges("generic.rs")).toEqual(["Garage->Car", "generic.rs->Car", "generic.rs->Player"]);
  });

  it("Swift: skips a generic function's and type's placeholders", () => {
    expect(edges("Generic.swift")).toEqual(["Generic.swift->Car", "Generic.swift->Player"]);
  });
});
