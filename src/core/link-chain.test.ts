/** The steps after the linker join its links, take out what nothing reaches, and leave what a recording says they do. */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { FileAnalysis, SymbolLink } from "../types/analysis.js";
import { linkChain } from "./link-chain.js";
import { analysesOf, CHAIN_FILES, recordRun } from "./linker-project-testkit.js";
import type { RecordedState } from "./linker-recording.js";
import { readJson, readList, readRecording, replayOutput, replaySteps } from "./linker-replay-testkit.js";
import { getProjectTestDirectories, withProjectTestDirectories } from "./test-file-detector.js";

const FILES: Record<string, string> = {
  ...CHAIN_FILES,
  // The pass that joins a declaration with its definition runs before the linker.
  "engine/club.h": `class Club {
public:
  int sell();
};
`,
  "engine/club.cpp": `#include "club.h"
int Club::sell() { return 1; }
`,
};

const said = (link: SymbolLink): string => `${link.sourceFile} ${link.sourceSymbol} > ${link.targetFile} ${link.targetSymbol}`;
const PENDING: SymbolLink = { sourceFile: "engine/club.h", sourceSymbol: "Club.sell", sourceLine: 3, callName: "definition", targetFile: "engine/club.cpp", targetSymbol: "Club.sell", targetLine: 2, confidence: "EXTRACTED", strategy: "header-pair", relation: "reference", navigational: true };
const OLD_ROUTE = "old/routes.js route:GET /old-clubs > old/shop.js sell";
const HANDLED = "league/ClubsController.cs ClubsController.All > handlers/GetClubs.cs GetClubsHandler.Handle";

