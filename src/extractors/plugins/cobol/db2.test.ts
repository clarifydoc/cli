import { describe, it, expect } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { analyze as analyzeProject } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import { pluginFor } from "../../registry.js";
import type { FileAnalysis } from "../../../types/analysis.js";
import { resolveCopybook } from "./resolve.js";

const fx = (text: string) => `       ${text}`;
const fixed = (...lines: string[]) => lines.map(fx).join("\n");

async function analyze(src: string, path = "src/MATCH.CBL"): Promise<FileAnalysis> {
  await pluginFor("cobol");
  const pre = pluginFor("cobol")!.preprocess!(src, path);
  const p = pre && "sourceText" in pre ? pre : null;
  return extractWithRegex(p?.sourceText ?? src, path, "cobol");
}

const DCLCLUB = fixed(
  "EXEC SQL DECLARE LEAGUE.CLUB TABLE",
  "( CLUB_ID   CHAR(4)      NOT NULL,",
  "  CLUB_NAME VARCHAR(50)  NOT NULL,",
  "  BUDGET    DECIMAL(12, 2)",
  ") END-EXEC.",
  "01  DCLCLUB.",
  "    10 CLUB-ID    PIC X(4).",
  "    10 CLUB-NAME  PIC X(50).",
);

const PROGRAM = fixed(
  "PROGRAM-ID. SQUAD.",
  "DATA DIVISION.",
  "WORKING-STORAGE SECTION.",
  "    EXEC SQL INCLUDE SQLCA END-EXEC.",
  "    EXEC SQL INCLUDE DCLCLUB END-EXEC.",
  "    EXEC SQL DECLARE C1 CURSOR FOR",
  "        SELECT CLUB_ID FROM LEAGUE.CLUB",
  "    END-EXEC.",
  "    EXEC SQL DECLARE C2 CURSOR FOR :WS-STMT END-EXEC.",
  "PROCEDURE DIVISION.",
  "LOAD-PARA.",
  "    EXEC SQL SELECT CLUB_NAME INTO :CLUB-NAME FROM LEAGUE.CLUB",
  "        WHERE CLUB_ID = :WS-ID END-EXEC.",
  "    EXEC SQL WHENEVER SQLERROR GO TO FAIL-PARA END-EXEC.",
  "    EXEC SQL OPEN C1 END-EXEC.",
  "    EXEC SQL FETCH C1 INTO :CLUB-ID END-EXEC.",
  "    EXEC SQL CLOSE C1 END-EXEC.",
  "    EXEC SQL COMMIT END-EXEC.",
  "    DISPLAY 'FROM LEAGUE.GHOST'.",
  "SAVE-PARA.",
  "    EXEC SQL",
  "        UPDATE LEAGUE.CLUB",
  "           SET CLUB_NAME = :CLUB-NAME,",
  "               NOTE = 'DELETE FROM LEAGUE.NOTES'",
  "         WHERE CLUB_ID = :WS-ID",
  "    END-EXEC.",
  "    EXEC SQL INSERT INTO LEAGUE.MATCH_REPORT (CLUB_ID)",
  "        VALUES (:WS-ID) END-EXEC.",
  "    EXEC SQL DELETE FROM LEAGUE.PLAYER",
  "        WHERE CLUB_ID = :WS-ID END-EXEC.",
  "    EXEC SQL SELECT 1 INTO :WS-ONE",
  "        FROM SYSIBM.SYSDUMMY1 END-EXEC.",
);

