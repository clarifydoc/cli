import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { analyze as analyzeProject } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";

const dialog = (name: string, ...ids: string[]): string => `${name} DIALOG 0, 0, 100, 100\nBEGIN\n${ids.map((id) => `  PUSHBUTTON "x", ${id}, 1, 1, 9, 9\n`).join("")}END\n`;

/** Each folder is a program of its own: which function answers, and what leads where, in C++ that is easy to read wrongly. */
const FILES: Record<string, string> = {
  // A helper that gets each message first is not what answers; neither is a method of the opener's class with the helper's name.
  "helper/app.rc": `#include "ids.h"\n${dialog("IDD_LINEUP", "IDC_KICK")}${dialog("IDD_RULES", "IDOK")}`,
  "helper/ids.h": "#define IDD_LINEUP 101\n#define IDD_RULES 102\n#define IDC_KICK 201\n",
  "helper/window.h": `
class Resizer { public: BOOL relay(UINT message, WPARAM wParam, LPARAM lParam); };
class Hints { public: BOOL onMessage(UINT message, WPARAM wParam, LPARAM lParam); };
class MainWindow { public: void showRules(); BOOL onMessage(UINT message, WPARAM wParam, LPARAM lParam); };
`,
  "helper/window.cpp": `
#include "window.h"
#include "ids.h"
extern Hints *g_hints;
BOOL Resizer::relay(UINT message, WPARAM wParam, LPARAM lParam) { return FALSE; }
BOOL MainWindow::onMessage(UINT message, WPARAM wParam, LPARAM lParam) { return TRUE; }
static BOOL CALLBACK LineupProc(HWND hwnd, UINT message, WPARAM wParam, LPARAM lParam) {
  static Resizer resizer;
  if (resizer.relay(message, wParam, lParam)) return TRUE;
  switch (message) {
    case WM_COMMAND:
      switch (LOWORD(wParam)) { case IDC_KICK: return TRUE; }
  }
  return FALSE;
}
static BOOL CALLBACK RulesProc(HWND hwnd, UINT message, WPARAM wParam, LPARAM lParam) {
  g_hints->onMessage(message, wParam, lParam);
  if (message == WM_CLOSE) EndDialog(hwnd, 0);
  return FALSE;
}
void openLineup(HWND hwnd) { DialogBox(0, MAKEINTRESOURCE(IDD_LINEUP), hwnd, LineupProc); }
void MainWindow::showRules() { DialogBox(0, MAKEINTRESOURCE(IDD_RULES), 0, RulesProc); }
`,
  // The procedure of another class than the opener's asks an object of its own class.
  "other/app.rc": `#include "ids.h"\n${dialog("IDD_KIT", "IDC_SHIRT")}`,
  "other/ids.h": "#define IDD_KIT 101\n#define IDC_SHIRT 201\n",
  "other/kit.cpp": `
#include "ids.h"
class KitBox { public: static BOOL CALLBACK boxProc(HWND hwnd, UINT message, WPARAM wParam, LPARAM lParam); BOOL answer(UINT message, WPARAM wParam, LPARAM lParam); };
class SquadBox { public: void openKit(); BOOL answer(UINT message, WPARAM wParam, LPARAM lParam); };
BOOL CALLBACK KitBox::boxProc(HWND hwnd, UINT message, WPARAM wParam, LPARAM lParam) {
  KitBox *box = (KitBox *)GetWindowLongPtr(hwnd, GWLP_USERDATA);
  return box ? box->answer(message, wParam, lParam) : FALSE;
}
BOOL KitBox::answer(UINT message, WPARAM wParam, LPARAM lParam) { return LOWORD(wParam) == IDC_SHIRT; }
BOOL SquadBox::answer(UINT message, WPARAM wParam, LPARAM lParam) { return FALSE; }
void SquadBox::openKit() { DialogBox(0, MAKEINTRESOURCE(IDD_KIT), 0, KitBox::boxProc); }
`,
  // A keyword before a name outside every class is no receiver.
  "outside/app.rc": `#include "ids.h"\n${dialog("IDD_HOME", "IDOK")}${dialog("IDD_AWAY", "IDOK")}`,
  "outside/ids.h": "#define IDD_HOME 101\n#define IDD_AWAY 102\n",
  "outside/side.cpp": `
#include "ids.h"
BOOL CALLBACK HomeProc(HWND hwnd, UINT message, WPARAM wParam, LPARAM lParam) { return FALSE; }
BOOL CALLBACK AwayProc(HWND hwnd, UINT message, WPARAM wParam, LPARAM lParam) { return FALSE; }
INT_PTR ShowSide(HWND hwnd, int id, DLGPROC proc) { return DialogBox(0, MAKEINTRESOURCE(id), hwnd, proc); }
INT_PTR home(HWND hwnd) { return ::ShowSide(hwnd, IDD_HOME, HomeProc); }
void away(HWND hwnd, bool quiet) { if (quiet) return; else ::ShowSide(hwnd, IDD_AWAY, AwayProc); }
`,
  // One name for two locals: each call means the one of its block.
  "blocks/app.rc": `#include "ids.h"\n${dialog("IDD_MATCH", "IDC_COACH", "IDC_PLAYER")}${dialog("IDD_COACH", "IDOK")}${dialog("IDD_PLAYER", "IDOK")}${dialog("IDD_BASE", "IDOK")}`,
  "blocks/ids.h": "#define IDD_MATCH 101\n#define IDD_COACH 102\n#define IDD_PLAYER 103\n#define IDD_BASE 104\n#define IDC_COACH 201\n#define IDC_PLAYER 202\n",
  "blocks/match.cpp": `
#include "ids.h"
class CoachDlg : public CDialog { public: enum { IDD = IDD_COACH }; };
class PlayerDlg : public CDialog { public: enum { IDD = IDD_PLAYER }; };
class BaseDlg : public CDialog { public: enum { IDD = IDD_BASE }; BaseDlg(UINT id) : CDialog(id) {} };
class SideDlg : public BaseDlg { public: SideDlg() : BaseDlg(IDD_COACH) {} SideDlg(int away) : BaseDlg(IDD_PLAYER) {} };
class MatchDlg : public CDialog { public: enum { IDD = IDD_MATCH }; void OnPick(UINT id); DECLARE_MESSAGE_MAP() };
BEGIN_MESSAGE_MAP(MatchDlg, CDialog)
  ON_BN_CLICKED(IDC_COACH, OnPick)
  ON_BN_CLICKED(IDC_PLAYER, OnPick)
END_MESSAGE_MAP()
void MatchDlg::OnPick(UINT id) {
  switch (id) {
    case IDC_COACH: {
      CoachDlg dlg;
      dlg.DoModal();
      break;
    }
    case IDC_PLAYER: {
      PlayerDlg dlg;
      dlg.DoModal();
      break;
    }
  }
}
void showSide() {
  SideDlg side;
  side.DoModal();
}
`,
  // Two programs that each have a dialog of one name keep no translations of one.
  "about/club.rc": `#include "ids.h"\n${dialog("IDD_ABOUT", "IDC_SITE", "IDC_NAME")}`,
  "about/coach.rc": `#include "ids.h"\nLANGUAGE LANG_ENGLISH, SUBLANG_ENGLISH_US\n${dialog("IDD_ABOUT", "IDC_LICENCE")}`,
  "about/ids.h": "#define IDD_ABOUT 101\n#define IDC_SITE 201\n#define IDC_NAME 202\n#define IDC_LICENCE 203\n",
  "about/coach.c": `
#include "ids.h"
void ShowAbout(HWND hwnd) { DialogBox(0, MAKEINTRESOURCE(IDD_ABOUT), hwnd, 0); }
`,
  // Overloads: the number of arguments says which is meant, or nothing does.
  "overloads/app.rc": `#include "ids.h"\n${dialog("IDD_BOARD", "IDOK")}${dialog("Score", "IDOK")}`,
  "overloads/ids.h": "#define IDD_BOARD 101\n",
  "overloads/board.cpp": `
#include "ids.h"
class Board { public: void show(int id); void show(const char *text); void open(int id, HWND hwnd); void open(const char *text); };
void Board::show(int id) { DialogBox(0, MAKEINTRESOURCE(id), 0, 0); }
void Board::show(const char *text) { MessageBoxA(0, text, "Board", 0); }
void Board::open(int id, HWND hwnd) { DialogBox(0, MAKEINTRESOURCE(id), hwnd, 0); }
void Board::open(const char *text) { MessageBoxA(0, text, "Board", 0); }
void warn() { Board board; board.show("Score"); }
void ask() { Board board; board.open("Score"); }
void start(HWND hwnd) { Board board; board.open(IDD_BOARD, hwnd); }
`,
  // A method that a base calls on the object is that of the object's class.
  "derived/app.rc": `#include "ids.h"\n${dialog("IDD_PAGE", "IDOK")}${dialog("IDD_FIRST", "IDOK")}${dialog("IDD_SECOND", "IDOK")}`,
  "derived/ids.h": "#define IDD_PAGE 101\n#define IDD_FIRST 102\n#define IDD_SECOND 103\n",
  "derived/page.cpp": `
#include "ids.h"
class FirstDlg : public CDialog { public: enum { IDD = IDD_FIRST }; };
class SecondDlg : public CDialog { public: enum { IDD = IDD_SECOND }; };
class BasePage : public CDialog { public: BOOL OnInitDialog(); virtual void warmUp(); };
class DrillPage : public BasePage { public: enum { IDD = IDD_PAGE }; void warmUp(); };
BOOL BasePage::OnInitDialog() { warmUp(); return TRUE; }
void BasePage::warmUp() { FirstDlg first; first.DoModal(); }
void DrillPage::warmUp() { SecondDlg second; second.DoModal(); }
`,
};

