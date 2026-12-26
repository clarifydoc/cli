import { describe, it, expect } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { analyze as analyzeProject } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import { pluginFor } from "../../registry.js";
import type { FileAnalysis } from "../../../types/analysis.js";
import { isFreeForm, normalizeCobol } from "./source.js";
import { resolveCopybook } from "./resolve.js";

/** A fixed-form line: columns 1-6 blank, column 7 the indicator, the text from column 8. */
const fx = (text: string, indicator = " ") => `      ${indicator}${text}`;
/** A program written as fixed-form lines, one per array item. */
const fixed = (...lines: string[]) => lines.map((l) => fx(l)).join("\n");

/** Through the plugin's preprocess, as the analyzer runs it. */
async function analyze(src: string, path = "src/MATCH.CBL"): Promise<FileAnalysis> {
  await pluginFor("cobol");
  const pre = pluginFor("cobol")!.preprocess!(src, path);
  const p = pre && "sourceText" in pre ? pre : null;
  return extractWithRegex(p?.sourceText ?? src, path, "cobol");
}
const fn = (a: FileAnalysis, name: string) => a.functions.find((f) => f.name === name);
const calls = (a: FileAnalysis, name: string) => fn(a, name)?.calls.map((c) => c.name) ?? [];

describe("COBOL source forms", () => {
  it("drops the sequence area, comment lines and columns 73-80, and joins a continued literal", () => {
    const lines = [
      "000100 IDENTIFICATION DIVISION.".padEnd(72) + "SEQ00010",
      "000200*PERFORM GHOST.",
      "000300/PERFORM GHOST-TOO.",
      "000400     DISPLAY 'KICK" + " ".repeat(40) + "'.",
      "000500-    'OFF'.",
      "      D    PERFORM DEBUG-ONLY.",
      "           MOVE 1 TO X *> PERFORM NOT-A-CALL",
    ];
    const out = normalizeCobol(lines);
    expect(out[0]).toBe("       IDENTIFICATION DIVISION.");
    expect(out.slice(1, 3)).toEqual(["", ""]);
    expect(out[3]).toContain("DISPLAY 'KICK");
    expect(out[3]!.endsWith("OFF'.")).toBe(true);
    expect(out[4]).toBe("");
    expect(out[5]).toBe("");
    expect(out[6]!.trimEnd()).toBe("           MOVE 1 TO X");
  });

  it("is idempotent, so a hook handed either form reads the same lines", () => {
    const lines = [fx("PROGRAM-ID."), fx("    MATCH."), fx("*PERFORM GHOST"), fx("MAIN. PERFORM A.")];
    const once = normalizeCobol(lines);
    expect(normalizeCobol(once)).toEqual(once);
  });

  it("reads free form by its directive and by a letter in the sequence area", () => {
    expect(isFreeForm([">>SOURCE FORMAT FREE", "identification division."])).toBe(true);
    expect(isFreeForm(["identification division.", "program-id. match."])).toBe(true);
    expect(isFreeForm([fx("IDENTIFICATION DIVISION."), fx("PROGRAM-ID. MATCH.")])).toBe(false);
    expect(normalizeCobol([">>SOURCE FORMAT FREE", "perform a *> note", "*> perform b"])).toEqual(["", "perform a", ""]);
  });

  it("puts `PROGRAM-ID.` and a name on the next line together", () => {
    const out = normalizeCobol([fx("PROGRAM-ID."), fx("    MATCH.")]);
    expect(out[0]).toMatch(/PROGRAM-ID\. MATCH\.$/);
    expect(out[1]).toBe("");
  });

  it("refuses a .cbl that is XML", () => {
    const pre = pluginFor("cobol")?.preprocess?.('<?xml version="1.0"?><reading-list/>', "lists/x.cbl");
    expect(pre).toEqual({ skip: "not COBOL source" });
  });
});

