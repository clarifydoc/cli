import { describe, it, expect } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { analyze as analyzeProject } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import { pluginFor } from "../../registry.js";
import type { FileAnalysis } from "../../../types/analysis.js";
import { normalizeJcl } from "./source.js";
import { resolveProcedure } from "./resolve.js";

/** Through the plugin's preprocess, as the analyzer runs it. */
async function analyze(src: string, path = "jcl/MATCHDAY.jcl"): Promise<FileAnalysis> {
  await pluginFor("jcl");
  const pre = pluginFor("jcl")!.preprocess!(src, path);
  const p = pre && "sourceText" in pre ? pre : null;
  return extractWithRegex(p?.sourceText ?? src, path, "jcl");
}
const fn = (a: FileAnalysis, name: string) => a.functions.find((f) => f.name === name);
const entries = (a: FileAnalysis, step: string) => fn(a, step)?.calls.filter((c) => c.entry).map((c) => c.name) ?? [];

const job = (...lines: string[]) => lines.join("\n");

describe("JCL steps and programs", () => {
  it("reads a step as a function and EXEC PGM= as an entry call", async () => {
    const a = await analyze(job(
      "//MATCHDAY JOB (ACCT),'LEAGUE',CLASS=A,MSGCLASS=X",
      "//SCORE01  EXEC PGM=SCORECAL,REGION=0M",
      "//STEPLIB  DD DISP=SHR,DSN=LEAGUE.LOADLIB",
      "//KICKOFF  EXEC PGM=kickoff",
    ));
    expect(a.functions.map((f) => f.name)).toEqual(["SCORE01", "KICKOFF"]);
    expect(a.functions.every((f) => !f.isExported)).toBe(true);
    expect(fn(a, "SCORE01")!.calls).toMatchObject([{ name: "SCORECAL", entry: "literal", line: 2, column: 20 }]);
    expect(fn(a, "SCORE01")!.endLine).toBe(3);
    // A step named like its program is still a step: the program is the call.
    expect(entries(a, "KICKOFF")).toEqual(["KICKOFF"]);
    expect(a.exports).toEqual([]);
  });

  it("states no call for an IBM utility, a symbolic name or a referback", async () => {
    const a = await analyze(job(
      "//MATCHDAY JOB (ACCT)",
      "//S1 EXEC PGM=SORT",
      "//S2 EXEC PGM=IEFBR14",
      "//S3 EXEC PGM=IDCAMS,COND=(0,NE)",
      "//S4 EXEC PGM=IEBGENER",
      "//S5 EXEC PGM=IKJEFT01,DYNAMNBR=20",
      "//S6 EXEC PGM=&PROGNAME",
      "//S7 EXEC PGM=*.S1.STEPLIB",
      "//S8 EXEC PGM=SCORECAL",
    ));
    expect(a.functions.flatMap((f) => f.calls.map((c) => c.name))).toEqual(["SCORECAL"]);
  });

  it("reads a continued EXEC, skipping comment lines between the pieces", async () => {
    const a = await analyze(job(
      "//SCORE01  EXEC PGM=SCORECAL,",
      "//*  a comment between the pieces",
      "//         REGION=0M,",
      "//         PARM='A B'  trailing comment",
      "//NEXT01   EXEC PGM=KICKOFF",
    ));
    expect(entries(a, "SCORE01")).toEqual(["SCORECAL"]);
    expect(entries(a, "NEXT01")).toEqual(["KICKOFF"]);
    // The pieces are joined on the statement's first line; the other lines are empty.
    const out = normalizeJcl(a.filePath ? [
      "//SCORE01  EXEC PGM=SCORECAL,", "//         REGION=0M,", "//         TIME=1", "//NEXT01   EXEC PGM=KICKOFF",
    ] : []);
    expect(out).toEqual(["//SCORE01  EXEC PGM=SCORECAL,REGION=0M,TIME=1", "", "", "//NEXT01   EXEC PGM=KICKOFF"]);
  });

  it("does not read in-stream data as statements", async () => {
    const a = await analyze(job(
      "//SCORE01  EXEC PGM=SORT",
      "//SYSIN    DD *",
      " //FAKE01   EXEC PGM=GHOSTPGM",
      "/*",
      "//SCORE02  EXEC PGM=SCORECAL",
      "//DATA1    DD DATA,DLM=@@",
      "//FAKE02   EXEC PGM=GHOSTTWO",
      "/*",
      "//FAKE03   EXEC PGM=GHOSTTHREE",
      "@@",
      "//KICKOFF  EXEC PGM=KICKOFF",
      "//SYSIN2   DD *,SYMBOLS=JCLONLY",
      "*/ not a delimiter, data",
      "//LATE01   EXEC PGM=LATEPGM",
    ));
    // `DD DATA` ends only at its delimiter; `DD *` also at the next `//` line, which is then a statement.
    expect(a.functions.map((f) => f.name)).toEqual(["SCORE01", "SCORE02", "KICKOFF", "LATE01"]);
    expect(a.functions.flatMap((f) => f.calls.map((c) => c.name))).toEqual(["SCORECAL", "KICKOFF", "LATEPGM"]);
  });

  it("ignores // comments, IF/ENDIF lines, null statements and delimiter lines", async () => {
    const a = await analyze(job(
      "//*  //GHOST01 EXEC PGM=GHOSTPGM",
      "// IF (SCORE01.RC = 0) THEN",
      "//SCORE02  EXEC PGM=SCORECAL",
      "// ELSE",
      "// ENDIF",
      "/*ROUTE PRINT HOME",
      "//",
    ));
    expect(a.functions.map((f) => f.name)).toEqual(["SCORE02"]);
    expect(entries(a, "SCORE02")).toEqual(["SCORECAL"]);
  });

  it("drops columns 73-80", async () => {
    const a = await analyze("//SCORE01  EXEC PGM=SCORECAL".padEnd(72) + "00010000\n//KICKOFF EXEC PGM=KICKOFF".padEnd(72) + "PGM=GHOST");
    expect(entries(a, "SCORE01")).toEqual(["SCORECAL"]);
    expect(entries(a, "KICKOFF")).toEqual(["KICKOFF"]);
  });

  it("reads RUN PROGRAM under a TSO step, not a DB2 utility and not outside TSO data", async () => {
    const a = await analyze(job(
      "//TSO01    EXEC PGM=IKJEFT01",
      "//SYSTSIN  DD *",
      "  DSN SYSTEM(DB2A)",
      "  RUN PROGRAM(SCORECAL) PLAN(LEAGUE)",
      "/*",
      "//TSO02    EXEC PGM=IKJEFT01",
      "//SYSTSIN  DD *",
      "  RUN PROGRAM(DSNTIAUL) -",
      "  PLAN(DSNTIAUL)",
      "/*",
      "//SRT01    EXEC PGM=SORT",
      "//SYSIN    DD *",
      "  RUN PROGRAM(GHOSTPGM)",
      "/*",
      "//SRT02    EXEC PGM=SORT",
      "//SYSTSIN  DD *",
      "  RUN PROGRAM(GHOSTTWO)",
      "/*",
    ));
    expect(entries(a, "TSO01")).toEqual(["SCORECAL"]);
    expect(entries(a, "TSO02")).toEqual([]);
    expect(entries(a, "SRT01")).toEqual([]);
    expect(entries(a, "SRT02")).toEqual([]);
  });

  it("reads a procstep-qualified SYSTSIN override as TSO input", async () => {
    const a = await analyze(job(
      "//TSO01    EXEC PGM=IKJEFT01",
      "//TSO01.SYSTSIN DD *",
      "  RUN PROGRAM(SCORECAL) PLAN(LEAGUE)",
      "/*",
      "//TSO02    EXEC PGM=IKJEFT01",
      "//OTHERDD  DD *",
      "  RUN PROGRAM(GHOSTPGM)",
      "/*",
    ));
    expect(entries(a, "TSO01")).toEqual(["SCORECAL"]);
    expect(entries(a, "TSO02")).toEqual([]);
  });

  it("joins TSO continuation lines before reading RUN PROGRAM", async () => {
    const a = await analyze(job(
      "//TSO01    EXEC PGM=IKJEFT01",
      "//SYSTSIN  DD *",
      "  DSN SYSTEM(DB2A)",
      "  RUN PROGRAM -",
      "     (SCORECAL) +",
      "  PLAN(LEAGUE)",
      "  RUN PROGRAM(DSNTIAUL) -",
      "  PLAN(DSNTIAUL)",
      "/*",
    ));
    expect(entries(a, "TSO01")).toEqual(["SCORECAL"]);
    expect(a.functions).toHaveLength(1);
  });

  it("joins a quoted operand continued at column 16 without reading its text as a statement", async () => {
    const a = await analyze(job(
      "//SCORE01  EXEC PGM=SCORECAL,PARM='AAAA",
      "//" + " ".repeat(13) + "EXEC PGM=GHOSTPGM'",
      "//KICKOFF  EXEC PGM=KICKOFF",
    ));
    expect(a.functions.map((f) => f.name)).toEqual(["SCORE01", "KICKOFF"]);
    expect(entries(a, "SCORE01")).toEqual(["SCORECAL"]);
    expect(entries(a, "KICKOFF")).toEqual(["KICKOFF"]);
  });

  it("is idempotent, so a hook handed either form reads the same lines", () => {
    const lines = ["//SCORE01 EXEC PGM=SCORECAL,", "//  REGION=0M", "//SYSTSIN DD *", "  RUN PROGRAM(KICKOFF)", "/*", "//X EXEC PGM=Y"];
    const once = normalizeJcl(lines);
    expect(normalizeJcl(once)).toEqual(once);
    expect(once[3]).toBe("//  @RUN KICKOFF");
  });

  it("joins a statement continued over thousands of lines in linear time", () => {
    const lines = ["//SCORE01 EXEC PGM=SCORECAL,"];
    for (let i = 0; i < 20000; i++) lines.push("//         P" + i + "=" + "X".repeat(40) + ",");
    lines.push("//         LAST=1");
    const t = Date.now();
    const out = normalizeJcl(lines);
    expect(Date.now() - t).toBeLessThan(1000);
    expect(out[0]!.length).toBeGreaterThan(20000);
  });

  it("is quick on a long whitespace run", () => {
    const t = Date.now();
    normalizeJcl(["//" + " ".repeat(160000) + "EXEC PGM=X", "//A" + " ".repeat(160000), " ".repeat(160000)]);
    expect(Date.now() - t).toBeLessThan(1000);
  });
});

