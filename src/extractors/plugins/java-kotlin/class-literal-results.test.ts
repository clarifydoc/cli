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

describe("a local initialized by a call handed a class literal is that class when the callee returns a type parameter or Object", () => {
  let summary: ProjectAnalysis;
  let done: () => Promise<void>;
  beforeAll(async () => {
    ({ summary, done } = await scan({
      [`${PKG}/Rules.java`]: `package com.example.league;
public class Rules {
  public static class Club { public boolean isPromoted() { return true; } public void relegate() {} }
  public static class Player { public boolean isPromoted() { return false; } public void relegate() {} }
  public static <T> T get(java.util.Map<String, String> data, String key, Class<T> type) { return null; }
}
`,
      [`${PKG}/Vault.java`]: `package com.example.league;
public class Vault {
  public <T> T fetch(String key, Class<T> type) { return null; }
  public Object lookup(String key, Class<?> type) { return null; }
  public Rules.Player findPlayer(String key, Class<?> type) { return null; }
}
`,
      [`${PKG}/Season.java`]: `package com.example.league;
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
  public void object() {
    var club = vault.lookup("club", Rules.Club.class);
    club.relegate();
  }
  // A declared return keeps the declared type: the class literal states nothing.
  public void declared() {
    var player = vault.findPlayer("p", Rules.Club.class);
    player.relegate();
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
  it("types the local of an Object-returning call", () => {
    expect(targets(summary, "Season.object", "club.relegate")).toEqual(["Rules.Club.relegate"]);
  });
  it("keeps the declared return type", () => {
    expect(targets(summary, "Season.declared", "player.relegate")).toEqual(["Rules.Player.relegate"]);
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
});

describe("Kotlin: a class literal handed to a call returning a type parameter types the local", () => {
  let summary: ProjectAnalysis;
  let done: () => Promise<void>;
  beforeAll(async () => {
    ({ summary, done } = await scan({
      "src/main/kotlin/league/Club.kt": "package league\nclass Club { fun relegate() {} }\n",
      "src/main/kotlin/league/Player.kt": "package league\nclass Player { fun relegate() {} }\n",
      "src/main/kotlin/league/Vault.kt": "package league\nclass Vault { fun <T : Any> fetch(key: String, type: Class<T>): T = TODO()\n  fun player(key: String, type: Class<*>): Player = TODO() }\n",
      "src/main/kotlin/league/Matchday.kt": `package league
class Matchday(private val vault: Vault) {
  fun fetched() { val club = vault.fetch("k", Club::class.java); club.relegate() }
  fun declared() { val p = vault.player("k", Club::class.java); p.relegate() }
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
  });
});
