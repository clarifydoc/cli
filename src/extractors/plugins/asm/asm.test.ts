import { describe, it, expect } from "vitest";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { pluginFor } from "../../registry.js";
import type { FileAnalysis } from "../../../types/analysis.js";

/** Through the plugin's preprocess, as the analyzer runs it. */
function analyze(...lines: string[]): FileAnalysis {
  const src = lines.join("\n");
  const pre = pluginFor("asm")!.preprocess!(src, "src/kick.asm") as { postExtract?: (a: FileAnalysis, s: string) => void };
  const analysis = extractWithRegex(src, "src/kick.asm", "asm");
  pre.postExtract?.(analysis, src);
  return analysis;
}
/** `name start-end: calls`, a jump with `!` and an address handed on with `&`. */
const shape = (a: FileAnalysis): string[] =>
  a.functions.map((f) => `${f.name} ${f.line}-${f.endLine}: ${f.calls.map((c) => `${c.passed ? "&" : ""}${c.name}${c.jump ? "!" : ""}`).join(" ")}`.trim());

describe("assembler procedures", () => {
  it("reads PROC … ENDP with its direct calls, never one through a register, memory or data", () => {
    const a = analyze(
      "extrn wHome:word, passBall:far",
      "public kickOff",
      "kickOff PROC FAR",
      "  call far ptr passBall ; hands over",
      "  call bx",
      "  call dword ptr [bx+4]",
      "  call wHome",
      "  ret",
      "kickOff ENDP",
      "stretch proc near",
      "stretch endp",
    );
    expect(shape(a)).toEqual(["kickOff 3-9: passBall", "stretch 10-11:"]);
    expect(a.functions.map((f) => f.isExported)).toEqual([true, false]);
    expect(a.exports.map((e) => e.name)).toEqual(["kickOff"]);
  });

  it("reads cProc with its parameters and BeginProc with its service", () => {
    const a = analyze(
      "cProc Referee,<FAR,PUBLIC>,<si>",
      "  parmW club",
      "  parmD league",
      "cBegin",
      "  cCall scoreGoal,<club>",
      "cEnd",
      "BeginProc Get_League, SERVICE",
      "  VMMcall Get_Table",
      "EndProc Get_League",
    );
    expect(shape(a)).toEqual(["Referee 1-6: scoreGoal", "Get_League 7-9: Get_Table"]);
    expect(a.functions[0]!.params.map((p) => [p.name, p.type])).toEqual([["club", "word"], ["league", "dword"]]);
    expect(a.functions[1]!.markers).toEqual(["service"]);
  });

  it("lists a public C name without its underscore, a private one as written", () => {
    const a = analyze("public _kickOff", "_kickOff proc near", "  call _warmUp", "_kickOff endp", "_warmUp proc near", "_warmUp endp");
    expect(a.functions.map((f) => f.name)).toEqual(["kickOff", "_warmUp"]);
  });

  it("makes a label a function where something enters it, and a loop target none", () => {
    const a = analyze(
      "kickOff proc near",
      "again: dec cx",
      "  jnz again",
      "  call warmUp",
      "  jmp finalWhistle",
      "warmUp: ret",
      "kickOff endp",
      "finalWhistle:",
      "  ret",
      "unused:",
      "  ret",
    );
    expect(a.functions.map((f) => f.name).sort()).toEqual(["finalWhistle", "kickOff", "warmUp"]);
    expect(a.functions.find((f) => f.name === "kickOff")!.calls.map((c) => [c.name, !!c.jump])).toEqual([["warmUp", false], ["finalWhistle", true]]);
  });

  it("ends a procedure that states no end before the next one or at its segment's end", () => {
    const a = analyze("sBegin CODE", "kickOff proc near", "  call passBall", "sEnd CODE", "wGoals dw 0", "referee proc far", "  ret", "passBall proc near", "passBall endp");
    expect(shape(a)).toEqual(["kickOff 2-3: passBall", "referee 6-7:", "passBall 8-9:"]);
  });

  it("reads one procedure stated once per conditional arm as one", () => {
    const a = analyze("IFDEF HOME", "kickOff proc near", "ELSE", "kickOff proc far", "ENDIF", "  ret", "kickOff endp");
    expect(shape(a)).toEqual(["kickOff 2-7:"]);
    expect(a.functions[0]!.markers ?? []).toEqual([]);
  });

  it("reads nothing in comments, macro bodies, structures and IF 0", () => {
    const a = analyze(
      "COMMENT ~",
      "ghost proc near",
      "~",
      "callIt macro routine",
      "  call routine",
      "  irp x,<ax>",
      "  endm",
      "ghost2 proc near",
      "endm",
      "SQUAD struc",
      "  size dw 0",
      "SQUAD ends",
      "IF 0",
      "ghost3 proc near",
      "ghost3 endp",
      "ELSE",
      "kickOff proc near",
      "  db 'call ghost ; proc'",
      "kickOff endp",
      "ENDIF",
    );
    expect(shape(a)).toEqual(["kickOff 17-19:"]);
  });

  it("hands on the address of a procedure", () => {
    const a = analyze("kickOff proc near", "  mov ax, offset CODE:warmUp", "kickOff endp", "warmUp proc near", "warmUp endp");
    expect(shape(a)[0]).toBe("kickOff 1-3: &warmUp");
  });

  it("reads includes in every spelling", () => {
    const a = analyze("include ..\\inc\\league.inc ; shared", "INCLUDE <club.inc>", '%include "ball.inc"');
    expect(a.imports.map((i) => i.source)).toEqual(["../inc/league.inc", "club.inc", "ball.inc"]);
  });
});
