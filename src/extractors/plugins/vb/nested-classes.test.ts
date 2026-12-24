import { describe, it, expect } from "vitest";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import type { FileAnalysis } from "../../../types/analysis.js";
import { vbDeclarationLines, vbStatementBlocks } from "./source-lines.js";

/** The fields of a VB class are the ones it declares itself: a nested class keeps its own, and no text in a body hides one. */

const read = (source: string): FileAnalysis => {
  const a = extractWithRegex(source, "League.vb", "vb");
  a.projectId = "root";
  return a;
};
const fields = (source: string): Record<string, string[]> =>
  Object.fromEntries(read(source).classes.map((c) => [c.name, c.properties.map((p) => `${p.name} As ${p.type}`)]));
const reach = (source: string, from: string): string[] =>
  buildSymbolLinks([read(source)]).filter((l) => l.sourceSymbol === from).map((l) => `${l.callName}@${l.targetLine}`).sort();

/** Each class with the line it ends on, and its methods with theirs. */
const ends = (source: string): Array<[string, number, string]> =>
  read(source).classes.map((c) => [c.name, c.endLine, c.methods.map((m) => `${m.name} ${m.endLine}`).join()]);

const PLAYER = `Public Class Player
  Public Sub Score(i As Integer)
  End Sub
End Class
`;

describe("fields of a class around a nested class", () => {
  const LEAGUE = `${PLAYER}Public Class League
  Public Boss As Player
  Public Class Match
    Public Boss As Match
    <Obsolete>
    Public Property Venue As String
    Public Sub Score(i As Integer)
    End Sub
  End Class
  Private Structure Kickoff
    Public Hour As Integer
  End Structure
  Public Captain As Player
  Public Sub Probe()
    Boss.Score(1)
  End Sub
  Public Sub ProbeWith()
    With Boss
      .Score(1)
    End With
  End Sub
End Class`;

  it("gives each class the fields it declares, those after the nested class too", () => {
    expect(fields(LEAGUE)).toEqual({
      Player: [],
      League: ["Boss As Player", "Captain As Player"],
      Match: ["Boss As Match", "Venue As String"],
      Kickoff: ["Hour As Integer"],
    });
  });

  it("links a call on the outer field to the outer field's class", () => {
    expect(reach(LEAGUE, "League.Probe")).toEqual(["Boss.Score@2"]);
    expect(reach(LEAGUE, "League.ProbeWith")).toEqual(["Score@2"]);
  });

  it("reads a class nested two deep once", () => {
    expect(fields(`Public Class League
  Public Class Club
    Public Class Squad
      Public Size As Integer
    End Class
    Public Coach As Player
  End Class
  Public Cup As Match
End Class`)).toEqual({ League: ["Cup As Match"], Club: ["Coach As Player"], Squad: ["Size As Integer"] });
  });

  it("takes no field for a nested class whose end is not in the file", () => {
    expect(fields(`Public Class League
  Public Class Match
    Public Referee As Player
  Public Cup As Match
End Class`).League).toEqual(["Referee As Player", "Cup As Match"]);
  });
});

describe("a VB type written on one line", () => {
  const GARAGE = `${PLAYER}Public Class Garage
  Public Class BayError : Inherits Exception : End Class ' : End Class
  Public Boss As Player
  Public Sub Probe()
    Boss.Score(1)
  End Sub
End Class
Public Class Club
  Public Captain As Player
End Class`;

  it("ends on its line and leaves the members after it to the class around it", () => {
    const [, garage, bay, club] = read(GARAGE).classes;
    expect(fields(GARAGE)).toEqual({ Player: [], Garage: ["Boss As Player"], BayError: [], Club: ["Captain As Player"] });
    expect(garage).toMatchObject({ line: 5, endLine: 11, methods: [{ name: "Probe" }] });
    expect(bay).toMatchObject({ line: 6, endLine: 6, extends: "Exception", methods: [] });
    expect(club).toMatchObject({ line: 12, endLine: 14 });
    expect(reach(GARAGE, "Garage.Probe")).toEqual(["Boss.Score@2"]);
  });

  it("is not told by an `End Class` in a string or a comment", () => {
    expect(fields(`Public Class Garage ' was : End Class
  Public Boss As Player
End Class`)).toEqual({ Garage: ["Boss As Player"] });
  });
});

