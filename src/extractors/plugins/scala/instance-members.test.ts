import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { reverseSymbolReach } from "../../../core/changed-symbols.js";
import { scanFiles, type Scan } from "../../../core/scan-testkit.js";
import { buildSequence, sequenceFiles } from "../../../core/sequence.js";
import { sequenceTree } from "../../../core/sequence-diff.js";
import type { SymbolLink } from "../../../types/analysis.js";
import "./meta.js";

/**
 * Who calls what where a method builds an anonymous instance (`new Gate { def close() = … }`): the member alone makes its
 * calls, the builder hands the member on, and the trait's method reaches it as an implementation. `Linesman` holds the
 * code of `Referee` in a file the grammar refuses, so the patterns read it.
 */
const GATES = `
  def close(): Unit = ()
  def open(n: Int): Int = n

  def whistle(): Gate = {
    val gate = new Gate {
      override def close(): Unit = open(1)
      def open(n: Int): Int = Stadium.count()
    }
    close()
    gate
  }

  def order(): Gate = {
    val g = new Gate {
      def close(): Unit = Stadium.lock()
      def open(n: Int): Int = 1
    }
    Stadium.lock()
    g
  }
`;

const FILES: Record<string, string> = {
  "build.sbt": 'name := "league"\n',
  "src/main/scala/league/Stadium.scala": `package league

trait Gate {
  def close(): Unit
  def open(n: Int): Int
}

object Stadium {
  def lock(): Unit = ()
  def light(): Unit = ()
  def count(): Int = 1
}
`,
  "src/main/scala/league/Referee.scala": `package league

class Referee {${GATES}
}
`,
  "src/main/scala/league/Steward.scala": `package league

class Steward {
  def oneLine(): Gate = new Gate { def close(): Unit = Stadium.lock(); def open(n: Int): Int = Stadium.count() }

  def close(): Gate = {
    val g = new Gate {
      def close(): Unit = Stadium.light()
      def open(n: Int): Int = n
    }
    g
  }
}
`,
  "src/main/scala/league/Linesman.scala": `package league

class Linesman {${GATES}}

object Broken { def f( = 1 }
`,
  "src/main/scala/league/Store.scala": `package league

trait Store {
  def save(club: String): Unit
  def rows(): Pool
}

class Pool {
  def drain(): Int = 1
}

class Garage {
  def save(club: String): Unit = ()
  def drain(): Int = 2
}
`,
  "src/main/scala/league/Ledger.scala": `package league

trait Ledger {
  def add(n: Int): Unit
  def add(club: String): Unit
  def total(store: Int): Int
  def sum(names: List[String]): Int
}

object Ledger {
  def apply(store: Store, names: List[String]): Ledger = {
    val pool = store.rows()
    new Ledger {
      def add(n: Int): Unit = add(n.toString)
      def add(club: String): Unit = store.save(club)
      def total(store: Int): Int = pool.drain()
      def sum(names: List[String]): Int = names.size
    }
  }

  def guest(store: Store, garage: Garage): Ledger = new Ledger {
    def add(n: Int): Unit = ()
    def add(store: String): Unit = store.save(store)
    def total(store: Int): Int = garage.drain()
    def sum(names: List[String]): Int = 0
  }
}

trait Locker {
  def lock(club: String): Unit
}

object Locker {
  def row(store: Store, garages: List[Garage]): List[Locker] =
    garages.map { store =>
      new Locker {
        def lock(club: String): Unit = store.save(club)
      }
    }

  def shelf(store: Store): Locker =
    new Locker {
      val store = new Garage
      def lock(club: String): Unit = store.save(club)
    }
}

class Season(ledger: Ledger) {
  def close(): Int = ledger.total(1)
}
`,
  "src/main/scala/cup/Ledger.scala": `package cup

trait Ledger {
  def total(n: Int): Int
}
`,
  "src/main/scala/league/Relay.scala": `package league

trait Relay {
  def run(n: Int): Int = if (n > 0) run(n - 1) else 0
}

object Relay {
  def lap(): Relay = new Relay {
    override def run(n: Int): Int = if (n > 0) run(n - 2) else 1
  }
}
`,
  "src/main/scala/league/Ticket.scala": `package league

trait Ticket {
  def stamp(): Int
  def price(n: Int): Int = Stadium.count()
}

object Ticket {
  def apply(pool: Pool): Ticket = new Ticket {
    def stamp(): Int = pool.drain()
    override def price(n: Int): Int = n
  }
}

class Desk(ticket: Ticket) {
  def sell(): Int = ticket.stamp()
  def quote(): Int = ticket.price(1)
}

trait Bell {
  def ring(): Unit
}

class BrassBell extends Bell {
  def ring(): Unit = Stadium.light()
}

object Bell {
  def quiet(): Bell = new Bell {
    def ring(): Unit = Stadium.lock()
  }
}

trait Whistle {
  def blow(): Unit
}

object Whistle {
  def loud(inner: Whistle): Whistle = new Whistle {
    def blow(): Unit = inner.blow()
  }
}

trait Badge {
  def show(): Int
}

trait GoldBadge extends Badge {
  def polish(): Int
}

object Badge {
  def gold(pool: Pool): GoldBadge = new GoldBadge {
    def show(): Int = pool.drain()
    def polish(): Int = 1
  }
}

class Shelf(badge: Badge) {
  def open(): Int = badge.show()
}
`,
  "src/main/scala/league/Bindings.scala": `package league

object Bindings {
  def local(store: Garage, picks: List[Pool]): Ticket = {
    new Ticket {
      def stamp(): Int = {
        val store = if (picks.isEmpty) picks.last else picks.head
        store.drain()
      }
    }
  }

  def lambda(store: Garage, picks: List[Pool]): Ticket = {
    new Ticket {
      def stamp(): Int = {
        picks.map(store => store.drain()).sum
      }
    }
  }

  def typed(store: Garage, picks: List[Squad]): Ticket = {
    new Ticket {
      def stamp(): Int = {
        picks.map { store: Squad => store.drain() }.sum
      }
    }
  }

  def clause(store: Garage, pick: Option[Pool]): Ticket = {
    new Ticket {
      def stamp(): Int = pick match {
        case Some(store) => store.drain()
        case None => 0
      }
    }
  }

  def pair(store: Garage, picks: List[(Pool, Int)]): Ticket = {
    new Ticket {
      def stamp(): Int = {
        val (store, n) = picks.head
        store.drain()
      }
    }
  }

  def loop(store: Garage, picks: List[Pool]): Int = {
    def inner(): Unit = {
      for (store <- picks) store.drain()
    }
    inner()
    1
  }

  def after(store: Garage, picks: List[Pool]): Ticket = {
    new Ticket {
      def stamp(): Int = {
        val all = picks.map(store => 1).sum
        store.drain()
      }
    }
  }
}
`,
  "src/main/scala/league/Score.scala": `package league

class Score {
  def points: Int = 3
  def goals: Long = 4
  def ratio(): Double = (points: Double) / 2
  def wide(): Long = {
    val x = goals: Long
    x
  }
  def table(): Int = {
    def row(points: Int, wide: Int = goals): Int = wide
    row(1)
  }
}
`,
  "src/main/scala/league/Imported.scala": `package league

import org.track.Track

object Imported {
  def far(): org.pitch.Relay = new org.pitch.Relay {
    def run(n: Int): Int = 9
  }

  def outer(): Track.Relay = new Track.Relay {
    def run(n: Int): Int = 8
  }

  def near(): cup.Ledger = new cup.Ledger {
    def total(n: Int): Int = 7
  }
}
`,
  "src/test/scala/league/GateSpec.scala": `package league

class GateSpec {
  def stub(): Gate = new Gate {
    def close(): Unit = ()
    def open(n: Int): Int = 7
  }
}
`,
};

