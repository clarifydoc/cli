import { describe, it, expect } from "vitest";
import { buildSymbolLinks } from "./symbol-linker.js";
import { extractWithRegex } from "./regex-extractor.js";
import type { FileAnalysis } from "../types/analysis.js";

/**
 * Follow-ups to the VB module members: the twin of a `Property Get` / `Let` pair a read or a write reaches, the two
 * arms of a conditional-compile block, the namespaces a Module is visible through, and a framework base's members.
 * Real extraction, then the linker.
 */

const read = (path: string, source: string): FileAnalysis => {
  const a = extractWithRegex(source, path, "vb");
  a.projectId = "root";
  return a;
};
const reach = (analyses: FileAnalysis[], from: string) =>
  buildSymbolLinks(analyses).filter((l) => l.sourceSymbol === from).map((l) => `${l.callName} -> ${l.targetFile}::${l.targetSymbol}@${l.targetLine}`).sort();

describe("VB6 Property Get / Let twins", () => {
  const bas = read("Scoreboard.bas", `Attribute VB_Name = "Scoreboard"
Public Property Get Goals(ByVal club As String) As Long
  Goals = 1
End Property
Public Property Let Goals(ByVal club As String, ByVal v As Long)
End Property
Public Property Get Shots() As Long
End Property
Public Property Let Shots(ByVal v As Long)
End Property
`);

  it("links a read to Property Get and an assignment to the Let", () => {
    const frm = read("Match.frm", `VERSION 5.00
Private Sub cmdRead_Click()
  n = Goals("home")
End Sub
Private Sub cmdWrite_Click()
  Goals("home") = 3
End Sub
Private Sub cmdQualified_Click()
  n = Scoreboard.Goals("away")
End Sub
Private Sub cmdQualifiedWrite_Click()
  Scoreboard.Goals("away") = 1
End Sub
Private Sub cmdCall_Click()
  Call Goals("home")
End Sub
`);
    expect(reach([bas, frm], "cmdRead_Click")).toEqual(["Goals -> Scoreboard.bas::Goals@2"]);
    expect(reach([bas, frm], "cmdWrite_Click")).toEqual(["Goals -> Scoreboard.bas::Goals@5"]);
    expect(reach([bas, frm], "cmdQualified_Click")).toEqual(["Scoreboard.Goals -> Scoreboard.bas::Goals@2"]);
    expect(reach([bas, frm], "cmdQualifiedWrite_Click")).toEqual(["Scoreboard.Goals -> Scoreboard.bas::Goals@5"]);
    expect(reach([bas, frm], "cmdCall_Click")).toEqual(["Goals -> Scoreboard.bas::Goals@2"]);
  });

  it("links a write to the Set of a property that has one, in a class module too", () => {
    const cls = read("Squad.cls", `Attribute VB_Name = "Squad"
Private mCaptain As Object
Public Property Get Captain(ByVal slot As Long) As Object
  Set Captain = mCaptain
End Property
Public Property Set Captain(ByVal slot As Long, ByVal v As Object)
  Set mCaptain = v
End Property
Public Sub Pick()
  Set Captain(1) = Nothing
End Sub
Public Sub Peek()
  Set x = Captain(1)
End Sub
`);
    expect(reach([cls], "Pick")).toEqual(["Captain -> Squad.cls::Captain@6"]);
    expect(reach([cls], "Peek")).toEqual(["Captain -> Squad.cls::Captain@3"]);
  });

  it("tells Let from Set where a property has both: Set names the object write", () => {
    const cls = read("Slot.cls", `Attribute VB_Name = "Slot"
Public Property Get Value(ByVal i As Long) As Variant
End Property
Public Property Let Value(ByVal i As Long, ByVal v As Variant)
End Property
Public Property Set Value(ByVal i As Long, ByVal v As Variant)
End Property
Public Sub Fill()
  Value(1) = 3
  Set Value(2) = Nothing
End Sub
Public Sub Fill2()
  Set Value(2) = Nothing
End Sub
`);
    expect(reach([cls], "Fill")).toEqual(["Value -> Slot.cls::Value@4"]);
    expect(reach([cls], "Fill2")).toEqual(["Value -> Slot.cls::Value@6"]);
  });

  it("reaches both twins when one procedure reads and writes the same property", () => {
    const cls = read("Squad.cls", `Attribute VB_Name = "Squad"
Private mSize As Long
Public Property Get Size() As Long
  Size = mSize
End Property
Public Property Let Size(ByVal v As Long)
  mSize = v
End Property
Public Sub Transfer()
  n = Size()
  Size() = n + 1
End Sub
Public Sub WriteFirst()
  Size() = 2
  n = Size()
End Sub
Public Sub OneLine()
  Size() = Size() + 1
End Sub
Public Sub ReadOnly()
  n = Size()
  m = Size()
End Sub
Public Sub Local()
  Dim Size(3) As Long
  Size(1) = 2
  n = Size(2)
End Sub
`);
    const both = ["Size -> Squad.cls::Size@3", "Size -> Squad.cls::Size@6"];
    expect(reach([cls], "Transfer")).toEqual(both);
    expect(reach([cls], "WriteFirst")).toEqual(both);
    expect(reach([cls], "OneLine")).toEqual(both);
    expect(reach([cls], "ReadOnly")).toEqual(["Size -> Squad.cls::Size@3"]);
    // A local array of the name is no property: one row, nothing linked.
    expect(reach([cls], "Local")).toEqual([]);
    expect(cls.functions.find((f) => f.name === "ReadOnly")!.calls).toHaveLength(1);
  });

  it("reads no call in a property's own header: a Property Set that writes its name reaches the Let only", () => {
    const cls = read("Slot.cls", `Attribute VB_Name = "Slot"
Public Property Get Value(ByVal i As Long) As Variant
End Property
Public Property Let Value(ByVal i As Long, ByVal v As Variant)
End Property
Public Property Set Value(ByVal i As Long, ByVal v As Variant)
  Value(i) = v
End Property
`);
    expect(reach([cls], "Value")).toEqual(["Value -> Slot.cls::Value@4"]);
  });

  it("reads the write of a With member as a write", () => {
    const frm = read("Match.frm", `VERSION 5.00
Private Sub cmdFill_Click()
  With Me
    .Goals("home") = 4
  End With
End Sub
`);
    expect(reach([bas, frm], "cmdFill_Click").length).toBeLessThanOrEqual(1);
    expect(frm.functions[0]!.calls.find((c) => c.name === "Goals")?.written).toBe(true);
  });

  it("reaches both twins when one With block reads and writes the same member", () => {
    const cls = read("Squad.cls", `Attribute VB_Name = "Squad"
Private mSize As Long
Public Property Get Size() As Long
  Size = mSize
End Property
Public Property Let Size(ByVal v As Long)
  mSize = v
End Property
Public Sub Grow()
  With Me
    n = .Size()
    .Size() = n + 1
  End With
End Sub
Public Sub Shrink()
  With Me
    .Size() = 0
    n = .Size()
  End With
End Sub
Public Sub Lend(ByVal other As Object)
  n = Size()
  other.Rename(1).Size() = n
End Sub
`);
    const both = ["Size -> Squad.cls::Size@3", "Size -> Squad.cls::Size@6"];
    expect(reach([cls], "Grow")).toEqual(both);
    expect(reach([cls], "Shrink")).toEqual(both);
    const grow = cls.functions.find((f) => f.name === "Grow")!.calls.filter((c) => c.name === "Size");
    expect(grow.map((c) => [c.line, c.column, !!c.written, !!c.withMember])).toEqual([[11, 9, false, true], [12, 5, true, true]]);
    // A member of an expression (`other.Rename(1).Size(`) is no With member: no write of this property.
    expect(cls.functions.find((f) => f.name === "Lend")!.calls.filter((c) => c.name === "Size")).toHaveLength(1);
  });

  it("reaches both twins of a property named like a field of the type that holds the class's state", () => {
    const cls = read("Club.cls", `Attribute VB_Name = "Club"
Private Type TClub
  Goals(10) As Long
End Type
Private This As TClub
Public Property Get Goals(ByVal i As Long) As Long
  Goals = This.Goals(i)
End Property
Public Property Let Goals(ByVal i As Long, ByVal v As Long)
  This.Goals(i) = v
End Property
Public Sub ScoreBare(ByVal i As Long)
  Goals(i) = Goals(i) + 1
End Sub
Public Sub ScoreWith(ByVal i As Long)
  With Me
    .Goals(i) = .Goals(i) + 1
  End With
End Sub
Public Sub Reset(ByVal i As Long)
  This.Goals(i) = 0
  n = This.Goals(i)
End Sub
`);
    const both = ["Goals -> Club.cls::Goals@6", "Goals -> Club.cls::Goals@9"];
    expect(reach([cls], "ScoreBare")).toEqual(both);
    expect(reach([cls], "ScoreWith")).toEqual(both);
    // `This.Goals(` is the type's field: one row.
    expect(cls.functions.find((f) => f.name === "Reset")!.calls.filter((c) => /Goals$/.test(c.name))).toHaveLength(1);
  });

  it("reads the line after `Then _` or `Else _` as a statement of its own", () => {
    const frm = read("Match.frm", `VERSION 5.00
Private Sub cmdScore_Click()
  n = Goals("home")
  If n > 2 Then _
    Goals("home") = n + 1
End Sub
Private Sub cmdElse_Click()
  If n > 2 Then n = 0 Else _
    Goals("away") = n
End Sub
`);
    expect(reach([bas, frm], "cmdScore_Click")).toEqual(["Goals -> Scoreboard.bas::Goals@2", "Goals -> Scoreboard.bas::Goals@5"]);
    expect(reach([bas, frm], "cmdElse_Click")).toEqual(["Goals -> Scoreboard.bas::Goals@5"]);
  });

  it("adds a With member's twin only in a `With Me` block: another object's member is no property of this class", () => {
    const cls = read("Garage.cls", `Attribute VB_Name = "Garage"
Public Property Get Bays(ByVal i As Long) As Long
End Property
Public Property Let Bays(ByVal i As Long, ByVal v As Long)
End Property
Public Sub Fill(ByVal other As Object)
  With other
    n = .Bays(1)
    .Bays(1) = n + 1
  End With
End Sub
Public Sub Swap(ByVal other As Object)
  With other
    n = .Bays(1)
    With Me
      .Bays(1) = n
    End With
  End With
End Sub
`);
    const rows = (fn: string) => cls.functions.find((f) => f.name === fn)!.calls.filter((c) => c.name === "Bays").map((c) => `${c.line}${c.written ? "=" : ""}`);
    expect(rows("Fill")).toEqual(["8"]);
    expect(rows("Swap")).toEqual(["14", "16="]);
  });

  describe("adds no twin row for a variable", () => {
    const calls = (a: FileAnalysis, fn: string) => a.functions.find((f) => f.name === fn)!.calls.map((c) => `${c.name}@${c.line}${c.written ? "=" : ""}`);
    const cls = read("Garage.cls", `Attribute VB_Name = "Garage"
Private mBays(5) As Long, _
  mCars() As String
Public WithEvents Lift As Object
Public Sub Park()
  mBays(1) = 3
  n = mBays(2)
  mCars(0) = "Coupe"
  s = mCars(1)
End Sub
Public Sub Tow()
  ReDim spare(3) As Long
  spare(1) = 2
  n = spare(1)
End Sub
Public Function Fill(ByVal pump As Long, _
    tanks() As Long) As Long
  tanks(1) = pump
  Fill = tanks(2)
End Function
`);

    it("declared at module level, on a continued line too", () => {
      expect(calls(cls, "Park")).toEqual(["mBays@6=", "mCars@8="]);
    });

    it("that the procedure ReDims", () => {
      expect(calls(cls, "Tow")).toEqual(["spare@12"]);
    });

    it("that a continued header line takes as a parameter", () => {
      expect(cls.functions.find((f) => f.name === "Fill")!.params.map((p) => p.name)).toEqual(["pump", "tanks"]);
      expect(calls(cls, "Fill")).toEqual(["tanks@17"]);
    });

    it("that is a field of a type the file declares, or a With member the procedure ReDims", () => {
      const bas = read("Pitlane.bas", `Attribute VB_Name = "Pitlane"
Private Type Stint
  Laps(3) As Long
End Type
Private Type Box
  Tyres() As Long
End Type
Public Sub Refuel(car As Stint)
  With car
    .Laps(1) = 2
    n = .Laps(2)
  End With
  car.Laps(0) = 1
  m = car.Laps(3)
End Sub
Public Sub Change(b As Box)
  With b
    ReDim .Tyres(3)
    .Tyres(1) = 4
    n = .Tyres(2)
  End With
End Sub
`);
      expect(calls(bas, "Refuel")).toEqual(["Laps@10=", "car.Laps@13="]);
      expect(calls(bas, "Change")).toEqual(["Tyres@18"]);
    });

    it("on a line that goes on with a statement: its equals sign compares", () => {
      const frm = read("Match.frm", `VERSION 5.00
Private Sub cmdCheck_Click()
  Goals("home") = 1
  If n = 2 Or _
     Goals("away") = 3 Then n = 0
End Sub
`);
      expect(calls(frm, "cmdCheck_Click")).toEqual(["Goals@3=", "Goals@5"]);
      expect(reach([bas, frm], "cmdCheck_Click")).toEqual(["Goals -> Scoreboard.bas::Goals@2", "Goals -> Scoreboard.bas::Goals@5"]);
    });

    it("of any name in VB.NET, whose property states both accessors in one block", () => {
      const vb = read("Garage.vb", `Public Class Garage
  Public Sub Park()
    Bays(1) = 3
    n = Bays(2)
  End Sub
End Class
`);
      expect(vb.classes[0]!.methods.find((m) => m.name === "Park")!.calls.filter((c) => c.name === "Bays")).toHaveLength(1);
    });
  });

  it("keeps a comparison and an argument list's own equals sign a read", () => {
    const frm = read("Match.frm", `VERSION 5.00
Private Sub cmdCheck_Click()
  If Goals("home") = 3 Then n = 1
End Sub
Private Sub cmdWrap_Click()
  Show Goals("home") = 3
End Sub
`);
    expect(reach([bas, frm], "cmdCheck_Click")).toEqual(["Goals -> Scoreboard.bas::Goals@2"]);
    expect(reach([bas, frm], "cmdWrap_Click")).toEqual(["Goals -> Scoreboard.bas::Goals@2"]);
  });
});

