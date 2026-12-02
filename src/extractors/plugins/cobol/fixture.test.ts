import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { analyze as analyzeProject } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";

// The mainframe fixture project (COBOL + JCL + BMS): what must link, and the decoys that must stay unlinked.
// Its README lists both.
const root = resolve(__dirname, "../../../../test-fixtures/sample-mainframe-league");

describe("test-fixtures/sample-mainframe-league", () => {
  let dir = "";
  let rows: string[] = [];
  let graph: Record<string, string[]> = {};
  let links: Array<{ sourceFile: string; sourceSymbol: string; callName: string; targetLine: number }> = [];
  let screens: Array<{ name: string; navigatesTo?: string[]; invokedBy?: Array<{ filePath: string; symbol: string; line: number }> }> = [];

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "clarifydoc-mainframe-"));
    await analyzeProject({ projectRoot: root, outputDir: dir, lsp: false, gitHistory: false });
    const summary = await loadReportSummary(dir);
    screens = summary.screens ?? [];
    links = summary.symbolLinks;
    graph = summary.componentGraph ?? {};
    rows = summary.symbolLinks
      .filter((l) => l.strategy !== "reference")
      .map((l) => `${l.sourceFile}#${l.sourceSymbol} -${l.callName}-> ${l.targetFile}#${l.targetSymbol} ${l.confidence}`)
      .sort();
  }, 60_000);
  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("links CALL, LINK and XCTL through a literal and a data name with a single VALUE", () => {
    expect(rows).toContain("cbl/LEAGUE01.cbl#MAIN-PARA -CLUBUPD-> cbl/CLUBUPD.cbl#CLUBUPD EXTRACTED");
    expect(rows).toContain("cbl/LEAGUE01.cbl#MAIN-PARA -WS-NEXT-> cbl/CLUBUPD.cbl#CLUBUPD INFERRED");
    expect(rows).toContain("cbl/LEAGUE01.cbl#MAIN-PARA -SQUADLK-> cbl/SQUADLK.cbl#SQUADLK EXTRACTED");
    expect(rows).toContain("cbl/LEAGUE01.cbl#MAIN-PARA -TABLE01-> cbl/TABLE01.cbl#TABLE01 EXTRACTED");
  });

  it("links PERFORM in the program and across COPY, in both directions", () => {
    expect(rows).toContain("cbl/LEAGUE01.cbl#MAIN-PARA -SCORE-PARA-> cbl/LEAGUE01.cbl#SCORE-PARA EXTRACTED");
    expect(rows).toContain("cbl/LEAGUE01.cbl#MAIN-PARA -CHECK-KIT-> cpy/KITBOOK.cpy#CHECK-KIT INFERRED");
    expect(rows).toContain("cpy/KITBOOK.cpy#CHECK-KIT -WARM-UP-> cpy/WARMBOOK.cpy#WARM-UP INFERRED");
    expect(rows).toContain("cpy/KITBOOK.cpy#CHECK-KIT -LOG-KIT-> cbl/LEAGUE01.cbl#LOG-KIT INFERRED");
    expect(rows).toContain("cpy/KITBOOK.cpy#CHECK-KIT -LOG-KIT-> cbl/CLUBUPD.cbl#LOG-KIT INFERRED");
  });

  it("links a JCL step to the program it starts", () => {
    expect(rows).toContain("jcl/MATCHDAY.jcl#STEP01 -LEAGUE01-> cbl/LEAGUE01.cbl#LEAGUE01 EXTRACTED");
    expect(rows).toContain("jcl/MATCHDAY.jcl#STEP04 -CLUBUPD-> cbl/CLUBUPD.cbl#CLUBUPD EXTRACTED");
  });

  it("links SEND and RECEIVE MAP to the map of the named mapset", () => {
    const pitch = rows.filter((r) => r.includes("bms/SQUADM.bms#SQUADM/PITCH"));
    // One link per call name, the SEND and the RECEIVE both name PITCH.
    expect(pitch).toEqual(["cbl/LEAGUE01.cbl#MAIN-PARA -PITCH-> bms/SQUADM.bms#SQUADM/PITCH EXTRACTED"]);
    expect(rows.filter((r) => r.includes("RESERVE/PITCH"))).toEqual([]);
  });

  it("gives a map the program that sends it, and none to a map no program reaches", () => {
    const by = (name: string) => screens.find((s) => s.name === name)?.invokedBy;
    expect(by("SQUADM/PITCH")).toEqual([expect.objectContaining({ filePath: "cbl/LEAGUE01.cbl", symbol: "MAIN-PARA", line: 16 })]);
    expect(by("RESERVE/PITCH")).toBeUndefined();
    expect(by("RESERVE/BENCH")).toEqual([expect.objectContaining({ filePath: "cbl/SUBS01.cbl", symbol: "MAIN-PARA" })]);
  });

  it("makes a map navigate to the maps of the program its program XCTLs to, and only through an XCTL to a program that sends one", () => {
    const pitch = screens.find((s) => s.name === "SQUADM/PITCH");
    // XCTL SUBS01 sends RESERVE/BENCH; XCTL TABLE01 sends nothing; LINK PEEK01 sends RESERVE/LINEUP but returns.
    expect(pitch?.navigatesTo).toEqual(["RESERVE/BENCH"]);
    expect(screens.find((s) => s.name === "RESERVE/BENCH")?.navigatesTo ?? []).toEqual([]);
  });

  it("links a CALL to a nested program and to an ENTRY, and a PERFORM to the paragraph of a nested program's name", () => {
    expect(rows).toContain("cbl/CUPCALL.cbl#MAIN-PARA -REFEREE-> cbl/CUP01.cbl#REFEREE EXTRACTED");
    expect(rows).toContain("cbl/CUPCALL.cbl#MAIN-PARA -WHISTLE-> cbl/CUP01.cbl#WHISTLE EXTRACTED");
    expect(rows).toContain("cbl/CUPCALL.cbl#MAIN-PARA -HALFTIME-> cbl/CUP01.cbl#HALFTIME EXTRACTED");
    expect(rows).toContain("cbl/CUP01.cbl#MAIN-PARA -REFEREE-> cbl/CUP01.cbl#REFEREE EXTRACTED");
    // The paragraph is at line 8; the nested program of the same name starts at line 20.
    expect(links.find((l) => l.callName === "WHISTLE" && l.sourceFile === "cbl/CUP01.cbl" && l.sourceSymbol === "MAIN-PARA")?.targetLine).toBe(8);
    expect(links.find((l) => l.callName === "WHISTLE" && l.sourceFile === "cbl/CUPCALL.cbl")?.targetLine).toBe(20);
    // A paragraph of a nested program is no program.
    expect(rows.filter((r) => r.includes("-BLOW-PARA->"))).toEqual([]);
  });

  it("reads JCL SET symbols, INCLUDE members and the JCLLIB order", () => {
    // `PGM=&PGM1` is CLUBUPD through the SET above it; `PGM=&NOTSET` and the unused `SET SPARE=TABLE01` start nothing.
    expect(rows).toContain("jcl/CUPDAY.jcl#STEP01 -CLUBUPD-> cbl/CLUBUPD.cbl#CLUBUPD EXTRACTED");
    expect(rows.filter((r) => r.startsWith("jcl/CUPDAY.jcl#STEP02") || (r.startsWith("jcl/CUPDAY.jcl#") && r.includes("TABLE01")))).toEqual([]);
    // INCLUDE MEMBER= imports the member, and the order of the libraries picks the procedure.
    expect(graph["jcl/CUPDAY.jcl"]).toEqual(expect.arrayContaining(["inc/GEAR.jcl", "league/test/proclib/LINEUP.prc"]));
    expect(graph["jcl/CUPDAY.jcl"]).not.toContain("league/prod/proclib/LINEUP.prc");
    expect(graph["jcl/PRODDAY.jcl"]).toEqual(["league/prod/proclib/LINEUP.prc"]);
    // The procedure's own steps start their programs.
    expect(rows).toContain("league/prod/proclib/LINEUP.prc#PRODSTEP -LEAGUE01-> cbl/LEAGUE01.cbl#LEAGUE01 EXTRACTED");
  });

  it("leaves the decoys unlinked", () => {
    // A paragraph of that name, and two programs of one name, are no target.
    expect(rows.filter((r) => r.startsWith("cbl/LEAGUE01.cbl#") && (r.includes("-REFPGM->") || r.includes("-TWINPGM->")))).toEqual([]);
    // A program that does not COPY the book; a name two copied books both define.
    expect(rows.filter((r) => r.startsWith("cbl/LONER01.cbl#"))).toEqual([]);
    expect(rows.filter((r) => r.startsWith("cbl/DUAL01.cbl#") && r.includes("-CLEAR-PITCH->"))).toEqual([]);
    // A step named like a program, or running a utility, starts no program of that name.
    expect(rows.filter((r) => r.startsWith("jcl/MATCHDAY.jcl#") && !/#STEP0[14] /.test(r.split(" -")[0]! + " "))).toEqual([]);
    expect(rows.filter((r) => r.includes("-SORT->") || (r.includes("-> cbl/TABLE01.cbl#TABLE01") && r.startsWith("jcl/")))).toEqual([]);
    // The map no mapset of the send holds (BENCH is in RESERVE only).
    expect(rows.filter((r) => r.includes("-BENCH->") && r.startsWith("cbl/LEAGUE01.cbl"))).toEqual([]);
  });
});