describe("JCL SET symbols", () => {
  it("gives PGM=&SYM the value of the last SET above the step, and nothing for a symbol no SET gave", async () => {
    const a = await analyze(job(
      "//MATCHDAY JOB (ACCT)",
      "//         SET PGM1=KICKOFF,UNUSED=TRAINING",
      "//S1       EXEC PGM=&PGM1",
      "//         SET PGM1='SCORECAL'",
      "//S2       EXEC PGM=&PGM1.",
      "//S3       EXEC PGM=&NEVERSET",
      "//         SET SUF=02",
      "//S4       EXEC PGM=PLAY&SUF",
      "//S5       EXEC PGM=&NEVERSET2",
      "//         SET NEVERSET2=LATE",
    ));
    expect(entries(a, "S1")).toEqual(["KICKOFF"]);
    expect(entries(a, "S2")).toEqual(["SCORECAL"]);
    expect(entries(a, "S3")).toEqual([]);
    expect(entries(a, "S4")).toEqual(["PLAY02"]);
    // A SET below the step does not reach it; a symbol set and never used states no call.
    expect(entries(a, "S5")).toEqual([]);
    expect(Object.values(a.functions).flatMap((f) => f.calls).some((c) => c.name === "TRAINING")).toBe(false);
  });

  it("states no column for a name a symbol spells", async () => {
    const a = await analyze(job("//         SET P=KICKOFF", "//S1       EXEC PGM=&P", "//S2       EXEC PGM=SCORECAL"));
    expect(fn(a, "S1")!.calls[0]!.column).toBeUndefined();
    expect(fn(a, "S2")!.calls[0]!.column).toBe(20);
  });
});