describe("a VB declaration with its attributes on the line", () => {
  const GARAGE = `${PLAYER}Public Class Garage
  Public Boss As Player
  <StructLayout(LayoutKind.Sequential)> Private Structure Bay
    Public Boss As Match
  End Structure
  <Serializable(), Note("Class > End")> Public Class Wheel
    Public Boss As Match
    <Obsolete("x")> Public Sub Roll()
    End Sub
  End Class
  <Obsolete> Public Sub Quiet()
  End Sub
  Public Sub Probe()
    Boss.Score(1)
  End Sub
End Class`;

  it("is a type of its own, with those attributes", () => {
    expect(fields(GARAGE)).toEqual({ Player: [], Garage: ["Boss As Player"], Bay: ["Boss As Match"], Wheel: ["Boss As Match"] });
    const [, garage, bay, wheel] = read(GARAGE).classes;
    expect(garage).toMatchObject({ endLine: 20, methods: [{ name: "Quiet" }, { name: "Probe" }] });
    expect(bay!.decorators).toEqual(["StructLayout(LayoutKind.Sequential)"]);
    expect(wheel).toMatchObject({ endLine: 14, decorators: ["Serializable()", 'Note("Class > End")'], methods: [{ name: "Roll" }] });
    expect(reach(GARAGE, "Garage.Probe")).toEqual(["Boss.Score@2"]);
  });

  it("ends at its own end, so it calls nothing declared after it", () => {
    expect(reach(GARAGE, "Garage.Quiet")).toEqual([]);
    expect(reach(GARAGE, "Wheel.Roll")).toEqual([]);
    const ends = (source: string) => read(source).classes.flatMap((c) => c.methods.map((m) => [m.name, m.endLine]));
    expect(ends(GARAGE)).toEqual([["Score", 3], ["Quiet", 16], ["Probe", 19], ["Roll", 13]]);
    // `Iterator` and `Shadows` are modifiers of a header too.
    expect(ends(`Public Class Club
  Public Iterator Function Squad() As IEnumerable(Of Player)
  End Function
  Public Shadows Sub Train()
  End Sub
  Public Sub Rest()
  End Sub
End Class`)).toEqual([["Squad", 3], ["Train", 5], ["Rest", 7]]);
  });
});

describe("a brace in a VB body", () => {
  it("hides no field declared after it", () => {
    expect(fields(`Public Class Garage
  Public Sub Open()
    Dim text As String = "{"
    Dim more As String = "}}"
  End Sub
  Private Bays() As Integer = {1,
    2}
  Private Boss As Player
End Class`).Garage).toContain("Boss As Player");
    expect(fields(`Public Class Garage
  Public Sub Open()
    Write("{")
  End Sub
  Private Boss As Player
End Class`)).toEqual({ Garage: ["Boss As Player"] });
  });
});