describe("VB conditional compilation arms", () => {
  it("ends a header that stands alone in its arm there, so the twin is no nested function and the next one is not either", () => {
    const bas = read("Pointers.bas", `Attribute VB_Name = "Pointers"
#If Win64 Then
Public Function LoWord(ByVal v As LongLong) As Long
#Else
Public Function LoWord(ByVal v As Long) As Long
#End If
  LoWord = v And &HFFFF&
End Function

Public Function HiWord(ByVal v As Long) As Long
  HiWord = v
End Function
`);
    expect(bas.functions.map((f) => f.name)).toEqual(["LoWord", "LoWord", "HiWord"]);
    expect(bas.functions.map((f) => f.endLine)).toEqual([3, 8, 12]);
    expect(buildSymbolLinks([bas]).length).toBe(0);
    expect(bas.projectGlobals?.map((g) => g.name).sort()).toEqual(["HiWord", "LoWord", "LoWord"]);
    const frm = read("Match.frm", "VERSION 5.00\nPrivate Sub cmdGo_Click()\n  n = HiWord(1)\nEnd Sub\n");
    expect(reach([bas, frm], "cmdGo_Click")).toEqual(["HiWord -> Pointers.bas::HiWord@10"]);
  });

  it("keeps an inner #Else of a function's body out of the block count", () => {
    const bas = read("Pointers.bas", `Attribute VB_Name = "Pointers"
Public Function Wide(ByVal v As Long) As Long
#If Win64 Then
  Wide = 1
#Else
  Wide = 2
#End If
End Function
Public Function Narrow() As Long
End Function
`);
    expect(bas.functions.map((f) => [f.name, f.endLine])).toEqual([["Wide", 8], ["Narrow", 10]]);
  });
});

