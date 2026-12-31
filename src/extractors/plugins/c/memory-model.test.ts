import { describe, expect, it } from "vitest";
import { readC } from "./antlr.js";
import { blankMemoryModel, keywordMacros, plainEscapes } from "./rewrites.js";

const read = (source: string) => {
  const parsed = readC(source);
  return { errors: parsed.syntaxErrors, functions: parsed.functions.map((f) => `${f.name}:${f.line}`), calls: parsed.functions.flatMap((f) => f.calls.map((c) => c.name)) };
};

describe("16-bit C: pointer sizes and calling conventions", () => {
  it("reads far, near and huge pointers in declarations, casts and parameters", () => {
    const source = [
      "typedef CLUB FAR *LPCLUB;",
      "extern LINEUP (far *currentLineup)[11];",
      "BOOL (FAR PASCAL *lpfnKick)(WORD, BOOL) = NULL;",
      "unsigned char huge *pitch = 0L;",
      "int far _cdecl score(char const _far *name, LPSTR far *out);",
      "WORD NEAR PASCAL countGoals(LPCLUB club) {",
      "  LPCLUB other = (CLUB FAR *) nextClub(club);",
      "  return addGoals((int far*)other);",
      "}",
      "",
    ].join("\n");
    expect(read(source)).toEqual({ errors: 0, functions: ["countGoals:6"], calls: ["nextClub", "addGoals"] });
  });

  it("reads an old-style definition with its parameters declared below the head", () => {
    const source = "BOOL FAR PASCAL ClubDlgProc(hDlg, message, wParam, lParam)\nHWND hDlg;\nunsigned message;\nWORD wParam;\nLONG lParam;\n{\n  return pickClub(hDlg, wParam);\n}\n";
    expect(read(source)).toEqual({ errors: 0, functions: ["ClubDlgProc:1"], calls: ["pickClub"] });
  });

  it("reads a file closed by a DOS end-of-file character", () => {
    expect(read("int kick(void) {\n  return run();\n}\n\x1a").errors).toBe(0);
    expect(read("int kick(void) {\n  return run();\n}\n\x1a\r\n\x1a").errors).toBe(0);
  });

  it("blanks a Microsoft assembler block and line, keeping lines", () => {
    const source = "void kick(void) {\n  _asm {\n    mov ax, goals ; it's in\n    jz  done\n  }\n  _asm cli\n  run();\n}\n";
    expect(read(source)).toEqual({ errors: 0, functions: ["kick:1"], calls: ["run"] });
  });

  it("keeps variables and calls that have such a name", () => {
    for (const source of ["float near = 1, far = 2;", "draw(near, far);", "x = far(ball);", "s = \"char far *p\"; // char far *p"]) {
      expect(blankMemoryModel(source)).toBe(source);
    }
    expect(blankMemoryModel("char far *p;\nint near q;")).toBe("char     *p;\nint      q;");
  });

  it("reads casts in a row by the operand after the last, and leaves a call in parentheses", () => {
    const body = (line: string) => read(`int tour(int team) {\n  ${line}\n}\n`);
    expect(body("return (LEAGUE)(CLUB)pick(team);")).toEqual({ errors: 0, functions: ["tour:1"], calls: ["pick"] });
    expect(body('say(0, (LEAGUE)(CLUB)"rovers", (LEAGUE)(CLUB *)team);')).toEqual({ errors: 0, functions: ["tour:1"], calls: ["say"] });
    expect(body("return (LEAGUE)(CLUB)&team;").errors).toBe(0);
    expect(body("return (LEAGUE)sizeof(team);").errors).toBe(0);
    expect(body("return (kick)(team) & 1;").errors).toBe(0);
  });

  it("reads two all-caps names as a type and a variable, and a pointer to an array", () => {
    expect(read("LINEUP HOME;\nCHAR (**bench)[];\nvoid pick(void) {\n  LINEUP AWAY;\n  fill(&AWAY);\n}\n")).toEqual({ errors: 0, functions: ["pick:3"], calls: ["fill"] });
    expect(read("void pick(void) {\n  KICKOFF_BEGIN KICKOFF_END;\n  run();\n}\n")).toEqual({ errors: 0, functions: ["pick:1"], calls: ["run"] });
  });

  it("reads an old-style definition after declarations led by a type the file does not define", () => {
    const definition = "void kick(ball)\nBALL ball;\n{\n  roll(ball);\n}\n";
    for (const before of ["CLUB home;", "static CLUB home[3], *away;", "CLUB pick();", "CLUB lineup[] = { 1, 2 };", "CLUB (*bench)(int);", "CLUB (*bench[2])(int) = { first, second };"]) {
      expect(read(`${before}\n${definition}`), before).toEqual({ errors: 0, functions: ["kick:2"], calls: ["roll"] });
    }
  });

  it("reads an old-style parameter that is a function pointer as a parameter", () => {
    const source = "CLUB pick(rate, n)\nint (*rate)();\nCLUB n;\n{\n  return add(n);\n}\n";
    expect(read(source)).toEqual({ errors: 0, functions: ["pick:1"], calls: ["add"] });
  });

  it("reads the types of an old-style head from the declarations below it (real-repo FP)", () => {
    const heads: Array<[string, string]> = [
      ["LEAGUE kick(ball)\nBALL *ball;", "kick:1"],
      ["kick(ball)\nBALL *ball;", "kick:1"],
      ["LEAGUE FAR PASCAL kick (ball, far)\n   BALL   ball;\n   BOOL   far;", "kick:1"],
      ["int PASCAL kick(ball, name)\nBALL *ball;\nregister char *name;", "kick:1"],
      ["LEAGUE FAR PASCAL KICK(ball)\nint ball;", "KICK:1"],
      ["kick(ball)\nREG1 BALL ball;", "kick:1"],
      ["LEAGUE kick(ball, rate)\nBALL (*rate)();\nBALL ball;", "kick:1"],
    ];
    for (const [head, name] of heads) expect(read(`${head}\n{\n  roll(ball);\n}\n`), head).toEqual({ errors: 0, functions: [name], calls: ["roll"] });
  });

  it("takes a macro called twice with one argument for no old-style head (real-repo FP)", () => {
    const text = "PICK_BY(home, press_club)\nPICK_BY(away, press_club)\nINDOOR_ONLY\nstatic inline int tour(const CLUB club) {\n  return find(club);\n}\n";
    expect(read(text)).toEqual({ errors: 0, functions: ["tour:4"], calls: expect.arrayContaining(["find"]) });
    // The macro's argument again in the parameters of the function behind it.
    for (const before of ["EXPORT DECLARE_PITCH(rovers)\n", "LEAGUE\nDECLARE_PITCH(rovers)\nstatic "]) {
      expect(read(`${before}void tour(CLUB *club, int rovers)\n{\n  kick(club);\n}\n`), before).toMatchObject({ errors: 0, calls: ["kick"] });
    }
  });

  it("reads a cast behind a cast to a keyword's type, before a keyword's, and to a function pointer", () => {
    const body = (line: string) => read(`int tour(int team) {\n  ${line}\n}\n`);
    expect(body("return (int)(LEAGUE)pick(team);")).toEqual({ errors: 0, functions: ["tour:1"], calls: ["pick"] });
    expect(body("team = (unsigned long)(LEAGUE)pick(team);").errors).toBe(0);
    expect(body("team = (CLUB)(long)NULL;").errors).toBe(0);
    expect(body("rate = (LEAGUE (*)(CLUB, CUP))pick(team);")).toEqual({ errors: 0, functions: ["tour:1"], calls: ["pick"] });
    // A call through a name in parentheses is one still.
    expect(body("return (team)(1) + 2;").errors).toBe(0);
  });

  it("reads CONST and REGISTER as the keywords the Windows headers make them", () => {
    expect(read("int pick(CONST CLUB FAR *club, REGISTER LEAGUE FAR *league)\n{\n  REGISTER CUP *cup;\n  return find(club);\n}\n")).toEqual({ errors: 0, functions: ["pick:1"], calls: ["find"] });
    expect(keywordMacros("x = CONST + 1; s = \"CONST CLUB\"; // REGISTER CLUB")).toBe("x = CONST + 1; s = \"CONST CLUB\"; // REGISTER CLUB");
  });

  it("reads an escape no standard has, as compilers do", () => {
    expect(read("int pick(char *s) {\n  if (*s == '\\/' || *s == '\\,') return find(\"\\T\\E \\ul \\x \\\\\");\n  return skip('\\\\', '\\'', \"\\\"\");\n}\n")).toEqual({ errors: 0, functions: ["pick:1"], calls: ["find", "skip"] });
    expect(plainEscapes("'\\/' \"\\\\/ \\n \\x41 \\101 \\u00e9\" \\\n")).toBe("' /' \"\\\\/ \\n \\x41 \\101 \\u00e9\" \\\n");
  });
});
