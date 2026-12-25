import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FileAnalysis, SymbolLink } from "../types/analysis.js";
import { declarationNodes, declaredName } from "./declaration-nodes.js";
import { scanFiles } from "./scan-testkit.js";
import { dedupSymbolLinks } from "./symbol-dedup.js";

/**
 * Several declarations of one name in a file are several functions: the reach and the throws of a caller are those of the
 * declaration it calls (real-repo FP: every caller of an overload claimed what the other overloads do).
 */
type Scan = Awaited<ReturnType<typeof scanFiles>>;
const effectsOf = (scan: Scan, symbol: string): string[] =>
  (scan.summary.symbolReach ?? []).filter((r) => r.symbol === symbol).flatMap((r) => r.effects.map((e) => `${e.resource} ${e.confidence}`)).sort();
const throwsOf = (scan: Scan, symbol: string): string[] =>
  (scan.summary.thrownTypes ?? []).filter((t) => t.function === symbol).map((t) => t.type).sort();

describe("overloads", () => {
  let scan: Scan;
  const insert = (table: string): string => `jdbc.update("INSERT INTO ${table} (name) VALUES ('a')");`;
  beforeAll(async () => {
    scan = await scanFiles({
      "pom.xml": `<project><modelVersion>4.0.0</modelVersion><groupId>com.example</groupId><artifactId>league</artifactId><version>1</version></project>`,
      "src/main/java/com/example/league/Fixtures.java": `package com.example.league;

import com.example.staff.Agency;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.function.Supplier;
import java.util.zip.ZipInputStream;
import org.springframework.jdbc.core.JdbcTemplate;

public class Fixtures {
  private final JdbcTemplate jdbc;
  private final Garage garage;
  private final Mechanic mechanic = new Mechanic();
  public Fixtures(JdbcTemplate jdbc, Garage garage) { this.jdbc = jdbc; this.garage = garage; }

  public void start() { ${insert("kickoffs")} }
  public void start(String match) throws IOException { ${insert("matches")} throw new IOException("off"); }

  public void whistle() { ${insert("whistles")} }
  public void warmUp() { whistle(); }
  public void open(String match, int minute) { whistle(); }
  public void open(String match) { warmUp(); open(match, 0); }

  public void tow(int bay) { garage.park(); }
  public void tow(String car) { garage.park(); }

  public void repair(int bay) { mechanic.polish(); }
  public void repair(String car) { var mechanic = Agency.anyone(car); mechanic.polish(); }

  public void tune(int bay) { var mechanic = Agency.anyone(bay); mechanic.polish(); }
  public void tune(String car) { var mechanic = Agency.anyone(car); mechanic.polish(); }

  public void sheet(ZipInputStream page, int copies) { ${insert("sheets")} }
  public void sheet(Path page, int copies) { ${insert("notes")} }
  public Supplier<Path> print(Path file) {
    return () -> {
      try (var raw = Files.newInputStream(file); var page = new ZipInputStream(raw)) { sheet(page, 2); }
      return file;
    };
  }
}
`,
      "src/main/java/com/example/league/Garage.java": `package com.example.league;

import org.springframework.jdbc.core.JdbcTemplate;

interface Garage { void park(); }

class NorthGarage implements Garage {
  private JdbcTemplate jdbc;
  public void park() { ${insert("north_bays")} }
}

class Mechanic {
  private JdbcTemplate jdbc;
  public void polish() { ${insert("polishes")} }
}

class SouthGarage implements Garage {
  private JdbcTemplate jdbc;
  public void park() { ${insert("south_bays")} }
}
`,
      "src/main/java/com/example/league/Referee.java": `package com.example.league;

import java.io.IOException;

public class Referee {
  private final Fixtures fixtures;
  public Referee(Fixtures fixtures) { this.fixtures = fixtures; }
  public void plain() { fixtures.start(); }
  public void derby() throws IOException { fixtures.start("derby"); }
  public void towFirst() { fixtures.tow(1); }
  public void towSecond() { fixtures.tow("coupe"); }
  public void repairFirst() { fixtures.repair(1); }
  public void repairSecond() { fixtures.repair("coupe"); }
  public void tuneFirst() { fixtures.tune(1); }
  public void tuneSecond() { fixtures.tune("coupe"); }
  public void opening() { fixtures.open("derby"); }
}
`,
    });
  }, 60_000);
  afterAll(() => scan?.done());

  it("reach and throw what their own body does", () => {
    expect(effectsOf(scan, "Referee.plain")).toEqual(["kickoffs INFERRED"]);
    expect(effectsOf(scan, "Referee.derby")).toEqual(["matches INFERRED"]);
    expect(throwsOf(scan, "Referee.plain")).toEqual([]);
    expect(throwsOf(scan, "Referee.derby")).toEqual(["IOException"]);
  });

  it("keep the one row of their name with all of it", () => {
    const rows = (scan.summary.symbolReach ?? []).filter((r) => r.symbol.startsWith("Fixtures.start"));
    expect(rows.map((r) => r.symbol)).toEqual(["Fixtures.start"]);
    expect(rows[0]!.effects.map((e) => e.resource).sort()).toEqual(["kickoffs", "matches"]);
  });

  it("each reach the implementations a call of theirs may run", () => {
    const first = effectsOf(scan, "Referee.towFirst");
    expect(first.map((e) => e.split(" ")[0])).toEqual(["north_bays", "south_bays"]);
    expect(effectsOf(scan, "Referee.towSecond")).toEqual(first);
  });

  it("each keep a call the links tell once, as sure as that call is", () => {
    expect(effectsOf(scan, "Referee.repairFirst")).toEqual(["polishes INFERRED"]);
    expect(effectsOf(scan, "Referee.repairSecond")).toEqual(["polishes AMBIGUOUS"]);
    expect(effectsOf(scan, "Referee.tuneFirst")).toEqual(["polishes AMBIGUOUS"]);
    expect(effectsOf(scan, "Referee.tuneSecond")).toEqual(["polishes AMBIGUOUS"]);
  });

  it("hand on to each other at no distance, whichever way is read first", () => {
    const [whistles] = scan.summary.symbolReach!.find((r) => r.symbol === "Referee.opening")!.effects;
    expect(whistles).toMatchObject({ resource: "whistles", confidence: "INFERRED", distance: 2 });
  });

  it("are chosen by the type of a try-with-resources variable", () => {
    expect(effectsOf(scan, "Fixtures.print")).toEqual(["sheets INFERRED"]);
  });
});