describe("dialogs of C++ programs", () => {
  let dir = "";
  let rows: string[] = [];
  let map: string[] = [];
  let spoken: string[] = [];
  /** What starts or ends at a dialog of a program: `opener -> dialog` and `dialog -> procedure`. */
  const of = (program: string): string[] => rows.filter((r) => r.startsWith(`${program}/`)).map((r) => r.slice(program.length + 1));
  const steps = (program: string): string[] => map.filter((r) => r.startsWith(`${program}/`)).map((r) => r.slice(program.length + 1));

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "clarifydoc-winres-openers-"));
    for (const [path, text] of Object.entries(FILES)) {
      await mkdir(dirname(join(dir, "in", path)), { recursive: true });
      await writeFile(join(dir, "in", path), text);
    }
    await analyzeProject({ projectRoot: join(dir, "in"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    const summary = await loadReportSummary(join(dir, "out"));
    const isScript = (file: string): boolean => file.endsWith(".rc");
    rows = summary.symbolLinks
      .filter((l) => (isScript(l.sourceFile) && l.sourceSymbol !== "<component>") || isScript(l.targetFile))
      .map((l) => `${dirname(l.sourceFile)}/${l.sourceSymbol} -> ${l.targetSymbol}${l.confidence === "INFERRED" ? "" : ` ${l.confidence}`}`)
      .sort();
    map = (summary.screenFlow?.edges ?? []).map((e) => `${dirname(e.from)}/${e.from.split("#")[1]} -${e.via}-> ${e.to.split("#")[1]}`).sort();
    spoken = summary.screens.filter((s) => s.otherLanguages).map((s) => s.filePath);
  }, 60_000);
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it("keeps the procedure that reads the clicks, whatever helper gets each message first", () => {
    expect(of("helper")).toEqual(["IDD_LINEUP -> LineupProc", "IDD_RULES -> RulesProc", "MainWindow.showRules -> IDD_RULES", "openLineup -> IDD_LINEUP"]);
  });

  it("asks the object of the procedure's class, not the opener's", () => {
    expect(of("other")).toEqual(["IDD_KIT -> KitBox.answer", "SquadBox.openKit -> IDD_KIT"]);
  });

  it("reads a call outside every class behind a keyword", () => {
    expect(of("outside")).toEqual(["IDD_AWAY -> AwayProc", "IDD_HOME -> HomeProc", "away -> IDD_AWAY", "home -> IDD_HOME"]);
  });

  it("takes the variable of the block the call stands in, and no dialog for a class that names two", () => {
    expect(of("blocks").filter((r) => r.includes(".") || r.startsWith("show"))).toEqual(["MatchDlg.OnPick -> IDD_COACH", "MatchDlg.OnPick -> IDD_PLAYER"]);
    expect(steps("blocks")).toEqual(["IDD_MATCH -IDC_COACH-> IDD_COACH", "IDD_MATCH -IDC_PLAYER-> IDD_PLAYER"]);
  });

  it("takes two dialogs with other controls for no translations", () => {
    expect(of("about")).toEqual([]);
    expect(spoken).toEqual([]);
  });

  it("takes the overload with as many parameters, and none where two have", () => {
    expect(of("overloads")).toEqual(["start -> IDD_BOARD"]);
  });

  it("runs the method of the object's own class", () => {
    expect(steps("derived")).toEqual(["IDD_PAGE -warmUp-> IDD_SECOND"]);
  });
});
