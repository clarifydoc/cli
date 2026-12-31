import { beforeAll, describe, expect, it } from "vitest";
import type { FileAnalysis } from "../../../types/analysis.js";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { ensureLanguagesLoaded } from "../../registry.js";
import { readCSource } from "./c-source.js";
import type { Given } from "./flow.js";

const source = (text: string) => readCSource(extractWithRegex(text, "match/match.c", "c") as FileAnalysis, text);
/** What holds at each `OpenCup()` of a function: the ids, a `!` before those it is none of, `?` where it is not sure, `-` where it cannot run. */
const asked = (body: string, given: Given = new Map()): string[] => {
  const read = source(`BOOL CupProc(HWND hDlg, WORD message, WORD wParam, LONG lParam)\n{\n  int id, nAnswer;\n${body}\n}\n`);
  const fn = read.functions[0]!;
  const run = read.runOf(fn, given);
  return read.callsIn(fn, "OpenCup").map(({ at }) => {
    const here = run.at(at);
    if (!here) return "-";
    return here.facts.map(({ ids, not }) => (not ? "!" : "") + [...ids].sort().join(" ")).sort().join(", ") + (here.isUnsure ? "?" : "");
  });
};
const pick = (arms: string, subject = "wParam"): string => `switch (${subject}) {\n${arms}\n}`;
const handedTo = (constant: string | null): Given => new Map([["wParam", constant]]);