describe("a declaration calling its own name with no link to show for it", () => {
  const method = (line: number, params: string[], ...calls: string[]) =>
    ({ name: "init", line, endLine: line + 3, params: params.map((type, i) => ({ name: `p${i}`, type })), calls: calls.map((name) => ({ name, line: line + 1 })) });
  const siblings = (call: string): string[] => {
    const methods = [method(1, ["Club"]), method(5, ["Match"], call), method(9, ["String"])];
    const sheet = { filePath: "Sheet.swift", language: "swift", functions: [], classes: [{ name: "Sheet", line: 1, endLine: 12, methods }] };
    const links = declarationNodes([sheet as unknown as FileAnalysis])!.split([], "AMBIGUOUS");
    expect(links.every((l) => l.sourceSymbol === links[0]!.sourceSymbol && l.confidence === "AMBIGUOUS" && l.sourceLine === 6)).toBe(true);
    return links.map((l) => `${declaredName(l.targetSymbol)}:${l.targetLine}`);
  };

  it("may run any of its siblings, called bare or on the word for itself", () => {
    expect(siblings("init")).toEqual(["Sheet.init:1", "Sheet.init:9"]);
    expect(siblings("self.init")).toEqual(["Sheet.init:1", "Sheet.init:9"]);
  });

  it("may run them on the word for itself with a null check or the class's name", () => {
    for (const call of ["this?.init", "self!.init", "Sheet.this.init"]) expect(siblings(call), call).toEqual(siblings("init"));
    // The instance of a class around this one, another object's member and a chain are none of it.
    for (const call of ["Folder.this.init", "folder?.init", "this.folder.init", "this.Sheet.init"]) expect(siblings(call), call).toEqual([]);
  });

  it("is not guessed to when the call is another object's", () => {
    expect(siblings("club.init")).toEqual([]);
    expect(siblings("self.club.init")).toEqual([]);
    expect(siblings("matchinit")).toEqual([]);
  });
});

