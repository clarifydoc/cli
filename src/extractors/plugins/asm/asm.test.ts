import { describe, it, expect } from "vitest";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { pluginFor } from "../../registry.js";
import type { FileAnalysis } from "../../../types/analysis.js";
import { macroArguments, macroCalls } from "./macros.js";
import { readSource } from "./source.js";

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
    const both = analyze("kickOff proc near", "  mov ax, offset warmUp", "  call warmUp", "kickOff endp", "warmUp proc near", "warmUp endp");
    expect(shape(both)[0]).toBe("kickOff 1-4: warmUp");
  });

  it("reads includes in every spelling", () => {
    const a = analyze("include ..\\inc\\league.inc ; shared", "INCLUDE <club.inc>", '%include "ball.inc"');
    expect(a.imports.map((i) => i.source)).toEqual(["../inc/league.inc", "club.inc", "ball.inc"]);
  });
});

describe("calls through a table of procedures", () => {
  const near = (name: string): string[] => [`${name} proc near`, `${name} endp`];
  const calls = (table: string[], call: string): string[] => {
    const a = analyze(...table, "kickOff proc near", `  ${call}`, "kickOff endp", ...near("passBall"), ...near("shoot"), ...near("rest"));
    return a.functions.find((f) => f.name === "kickOff")!.calls.map((c) => `${c.name}${c.jump ? "!" : ""} ${c.linkAs?.confidence ?? ""}`.trim());
  };
  const both = ["passBall INFERRED", "shoot INFERRED"];

  it("may enter each procedure in it, in every spelling", () => {
    const rows = ["moves dw offset passBall", "      dw _TEXT:shoot, 0"];
    for (const call of ["call moves[bx]", "call cs:[bx].moves", "call word ptr [moves+si]", "call [moves + bx + 2]", "call moves[ebx*4]"]) expect(calls(rows, call), call).toEqual(both);
    expect(calls(rows, "jmp moves[bx]")).toEqual(both.map((c) => c.replace(" ", "! ")));
    expect(calls(["moves label word", "  dw offset passBall", "IFDEF CUP", "  dw offset shoot", "ENDIF"], "call moves[bx]")).toEqual(both);
    expect(calls(["moves dw 2 dup (offset passBall)", "rept 2", "  dw offset shoot", "endm"], "call moves[bx]")).toEqual(both);
  });

  it("enters the first where no register chooses, and an unknown one where only a number does", () => {
    const rows = ["moves dw offset passBall, offset shoot"];
    expect(calls(rows, "call moves")).toEqual(["passBall INFERRED"]);
    expect(calls(rows, "call word ptr [moves]")).toEqual(["passBall INFERRED"]);
    expect(calls(rows, "call moves[2]")).toEqual([]);
    const held = analyze("kickOff proc near", "  call dword ptr [moves]", "  ret", "moves:", "  dd 7", "kickOff endp");
    expect(shape(held)).toEqual(["kickOff 1-6:"]);
  });

  it("goes on past what emits nothing, and starts on the line of a label", () => {
    expect(calls(["moves label word", "  dw offset passBall", "  errnz <($-moves)/2-1>", "cMoves equ ($-moves)/2", "  even", "  dw offset shoot"], "call moves[bx]")).toEqual(both);
    expect(calls(["moves: dw offset passBall, offset shoot"], "call moves[bx]")).toEqual(both);
  });

  it("ends the table at the next declaration, and reads none in numbers, text, a field or a register's other name", () => {
    expect(calls(["moves dw offset passBall", "goals dw 0", "  dw offset shoot"], "call moves[bx]")).toEqual(["passBall INFERRED"]);
    expect(calls(["moves dw 1, 2"], "call moves[bx]")).toEqual([]);
    expect(calls(["moves db 'passBall'"], "call moves[bx]")).toEqual([]);
    expect(calls(["moves dw offset passBall", "club dw 0"], "call [bx].club.moves")).toEqual([]);
    expect(calls(["IFDEF CUP", "moves equ bx", "ELSE", "moves dw offset passBall", "ENDIF"], "call moves[bx]")).toEqual([]);
  });
});