describe("COBOL DB2 DCLGEN members", () => {
  it("states the table a member declares, with its columns, and nothing for the host structure", async () => {
    const a = await analyze(DCLCLUB, "dcl/DCLCLUB.dcl");
    expect(a.language).toBe("cobol");
    expect(a.classes.map((c) => [c.name, c.decorators])).toEqual([["LEAGUE.CLUB", ["table"]]]);
    expect(a.classes[0]!.properties.map((p) => `${p.name}:${p.type}`)).toEqual(["CLUB_ID:CHAR(4)", "CLUB_NAME:VARCHAR(50)", "BUDGET:DECIMAL(12,2)"]);
    expect(a.classes[0]!.line).toBe(1);
    expect(a.classes[0]!.endLine).toBe(5);
    expect(a.functions.map((f) => f.name)).toEqual([]);
    expect(a.dataSources).toEqual([]);
  });

  it("reads the statements as reads and writes of the tables they name, and the decoys as nothing", async () => {
    const a = await analyze(PROGRAM);
    const rows = a.dataSources.filter((d) => d.kind === "database").map((d) => `${d.name} ${d.target} ${d.access ?? ""}${d.joined ? " joined" : ""} @${d.line}`);
    expect(rows).toEqual([
      "SELECT LEAGUE.CLUB read @6",
      "SELECT LEAGUE.CLUB read @12",
      "UPDATE LEAGUE.CLUB write @21",
      "INSERT INTO LEAGUE.MATCH_REPORT write @27",
      "DELETE FROM LEAGUE.PLAYER write @29",
    ]);
    // The table named in a string literal, the catalogue, INCLUDE / WHENEVER / OPEN / FETCH / CLOSE / COMMIT and a
    // cursor of a prepared statement state nothing.
    expect(a.classes).toEqual([]);
    expect(a.dataSources.some((d) => /GHOST|NOTES|SYSIBM|SQLCA/.test(d.target ?? ""))).toBe(false);
  });
});

