import { describe, it, expect } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { analyze as analyzeProject } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import { pluginFor } from "../../registry.js";
import type { FileAnalysis } from "../../../types/analysis.js";
import { normalizeBms } from "./source.js";

/** A line with its continuation indicator in column 72 (the text padded to column 71). */
const cont = (text: string) => `${text.padEnd(71)}-`;
/** A continuation line: text from column 16. */
const next = (text: string) => `${" ".repeat(15)}${text}`;

async function analyze(src: string, path = "maps/SQUAD.bms"): Promise<FileAnalysis> {
  await pluginFor("bms");
  const pre = pluginFor("bms")!.preprocess!(src, path);
  const p = pre && "sourceText" in pre ? pre : null;
  return extractWithRegex(p?.sourceText ?? src, path, "bms");
}

const SQUAD = [
  "* a comment line with DFHMDI PHANTOM in it",
  cont("SQUAD   DFHMSD TYPE=&&SYSPARM,MODE=INOUT,"),
  next("LANG=COBOL"),
  "PITCH   DFHMDI SIZE=(24,80),LINE=1   remarks DFHMDI GHOST",
  "        DFHMDF POS=(1,1),LENGTH=6,ATTRB=(ASKIP,NORM),INITIAL='Home :'",
  cont("LINEUP  DFHMDF POS=(5,10),LENGTH=12,ATTRB=(UNPROT,FSET),"),
  next("INITIAL='It''s on'"),
  "BENCH   DFHMDI SIZE=(43,80)",
  "        DFHMDF POS=(2,2),LENGTH=0,ATTRB=(DRK,PROT)",
  "        DFHMSD TYPE=FINAL",
  "        END",
].join("\n");

describe("BMS mapsets and maps", () => {
  it("reads each map as an exported SET/MAP function whose span ends at the next map", async () => {
    const a = await analyze(SQUAD);
    expect(a.functions.map((f) => [f.name, f.isExported, f.line, f.endLine, f.calls.length])).toEqual([
      ["SQUAD/PITCH", true, 4, 7, 0],
      ["SQUAD/BENCH", true, 8, 9, 0],
    ]);
    expect(a.imports).toEqual([]);
  });

  it("states each map as a screen, its fields the components, not calls", async () => {
    const a = await analyze(SQUAD);
    const pitch = a.screens!.find((s) => s.name === "SQUAD/PITCH")!;
    expect(pitch.dimensions).toEqual({ width: 80, height: 24 });
    expect(pitch.components.map((c) => c.name)).toEqual(["R1C1", "LINEUP"]);
    const lineup = pitch.components[1]!;
    expect(lineup).toMatchObject({ category: "input", caption: "It's on", position: { left: 10, top: 5, width: 12, height: 1 }, line: 6 });
    expect(lineup.constraints).toEqual({ maxLength: 12 });
    expect(pitch.components[0]).toMatchObject({ category: "display", caption: "Home :", constraints: { maxLength: 6, readOnly: true } });
    const bench = a.screens!.find((s) => s.name === "SQUAD/BENCH")!;
    expect(bench.components[0]).toMatchObject({ visible: false, position: null, origin: { left: 2, top: 2 } });
  });

  it("joins a continuation at column 16 and a literal open at column 71 exactly", () => {
    const head = "A  DFHMDF INITIAL='" + "x".repeat(71 - 19);
    const out = normalizeBms([cont(head), next("cd',LENGTH=3"), "B DFHMDF"]);
    expect(out).toEqual([`${head}cd',LENGTH=3`, "", "B DFHMDF"]);
    expect(normalizeBms([cont("A  DFHMDF POS=(1,1),"), next("LENGTH=3"), "B DFHMDF"])[0]).toBe("A  DFHMDF POS=(1,1),LENGTH=3");
    // Comment lines are empty; columns 73-80 are a sequence field, not text.
    expect(normalizeBms(["* comment", ".* comment", "X DFHMDF".padEnd(72) + "SEQ00001"])).toEqual(["", "", "X DFHMDF"]);
  });

  it("keeps a macro word in a remark or a comment out of the read", async () => {
    const a = await analyze(SQUAD);
    expect(a.functions.some((f) => /PHANTOM|GHOST/.test(f.name))).toBe(false);
  });

  it("is no exported map outside a mapset, and a macro with no label names no map", async () => {
    const a = await analyze(["LOOSE   DFHMDI SIZE=(24,80)", "        DFHMDI SIZE=(24,80)"].join("\n"));
    expect(a.functions.map((f) => [f.name, f.isExported])).toEqual([["LOOSE", false]]);
  });

  it("reads a second mapset of the same file after TYPE=FINAL", async () => {
    const a = await analyze(["ONE DFHMSD TYPE=MAP", "M DFHMDI SIZE=(24,80)", "  DFHMSD TYPE=FINAL", "TWO DFHMSD TYPE=MAP", "M DFHMDI SIZE=(24,80)", "  DFHMSD TYPE=FINAL"].join("\n"));
    expect(a.functions.map((f) => f.name)).toEqual(["ONE/M", "TWO/M"]);
  });
});