describe("COBOL programs, sections and paragraphs", () => {
  it("reads the program as the exported function and each paragraph and section as an unexported one", async () => {
    const a = await analyze(fixed(
      "IDENTIFICATION DIVISION.",
      "PROGRAM-ID. MATCH.",
      "DATA DIVISION.",
      "WORKING-STORAGE SECTION.",
      "01  WS-SQUAD.",
      "    05 WS-FILL PIC X(10) VALUE SPACES.",
      "PROCEDURE DIVISION USING BY REFERENCE WS-IN WS-OUT.",
      "MAIN-PARA.",
      "    PERFORM KICKOFF-PARA.",
      "    STOP RUN.",
      "KICKOFF-PARA.",
      "    DISPLAY 'GO'.",
      "FINISH SECTION.",
      "FULL-TIME.",
      "    EXIT.",
    ));
    expect(a.functions.map((f) => `${f.name}${f.isExported ? "+" : ""}`)).toEqual(["MATCH+", "MAIN-PARA", "KICKOFF-PARA", "FINISH", "FULL-TIME"]);
    expect(fn(a, "MATCH")!.params.map((p) => p.name)).toEqual(["WS-IN", "WS-OUT"]);
    expect(a.exports.map((e) => e.name)).toEqual(["MATCH"]);
    // No span nests in another: the program ends where its first paragraph begins.
    expect(fn(a, "MATCH")!.line).toBe(2);
    expect(fn(a, "MATCH")!.endLine).toBe(7);
    expect(fn(a, "MAIN-PARA")!.endLine).toBe(10);
    expect(fn(a, "KICKOFF-PARA")!.endLine).toBe(12);
    // Running a section runs its paragraphs.
    expect(calls(a, "FINISH")).toEqual(["FULL-TIME"]);
    expect(calls(a, "MAIN-PARA")).toEqual(["KICKOFF-PARA"]);
  });

  it("reads a lower-case free-form program, and the data division holds no paragraph", async () => {
    const a = await analyze([
      ">>SOURCE FORMAT FREE",
      "identification division.",
      "program-id. match.",
      "data division.",
      "working-storage section.",
      "01 ws-flag pic x.",
      "spaces.",
      "procedure division.",
      "main-para.",
      "    perform kickoff-para.",
      "kickoff-para.",
      "    goback.",
    ].join("\n"), "src/match.cob");
    expect(a.functions.map((f) => f.name)).toEqual(["MATCH", "MAIN-PARA", "KICKOFF-PARA"]);
    expect(calls(a, "MAIN-PARA")).toEqual(["KICKOFF-PARA"]);
  });

  it("keeps the statements before the first paragraph on the program", async () => {
    const a = await analyze(fixed(
      "PROGRAM-ID. MATCH.",
      "PROCEDURE DIVISION.",
      "    PERFORM LINEUP.",
      "    STOP RUN.",
      "LINEUP.",
      "    EXIT.",
    ));
    expect(calls(a, "MATCH")).toEqual(["LINEUP"]);
  });
});

describe("COBOL PERFORM", () => {
  const program = (...body: string[]) => analyze(fixed(
    "PROGRAM-ID. MATCH.",
    "PROCEDURE DIVISION.",
    "MAIN-PARA.",
    ...body,
    "    STOP RUN.",
    "A-PARA.",
    "    EXIT.",
    "B-PARA.",
    "    EXIT.",
    "C-PARA.",
    "    EXIT.",
    "D-SEC SECTION.",
    "D-ONE.",
    "    EXIT.",
    "D-TWO.",
    "    EXIT.",
    "Z-PARA.",
    "    EXIT.",
  ));

  it("calls the paragraph named, with OF/IN sections, TIMES, UNTIL and VARYING after it", async () => {
    const a = await program(
      "    PERFORM A-PARA.",
      "    PERFORM B-PARA OF D-SEC 3 TIMES.",
      "    PERFORM C-PARA UNTIL WS-DONE = 'Y'.",
      "    PERFORM B-PARA VARYING WS-I FROM 1 BY 1 UNTIL WS-I > 3.",
    );
    expect(calls(a, "MAIN-PARA")).toEqual(["A-PARA", "B-PARA", "C-PARA", "B-PARA"]);
  });

  it("calls no paragraph for an inline PERFORM", async () => {
    const a = await program(
      "    PERFORM UNTIL WS-DONE = 'Y'",
      "        MOVE 'Y' TO WS-DONE",
      "    END-PERFORM.",
      "    PERFORM 3 TIMES",
      "        DISPLAY 'GO'",
      "    END-PERFORM.",
      "    PERFORM WS-COUNT TIMES",
      "        DISPLAY 'GO'",
      "    END-PERFORM.",
      "    PERFORM",
      "        DISPLAY 'GO'",
      "    END-PERFORM.",
    );
    expect(calls(a, "MAIN-PARA")).toEqual([]);
  });

  it("calls every paragraph written from A through Z, and the paragraphs of a section Z", async () => {
    const a = await program("    PERFORM A-PARA THRU C-PARA.", "    PERFORM B-PARA THROUGH D-SEC.");
    // Z-PARA is the last paragraph of the section D-SEC: running the section runs it.
    expect(calls(a, "MAIN-PARA").sort()).toEqual(["A-PARA", "B-PARA", "B-PARA", "C-PARA", "C-PARA", "D-ONE", "D-SEC", "D-TWO", "Z-PARA"]);
  });

  it("does not reach the paragraphs outside a range", async () => {
    const a = await program("    PERFORM B-PARA THRU C-PARA.");
    expect(calls(a, "MAIN-PARA").sort()).toEqual(["B-PARA", "C-PARA"]);
  });

  it("gives only the two ends of a reversed range and of a range to a missing name", async () => {
    const reversed = await program("    PERFORM C-PARA THRU A-PARA.");
    expect(calls(reversed, "MAIN-PARA").sort()).toEqual(["A-PARA", "C-PARA"]);
    const missing = await program("    PERFORM A-PARA THRU MISSING-PARA.");
    expect(calls(missing, "MAIN-PARA").sort()).toEqual(["A-PARA", "MISSING-PARA"]);
  });

  it("reads a range written over several lines", async () => {
    const a = await program("    PERFORM A-PARA", "        THRU", "        B-PARA.");
    expect(calls(a, "MAIN-PARA").sort()).toEqual(["A-PARA", "B-PARA"]);
  });

  it("is no call inside EXEC CICS or EXEC SQL, and no call in a literal", async () => {
    const a = await program(
      "    EXEC CICS HANDLE CONDITION",
      "        ERROR(PERFORM-ERR)",
      "        PERFORM A-PARA",
      "    END-EXEC.",
      "    EXEC SQL SELECT PERFORM INTO :X FROM T END-EXEC.",
      "    DISPLAY 'PERFORM B-PARA'.",
    );
    expect(calls(a, "MAIN-PARA")).toEqual([]);
  });
});