describe("JCL procedures", () => {
  it("imports the procedure member, in the explicit and the implicit form, not an in-stream one", async () => {
    const a = await analyze(job(
      "//MATCHPRC PROC",
      "//PRC001   EXEC PGM=SCORECAL",
      "// PEND",
      "//MATCHDAY JOB (ACCT)",
      "//S1       EXEC PROC=LINEUP,CNTLLIB=LEAGUE.CNTL",
      "//S2       EXEC TRAINING,MEM=A",
      "//S3       EXEC MATCHPRC",
      "//S4       EXEC PGM=KICKOFF",
      "//S5       EXEC PROC=&PROCNAME",
    ));
    expect(a.imports.map((i) => i.source)).toEqual(["LINEUP", "TRAINING"]);
    // A procedure call states no program, and the procedure's own steps are functions of this file.
    expect(entries(a, "S1")).toEqual([]);
    expect(entries(a, "S2")).toEqual([]);
    expect(entries(a, "PRC001")).toEqual(["SCORECAL"]);
    expect(entries(a, "S4")).toEqual(["KICKOFF"]);
  });

  it("imports an INCLUDE member and carries a JCLLIB order on the sources after it", async () => {
    const a = await analyze(job(
      "//MATCHDAY JOB (ACCT)",
      "//         INCLUDE MEMBER=GEAR",
      "//OPENLIB  JCLLIB ORDER=('LEAGUE.PROD.PROCLIB',LEAGUE.TEST.PROCLIB)",
      "//         INCLUDE MEMBER=KIT",
      "//S1       EXEC PROC=LINEUP",
      "//         INCLUDE MEMBER=&NOTSET",
      "//         INCLUDE DSN=LEAGUE.INCLIB",
    ));
    expect(a.imports.map((i) => i.source)).toEqual(["GEAR", "LEAGUE.PROD.PROCLIB,LEAGUE.TEST.PROCLIB(KIT)", "LEAGUE.PROD.PROCLIB,LEAGUE.TEST.PROCLIB(LINEUP)"]);
  });

  it("reads JCLLIB libraries a SET symbol spells", async () => {
    const a = await analyze(job("//         SET HLQ=LEAGUE", "//         JCLLIB ORDER=&HLQ..PROC.UTIL", "//S1       EXEC PROC=KIT"));
    expect(a.imports.map((i) => i.source)).toEqual(["LEAGUE.PROC.UTIL(KIT)"]);
  });

  it("orders the member lookup by the JCLLIB libraries, falling back to the plain lookup when none is a folder", () => {
    const files = new Set(["jcl/MATCHDAY.jcl", "league/prod/proclib/KIT.prc", "league/test/proclib/KIT.prc", "other/TWIN.prc", "more/TWIN.prc"]);
    expect(resolveProcedure("jcl/MATCHDAY.jcl", "LEAGUE.TEST.PROCLIB,LEAGUE.PROD.PROCLIB(KIT)", files)).toBe("league/test/proclib/KIT.prc");
    expect(resolveProcedure("jcl/MATCHDAY.jcl", "LEAGUE.PROD.PROCLIB,LEAGUE.TEST.PROCLIB(KIT)", files)).toBe("league/prod/proclib/KIT.prc");
    // A library whose whole name is a folder path outranks another that matches only by its last qualifier.
    const twoProclibs = new Set(["jcl/DAY.jcl", "other/proclib/LINEUP.prc", "league/prod/proclib/LINEUP.prc"]);
    expect(resolveProcedure("jcl/DAY.jcl", "LEAGUE.TEST.PROCLIB,LEAGUE.PROD.PROCLIB(LINEUP)", twoProclibs)).toBe("league/prod/proclib/LINEUP.prc");
    expect(resolveProcedure("jcl/DAY.jcl", "LEAGUE.PROD.PROCLIB(LINEUP)", twoProclibs)).toBe("league/prod/proclib/LINEUP.prc");
    // Only a last-qualifier match left, in two folders: refused.
    expect(resolveProcedure("jcl/DAY.jcl", "LEAGUE.TEST.PROCLIB(LINEUP)", twoProclibs)).toBeNull();
    // Neither library is a folder holding it: the plain rule, which refuses two candidates and takes a single one.
    expect(resolveProcedure("jcl/MATCHDAY.jcl", "SYS1.PROCLIB(KIT)", files)).toBeNull();
    expect(resolveProcedure("jcl/MATCHDAY.jcl", "SYS1.PROCLIB(TWIN)", files)).toBeNull();
    expect(resolveProcedure("jcl/MATCHDAY.jcl", "SYS1.PROCLIB(MATCHDAY)", files)).toBeNull();
  });

  it("resolves a member by its stem in any case, preferring the .prc and refusing two", () => {
    const files = new Set(["jcl/MATCHDAY.jcl", "proc/MATCHPRC.prc", "proc/lineup.PRC", "jcl/LINEUP.jcl", "a/TWIN.prc", "b/TWIN.prc", "jcl/ONLYJOB.jcl"]);
    expect(resolveProcedure("jcl/MATCHDAY.jcl", "MATCHPRC", files)).toBe("proc/MATCHPRC.prc");
    expect(resolveProcedure("jcl/MATCHDAY.jcl", "LINEUP", files)).toBe("proc/lineup.PRC");
    expect(resolveProcedure("jcl/MATCHDAY.jcl", "TWIN", files)).toBeNull();
    expect(resolveProcedure("jcl/MATCHDAY.jcl", "ONLYJOB", files)).toBe("jcl/ONLYJOB.jcl");
    expect(resolveProcedure("jcl/MATCHDAY.jcl", "MATCHDAY", files)).toBeNull();
    expect(resolveProcedure("jcl/MATCHDAY.jcl", "NOBODY", files)).toBeNull();
  });

  it("refuses a .prc that holds no JCL", async () => {
    await pluginFor("jcl");
    const pre = pluginFor("jcl")!.preprocess!("CREATE PROCEDURE CLUB_LIST AS BEGIN SELECT 1; END;", "db/CLUB_LIST.prc");
    expect(pre).toEqual({ skip: "not JCL" });
  });
});

