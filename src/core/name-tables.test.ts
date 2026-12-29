import { execFileSync, spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { tempTree } from "./files-testkit.js";

const script = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts", "check-name-tables.mjs");

/** Runs the check over files of src/core, with an optional allow-list; its exit status and the rule per reported file. */
function check(sources: Record<string, string>, allow: Record<string, string> = {}): { status: number | null; report: string; found: string[] } {
  const placed = Object.fromEntries(Object.entries(sources).map(([path, text]) => [`src/core/${path}`, text]));
  const dir = tempTree("name-tables-", { ...placed, "allow.json": JSON.stringify(allow) });
  const run = spawnSync("node", [script, dir, join(dir, "allow.json")], { encoding: "utf8" });
  return { status: run.status, report: run.stderr, found: [...run.stderr.matchAll(/^src\/core\/(\S+\.ts):(\d+) {2}(\w+) {2}/gm)].map((m) => `${m[1]}:${m[2]} ${m[3]}`) };
}

/** One file per source. */
const files = (sources: readonly string[]): Record<string, string> => Object.fromEntries(sources.map((text, i) => [`club${String(i).padStart(2, "0")}.ts`, text]));

const TABLE = 'const LEAGUES: Record<string, string> = { cup: "Cup" };\n';

describe("check-name-tables", () => {
  // It parses the sources: seconds on a loaded machine.
  it("passes on the sources as they are", () => {
    expect(execFileSync("node", [script], { encoding: "utf8" })).toContain("asked for its own entries");
  }, 60_000);

  it("fails on a constant table read by a name, however the table is written", () => {
    const sources = [
      `${TABLE}export const of = (name: string) => LEAGUES[name];`,
      `${TABLE}export const of = (name: string) => LEAGUES[name.toLowerCase()]!;`,
      'const LEAGUES: Readonly<Partial<Record<string, string>>> = Object.freeze({ cup: "Cup" });\nexport const of = (name: string) => LEAGUES[name];',
      'const LEAGUES: { [name: string]: string } = { cup: "Cup" };\nexport const of = (name: string) => LEAGUES[name];',
      "export const of = (rows: string[][], name: string) => {\n  const byName = Object.fromEntries(rows); return byName[name]; };",
      "const byFile = new Map<string, Record<string, string>>();\nexport const of = (file: string, name: string) => byFile.get(file)?.[name];",
      "export const of = (byFile: string, name: string) => {\n  const all: Map<string, Record<string, string>> = load(byFile); const own = all.get(byFile); return own?.[name]; };",
    ];
    const run = check(files(sources));
    expect(run.status).toBe(1);
    expect(run.found).toEqual(sources.map((_, i) => `club0${i}.ts:2 read`));
    expect(run.report).toContain("use ownValue");
  });

  it("fails on a table another file gives, under the name it is imported as", () => {
    const run = check({ "leagues.ts": `export ${TABLE}`, "club.ts": 'import { LEAGUES as ALL } from "./leagues.js";\nexport const of = (name: string) => ALL[name];' });
    expect(run.found).toEqual(["club.ts:2 read"]);
  });

  it("fails on `in`, on a table that starts as `{}`, and on a field declared as a table", () => {
    const run = check({
      "a.ts": `${TABLE}export const has = (name: string) => name in LEAGUES;`,
      "b.ts": "export function count(names: string[]) {\n  const seen: Record<string, number> = {};\n  for (const name of names) seen[name] = (seen[name] ?? 0) + 1;\n  return seen;\n}",
      "c.ts": "export function group(names: string[]) {\n  const all: Record<string, string[]> = {};\n  for (const name of names) (all[name] ??= []).push(name);\n  return all;\n}",
      "d.ts": "export interface Club { nicknames?: Record<string, string> }\nexport const of = (club: Club, name: string) => club.nicknames?.[name];",
    });
    expect(run.found).toEqual(["a.ts:2 in", "b.ts:2 filled", "c.ts:2 filled", "d.ts:2 field"]);
  });

  it("fails on a field declared as a table that a local holds, and passes a local that holds another value", () => {
    const NICKNAMES = "export interface Club { nicknames?: Record<string, string>; players: string[] }\n";
    const run = check({
      "a.ts": `${NICKNAMES}export const of = (club: Club, name: string) => { const known = club?.nicknames; return known?.[name]; };`,
      "b.ts": `${NICKNAMES}export const of = (club: Club, name: string) => { const known = club.nicknames!; return name in known; };`,
      "c.ts": `${NICKNAMES}export const of = (club: Club, at: number) => { const known = club.players; return known[at]; };`,
      "d.ts": `${NICKNAMES}export const of = (club: Club, name: string) => { const known = club.nicknames; return ownValue(known, name); };`,
    });
    expect(run.found).toEqual(["a.ts:2 read", "b.ts:2 in"]);
  });

  it("tells a table from a list of the same name by the field it is read from", () => {
    const TYPES = "export interface Club { names?: Record<string, string> }\nexport interface Cup { names: string[] }\nexport interface Match { club?: Club; cup: Cup }\n";
    const run = check({
      "a.ts": `${TYPES}export const of = (match: Match, name: string) => match.club?.names?.[name];`,
      "b.ts": `${TYPES}export const of = (match: Match, name: string) => { const known = match.club?.names; return known?.[name]; };`,
      "c.ts": `${TYPES}export const of = (match: Match, at: number) => match.cup.names[at];`,
    });
    expect(run.found).toEqual(["a.ts:4 field", "b.ts:4 read"]);
  });

  it("tells the type of a name that a table is read from by its declaration, or by the field that it is set from", () => {
    const TYPES = "export interface Club { names?: Record<string, string> }\nexport interface Cup { names: string[] }\nexport interface Match { club: Club; cup: Cup }\n";
    const run = check({
      "a.ts": `${TYPES}export const of = (club: Club, name: string) => club.names?.[name];`,
      "b.ts": `${TYPES}export const of = (match: Match, name: string) => { const club = match.club; return club.names?.[name]; };`,
      "c.ts": `${TYPES}export const of = (cup: Cup, at: number) => cup.names[at];`,
      "d.ts": `${TYPES}export const of = (match: Match, at: number) => { const cup = match.cup; return cup.names[at]; };`,
    });
    expect(run.found).toEqual(["a.ts:4 field", "b.ts:4 field"]);
  });

  it("reads a type past the `undefined` and the `null` beside it", () => {
    const TYPES = "export interface Club { names?: Record<string, string> }\nexport interface Cup { names: string[] }\nexport interface Match { club: Club | undefined; guest: null | Club; cup: Cup | null }\n";
    const run = check({
      "a.ts": `${TYPES}export const of = (match: Match, name: string) => match.club?.names?.[name];`,
      "b.ts": `${TYPES}export const of = (match: Match, name: string) => match.guest?.names?.[name];`,
      "c.ts": `${TYPES}export const of = (club: Club | undefined, name: string) => club?.names?.[name];`,
      "d.ts": `${TYPES}export const of = (match: Match, at: number) => match.cup?.names[at];`,
    });
    expect(run.found).toEqual(["a.ts:4 field", "b.ts:4 field", "c.ts:4 field"]);
  });

  it("passes a written key, a write, a Map, a list, a shadowing name, a field that is also a list, and own look-ups", () => {
    const run = check(
      files([
        `${TABLE}export const cup = LEAGUES["cup"];`,
        `${TABLE}const CUP = "cup";\nexport const cup = LEAGUES[CUP];`,
        `${TABLE}export const of = (id: string) => LEAGUES[\`league:\${id}\`];`,
        "export const fill = (names: string[]) => { const out: Record<string, number> = {}; for (const name of names) out[name] = 1; return out; };",
        "export function count(names: string[]) { const seen: Record<string, number> = Object.create(null); for (const name of names) seen[name] = (seen[name] ?? 0) + 1; return seen; }",
        'const LEAGUES = new Map([["cup", "Cup"]]);\nexport const of = (name: string) => LEAGUES.get(name);',
        "const LEAGUES: string[] = [];\nexport const of = (at: number) => LEAGUES[at];",
        `${TABLE}export const of = (LEAGUES: string[], at: number) => LEAGUES[at];`,
        "export interface Club { players: Record<string, string> }\nexport interface Match { players: string[] }\nexport const of = (match: Match, at: number) => match.players[at];",
        `${TABLE}export const of = (name: string) => ownValue(LEAGUES, name) ?? Object.hasOwn(LEAGUES, name);`,
      ]),
    );
    expect(run.report).toBe("");
    expect(run.status).toBe(0);
  });

  it("honours the allow-list, and fails on an entry without a reason or one nothing needs", () => {
    const source = { "club.ts": `${TABLE}export const of = (name: string) => LEAGUES[name];` };
    const key = "src/core/club.ts:read:LEAGUES[name]";
    expect(check(source, { [key]: "the name is one of three" }).status).toBe(0);
    expect(check(source, { [key]: "" })).toMatchObject({ status: 1, found: ["club.ts:2 read"] });
    const run = check({ "club.ts": "export const name = 1;" }, { [key]: "the name is one of three" });
    expect(run.status).toBe(1);
    expect(run.report).toContain(`nothing needs any more, remove it: ${JSON.stringify(key)}`);
  });
});
