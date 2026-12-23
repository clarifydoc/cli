import { describe, it, expect } from "vitest";
import { buildSymbolLinks } from "./symbol-linker.js";
import { extractWithRegex } from "./regex-extractor.js";
import type { FileAnalysis } from "../types/analysis.js";

/**
 * A member written with its dot alone in a VB `With` block belongs to the block's object: `With other` never reaches a
 * procedure of the file, `With Me` does. Real extraction, then the linker.
 */

const read = (path: string, source: string): FileAnalysis => {
  const a = extractWithRegex(source, path, "vb");
  a.projectId = "root";
  return a;
};
const reach = (analyses: FileAnalysis[], from: string): string[] =>
  buildSymbolLinks(analyses).filter((l) => l.sourceSymbol === from).map((l) => `${l.callName} -> ${l.targetFile}@${l.targetLine} from ${l.sourceLine}`).sort();

describe("VB6 With blocks", () => {
  /** A class of its own `Goals` and `Cheer`; the body starts on line 9. */
  const squad = (body: string): FileAnalysis[] => [
    read("Squad.cls", `Attribute VB_Name = "Squad"
Private mPeer As Squad
Private mFan As Fan
Public Function Goals(ByVal i As Long) As Long
End Function
Public Sub Cheer(ByVal times As Long)
End Sub
Private mPeers(3) As Squad
${body}
`),
  ];
  const inBlock = (object: string, params = ""): string[] =>
    reach(squad(`Public Sub Probe(${params})
  With ${object}
    n = .Goals(1)
  End With
End Sub`), "Probe");
  const OWN = ["Goals -> Squad.cls@4 from 11"];

  it("links nothing in a block of another object", () => {
    expect(inBlock("other", "other As Fan")).toEqual([]);
    expect(inBlock("other", "other")).toEqual([]);
    expect(inBlock("mFan")).toEqual([]);
    expect(inBlock("New Fan")).toEqual([]);
    expect(inBlock("Fans(2)")).toEqual([]);
  });

  it("links the file's own procedure in a block of the file's own object", () => {
    expect(inBlock("Me")).toEqual(OWN);
    expect(inBlock("me ' other")).toEqual(OWN);
    expect(inBlock("other", "ByVal other As Squad")).toEqual(OWN);
    expect(inBlock("mPeer")).toEqual(OWN);
    expect(inBlock("Me.mPeer")).toEqual(OWN);
    expect(inBlock("mPeers(1)")).toEqual(OWN);
    expect(inBlock("New Squad")).toEqual(OWN);
    expect(inBlock("New League.Squad")).toEqual(OWN);
    expect(inBlock("Squad")).toEqual(OWN);
  });

  it("reads a parameter before a module variable of its name", () => {
    expect(inBlock("mPeer", "mPeer As Fan")).toEqual([]);
    expect(inBlock("Me.mPeer", "mPeer As Fan")).toEqual(OWN);
    expect(inBlock("Squad", "Squad As Fan")).toEqual([]);
    expect(inBlock("other.Squad", "other As Fan")).toEqual([]);
  });

  it("reads an array, a member chain, and what an untyped local is set to", () => {
    expect(inBlock("kids(1)", "kids() As Squad")).toEqual(OWN);
    expect(inBlock("kids(1)", "ByRef kids() As Squad, ByVal n As Long")).toEqual(OWN);
    expect(inBlock("kids(1)", "kids() As Fan")).toEqual([]);
    expect(inBlock("kids(1)", "ParamArray kids() As Variant")).toEqual([]);
    expect(inBlock("other.mPeer", "other As Squad")).toEqual(OWN);
    expect(inBlock("mPeer.mPeers(1)")).toEqual(OWN);
    expect(inBlock("other.mFan", "other As Squad")).toEqual([]);
    expect(inBlock("(other)", "other As Squad")).toEqual(OWN);
    // The item a collection class gives is not the class itself.
    expect(inBlock("mPeer(1)")).toEqual([]);
    const set = (...lines: string[]): string[] => reach(squad(`Public Sub Probe(fan As Fan)
  Dim s As Object
  ${lines.join(": ")}
  With s
    n = .Goals(1)
  End With
End Sub`), "Probe");
    expect(set("Set s = New Squad")).toEqual(["Goals -> Squad.cls@4 from 13"]);
    expect(set("Set s = Me", "Set s = Nothing")).toEqual(["Goals -> Squad.cls@4 from 13"]);
    expect(set("Set s = New Squad", "If n Then Set s = fan")).toEqual([]);
    expect(set("Set s = s")).toEqual([]);
  });

  it("reads the innermost block, and the outer one again after it", () => {
    const files = squad(`Public Sub Probe(other As Fan)
  With Me
    With other
      n = .Goals(1)
    End With
    .Cheer (2)
  End With
End Sub
Public Sub Turned(other As Fan)
  With other
    With Me
      n = .Goals(1)
    End With
    .Cheer (2)
  End With
End Sub`);
    expect(reach(files, "Probe")).toEqual(["Cheer -> Squad.cls@6 from 14"]);
    expect(reach(files, "Turned")).toEqual(["Goals -> Squad.cls@4 from 20"]);
  });

  it("keeps the file's own call beside another object's member of the name", () => {
    const files = squad(`Public Sub Probe(other As Fan)
  With other
    n = .Goals(1)
    .Cheer (2)
  End With
  n = Goals(2)
  Cheer 3
End Sub`);
    expect(reach(files, "Probe")).toEqual(["Cheer -> Squad.cls@6 from 15", "Goals -> Squad.cls@4 from 14"]);
  });

  it("reads blocks written on one line, a procedure's own line too", () => {
    const line = (text: string): string[] => reach(squad(text), "Probe");
    expect(line("Public Sub Probe(other As Fan): With other: n = .Goals(1): End With: End Sub")).toEqual([]);
    expect(line("Public Sub Probe(other As Fan): With Me: n = .Goals(1): End With: End Sub")).toEqual(["Goals -> Squad.cls@4 from 9"]);
    expect(line("Public Sub Probe(other As Fan)\n  With other: n = .Goals(1): End With: n = Goals(2)\nEnd Sub")).toEqual(["Goals -> Squad.cls@4 from 10"]);
  });

  it("reads no block in a string or a comment", () => {
    const files = squad(`Public Sub Probe(other As Fan)
  With Me
    note = "x": ' With other
    note = ": With other"
    n = .Goals(1)
  End With
End Sub`);
    expect(reach(files, "Probe")).toEqual(["Goals -> Squad.cls@4 from 13"]);
  });

  it("reaches the write of an own property after another object's block", () => {
    const files = [read("Bench.cls", `Attribute VB_Name = "Bench"
Public Property Get Seats(ByVal row As Long) As Long
End Property
Public Property Let Seats(ByVal row As Long, ByVal v As Long)
End Property
Public Sub Probe(other As Fan)
  With other
    .Seats(1) = 2
    n = .Seats(1)
  End With
  With Me
    n = .Seats(1)
    .Seats(1) = 3
  End With
End Sub
`)];
    expect(reach(files, "Probe")).toEqual(["Seats -> Bench.cls@2 from 12", "Seats -> Bench.cls@4 from 13"]);
  });
});

