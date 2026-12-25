import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { scanFiles } from "./scan-testkit.js";

/**
 * A helper that runs the function it is given runs each caller's own, so what one caller hands in is no effect of
 * another (real-repo FP: every caller of a persistence helper wrote what any caller of it writes).
 */
type Scan = Awaited<ReturnType<typeof scanFiles>>;
const effectsOf = (scan: Scan, symbol: string): string[] =>
  (scan.summary.symbolReach ?? []).filter((r) => r.symbol === symbol).flatMap((r) => r.effects.map((e) => `${e.resource} ${e.confidence}`)).sort();
const throwsOf = (scan: Scan, symbol: string): string[] =>
  (scan.summary.thrownTypes ?? []).filter((t) => t.function === symbol).map((t) => t.type).sort();

const table = (name: string): string => `export class ${name}Offside extends Error {}
export async function write${name}() {
  if (!pool) throw new ${name}Offside();
  await pool.query("INSERT INTO ${name.toLowerCase()}s (name) VALUES ($1)", ["a"]);
}
`;

describe("a function handed to a helper", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles({
      "package.json": `{ "name": "league", "dependencies": { "express": "4.0.0", "pg": "8.0.0" } }`,
      "src/store.ts": `import { Pool } from "pg";
const pool = new Pool();
${["Club", "Player", "Bay", "Referee"].map(table).join("")}`,
      "src/helper.ts": `import { writeBay, writeReferee } from "./store";
type Job = () => Promise<void>;
export function save(job: Job) { job(); }
export function wrap(job: Job) { save(job); }
export function later(job: Job) { setTimeout(() => { job(); }, 10); }
export function renamed(job: Job) { const run = job; run(); }
export function again(job: Job, times: number) { job(); if (times > 0) again(job, times - 1); }
export function usually(job: Job = writeBay) { job(); }
export function relayed(job: Job) { const held = job; save(held); }
export function passed(job: Job) { save(job); }
const jobs: Record<string, Job> = { bay: writeBay, referee: writeReferee };
export function runNamed(name: string) { jobs[name](); }
`,
      "src/match.ts": `import { writeClub, writePlayer, writeReferee } from "./store";
import { save, wrap, later, renamed, again, usually, runNamed, relayed, passed } from "./helper";
import { nextKickoff } from "somewhere-else";
export function clubSave() { save(writeClub); }
export function playerSave() { save(writePlayer); }
export function clubWrap() { wrap(writeClub); }
export function playerWrap() { wrap(writePlayer); }
export function clubLater() { later(writeClub); }
export function playerLater() { later(writePlayer); }
export function clubRenamed() { renamed(writeClub); }
export function playerRenamed() { renamed(writePlayer); }
export function clubAgain() { again(writeClub, 2); }
export function playerAgain() { again(writePlayer, 2); }
export function both() {
  save(writeClub);
  save(writeReferee);
}
export function unknownJob() { save(nextKickoff()); }
export function clubUsually() { usually(writeClub); }
export function usual() { usually(); }
export function byName(name: string) { runNamed(name); }
export function playerOrNext(ready: boolean) { save(ready ? writePlayer : nextKickoff()); }
export function nextOrPlayer() { save(nextKickoff() ?? writePlayer); }
export function playerOrNone(ready: boolean) { save(ready ? writePlayer : undefined); }
export function changedPlayer(late: boolean) {
  let job = writePlayer;
  if (late) job = nextKickoff();
  save(job);
}
export function nextRelayed() { relayed(nextKickoff()); }
export function playerRelayed() { relayed(writePlayer); }
export function memberRelayed(kit: { job: () => Promise<void> }) { relayed(kit.job); }
export function playerPassed() { passed(writePlayer); }
`,
    });
  }, 60_000);
  afterAll(() => scan.done());

  it.each(["Save", "Wrap", "Later", "Renamed", "Again"])("stays with the caller that hands it over (%s)", (how) => {
    expect(effectsOf(scan, `club${how}`)).toEqual(["clubs INFERRED"]);
    expect(effectsOf(scan, `player${how}`)).toEqual(["players INFERRED"]);
  });

  it("counts every call of a caller that calls the helper twice", () => {
    expect(effectsOf(scan, "both")).toEqual(["clubs INFERRED", "referees INFERRED"]);
  });

  it("is a guess for a caller whose argument is unknown or left out", () => {
    expect(effectsOf(scan, "usual")).toEqual(["clubs AMBIGUOUS"]);
    expect(effectsOf(scan, "clubUsually")).toEqual(["clubs INFERRED"]);
    expect(effectsOf(scan, "unknownJob")).toEqual(["clubs AMBIGUOUS", "players AMBIGUOUS", "referees AMBIGUOUS"]);
  });

  it.each(["playerOrNext", "nextOrPlayer", "changedPlayer"])("is a guess where a part of the argument is unknown (%s)", (symbol) => {
    expect(effectsOf(scan, symbol)).toEqual(["clubs AMBIGUOUS", "players INFERRED", "referees AMBIGUOUS"]);
  });

  it("is a fact where the rest of the argument is no function", () => {
    expect(effectsOf(scan, "playerOrNone")).toEqual(["players INFERRED"]);
  });

  it("asks each caller of a function that hands its parameter on", () => {
    expect(effectsOf(scan, "nextRelayed")).toEqual(["clubs AMBIGUOUS", "players AMBIGUOUS", "referees AMBIGUOUS"]);
    expect(effectsOf(scan, "memberRelayed")).toEqual(["clubs AMBIGUOUS", "players AMBIGUOUS", "referees AMBIGUOUS"]);
    expect(effectsOf(scan, "playerRelayed")).toEqual(["players INFERRED"]);
    // Whether an unknown caller has it run another function is not known either; that every known one does not, is.
    expect(effectsOf(scan, "relayed")).toEqual(["clubs AMBIGUOUS", "players INFERRED", "referees AMBIGUOUS"]);
    expect(effectsOf(scan, "passed")).toEqual(["players INFERRED"]);
    expect(throwsOf(scan, "relayed")).toEqual(["PlayerOffside"]);
  });

  it("keeps what the helper chooses from its own table", () => {
    expect(effectsOf(scan, "byName").map((e) => e.split(" ")[0])).toEqual(["bays", "referees"]);
  });

  it("keeps the helper's own row: all it may run", () => {
    expect(effectsOf(scan, "save").map((e) => e.split(" ")[0])).toEqual(["clubs", "players", "referees"]);
  });

  it("throws only what the caller's own function throws", () => {
    expect(throwsOf(scan, "clubSave")).toEqual(["ClubOffside"]);
    expect(throwsOf(scan, "playerSave")).toEqual(["PlayerOffside"]);
    expect(throwsOf(scan, "clubRenamed")).toEqual(["ClubOffside"]);
    expect(throwsOf(scan, "both")).toEqual(["ClubOffside", "RefereeOffside"]);
  });
});

