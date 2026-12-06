import { describe, it, expect } from "vitest";
import { buildSymbolLinks } from "./symbol-linker.js";
import { extractWithRegex } from "./regex-extractor.js";
import type { FileAnalysis, Language } from "../types/analysis.js";

/**
 * Procedures of a VB6 standard module and of a VB.NET `Module` are global to their project: callable bare, with any
 * letter case, from any file of it. Real extraction, then the linker.
 */

const read = (path: string, source: string, projectId = "root", language: Language = "vb"): FileAnalysis => {
  const a = extractWithRegex(source, path, language);
  a.projectId = projectId;
  return a;
};
const reach = (analyses: FileAnalysis[], from: string) =>
  buildSymbolLinks(analyses).filter((l) => l.sourceSymbol === from).map((l) => `${l.callName} -> ${l.targetFile}::${l.targetSymbol}`).sort();

describe("VB6 standard module procedures", () => {
  const bas = read("Helpers.bas", `Attribute VB_Name = "Helpers"
Option Explicit
Public Sub LogIt(msg As String)
End Sub
Public Function Fee() As Integer
  Fee = 1
End Function
Private Sub Hidden()
End Sub
Sub Implicit()
End Sub
`);
  const other = read("Other.bas", `Attribute VB_Name = "Other"
Public Sub Spare()
End Sub
`);

  it("states the public procedures and the module's name as facts", () => {
    expect(bas.projectGlobals).toEqual([
      { name: "LogIt", symbol: "LogIt", module: "Helpers" },
      { name: "Fee", symbol: "Fee", module: "Helpers" },
      { name: "Implicit", symbol: "Implicit", module: "Helpers" },
    ]);
  });

  it("links a form's bare, Call, function and module-qualified calls, whatever the letter case", () => {
    const form = read("Match.frm", `VERSION 5.00
Attribute VB_Name = "Match"
Private Sub cmdKickoff_Click()
  LogIt "x"
  n = fee()
  Helpers.LogIt "z"
  Implicit
End Sub
`);
    expect(reach([bas, other, form], "cmdKickoff_Click")).toEqual([
      "Helpers.LogIt -> Helpers.bas::LogIt",
      "Implicit -> Helpers.bas::Implicit",
      "LogIt -> Helpers.bas::LogIt",
      "fee -> Helpers.bas::Fee",
    ]);
  });

  it("links nothing for a Private procedure, a name two modules declare, or a form's own Sub of that name", () => {
    const twin = read("Twin.bas", `Attribute VB_Name = "Twin"
Public Sub LogIt(msg As String)
End Sub
`);
    const form = read("Match.frm", `Attribute VB_Name = "Match"
Private Sub cmdKickoff_Click()
  Hidden
  LogIt "x"
  Spare
  Local
End Sub
Private Sub Local()
End Sub
`);
    const own = reach([bas, other, twin, form], "cmdKickoff_Click");
    expect(own).toEqual(["Local -> Match.frm::Local", "Spare -> Other.bas::Spare"]);
  });

  it("keeps a local or parameter of the procedure's name: an array index is no call", () => {
    const form = read("Match.frm", `Attribute VB_Name = "Match"
Private Sub cmdKickoff_Click()
  Dim Fee(3&) As Long, n As Long
  n = Fee(0&)
  LogIt "x"
End Sub
Private Sub Other_Click(ByVal Implicit As Long)
  Implicit
End Sub
Private Sub Third_Click()
  Dim Fee As Variant
  With Other
    Spare
    Shown .Fee(1)
  End With
End Sub
`);
    expect(reach([bas, form], "cmdKickoff_Click")).toEqual(["LogIt -> Helpers.bas::LogIt"]);
    expect(reach([bas, form], "Third_Click")).toEqual([]);
    expect(reach([bas, form], "Other_Click")).toEqual([]);
  });

  it("keeps a constructor call whose type shares its name with a local (names fold together)", () => {
    const caller = read("Maker.vb", `Public Class Maker
    Public Function Build() As Player
        Dim player As New Player()
        Return player
    End Function
End Class
`);
    const type = read("Player.vb", "Public Class Player\nEnd Class\n");
    expect(reach([caller, type], "Maker.Build")).toEqual(["Player -> Player.vb::Player"]);
  });

  it("does not reach another project's module, a class module's procedure or another language's name", () => {
    const form = read("Match.frm", `Attribute VB_Name = "Match"
Private Sub cmdKickoff_Click()
  LogIt "x"
  Shown
End Sub
`);
    const elsewhere = read("Helpers.bas", `Attribute VB_Name = "Helpers"
Public Sub LogIt(msg As String)
End Sub
`, "league");
    const cls = read("Player.cls", `Attribute VB_Name = "Player"
Public Sub Shown()
End Sub
`);
    const py = read("logit.py", "def LogIt():\n    pass\n", "root", "python");
    expect(reach([elsewhere, cls, py, form], "cmdKickoff_Click")).toEqual([]);
  });
});