describe("COBOL GO TO", () => {
  const program = (...body: string[]) => analyze(fixed(
    "PROGRAM-ID. MATCH.",
    "PROCEDURE DIVISION.",
    "MAIN-PARA.",
    ...body,
    "A-PARA.",
    "    EXIT.",
  ));

  it("is a jump, distinct from a PERFORM call", async () => {
    const a = await program("    GO TO A-PARA.");
    const [go] = fn(a, "MAIN-PARA")!.calls;
    expect(go).toMatchObject({ name: "A-PARA", jump: true });
    const perform = (await program("    PERFORM A-PARA.")).functions.find((f) => f.name === "MAIN-PARA")!.calls[0]!;
    expect(perform.jump).toBeUndefined();
  });

  it("reaches every name of a DEPENDING list and not the data item", async () => {
    const a = await program("    GO TO A-PARA, B-PARA C-PARA DEPENDING ON CHOICE.");
    expect(calls(a, "MAIN-PARA")).toEqual(["A-PARA", "B-PARA", "C-PARA"]);
    const same = await program("    GO TO A-PARA B-PARA DEPENDING ON B-PARA.");
    expect(calls(same, "MAIN-PARA")).toEqual(["A-PARA", "B-PARA"]);
  });

  it("takes the paragraph of `A OF SEC`, and only the first name without DEPENDING", async () => {
    const a = await program("    GO TO A-PARA OF D-SEC.", "    IF X GO TO B-PARA ELSE MOVE 1 TO Y.");
    expect(calls(a, "MAIN-PARA")).toEqual(["A-PARA", "B-PARA"]);
  });

  it("is no call inside a DISPLAY literal", async () => {
    const a = await program("    DISPLAY 'GO TO A-PARA'.");
    expect(calls(a, "MAIN-PARA")).toEqual([]);
  });
});

