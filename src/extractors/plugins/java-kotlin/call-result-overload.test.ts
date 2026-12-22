/**
 * A Java call whose argument is a call, a member chain or arithmetic chooses the overload by what that argument is: a
 * call's declared result, a chain's last hop, a number for `a * 2`. Through the real per-file pipeline and the linker; the
 * overloads are declared in both orders, so a link that keeps the first or the last declared cannot pass both.
 */
import { describe, it, expect } from "vitest";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeFile } from "../../../core/file-analyzer.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import type { FileAnalysis } from "../../../types/analysis.js";

async function analyze(rel: string, src: string): Promise<FileAnalysis> {
  const root = await mkdtemp(join(tmpdir(), "call-result-"));
  const out = await mkdtemp(join(tmpdir(), "call-result-out-"));
  await writeFile(join(root, rel), src);
  const result = await analyzeFile({
    file: { absolutePath: join(root, rel), relativePath: rel, language: "java" as never },
    frameworkIds: [], projectId: "root", outputOpts: { outputDir: out, pretty: false }, verbose: false, projectRoot: root, tsconfigAliases: new Map(),
  } as never);
  return result!.analysis;
}

/** `Caller -> line of the overload it reaches (AMBIGUOUS where it rests on a tie)`, for the calls of `callee`. */
async function chosen(src: string, callee: RegExp): Promise<string[]> {
  const a = await analyze("Match.java", src);
  return buildSymbolLinks([a])
    .filter((l) => callee.test(l.callName))
    .map((l) => `${l.sourceSymbol} -> ${l.targetLine}${l.confidence === "AMBIGUOUS" ? " ambiguous" : ""}`)
    .sort();
}

const scorer = (longFirst: boolean) => {
  const overloads = ["  void tally(Long minutes) { }", "  void tally(Player player) { }"];
  return `package league;
class Player {
  static Player of(String name) { return new Player(); }
  int goals() { return 0; }
}
class PlayerBuilder {
  Player build() { return new Player(); }
}
class Box<T> {
  T get() { return null; }
}
class Scorer {
${(longFirst ? overloads : [...overloads].reverse()).join("\n")}
}
class Referee {
  void tally(Long minutes) { }
  void tally(Player player) { }
}
class Stand {
  void cheer(Object anything) { }
  void cheer(Player player) { }
}
class Match {
  long minutes() { return 90L; }
  void byLocal(Scorer s) { var p = Player.of("Rovers"); s.tally(p); }
  void byBuilder(Scorer s, PlayerBuilder q) { s.tally(q.build()); }
  void byOwnMethod(Scorer s) { s.tally(minutes()); }
  void byFactory(Scorer s) { s.tally(Player.of("Keeper")); }
  void byArithmetic(Scorer s, PlayerBuilder q) { s.tally(q.build().goals() * 2); }
  void byRawType(Stand st, Box box) { st.cheer(box.get()); }
  void byTypeParameter(Stand st, Box<Player> box) { st.cheer(box.get()); }
}
`;
};

/** A test base over a library one, declaring overloads of a name the library declares too (real-repo FP shape). */
const clubCase = `package league;
import java.io.InputStream;
import java.io.Reader;
import java.sql.Time;
abstract class ClubCase extends junit.framework.TestCase {
  static void assertEquals(InputStream a, InputStream b) { }
  static void assertEquals(Reader a, Reader b) { }
  static void assertEquals(String message, Time a, Time b) { }
}
class Club {
  int count() { return 3; }
  String name() { return "Rovers"; }
  InputStream crest() { return null; }
}`;

