/**
 * A C# generic method whose type parameter no parameter's type mentions (`Fail<T>(Exception error)`) cannot infer it: a
 * call writing no type arguments (`Verdict.Fail(error)`) is never a call of it beside the non-generic namesake that
 * takes the same argument, and a call writing them (`Verdict.Fail<Club>(error)`) never reaches that namesake.
 */
import { describe, it, expect } from "vitest";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeFile } from "../../../core/file-analyzer.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";

const SOURCE = `using System;
using System.Threading.Tasks;
namespace League {
public class Club { }
public class Verdict {
    public static Verdict Fail(string reason) { return new Verdict(); }
    public static Verdict Fail(Exception error) { return new Verdict(); }
    public static Verdict<T> Fail<T>(Exception error) { return new Verdict<T>(); }
    public static Verdict<T> Fail<T>(string reason) { return new Verdict<T>(); }
    public static Verdict<T> Pass<T>(T value) { return new Verdict<T>(); }
    public static Verdict Pass(string note) { return new Verdict(); }
}
public class Verdict<T> : Verdict { }
public class Referee {
    public async Task<Verdict> Whistle(string club) {
        try { await Task.Delay(1); }
        catch (Exception ex) { return Verdict.Fail(ex); }
        return Verdict.Fail("offside");
    }
    public async Task<Verdict<Club>> Book(string club) {
        try { await Task.Delay(1); }
        catch (Exception ex) { return Verdict.Fail<Club>(ex); }
        return Verdict.Pass(new Club());
    }
}}
`;

describe("C# generic overload whose type parameter nothing infers", () => {
  it("is no call target without type arguments beside a namesake that takes the call", async () => {
    const root = await mkdtemp(join(tmpdir(), "cs-generic-ovl-"));
    const out = await mkdtemp(join(tmpdir(), "cs-generic-ovl-out-"));
    await writeFile(join(root, "Referee.cs"), SOURCE);
    const result = await analyzeFile({
      file: { absolutePath: join(root, "Referee.cs"), relativePath: "Referee.cs", language: "csharp" },
      frameworkIds: [], projectId: "root", outputOpts: { outputDir: out, pretty: false }, verbose: false, projectRoot: root, tsconfigAliases: new Map(),
    } as never);
    const links = buildSymbolLinks([result!.analysis]).filter((l) => l.callName.startsWith("Verdict."));
    const rows = links.map((l) => `${l.sourceSymbol} ${l.callName}:${l.sourceLine} -> ${l.targetLine}${l.overloadsFit ? " tie" : ""}`).sort();
    // Fail(string) is line 6, Fail(Exception) 7, Fail<T>(Exception) 8, Fail<T>(string) 9, Pass<T>(T) 10, Pass(string) 11.
    expect(rows).toContain("Referee.Whistle Verdict.Fail:17 -> 7");
    expect(rows).toContain("Referee.Whistle Verdict.Fail:18 -> 6");
    expect(rows.filter((r) => r.startsWith("Referee.Book Verdict.Fail")).filter((r) => /-> [67]\b/.test(r))).toEqual([]);
    // Pass<T>(T value) infers T from its argument: never left out for writing no type arguments.
    expect(rows.find((r) => r.startsWith("Referee.Book Verdict.Pass:"))).toMatch(/-> 10\b/);
  }, 30_000);
});
