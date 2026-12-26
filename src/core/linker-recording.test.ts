/** A run of the linker written down is that run: its parts are whole, it can be run again, and writing it changes nothing. */
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import type { FileAnalysis } from "../types/analysis.js";
import { tempTree } from "./files-testkit.js";
import { leagueAnalyses, leagueInput, linkAsAnalyzer, RECORDING, recordingsIn, recordRun } from "./linker-project-testkit.js";
import { linesOf, readRecording } from "./linker-replay-testkit.js";
import { recorded } from "./linker-recording.js";
import { EXTRACTOR_VERSION } from "./manifest.js";
import { scanFiles } from "./scan-testkit.js";
import { linkProject } from "./symbol-linker.js";

/** Turns recording on for the running test and names the folder it goes to. */
function record(): string {
  const folder = tempTree("clarifydoc-linker-recording-", {});
  vi.stubEnv(RECORDING, folder);
  return folder;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("a recorded run of the linker", () => {
  let analyses: FileAnalysis[];
  let expected: string;
  let ofTheLinker: string;
  beforeAll(async () => {
    analyses = await leagueAnalyses();
    expected = JSON.stringify(linkAsAnalyzer(leagueInput(analyses)));
    ofTheLinker = JSON.stringify(linkProject(leagueInput(analyses)));
  }, 60_000);

  it("is a folder of whole parts, and the run gives what it gives without", () => {
    const folder = record();
    expect(JSON.stringify(linkAsAnalyzer(leagueInput(analyses)))).toBe(expected);
    const recording = recordingsIn(folder)[0]!;
    const { meta } = readRecording(recording);
    expect(meta).toMatchObject({ format: 1, engine: EXTRACTOR_VERSION, testDirectories: [], wants: { attributeWrites: true, libraryTypes: true } });
    expect(meta.languages).toEqual(["cpp", "csharp", "go", "javascript", "ruby", "rust", "typescript"]);
    const parts = readdirSync(recording, { recursive: true }).map((name) => String(name).replaceAll("\\", "/"));
    expect(parts).toEqual(expect.arrayContaining(["sub-projects.json", "packages.json", "plugin-facts.json", "output.json", "times.json"]));
    const lists = parts.filter((name) => name.endsWith(".ndjson")).map((name) => name.slice(0, -".ndjson".length));
    expect(meta.lines).toEqual(Object.fromEntries(lists.map((name) => [name, [...linesOf(recording, name)].length])));
    expect(meta.lines).toMatchObject({ analyses: analyses.length, "links-13-rows": (JSON.parse(ofTheLinker) as { links: unknown[] }).links.length });
  });

  it("holds the input as the caller had it, and the input gives the recorded output", () => {
    const { input, output, links } = readRecording(recordRun(leagueInput([...analyses].reverse())));
    expect(JSON.stringify(input.analyses)).toBe(JSON.stringify([...analyses].reverse()));
    expect(JSON.stringify(output)).toBe(ofTheLinker);
    expect(JSON.stringify(linkProject(input))).toBe(ofTheLinker);
    expect(JSON.stringify(links)).toBe(JSON.stringify((JSON.parse(expected) as { links: unknown[] }).links));
  });

  it("names a package list only where the input does", () => {
    const { packages: _, ...input } = leagueInput(analyses);
    expect(readRecording(recordRun(input)).input).not.toHaveProperty("packages");
  });

  it("is one folder for one input, and another for another", () => {
    const folder = record();
    linkAsAnalyzer(leagueInput(analyses));
    linkAsAnalyzer(leagueInput(structuredClone(analyses)));
    expect(recordingsIn(folder)).toHaveLength(1);
    linkAsAnalyzer({ ...leagueInput(analyses), testDirectories: ["garage"] });
    expect(recordingsIn(folder)).toHaveLength(2);
  });

  it("is dropped, with a word, when it cannot be written: the run goes on", () => {
    const folder = tempTree("clarifydoc-linker-recording-", { "a-file": "" });
    vi.stubEnv(RECORDING, join(folder, "a-file"));
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(JSON.stringify(linkAsAnalyzer(leagueInput(analyses)))).toBe(expected);
    expect(said.mock.calls.map(([text]) => String(text).split(": ").slice(0, 2).join(": "))).toEqual([`${RECORDING}: a run of the symbol linker is not recorded`]);
  });

  it("is dropped when the run throws", () => {
    const folder = record();
    expect(() => recorded({ ...leagueInput(analyses), analyses, pendingLinks: [] }, () => { throw new Error("no whistle"); })).toThrow("no whistle");
    expect(recordingsIn(folder)).toEqual([]);
  });
});

it("a scan writes its run of the linker down", async () => {
  const folder = record();
  const scan = await scanFiles({ "club.ts": "export function sign() {}\n", "match.ts": 'import { sign } from "./club";\nexport function kickOff() { sign(); }\n' });
  onTestFinished(scan.done);
  const { input, output } = readRecording(recordingsIn(folder)[0]!);
  expect(input.analyses.map((a) => a.filePath).sort()).toEqual(["club.ts", "match.ts"]);
  expect(output.links).toContainEqual(expect.objectContaining({ sourceSymbol: "kickOff", targetFile: "club.ts", targetSymbol: "sign" }));
});

it("nothing is written with recording off", () => {
  vi.stubEnv(RECORDING, undefined);
  const watches: unknown[] = [];
  recorded({ analyses: [], packageKeys: [], testDirectories: [], pendingLinks: [] }, (watch) => watches.push(watch));
  expect(watches).toEqual([undefined]);
});
