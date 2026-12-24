import { describe, it, expect } from "vitest";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import type { FileAnalysis, SubProject } from "../../../types/analysis.js";

/** The procedures VB reaches without naming their class on an object: extension methods, `Shared` ones after an import, another constructor. */

/** The sub-project every file of a test sits in; its build puts `App` in front of the namespaces the files declare. */
const ROOT: SubProject[] = [{ id: "root", name: "(root)", root: "", kind: "root", markers: [], rootNamespaces: ["App"] }];

const read = (path: string, source: string): FileAnalysis => {
  const a = extractWithRegex(source, path, "vb");
  a.projectId = "root";
  return a;
};
const reach = (from: string, ...files: Array<[string, string]>): string[] =>
  buildSymbolLinks(files.map(([path, source]) => read(path, source)), ROOT)
    .filter((l) => l.sourceSymbol.startsWith(from) && l.relation === "calls")
    .map((l) => `${l.callName}@${l.sourceLine} ${l.targetFile}:${l.targetLine}`);

describe("a VB extension method", () => {
  const EXTENSIONS = (attribute: string): [string, string] => ["Extensions.vb", `Imports System.Runtime.CompilerServices
Public Module Extensions
  ${attribute}Public Sub Kickoff(stand As Control, hour As Integer)
  End Sub
  Public Sub Whistle(stand As Control)
  End Sub
End Module`];
  const FORM: [string, string] = ["MatchForm.vb", "Public Class MatchForm\n  Inherits Form\n  Public Sub Refill()\n  End Sub\nEnd Class"];
  const MATCH: [string, string] = ["Match.vb", `Public Class Match
  <NonSerialized> Public board As MatchForm
  Public Sub Probe()
    board.Kickoff(3)
    board.Whistle()
  End Sub
End Class`];

  it("is called on the object its first parameter takes", () => {
    for (const attribute of ["<Extension()> ", "<System.Runtime.CompilerServices.Extension>\n  ", "<Extension()> _\n  "]) {
      const extensions = EXTENSIONS(attribute);
      const [kickoff, whistle] = read(...extensions).classes[0]!.methods;
      expect(kickoff!.params.map((p) => p.isReceiver)).toEqual([true, undefined]);
      expect(whistle!.params.map((p) => p.isReceiver)).toEqual([undefined]);
      expect(reach("Match.Probe", extensions, FORM, MATCH)).toEqual([`board.Kickoff@4 Extensions.vb:${kickoff!.line}`]);
    }
  });
});

describe("the Shared procedures of a VB class", () => {
  const RULES: [string, string] = ["Rules.vb", `Namespace League
  <Serializable> Public Class Rules
    Public Shared Function Points(wins As Integer) As Integer
    End Function
    Private Shared Function Draws() As Integer
    End Function
    Public Function Rounds() As Integer
    End Function
  End Class
End Namespace`];
  const probe = (imports: string): string[] => reach("Match.Probe", RULES, ["Match.vb", `${imports}
Public Class Match
  Public Sub Probe()
    Dim a = Points(3)
    Dim b = Draws()
    Dim c = Rounds()
  End Sub
End Class`]);

  it("are called bare in a file that imports the class itself", () => {
    expect(probe("Imports League.Rules")).toEqual(["Points@4 Rules.vb:3"]);
  });

  it("are not where only its namespace is imported", () => {
    expect(probe("Imports League")).toEqual([]);
    expect(probe("Option Strict On")).toEqual([]);
  });

  it("are where the import writes the root namespace of the project in front, and no other name", () => {
    expect(probe("Imports App.League.Rules")).toEqual(["Points@4 Rules.vb:3"]);
    expect(probe("Imports System.League.Rules")).toEqual([]);
    expect(probe("Imports Rules")).toEqual([]);
  });

  it("are not where a namespace around the caller, or one it imports, ends in the name of the class", () => {
    const utils: [string, string] = ["Utils.vb", "Public Class Utils\n  Public Shared Function Left(a As String) As String\n  End Function\nEnd Class"];
    const call = (head: string, tail: string) => reach("Match.Probe", utils, ["Match.vb", `${head}\nPublic Class Match\n  Public Sub Probe()\n    Dim a = Left("b")\n  End Sub\nEnd Class${tail}`]);
    expect(call("Namespace League.Utils", "\nEnd Namespace")).toEqual([]);
    expect(call("Imports System.Utils", "")).toEqual([]);
    expect(call("Imports App.Utils", "")).toEqual(["Left@4 Utils.vb:2"]);
  });

  it("come after the procedure of a module the file sees", () => {
    const helpers: [string, string] = ["Helpers.vb", "Public Module Helpers\n  Public Function Points(wins As Integer) As Integer\n  End Function\nEnd Module"];
    const match: [string, string] = ["Match.vb", "Imports League.Rules\nPublic Class Match\n  Public Sub Probe()\n    Dim a = Points(3)\n  End Sub\nEnd Class"];
    expect(reach("Match.Probe", RULES, helpers, match)).toEqual(["Points@4 Helpers.vb:2"]);
  });

  it("are stated under the path of the types around the class", () => {
    expect(read("Cup.vb", `Namespace League
  Public Class Cup
    Public Structure Draw
      Public Shared Sub Shuffle()
      End Sub
    End Structure
    Private Class Pot
      Public Shared Sub Empty()
      End Sub
    End Class
  End Class
End Namespace`).projectGlobals).toEqual([{ name: "Shuffle", symbol: "Draw.Shuffle", module: "Draw", namespace: "League.Cup", ofType: true }]);
  });
});

