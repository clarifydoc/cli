/**
 * A .NET exception the project does not declare is still an `Exception` (`calls.libraryAncestors`): passed beside a
 * `(string, Exception)` and a `(string, params object[])` constructor it takes the `Exception` one, as does a project
 * exception whose base is a library one; a string never fits an `Exception` parameter, so it takes the `params` one.
 */
import { describe, it, expect } from "vitest";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeFile } from "../../../core/file-analyzer.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";

const SOURCE = `using System;
namespace League {
public class ClubException : Exception {
    public ClubException(string message, params object[] args) : base(message) { }
    public ClubException(string message, Exception inner) : base(message, inner) { }
}
public class TransferException : InvalidOperationException {
    public TransferException(string message) : base(message) { }
}
public class OffsideException {
    public OffsideException(string message) { }
}
public class Fixtures {
    public void Kickoff(string club) {
        try { Schedule(club); }
        catch (InvalidOperationException missing) { throw new ClubException("fixture missing", missing); }
    }
    public void Replay(string club) {
        try { Schedule(club); }
        catch (TransferException wrapped) { throw new ClubException("fixture transfer", wrapped); }
    }
    public void Postpone(string club) { throw new ClubException("fixture postponed {0}", club); }
    public void Whistle(OffsideException offside) { throw new ClubException("offside", offside); }
    private void Schedule(string club) { }
}}
`;

describe("C# library exception arguments", () => {
  it("take the Exception overload; a string or a class that is no exception takes the params one", async () => {
    const root = await mkdtemp(join(tmpdir(), "cs-lib-exc-"));
    const out = await mkdtemp(join(tmpdir(), "cs-lib-exc-out-"));
    await writeFile(join(root, "Fixtures.cs"), SOURCE);
    const result = await analyzeFile({
      file: { absolutePath: join(root, "Fixtures.cs"), relativePath: "Fixtures.cs", language: "csharp" },
      frameworkIds: [], projectId: "root", outputOpts: { outputDir: out, pretty: false }, verbose: false, projectRoot: root, tsconfigAliases: new Map(),
    } as never);
    const links = buildSymbolLinks([result!.analysis]).filter((l) => l.callName === "new ClubException");
    // (string, params object[]) is line 4, (string, Exception) line 5.
    expect(links.map((l) => `${l.sourceSymbol} -> ${l.targetLine}${l.overloadsFit ? " tie" : ""}`).sort()).toEqual([
      "Fixtures.Kickoff -> 5", "Fixtures.Postpone -> 4", "Fixtures.Replay -> 5", "Fixtures.Whistle -> 4",
    ]);
  }, 30_000);
});

const NEAREST = `using System;
using Stadium.Security;
namespace League {
public class TransferException : InvalidOperationException {
    public TransferException(string message) : base(message) { }
}
public class Scout {
    public void Note(InvalidOperationException error) { }
    public void Note(Exception error) { }
    public void Caution(SystemException error) { }
    public void Caution(object error) { }
}
public class Academy {
    public void Sign(Scout scout, TransferException error) { scout.Note(error); }
    public void Login(Scout scout) {
        try { Open(); }
        catch (AuthenticationException authEx) { scout.Caution(authEx); }
    }
    private void Open() { }
}}
`;

describe("C# exception supertypes in an overload choice", () => {
  it("take the nearer base's overload, and leave a package's namesake of a .NET exception unknown", async () => {
    const root = await mkdtemp(join(tmpdir(), "cs-lib-near-"));
    const out = await mkdtemp(join(tmpdir(), "cs-lib-near-out-"));
    await writeFile(join(root, "Academy.cs"), NEAREST);
    const result = await analyzeFile({
      file: { absolutePath: join(root, "Academy.cs"), relativePath: "Academy.cs", language: "csharp" },
      frameworkIds: [], projectId: "root", outputOpts: { outputDir: out, pretty: false }, verbose: false, projectRoot: root, tsconfigAliases: new Map(),
    } as never);
    const links = buildSymbolLinks([result!.analysis]).filter((l) => l.sourceSymbol.startsWith("Academy.") && /^(?:Note|Caution)$/.test(l.targetSymbol.split(".").pop() ?? ""));
    // Note(InvalidOperationException) is line 8; the two Caution overloads (lines 10-11) tie.
    expect(links.map((l) => `${l.sourceSymbol} -> ${l.targetLine}${l.overloadsFit ? " tie" : ""}`).sort()).toEqual([
      "Academy.Login -> 11 tie", "Academy.Sign -> 8",
    ]);
  }, 30_000);
});
