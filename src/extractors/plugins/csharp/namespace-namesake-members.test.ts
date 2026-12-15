import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import type { ProjectAnalysis } from "../../../types/analysis.js";

/**
 * A type name two namespaces declare (`League.Model.Club`, `Other.Model.Club`, the first by file order) means the
 * one the compiler finds from the writing file for a field, a constructor-assigned field, a field written through a
 * namespace alias and a field a base declares, as it does for a local; a base list names its base the same way, and
 * a namesake class of another namespace is no part of the base, nor of an extension's receiver type.
 */
const FILES: Record<string, string> = {
  "League/Model/Club.cs": `namespace League.Model
{
    public class Club
    {
        public void KickOff() { }
        public void Relegate() { }
    }
}
`,
  "Other/Model/Club.cs": `namespace Other.Model
{
    public class Club
    {
        public void KickOff() { }
        public void Relegate() { }
    }
}
`,
  "App/Fixtures.cs": `using Other.Model;

namespace App.Fixtures
{
    public class Fixtures
    {
        private Club _home;
        private readonly Club _away;

        public Fixtures(Club away)
        {
            _away = away;
        }

        public void Play()
        {
            _home.KickOff();
            _away.Relegate();
        }
    }
}
`,
  "App/Aliases.cs": `using M = Other.Model;

namespace App.Aliases
{
    public class Aliases
    {
        private M.Club _club;

        public void Play()
        {
            _club.KickOff();
        }
    }
}
`,
  "App/Inherited.cs": `using Other.Model;

namespace App.Inherited
{
    public class Holder
    {
        protected Club _held;
    }

    public class Keeper : Holder
    {
        public void Play()
        {
            _held.KickOff();
        }
    }
}
`,
  "App/Decoy.cs": `using League.Model;

namespace App.Decoy
{
    public class Decoy
    {
        private Club _club;

        public void Play()
        {
            _club.KickOff();
        }
    }
}
`,
  "Core/Base.cs": `namespace League.Core
{
    public class Base
    {
        public void Tick() { }
    }
}
`,
  "Legacy/Base.cs": `namespace League.Legacy
{
    public class Base
    {
        public void Stop() { }
    }
}
`,
  "Legacy/Derived.cs": `namespace League.Legacy
{
    public class Derived : Base
    {
        public void Go()
        {
            Tick();
            Stop();
        }
    }
}
`,
  "Clubs/Player.cs": `namespace League.Clubs
{
    public class Player
    {
        public void Celebrate() { }
    }
}
`,
  "Garage/Player.cs": `namespace League.Garage
{
    public class Player
    {
        public void Train() { }
    }
}
`,
  "Garage/Party.cs": `using League.Garage;

namespace App.Party
{
    public static class Celebrations
    {
        public static void Celebrate(this Player player) { }
    }

    public class Party
    {
        public void Run(Player player)
        {
            player.Celebrate();
        }
    }
}
`,
};

describe("C# members typed by a type name two namespaces declare", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-cs-namesakes-"));
    for (const [rel, text] of Object.entries(FILES)) {
      await mkdir(dirname(join(dir, "app", rel)), { recursive: true });
      await writeFile(join(dir, "app", rel), text);
    }
    await analyze({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    summary = await loadReportSummary(join(dir, "out"));
  }, 60_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const linksFrom = (file: string) => (summary.symbolLinks ?? [])
    .filter((l) => l.sourceFile === file)
    .map((l) => `${l.callName} -> ${l.targetFile}::${l.targetSymbol}`).sort();

  it("types a field and a constructor-assigned field by the namespace the file's using names", () => {
    expect(linksFrom("App/Fixtures.cs")).toEqual([
      "_away.Relegate -> Other/Model/Club.cs::Club.Relegate",
      "_home.KickOff -> Other/Model/Club.cs::Club.KickOff",
    ]);
  });

  it("types a field written through a namespace alias by the aliased namespace", () => {
    expect(linksFrom("App/Aliases.cs")).toEqual(["_club.KickOff -> Other/Model/Club.cs::Club.KickOff"]);
  });

  it("types a field a base declares by the base file's using", () => {
    expect(linksFrom("App/Inherited.cs")).toEqual(["_held.KickOff -> Other/Model/Club.cs::Club.KickOff"]);
  });

  it("keeps the namespace its own using names (decoy)", () => {
    expect(linksFrom("App/Decoy.cs")).toEqual(["_club.KickOff -> League/Model/Club.cs::Club.KickOff"]);
  });

  it("finds a bare call on the base its own namespace declares, never on a namesake base of another namespace", () => {
    expect(linksFrom("Legacy/Derived.cs")).toEqual(["Stop -> Legacy/Base.cs::Base.Stop"]);
  });

  it("links an extension on the receiver's type, not a namesake type's member of another namespace", () => {
    expect(linksFrom("Garage/Party.cs")).toEqual(["player.Celebrate -> Garage/Party.cs::Celebrations.Celebrate"]);
  });
});