describe("BMS review fixes", () => {
  it("joins a long continued statement in linear time", () => {
    const lines = [cont("A  DFHMDF INITIAL='x',")];
    for (let i = 0; i < 40000; i++) lines.push(cont(next(`K${i}=1,`)));
    lines.push(next("LAST=1"));
    const start = Date.now();
    const out = normalizeBms(lines);
    expect(Date.now() - start).toBeLessThan(2000);
    expect(out[0]!.startsWith("A  DFHMDF INITIAL='x',K0=1,K1=1,")).toBe(true);
    expect(out[0]!.endsWith("K39999=1,LAST=1")).toBe(true);
  });

  it("is protected by default, input only with UNPROT or NUM, and takes LENGTH from INITIAL", async () => {
    const a = await analyze(["ONE DFHMSD TYPE=MAP", "M DFHMDI SIZE=(24,80)", "A DFHMDF POS=(1,1),INITIAL='ABC'", "B DFHMDF POS=(2,1),LENGTH=5,ATTRB=(BRT)", "C DFHMDF POS=(3,1),LENGTH=5,ATTRB=(NUM)", "D DFHMDF POS=(4,1),LENGTH=0,INITIAL='XY'"].join("\n"));
    const [x, y, z, w] = a.screens![0]!.components;
    expect(x).toMatchObject({ category: "display", position: { left: 1, top: 1, width: 3, height: 1 } });
    expect(y!.category).toBe("display");
    expect(z!.category).toBe("input");
    // An explicit LENGTH=0 stays an attribute byte.
    expect(w!.position).toBeNull();
  });

  it("keeps the first of two identical SET/MAP pairs the exported map and the later one distinct and unexported", async () => {
    const a = await analyze(["ONE DFHMSD TYPE=MAP", "M DFHMDI SIZE=(24,80)", "M DFHMDI SIZE=(24,80)", "  DFHMSD TYPE=FINAL"].join("\n"));
    expect(a.functions.map((f) => [f.name, f.isExported])).toEqual([["ONE/M", true], ["ONE/M#3", false]]);
    expect(a.screens!.map((x) => x.name)).toEqual(["ONE/M", "ONE/M#3"]);
  });

  it("reads MAP and MAPSET only as options: a data item named MAPSET is no option", async () => {
    await pluginFor("cobol");
    const src = [
      "       IDENTIFICATION DIVISION.", "       PROGRAM-ID. REFEREE.", "       PROCEDURE DIVISION.", "       MAIN-PARA.",
      "           EXEC CICS SEND MAP('PITCH') MAPSET(MAPSET) END-EXEC.",
      "           EXEC CICS SEND MAP('BENCH') MAPSET('RESERVE')",
      "               FROM(MAPSET) END-EXEC.",
      "           EXEC CICS SEND MAP('LINEUP') FROM(MAP) END-EXEC.",
    ].join("\n");
    const pre = pluginFor("cobol")!.preprocess!(src, "src/REFEREE.cbl");
    const a = extractWithRegex("sourceText" in pre! ? pre.sourceText : src, "src/REFEREE.cbl", "cobol");
    const calls = a.functions.flatMap((f) => f.calls).map((c) => `${c.name}/${c.entryQualifiers?.[0]?.name}:${c.entryQualifiers?.[0]?.entry}`);
    expect(calls).toEqual(["PITCH/MAPSET:data-name", "BENCH/RESERVE:literal", "LINEUP/LINEUP:literal"]);
  });
});

