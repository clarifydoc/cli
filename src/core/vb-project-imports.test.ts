import { describe, it, expect, afterAll } from "vitest";
import { scanFiles } from "./scan-testkit.js";

/**
 * A `.vbproj` states the namespaces every file of its project imports as `<Import Include="…" />` items, so a Module in a
 * namespace is reached bare from a file that writes no `Imports` of its own. A project that lists no such item, and an
 * item naming another namespace, reach nothing.
 */
type L = { sourceFile: string; sourceSymbol: string; callName: string; targetFile: string; targetSymbol: string };

const MODULE = (ns: string) => `Namespace ${ns}
    Public Module Helpers
        Public Function Score() As Integer
            Return 3
        End Function
    End Module
End Namespace
`;
const CALLER = `Public Class Match
    Public Sub Play()
        Dim n = Score()
    End Sub
End Class
`;
const proj = (items: string) => `<Project Sdk="Microsoft.NET.Sdk"><ItemGroup>${items}</ItemGroup></Project>\n`;

describe("VB project-wide imports", () => {
  const done: Array<() => Promise<void>> = [];
  afterAll(async () => {
    for (const d of done) await d();
  });

  it("opens a Module's namespace for every file of the project that lists it", async () => {
    const scan = await scanFiles({
      "listed/Listed.vbproj": proj('<Import Include="League.Rules" />'),
      "listed/Rules.vb": MODULE("League.Rules"),
      "listed/Match.vb": CALLER,
      "bare/Bare.vbproj": proj(""),
      "bare/Rules.vb": MODULE("League.Rules"),
      "bare/Match.vb": CALLER,
      "other/Other.vbproj": proj('<Import Include="League.Cup" />'),
      "other/Rules.vb": MODULE("League.Rules"),
      "other/Match.vb": CALLER,
    });
    done.push(scan.done);
    const links = (scan.summary.symbolLinks ?? []) as unknown as L[];
    const from = (dir: string) => links.filter((l) => l.sourceFile === `${dir}/Match.vb` && l.callName === "Score");
    expect(from("listed")).toMatchObject([{ targetFile: "listed/Rules.vb" }]);
    expect(from("bare")).toEqual([]);
    expect(from("other")).toEqual([]);
  }, 120_000);
});
