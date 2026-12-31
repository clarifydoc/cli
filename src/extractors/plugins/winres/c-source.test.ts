import { beforeAll, describe, expect, it } from "vitest";
import type { FileAnalysis } from "../../../types/analysis.js";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { ensureLanguagesLoaded } from "../../registry.js";
import { readCSource, type Opening } from "./c-source.js";

const source = (text: string) => readCSource(extractWithRegex(text, "match/match.c", "c") as FileAnalysis, text);
const dialogs = (body: string): Opening[] => source(`void ShowMatch(HWND hWnd, int id, BOOL isCup)\n{\n${body}\n}\n`).dialogs;
/** The dialogs a function body opens; a `?` marks one of several. */
const opened = (body: string): string[] => dialogs(body).map((o) => `${o.resource}${o.oneOfSeveral ? "?" : ""}`);
const box = (name: string): string => `DialogBox(hInst, ${name}, hWnd, MatchProc);`;

describe("the dialogs a C function opens", () => {
  beforeAll(() => ensureLanguagesLoaded(["c"]));

  it("takes both arms of a condition, whatever stands around it, and nothing of what it asks", () => {
    expect(opened(box("MAKEINTRESOURCE(isCup ? DLG_CUP : DLG_LEAGUE)"))).toEqual(["DLG_CUP", "DLG_LEAGUE"]);
    expect(opened(box("isCup ? MAKEINTRESOURCE(DLG_CUP) : MAKEINTRESOURCE(DLG_LEAGUE)"))).toEqual(["DLG_CUP", "DLG_LEAGUE"]);
    expect(opened(box('(LPSTR)(isCup ? "Cup?" : "League:")'))).toEqual(["Cup?", "League:"]);
    expect(opened(box("MAKEINTRESOURCE(a ? DLG_CUP : b ? DLG_LEAGUE : DLG_FRIENDLY)"))).toEqual(["DLG_CUP", "DLG_LEAGUE", "DLG_FRIENDLY"]);
    expect(opened(box("MAKEINTRESOURCE(a ? b ? DLG_CUP : DLG_LEAGUE : DLG_FRIENDLY)"))).toEqual(["DLG_CUP", "DLG_LEAGUE", "DLG_FRIENDLY"]);
    expect(opened(box("MAKEINTRESOURCE(kind == DLG_CUP ? DLG_LEAGUE : DLG_FRIENDLY)"))).toEqual(["DLG_LEAGUE", "DLG_FRIENDLY"]);
    expect(opened(box("MAKEINTRESOURCE(BoxOf(isCup ? DLG_CUP : DLG_LEAGUE))"))).toEqual([]);
    expect(opened(box("BoxOf(isCup ? DLG_CUP : DLG_LEAGUE)"))).toEqual([]);
  });

  it("takes what a local was given, back to an assignment that always runs", () => {
    expect(opened(`LPSTR lpBox = MAKEINTRESOURCE(DLG_CUP), lpOther = MAKEINTRESOURCE(DLG_LEAGUE);\n${box("lpBox")}`)).toEqual(["DLG_CUP"]);
    expect(opened(`lpBox = MAKEINTRESOURCE(DLG_CUP);\n${box("lpBox")}\nlpBox = MAKEINTRESOURCE(DLG_LEAGUE);\n${box("lpBox")}`)).toEqual(["DLG_CUP", "DLG_LEAGUE"]);
    expect(opened(`lpBox = MAKEINTRESOURCE(DLG_CUP);\nif (isLeague)\n  lpBox = MAKEINTRESOURCE(DLG_LEAGUE);\n${box("lpBox")}`)).toEqual(["DLG_LEAGUE?", "DLG_CUP?"]);
    expect(opened(`lpBox = NULL;\nif (isCup) { lpBox = MAKEINTRESOURCE(DLG_CUP); }\n${box("lpBox")}`)).toEqual(["DLG_CUP"]);
    expect(opened(`switch (kind) {\ncase 1: Kick(); lpBox = "Cup"; break;\ndefault: Kick(); lpBox = "League"; break;\n}\n${box("lpBox")}`)).toEqual(["League?", "Cup?"]);
    expect(opened(`box = DLG_CUP;\nlpBox = MAKEINTRESOURCE(box);\nbox = DLG_LEAGUE;\n${box("lpBox")}`)).toEqual(["DLG_CUP"]);
    expect(opened(`lpBox = "Cup";\n*lpBox = 0;\n${box("lpBox")}`)).toEqual(["Cup"]);
  });

  it("keeps the arms of a `switch` and an `if` apart", () => {
    const local = "LPSTR lpBox;\n";
    const sections = `switch (kind) {\ncase 1: lpBox = "Cup"; ${box("lpBox")} break;\ncase 2: lpBox = "League"; ${box("lpBox")} break;\n}`;
    expect(opened(local + sections)).toEqual(["Cup", "League"]);
    expect(opened(sections)).toEqual(["Cup", "League"]);
    expect(opened(`${local}switch (kind) {\ncase 1: lpBox = "Cup"; break;\ncase 2: ${box("lpBox")} break;\n}`)).toEqual([]);
    expect(opened(`${local}switch (kind) {\ncase 1: lpBox = "Cup";\ncase 2: ${box("lpBox")} break;\n}`)).toEqual(["Cup"]);
    expect(opened(`${local}if (isCup) { lpBox = "Cup"; Kick(); }\nelse if (isAway) Kick();\nelse { ${box("lpBox")} }`)).toEqual([]);
    expect(opened(`${local}if (isCup) lpBox = "Cup";\nelse ${box("lpBox")}`)).toEqual([]);
    expect(opened(`${local}if (isCup) lpBox = "Cup"; else { Kick(); }\n${box("lpBox")}`)).toEqual(["Cup"]);
    expect(opened(`${local}#ifdef CUP\nlpBox = "Cup";\n#else\n${box("lpBox")}\n#endif`)).toEqual([]);
  });

  it("knows what a value set before a branch, and one a jump leads away from, come to", () => {
    const local = 'LPSTR lpBox = "League";\n';
    expect(opened(`${local}lpBox = "Cup";\nswitch (kind) { case 1: Kick(); break; default: break; }\n${box("lpBox")}`)).toEqual(["Cup"]);
    expect(opened(`${local}lpBox = "Cup";\nswitch (kind) { case 1: ${box("lpBox")} break; }`)).toEqual(["Cup"]);
    expect(opened(`${local}if (isCup) { lpBox = "Cup"; ${box("lpBox")} return; }\n${box("lpBox")}`)).toEqual(["Cup", "League"]);
    expect(opened(`${local}if (!isCup) goto show;\nlpBox = "Cup";\nshow:\n${box("lpBox")}`)).toEqual(["Cup?", "League?"]);
    expect(opened(`${local}while (isCup) { lpBox = "Cup"; break; }\n${box("lpBox")}`)).toEqual(["Cup?", "League?"]);
    expect(opened(`${local}for (i = 0; i < 3; i++) { Kick(); }\nreturn DialogBox(hInst, lpBox, hWnd, MatchProc);`)).toEqual(["League"]);
  });

  it("doubts a variable that may keep what it was given before the function ran", () => {
    expect(opened(`if (isCup) lpBox = "Cup";\n${box("lpBox")}`)).toEqual(["Cup?"]);
    expect(opened(`LPSTR lpOther, lpBox;\nif (isCup) lpBox = "Cup";\n${box("lpBox")}`)).toEqual(["Cup"]);
    expect(opened(`static LPSTR lpBox;\nswitch (msg) {\ncase 1: lpBox = "Cup"; break;\ncase 2: ${box("lpBox")} break;\n}`)).toEqual(["Cup?"]);
  });

  it("looks back a fixed number of assignments, however many a table of cases holds", () => {
    const cases = Array.from({ length: 60 }, (_, i) => `case ${i}: if (isCup) lpBox = "Cup${i}"; break;`).join("\n");
    expect(opened(`LPSTR lpBox = "League";\nswitch (kind) {\n${cases}\n}\n${box("lpBox")}`)).toEqual(Array.from({ length: 16 }, (_, i) => `Cup${59 - i}?`));
  });

  it("reads no code a compiler never sees, and both arms of an `#if` the build decides", () => {
    expect(opened(`#if 0\n${box("MAKEINTRESOURCE(DLG_CUP)")}\n#else\n${box("MAKEINTRESOURCE(DLG_LEAGUE)")}\n#endif`)).toEqual(["DLG_LEAGUE"]);
    expect(opened(`#ifdef CUP\nlpBox = "Cup";\n#else\nlpBox = "League";\n#endif\n${box("lpBox")}`)).toEqual(["League?", "Cup?"]);
    expect(opened(`lpBox = "Cup";\n#ifdef LOG\nLog(hWnd);\n#endif\nlpBox = "League";\n#ifdef LOG\nLog(hWnd);\n#endif\n${box("lpBox")}`)).toEqual(["League"]);
  });

  it("starts nothing at an `#if 0` in a comment", () => {
    expect(opened(`/* was:\n#if 0\n*/\n${box("MAKEINTRESOURCE(DLG_CUP)")}`)).toEqual(["DLG_CUP"]);
  });

  it("takes nothing from a table, a call, a sum, another variable's field or a circle of locals", () => {
    expect(opened(`lpBox = boxes[DLG_CUP];\n${box("lpBox")}`)).toEqual([]);
    expect(opened(`lpBox = BoxOf(DLG_CUP);\n${box("lpBox")}`)).toEqual([]);
    expect(opened(`box = DLG_CUP;\nbox += kind;\n${box("MAKEINTRESOURCE(box)")}`)).toEqual([]);
    expect(opened(`box = DLG_CUP;\nif (isAway) box++;\n${box("MAKEINTRESOURCE(box)")}`)).toEqual(["DLG_CUP?"]);
    expect(opened(`match.box = DLG_CUP;\nother->box = DLG_LEAGUE;\n${box("MAKEINTRESOURCE(box)")}`)).toEqual(["box"]);
    expect(opened(`a = b;\nb = a;\na = b;\n${box("MAKEINTRESOURCE(a)")}`)).not.toContain("a");
    expect(opened(`lpBox = isCup ? DLG_CUP : BoxOf(kind);\n${box("lpBox")}`)).toEqual(["DLG_CUP"]);
  });

  it("leaves a parameter to the callers, and beside it what a branch puts in its place", () => {
    expect(dialogs(box("MAKEINTRESOURCE(id)"))).toMatchObject([{ oneOfSeveral: false, passedOn: { resource: 1, procedure: -1 } }]);
    expect(dialogs(`if (!id)\n  id = DLG_CUP;\n${box("MAKEINTRESOURCE(id)")}`)).toMatchObject([
      { resource: "id", oneOfSeveral: true, passedOn: { resource: 1 } },
      { resource: "DLG_CUP", oneOfSeveral: true, passedOn: null },
    ]);
    expect(opened(`id = DLG_CUP;\n${box("MAKEINTRESOURCE(id)")}`)).toEqual(["DLG_CUP"]);
    expect(opened(`id = DLG_CUP;\nswitch (kind) { case 1: break; }\n${box("MAKEINTRESOURCE(id)")}`)).toEqual(["DLG_CUP"]);
    expect(dialogs(`id = LOWORD(id);\n${box("MAKEINTRESOURCE(id)")}`)).toMatchObject([{ resource: "id", passedOn: { resource: 1 } }]);
    expect(opened(`id = BoxOf(id);\n${box("MAKEINTRESOURCE(id)")}`)).toEqual([]);
  });

  it("names no procedure where several dialogs and several procedures are chosen by a branch", () => {
    const both = `if (isCup) {\n  lpBox = "Cup"; lpProc = MakeProcInstance(CupProc, hInst);\n} else {\n  lpBox = "League"; lpProc = MakeProcInstance(LeagueProc, hInst);\n}\nDialogBox(hInst, lpBox, hWnd, lpProc);`;
    expect(dialogs(both).map((o) => [o.resource, o.procedure])).toEqual([["League", null], ["Cup", null]]);
    expect(dialogs(both.replace("LeagueProc", "CupProc")).map((o) => o.procedure)).toEqual(["CupProc", "CupProc"]);
    const arms = 'lpProc = isCup ? MakeProcInstance(CupProc, hInst) : MakeProcInstance(LeagueProc, hInst);\nDialogBox(hInst, isCup ? "Cup" : "League", hWnd, lpProc);';
    expect(dialogs(arms).map((o) => o.procedure)).toEqual([null, null]);
    expect(dialogs('DialogBox(hInst, "Cup", hWnd, MakeProcInstance(isCup ? CupProc : NULL, hInst));').map((o) => o.procedure)).toEqual(["CupProc"]);
  });

  it("names no procedure for one dialog either where a branch chooses it", () => {
    const local = "FARPROC lpProc;\n";
    const show = 'DialogBox(hInst, "Cup", hWnd, lpProc);';
    const chosen = `${local}switch (kind) {\ncase 1: lpProc = CupProc; break;\ndefault: lpProc = LeagueProc; break;\n}\n${show}`;
    expect(dialogs(chosen).map((o) => o.procedure)).toEqual([null]);
    expect(dialogs(chosen.replace("LeagueProc", "CupProc")).map((o) => o.procedure)).toEqual(["CupProc"]);
    expect(dialogs(`${local}lpProc = LeagueProc;\nlpProc = CupProc;\n${show}`).map((o) => o.procedure)).toEqual(["CupProc"]);
  });

  it("reads what the functions give a variable of the file, and whose it is", () => {
    const read = source(
      `static FARPROC lpfnOwn, lpfnSet;\nFARPROC lpfnBoth, lpfnOdd, lpfnTable = (FARPROC)CupProc;\nextern FARPROC lpfnFar;\n
void Start(FARPROC lpfnGiven)\n{\n  if (!(lpfnSet = MakeProcInstance(CupProc, hInst)) || (lpfnFar = MakeProcInstance(CupProc, hInst)) == NULL)\n    return;\n  lpfnBoth = CupProc;\n  lpfnBoth = isCup ? CupProc : LeagueProc;\n  lpfnOdd = GetProcAddress(hLib, "Cup");\n  lpfnGiven = CupProc;\n  match.lpfnFar = LeagueProc;\n}
void Stop(void)\n{\n  static FARPROC lpfnHere;\n  FARPROC lpfnOther, lpfnLocal;\n  extern FARPROC lpfnFar;\n  lpfnHere = lpfnLocal = CupProc;\n  lpfnSet = lpfnFar = NULL;\n}\n`,
    );
    const given = (name: string) => [read.given(name).procedures, read.given(name).isPrivate];
    expect(given("lpfnSet")).toEqual([["CupProc"], true]);
    expect(given("lpfnOwn")).toEqual([[], true]);
    expect(given("lpfnFar")).toEqual([["CupProc"], false]);
    expect(given("lpfnBoth")).toEqual([["CupProc", null], false]);
    expect(given("lpfnOdd")).toEqual([[null], false]);
    expect(given("lpfnTable")).toEqual([[null], false]);
    for (const own of ["lpfnGiven", "lpfnHere", "lpfnLocal"]) expect(given(own)).toEqual([[], false]);
    const [start, stop] = read.functions;
    expect(["lpfnGiven", "lpfnSet", "lpfnFar"].filter((name) => read.owns(name, start!))).toEqual(["lpfnGiven"]);
    expect(["lpfnHere", "lpfnLocal", "lpfnSet", "lpfnFar"].filter((name) => read.owns(name, stop!))).toEqual(["lpfnHere", "lpfnLocal"]);
  });

  it("sees whose a variable is past a directive, a value, a prototype and a pointer to a function", () => {
    const read = source(
      `#include <windows.h>\nstatic FARPROC lpfnFirst;\n#define CUPS \\\n  4\nstatic FARPROC lpfnSecond;\n
void Swap(HANDLE h)\n{\n  FARPROC lpOld = lpfnCup, lpAway = Pick(h, 1), lpHome;\n  int rc = Check((FARPROC)lpfnLeague);\n  BOOL (CALLBACK *lpfnHook)(HWND, UINT);\n  BOOL FAR PASCAL LeagueProc();\n  if (h) lpfnGoal = lpOld;\n  lpfnCup = CupProc;\n  lpfnLeague = LeagueProc;\n}
void Remember(FARPROC CupProc)\n{\n  lpfnGiven = CupProc;\n  MakeThunk(&lpfnThunk, h);\n  if (h && lpfnLeague) Kick();\n}\n`,
    );
    expect(["lpfnFirst", "lpfnSecond", "lpfnCup"].map((name) => read.given(name).isPrivate)).toEqual([true, true, false]);
    const names = ["lpOld", "lpAway", "lpHome", "lpfnHook", "lpfnCup", "lpfnLeague", "LeagueProc", "lpfnGoal"];
    expect(names.filter((name) => read.owns(name, read.functions[0]!))).toEqual(["lpOld", "lpAway", "lpHome", "lpfnHook"]);
    const given = (name: string) => read.given(name).procedures;
    expect(["lpfnCup", "lpfnLeague", "lpfnGiven", "lpfnGoal", "lpfnThunk"].map(given)).toEqual([["CupProc"], ["LeagueProc"], [null], [null], [null]]);
  });

  it("names the procedure that a condition makes for the dialog in its arm", () => {
    const arm = (id: number, name: string) => `case ${id}:\n  if ((lpProc = MakeProcInstance(${name}Proc, hInst)) != NULL) {\n    DialogBox(hInst, "${name}", hWnd, lpProc);\n  }\n  break;`;
    expect(dialogs(`switch (id) {\n${arm(1, "Cup")}\n${arm(2, "League")}\n}`).map((o) => [o.resource, o.procedure])).toEqual([["Cup", "CupProc"], ["League", "LeagueProc"]]);
  });

  it("tells a comparison of the click from one of a state", () => {
    const read = (test: string) => source(`BOOL FAR PASCAL MatchProc(HWND hDlg, unsigned msg, WORD wParam, LONG lParam)\n{\n  int id = LOWORD(wParam), idChecked = IDC_NONE;\n  if (${test}) Kick();\n}\n`).testing("IDC_KICK").map((t) => t.isClick);
    for (const test of ["wParam == IDC_KICK", "LOWORD(wParam) == IDC_KICK", "IDC_KICK == LOWORD(wParam)", "IDC_KICK == wParam", "id == IDC_KICK"]) expect(read(test)).toEqual([true]);
    expect(read("idChecked == IDC_KICK")).toEqual([false]);
    expect(read("idChecked == IDC_KICK || wParam == IDC_KICK")).toEqual([true]);
  });

  it("sends clicks on only where one that is not known is sent", () => {
    const sendsOn = (body: string): boolean => {
      const read = source(`BOOL FAR PASCAL MatchProc(HWND hDlg, unsigned msg, WORD wParam, LONG lParam)\n{\n${body}\n}\n`);
      return read.sendsOn(read.functions[0]!);
    };
    const send = "SendMessage(hwndPitch, WM_COMMAND, wParam, 0L);";
    expect(sendsOn(send)).toBe(true);
    expect(sendsOn(`switch (msg) {\ncase WM_COMMAND:\n  if (wParam == IDOK) { EndDialog(hDlg, 1); break; }\n  ${send}\n}`)).toBe(true);
    expect(sendsOn(`switch (LOWORD(wParam)) {\ncase IDOK: { Kick(); }\ndefault: ${send}\n}`)).toBe(true);
    expect(sendsOn(`if (wParam != IDOK) ${send}`)).toBe(true);
    expect(sendsOn(`switch (wParam) {\ncase IDC_HELP: ${send} break;\ndefault: break;\n}`)).toBe(false);
    expect(sendsOn(`switch (wParam) {\ncase IDC_HELP:\n  if (isCup) { ${send} }\n  break;\n}`)).toBe(false);
    expect(sendsOn(`if (msg == WM_COMMAND && wParam == IDC_HELP) { Kick(); ${send} }`)).toBe(false);
    expect(sendsOn(`if (IDC_HELP == LOWORD(wParam)) ${send}`)).toBe(false);
    expect(sendsOn("SendMessage(hwndPitch, WM_COMMAND, IDC_HELP, 0L);")).toBe(false);
  });

  it("takes a comparison with the answer of a dialog for no test of a button", () => {
    const testing = (body: string) => source(`void ShowMatch(HWND hWnd, unsigned msg, WORD wParam)\n{\n${body}\n}\n`).testing("IDC_KICK").length;
    expect(testing("if (DialogBox(hInst, box, hWnd, (FARPROC)CupProc) == IDC_KICK) Kick();")).toBe(0);
    expect(testing("if (IDC_KICK == ShowBox(hWnd)) Kick();")).toBe(0);
    for (const test of ["wParam == IDC_KICK", "(wParam) == IDC_KICK", "IDC_KICK == wParam", "LOWORD(wParam) == IDC_KICK", "IDC_KICK == LOWORD(wParam)", "GetDlgCtrlID((HWND)lParam) == IDC_KICK", "GetWindowLongPtr((HWND)lParam, GWLP_ID) == IDC_KICK", "CMDID((WORD)wParam) == IDC_KICK", "IDC_KICK == CMDID(wParam)"]) {
      expect(testing(`if (${test}) Kick();`)).toBe(1);
    }
  });

  it("finds the procedure a window procedure made for an earlier message", () => {
    const body = `static FARPROC lpProc;\nswitch (msg) {\ncase WM_CREATE:\n  lpProc = MakeProcInstance(CupProc, hInst);\n  break;\ncase WM_COMMAND:\n  DialogBox(hInst, "Cup", hWnd, lpProc);\n  break;\n}`;
    expect(dialogs(body)).toMatchObject([{ procedure: "CupProc", oneOfSeveral: false }]);
  });

  it("answers a window's menu by the procedure of the same class, however near the next class is", () => {
    const body = `wc.lpfnWndProc = MatchWndProc;\nwc.a = 1;\nwc.b = 2;\nwc.c = 3;\nwc.lpszMenuName = MAKEINTRESOURCE(MENU_MATCH);\nif (!RegisterClass(&wc)) return;\nwc.lpfnWndProc = PitchWndProc;\nwc.lpszMenuName = NULL;\nRegisterClass(&wc);`;
    expect(source(`void RegisterMatch(void)\n{\n${body}\n}\n`).menus).toMatchObject([{ resource: "MENU_MATCH", procedure: "MatchWndProc" }]);
  });

  it("answers a common dialog's template by the hook of the same variable", () => {
    const rows = (body: string) => dialogs(body).map((o) => [o.callName, o.resource, o.procedure]);
    expect(rows("other.lpfnHook = OtherHook;\ncf.lpfnHook = (FONTHOOK)FontHook;\ncf.lpTemplateName = MAKEINTRESOURCE(DLG_FONT);\nof.lpfnHook = FileHook;")).toEqual([["lpTemplateName", "DLG_FONT", "FontHook"]]);
    expect(rows("other.lpfnHook = OtherHook;\nstate->cf.lpTemplateName = \"Font\";")).toEqual([["lpTemplateName", "Font", null]]);
    const again = 'of.lpfnHook = OpenHook;\nof.a = 1;\nof.b = 2;\nof.c = 3;\nof.lpTemplateName = "Open";\nGetOpenFileName(&of);\nof.lpfnHook = SaveHook;\nof.lpTemplateName = "Save";\nGetSaveFileName(&of);';
    expect(rows(again).map((r) => r[2])).toEqual(["OpenHook", "SaveHook"]);
    expect(rows(again.replaceAll("&of", "of").replaceAll("of.", "of->")).map((r) => r[2])).toEqual(["OpenHook", "SaveHook"]);
    expect(rows('if (isSave) {\n  of.lpTemplateName = "Save";\n  of.lpfnHook = SaveHook;\n} else {\n  of.lpTemplateName = "Open";\n  of.lpfnHook = OpenHook;\n}').map((r) => r[2])).toEqual(["SaveHook", "OpenHook"]);
    expect(rows("cf.lpTemplateName = NULL;\ncf.lpTemplateName = (LPSTR)0;")).toEqual([]);
  });
});