describe("COBOL DCLGEN member resolution", () => {
  it("answers an EXEC SQL INCLUDE by the member's stem and none for SQLCA", () => {
    const files = new Set(["app/dcl/DCLCLUB.dcl", "app/cbl/SQUAD.cbl"]);
    expect(resolveCopybook("app/cbl/SQUAD.cbl", "DCLCLUB", files)).toBe("app/dcl/DCLCLUB.dcl");
    expect(resolveCopybook("app/cbl/SQUAD.cbl", "SQLCA", files)).toBeNull();
  });

  it("puts the declared table in the data model and the program's accesses on it", async () => {
    const dir = await mkdtemp(join(tmpdir(), "clarifydoc-db2-"));
    try {
      const files: Record<string, string> = { "dcl/DCLCLUB.dcl": DCLCLUB, "cbl/SQUAD.cbl": PROGRAM };
      for (const [path, text] of Object.entries(files)) {
        await mkdir(dirname(join(dir, "app", path)), { recursive: true });
        await writeFile(join(dir, "app", path), text);
      }
      await analyzeProject({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
      const summary = await loadReportSummary(join(dir, "out"));
      const table = summary.entityGraph?.nodes.find((n) => n.name === "LEAGUE.CLUB");
      expect(table?.columns.map((c) => c.name)).toEqual(["CLUB_ID", "CLUB_NAME", "BUDGET"]);
      // The program reaches the declared table (and the two it never declared) through its statements.
      const reached = (summary.dataAccessGraph?.edges ?? []).flatMap((e) => e.calls.map((c) => `${c.name} ${c.entity}`)).sort();
      expect(reached).toEqual(["DELETE FROM LEAGUE.PLAYER", "INSERT INTO LEAGUE.MATCH_REPORT", "SELECT LEAGUE.CLUB", "SELECT LEAGUE.CLUB", "UPDATE LEAGUE.CLUB"]);
      // The program imports the member, which resolves to the `.dcl` file; SQLCA to nothing.
      expect((summary.linkGraph ?? []).map((l) => `${l.source} -> ${l.target}`)).toEqual(["cbl/SQUAD.cbl -> dcl/DCLCLUB.dcl"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("keeps one data-model table: a schema script's wins over its member, a member-only table stays once", async () => {
    const dir = await mkdtemp(join(tmpdir(), "clarifydoc-db2-"));
    try {
      const player = (name: string) => fixed(`EXEC SQL DECLARE LEAGUE.${name} TABLE`, "( PLAYER_ID CHAR(4) NOT NULL,", "  SHIRT SMALLINT", ") END-EXEC.");
      const files: Record<string, string> = {
        "ddl/club.sql": "CREATE TABLE LEAGUE.CLUB (\n  CLUB_ID CHAR(4) NOT NULL PRIMARY KEY,\n  CLUB_NAME VARCHAR(50)\n);\n",
        "dcl/DCLCLUB.dcl": DCLCLUB,
        "dcl/A-PLAYER.dcl": player("PLAYER"),
        "dcl/B-PLAYER.dcl": player("PLAYER"),
        "cpy/A-PLAYER.cpy": player("PLAYER"),
        "other/pom.xml": "<project/>",
        "other/ddl/team.sql": "CREATE TABLE LEAGUE.TEAM (ID INT);\n",
        "other/dcl/DCLTEAM.dcl": player("TEAM"),
      };
      for (const [path, text] of Object.entries(files)) {
        await mkdir(dirname(join(dir, "app", path)), { recursive: true });
        await writeFile(join(dir, "app", path), text);
      }
      await analyzeProject({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
      const summary = await loadReportSummary(join(dir, "out"));
      expect((summary.entityGraph?.nodes ?? []).map((n) => `${n.name} ${n.filePath}`).sort()).toEqual(["LEAGUE.CLUB ddl/club.sql", "LEAGUE.PLAYER dcl/A-PLAYER.dcl", "LEAGUE.TEAM other/ddl/team.sql"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("reads every column of a declaration written on one line, and the table of a one-line list with a key", async () => {
    const decl = (name: string, cols: string) => fixed(`EXEC SQL DECLARE LEAGUE.${name} TABLE`, `( ${cols} ) END-EXEC.`);
    const cols = async (name: string, list: string) => (await analyze(decl(name, list), "dcl/X.dcl")).classes.map((c) => c.properties.map((p) => p.name).join(","));
    expect(await cols("A1", "A DECIMAL(9, 2) NOT NULL, B INT, C INT")).toEqual(["A,B,C"]);
    expect(await cols("A2", 'A INT, "Name" VARCHAR(30) NOT NULL, CODE CHAR(3), D INT')).toEqual(["A,Name,CODE,D"]);
    expect(await cols("A3", "A INT, B INT, C INT, PRIMARY KEY (A)")).toEqual(["A,B,C"]);
  });

  it("drops SQL comments, reads several blocks of one line, and the tables behind temporary and data-change tables", async () => {
    const a = await analyze(fixed(
      "PROGRAM-ID. SQUAD.",
      "PROCEDURE DIVISION.",
      "MAIN-PARA.",
      "    EXEC SQL SELECT X FROM -- from hidden",
      "        CLUB /* FROM bogus",
      "        more */ END-EXEC.",
      "    EXEC SQL SELECT X FROM CLUB END-EXEC. EXEC SQL SELECT Y",
      "        FROM SECOND END-EXEC. EXEC SQL SELECT Z FROM T3 END-EXEC.",
      "    EXEC SQL DECLARE GLOBAL TEMPORARY TABLE SESSION.TMP AS",
      "        (SELECT * FROM PLAYER) WITH DATA END-EXEC.",
      "    EXEC SQL SELECT ID INTO :WS-ID FROM NEW TABLE",
      "        (INSERT INTO TRANSFER (ID) VALUES (1)) END-EXEC.",
    ));
    expect(a.dataSources.map((d) => `${d.target} ${d.access}`)).toEqual(["CLUB read", "CLUB read", "SECOND read", "T3 read", "PLAYER read", "TRANSFER write"]);
  });

  it("reads a long statement in linear time", async () => {
    const body = Array.from({ length: 20000 }, () => "          , COL_A, COL_B                                  ");
    const t = Date.now();
    await analyze(fixed("PROGRAM-ID. BIG.", "PROCEDURE DIVISION.", "MAIN-PARA.", "    EXEC SQL SELECT X", ...body, "    FROM LEAGUE.CLUB END-EXEC."));
    expect(Date.now() - t).toBeLessThan(3000);
  });
});