describe("local functions of one name", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles({
      "package.json": `{ "name": "league", "dependencies": { "express": "4.0.0", "pg": "8.0.0" } }`,
      "src/server.ts": `import express from "express";
import { Pool } from "pg";
const app = express();
const pool = new Pool();
app.get("/api/clubs", async (req, res) => { res.json(await pool.query("SELECT * FROM clubs")); });
app.get("/api/players", async (req, res) => { res.json(await pool.query("SELECT * FROM players")); });
`,
      "src/bays.ts": `import { Pool } from "pg";
const pool = new Pool();
export const writeBays = () => pool.query("INSERT INTO bays (name) VALUES ($1)", ["a"]);
`,
      "src/board.ts": `import { writeBays } from "./bays";
export function clubBoard() {
  const load = () => fetch("/api/clubs");
  load();
}
export function playerBoard() {
  const load = () => fetch("/api/players");
  load();
}
export function clubSheet() {
  const print = () => writeBays();
  print();
}
export function bench() {
  const print = () => {};
  print();
}
export function playerSheet() {
  const print = () => writeBays();
  print();
}
export function clubTable() {
  const load = () => fetch("/api/clubs");
  load();
}
`,
    });
  }, 60_000);
  afterAll(() => scan?.done());

  it("reach what the second of them calls as the first does", () => {
    expect(effectsOf(scan, "clubSheet")).toEqual(["bays INFERRED"]);
    expect(effectsOf(scan, "bench")).toEqual([]);
    expect(effectsOf(scan, "playerSheet")).toEqual(["bays INFERRED"]);
  });

  it("reach what their own body asks for, the second that asks for the same included", () => {
    expect(effectsOf(scan, "clubBoard")).toEqual(["/api/clubs INFERRED", "clubs INFERRED"]);
    expect(effectsOf(scan, "playerBoard")).toEqual(["/api/players INFERRED", "players INFERRED"]);
    expect(effectsOf(scan, "clubTable")).toEqual(["/api/clubs INFERRED", "clubs INFERRED"]);
  });
});

describe("the clauses of one function", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles({
      "mix.exs": `defmodule League.MixProject do\n  use Mix.Project\n  def project, do: [app: :league, deps: [{:ecto_sql, "~> 3.0"}]]\nend\n`,
      "lib/league/club.ex": `defmodule League.Club do
  use Ecto.Schema
  schema "clubs" do
    field :name, :string
  end
end
`,
      "lib/league/clubs.ex": `defmodule League.Clubs do
  alias League.{Club, Repo}

  def rename(nil, _name), do: :error

  def rename(club, ""), do: club

  def rename(%Club{} = club, name) do
    Repo.update_all(Club, set: [name: name])
    club
  end

  def tidy(club), do: rename(club, "a")

  def promote(club)

  def promote(%Club{name: "a"} = club) do
    club
  end

  def promote(%Club{} = club) do
    Repo.update_all(Club, set: [name: "c"])
    club
  end

  def start(club), do: promote(club)

  def finish(club, last?), do: relegate(club, last?)

  defp relegate(club, true) do
    Repo.update_all(Club, set: [name: "b"])
    club
  end

  defp relegate(_club, false), do: :ok
end
`,
    });
  }, 60_000);
  afterAll(() => scan?.done());

  it("are one function, whichever a call is linked to", () => {
    for (const caller of ["tidy", "finish", "start"]) expect(effectsOf(scan, `League.Clubs.${caller}`), caller).toHaveLength(1);
  });
});

