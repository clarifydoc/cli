/** The linker's indexes, written down as tables: whole, in the order lookups meet them, and the same when built again. */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { FileAnalysis } from "../types/analysis.js";
import { analysesOf, leagueAnalyses, leagueInput, recordRun } from "./linker-project-testkit.js";
import { readList, readRecording, replayTables } from "./linker-replay-testkit.js";
import { LINKER_TABLES, placesOf, tableLines } from "./linker-tables.js";
import type { LinkContext } from "./symbol-linker.js";

type Entry = [key: string, value: unknown];
const table = (recording: string, name: string): Entry[] => readList<Entry>(recording, `tables/${name}`);

/** The tables of a context that holds `fields` and nothing else. */
const linesOf = (fields: Partial<Record<keyof LinkContext, unknown>>, places = new Map<object, string>()): Record<string, string[]> =>
  Object.fromEntries(Array.from(tableLines(fields as unknown as LinkContext, places), ([name, lines]) => [name, [...lines]]));

describe("the tables of a recording", () => {
  let analyses: FileAnalysis[];
  let recording: string;
  beforeAll(async () => {
    analyses = await leagueAnalyses();
  }, 60_000);

  it("are those the context names, and a build from the recorded input gives them again", () => {
    recording = recordRun(leagueInput([...analyses].reverse()));
    const written = new Set(readdirSync(join(recording, "tables")).map((name) => name.split(".")[0]));
    expect([...written].sort()).toEqual(Object.entries(LINKER_TABLES).filter(([, kind]) => kind === true).map(([name]) => name).sort());
    expect(replayTables(readRecording(recording))).toEqual([]);
  });

  it("differ when one does", () => {
    recording = recordRun(leagueInput(analyses));
    const path = join(recording, "tables", "classFiles.ndjson");
    const [first, second, ...rest] = readFileSync(path, "utf8").split("\n");
    writeFileSync(path, [second, first, ...rest].join("\n"));
    expect(replayTables(readRecording(recording))).toEqual([expect.stringContaining("tables/classFiles, line 1: ")]);
  });

  it("name a class by its place, also one the linker corrected", () => {
    const reversed = [...analyses].reverse();
    recording = recordRun(leagueInput(reversed));
    const at = (file: string, rest: string): { $at: string } => ({ $at: `${reversed.findIndex((a) => a.filePath === file)}.${rest}` });
    const classAt = new Map(table(recording, "classAt"));
    expect(classAt.get("web/match.ts\0Match")).toEqual(at("web/match.ts", "classes.0"));
    // `Away::Club` of the input: a part written with its namespace.
    expect(classAt.get("engine/club.cpp\0Club")).toEqual(at("engine/club.cpp", "classes.0"));
    expect(JSON.stringify(table(recording, "interfaceImplMap"))).toContain(JSON.stringify(at("web/ledger.ts", "classes.0.methods.0")));
  });
});

it("a class name a file declares twice has the keys of each of the two", async () => {
  const files = {
    "shop/Shop.cs": `namespace Shop
{
  public class Left
  {
    public class Builder { public Builder Name(string n) { return this; } }
  }
  public class Right
  {
    public class Builder { public Builder Name(string n) { return this; } }
  }
}
`,
  };
  const recording = recordRun({ analyses: await analysesOf(files), packageKeys: [], testDirectories: [] });
  const inner = (name: string): string[] => table(recording, `symbolIndex.${name}`).flatMap(([, map]) => (map as { $map: Entry[] }).$map.map(([key]) => key));
  expect(table(recording, "classAt").map(([key]) => key)).not.toContainEqual(expect.stringContaining("@L"));
  expect(table(recording, "classAt.twin").map(([key]) => key)).toEqual(["shop/Shop.cs\0Builder@L5", "shop/Shop.cs\0Builder@L9"]);
  expect(inner("twin")).toEqual(expect.arrayContaining(["Builder@L5.Name", "Builder@L9.Name"]));
  expect(inner("qualified")).toEqual(expect.arrayContaining(["Left.Builder.Name", "Right.Builder.Name"]));
  expect(inner("nestedClasses")).toEqual(["Left.Builder", "Right.Builder"]);
});

describe("a line of a table", () => {
  it("sorts the keys of a record and leaves out one without a value, and keeps the order of a Map and a list", () => {
    const def = { line: 4, file: "club.ts", returnType: undefined, tags: ["b", "a", undefined] };
    expect(linesOf({ symbolIndex: new Map([["club.ts", new Map([["sign", def], ["Club", null]])]]) })).toEqual({
      symbolIndex: ['["club.ts",{"$map":[["sign",{"file":"club.ts","line":4,"tags":["b","a",null]}],["Club",null]]}]'],
    });
    expect(linesOf({ extensionMethods: new Set(["b", "a"]), declaredReferences: new Map([["garage", new Set(["shop", "club"])]]) })).toEqual({
      extensionMethods: ['"b"', '"a"'],
      declaredReferences: ['["garage",["shop","club"]]'],
    });
  });

  it("names a record of the input by its place, wherever it is", () => {
    const method = { name: "sign", calls: [{ name: "check" }] };
    const cls = { name: "Club", methods: [method] };
    const club = { filePath: "club.ts", functions: [], classes: [cls], routes: [], dataSources: [] } as unknown as FileAnalysis;
    const places = placesOf(["match.ts", "club.ts"], [club]);
    expect(places.get(method.calls[0]!)).toBe("1.classes.0.methods.0.calls.0");
    expect(linesOf({ classAt: new Map([["Club", cls]]), injectionMap: new Map([["m", { fn: method }]]) }, places)).toEqual({
      classAt: ['["Club",{"$at":"1.classes.0"}]'],
      injectionMap: ['["m",{"fn":{"$at":"1.classes.0.methods.0"}}]'],
    });
  });

  it("names an entry within another by its key: two of them can hold each other", () => {
    type Side = { name: string; extendedBy?: Side[] };
    const [home, away]: Side[] = [{ name: "Home" }, { name: "Away" }];
    home!.extendedBy = [away!];
    away!.extendedBy = [home!];
    expect(linesOf({ interfaceImplMap: new Map([["h", home], ["a", away]]) })).toEqual({
      interfaceImplMap: ['["h",{"extendedBy":[{"$entry":"a"}],"name":"Home"}]', '["a",{"extendedBy":[{"$entry":"h"}],"name":"Away"}]'],
    });
  });

  it("is none for what no reader could build again", () => {
    class Garage {}
    expect(() => linesOf({ classAt: new Map([["Club", () => 1]]) })).toThrow("a function in a table");
    expect(() => linesOf({ classAt: new Map([["Club", { held: new Garage() }]]) })).toThrow("a Garage in a table");
    const hidden = Object.assign(new Map(), { twin: new Map() });
    expect(linesOf({ classAt: new Map([["Club", hidden]]) })).toEqual({ classAt: ['["Club",{"$map":[]}]'], "classAt.twin": ['["Club",{"$map":[]}]'] });
    expect(() => linesOf({ classAt: new Map([["Club", [hidden]]]) })).toThrow("holds twin");
  });
});