describe("the end of a VB block", () => {

  it("is not told by a markup line in a text that says `Class`", () => {
    const PAGE = `${PLAYER}Public Class Page
  Public Boss As Player
  Public Function Html() As String
    Return "
      <h1>Class schedule</h1>
      <p><b>Function</b> keys</p>
      <h2>Sub total</h2>
      Function of() the season.
    "
  End Function
  Public Sub Probe()
    Boss.Score(1)
  End Sub
End Class`;
    expect(ends(PAGE)).toEqual([["Player", 4, "Score 3"], ["Page", 18, "Html 14,Probe 17"]]);
    expect(reach(PAGE, "Page.Probe")).toEqual(["Boss.Score@2"]);
  });

  it("is one for a nested class whose header stands in each arm of a directive", () => {
    const GARAGE = `${PLAYER}Public Class Garage
  Public Boss As Player
#If DEBUG Then
  Public Class Bay : Inherits Player
#ElseIf TRACE Then
  Public Class Bay : Inherits Object
#Else
  Public Class Bay
#End If
    Public Boss As Bay
  End Class
  Public Sub Probe()
    Boss.Score(1)
  End Sub
End Class`;
    expect(read(GARAGE).classes.map((c) => [c.name, c.line, c.endLine])).toEqual([["Player", 1, 4], ["Garage", 5, 19], ["Bay", 8, 8], ["Bay", 10, 10], ["Bay", 12, 15]]);
    expect(fields(GARAGE).Garage).toEqual(["Boss As Player"]);
    expect(reach(GARAGE, "Garage.Probe")).toEqual(["Boss.Score@2"]);
    // Two classes, each closed in its arm or named apart, are two.
    expect(ends("Public Class Garage\n#If DEBUG Then\n  Class Bay\n#Else\n  Class Lift\n  End Class\n#End If\n  End Class\nEnd Class")).toContainEqual(["Garage", 9, ""]);
  });

  it("is not the end of a lambda in it", () => {
    const CLUB = `${PLAYER}Public Class Club
  Public Boss As Player
  Public Function Pick() As Player
    Dim best = Rank(Function(p, q)
      Return p
    End Function)
    Dim later = Async Function(p As Player) As Task(Of Player) ' the "next" one
      Return p
    End Function
    Dim short = Rank(
      Function(p) p)
    Boss.Score(1)
  End Function
  Public Sub Probe()
    Squad.ForEach(Sub(p)
      p.Rest()
    End Sub)
    Log("a Sub()") ' Function()
    Boss.Score(1)
  End Sub
End Class`;
    expect(ends(CLUB)[1]).toEqual(["Club", 25, "Pick 17,Probe 24"]);
    expect(reach(CLUB, "Club.Pick")).toEqual(["Boss.Score@2"]);
    expect(reach(CLUB, "Club.Probe")).toEqual(["Boss.Score@2"]);
  });

  /** The lines of `Club.Probe`, whose body is `body` and a call on the field after it, against the ones it is written on. */
  const probed = (body: string): { read: number; written: number; reached: string[] } => {
    const source = `${PLAYER}Public Class Club
  Public Boss As Player
  Public Sub Probe()
${body}
    Boss.Score(1)
  End Sub
  Public Function Later() As Integer
  End Function
End Class`;
    const probe = read(source).classes[1]!.methods.find((m) => m.name === "Probe")!;
    return { read: probe.endLine, written: source.split("\n").findIndex((l, i) => i > 7 && l === "  End Sub") + 1, reached: reach(source, "Club.Probe") };
  };

  it.each([
    ["with generic parameters two deep", "    Queue(Sub(task As Loader(Of String, List(Of Player)))\n      task.Run()\n    End Sub)"],
    ["with a parameter list over lines", "    AddHandler Kick, Sub(sender As Object, ' the (one)\n                         e As EventArgs)\n      e.Stop()\n    End Sub"],
    ["first on its line", "    Queue(\n      Sub(task)\n        task.Run()\n      End Sub)"],
    ["in the condition of a block", "    If Tried(Sub()\n      Run()\n    End Sub) Then\n    End If"],
    ["in a lambda of one line", "    Dim f = Function(p) Rank(Sub(q)\n      Run()\n    End Sub)"],
    ["in a lambda of its kind", "    Queue(Sub(p)\n      Queue(Sub(q)\n        Run()\n      End Sub)\n    End Sub)"],
  ])("is not the end of a lambda %s", (_, body) => {
    const { read: end, written, reached } = probed(body);
    expect(end).toBe(written);
    expect(reached).toEqual(["Boss.Score@2"]);
  });

  it.each([
    ["a lambda that is whole on its line", "    Queue(Sub(p) p.Run())\n    Queue(Sub(p) _\n      p.Run())"],
    ["a member called Sub or Function", "    Dim n = kit.Sub(3)\n    n = kit.Function(\n      3)"],
    ["a lambda in a string or a comment", "    Log(\"Sub()\") ' = Sub()\n    REM = Sub()"],
  ])("is not put off by %s", (_, body) => {
    const { read: end, written } = probed(body);
    expect(end).toBe(written);
  });

  it("is not put off by a lambda that states its return type", () => {
    const CLUB = `${PLAYER}Public Class Club
  Public Boss As Player
  Public Function Probe() As Integer
    Queue(Function(p) As Boolean?
      Return Nothing
    End Function)
    Dim f = Function(p) As Dictionary(Of String, List(Of Player))
      Return Nothing
    End Function
    Boss.Score(1)
  End Function
End Class`;
    expect(ends(CLUB)[1]).toEqual(["Club", 16, "Probe 15"]);
    expect(reach(CLUB, "Club.Probe")).toEqual(["Boss.Score@2"]);
  });
});