describe("BMS maps reached from COBOL", () => {
  /** A fixed-form COBOL line. */
  const fx = (text: string) => `       ${text}`;
  const cobol = (name: string, ...body: string[]) =>
    [fx("IDENTIFICATION DIVISION."), fx(`PROGRAM-ID. ${name}.`), fx("DATA DIVISION."), fx("WORKING-STORAGE SECTION."), ...body.filter((l) => l.startsWith("01 ")).map(fx), fx("PROCEDURE DIVISION."), fx("MAIN-PARA."), ...body.filter((l) => !l.startsWith("01 ")).map(fx)].join("\n");

  const files: Record<string, string> = {
    "maps/SQUAD.bms": ["SQUAD DFHMSD TYPE=MAP", "PITCH DFHMDI SIZE=(24,80)", "LINEUP DFHMDF POS=(1,1),LENGTH=4", "     DFHMSD TYPE=FINAL"].join("\n"),
    "maps/RESERVE.bms": ["RESERVE DFHMSD TYPE=MAP", "PITCH DFHMDI SIZE=(24,80)", "BENCH DFHMDI SIZE=(24,80)", "     DFHMSD TYPE=FINAL"].join("\n"),
    "maps/SOLO.bms": ["SOLO DFHMSD TYPE=MAP", "SOLO DFHMDI SIZE=(24,80)", "     DFHMSD TYPE=FINAL"].join("\n"),
    "cbl/REFEREE.cbl": cobol(
      "REFEREE",
      "01 WS-MAPNAME PIC X(8) VALUE 'PITCH'.",
      "01 WS-MAPSET PIC X(8) VALUE 'SQUAD   '.",
      "01 WS-MOVED PIC X(8) VALUE 'PITCH'.",
      "EXEC CICS SEND MAP('PITCH') MAPSET('SQUAD') FROM(OUT) ERASE END-EXEC.",
      "EXEC CICS RECEIVE MAP('PITCH') MAPSET('SQUAD') INTO(IN) END-EXEC.",
      "EXEC CICS SEND MAP(WS-MAPNAME) MAPSET(WS-MAPSET) END-EXEC.",
      "EXEC CICS SEND MAP('BENCH') MAPSET('RESERVE') END-EXEC.",
      "EXEC CICS SEND MAP('SOLO') END-EXEC.",
      "EXEC CICS SEND MAP('PITCH') MAPSET('ELSEWHERE') END-EXEC.",
      "EXEC CICS SEND MAP('BENCH') MAPSET('SQUAD') END-EXEC.",
      "EXEC CICS SEND MAP(WS-MOVED) MAPSET('SQUAD') END-EXEC.",
      "MOVE 'BENCH' TO WS-MOVED.",
      "EXEC CICS SEND TEXT FROM(MSG) LENGTH(20) END-EXEC.",
      "EXEC CICS SEND CONTROL ERASE END-EXEC.",
      "EXEC CICS RECEIVE INTO(IN) LENGTH(L) END-EXEC.",
      "PERFORM PITCH.",
      "PITCH.",
      "    EXIT.",
    ),
  };

  async function links() {
    const dir = await mkdtemp(join(tmpdir(), "clarifydoc-bms-"));
    try {
      for (const [path, text] of Object.entries(files)) {
        await mkdir(dirname(join(dir, "app", path)), { recursive: true });
        await writeFile(join(dir, "app", path), text);
      }
      await analyzeProject({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
      const summary = await loadReportSummary(join(dir, "out"));
      return summary.symbolLinks
        .filter((l) => /\.bms$/.test(l.targetFile) || /\.bms$/.test(l.sourceFile))
        .map((l) => `${l.callName}@${l.sourceLine} -> ${l.targetFile.replace(/^app\//, "")}#${l.targetSymbol} ${l.confidence}`)
        .sort();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  it("links SEND / RECEIVE MAP to the map of the named mapset, literal or through a VALUE", async () => {
    const rows = await links();
    expect(rows.filter((r) => r.includes("maps/SQUAD.bms#SQUAD/PITCH"))).toHaveLength(2);
    expect(rows.some((r) => r.includes("EXTRACTED") && r.includes("maps/SQUAD.bms#SQUAD/PITCH"))).toBe(true);
    expect(rows.some((r) => r.startsWith("WS-MAPNAME@") && r.endsWith("maps/SQUAD.bms#SQUAD/PITCH INFERRED"))).toBe(true);
    expect(rows.some((r) => r.includes("maps/RESERVE.bms#RESERVE/BENCH EXTRACTED"))).toBe(true);
    // The mapset defaults to the map's own name.
    expect(rows.some((r) => r.includes("maps/SOLO.bms#SOLO/SOLO EXTRACTED"))).toBe(true);
  });

  it("links no namesake, no unknown mapset, no assigned data name, no map-less SEND, and no paragraph", async () => {
    const rows = await links();
    // PITCH of mapset ELSEWHERE and BENCH of mapset SQUAD name no map; the paragraph PITCH is no map.
    expect(rows.filter((r) => r.includes("RESERVE/PITCH"))).toEqual([]);
    expect(rows.filter((r) => r.includes("SQUAD/BENCH"))).toEqual([]);
    // WS-MOVED is assigned by a MOVE: no single value.
    expect(rows.filter((r) => r.startsWith("WS-MOVED@"))).toEqual([]);
    // SEND TEXT / SEND CONTROL / a bare RECEIVE reach no map; the literal and the VALUE PITCH links (one row per call name), BENCH and SOLO are the only links.
    expect(rows).toHaveLength(4);
    // The PERFORM of the paragraph PITCH never reaches a map.
    expect(rows.filter((r) => r.startsWith("PITCH@") && r.includes(".bms"))).toEqual(
      rows.filter((r) => r.startsWith("PITCH@") && r.includes("maps/SQUAD.bms#SQUAD/PITCH")),
    );
  });
});