describe("VB.NET Module members", () => {
  const modules = read("Helpers.vb", `Public Module Helpers
    Public Sub LogIt(msg As String)
    End Sub
    Friend Function Fee() As Integer
        Return 1
    End Function
    Private Sub Hid()
    End Sub
End Module

Public Class Kit
    Public Sub Shown()
    End Sub
End Class
`);

  it("links a bare call, in any letter case, from a class of another file", () => {
    const caller = read("Caller.vb", `Public Class Caller
    Public Sub RunA()
        LogIt("x")
        logit("y")
        Dim n = Fee()
        Helpers.LogIt("z")
        Hid()
        Shown()
    End Sub
End Class
`);
    const links = reach([modules, caller], "Caller.RunA");
    expect(links).toEqual([
      "Fee -> Helpers.vb::Helpers.Fee",
      "Helpers.LogIt -> Helpers.vb::Helpers.LogIt",
      "LogIt -> Helpers.vb::Helpers.LogIt",
      "logit -> Helpers.vb::Helpers.LogIt",
    ]);
  });

  it("keeps the caller's own method (any arity), an inherited one and a parameter before the module member", () => {
    const own = read("Own.vb", `Public Class Base
    Public Sub Fee(a As Integer, b As Integer)
    End Sub
End Class
Public Class Own
    Inherits Base
    Public Sub LogIt(a As String, b As String)
    End Sub
    Public Sub Run()
        LogIt("x")
        Fee(1)
    End Sub
End Class
Public Class Param
    Public Sub Pass(LogIt As Action)
        LogIt()
    End Sub
End Class
`);
    const links = reach([modules, own], "Own.Run");
    expect(links.filter((l) => l.includes("Helpers.vb"))).toEqual([]);
    expect(reach([modules, own], "Param.Pass")).toEqual([]);
  });

  it("links nothing for a name two modules declare", () => {
    const twin = read("Twin.vb", "Public Module Twin\n    Public Sub LogIt(msg As String)\n    End Sub\nEnd Module\n");
    const caller = read("Caller.vb", "Public Class Caller\n    Public Sub RunA()\n        LogIt(\"x\")\n    End Sub\nEnd Class\n");
    expect(reach([modules, twin, caller], "Caller.RunA")).toEqual([]);
  });

  it("leaves a framework base's listed members and a VB6 form's intrinsic members to their owner", () => {
    const util = read("Util.vb", "Public Module Util\n    Public Sub Show()\n    End Sub\n    Public Sub Close()\n    End Sub\n    Public Sub Spare()\n    End Sub\nEnd Module\n");
    const form = read("MainForm.vb", "Public Class MainForm\n    Inherits System.Windows.Forms.Form\n    Public Sub Run()\n        Show()\n        Close()\n        Spare()\n    End Sub\nEnd Class\n");
    // `Show` and `Close` are the form's; `Spare` is no member of a `Form`, so the module's procedure answers it.
    expect(reach([util, form], "MainForm.Run")).toEqual(["Spare -> Util.vb::Util.Spare"]);
    const bas = read("Mod.bas", "Attribute VB_Name = \"Mod\"\nPublic Sub Refresh()\nEnd Sub\nPublic Sub Show()\nEnd Sub\nPublic Sub Spare()\nEnd Sub\n");
    const frm = read("Match.frm", "VERSION 5.00\nPrivate Sub cmdGo_Click()\n  Refresh\n  Show\n  Spare\nEnd Sub\n");
    expect(reach([bas, frm], "cmdGo_Click")).toEqual(["Spare -> Mod.bas::Spare"]);
  });
});