describe("a line of markup in a VB text", () => {
  /** The types and procedures of a page whose function returns `html`, with the lines they end on. */
  const page = (html: string) => ends(`Public Class Page
  Public Function Html() As String
${html}
  End Function
  <Obsolete> Public Sub Later()
  End Sub
End Class`);
  const rows = (html: string) => html.split("\n").length;

  it.each([
    ["in a string of several lines", `    Return "
      <ul>
      <li>Class schedule
      <li>Structure plan
      <b>Sub squad
      <a href=""#"">Module two</a>
      </ul>"`],
    ["in an XML literal", `    Return <ul>
      <li>
        <b>Class schedule
        </b></li>
      <li>Structure plan's "end</li>
      </ul>`],
    ["that starts an XML literal", `    Return _
      <h1>Class schedule</h1>`],
    ["that a query selects", `    Dim rows = From p In squad Select
        <li>Class schedule</li>
    Return (From p In squad
        Select <tr>
          <td>Class captain</td>
        </tr>).ToString()`],
    ["that a lambda returns", `    Return squad.Select(Function(p) <tr>
        <td>Class captain</td>
      </tr>).Concat(squad.Select(Function(p As Player, n As Integer()) _
        <td>Module bench</td>))`],
    ["that an iterator yields", `    Yield <ul>
        <li>Class schedule</li>
      </ul>`],
    ["after an operator or a named argument", `    Return Page(title:=<h1>
        <b>Class title</b></h1>) + <ul>
        <li>Class schedule</li>
      </ul>`],
    ["in an XML document", `    Return <?xml version="1.0"?>
      <!-- the <page> of a match -->
      <html>
        <title>Class schedule</title>
      </html>`],
    ["in a literal that is only character data", `    Return <![CDATA[
        <li>Class schedule
        <br>
      ]]>.Value`],
    ["in character data and comments that close nothing", `    Return <ul><![CDATA[</ul>
        <li>Class schedule]]>
        <!-- </ul>
        <li>Class captain -->
        <br>
        <li>Class table</li>
      </ul>`],
    ["around the values written in it", `    Return <ul title="a > b" class=<%= If(a > b, "x", "y") %>>
        <%= From p In squad Select <li>Class <%= p.Name %></li> %>
        <li>Class captain</li><<%= tag %>>Class bench</>
        <li>Class table</>
      </ul>`],
    ["in a literal of many lines", `    Return <ul>
${"        <li>Seat</li>\n".repeat(700)}        <li>Class schedule</li>
      </ul>`],
  ])("declares nothing %s", (_, html) => {
    const n = rows(html);
    expect(page(html)).toEqual([["Page", 6 + n, `Html ${3 + n},Later ${5 + n}`]]);
  });

  it.each([
    ["a string of several lines", `    Return "
      ready(function ()
      {
        run(1);
      });"`],
    ["the character data of an XML literal", `    Return <script><![CDATA[
      window.onload = function (e)
      {
      };
      ]]></script>`],
    ["an XML literal beside the lambdas of its values", `    Return <ul class=<%= Name(Function(p)
                                  Return p
                                End Function) %>>
        <script>
          ready(function ()
          { });
        </script>
        <%= squad.Select(Function(p)
              Return <li>Class <%= p.Name %></li>
            End Function) %>
      </ul>`],
    ["a text whose function has a name", `    Return "
      function rank(clip a)
      {
      }
      Class schedule
      "`],
  ])("opens nothing with the words of a script in %s", (_, html) => {
    const n = rows(html);
    expect(page(html)).toEqual([["Page", 6 + n, `Html ${3 + n},Later ${5 + n}`]]);
  });

  it("declares nothing in a field, and the attributes after it still do", () => {
    const { classes } = read(`Public Class Page
  Private Const Head As String = "
    <li>Class schedule"
  <Obsolete> Public Class Row
    Public Hour As Integer
  End Class
  <Description("a </b> tag")> Public Sub Later() ' it's "not
  End Sub
  <Obsolete> Public Class Cell ' <b>one</b>
  End Class
End Class`);
    expect(classes.map((c) => [c.name, c.line, c.endLine, c.methods.map((m) => m.name)])).toEqual([["Page", 1, 11, ["Later"]], ["Row", 4, 6, []], ["Cell", 9, 10, []]]);
  });

  it.each([
    ["a comparison", "If goals <limit Then Return limit>goals"],
    ["the children read from an element", "Dim rows = page.<limit>.Value"],
    ["a member named like a keyword", "Dim late = watch.To <limit"],
    ["an attribute among several", "Dim boss As Player : <limit> Dim bench As Player"],
    ["a lambda with its body below", "squad.ForEach(Sub(p)\n    <limit> Dim bench As Player\n    End Sub)"],
    ["an element that never closes", "Dim rows = <li>"],
  ])("is not read into %s", (_, statement) => {
    const { classes } = read(`Public Class Page
  Public Function Rows() As Integer
    ${statement}
  End Function
  <Obsolete> Public Class Row
  End Class ' </limit>
End Class`);
    expect(classes.map((c) => c.name)).toEqual(["Page", "Row"]);
  });

  it("is told from the attributes of a parameter", () => {
    const [club] = read(`Public Class Club
  Public Sub Sign(
      <FromBody> player As Player,
      <FromQuery> hour As Integer)
    Dim row = <FromBody>Class</FromBody>
  End Sub
End Class`).classes;
    expect(club!.methods.map((m) => [m.name, m.endLine, m.params.map((p) => `${p.name} As ${p.type}`)])).toEqual([["Sign", 6, ["player As Player", "hour As Integer"]]]);
  });
});