describe("the steps after the linker", () => {
  let analyses: FileAnalysis[];
  beforeAll(async () => {
    analyses = await analysesOf(FILES);
  }, 60_000);

  it("join the links of earlier passes and of dispatch, and take out the routes nothing reaches with their links", () => {
    const own = structuredClone(analyses);
    const result = linkChain({ analyses: own, packageKeys: [], testDirectories: [], pendingLinks: [PENDING, PENDING] });
    const links = result.links.map(said);
    expect(links).toEqual(expect.arrayContaining([said(PENDING), HANDLED, "old/routes.js route:GET /clubs > old/shop.js sell"]));
    expect(links.filter((link) => link === said(PENDING))).toHaveLength(1);
    expect(links).not.toContain(OLD_ROUTE);
    expect(own.flatMap((a) => a.routes.map((r) => r.path))).toEqual(["/clubs"]);
    expect(result).toMatchObject({ droppedRoutes: 1, dispatchLinks: 1 });
    expect(result).not.toHaveProperty("patches");
  });

  it("take the files in path order, whatever order they come in", async () => {
    const { "league/ClubsController.cs": clubs } = CHAIN_FILES;
    const sorted = await analysesOf({ ...CHAIN_FILES, "league/SeasonController.cs": clubs!.replace("ClubsController", "SeasonController") });
    const linked = (files: FileAnalysis[]) => linkChain({ analyses: files, packageKeys: [], testDirectories: [], pendingLinks: [] });
    const own = structuredClone(sorted).reverse();
    const result = linked(own);
    expect(result.dispatchLinks).toBe(2);
    expect(own.map((a) => a.filePath)).toEqual(sorted.map((a) => a.filePath).reverse());
    expect(result).toEqual(linked(structuredClone(sorted)));
    expect(own.reverse().flatMap((a) => a.routes.map((r) => r.path))).toEqual(["/clubs"]);
  });

  it("take the folders that hold test code from their input, whatever the process has declared", () => {
    const dispatched = (testDirectories: string[]): string[] =>
      linkChain({ analyses: structuredClone(analyses), packageKeys: [], testDirectories, pendingLinks: [] }).links.filter((link) => link.strategy?.startsWith("dispatch:")).map(said);
    expect(dispatched(["handlers"])).toEqual([]);
    withProjectTestDirectories(["handlers"], () => {
      expect(dispatched([])).toEqual([HANDLED]);
      expect(getProjectTestDirectories()).toEqual(["handlers"]);
    });
    // Recorded where the process has declared them too, as in an analysis, and run again where it has not.
    const recording = readRecording(withProjectTestDirectories(["handlers"], () => recordRun({ analyses, packageKeys: [], testDirectories: ["handlers"] })));
    expect([replayOutput(recording), replaySteps(recording)]).toEqual([[], []]);
  });

  it("are recorded one by one, and each can be run again on what the one before left", () => {
    const folder = recordRun({ analyses, packageKeys: [], testDirectories: [] }, [PENDING]);
    const list = (name: string): string[] => readList<SymbolLink>(folder, name).map(said);
    const [linked, merged, live, last] = [list("links-13-rows"), list("links-14-merged"), list("links-15-live"), list("links-16-dispatch")];
    expect(linked).toContain(OLD_ROUTE);
    expect(merged.filter((link) => !linked.includes(link))).toEqual([said(PENDING)]);
    expect(merged.filter((link) => !live.includes(link))).toEqual([OLD_ROUTE]);
    expect(last.filter((link) => !live.includes(link))).toEqual([HANDLED]);
    expect(list("dispatch-links")).toEqual([HANDLED]);
    const [place] = readJson<RecordedState>(folder, "state").droppedRoutes;
    const [line, , route] = place!.split(".").map(Number);
    expect(readRecording(folder).input.analyses[line!]!.routes[route!]!.path).toBe("/old-clubs");
    expect(replayOutput(readRecording(folder))).toEqual([]);
    expect(replaySteps(readRecording(folder))).toEqual([]);
  });

  it("fold a repeated link into the first one: the recording has both as they were found, and can be replayed again and again", async () => {
    const twice = await analysesOf({
      // Two buttons of a form run one method: the resolver of forms finds it twice.
      "garage/GarageForm.dfm": `object GarageForm: TGarageForm
  object WashButton: TButton
    OnClick = WashClick
  end
  object WaxButton: TButton
    OnClick = WashClick
  end
end
`,
      "garage/GarageForm.pas": `unit GarageForm;
interface
type
  TGarageForm = class(TForm)
    WashButton: TButton;
    WaxButton: TButton;
    procedure WashClick(Sender: TObject);
  end;
implementation
procedure TGarageForm.WashClick(Sender: TObject);
begin
end;
end.
`,
    });
    const folder = recordRun({ analyses: twice, packageKeys: [], testDirectories: [] }, [PENDING, { ...PENDING, sourceLine: 5 }]);
    const washed = "garage/GarageForm.dfm <component> > garage/GarageForm.pas TGarageForm.WashClick";
    const places = (name: string): Array<[string, number, number[]]> => readList<SymbolLink>(folder, name).map((link) => [said(link), link.sourceLine, (link.alsoAt ?? []).map((at) => at.line)]);
    expect(places("pending-links")).toEqual([[said(PENDING), 3, []], [said(PENDING), 5, []]]);
    expect(places("dispatch-links")).toEqual([[washed, 3, []], [washed, 6, []]]);
    expect(places("links-16-dispatch")).toEqual(expect.arrayContaining([[said(PENDING), 3, [5]], [washed, 3, [6]]]));
    const recording = readRecording(folder);
    expect([replayOutput(recording), replaySteps(recording), replayOutput(recording)]).toEqual([[], [], []]);
  });

  it.each([
    ["links-13-rows", "14-merged"],
    ["links-14-merged", "15-live"],
    ["links-15-live", "16-dispatch"],
  ])("a list of links changed in the recording (%s) shows in the step after it (%s)", (name, next) => {
    const folder = recordRun({ analyses, packageKeys: [], testDirectories: [] }, [PENDING]);
    const [first, ...rest] = readList<SymbolLink>(folder, name);
    writeFileSync(join(folder, `${name}.ndjson`), [{ ...first!, targetSymbol: "buy" }, ...rest].map((link) => `${JSON.stringify(link)}\n`).join(""));
    const steps = replaySteps(readRecording(folder)).map((text) => text.split(",")[0]);
    expect(new Set(steps)).toEqual(new Set([name.slice("links-".length), next]));
  });
});