describe("VB.NET With blocks", () => {
  const keeper = read("Keeper.vb", `Public Class Person
  Public Sub Shout(i As Integer)
  End Sub
End Class
Public Class Keeper
  Inherits Person
  Public Sub Saves(i As Integer)
  End Sub
End Class
`);
  const match = (block: string, params = ""): string[] =>
    reach([keeper, read("Match.vb", `Public Class Match
  Public Property Captain As Keeper
  Public Sub Saves(i As Integer)
  End Sub
  Public Sub Shout(i As Integer)
  End Sub
  Public Sub Probe(${params})
    ${block}
  End Sub
End Class
`)], "Match.Probe");

  it("links the member of the object's declared type", () => {
    expect(match("With k\n .Saves(1)\n End With", "k As Keeper")).toEqual(["Saves -> Keeper.vb@7 from 9"]);
    expect(match("With k\n .Shout(1)\n End With", "k As Keeper")).toEqual(["Shout -> Keeper.vb@2 from 9"]);
    expect(match("With New Keeper()\n .Saves(1)\n End With")).toEqual(["Keeper -> Keeper.vb@5 from 8", "Saves -> Keeper.vb@7 from 9"]);
    expect(match("With CType(x, Keeper)\n .Saves(1)\n End With", "x As Object")).toEqual(["Saves -> Keeper.vb@7 from 9"]);
    expect(match("With Me\n .Captain.Saves(1)\n End With")).toEqual(["Captain.Saves -> Keeper.vb@7 from 9"]);
  });

  it("links nothing for an object of unknown or library type", () => {
    expect(match("With x\n .Saves(1)\n End With", "x As Object")).toEqual([]);
    expect(match("With Find(1)\n .Saves(1)\n End With")).toEqual([]);
    expect(match("With log\n .Saves(1)\n End With", "log As System.IO.StreamWriter")).toEqual([]);
  });

  it("links a chain that starts at the block's object", () => {
    const other = "Public Class Bay\n Public Owner As Keeper\n Public Boss As Bay\n Public Sub Saves(i As Integer)\n End Sub\n Public Sub Probe(b As Bay)\n With b\n .Boss.Saves(1)\n .Owner.Shout(1)\n End With\n End Sub\nEnd Class\n";
    expect(reach([keeper, read("Bay.vb", other)], "Bay.Probe")).toEqual(["Boss.Saves -> Bay.vb@4 from 8", "Owner.Shout -> Keeper.vb@2 from 9"]);
  });

  describe("an object the file declares", () => {
    /** The procedure starts on line 14 of a class with its own `Saves`; a class of its name is in the file too. */
    const inBlock = (object: string, params = "", before = ""): string[] =>
      reach([keeper, read("Match.vb", `Public Class Match
  Private mBench(3) As Match, mHome, mAway As Match
  Private mList As New List(Of Match)
  Private mKeepers As New Dictionary(Of String, Keeper)
  Public ReadOnly Property Lineup As Keeper()
  Public Function Build(ByVal i As Integer,
                        ByVal j As Integer) As Match
  End Function
  Public Shared Function Everyone() As List(Of Match)
  End Function
  Public Sub Saves(i As Integer)
  End Sub

  Public Sub Probe(${params})
    ${before}
    With ${object}
      .Saves(1)
    End With
  End Sub
End Class
Public Class League
  Public Property Champion As Match
  Public Shared Function Best() As Keeper
  End Function
End Class
`)], "Match.Probe").filter((l) => l.startsWith("Saves")).map((l) => l.replace(/^Saves -> | from 17$/g, ""));
    const OWN = ["Match.vb@11"];
    const KEEPER = ["Keeper.vb@7"];

    it("links an item, a result or a member of the caller's own class", () => {
      expect(inBlock("mBench(0)")).toEqual(OWN);
      expect(inBlock("mHome")).toEqual(OWN);
      expect(inBlock("mList(0)")).toEqual(OWN);
      expect(inBlock("Me.mList(0)")).toEqual(OWN);
      expect(inBlock("Build(1, 2)")).toEqual(OWN);
      expect(inBlock("Match.Build(1, 2)")).toEqual(OWN);
      expect(inBlock("Everyone()(1)")).toEqual(OWN);
      expect(inBlock("Everyone(1)")).toEqual(OWN);
      expect(inBlock("kids(1)", "kids() As Match")).toEqual(OWN);
      expect(inBlock("l.Champion", "l As League")).toEqual(OWN);
      expect(inBlock("c", "", "For Each c In mList")).toEqual(OWN);
      expect(inBlock("c", "", "Dim c = Build(1, 2)")).toEqual(OWN);
    });

    it("links an item, a result or a member of another class", () => {
      expect(inBlock(`mKeepers("a")`)).toEqual(KEEPER);
      expect(inBlock("Lineup(1)")).toEqual(KEEPER);
      expect(inBlock("League.Best()")).toEqual(KEEPER);
      expect(inBlock("New Keeper() With {.Age = 1}")).toEqual(KEEPER);
    });

    it("says nothing of an object the file does not state, or states twice", () => {
      expect(inBlock("mList")).toEqual([]);
      expect(inBlock("mList.First()")).toEqual([]);
      expect(inBlock("New Match().Unknown")).toEqual([]);
      expect(inBlock("l.Champion", "l As Legacy.League")).toEqual([]);
      expect(inBlock("mBench(0)", "mBench As Object")).toEqual([]);
      expect(inBlock("c", "", "For Each c In mKeepers")).toEqual([]);
      expect(inBlock("c(1)", "", "Dim c() As Match : Dim d = Sub(c() As Keeper) d(c)")).toEqual([]);
    });
  });

  it("reads a block a lambda's end cuts short", () => {
    expect(match("With k\n .Saves(1)\n AddHandler Kick, Sub()\n Shout(2)\n End Sub\n End With", "k As Keeper")).toContain("Saves -> Keeper.vb@7 from 9");
  });

  it("reads a block around conditional arms that hold whole blocks", () => {
    expect(match("With k\n#If DEBUG Then\n With Me\n .Shout(1)\n End With\n#End If\n .Saves(1)\n End With", "k As Keeper")).toEqual([
      "Saves -> Keeper.vb@7 from 14",
      "Shout -> Match.vb@5 from 11",
    ]);
  });

  it("gives each object of one procedure a row", () => {
    expect(match("With k\n .Saves(1)\n End With\n Saves(2)\n With Me\n .Shout(1)\n End With", "k As Keeper")).toEqual([
      "Saves -> Keeper.vb@7 from 9",
      "Saves -> Match.vb@3 from 11",
      "Shout -> Match.vb@5 from 13",
    ]);
  });

  it("keeps a name whose dot ends the line before out of the own calls", () => {
    expect(match("With k\n .Saves(1)\n End With\n Dim r = k.\n Saves(3)", "k As Keeper")).toEqual(["Saves -> Keeper.vb@7 from 9"]);
  });

  it("reads no block of conditional arms that open one each", () => {
    const files = [read("Match.vb", `Public Class Match
  Public Sub Saves(i As Integer)
  End Sub
  Public Sub Probe(k As Object)
#If DEBUG Then
    With Me
#Else
    With Me
#End If
      .Saves(1)
    End With
  End Sub
End Class
`)];
    expect(reach(files, "Match.Probe")).toEqual(["Saves -> Match.vb@2 from 10"]);
  });
});
