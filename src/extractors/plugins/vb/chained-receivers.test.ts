import { describe, it, expect } from "vitest";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import type { FileAnalysis } from "../../../types/analysis.js";

/** A member reached through another object (`match.Boss.Score()`) is that object's, never the caller's own field of the name. */

const read = (path: string, source: string): FileAnalysis => {
  const a = extractWithRegex(source, path, "vb");
  a.projectId = "root";
  return a;
};
const CUP = `Public Class Player
  Public Function Score(i As Integer) As Player
  End Function
End Class
Public Class Referee
  Public Function Score(i As Integer) As Player
  End Function
End Class
Public Class Sheet
  Inherits BaseSheet
End Class
Public Class BaseSheet
  Public Boss As Player
End Class
Public Class Cup
  Public Class Kickoff
    Public Boss As Player
    Public Bench As Player
    Public Class Whistle
      Public Sub New()
      End Sub
    End Class
  End Class
End Class`;
/** The links of `Match.Probe`, whose class holds a `Referee` as `Boss`: each target with the lines of the body it is called on. */
const probe = (parameters: string, body: string, members = ""): string[] => {
  const links = buildSymbolLinks([
    read("Match.vb", `Public Class Match
  Private Boss As Referee
  Public Sub Probe(${parameters})
${body}
  End Sub
${members}
End Class`),
    read("Cup.vb", CUP),
  ]);
  return links.filter((l) => l.sourceSymbol === "Match.Probe" && l.relation === "calls").map((l) => `${l.targetSymbol}@${l.sourceLine - 3}`).sort();
};

describe("a VB call through a member of another object", () => {
  it("reads the member off the object's declared type", () => {
    expect(probe("first As Kickoff", "first.Boss.Score(1)")).toEqual(["Player.Score@1"]);
    // The type is named through the class around it.
    expect(probe("first As Cup.Kickoff", "first.Boss.Score(1)")).toEqual(["Player.Score@1"]);
    // The member is one of its base.
    expect(probe("page As Sheet", "page.Boss.Score(1)")).toEqual(["Player.Score@1"]);
    expect(probe("page As Sheet", "page?.Boss.Score(1)")).toEqual(["Player.Score@1"]);
  });

  it("reads an object that is no name", () => {
    expect(probe("thing As Object", "DirectCast(thing, Sheet).Boss.Score(1)")).toEqual(["Player.Score@1"]);
    expect(probe("", "Pages(2).Boss.Score(1)", "  Private Pages As List(Of Sheet)")).toEqual(["Player.Score@1"]);
    expect(probe("", "Turn(2, 3).Boss.Score(1)", "  Private Function Turn(a As Integer, b As Integer) As Sheet\n  End Function")).toContain("Player.Score@1");
  });

  it("reads the fields of the file's nested types, however their headers are written", () => {
    const links = buildSymbolLinks([
      read("Match.vb", `Public Class Match
  Private Boss As Referee
  <Serializable> Public Class Turn
    Public Page As Sheet
  End Class
  Public Class KickoffError : Inherits Exception : End Class
  Private Lineup As Sheet
  Public Sub Probe(first As Match.Turn)
    first.Page.Boss.Score(1)
  End Sub
  Public Sub Own()
    Lineup.Boss.Score(1)
  End Sub
End Class`),
      read("Cup.vb", CUP),
    ]);
    expect(links.map((l) => `${l.sourceSymbol} ${l.targetSymbol}`)).toEqual(["Match.Probe Player.Score", "Match.Own Player.Score"]);
  });

  it("links nothing where the object's type has no such member", () => {
    expect(probe("shirt As Button", "shirt.Boss.Score(1)")).toEqual([]);
    expect(probe("keeper As Player", "keeper.Boss.Score(1)")).toEqual([]);
  });

  it("says nothing of an object without a stated type, or of the procedure's own", () => {
    expect(probe("thing As Object", "thing.Boss.Score(1)")).toEqual(["Referee.Score@1"]);
    expect(probe("", "Boss.Score(1)")).toEqual(["Referee.Score@1"]);
    expect(probe("", "Me.Boss.Score(1)")).toEqual(["Referee.Score@1"]);
  });

  it("types no name a query or a lambda binds by the field it hides", () => {
    const field = "  Private page As Button";
    expect(probe("", "Dim q = From page In Sheets() Where page.Boss.Score(1) Is Nothing", field)).toEqual(["Referee.Score@1"]);
    expect(probe("", "Dim q = From page As Sheet In Sheets() Where page.Boss.Score(1) Is Nothing", field)).toEqual(["Player.Score@1"]);
    expect(probe("", "Drill(Sub(page) page.Boss.Score(1))", field)).toEqual(["Referee.Score@1"]);
  });

  it("leaves a type reached through the one around it as it is written", () => {
    const links = (body: string) => buildSymbolLinks([read("Garage.vb", `Public Class Player
  Public Sub Score(i As Integer)
  End Sub
End Class
Partial Public Class Garage
  Public Class Bay
    Public Shared Boss As Player
    Public Shared Sub Sweep(i As Integer)
    End Sub
  End Class
End Class
Public Class Mechanic
  Public Sub Probe()
    ${body}
  End Sub
End Class`)]).filter((l) => l.sourceSymbol === "Mechanic.Probe").map((l) => l.targetSymbol);
    expect(links("Garage.Bay.Sweep(1)")).toEqual(["Bay.Sweep"]);
    expect(links("Garage.Bay.Boss.Score(1)")).toEqual(["Player.Score"]);
  });

  it("reads a type an import renames as the one it stands for, and none for a type parameter", () => {
    const calls = (source: string) => read("Match.vb", source).classes[0]!.methods[0]!.calls.map((c) => c.withSubjects ?? null);
    const body = "\n    turn.Boss.Score(1)\n  End Sub\nEnd Class";
    expect(calls(`Imports Half = League.Kickoff\nPublic Class Match\n  Public Sub Probe(turn As Half)${body}`)).toEqual([["new League.Kickoff()"]]);
    expect(calls(`Public Class Match(Of TTurn As Kickoff)\n  Public Sub Probe(turn As TTurn)${body}`)).toEqual([null]);
    expect(calls(`Public Class Match\n  Public Sub Probe(Of TTurn As Kickoff)(turn As TTurn)${body}`)).toEqual([null]);
  });

  it("links each object a member is called on, two on one line too", () => {
    expect(probe("page As Sheet", "page.Boss.Score(1)\nBoss.Score(2)")).toEqual(["Player.Score@1", "Referee.Score@2"]);
    expect(probe("page As Sheet", "Boss.Score(2)\npage.Boss.Score(1)")).toEqual(["Player.Score@2", "Referee.Score@1"]);
    expect(probe("page As Sheet, other As Match", "If page.Boss.Score(1) Is other.Boss.Score(1) Then Return")).toEqual(["Player.Score@1", "Referee.Score@1"]);
  });

  it("names the call as written on the link kept to the declared interface", () => {
    const links = buildSymbolLinks([
      read("Match.vb", "Public Class Match\n  Public Sub Probe(page As Report)\n    page.Boss.Whistle(1)\n  End Sub\nEnd Class"),
      read("Report.vb", "Public Class Report\n  Public Boss As IOfficial\nEnd Class"),
      read("IOfficial.vb", "Public Interface IOfficial\n  Sub Whistle(i As Integer)\nEnd Interface"),
      read("Official.vb", "Public Class Official\n  Implements IOfficial\n  Public Sub Whistle(i As Integer) Implements IOfficial.Whistle\n  End Sub\nEnd Class"),
    ]).filter((l) => l.sourceSymbol === "Match.Probe");
    expect(links.map((l) => `${l.callName} ${l.relation} ${l.targetSymbol}`).sort()).toEqual(["Boss.Whistle calls Official.Whistle", "Boss.Whistle reference IOfficial.Whistle"]);
  });

  it("takes the qualified name after `New` for a type", () => {
    expect(probe("", "Dim w = New Cup.Kickoff.Whistle()")).toEqual(["Whistle@1"]);
  });
});