describe("the lines of a large VB file", () => {
  it.each([
    ["elements that never close", () => vbDeclarationLines(["<Obsolete>", ...Array<string>(20000).fill("x = <a ".repeat(10)), "</a>"])],
    ["elements of one name that never close", () => vbDeclarationLines(["<Obsolete>", "x = <a>", ...Array<string>(20000).fill("<b> </c>".repeat(10)), "</a>"])],
    ["elements that close once", () => vbDeclarationLines(["<Obsolete>", ...Array<string>(20000).fill("x = <a> ".repeat(10)), "</a>"])],
    ["strings an End Sub cuts", () => vbDeclarationLines(["<Obsolete>", ...Array<string>(40000).fill('"\nEnd Sub').join("\n").split("\n")])],
    ["loops an unrelated End Sub follows", () => vbStatementBlocks([...Array<string>(20000).fill("For n = 1 To 2"), ...Array<string>(20000).fill("End Sub")])],
  ])("are read once with %s", (_, run) => {
    const started = performance.now();
    run();
    expect(performance.now() - started).toBeLessThan(3000);
  }, 60000);
});

describe("an AppleScript script object", () => {
  it("keeps its properties to itself, and a brace in a string hides none after it", () => {
    const { classes } = extractWithRegex(`script Club
  property boss : 1
  property unclosed : "{"
  script Match
    property referee : 2
  end script
  property later : 3
end script`, "club.applescript", "applescript");
    expect(classes.map((c) => [c.name, c.properties.map((p) => p.name)])).toEqual([["Club", ["boss", "unclosed", "later"]], ["Match", ["referee"]]]);
  });
});