let scan: Scan;
beforeAll(async () => {
  scan = await scanFiles(FILES);
}, 120_000);
afterAll(async () => scan?.done());

const links = (keep: (l: SymbolLink) => boolean): string[] =>
  (scan.summary.symbolLinks ?? [])
    .filter(keep)
    .sort((a, b) => a.sourceLine - b.sourceLine || a.targetLine - b.targetLine)
    .map((l) => `${l.sourceLine} ${l.callName} -> ${l.targetSymbol}:${l.targetLine} ${l.relation}`);
const linksOf = (file: string, caller: string): string[] =>
  links((l) => l.sourceFile.endsWith(`/league/${file}`) && l.sourceSymbol === caller && l.strategy !== "interface-fanout");
const fanoutOf = (file: string, method: string): string[] =>
  (scan.summary.symbolLinks ?? [])
    .filter((l) => l.sourceFile.endsWith(file) && l.sourceSymbol === method && l.strategy === "interface-fanout")
    .map((l) => `${l.sourceLine} -> ${l.targetSymbol}:${l.targetLine}`)
    .sort();

describe("Scala members of an anonymous instance", () => {
  for (const [file, cls] of [["Referee.scala", "Referee"], ["Linesman.scala", "Linesman"]] as const) {
    it(`reads no \`def\` line as a call, and keeps the builder's own call of a member's name (${cls})`, () => {
      const closes = (caller: string) => linksOf(file, caller).filter((l) => /^\d+ close /.test(l));
      expect(closes(`${cls}.whistle`)).toEqual([`9 close -> ${cls}.whistle.close:9 passes`, `12 close -> ${cls}.close:4 calls`]);
      expect(closes(`${cls}.order`)).toEqual([`18 close -> ${cls}.order.close:18 passes`]);
      expect(linksOf(file, `${cls}.whistle.close`)).toEqual([`9 open -> ${cls}.whistle.open:10 calls`]);
    });
  }

  it("leaves a member's calls to the member, which the builder hands on", () => {
    expect(linksOf("Referee.scala", "Referee.whistle")).toEqual([
      "9 close -> Referee.whistle.close:9 passes",
      "10 open -> Referee.whistle.open:10 passes",
      "12 close -> Referee.close:4 calls",
    ]);
    // The builder's own `Stadium.lock()`, at its own line, beside the member's.
    expect(linksOf("Referee.scala", "Referee.order")).toContain("21 Stadium.lock -> Stadium.lock:9 calls");
    expect(linksOf("Referee.scala", "Referee.order.close")).toEqual(["18 Stadium.lock -> Stadium.lock:9 calls"]);
  });

  it("lends the builder the calls of a member its line does not tell from another function", () => {
    expect(linksOf("Steward.scala", "Steward.oneLine")).toEqual(["4 Stadium.lock -> Stadium.lock:9 calls", "4 Stadium.count -> Stadium.count:11 calls"]);
    // `close` built in `close` is no recursion: neither reads as handing on or calling itself.
    expect(links((l) => l.sourceFile.endsWith("/Steward.scala") && l.sourceSymbol === l.targetSymbol)).toEqual([]);
    expect(linksOf("Steward.scala", "Steward.close.close")).toEqual(["8 Stadium.light -> Stadium.light:10 calls"]);
  });

  it("reads a member written after a `;` as the instance's", () => {
    expect(fanoutOf("/Stadium.scala", "Gate.open")).toContain("5 -> Steward.open:4");
  });

  it("types a member's receiver by the parameters and values of the method around the instance", () => {
    expect(linksOf("Ledger.scala", "Ledger.apply.add(String)")).toEqual(["15 store.save -> Store.save:4 calls"]);
    expect(linksOf("Ledger.scala", "Ledger.guest.total")).toEqual(["24 garage.drain -> Garage.drain:14 calls"]);
    // The member's own parameter `store` is nearer than the builder's, for the value typed through it too.
    expect(linksOf("Ledger.scala", "Ledger.guest.add(String)")).toEqual([]);
    expect(linksOf("Ledger.scala", "Ledger.apply.total")).toEqual([]);
    // So are the lambda's parameter around the instance and the instance's own value.
    expect(linksOf("Ledger.scala", "Locker.row.lock")).toEqual([]);
    expect(linksOf("Ledger.scala", "Locker.shelf.lock")).toEqual(["44 store.save -> Garage.save:13 calls"]);
  });

  it("hands on the overload written there, and calls the one whose parameters fit", () => {
    expect(linksOf("Ledger.scala", "Ledger.apply").filter((l) => l.includes(" add "))).toEqual([
      "14 add -> Ledger.apply.add(Int):14 passes",
      "15 add -> Ledger.apply.add(String):15 passes",
    ]);
    expect(linksOf("Ledger.scala", "Ledger.apply.add(Int)")).toEqual(["14 add -> Ledger.apply.add(String):15 calls"]);
  });

  it("reads a member's parameter as no getter of the builder", () => {
    // `names` of `def sum(names: List[String])` is declared there, not read by `apply`.
    expect(linksOf("Ledger.scala", "Ledger.apply").filter((l) => l.includes(" names "))).toEqual([]);
  });

  it("fans a trait's method out onto the members of the instances built from it, overload by overload", () => {
    expect(fanoutOf("/league/Ledger.scala", "Ledger.add(Int)")).toEqual(["4 -> Ledger.apply.add(Int):14", "4 -> Ledger.guest.add(Int):22"]);
    expect(fanoutOf("/league/Ledger.scala", "Ledger.add(String)")).toEqual(["5 -> Ledger.apply.add(String):15", "5 -> Ledger.guest.add(String):23"]);
  });

  it("keeps a test's instance off the production trait", () => {
    const targets = fanoutOf("/Stadium.scala", "Gate.close");
    expect(targets).toContain("4 -> Referee.order.close:18");
    expect(targets.filter((t) => t.includes("GateSpec"))).toEqual([]);
  });

  it("keeps the trait method's own recursion beside its fan-out", () => {
    expect(links((l) => l.sourceFile.endsWith("/Relay.scala") && l.sourceSymbol === "Relay.run")).toEqual([
      "4 run -> Relay.run:4 calls",
      "4 run -> Relay.lap.run:9 implements",
    ]);
  });

  it("binds a call through a trait to the one instance built from it, keeping a reference to the trait's method", () => {
    expect(linksOf("Ticket.scala", "Shelf.open")).toEqual(["60 badge.show -> Badge.show:45 reference", "60 badge.show -> Badge.gold.show:54 calls"]);
    const callers = (symbol: string) => {
      const target = (scan.summary.symbolLinks ?? []).find((l) => l.targetSymbol === symbol)!;
      return reverseSymbolReach(scan.summary.symbolLinks ?? [], [{ file: target.targetFile, symbol, line: target.targetLine } as never]).map((c) => c.symbol);
    };
    expect(callers("Badge.gold.show")).toContain("Shelf.open");
  });

  it("leaves the call on the trait's method where another body may run", () => {
    // Several instances; a class beside the instance; the instance's own delegate; a default body.
    expect(linksOf("Ledger.scala", "Season.close")).toEqual(["49 ledger.total -> Ledger.total:6 calls"]);
    expect(linksOf("Ticket.scala", "Whistle.loud.blow").filter((l) => l.includes("Whistle.loud.blow"))).toEqual([]);
    expect(linksOf("Ticket.scala", "Desk.quote")).toEqual(["17 ticket.price -> Ticket.price:5 calls"]);
  });

  it("fans a trait's method out onto the instance of a trait that extends it", () => {
    expect(fanoutOf("/league/Ticket.scala", "Badge.show")).toEqual(["45 -> Badge.gold.show:54"]);
  });

  it("types no name the function itself binds by what the functions around it bind", () => {
    for (const caller of ["local.stamp", "lambda.stamp", "typed.stamp", "clause.stamp", "pair.stamp", "loop.inner"]) {
      expect(linksOf("Bindings.scala", `Bindings.${caller}`).filter((l) => l.includes("Garage.")), caller).toEqual([]);
    }
    // The lambda's `store` ends with the lambda: the call after it is made on the builder's.
    expect(linksOf("Bindings.scala", "Bindings.after.stamp")).toEqual(["59 store.drain -> Garage.drain:14 calls"]);
  });

  it("reads a getter written with a type, and no parameter of a local `def`", () => {
    const reads = (caller: string) => linksOf("Score.scala", caller).map((l) => l.split(" ").slice(1, 4).join(" "));
    expect(reads("Score.ratio")).toEqual(["points -> Score.points:4"]);
    expect(reads("Score.wide")).toEqual(["goals -> Score.goals:5"]);
    expect(reads("Score.table")).toEqual(["goals -> Score.goals:5", "row -> Score.table.row:12"]);
  });

  it("reads the package an instance's type is written through", () => {
    // A library's `Relay`, through its package or a type of it, is not this project's.
    expect(fanoutOf("/league/Relay.scala", "Relay.run")).toEqual(["4 -> Relay.lap.run:9"]);
    // The namesake of another package is reached from the one instance written through it.
    expect(fanoutOf("/cup/Ledger.scala", "Ledger.total")).toEqual(["4 -> Imported.near.total:15"]);
  });

  it("draws in a sequence what the members of an instance built in place call, as the builder's own", () => {
    const seed = (symbol: string) => ({ file: "src/main/scala/league/Referee.scala", symbol, title: symbol });
    const text = buildSequence(scan.summary, seed("Referee.order"));
    expect(text).toMatch(/Referee->>Stadium: lock\(\)/);
    expect(buildSequence(scan.summary, seed("Referee.whistle"))).toMatch(/Referee->>Stadium: count\(\)/);
    expect(sequenceFiles(scan.summary, seed("Referee.whistle"))).toContain("src/main/scala/league/Stadium.scala");
    const steps = sequenceTree(scan.summary, seed("Referee.whistle")).children.map((c) => c.name);
    expect(steps).toContain("Stadium.count()");
  });
});