describe("JCL step to COBOL program across the project", () => {
  const cobol = (id: string, ...body: string[]) =>
    ["       IDENTIFICATION DIVISION.", `       PROGRAM-ID. ${id}.`, "       PROCEDURE DIVISION.", "       MAIN-PARA.", ...body, "           GOBACK."].join("\n");
  const files: Record<string, string> = {
    "jcl/MATCHDAY.jcl": job(
      "//MATCHDAY JOB (ACCT)",
      "//SCORE01  EXEC PGM=SCORECAL",
      "//TRAINING EXEC PGM=SORT",
      "//LINEUP   EXEC PGM=LINEUP",
      "//PENALTY  EXEC PGM=PENALTY",
      "//TWIN01   EXEC PGM=TWINPGM",
      "//ABROAD   EXEC PGM=ABROADPG",
      "//SYSTSIN  DD *",
      "  RUN PROGRAM(KICKOFF)",
      "/*",
      "//TSO01    EXEC PGM=IKJEFT01",
      "//SYSTSIN  DD *",
      "  RUN PROGRAM(KICKOFF) PLAN(LEAGUE)",
      "/*",
      "//PROC01   EXEC PROC=MATCHPRC",
    ),
    "proc/MATCHPRC.prc": job("//MATCHPRC PROC", "//PRC001   EXEC PGM=SCORECAL", "// PEND"),
    "cbl/SCORECAL.cbl": cobol("SCORECAL", "           EXIT."),
    "cbl/KICKOFF.cbl": cobol("KICKOFF", "           EXIT."),
    // A paragraph named like a program is no program; a SORT program in the family is no utility target.
    "cbl/LEAGUE.cbl": cobol("LEAGUE", "           PERFORM LINEUP.", "           EXIT.", "       LINEUP.", "           EXIT.", "       PENALTY.", "           EXIT."),
    "cbl/SORT.cbl": cobol("SORT", "           EXIT."),
    // Two programs of one name are no single target.
    "cbl/TWIN1.cbl": cobol("TWINPGM", "           EXIT."),
    "cbl/TWIN2.cbl": cobol("TWINPGM", "           EXIT."),
    // A namesake in another family (a JavaScript function) is not a program.
    "web/abroadpg.js": "export function ABROADPG() { return 1; }\n",
  };

  async function links() {
    const dir = await mkdtemp(join(tmpdir(), "clarifydoc-jcl-"));
    try {
      for (const [path, text] of Object.entries(files)) {
        await mkdir(dirname(join(dir, "app", path)), { recursive: true });
        await writeFile(join(dir, "app", path), text);
      }
      await analyzeProject({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
      const summary = await loadReportSummary(join(dir, "out"));
      return {
        calls: summary.symbolLinks
          .filter((l) => l.strategy !== "reference" && /\.(?:jcl|prc)$/i.test(l.sourceFile))
          .map((l) => `${l.sourceFile.replace(/^app\//, "")}#${l.sourceSymbol} -${l.callName}-> ${l.targetFile.replace(/^app\//, "")}#${l.targetSymbol} ${l.confidence}`)
          .sort(),
        imports: Object.entries(summary.componentGraph ?? {}),
        summary,
      };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  it("links a step to the program it starts and to no namesake", async () => {
    const { calls } = await links();
    expect(calls).toContain("jcl/MATCHDAY.jcl#SCORE01 -SCORECAL-> cbl/SCORECAL.cbl#SCORECAL EXTRACTED");
    expect(calls).toContain("proc/MATCHPRC.prc#PRC001 -SCORECAL-> cbl/SCORECAL.cbl#SCORECAL EXTRACTED");
    expect(calls).toContain("jcl/MATCHDAY.jcl#TSO01 -KICKOFF-> cbl/KICKOFF.cbl#KICKOFF EXTRACTED");
    // The utility is no project program, even where one is named SORT; a paragraph is no program; two programs of a
    // name, one in another language family, and a step named like a program are no target.
    expect(calls.some((c) => c.includes("-SORT->"))).toBe(false);
    expect(calls.some((c) => c.includes("-LINEUP->"))).toBe(false);
    expect(calls.some((c) => c.includes("-PENALTY->"))).toBe(false);
    expect(calls.some((c) => c.includes("-TWINPGM->"))).toBe(false);
    expect(calls.some((c) => c.includes("-ABROADPG->"))).toBe(false);
    // `RUN PROGRAM` in a DD that is not under a TSO step is no call.
    expect(calls.filter((c) => c.includes("-KICKOFF->"))).toHaveLength(1);
  });
});
