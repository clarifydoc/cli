import { describe, expect, it } from "vitest";
import type { FileAnalysis } from "../../../types/analysis.js";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { tokensOf } from "./tokens.js";

const read = (text: string): FileAnalysis => extractWithRegex(text, "match/match.rc", "winres") as FileAnalysis;
const dialog = (body: string, header = ""): string => `DLG_SCORE DIALOG 10, 20, 100, 50\n${header}BEGIN\n${body}\nEND\n`;
const controls = (body: string) => read(dialog(body)).screens![0]!.components;

describe("Windows resource scripts", () => {
  it("reads a dialog as a screen and as the function its opener reaches", () => {
    const { screens, functions } = read(dialog('    PUSHBUTTON "&Kick off", IDC_KICKOFF, 4, 8, 40, 14', 'STYLE WS_POPUP | WS_CAPTION\nCAPTION "Match ""A"""\nFONT 8, "Helv"\n'));
    expect(screens).toMatchObject([{ name: "DLG_SCORE", formType: "Dialog", caption: 'Match "A"', dimensions: { width: 150, height: 81 } }]);
    expect(functions).toMatchObject([{ name: "DLG_SCORE", line: 1, endLine: 7, isExported: true }]);
    expect(screens![0]!.components).toMatchObject([
      { name: "IDC_KICKOFF", componentType: "Button", caption: "Kick off", position: { left: 6, top: 13, width: 60, height: 23 }, events: ["click → DLG_SCORE.IDC_KICKOFF"], line: 6 },
    ]);
  });

  it("reads each way a control is written", () => {
    const rows = controls(
      [
        '    LTEXT "Goals:", -1, 1, 1, 10, 8',
        "    EDITTEXT IDC_GOALS, 1, 1, 10, 8, ES_READONLY | WS_BORDER",
        "    LISTBOX IDC_PLAYERS, 1, 1, 10, 8, LBS_NOTIFY |",
        "            WS_VSCROLL",
        '    CONTROL "Home", IDC_HOME, "button", BS_AUTORADIOBUTTON | WS_TABSTOP, 1, 1, 10, 8',
        '    CONTROL "Kit", -1, "Button", BS_GROUPBOX, 1, 1, 10, 8',
        '    CONTROL "", IDC_PITCH, "PitchView", WS_CHILD | NOT WS_VISIBLE, 1, 1, 10, 8',
        "    ICON MatchIcon, IDC_STATIC, 3, 4",
        '    DEFPUSHBUTTON "Go", IDC_BASE + 1, 1, 1, 10, 8, WS_DISABLED',
        '    PUSHBUTTON "Off", IDC_OFF, LEFT_EDGE, 1, 10, 8',
      ].join("\n"),
    );
    expect(rows.map((c) => [c.name, c.componentType, c.category])).toEqual([
      ["Label", "Label", "display"],
      ["IDC_GOALS", "Edit", "input"],
      ["IDC_PLAYERS", "ListBox", "data"],
      ["IDC_HOME", "RadioButton", "action"],
      ["GroupBox", "GroupBox", "container"],
      ["IDC_PITCH", "PitchView", "custom"],
      ["Icon", "Icon", "display"],
      ["IDC_BASE+1", "Button", "action"],
      ["IDC_OFF", "Button", "action"],
    ]);
    expect(rows[1]!.constraints).toEqual({ readOnly: true });
    expect(rows[5]!.visible).toBe(false);
    expect(rows[6]).toMatchObject({ position: null, origin: { left: 5, top: 7 }, caption: null });
    expect(rows[7]!.constraints).toEqual({ disabled: true });
    expect(rows[8]!.position).toBeNull();
  });

  it("makes elements of what a person uses, not of labels and controls without an id", () => {
    const { interactiveElements } = read(dialog('    LTEXT "Goals:", IDC_LABEL, 1, 1, 10, 8\n    PUSHBUTTON "Off", -1, 1, 1, 10, 8\n    COMBOBOX IDC_CLUB, 1, 1, 10, 8'));
    expect(interactiveElements).toEqual([{ element: "select", event: "change", handler: "DLG_SCORE.IDC_CLUB", line: 5 }]);
  });

  it("reads a menu with its popups", () => {
    const { screens } = read(
      'MatchMenu MENU DISCARDABLE\n{\n  POPUP "&Match"\n  {\n    MENUITEM "&New\\tCtrl+N", IDM_NEW, GRAYED\n    MENUITEM SEPARATOR\n    POPUP "Score && time"\n    {\n      MENUITEM "Goal", IDM_GOAL\n    }\n    MENUITEM "E&xit", IDM_EXIT\n  }\n  MENUITEM "&Help", IDM_HELP\n}\n',
    );
    const names = (list: NonNullable<typeof screens>[number]["components"]): unknown[] => list.map((c) => (c.children.length > 0 ? [c.name, names(c.children)] : c.name));
    expect(screens).toMatchObject([{ name: "MatchMenu", formType: "Menu", dimensions: null }]);
    expect(names(screens![0]!.components)).toEqual([["Match", ["IDM_NEW", ["Score & time", ["IDM_GOAL"]], "IDM_EXIT"]], "IDM_HELP"]);
    expect(screens![0]!.components[0]!.children[0]).toMatchObject({ caption: "New", constraints: { disabled: true } });
  });

  it("reads a statement whose text has no comma behind it", () => {
    expect(read('MatchMenu MENU\nBEGIN\n  MENUITEM "&Goal"  IDM_GOAL\n  MENUITEM "&Foul"  IDM_FOUL, GRAYED\nEND\n').screens![0]!.components.map((c) => [c.name, c.caption, c.constraints])).toEqual([
      ["IDM_GOAL", "Goal", undefined], ["IDM_FOUL", "Foul", { disabled: true }],
    ]);
    expect(read(dialog('    PUSHBUTTON "Off" IDC_OFF, 4, 8, 40, 16')).screens![0]!.components).toMatchObject([
      { name: "IDC_OFF", caption: "Off", position: { left: 6, top: 13, width: 60, height: 26 } },
    ]);
  });

  it("tells a macro the text goes on with from an id behind a missing comma", () => {
    expect(read('MatchMenu MENU\nBEGIN\n  MENUITEM TEXT("&Goal"), IDM_GOAL\n  MENUITEM "&Draw\\t" KEY_DRAW, IDM_DRAW\nEND\n').screens![0]!.components.map((c) => c.name)).toEqual(["IDM_GOAL", "IDM_DRAW"]);
    expect(
      read(
        dialog(
          '    PUSHBUTTON TEXT("Kick"), IDC_KICK, 4, 8, 40, 16\n    PUSHBUTTON ("Pass"), IDC_PASS, 4, 8, 40, 16\n    LTEXT "Cup " CUP_YEAR, IDC_YEAR, 4, 8, 40, 16, SS_LEFT\n' +
            '    LTEXT "Cup " CUP_YEAR, -1, 4, 8, 40, 16\n    LTEXT "Home" IDC_HOME, 4, 8, 40, 16, SS_LEFT\n    CONTROL "Away" IDC_AWAY, "BUTTON", BS_AUTOCHECKBOX, 4, 8, 40, 16',
        ),
      ).screens![0]!.components.map((c) => c.name),
    ).toEqual(["IDC_KICK", "IDC_PASS", "IDC_YEAR", "Label", "IDC_HOME", "IDC_AWAY"]);
  });

  it("reads menu items that share a line, and an id that has the name of a keyword", () => {
    const { screens } = read('MatchMenu MENU\n{ POPUP "&Match" { MENUITEM "Goal", IDM_GOAL MENUITEM "Foul", IDM_FOUL, GRAYED MENUITEM SEPARATOR }\n  MENUITEM "Pop", POPUP }\n');
    const [match, pop] = screens![0]!.components;
    expect(match!.children.map((c) => [c.name, c.constraints])).toEqual([["IDM_GOAL", undefined], ["IDM_FOUL", { disabled: true }]]);
    expect(pop!.name).toBe("POPUP");
  });

  it("keeps the arm a literal chooses", () => {
    const one = (name: string): string => `${name} DIALOG 0, 0, 10, 10\nBEGIN\nEND\n`;
    const names = (text: string) => (read(text).screens ?? []).map((s) => s.name);
    expect(names(`#if 1\n${one("A")}#elif HOME\n${one("B")}#else\n${one("C")}#endif\n${one("D")}`)).toEqual(["A", "D"]);
    expect(names(`#if 0\n${one("A")}#elif 1\n${one("B")}#else\n${one("C")}#endif\n`)).toEqual(["B"]);
    expect(names(`#if HOME\n${one("A")}#elif 0\n${one("B")}#else\n${one("C")}#endif\n`)).toEqual(["A", "C"]);
    expect(names(`#if 0\n#if 1\n${one("A")}#endif\n#else\n${one("B")}#endif\n`)).toEqual(["B"]);
  });

  it("keeps the first of two arms and tells a menu from the dialog of its name", () => {
    const { screens } = read(
      '#ifdef HOME\nMatch DIALOG 0, 0, 10, 10\nBEGIN\nEND\n#else\nMATCH DIALOG 0, 0, 90, 90\nBEGIN\nEND\n#endif\nMatch MENU\nBEGIN\n  MENUITEM "Go", IDM_GO\nEND\n',
    );
    expect(screens!.map((s) => [s.name, s.formType, s.dimensions?.width])).toEqual([["Match", "Dialog", 15], ["Match.menu", "Menu", undefined]]);
  });

  it("reads an extended dialog with control data", () => {
    const { screens } = read('100 DIALOGEX 0, 0, 40, 40, 7\nEXSTYLE WS_EX_TOPMOST\nBEGIN\n  CONTROL "", IDC_A, "PitchView", 0, 1, 1, 8, 8, WS_EX_LEFT, 5\n  BEGIN\n    1, 2\n  END\n  PUSHBUTTON "B", IDC_B, 1, 1, 8, 8\nEND\n');
    expect(screens!.map((s) => [s.name, s.components.map((c) => c.name)])).toEqual([["100", ["IDC_A", "IDC_B"]]]);
  });

  it("finds no dialog in comments, strings, dead arms and other resources", () => {
    const { screens, functions } = read(
      [
        "/*", "OLD DIALOG 0, 0, 10, 10", "BEGIN", "END", "*/", "// OLD MENU", "#if 0", "OLD DIALOG 0, 0, 10, 10", "BEGIN", "END", "#endif",
        "STRINGTABLE", "BEGIN", '  IDS_A, "x DIALOG 1, 2"', "END", "#define DIALOG_MENU 4", "MatchIcon ICON match.ico", "ACCEL ACCELERATORS", "BEGIN", '  "N", IDM_NEW, CONTROL', "END",
      ].join("\n"),
    );
    expect(screens ?? []).toEqual([]);
    expect(functions).toEqual([]);
  });

  it("reads a dialog whose block never closes up to the next one", () => {
    const { screens } = read('ONE DIALOG 0, 0, 10, 10\nBEGIN\n  PUSHBUTTON "A", IDC_A, 1, 1, 8, 8\nTWO DIALOG 0, 0, 10, 10\nBEGIN\n  PUSHBUTTON "B", IDC_B, 1, 1, 8, 8\nEND\n');
    expect(screens!.map((s) => [s.name, s.components.map((c) => c.name)])).toEqual([["ONE", ["IDC_A"]], ["TWO", ["IDC_B"]]]);
  });

  it("reads strings: quotes doubled or escaped, a path's last backslash, parts side by side", () => {
    const texts = tokensOf('"say ""go""", "\\"go\\" now", "C:\\", "one " "two" L"three"').filter((t) => t.kind === "string").map((t) => t.text);
    expect(texts).toEqual(['say "go"', '"go" now', "C:\\", "one twothree"]);
  });

  it("gives each screen the language stated last before it, or in its own head", () => {
    const { screens } = read(
      [
        "LANGUAGE LANG_GERMAN, SUBLANG_GERMAN_AUSTRIAN",
        dialog('    LTEXT "Tore", -1, 1, 1, 10, 8'),
        "LANGUAGE 9, 1",
        "DLG_CUP DIALOG 1, 1, 9, 9",
        "LANGUAGE LANG_DANISH, SUBLANG_DEFAULT",
        "BEGIN",
        "END",
        "DLG_KIT DIALOG 1, 1, 9, 9",
        "BEGIN",
        "END",
        "LANGUAGE LANG_NEUTRAL, SUBLANG_NEUTRAL",
        "DLG_HORN DIALOG 1, 1, 9, 9",
        "BEGIN",
        "END",
      ].join("\n"),
    );
    expect(screens!.map((s) => [s.name, s.language])).toEqual([
      ["DLG_SCORE", "German (Austrian)"],
      ["DLG_CUP", "Danish"],
      ["DLG_KIT", "English (US)"],
      ["DLG_HORN", undefined],
    ]);
  });
});