describe("COBOL entry calls", () => {
  it("states CALL \"X\", CALL ITEM and CICS LINK / XCTL as entry calls", async () => {
    const a = await analyze(fixed(
      "PROGRAM-ID. MATCH.",
      "DATA DIVISION.",
      "WORKING-STORAGE SECTION.",
      "01  WS-PROG PIC X(8) VALUE 'KICKOFF'.",
      "PROCEDURE DIVISION.",
      "MAIN-PARA.",
      "    CALL 'kickoff' USING WS-A.",
      "    CALL WS-PROG USING WS-A.",
      "    EXEC CICS LINK",
      "         PROGRAM ('TRAINING')",
      "         COMMAREA(WS-AREA)",
      "    END-EXEC.",
      "    EXEC CICS XCTL PROGRAM(WS-NEXT) END-EXEC.",
      "    CALL FUNCTION UPPER-CASE(X).",
    ));
    expect(fn(a, "MAIN-PARA")!.calls.map((c) => `${c.name}:${c.entry}`)).toEqual([
      "KICKOFF:literal", "WS-PROG:data-name", "TRAINING:literal", "WS-NEXT:data-name",
    ]);
    expect(a.moduleValues).toEqual({ "WS-PROG": "KICKOFF" });
    // Only the XCTL hands control on for good: the others return.
    expect(fn(a, "MAIN-PARA")!.calls.map((c) => `${c.name}:${c.jump === true}`)).toEqual([
      "KICKOFF:false", "WS-PROG:false", "TRAINING:false", "WS-NEXT:true",
    ]);
  });

  it("reads a nested program and an ENTRY as exported functions, each ending where the next unit begins", async () => {
    const a = await analyze(fixed(
      "IDENTIFICATION DIVISION.",
      "PROGRAM-ID. MATCH.",
      "PROCEDURE DIVISION.",
      "MAIN-PARA.",
      "    PERFORM SCORE.",
      "    GOBACK.",
      "SCORE.",
      "    DISPLAY 'GOAL'.",
      "    ENTRY 'halftime' USING WS-A WS-B.",
      "    PERFORM SCORE.",
      "IDENTIFICATION DIVISION.",
      "PROGRAM-ID. SCORE.",
      "PROCEDURE DIVISION.",
      "INNER-PARA.",
      "    EXIT PROGRAM.",
      "END PROGRAM SCORE.",
      "END PROGRAM MATCH.",
    ));
    expect(a.functions.filter((f) => f.isExported).map((f) => f.name).sort()).toEqual(["HALFTIME", "MATCH", "SCORE"]);
    expect(fn(a, "HALFTIME")).toMatchObject({ line: 9, endLine: 10, params: [{ name: "WS-A" }, { name: "WS-B" }] });
    // The paragraph falls through into the entry, which holds the statements after it.
    expect(a.functions.find((f) => f.name === "SCORE" && !f.isExported)).toMatchObject({ line: 7, endLine: 8 });
    expect(a.functions.find((f) => f.name === "SCORE" && !f.isExported)!.calls.map((c) => c.name)).toEqual(["HALFTIME"]);
    expect(calls(a, "HALFTIME")).toEqual(["SCORE"]);
    expect(fn(a, "MATCH")).toMatchObject({ line: 2, endLine: 3 });
    // The nested program shares its name with a paragraph: the paragraph is listed last, so a bare `PERFORM SCORE` reaches it.
    expect(a.functions.filter((f) => f.name === "SCORE").map((f) => f.isExported)).toEqual([true, false]);
    expect(a.functions.filter((f) => f.name === "SCORE").map((f) => f.line)).toEqual([12, 7]);
  });

  it.each([["GOBACK."], ["STOP RUN."], ["EXIT PROGRAM."], ["GO TO TAIL-PARA."]])("does not fall through into an ENTRY after %s", async (last) => {
    const a = await analyze(fixed(
      "PROGRAM-ID. MATCH.", "PROCEDURE DIVISION.", "MAIN-PARA.", "    PERFORM WORK-PARA.", `    ${last}`, "    ENTRY 'ALT'.", "    PERFORM WORK-PARA.", "WORK-PARA.", "    EXIT.", "TAIL-PARA.", "    EXIT.",
    ));
    expect(calls(a, "MAIN-PARA")).not.toContain("ALT");
    expect(fn(a, "ALT")).toBeDefined();
  });

  it("falls through into an ENTRY after an empty paragraph, an IF that ends and a GO TO DEPENDING", async () => {
    const a = await analyze(fixed(
      "PROGRAM-ID. MATCH.", "PROCEDURE DIVISION.", "FIRST-PARA.", "    ENTRY 'ONE'.", "    EXIT.", "SECOND-PARA.", "    IF X GOBACK END-IF.", "    ENTRY 'TWO'.", "    EXIT.",
      "THIRD-PARA.", "    GO TO A B DEPENDING ON X.", "    ENTRY 'THREE'.",
    ));
    expect(calls(a, "FIRST-PARA")).toEqual(["ONE"]);
    expect(calls(a, "SECOND-PARA")).toEqual(["TWO"]);
    expect(calls(a, "THIRD-PARA")).toEqual(["A", "B", "THREE"]);
  });

  it("states no ENTRY for a statement that names no literal", async () => {
    const a = await analyze(fixed("PROGRAM-ID. MATCH.", "PROCEDURE DIVISION.", "MAIN-PARA.", "    ENTRY WS-NAME.", "    EXIT."));
    expect(a.functions.map((f) => f.name)).toEqual(["MATCH", "MAIN-PARA"]);
  });

  it("keeps no VALUE of an item the file assigns", async () => {
    const a = await analyze(fixed(
      "PROGRAM-ID. MATCH.",
      "DATA DIVISION.",
      "WORKING-STORAGE SECTION.",
      "01  WS-PROG PIC X(8) VALUE 'KICKOFF'.",
      "01  WS-OTHER PIC X(8) VALUE 'TRAINING'.",
      "01  WS-NAME PIC X(8) VALUE 'LINEUP'.",
      "    88 WS-IS-ON VALUE 'ON'.",
      "PROCEDURE DIVISION.",
      "MAIN-PARA.",
      "    MOVE 'TRAINING' TO WS-PROG.",
      "    SET WS-OTHER TO TRUE.",
      "    CALL WS-PROG.",
    ));
    // A called item the file assigns is stated as ambiguous: another file's VALUE of the name must not link it.
    expect(a.moduleValues).toEqual({ "WS-NAME": "LINEUP" });
    expect(a.ambiguousModuleValues).toEqual(["WS-PROG"]);
  });
});

