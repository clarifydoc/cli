import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import type { ProjectAnalysis } from "../../../types/analysis.js";

async function scan(files: Record<string, string>): Promise<{ summary: ProjectAnalysis; done: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), "cd-jvm-classlit-"));
  for (const [rel, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, "repo", rel)), { recursive: true });
    await writeFile(join(dir, "repo", rel), text);
  }
  await analyze({ projectRoot: join(dir, "repo"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
  return { summary: await loadReportSummary(join(dir, "out")), done: () => rm(dir, { recursive: true, force: true }) };
}

const targets = (summary: ProjectAnalysis, from: string, callName: string): string[] =>
  summary.symbolLinks.filter((l) => (l.sourceSymbol === from || l.sourceSymbol.endsWith(`.${from}`)) && l.callName === callName).map((l) => l.targetSymbol).sort();

const PKG = "src/main/java/com/example/league";

describe("a local initialized by a call handed a class literal is that class only through a Class<T> parameter", () => {
  let summary: ProjectAnalysis;
  let done: () => Promise<void>;
  beforeAll(async () => {
    ({ summary, done } = await scan({
      [`${PKG}/Rules.java`]: `package com.example.league;
public class Rules {
  public static class Club { public void relegate() {} }
  public static class Player { public void relegate() {} }
  public static <T> T get(java.util.Map<String, String> data, String key, Class<T> type) { return null; }
}
`,
      [`${PKG}/Vault.java`]: `package com.example.league;
import java.util.List;
public class Vault {
  public <T> T fetch(String key, Class<T> type) { return null; }
  public Object lookup(String key, Class<?> type) { return null; }
  public <T> T first(List<T> xs, Class<?> hint) { return null; }
  public Rules.Player findPlayer(String key, Class<?> type) { return null; }
  public Rules.Player register(Class<?> type) { return null; }
  public void log(String message, Class<?> type) {}
}
`,
      [`${PKG}/Base.java`]: "package com.example.league;\npublic class Base { public Rules.Player get(Class<?> c) { return null; } }\n",
      [`${PKG}/Sub.java`]: "package com.example.league;\npublic class Sub extends Base { public Object get(String s) { return null; } }\n",
      [`${PKG}/Season.java`]: `package com.example.league;
import java.util.List;
import java.util.Map;
public class Season {
  private final Vault vault = new Vault();
  public void statics(Map<String, String> data) {
    var club = Rules.get(data, "club", Rules.Club.class);
    club.relegate();
  }
  public void instance() {
    var club = vault.fetch("club", Rules.Club.class);
    club.relegate();
  }
  // Nothing in these signatures ties the result to the literal.
  public void object() {
    var thing = vault.lookup("club", Rules.Club.class);
    thing.relegate();
  }
  public void hint(List<Rules.Player> players) {
    var p = vault.first(players, Rules.Club.class);
    p.relegate();
  }
  public void declared() {
    var player = vault.findPlayer("p", Rules.Club.class);
    player.relegate();
  }
  public void registered() {
    var player = vault.register(Rules.Club.class);
    player.relegate();
  }
  public void overloads(Sub sub) {
    var p = sub.get(Rules.Club.class);
    p.relegate();
  }
}
`,
    }));
  });
  afterAll(async () => { await done(); });

  it("types the local of a static generic call", () => {
    expect(targets(summary, "Season.statics", "club.relegate")).toEqual(["Rules.Club.relegate"]);
  });
  it("types the local of a member generic call", () => {
    expect(targets(summary, "Season.instance", "club.relegate")).toEqual(["Rules.Club.relegate"]);
  });
  it("never types a result no Class<T> parameter ties to the literal", () => {
    expect(targets(summary, "Season.object", "thing.relegate")).not.toEqual(["Rules.Club.relegate"]);
    expect(targets(summary, "Season.hint", "p.relegate")).not.toEqual(["Rules.Club.relegate"]);
    expect(targets(summary, "Season.declared", "player.relegate")).toEqual(["Rules.Player.relegate"]);
    expect(targets(summary, "Season.registered", "player.relegate")).toEqual(["Rules.Player.relegate"]);
    expect(targets(summary, "Season.overloads", "p.relegate")).not.toEqual(["Rules.Club.relegate"]);
  });
});

describe("a collection built with written type arguments types the lambda parameters over it", () => {
  let summary: ProjectAnalysis;
  let done: () => Promise<void>;
  beforeAll(async () => {
    ({ summary, done } = await scan({
      [`${PKG}/Club.java`]: "package com.example.league;\npublic class Club { public void relegate() {} }\n",
      [`${PKG}/Player.java`]: "package com.example.league;\npublic class Player { public void relegate() {} }\n",
      [`${PKG}/Season.java`]: `package com.example.league;
import java.util.ArrayList;
import java.util.List;
public class Season {
  public void local() { var clubs = new ArrayList<Club>(); clubs.forEach(c -> c.relegate()); }
  // A diamond states no element: the lambda stays untyped.
  public void diamond() { var clubs = new ArrayList<>(); clubs.forEach(c -> c.relegate()); }
  // Built from constructions of one class; of two classes, nothing.
  public void built() { var clubs = List.of(new Club(), new Club()); clubs.forEach(c -> c.relegate()); }
  public void builtMixed() { var xs = List.of(new Club(), new Player()); xs.forEach(x -> x.relegate()); }
}
`,
      "src/main/kotlin/league/Club.kt": "package league\nclass Club { fun relegate() {} }\n",
      "src/main/kotlin/league/Player.kt": "package league\nclass Player { fun relegate() {} }\n",
      "src/main/kotlin/league/Matchday.kt": `package league
class Matchday {
  private val clubs = mutableListOf<Club>()
  private val byName = mutableMapOf<String, Player>()
  private val anything = mutableListOf<Any>()
  fun property() { clubs.forEach { it.relegate() } }
  fun values() { byName.values.forEach { it.relegate() } }
  fun local() { val xs = ArrayList<Player>(); xs.forEach { p -> p.relegate() } }
  fun untyped() { anything.forEach { it.relegate() } }
  fun built() {
    val clubs = listOf(Club(), Club())
    clubs.forEach { it.relegate() }
  }
  fun builtMixed() {
    val xs = listOf(Club(), Player())
    xs.forEach { it.relegate() }
  }
}
`,
    }));
  });
  afterAll(async () => { await done(); });

  it("types a Java var built with explicit type arguments", () => {
    expect(targets(summary, "Season.local", "c.relegate")).toEqual(["Club.relegate"]);
    expect(targets(summary, "Season.diamond", "c.relegate").length).not.toBe(1);
  });
  it("types a Kotlin property and a local built with explicit type arguments", () => {
    expect(targets(summary, "Matchday.property", "it.relegate")).toEqual(["Club.relegate"]);
    expect(targets(summary, "Matchday.values", "it.relegate")).toEqual(["Player.relegate"]);
    expect(targets(summary, "Matchday.local", "p.relegate")).toEqual(["Player.relegate"]);
  });
  it("leaves a collection of an unspecific element untyped", () => {
    expect(targets(summary, "Matchday.untyped", "it.relegate")).toEqual([]);
  });
  it("types a list built from constructions of one class, and not of two", () => {
    expect(targets(summary, "Season.built", "c.relegate")).toEqual(["Club.relegate"]);
    expect(targets(summary, "Matchday.built", "it.relegate")).toEqual(["Club.relegate"]);
    expect(targets(summary, "Season.builtMixed", "x.relegate").length).not.toBe(1);
    expect(targets(summary, "Matchday.builtMixed", "it.relegate").length).not.toBe(1);
  });
});

describe("Kotlin: a class literal handed to a call returning a type parameter types the local", () => {
  let summary: ProjectAnalysis;
  let done: () => Promise<void>;
  beforeAll(async () => {
    ({ summary, done } = await scan({
      "src/main/kotlin/league/Club.kt": "package league\nclass Club { fun relegate() {} }\n",
      "src/main/kotlin/league/Player.kt": "package league\nclass Player { fun relegate() {} }\n",
      "src/main/kotlin/league/Vault.kt": "package league\nclass Vault { fun <T : Any> fetch(key: String, type: Class<T>): T = TODO()\n  fun player(key: String, type: Class<*>): Player = TODO()\n  fun any(type: Class<*>): Any = TODO() }\n",
      "src/main/kotlin/league/Matchday.kt": `package league
class Matchday(private val vault: Vault) {
  fun fetched() { val club = vault.fetch("k", Club::class.java); club.relegate() }
  fun declared() { val p = vault.player("k", Club::class.java); p.relegate() }
  fun open() { val a = vault.any(Club::class.java); a.relegate() }
}
`,
    }));
  });
  afterAll(async () => { await done(); });
  it("types the local by the class literal", () => {
    expect(targets(summary, "Matchday.fetched", "club.relegate")).toEqual(["Club.relegate"]);
  });
  it("keeps a declared return type", () => {
    expect(targets(summary, "Matchday.declared", "p.relegate")).toEqual(["Player.relegate"]);
    expect(targets(summary, "Matchday.open", "a.relegate")).not.toEqual(["Club.relegate"]);
  });
});

describe("overloaded generic methods bind a class literal by arity and position", () => {
  let summary: ProjectAnalysis;
  let done: () => Promise<void>;
  beforeAll(async () => {
    ({ summary, done } = await scan({
      [`${PKG}/Club.java`]: "package com.example.league;\npublic class Club { public void relegate() {} }\n",
      [`${PKG}/Player.java`]: "package com.example.league;\npublic class Player { public void relegate() {} }\n",
      [`${PKG}/Json.java`]: `package com.example.league;
import java.util.List;
public class Json {
  public static <T> T parse(String json, Class<T> type) { return null; }
  public static <T> T parse(String json, TypeRef<T> type) { return null; }
  public static <T> T read(String key, Class<T> type) { return null; }
  public static <T> List<T> read(String key, Class<T> type, int limit) { return null; }
  public static <T> T pick(String key, Class<T> type) { return null; }
  public static <T> Player pick(String key, Class<T> type, int limit) { return null; }
  public static <T> T twin(String key, Class<T> type) { return null; }
  public static <T> Player twin(Integer key, Class<T> type) { return null; }
}
`,
      [`${PKG}/TypeRef.java`]: "package com.example.league;\npublic class TypeRef<T> {}\n",
      [`${PKG}/Season.java`]: `package com.example.league;
public class Season {
  public void typeRef() { var c = Json.parse("{}", Club.class); c.relegate(); }
  public void byArity() { var c = Json.read("k", Club.class); c.relegate(); }
  public void byArityOther() { var c = Json.pick("k", Club.class); c.relegate(); }
  // Two overloads of the call's arity name the literal's position and give different results: stays untyped.
  public void ambiguous() { var c = Json.twin("k", Club.class); c.relegate(); }
}
`,
    }));
  });
  afterAll(async () => { await done(); });

  it("binds past an overload whose parameter at the literal's position is no Class<T>", () => {
    expect(targets(summary, "Season.typeRef", "c.relegate")).toEqual(["Club.relegate"]);
  });
  it("picks the overload by arity", () => {
    expect(targets(summary, "Season.byArity", "c.relegate")).toEqual(["Club.relegate"]);
    expect(targets(summary, "Season.byArityOther", "c.relegate")).toEqual(["Club.relegate"]);
  });
  it("leaves two qualifying overloads with different results untyped", () => {
    expect(targets(summary, "Season.ambiguous", "c.relegate")).not.toEqual(["Club.relegate"]);
  });
});