describe("interrupts", () => {
  const services = (...lines: string[]): string[] => analyze("kickOff proc near", ...lines, "kickOff endp").functions[0]!.calls.map((c) => c.name);

  it("are calls of the service the number names", () => {
    expect(services("mov ah,3Dh", "mov dx,offset club", "int 21h")).toEqual(["int 21h/3Dh open file"]);
    expect(services("mov ax,4C00h", "int 21h")).toEqual(["int 21h/4Ch exit program"]);
    expect(services("mov ah,9", "mov al,1", "int 21h")).toEqual(["int 21h/09h write string"]);
  });

  it("are marked as calls of the system, which a call of a procedure is not", () => {
    const [kickOff] = analyze("kickOff proc near", "mov ah,3Dh", "int 21h", "call passBall", "kickOff endp", "passBall proc near", "ret", "passBall endp").functions;
    expect(kickOff!.calls.map((c) => [c.name, c.systemCall])).toEqual([["int 21h/3Dh open file", true], ["passBall", undefined]]);
  });

  it("are none where the number is not known", () => {
    expect(services("int 21h")).toEqual([]);
    expect(services("mov ah,bl", "int 21h")).toEqual([]);
    expect(services("mov ah,3Dh", "pop ax", "int 21h")).toEqual([]);
    expect(services("mov ah,3Dh", "jmp send", "other: mov ah,3Eh", "send: int 21h")).toEqual([]);
    expect(services("mov ah,3Dh", "IFDEF CUP", "mov ah,3Eh", "ENDIF", "int 21h")).toEqual([]);
    expect(services("mov ah,3Dh", "call bx", "int 21h")).toEqual([]);
    expect(services("mov ah,3Dh", "jz $+4", "mov al,1", "int 21h")).toEqual([]);
  });
});

describe("structures", () => {
  it("are types with their fields, those of a nested block too", () => {
    const a = analyze(
      "SQUAD struc",
      "name dw ?",
      "  dw 3 dup (?)",
      "  union",
      "captain dd ?",
      "  ends",
      "home CLUB <>",
      "SQUAD ends",
      "kickOff proc near",
      "kickOff endp",
    );
    expect(a.classes.map((c) => [c.name, c.line, c.endLine, c.properties.map((p) => `${p.name}:${p.type}`)])).toEqual([["SQUAD", 1, 8, ["name:dw", "captain:dd", "home:CLUB"]]]);
    expect(a.functions.map((f) => f.name)).toEqual(["kickOff"]);
  });
});

describe("the calls of a macro", () => {
  const isCall = (op: string): boolean => op === "call" || op === "ccall";
  const used = (args: string, params: string, ...body: string[]): string[] =>
    macroCalls(readSource([`play macro ${params}`, ...body, "endm"]).macros[0]!, args, isCall).map((c) => c.trim());

  it("takes plain names for its parameters, a part of a name too, and nothing else", () => {
    expect(used("shoot", "move", "call move", "call referee")).toEqual(["shoot", "referee"]);
    expect(used("home", "side", "call side&Team", "call kick_&side")).toEqual(["homeTeam", "kick_home"]);
    expect(used("<far ptr shoot>", "move", "call move")).toEqual(["far ptr shoot"]);
    expect(used("[bx+2]", "move", "call move", "call referee")).toEqual(["referee"]);
    expect(used("", "move", "call move")).toEqual([]);
  });

  it("reads the arms its arguments choose, and every arm nothing chooses", () => {
    const body = ["ifb <move>", "call rest", "else", "call move", "endif"];
    expect(used("shoot", "move", ...body)).toEqual(["shoot"]);
    expect(used("", "move", ...body)).toEqual(["rest"]);
    expect(used("", "", "ifdef CUP", "call shoot", "else", "call rest", "endif")).toEqual(["shoot", "rest"]);
    const sides = ["ifidni <side>,<home>", "call kickOff", "elseifidni <side>,<away>", "call passBall", "else", "call shoot", "endif"];
    expect(["HOME", "away", "cup"].map((side) => used(side, "side", ...sides))).toEqual([["kickOff"], ["passBall"], ["shoot"]]);
    expect(used("", "move:=<shoot>", ...body)).toEqual(["shoot"]);
    expect(used("near", "how", "ifidni <how>, <NEAR>", "exitm", "endif", "call rest")).toEqual([]);
  });

  it("leaves out what the expansion places itself or a nested macro holds", () => {
    expect(used("", "", "local again", "call again", "again:", "inner macro", "call rest", "endm", "call shoot")).toEqual(["shoot"]);
    expect(used("", "", "local again", "call far ptr again", "again:")).toEqual([]);
    expect(used("", "", "irp move,<shoot,rest>", "call move", "endm")).toEqual([]);
  });

  it("splits its arguments at the outer commas", () => {
    expect(macroArguments("<a, b>, 'c,d', (e,f),")).toEqual(["a, b", "'c,d'", "(e,f)", ""]);
  });
});