/** A link onto one of several declarations that rests there with nothing said for it reaches them all (real-repo FNs). */
describe("a link nothing settles on one declaration", () => {
  it("reaches both builds of a function compiled for one platform each", async () => {
    const scan = await scanFiles({
      "Cargo.toml": `[package]\nname = "league"\nversion = "0.1.0"\n[dependencies]\nsqlx = "0.7"\n`,
      "src/main.rs": `use sqlx::PgPool;
async fn write_club(pool: &PgPool) { sqlx::query("INSERT INTO clubs (name) VALUES ('a')").execute(pool).await; }
async fn write_player(pool: &PgPool) { sqlx::query("INSERT INTO players (name) VALUES ('a')").execute(pool).await; }
#[cfg(unix)]
fn kick(pool: &PgPool) { write_club(pool); }
#[cfg(not(unix))]
fn kick(pool: &PgPool) { write_player(pool); }
pub fn match_day(pool: &PgPool) { kick(pool); }
`,
    });
    try {
      expect(effectsOf(scan, "match_day")).toEqual(["clubs INFERRED", "players INFERRED"]);
    } finally { scan.done(); }
  }, 60_000);

  it("reaches every overload of a method a page calls with arguments nobody read", async () => {
    const scan = await scanFiles({
      "League.csproj": `<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup><ItemGroup><PackageReference Include="Dapper" Version="2" /></ItemGroup></Project>`,
      "Pages/Clubs.razor": `@page "/clubs"
@using League.Services
@inject ClubService Clubs
@code {
  protected override async Task OnInitializedAsync() {
    await Clubs.GetClubs(Page.GetValueOrDefault(1) - 1, 10, LeagueId);
  }
}
`,
      "Services/ClubService.cs": `using System.Collections.Generic; using System.Data; using System.Threading.Tasks; using Dapper;
namespace League.Services;
public class ClubService(IDbConnection db) {
  public Task GetClubs(int page, int size, int? league) { return db.ExecuteAsync("DELETE FROM clubs"); }
  public Task GetClubs(IEnumerable<int> ids) { return db.ExecuteAsync("DELETE FROM players"); }
}
`,
    });
    try {
      expect(effectsOf(scan, "OnInitializedAsync")).toEqual(["clubs INFERRED", "players INFERRED"]);
    } finally { scan.done(); }
  }, 60_000);

  it("reaches every overload of the action a route names", async () => {
    const scan = await scanFiles({
      "pom.xml": `<project><modelVersion>4.0.0</modelVersion><groupId>com.example</groupId><artifactId>league</artifactId><version>1</version><dependencies><dependency><groupId>org.springframework.boot</groupId><artifactId>spring-boot-starter-web</artifactId></dependency></dependencies></project>`,
      "src/main/java/com/example/league/ClubController.java": `package com.example.league;

import org.springframework.web.bind.annotation.*;
import org.springframework.jdbc.core.JdbcTemplate;

@RestController
@RequestMapping("/clubs")
public class ClubController {
  private final JdbcTemplate jdbc;
  public ClubController(JdbcTemplate jdbc) { this.jdbc = jdbc; }

  @GetMapping
  public Object club() { return jdbc.queryForList("SELECT * FROM clubs"); }

  @PostMapping
  public void club(@RequestBody String name) { jdbc.update("INSERT INTO injuries (name) VALUES (?)", name); }
}
`,
    });
    try {
      const posted = (scan.summary.dataFlows ?? []).filter((f) => f.entryLabel === "POST /clubs").map((f) => `${f.effect} ${f.resource}`);
      expect(posted).toContain("db-write injuries");
    } finally { scan.done(); }
  }, 60_000);

  it("keeps to all of them where a settled call and an unsettled one fold into one row", () => {
    const at = { name: "park", params: [], calls: [] };
    const bay = { filePath: "Bay.java", language: "java", functions: [], classes: [{ name: "Bay", line: 1, endLine: 9, methods: [{ ...at, line: 2, endLine: 3, params: [{ name: "n", type: "int" }] }, { ...at, line: 5, endLine: 6, params: [{ name: "n", type: "String" }] }] }] };
    const link = (chosen?: true, overloadsFit?: number): SymbolLink => ({
      sourceFile: "Garage.java", sourceSymbol: "Garage.close", sourceLine: 4, callName: "bay.park", targetFile: "Bay.java", targetSymbol: "Bay.park", targetLine: 2,
      confidence: "INFERRED", relation: "calls", overload: true, ...(chosen ? { chosen } : {}), ...(overloadsFit ? { overloadsFit } : {}),
    });
    const reached = (...links: SymbolLink[]): number => declarationNodes([bay as unknown as FileAnalysis])!.split(dedupSymbolLinks(links), "AMBIGUOUS").length;
    expect(reached(link())).toBe(2);
    expect(reached(link(true))).toBe(1);
    expect(reached(link(true), link(true))).toBe(1);
    expect(reached(link(true), link())).toBe(2);
    expect(reached(link(), link(true))).toBe(2);
    expect(reached(link(true), link(undefined, 2))).toBe(1);
  });
});