describe("a virtual method handed to a helper", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles({
      "League.csproj": `<Project Sdk="Microsoft.NET.Sdk.Web"><ItemGroup><PackageReference Include="Dapper" Version="2.0.0" /></ItemGroup></Project>`,
      "Store.cs": `using System; using System.Data; using Dapper;
namespace League.Data;
public static class Pages { public static void Fill(Action job) { job(); } }
public class SquadStore {
  protected readonly IDbConnection db;
  public virtual void Load() { db.Execute("INSERT INTO squads (name) VALUES ('a')"); }
  public void Page() { Pages.Fill(Load); }
}
public class YouthStore : SquadStore {
  public override void Load() { db.Execute("INSERT INTO youths (name) VALUES ('a')"); }
}
public class BayStore {
  private readonly IDbConnection db;
  public void Tow() { db.Execute("INSERT INTO bays (name) VALUES ('a')"); }
  public void Page() { Pages.Fill(Tow); }
}
`,
    });
  }, 60_000);
  afterAll(() => scan.done());

  it("never says the base class's call runs another class's method, and says of an override no more than a guess", () => {
    const base = effectsOf(scan, "SquadStore.Page");
    expect(base).toContain("squads INFERRED");
    expect(base.some((e) => e.startsWith("bays"))).toBe(false);
    expect(base).not.toContain("youths INFERRED");
    expect(effectsOf(scan, "BayStore.Page")).toEqual(["bays INFERRED"]);
  });
});

describe("a function handed to the method of an interface", () => {
  it("runs in the implementing methods for the caller that hands it over, not for the others", async () => {
    const scan = await scanFiles({
      "package.json": `{ "name": "league", "dependencies": { "pg": "8.0.0" } }`,
      "src/store.ts": `import { Pool } from "pg";
const pool = new Pool();
${["Club", "Player", "Bay"].map(table).join("")}`,
      "src/ledger.ts": `export interface Ledger { save(job: () => Promise<void>): void; }
export abstract class SharedLedger implements Ledger { abstract save(job: () => Promise<void>): void; }
export class PaperLedger extends SharedLedger { save(job: () => Promise<void>): void { job(); } }
export class QuickLedger implements Ledger { save(job: () => Promise<void>): void { job(); } }
`,
      "src/match.ts": `import { writeClub, writePlayer, writeBay } from "./store";
import type { Ledger } from "./ledger";
import { QuickLedger } from "./ledger";
import { nextKickoff } from "somewhere-else";
export function clubSave(ledger: Ledger) { ledger.save(writeClub); }
export function playerSave(ledger: Ledger) { ledger.save(writePlayer); }
export function baySave(ledger: QuickLedger) { ledger.save(writeBay); }
export function unknownSave(ledger: Ledger) { ledger.save(nextKickoff()); }
`,
    });
    const names = (symbol: string): string[] => effectsOf(scan, symbol).map((e) => e.split(" ")[0]!);
    expect(names("clubSave")).toEqual(["clubs"]);
    expect(names("playerSave")).toEqual(["players"]);
    expect(names("baySave")).toEqual(["bays"]);
    expect(effectsOf(scan, "unknownSave").every((e) => e.endsWith(" AMBIGUOUS"))).toBe(true);
  });
});