describe("a VB constructor that calls another one", () => {
  const MATCH = `Public Class Match
  Public Sub New(home As String, away As String, cup As Boolean)
    Me.New(home, _
      Trim("a, b"))
  End Sub
  Public Sub New(home As String, away As String)
    Me.New
  End Sub
  Public Sub New()
  End Sub
End Class`;

  it("reaches the one that takes as many arguments", () => {
    expect(reach("Match.New", ["Match.vb", MATCH])).toEqual(["Me.New@3 Match.vb:6", "Me.New@7 Match.vb:9"]);
  });

  it("states the arguments, and that the class is its own", () => {
    const calls = read("Match.vb", MATCH.replace("Me.New\n", "MyBase.New(home, {1, 2}, Pick(away, 3))\n")).classes[0]!.methods.flatMap((m) => m.calls);
    expect(calls.filter((c) => /New$/.test(c.name)).map((c) => [c.name, c.argCount, c.delegates])).toEqual([["Me.New", 2, true], ["MyBase.New", 3, undefined]]);
  });

  it("reaches the one whose last parameter takes the rest", () => {
    expect(reach("Match.New", ["Match.vb", `Public Class Match
  Public Sub New(cup As Boolean)
    Me.New("a", "b", "c")
  End Sub
  Public Sub New(ParamArray names As String())
  End Sub
End Class`])).toEqual(["Me.New@3 Match.vb:5"]);
  });
});

describe("a VB list", () => {
  it("is not the project's class whose procedure shares a name with one of a list's", () => {
    const bench: [string, string] = ["Bench.vb", "Public Class Bench\n  Public Sub Clear()\n  End Sub\nEnd Class"];
    const probe = (local: string) => reach("Match.Probe", bench, ["Match.vb", `Public Class Match\n  Public Sub Probe()\n    ${local}\n    squad.Clear()\n  End Sub\nEnd Class`]);
    expect(probe("Dim squad As New List(Of Player)")).toEqual([]);
    expect(probe("Dim squad, subs As New List(Of Player)")).toEqual([]);
    expect(probe("Dim squad As New Bench()")).toEqual(["squad.Clear@4 Bench.vb:2"]);
  });

  it("is one only in the block that declares it: a field, a loop variable or a local of the name after it is not", () => {
    const player: [string, string] = ["Player.vb", "Public Class Player\n  Public Sub Score(n As Integer)\n  End Sub\nEnd Class"];
    const probe = (...body: string[]) => reach("Match.Probe", player, ["Match.vb", ["Public Class Match", "  Private boss As Player", "  Public Sub Probe(names As List(Of String))", ...body, "  End Sub", "End Class"].join("\n")]);
    expect(probe("    If names.Count > 0 Then", "      Dim boss As String = \"\"", "      Log(boss)", "    End If", "    boss.Score(1)")).toEqual(["boss.Score@8 Player.vb:2"]);
    expect(probe("    For Each best As String In names", "      Log(best)", "    Next", "    For Each best In Squad.All()", "      best.Score(1)", "    Next")).toEqual(["best.Score@8 Player.vb:2"]);
  });
});