describe("VB.NET Module namespaces", () => {
  const module = read("Rules.vb", `Namespace League
    Public Module Rules
        Public Sub Whistle()
        End Sub
    End Module
End Namespace
`);
  const global = read("Plain.vb", `Public Module Plain
    Public Sub Cheer()
    End Sub
End Module
`);

  it("links a caller that imports the namespace or sits inside it, and no other", () => {
    const imports = read("A.vb", "Imports League\nPublic Class A\n    Public Sub Run()\n        Whistle()\n        Rules.Whistle()\n    End Sub\nEnd Class\n");
    const inside = read("B.vb", "Namespace League.Home\n    Public Class B\n        Public Sub Run()\n            Whistle()\n        End Sub\n    End Class\nEnd Namespace\n");
    const rooted = read("C.vb", "Imports App.League\nPublic Class C\n    Public Sub Run()\n        Whistle()\n    End Sub\nEnd Class\n");
    const neither = read("D.vb", "Imports System.IO\nPublic Class D\n    Public Sub Run()\n        Whistle()\n        Cheer()\n    End Sub\nEnd Class\n");
    const all = [module, global, imports, inside, rooted, neither];
    expect(reach(all, "A.Run")).toEqual(["Rules.Whistle -> Rules.vb::Rules.Whistle@3", "Whistle -> Rules.vb::Rules.Whistle@3"]);
    expect(reach(all, "B.Run")).toEqual(["Whistle -> Rules.vb::Rules.Whistle@3"]);
    expect(reach(all, "C.Run")).toEqual(["Whistle -> Rules.vb::Rules.Whistle@3"]);
    expect(reach(all, "D.Run")).toEqual(["Cheer -> Plain.vb::Plain.Cheer@2"]);
  });

  it("links a caller that imports the Module itself, but not one that imports a sibling namespace", () => {
    const byModule = read("E.vb", "Imports League.Rules\nPublic Class E\n    Public Sub Run()\n        Whistle()\n    End Sub\nEnd Class\n");
    const sibling = read("F.vb", "Imports League.Home\nPublic Class F\n    Public Sub Run()\n        Whistle()\n    End Sub\nEnd Class\n");
    expect(reach([module, byModule], "E.Run")).toEqual(["Whistle -> Rules.vb::Rules.Whistle@3"]);
    expect(reach([module, sibling], "F.Run")).toEqual([]);
  });

  it("tells two modules of one member name apart by the namespace the caller opens", () => {
    const other = read("Rally.vb", "Namespace Rally\n    Public Module Flags\n        Public Sub Whistle()\n        End Sub\n    End Module\nEnd Namespace\n");
    const caller = read("A.vb", "Imports Rally\nPublic Class A\n    Public Sub Run()\n        Whistle()\n    End Sub\nEnd Class\n");
    expect(reach([module, other, caller], "A.Run")).toEqual(["Whistle -> Rally.vb::Flags.Whistle@3"]);
    const both = read("B.vb", "Imports Rally\nImports League\nPublic Class B\n    Public Sub Run()\n        Whistle()\n    End Sub\nEnd Class\n");
    expect(reach([module, other, both], "B.Run")).toEqual([]);
  });
});

