/** Each call the linker resolves from scratch, written down with what it reads: it can be resolved again from that and the indexes alone. */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import type { FileAnalysis } from "../types/analysis.js";
import { tempTree } from "./files-testkit.js";
import { analysesOf, leagueAnalyses, leagueInput, RECORDING, recordingsIn, recordRun } from "./linker-project-testkit.js";
import { recorded, type RecordedRun } from "./linker-recording.js";
import { readList, readRecording, replayRuns } from "./linker-replay-testkit.js";
import { scanFiles } from "./scan-testkit.js";
import { linkProject } from "./symbol-linker.js";

const runsOf = (folder: string): RecordedRun[] => readList<RecordedRun>(folder, "runs");

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("the runs of the call resolution", () => {
  let analyses: FileAnalysis[];
  beforeAll(async () => {
    analyses = await leagueAnalyses();
  }, 60_000);

  it("give the recorded links again on the indexes alone", () => {
    const folder = recordRun(leagueInput(analyses));
    expect(runsOf(folder).filter((r) => r.link).length).toBeGreaterThan(20);
    expect(replayRuns(readRecording(folder))).toEqual([]);
  });

  it("are numbered in the order they start, those after the loop too, and state their call by its place", () => {
    const folder = recordRun(leagueInput(analyses));
    const runs = runsOf(folder);
    expect(runs.map((r) => r.n)).toEqual(runs.map((_, i) => i));
    const { meta } = readRecording(folder);
    // A function handed on as a value is resolved where the call that runs it is known.
    expect(meta.runs["09-values"]).toBeGreaterThan(meta.runs["03-loop"]!);
    expect(meta.runs["13-rows"]).toBe(runs.length);
    const loop = runs.slice(0, meta.runs["03-loop"]);
    const club = analyses.findIndex((a) => a.filePath === "web/club.ts");
    expect(loop.find((r) => r.file === "web/club.ts" && r.symbol === "sellClub")).toMatchObject({ at: `${club}.functions.1.calls.0`, link: { targetSymbol: "signClub", strategy: "direct" } });
    // Made by the linker, so the call stands there itself.
    expect(runs.slice(meta.runs["03-loop"]).some((r) => r.at === undefined && r.call?.name === "sellClub")).toBe(true);
  });

  it("have other numbers when the loop takes the files in another order, and give the same links", () => {
    const [inOrder, backwards] = [undefined, analyses.map((_, i) => i).reverse()].map((loopOrder) => recordRun({ ...leagueInput(analyses), loopOrder }));
    const [a, b] = [runsOf(inOrder!), runsOf(backwards!)];
    expect(a[0]!.file).not.toBe(b[0]!.file);
    const unnumbered = (runs: RecordedRun[]): string[] => runs.map((r) => JSON.stringify({ ...r, n: 0 })).sort();
    expect(unnumbered(b)).toEqual(unnumbered(a));
    expect(readList(backwards!, "links-03-loop")).toEqual(readList(inOrder!, "links-03-loop"));
    expect(replayRuns(readRecording(backwards!))).toEqual([]);
  });

  it("hold the calls resolved on their way: those have no number", async () => {
    // The factory's member is asked for while the call through it is resolved.
    const folder = recordRun({
      analyses: await analysesOf({
        "store.ts": "export class Store { load() {} }\nexport function openStore(): Store { return new Store(); }\n",
        "page.ts": 'import { openStore } from "./store";\nexport function show() { const store = openStore(); store.load(); }\n',
      }),
      packageKeys: [],
      testDirectories: [],
    });
    expect(runsOf(folder).filter((r) => r.symbol === "show").map((r) => [r.at!.split(".").slice(1).join("."), r.link?.targetSymbol])).toEqual([
      ["functions.0.calls.0", "openStore"],
      ["functions.0.calls.1", "Store.load"],
    ]);
  });

  it("say which file wrote the type of their receiver where a base class is handed it", async () => {
    const recordings = tempTree("clarifydoc-linker-recording-", {});
    vi.stubEnv(RECORDING, recordings);
    const scan = await scanFiles({
      "App.csproj": '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>',
      "Store/IStore.cs": "namespace League.Store;\npublic interface IStore<T> { T All(); }\npublic class Store<T> : IStore<T> { public T All() { return default; } }\n",
      "Clubs/IClubStore.cs": "namespace League.Clubs;\nusing League.Store;\npublic interface IClubStore : IStore<Club> { }\npublic class ClubStore : Store<Club>, IClubStore { }\npublic class Club { }\n",
      "Api/BaseController.cs": "using Microsoft.AspNetCore.Mvc;\nusing League.Store;\nnamespace League.Api;\npublic abstract class BaseController<T> : ControllerBase {\n  private readonly IStore<T> _store;\n  protected BaseController(IStore<T> store) { _store = store; }\n  [HttpGet]\n  public T GetAll() { return _store.All(); }\n}\n",
      "Api/ClubController.cs": 'using Microsoft.AspNetCore.Mvc;\nusing League.Clubs;\nnamespace League.Api;\n[Route("api/clubs")]\npublic class ClubController : BaseController<Club> {\n  public ClubController(IClubStore clubStore) : base(clubStore) { }\n}\n',
    });
    onTestFinished(scan.done);
    vi.unstubAllEnvs();
    const folder = recordingsIn(recordings)[0]!;
    const runs = runsOf(folder);
    expect(runs.filter((r) => r.written).map((r) => [r.written, r.link?.targetSymbol])).toEqual([["Api/ClubController.cs", "Store.All"]]);
    expect(replayRuns(readRecording(folder))).toEqual([]);
    // Only what is written down makes the replay right.
    writeFileSync(join(folder, "runs.ndjson"), runs.map((r) => `${JSON.stringify({ ...r, written: undefined })}\n`).join(""));
    expect(replayRuns(readRecording(folder))).toHaveLength(1);
  });

  it("say which calls are being resolved around them where an argument is typed by the call that makes it", async () => {
    const folder = recordRun({
      analyses: await analysesOf({
        "Hub.cs": "namespace League;\npublic class Match { }\npublic class Outcome { public Outcome() { } }\npublic class Outcome<T> {\n  public Outcome(T won) { }\n  public Outcome(string reason) { }\n}\npublic class Hub {\n  public void Build(Line line) { var built = new Outcome<Match>(line.Next()); }\n}\n",
      }),
      packageKeys: [],
      testDirectories: [],
    });
    const typing = runsOf(folder).filter((r) => r.resolving);
    // Once for each constructor the argument is held against.
    expect(typing.map((r) => [r.symbol, r.link, r.resolving!.length])).toEqual([["Hub.Build", null, 1], ["Hub.Build", null, 1]]);
    expect(replayRuns(readRecording(folder))).toEqual([]);
  });

  it("are not written down where one rests on more than it says", () => {
    const recordings = tempTree("clarifydoc-linker-recording-", {});
    vi.stubEnv(RECORDING, recordings);
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    const input = { ...leagueInput(analyses), analyses, pendingLinks: [] };
    const { links } = recorded(input, (watch) => {
      const run = watch!.run!.bind(watch);
      watch!.run = (told) => run({ ...told, unrepeatable: told.n === 3 });
      return linkProject(input, {}, watch);
    });
    expect(links).toEqual(linkProject(input).links);
    expect(said).toHaveBeenCalledTimes(1);
    expect(recordingsIn(recordings)).toEqual([]);
  });
});
