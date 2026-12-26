import { execFileSync, spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { tempTree } from "./files-testkit.js";

const script = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts", "check-text-cuts.mjs");

/** Runs the check over files, one per source, with an optional allow-list; its exit status and the rule per reported file. */
function check(sources: Record<string, string>, allow: Record<string, string> = {}): { status: number | null; report: string; found: string[] } {
  const dir = tempTree("text-cuts-", { ...sources, "allow.json": JSON.stringify(allow) });
  const run = spawnSync("node", [script, dir, join(dir, "allow.json")], { encoding: "utf8" });
  return { status: run.status, report: run.stderr, found: [...run.stderr.matchAll(/^(\S+\.ts):(\d+) {2}(cut|json) {2}/gm)].map((m) => `${m[1]}:${m[2]} ${m[3]}`) };
}

/** One file per line of code. */
const files = (lines: readonly string[]): Record<string, string> => Object.fromEntries(lines.map((line, i) => [`club${String(i).padStart(2, "0")}.ts`, line]));

describe("check-text-cuts", () => {
  // It parses the sources: seconds on a loaded machine.
  it("passes on the sources as they are", () => {
    expect(execFileSync("node", [script], { encoding: "utf8" })).toContain("no half character");
  }, 60_000);

  it("fails on a text cut at a limit, however the limit is written", () => {
    const lines = [
      "export const short = (name: string) => name.slice(0, 80);",
      "export const short = (name: string) => `${name.trim().substring(0, 197)}…`;",
      "const LONGEST = 60;\nexport const short = (name: string) => name.slice(0, LONGEST);",
      "export const short = (name: string, max: number) => name.slice(0, max);",
      "export const card = (line: string) => line.slice(7, 72);",
      "export const window = (text: string, at: number) => text.slice(at, at + 200);",
      "export const short = (club: { name: string }) => ({ name: club.name!.slice(0, 40) });",
      "export const short = (name: string, maxWidth: number) => name.slice(0, maxWidth);",
      "export const short = (name: string) => name.substr(0, 110);",
      "export const from = (name: string, at: number) => name.substr(at, 40);",
    ];
    const run = check(files(lines));
    expect(run.status).toBe(1);
    expect(run.found).toEqual(lines.map((line, i) => `club0${i}.ts:${line.split("\n").length} cut`));
    expect(run.report).toContain("use cutText");
  });

  it("fails on JSON read by hand", () => {
    const run = check({ "garage.ts": 'import { readFileSync } from "fs";\nexport const car = JSON.parse(readFileSync("car.json", "utf8"));\n' });
    expect(run).toMatchObject({ status: 1, found: ["garage.ts:2 json"] });
    expect(run.report).toContain("use parseJson");
    const other = check(files(["export const cars = (rows: string[]) => rows.map(JSON.parse);", "export const car = async (res: Response) => ({ ...(await res.json()) });"]));
    expect(other.found).toEqual(["club00.ts:1 json", "club01.ts:1 json"]);
  });

  it("passes a list, a digest, a date, a look, a mended card, a place the code found, tests and the helper itself", () => {
    const run = check({
      ...files([
        "export const first = (clubs: string[]) => clubs.slice(0, 20);",
        "export const first = (clubs: readonly string[] | undefined, all = clubs?.filter(Boolean)) => clubs!.filter(Boolean).slice(0, 20);",
        "export const first = (text: string) => { const rows = text.split(','); return rows.slice(0, 20); };",
        'export const id = (hash: import("crypto").Hash) => hash.digest("hex").slice(0, 16);',
        "export const day = (at: Date) => at.toISOString().slice(0, 10);",
        "export const at = (commit: string) => commit.slice(0, 12);",
        "export const isCup = (text: string) => /cup/.test(text.slice(0, 4096));",
        "export const isCup = (text: string) => text.slice(0, 4096).includes('cup');",
        "export const card = (line: string) => wholeText(line.slice(7, 72));",
        "export const head = (text: string, close: number) => text.slice(1, close);",
        "const OPEN = 'cup(';\nexport const args = (text: string, at: number) => text.slice(0, at + OPEN.length);",
        "export const initial = (name: string) => name.slice(0, 1);",
        "export const row = (club: { json(rows: string[]): string }) => club.json(['cup']);",
      ]),
      "club.test.ts": "expect(name.slice(0, 80)).toBe(JSON.parse(text));",
      "core/cut-text.ts": "export const parseJson = (text: string) => JSON.parse(text.slice(0, 80));",
    });
    expect(run.report).toBe("");
    expect(run.status).toBe(0);
  });

  it("does not take a name for a list when the file also uses it for a text", () => {
    const run = check({ "club.ts": "export const a = (rows: string[]) => rows.slice(0, 20);\nexport const b = (rows: string) => rows.slice(0, 20);\n" });
    expect(run.found).toEqual(["club.ts:1 cut", "club.ts:2 cut"]);
  });

  it("honours the allow-list, one entry for each call written the same way in a file", () => {
    const source = "export const isCup = (text: string) => { const head = text.slice(0, 4096); return CUP.test(head); };\n";
    const allow = { "league/club.ts:cut:text.slice(0, 4096)": "only looked at" };
    expect(check({ "league/club.ts": source + source }, allow).status).toBe(0);
    expect(check({ "league/match.ts": source }, allow).found).toEqual(["league/match.ts:1 cut"]);
  });

  it("fails on an entry without a reason, and on one nothing needs", () => {
    const key = "club.ts:cut:name.slice(0, 80)";
    const source = { "club.ts": "export const short = (name: string) => name.slice(0, 80);" };
    expect(check(source, { [key]: "" })).toMatchObject({ status: 1, found: ["club.ts:1 cut"] });
    const run = check({ "club.ts": "export const name = 1;" }, { [key]: "only looked at" });
    expect(run.status).toBe(1);
    expect(run.report).toContain(`nothing needs any more, remove it: ${JSON.stringify(key)}`);
  });
});
