/** A Scala call that passes on what a lambda or a `case` clause around it binds chooses the overload by that type. */
import { describe, it, expect } from "vitest";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeFile } from "../../../core/file-analyzer.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";

const source = `package league

class Player
class Referee
class Goal
class Store {
  def captain(id: String): Option[Player] = None
  def goals(): Stream[IO, Goal] = Stream.empty
  def byName(): Map[String, Player] = Map.empty
}
trait Rows {
  def row(p: Player): String = ""
  def row(r: Referee): String = ""
  def row(g: Goal): String = ""
  def row(s: String): String = ""
}
class Sheet(store: Store) extends Rows {
  def held(id: String) = store.captain(id).map(p => row(p))
  def braces(rs: List[Referee]) = rs.foreach { r =>
    row(r)
  }
  def streamed() = store.goals().evalMap(g => IO(row(g)))
  def shadowed(p: Player, gs: List[Goal]) = gs.map(p => row(p))
  def matched(entry: Any) = entry match {
    case x: Player => row(x)
    case x: Referee => row(x)
  }
  def pairs() = store.byName().map(e => row(e))
  def library(lib: Library) = lib.things().map(p => row(p))
}
`;

async function chosen(source: string, callee: string): Promise<string[]> {
  const root = await mkdtemp(join(tmpdir(), "scala-lambda-"));
  const out = await mkdtemp(join(tmpdir(), "scala-lambda-out-"));
  await writeFile(join(root, "Sheet.scala"), source);
  const result = await analyzeFile({
    file: { absolutePath: join(root, "Sheet.scala"), relativePath: "Sheet.scala", language: "scala" as never },
    frameworkIds: [], projectId: "root", outputOpts: { outputDir: out, pretty: false }, verbose: false, projectRoot: root, tsconfigAliases: new Map(),
  } as never);
  const lines = source.split("\n");
  return buildSymbolLinks([result!.analysis])
    .filter((l) => l.callName.split(".").pop() === callee)
    .sort((a, b) => a.sourceLine - b.sourceLine)
    .map((l) => `${l.sourceSymbol.split(".").pop()} -> ${l.confidence === "AMBIGUOUS" ? "tie" : /.*: (\w+)/.exec(lines[l.targetLine! - 1]!.split("):")[0]!)![1]}`);
}

describe("Scala overloads chosen by what a lambda or a case clause binds", () => {
  it("links the overload of the element or the written type, and ties where nothing says", async () => {
    expect(await chosen(source, "row")).toEqual([
      "held -> Player", "braces -> Referee", "streamed -> Goal", "shadowed -> Goal", "matched -> Player", "matched -> Referee", "pairs -> tie", "library -> tie",
    ]);
  });

  it("never takes the wrapper an overloaded method returns for the value a generator binds (real-repo FP)", async () => {
    expect(await chosen(`package league

class Match
class Player
class Ticket
object Result
object Change {
  def of(old: Match, name: String, kit: List[String]): Change = null
  def of(old: Match, by: Option[Player] = None): Change = of(old, "", List())
  def of(old: Match, by: Player): Change = of(old, "", List())
}
class Fixtures {
  def find(id: String): Result[Match] = null
  def find(id: String, by: Player): Result[Ticket] = null
  def move(id: String, by: Player) = for {
    old <- find(id)
    change <- Change.of(old, Some(by))
  } yield change
}
`, "of")).toEqual(["of -> List", "of -> List", "move -> Option"]);
  });
});