describe("COBOL COPY", () => {
  it("reads COPY name, COPY 'NAME.CPY', COPY ... REPLACING and EXEC SQL INCLUDE member as imports", async () => {
    const a = await analyze([fx("COPY COMMENTED.", "*"), fixed(
      "PROGRAM-ID. MATCH.",
      "DATA DIVISION.",
      "WORKING-STORAGE SECTION.",
      "    COPY KIT.",
      "    COPY 'PITCH.CPY'.",
      "    COPY SQUAD REPLACING ==:TAG:== BY ==WS==.",
      "    COPY STAFF OF LIB.",
      "    EXEC SQL INCLUDE SQLCA END-EXEC.",
      "    EXEC SQL",
      "        INCLUDE SHOOTOUT",
      "    END-EXEC.",
      "    EXEC SQL DECLARE C1 CURSOR FOR SELECT NAME FROM CLUB END-EXEC.",
      "    01 WS-X PIC X(10) VALUE 'COPY GHOST.'.",
    )].join("\n"));
    // A precompiler include is the same textual include as COPY; one that names no project book (SQLCA) resolves
    // to nothing, like `COPY DFHAID`.
    expect(a.imports.map((i) => i.source)).toEqual(["KIT", "PITCH.CPY", "SQUAD", "STAFF", "SQLCA", "SHOOTOUT"]);
  });

  it("resolves a copybook by its stem in any case, one file or none", () => {
    const files = new Set(["app/cpy/KIT.CPY", "app/cpy/pitch.cpy", "app/a/DUP.cpy", "app/b/dup.cpy", "app/cbl/MATCH.CBL", "src/other.js"]);
    expect(resolveCopybook("app/cbl/MATCH.CBL", "KIT", files)).toBe("app/cpy/KIT.CPY");
    expect(resolveCopybook("app/cbl/MATCH.CBL", "'PITCH.CPY'".replace(/'/g, ""), files)).toBe("app/cpy/pitch.cpy");
    expect(resolveCopybook("app/cbl/MATCH.CBL", "pitch", files)).toBe("app/cpy/pitch.cpy");
    expect(resolveCopybook("app/cbl/MATCH.CBL", "DUP", files)).toBeNull();
    expect(resolveCopybook("app/cbl/MATCH.CBL", "MISSING", files)).toBeNull();
    expect(resolveCopybook("app/cbl/MATCH.CBL", "other", files)).toBeNull();
  });
});

describe("COBOL copybooks", () => {
  it("reads the NAME. lines of a procedure copybook with no division header as paragraphs", async () => {
    const a = await analyze(fixed(
      "CHECK-KIT.",
      "    PERFORM CLEAR-PITCH.",
      "    EXEC CICS RETURN END-EXEC.",
      "CLEAR-PITCH.",
      "    MOVE SPACES TO WS-FILL.",
    ), "app/cpy/PITCH.cpy");
    expect(a.functions.map((f) => f.name)).toEqual(["CHECK-KIT", "CLEAR-PITCH"]);
    expect(calls(a, "CHECK-KIT")).toEqual(["CLEAR-PITCH"]);
  });

  it("keeps a data copybook free of paragraphs, a lone SPACES. line included", async () => {
    const a = await analyze(fixed(
      "01  WS-SQUAD.",
      "    05 WS-FILL PIC X(10) VALUE",
      "       SPACES.",
      "SPACES.",
      "OPEN-FILES.",
      "    05 WS-NAME PIC X(10) USAGE DISPLAY.",
    ), "app/cpy/SQUAD.cpy");
    expect(a.functions).toEqual([]);
  });

  it.each([
    ["SORT", "    SORT WORK-FILE ON ASCENDING KEY WS-KEY USING A GIVING B."],
    ["SEARCH", "    SEARCH WS-TABLE AT END MOVE 1 TO X."],
    ["NEXT SENTENCE", "    NEXT SENTENCE."],
    ["INSPECT", "    INSPECT WS-A TALLYING WS-N FOR ALL 'A'."],
    ["STOP RUN", "    STOP RUN."],
    ["EXEC SQL COMMIT", "    EXEC SQL COMMIT END-EXEC."],
  ])("treats a copybook holding %s as procedure code", async (_name, statement) => {
    const a = await analyze(fixed("LAST-PARA.", statement), "app/cpy/ENDING.cpy");
    expect(a.functions.map((f) => f.name)).toEqual(["LAST-PARA"]);
  });

  it.each([
    ["an EXEC SQL INCLUDE", ["    EXEC SQL INCLUDE SQLCA END-EXEC.", "LAST-PARA."]],
    ["a statement inside a quoted literal", ["    05 WS-TEXT PIC X(20) VALUE 'MOVE A TO B'.", "LAST-PARA."]],
    ["a statement word that is only a usage", ["    05 WS-AMOUNT PIC 9(4) DISPLAY.", "LAST-PARA."]],
    ["an EXEC SQL DECLARE", ["    EXEC SQL DECLARE C1 CURSOR FOR SELECT A FROM T END-EXEC.", "LAST-PARA."]],
  ])("does not treat %s as procedure code", async (_name, body) => {
    const a = await analyze(fixed(...body), "app/cpy/ENDING.cpy");
    expect(a.functions).toEqual([]);
  });

  it("reads upper-case extensions like lower-case ones", () => {
    const meta = pluginFor("cobol")!;
    expect(meta.extensions).toEqual([".cbl", ".cob", ".cpy", ".dcl"]);
  });
});

describe("COBOL across files", () => {
  const program = (name: string, ...body: string[]) => fixed("IDENTIFICATION DIVISION.", `PROGRAM-ID. ${name}.`, ...body);
  const files: Record<string, string> = {
    "app/cbl/MATCH.CBL": program(
      "MATCH",
      "DATA DIVISION.",
      "WORKING-STORAGE SECTION.",
      "    COPY 'KIT.CPY'.",
      "    COPY PITCH.",
      "01  WS-PROG PIC X(8) VALUE 'KICKOFF'.",
      "PROCEDURE DIVISION.",
      "MAIN-PARA.",
      "    PERFORM CHECK-KIT.",
      "    PERFORM WARM-UP.",
      "    CALL 'KICKOFF' USING WS-A.",
      "    CALL WS-PROG USING WS-A.",
      "    CALL 'GHOST' USING WS-A.",
      "    CALL 'TWIN' USING WS-A.",
      "    EXEC CICS XCTL PROGRAM('TRAINING') END-EXEC.",
      "    GO TO FINISH-PARA.",
      "FINISH-PARA.",
      "    STOP RUN.",
    ),
    "app/cbl/kickoff.cbl": program("KICKOFF", "PROCEDURE DIVISION.", "MAIN-PARA.", "    PERFORM FINISH-PARA.", "FINISH-PARA.", "    GOBACK."),
    // A namesake paragraph of a program name, and two programs of one name.
    "app/cbl/TRAINING.cbl": program("DRILLS", "PROCEDURE DIVISION.", "TRAINING.", "    EXIT.", "GHOST.", "    EXIT."),
    "app/a/TWIN.cbl": program("TWIN", "PROCEDURE DIVISION.", "MAIN-PARA.", "    EXIT."),
    "app/b/TWIN.cbl": program("TWIN", "PROCEDURE DIVISION.", "MAIN-PARA.", "    EXIT."),
    // A procedure copybook: CHECK-KIT here, CLEAR-PITCH is the program's; it copies another book.
    "app/cpy/KIT.CPY": fixed("    COPY WARM.", "CHECK-KIT.", "    PERFORM CLEAR-PITCH.", "    PERFORM WARM-UP."),
    "app/cpy/WARM.cpy": fixed("WARM-UP.", "    PERFORM CLEAR-PITCH."),
    "app/cpy/PITCH.cpy": fixed("    05 WS-FILL PIC X(10) VALUE SPACES."),
    // The second program copies KIT and defines CLEAR-PITCH too; a third never copies it.
    "app/cbl/SECOND.cbl": program(
      "SECOND",
      "DATA DIVISION.",
      "WORKING-STORAGE SECTION.",
      "    COPY KIT.",
      "PROCEDURE DIVISION.",
      "MAIN-PARA.",
      "    PERFORM CHECK-KIT.",
      "CLEAR-PITCH.",
      "    EXIT.",
    ),
    "app/cbl/LONER.cbl": program("LONER", "PROCEDURE DIVISION.", "MAIN-PARA.", "    PERFORM CHECK-KIT.", "    PERFORM CLEAR-PITCH.", "CLEAR-PITCH.", "    EXIT."),
  };
  // MATCH.CBL also holds CLEAR-PITCH, so the copybook's PERFORM reaches it.
  files["app/cbl/MATCH.CBL"] += "\n" + fixed("CLEAR-PITCH.", "    EXIT.");

  async function links(overrides: Record<string, string> = {}, remove: string[] = []) {
    const dir = await mkdtemp(join(tmpdir(), "clarifydoc-cobol-"));
    try {
      const all = { ...files, ...overrides };
      for (const path of remove) delete all[path];
      for (const [path, text] of Object.entries(all)) {
        await mkdir(dirname(join(dir, "app", path)), { recursive: true });
        await writeFile(join(dir, "app", path), text);
      }
      await analyzeProject({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
      const summary = await loadReportSummary(join(dir, "out"));
      return summary.symbolLinks
        .filter((l) => l.strategy !== "reference" && /\.(?:cbl|cpy)$/i.test(l.sourceFile))
        .map((l) => `${l.sourceFile.replace(/^app\//, "")}#${l.sourceSymbol} -${l.callName}${l.jump ? "!" : ""}-> ${l.targetFile.replace(/^app\//, "")}#${l.targetSymbol} ${l.confidence}`)
        .sort();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  it("links PERFORM across COPY and CALL / XCTL to exported programs only", async () => {
    const rows = await links();
    // CHECK-KIT is in the copybook MATCH copies; the copybook's PERFORM CLEAR-PITCH reaches the program's paragraph
    // and WARM-UP the nested book's (a book copied by a book is in the closure), each program defining it once.
    expect(rows).toContain("cbl/MATCH.CBL#MAIN-PARA -CHECK-KIT-> cpy/KIT.CPY#CHECK-KIT INFERRED");
    expect(rows).toContain("cbl/MATCH.CBL#MAIN-PARA -WARM-UP-> cpy/WARM.cpy#WARM-UP INFERRED");
    expect(rows).toContain("cpy/KIT.CPY#CHECK-KIT -CLEAR-PITCH-> cbl/MATCH.CBL#CLEAR-PITCH INFERRED");
    expect(rows).toContain("cpy/KIT.CPY#CHECK-KIT -CLEAR-PITCH-> cbl/SECOND.cbl#CLEAR-PITCH INFERRED");
    expect(rows).toContain("cpy/WARM.cpy#WARM-UP -CLEAR-PITCH-> cbl/MATCH.CBL#CLEAR-PITCH INFERRED");
    expect(rows).toContain("cbl/SECOND.cbl#MAIN-PARA -CHECK-KIT-> cpy/KIT.CPY#CHECK-KIT INFERRED");
    // A program through its literal, through the data item's VALUE, and a CICS XCTL by a literal.
    expect(rows).toContain("cbl/MATCH.CBL#MAIN-PARA -KICKOFF-> cbl/kickoff.cbl#KICKOFF EXTRACTED");
    expect(rows).toContain("cbl/MATCH.CBL#MAIN-PARA -WS-PROG-> cbl/kickoff.cbl#KICKOFF INFERRED");
    // The jump is a call that carries `jump`.
    expect(rows).toContain("cbl/MATCH.CBL#MAIN-PARA -FINISH-PARA!-> cbl/MATCH.CBL#FINISH-PARA EXTRACTED");
  });

  it("links no namesake: a paragraph is no program, two programs of a name are none, a book not copied is no scope", async () => {
    const rows = await links();
    // `TRAINING` and `GHOST` are paragraphs of another file only.
    expect(rows.filter((r) => r.includes("-TRAINING->") || r.includes("-GHOST->"))).toEqual([]);
    // Two exported programs named TWIN leave the call unlinked.
    expect(rows.filter((r) => r.includes("-TWIN->"))).toEqual([]);
    // LONER never copies KIT: CHECK-KIT stays unlinked, and CLEAR-PITCH is its own paragraph.
    expect(rows.filter((r) => r.startsWith("cbl/LONER.cbl#MAIN-PARA -CHECK-KIT->"))).toEqual([]);
    expect(rows).toContain("cbl/LONER.cbl#MAIN-PARA -CLEAR-PITCH-> cbl/LONER.cbl#CLEAR-PITCH EXTRACTED");
    expect(rows.filter((r) => r.includes("-> cbl/LONER.cbl#CLEAR-PITCH") && !r.startsWith("cbl/LONER.cbl"))).toEqual([]);
  });

  it("links a PERFORM into a project book an EXEC SQL INCLUDE pulls in, and nothing for SQLCA", async () => {
    const rows = await links({
      "app/cpy/SHOOTOUT.cpy": fixed("PENALTY-KICK.", "    EXIT."),
      "app/cbl/DERBY.cbl": program(
        "DERBY",
        "DATA DIVISION.",
        "WORKING-STORAGE SECTION.",
        "    EXEC SQL INCLUDE SQLCA END-EXEC.",
        "PROCEDURE DIVISION.",
        "MAIN-PARA.",
        "    EXEC SQL INCLUDE SHOOTOUT END-EXEC.",
        "    PERFORM PENALTY-KICK.",
      ),
    });
    expect(rows).toContain("cbl/DERBY.cbl#MAIN-PARA -PENALTY-KICK-> cpy/SHOOTOUT.cpy#PENALTY-KICK INFERRED");
    expect(rows.filter((r) => r.includes("SQLCA"))).toEqual([]);
    // LONER includes nothing: the book's paragraph is no scope there.
    expect(rows.filter((r) => r.startsWith("cbl/LONER.cbl") && r.includes("PENALTY-KICK"))).toEqual([]);
  });

  it("leaves a name two copied books define unlinked", async () => {
    const rows = await links({
      "app/cpy/TWINBOOK.cpy": fixed("WARM-UP.", "    EXIT."),
      "app/cbl/MATCH.CBL": files["app/cbl/MATCH.CBL"]!.replace("    COPY PITCH.", "    COPY PITCH.\n" + fx("    COPY TWINBOOK.")),
    });
    expect(rows.filter((r) => r.startsWith("cbl/MATCH.CBL#MAIN-PARA -WARM-UP->"))).toEqual([]);
  });

  it("resolves the VALUE through an included book, and a data item with no value stays unresolved", async () => {
    const rows = await links({
      "app/cpy/PITCH.cpy": fixed("01  WS-NEXT PIC X(8) VALUE 'KICKOFF'.", "01  WS-ANY PIC X(8)."),
      "app/cbl/MATCH.CBL": files["app/cbl/MATCH.CBL"]!.replace("    CALL 'GHOST' USING WS-A.", "    CALL WS-NEXT USING WS-A.\n" + fx("    CALL WS-ANY USING WS-A.")),
    });
    expect(rows).toContain("cbl/MATCH.CBL#MAIN-PARA -WS-NEXT-> cbl/kickoff.cbl#KICKOFF INFERRED");
    expect(rows.filter((r) => r.includes("-WS-ANY->"))).toEqual([]);
  });
});

describe("COBOL review fixes", () => {
  it("keeps a file with an alphanumeric sequence area fixed form", async () => {
    const a = await analyze(["AB0010 IDENTIFICATION DIVISION.", "AB0020 PROGRAM-ID. MATCH.", "AB0030 PROCEDURE DIVISION.", "AB0040 MAIN-PARA.", "AB0050     PERFORM LINEUP.", "AB0060 LINEUP.", "AB0070     EXIT."].join("\n"));
    expect(a.functions.map((f) => f.name)).toEqual(["MATCH", "MAIN-PARA", "LINEUP"]);
    expect(isFreeForm(["AB0040 MAIN-PARA."])).toBe(false);
    expect(isFreeForm(["identification division.", "program-id. match."])).toBe(true);
  });

  it("marks an item an EXEC SQL INTO host variable or a CICS INTO/SET operand assigns", async () => {
    const a = await analyze(fixed(
      "PROGRAM-ID. MATCH.",
      "DATA DIVISION.",
      "WORKING-STORAGE SECTION.",
      "01  PGM-E PIC X(8) VALUE 'KICKOFF'.",
      "01  PGM-F PIC X(8) VALUE 'KICKOFF'.",
      "01  PGM-G PIC X(8) VALUE 'KICKOFF'.",
      "PROCEDURE DIVISION.",
      "MAIN-PARA.",
      "    EXEC SQL SELECT N INTO :PGM-E FROM T END-EXEC.",
      "    EXEC CICS READQ TS QUEUE('Q') INTO(PGM-F) END-EXEC.",
      "    EXEC CICS ASSIGN PROGRAM(PGM-G) END-EXEC.",
      "    CALL PGM-E.",
      "    CALL PGM-F.",
    ));
    expect(a.ambiguousModuleValues).toEqual(["PGM-E", "PGM-F"]);
    expect(a.moduleValues?.["PGM-E"]).toBeUndefined();
    expect(a.moduleValues?.["PGM-F"]).toBeUndefined();
    expect(a.moduleValues?.["PGM-G"]).toBe("KICKOFF");
  });

  it("reads no name from a VALUE whose card ends inside a character", async () => {
    const a = await analyze(fixed(
      "PROGRAM-ID. MATCH.",
      "DATA DIVISION.",
      "WORKING-STORAGE SECTION.",
      "01  PGM-I PIC X(8) VALUE 'KICKOFF'.",
      `${"01  PGM-H PIC X(80) VALUE '".padEnd(64, "K")}🏆'.`,
      "PROCEDURE DIVISION.",
      "MAIN-PARA.",
      "    CALL PGM-H.",
    ));
    expect(a.moduleValues).toEqual({ "PGM-I": "KICKOFF" });
  });

  it("states a name the program assigns and the book gives a VALUE as ambiguous across the closure", async () => {
    const dir = await mkdtemp(join(tmpdir(), "clarifydoc-cobol-"));
    try {
      const w = async (path: string, text: string) => { await mkdir(dirname(join(dir, "app", path)), { recursive: true }); await writeFile(join(dir, "app", path), text); };
      await w("RUNNER.cbl", fixed("PROGRAM-ID. RUNNER.", "DATA DIVISION.", "WORKING-STORAGE SECTION.", "    COPY CONSTS.", "PROCEDURE DIVISION.", "MAIN-PARA.", "    MOVE 'PENALTY' TO PGM-NAME.", "    CALL PGM-NAME.", "    CALL PGM-TWO.", "    CALL PGM-ONE."));
      await w("CONSTS.cpy", fixed("01 PGM-NAME PIC X(8) VALUE 'KICKOFF'.", "01 G1.", "   05 PGM-TWO PIC X(8) VALUE 'KICKOFF'.", "01 G2.", "   05 PGM-TWO PIC X(8) VALUE 'PENALTY'.", "01 PGM-ONE PIC X(8) VALUE 'KICKOFF'."));
      await w("KICKOFF.cbl", fixed("PROGRAM-ID. KICKOFF.", "PROCEDURE DIVISION.", "MAIN-PARA.", "    EXIT."));
      await w("PENALTY.cbl", fixed("PROGRAM-ID. PENALTY.", "PROCEDURE DIVISION.", "MAIN-PARA.", "    EXIT."));
      await analyzeProject({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
      const summary = await loadReportSummary(join(dir, "out"));
      const rows = summary.symbolLinks.filter((l) => l.sourceFile === "RUNNER.cbl" && l.strategy !== "reference").map((l) => `${l.callName}->${l.targetFile}`).sort();
      expect(rows).toEqual(["PGM-ONE->KICKOFF.cbl"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("joins a literal continued over thousands of lines in linear time", () => {
    const lines = [fx("DISPLAY 'START" + " ".repeat(55))];
    for (let i = 0; i < 20000; i++) lines.push(fx("-    '" + "X".repeat(40) + " ".repeat(20), "-").replace(/^(.{7}).*?'/, "$1    '"));
    const t = Date.now();
    const out = normalizeCobol(lines);
    expect(Date.now() - t).toBeLessThan(1000);
    expect(out[0]!.length).toBeGreaterThan(20000);
  });

  it("expands tabs, trims a literal's trailing spaces and marks CALL USING operands assigned", async () => {
    expect(normalizeCobol(["000100\tMOVE 1 TO X."])[0]).toBe("        MOVE 1 TO X.");
    const a = await analyze(fixed(
      "PROGRAM-ID. MATCH.",
      "DATA DIVISION.",
      "WORKING-STORAGE SECTION.",
      "01  PGM-A PIC X(8) VALUE 'KICKOFF'.",
      "PROCEDURE DIVISION.",
      "MAIN-PARA.",
      "    CALL 'KICKOFF   ' USING PGM-A.",
      "    CALL PGM-A.",
    ));
    expect(calls(a, "MAIN-PARA")).toEqual(["KICKOFF", "PGM-A"]);
    expect(a.ambiguousModuleValues).toEqual(["PGM-A"]);
  });
});