describe("Java overloads chosen by a call's result", () => {
  it.each([[true], [false]])("types a call, a chain and arithmetic argument (the Long overload first: %s)", async (longFirst) => {
    const [longLine, playerLine] = longFirst ? [13, 14] : [14, 13];
    expect(await chosen(scorer(longFirst), /(?:tally|cheer)$/)).toEqual([
      `Match.byArithmetic -> ${longLine}`,
      `Match.byBuilder -> ${playerLine}`,
      `Match.byFactory -> ${playerLine}`,
      `Match.byLocal -> ${playerLine}`,
      `Match.byOwnMethod -> ${longLine}`,
      // A result written as the class's type parameter is what the receiver's type argument says; a raw type says nothing
      // (never a class `T` only `Object` takes): the tie stands.
      "Match.byRawType -> 22 ambiguous",
      "Match.byTypeParameter -> 22",
    ]);
  });

  it("drops a call on a class with a library supertype whose project overloads a call's number or string misfits (real-repo FP)", async () => {
    const links = await chosen(`${clubCase}
class MatchTest extends ClubCase {
  private Club club = new Club();
  void testCount() { assertEquals(club.count(), club.count()); }
  void testName() { assertEquals(club.name(), club.name()); }
  void testNamedName() { assertEquals("count", club.name(), club.name()); }
  void testCrest() { assertEquals(club.crest(), club.crest()); }
}
`, /assertEquals$/);
    expect(links).toEqual(["MatchTest.testCrest -> 6"]);
  });

  it("drops a call no argument confirms where a library overload of the name and count is shown, and keeps it elsewhere (real-repo FP)", async () => {
    const links = await chosen(`${clubCase}
class MatchTest extends ClubCase {
  void testTotals() { assertEquals(3, 4); assertEquals("total", 3, 4); }
  void testRows(java.sql.ResultSet rs) { assertEquals(rs.getInt(1), rs.getInt(2)); }
  void testNamedRows(java.sql.ResultSet rs) { assertEquals("rows", rs.getString(1), rs.getString(2)); }
}
abstract class Stand extends javax.swing.JPanel {
  void cheer(Club club) { }
  void cheer(InputStream chant) { }
}
class HomeStand extends Stand {
  void roar(java.sql.ResultSet rs) { cheer(rs.getObject(1)); }
}
`, /(?:assertEquals|cheer)$/);
    // No call of `cheer` shows the library declaring it: the tie on the project's overloads stands.
    expect(links).toEqual(["HomeStand.roar -> 22 ambiguous"]);
  });

  it("climbs an unconfirmed call to a project supertype's overload its arguments confirm (real-repo FP)", async () => {
    const links = await chosen(`package league;
import java.io.InputStream;
import java.sql.Blob;
import java.sql.Clob;
abstract class LeagueCase extends junit.framework.TestCase {
  static void assertEquals(InputStream a, InputStream b) { }
}
abstract class ClubCase extends LeagueCase {
  static void assertEquals(Blob a, Blob b) { }
  static void assertEquals(Clob a, Clob b) { }
}
class ChantStream extends InputStream {
  public int read() { return -1; }
}
class MatchTest extends ClubCase {
  void testTotals() { assertEquals(3, 4); }
  void testStreams(InputStream first, InputStream second) { assertEquals(first, second); }
  void testChant(java.sql.ResultSet rs) { assertEquals(new ChantStream(), rs.getBinaryStream(1)); }
  void testRows(java.sql.ResultSet rs) { assertEquals(rs.getInt(1), rs.getInt(2)); }
}
`, /assertEquals$/);
    expect(links).toEqual(["MatchTest.testChant -> 6", "MatchTest.testStreams -> 6"]);
  });

  it("types a chain argument by the parameters of the overload holding the call (real-repo FP)", async () => {
    const a = await analyze("Match.java", `package league;
interface Lineup<P> { }
interface LineupBuilder<P> { Lineup<P> build(); }
class Coach<P> {
  public Coach<P> pick(Lineup<P> lineup) { return this; }
  public Coach<P> pick(LineupBuilder<P> builder) {
    return pick(builder.build());
  }
}
`);
    const lines = buildSymbolLinks([a]).filter((l) => /^pick$/.test(l.callName)).map((l) => `${l.sourceLine} -> ${l.targetLine} ${l.confidence}`);
    expect(lines).toEqual(["7 -> 5 EXTRACTED"]);
  });

  it("rests a tie on a sibling, not on the overload that hands it its own parameter converted (real-repo FP)", async () => {
    const a = await analyze("Match.java", `package league;
interface Whistle { }
interface Registry { <O> O get(Class<O> type); }
class Referee {
  Registry registry() { return null; }
  Referee blow(Whistle whistle) { return this; }
  Referee blow(Class<? extends Whistle> whistle) { return blow(registry().get(whistle)); }
}
`);
    const lines = buildSymbolLinks([a]).filter((l) => /^blow$/.test(l.callName)).map((l) => `${l.sourceLine} -> ${l.targetLine}`);
    expect(lines).toEqual(["7 -> 6"]);
  });

  it("keeps the holder in the tie where the sibling takes any object: a converted parameter may be its own type (real-repo FP)", async () => {
    const a = await analyze("Match.java", `package league;
class Referee {
  boolean booked(Object player) { return booked(player.getClass()); }
  boolean booked(Class<?> kind) { return booked(kind.getSuperclass()); }
}
`);
    const lines = buildSymbolLinks([a]).filter((l) => /^booked$/.test(l.callName)).map((l) => `${l.sourceLine} -> ${l.confidence === "AMBIGUOUS" ? "tie" : l.targetLine}`).sort();
    expect(lines).toEqual(["3 -> 4", "4 -> tie"]);
  });

  it("keeps the overload the calls on one line agree on when only one of them is unconfirmed", async () => {
    const links = await chosen(`package league;
class Player { }
class MatchWriter extends java.io.Writer {
  void write(Player p) { }
  public void write(char[] b, int o, int l) { }
  public void flush() { }
  public void close() { }
}
class Desk {
  com.example.Feed feed;
  void together(MatchWriter w, Player p) { w.write(p); w.write(feed.next()); }
  void apart(MatchWriter w, Player p) {
    w.write(p);
    w.write(feed.next());
  }
  void misfit(MatchWriter w) { w.write(42); }
}
`, /write$/);
    // `write(42)` shows the library declaring a one-argument `write`: the call alone on its line that no argument confirms
    // is no link, the one beside a call that confirms the overload is.
    expect([...new Set(links)]).toEqual(["Desk.apart -> 4", "Desk.together -> 4"]);
  });
});