describe("a VB object initializer", () => {
  it("reads a member written with its dot off the type being made", () => {
    expect(probe("", "Dim k = New Kickoff() With {.Bench = .Boss.Score(1)}\nBoss.Score(2)")).toContain("Player.Score@1");
    expect(probe("home As Player", "Dim k = New Cup.Kickoff With {\n.Boss = home,\n.Bench = .Boss.Score(1)}\nBoss.Score(2)").slice(-2)).toEqual(["Player.Score@3", "Referee.Score@4"]);
    expect(probe("", "Dim k = New Kickoff() _\nWith {.Bench = .Boss.Score(1)}")).toContain("Player.Score@2");
  });

  it("goes back to what stands around it", () => {
    const body = "With other\nDim k = New Kickoff() With {.Bench = .Boss.Score(1)}\n.Boss.Score(2)\nEnd With";
    expect(probe("other As Match", body)).toEqual(expect.arrayContaining(["Player.Score@2", "Referee.Score@3"]));
    // A `With` block in a lambda of the initializer names its own object.
    expect(probe("other As Match", "Dim k = New Kickoff() With {.Bench = Pick(Function()\nWith other\n.Boss.Score(1)\nEnd With\nEnd Function)}")).toContain("Referee.Score@3");
  });

  it("keeps the class's own procedure of the name, called beside it", () => {
    const own = "  Private Function Pick(i As Integer) As Player\n  End Function";
    expect(probe("", "Dim k = New Kickoff() With {.Bench = .Pick(1)}\nPick(2)", own)).toContain("Match.Pick@2");
    expect(probe("", "Dim k = New Kickoff() With {.Bench = .Pick(1)}\nRest(3).Pick(2)", own).filter((l) => l.startsWith("Match"))).toEqual([]);
  });

  it("links nothing for an anonymous type", () => {
    expect(probe("", "Dim k = New With {.Bench = .Boss.Score(1)}")).toEqual([]);
  });
});