describe("what holds at a place of a C function", () => {
  beforeAll(() => ensureLanguagesLoaded(["c"]));

  it("is the arm of a `switch` it stands in, with those that fall through to it", () => {
    expect(asked(pick("case IDC_A:\n  Kick();\n  break;\ncase IDC_B:\ncase IDC_C:\n  OpenCup();\n  break;"))).toEqual(["IDC_B IDC_C"]);
    expect(asked(pick("case IDC_A:\n  Kick();\ncase IDC_B:\n  OpenCup();"))).toEqual(["IDC_A IDC_B"]);
    expect(asked(pick("case IDC_A:\n  if (n)\n    break;\ncase IDC_B:\n  OpenCup();"))).toEqual(["IDC_A IDC_B"]);
    expect(asked(pick("case IDC_A:\n  if (n)\n    return TRUE;\n  else\n    break;\ncase IDC_B:\n  OpenCup();"))).toEqual(["IDC_B"]);
  });

  it("is not an arm that a jump ends, first in it or in a block of its own", () => {
    for (const jump of ["break;", "return TRUE;", "goto Done;", "{ int n; Kick(); break; }", "{ Kick(); }\n  return TRUE;"]) {
      expect(asked(pick(`case IDC_A:\n  ${jump}\ncase IDC_B:\n  OpenCup();`)), jump).toEqual(["IDC_B"]);
    }
    expect(asked(pick("case IDC_A:\n  { Kick(); }\ncase IDC_B:\n  OpenCup();"))).toEqual(["IDC_A IDC_B"]);
  });

  it("is every test around it", () => {
    expect(asked(pick("case WM_COMMAND:\n  if (wParam == IDC_A || wParam == IDC_B) {\n    OpenCup();\n  }", "message"))).toEqual(["IDC_A IDC_B, WM_COMMAND"]);
    expect(asked("if (IDC_A == LOWORD(wParam))\n  OpenCup();")).toEqual(["IDC_A"]);
    expect(asked("if (wParam == IDC_A)\n  OpenCup();\nelse if (wParam == IDC_B)\n  OpenCup();\nelse\n  OpenCup();")).toEqual(["IDC_A", "IDC_B", "!IDC_A IDC_B"]);
    expect(asked("wParam == IDC_A ? OpenCup() : OpenCup();")).toEqual(["IDC_A", "!IDC_A"]);
    expect(asked("if (wParam == IDC_A && OpenCup())\n  Kick();\nif (wParam == IDC_A || OpenCup())\n  Kick();")).toEqual(["IDC_A", "!IDC_A"]);
    expect(asked("while (wParam == IDC_A)\n  OpenCup();\nOpenCup();")).toEqual(["IDC_A", "!IDC_A"]);
    expect(asked("for (id = 0; wParam == IDC_A; id++)\n  OpenCup();")).toEqual(["IDC_A"]);
  });

  it("is what is left where a test excludes, and past a test that leaves", () => {
    expect(asked("if (wParam != IDC_A)\n  OpenCup();")).toEqual(["!IDC_A"]);
    expect(asked("if (!(wParam == IDC_A))\n  OpenCup();\nelse\n  OpenCup();")).toEqual(["!IDC_A", "IDC_A"]);
    expect(asked("if (!(wParam == IDC_A || wParam == IDC_B))\n  return FALSE;\nOpenCup();")).toEqual(["IDC_A IDC_B"]);
    expect(asked("if (wParam != IDC_A && wParam != IDC_B)\n  return FALSE;\nOpenCup();")).toEqual(["IDC_A IDC_B"]);
    expect(asked(pick("case IDC_A:\n  break;\ndefault:\n  OpenCup();"))).toEqual(["!IDC_A"]);
    expect(asked(pick("case IDC_A:\n  return TRUE;") + "\nOpenCup();")).toEqual(["!IDC_A"]);
    expect(asked("return TRUE;\nOpenCup();")).toEqual(["-"]);
  });

  it("is nothing where tests of two things meet, or what is tested is not what it was handed", () => {
    expect(asked("if (wParam == IDC_A || message == WM_CUP)\n  OpenCup();")).toEqual([""]);
    expect(asked("if (nState == IDC_A)\n  OpenCup();")).toEqual([""]);
    expect(asked(pick("case IDC_A:\n  OpenCup();", "IsDlgButtonChecked(hDlg, wParam)"))).toEqual([""]);
    expect(asked("nAnswer = Ask(hDlg);\nif (nAnswer == IDOK)\n  OpenCup();")).toEqual([""]);
    expect(asked("if (wParam == IDC_A)\n  Kick();\nOpenCup();")).toEqual([""]);
  });

  it("goes with a value from one variable to the next, till it gets another", () => {
    expect(asked("id = LOWORD(wParam);\nif (id == IDC_A)\n  OpenCup();")).toEqual(["IDC_A"]);
    expect(asked(pick("case IDC_A:\n  OpenCup();", "id = LOWORD(wParam)"))).toEqual(["IDC_A"]);
    expect(asked("wParam = Ask(hDlg);\nif (wParam == IDC_A)\n  OpenCup();")).toEqual([""]);
    expect(asked("if (wParam == IDC_A) {\n  Fill(&wParam);\n  OpenCup();\n}")).toEqual([""]);
    expect(asked("while (Next(hDlg)) {\n  if (wParam == IDC_A)\n    OpenCup();\n  wParam = Ask(hDlg);\n}")).toEqual([""]);
  });

  it("follows a jump down, and knows nothing where one comes from below", () => {
    expect(asked("if (wParam == IDC_A)\n  goto Show;\nreturn FALSE;\nShow:\nOpenCup();")).toEqual(["IDC_A"]);
    expect(asked("if (wParam != IDC_A)\n  return FALSE;\nAgain:\nOpenCup();\nif (Kick())\n  goto Again;")).toEqual([""]);
  });

  it("takes every arm of an `#if` that holds whole statements, the first of one that does not", () => {
    expect(asked("#ifdef CUP\nif (wParam != IDC_A)\n  return FALSE;\n#else\nif (wParam != IDC_B)\n  return FALSE;\n#endif\nOpenCup();")).toEqual(["IDC_A IDC_B"]);
    expect(asked("#ifdef CUP\nif (wParam == IDC_A) {\n#else\nif (wParam == IDC_B) {\n#endif\n  OpenCup();\n}\nOpenCup();")).toEqual(["IDC_A", ""]);
  });

  it("is not told in a function nested without an end", () => {
    expect(asked(`if (wParam == IDC_A) ${"if (n) ".repeat(200)}\n  OpenCup();`)).toEqual(["IDC_A"]);
    for (const deep of ["if (n) ".repeat(9000), "{".repeat(9000), `Kick(${"(".repeat(9000)}n${")".repeat(9000)});`, `n = ${"n ? 1 : ".repeat(9000)}0;`]) {
      expect(asked(`${deep}\nif (wParam == IDC_A)\n  OpenCup();`)).toEqual(["?"]);
    }
  });

  describe("for a constant the function was handed", () => {
    it("leads through the arm of that constant alone", () => {
      const arms = pick("case PART_CUP:\n  OpenCup();\n  break;\ncase PART_LEAGUE:\n  OpenCup();\n  break;\ndefault:\n  OpenCup();");
      expect(asked(arms, handedTo("PART_CUP"))).toEqual(["", "-", "-"]);
      expect(asked(arms, handedTo("PART_TABLE"))).toEqual(["-", "-", ""]);
      expect(asked("if (wParam == PART_CUP)\n  OpenCup();\nelse\n  OpenCup();", handedTo("PART_CUP"))).toEqual(["", "-"]);
      expect(asked("if (wParam != PART_CUP)\n  return FALSE;\nOpenCup();", handedTo("PART_LEAGUE"))).toEqual(["-"]);
      expect(asked("if (wParam)\n  OpenCup();\nelse\n  OpenCup();", handedTo("0"))).toEqual(["-", ""]);
    });

    it("doubts a name beside a number, which may be the same", () => {
      expect(asked("if (wParam == PART_CUP)\n  OpenCup();\nelse\n  OpenCup();", handedTo("2"))).toEqual(["?", "?"]);
    });

    it("leads everywhere once the parameter holds something else, or nobody knows what", () => {
      expect(asked("wParam = Ask(hDlg);\nif (wParam == PART_CUP)\n  OpenCup();", handedTo("PART_LEAGUE"))).toEqual([""]);
      expect(asked("if (wParam == PART_CUP)\n  OpenCup();", handedTo(null))).toEqual([""]);
    });
  });

  it("hands on a constant, what the function was handed itself, or nothing known", () => {
    const read = source("void Show(HWND hWnd, int nPart)\n{\n  int nCount;\n  OpenPart(nPart, (int)nPart, PART_CUP, 5, nCount + 1, nCount);\n  nPart = PART_LEAGUE;\n  OpenPart(nPart);\n  hWnd->OpenPart(1);\n}\n");
    const fn = read.functions[0]!;
    const run = read.runOf(fn, new Map());
    expect(read.callsIn(fn, "OpenPart").map(({ args }) => args.map((a) => run.handed(a.from, a.to)))).toEqual([
      [undefined, undefined, "PART_CUP", "5", null, null],
      ["PART_LEAGUE"],
    ]);
  });
});