describe("Java redirect onto an interface's one implementation", () => {
  it("rests a tie on the implementation's overload of the parameters the interface's link rests on", async () => {
    const root = await mkdtemp(join(tmpdir(), "redirect-"));
    const out = await mkdtemp(join(tmpdir(), "redirect-out-"));
    const files: Record<string, string> = {
      "Gauge.java": `package league;
interface Gauge {
  void setValue(int reading);
  void setValue(String reading);
}
`,
      "Dial.java": `package league;
class Dial implements Gauge {
  public void setValue(String reading) { }
  public void setValue(int reading) { }
}
`,
      "Pitch.java": `package league;
import java.util.Map;
class Pitch {
  void mark(Gauge gauge, Map<String, Object> readings) { gauge.setValue(readings.get("grass")); }
}
`,
    };
    const analyses: FileAnalysis[] = [];
    for (const [rel, src] of Object.entries(files)) {
      await writeFile(join(root, rel), src);
      const result = await analyzeFile({
        file: { absolutePath: join(root, rel), relativePath: rel, language: "java" as never },
        frameworkIds: [], projectId: "root", outputOpts: { outputDir: out, pretty: false }, verbose: false, projectRoot: root, tsconfigAliases: new Map(),
      } as never);
      analyses.push(result!.analysis);
    }
    const links = buildSymbolLinks(analyses).filter((l) => l.sourceSymbol === "Pitch.mark" && /setValue$/.test(l.callName));
    const parameter: Record<string, string> = { "Gauge.setValue:3": "int", "Gauge.setValue:4": "String", "Dial.setValue:3": "String", "Dial.setValue:4": "int" };
    const declared = links.find((l) => l.strategy === "injection")!;
    const redirect = links.find((l) => l.strategy === "interface-redirect")!;
    expect([declared.confidence, redirect.confidence]).toEqual(["AMBIGUOUS", "AMBIGUOUS"]);
    expect(parameter[`${redirect.targetSymbol}:${redirect.targetLine}`]).toBe(parameter[`${declared.targetSymbol}:${declared.targetLine}`]);
  });
});