describe("VB.NET framework base members", () => {
  const util = read("Util.vb", "Public Module Util\n    Public Sub Show()\n    End Sub\n    Public Sub LogIt()\n    End Sub\n    Public Sub Close()\n    End Sub\nEnd Module\n");

  it("links a bare module call from a class of a known framework base, except the base's own members", () => {
    const form = read("Scoreboard.vb", "Public Class Scoreboard\n    Inherits System.Windows.Forms.Form\n    Public Sub Run()\n        LogIt()\n        Close()\n        Show()\n    End Sub\nEnd Class\n");
    expect(reach([util, form], "Scoreboard.Run")).toEqual(["LogIt -> Util.vb::Util.LogIt@4"]);
    const inline = read("Pitch.vb", "Public Class Pitch : Inherits Form\n    Public Sub Run()\n        LogIt()\n    End Sub\nEnd Class\n");
    expect(reach([util, inline], "Pitch.Run")).toEqual(["LogIt -> Util.vb::Util.LogIt@4"]);
  });

  it("still links nothing from a class whose base nothing states", () => {
    const odd = read("Odd.vb", "Public Class Odd\n    Inherits Vendor.Widgets.Gadget\n    Public Sub Run()\n        LogIt()\n    End Sub\nEnd Class\n");
    expect(reach([util, odd], "Odd.Run")).toEqual([]);
  });
});
