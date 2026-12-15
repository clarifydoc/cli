import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import type { ProjectAnalysis } from "../../../types/analysis.js";

/**
 * Where a type name two namespaces declare is looked up from (`League.Model.Club`, `Other.Model.Club`): the file that
 * declares a member (a base's, another `partial` part's), the `using` inside a namespace block, an alias only where no
 * enclosing namespace holds a namespace of its name, an aliased namespace whose class spans two files, the class's
 * own block in a file of several namespaces, and only the projects the consumer's project references.
 */
const CLUBS: Record<string, string> = {
  "League/Model/Club.cs": `namespace League.Model
{
    public class Club
    {
        public void KickOff() { }
        public void LeagueOnly() { }
    }
}
`,
  "Other/Model/Club.cs": `namespace Other.Model
{
    public partial class Club
    {
        public void KickOff() { }
    }
}
`,
  "Other/Model/Club.Extra.cs": `namespace Other.Model
{
    public partial class Club
    {
        public void OtherOnly() { }
    }
}
`,
};

const FILES: Record<string, string> = {
  ...CLUBS,
  "App/Holder.cs": `using Other.Model;

namespace App.Kept
{
    public class Holder
    {
        protected Club _held;
    }
}
`,
  "App/Keeper.cs": `using League.Model;

namespace App.Kept
{
    public class Keeper : Holder
    {
        public void Play()
        {
            _held.KickOff();
        }
    }
}
`,
  "App/Team.Fields.cs": `using Other.Model;

namespace App.Teams
{
    public partial class Team
    {
        private Club _club;
    }
}
`,
  "App/Team.Play.cs": `using League.Model;

namespace App.Teams
{
    public partial class Team
    {
        public void Play()
        {
            _club.KickOff();
        }
    }
}
`,
  "App/AliasMix.cs": `using League.Model;
using M = Other.Model;

namespace App.Aliases
{
    public class AliasMix
    {
        private M.Club _aliased;

        public void Play()
        {
            _aliased.KickOff();
        }
    }
}
`,
  "App/InnerUsing.cs": `namespace App.Inner
{
    using Other.Model;

    public class InnerUsing
    {
        private Club _c;

        public void Play()
        {
            _c.KickOff();
        }
    }
}
`,
  "App/MixedUsing.cs": `using League.Model;

namespace App.Mixed
{
    using Other.Model;

    public class MixedUsing
    {
        private Club _c;

        public void Play()
        {
            _c.KickOff();
        }
    }
}
`,
  "App/Board.cs": `using Model = Other.Model;

namespace League
{
    public class Board
    {
        private Model.Club _c;

        public void Open()
        {
            _c.KickOff();
        }
    }
}
`,
  "Multi/Engine.cs": `namespace Multi.Side
{
    public class Filler { }
}
namespace Multi.Core
{
    public partial class Engine
    {
        public void Start() { }
    }
}
`,
  "Multi/Engine.Run.cs": `namespace Multi.Core
{
    public partial class Engine
    {
        public void Run()
        {
            Start();
        }
    }
}
`,
  "Nested/Match.cs": `namespace League
{
    public partial class Match
    {
        public void Whistle() { }
    }
    namespace Inner
    {
        public class Referee { }
    }
}
`,
  "Nested/Match.Start.cs": `namespace League;

public partial class Match
{
    public void Start()
    {
        Whistle();
    }
}
`,
};

const PROJECTS: Record<string, string> = {
  "Lib/Lib.csproj": `<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup>
</Project>
`,
  ...Object.fromEntries(Object.entries(CLUBS).map(([rel, text]) => [`Lib/${rel}`, text])),
  "App/App.csproj": `<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup>
  <ItemGroup><ProjectReference Include="../Lib/Lib.csproj" /></ItemGroup>
</Project>
`,
  "App/Fan.cs": `using Other.Model;

namespace App.Fans
{
    public class Fan
    {
        private Club _c;

        public void Cheer()
        {
            _c.KickOff();
        }
    }
}
`,
  "Pitch/Pitch.csproj": `<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup>
</Project>
`,
  "Pitch/Model/Club.cs": `namespace Pitch.Model
{
    public class Club
    {
        public void KickOff() { }
    }
}
`,
  "Cup/Cup.csproj": `<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup>
  <ItemGroup><ProjectReference Include="../Pitch/Pitch.csproj" /></ItemGroup>
</Project>
`,
  "Cup/Final.cs": `using Pitch.Model;

namespace Cup.Finals
{
    public class Final
    {
        private Club _c;

        public void Play()
        {
            _c.KickOff();
        }
    }
}
`,
  "Tools/Tools.csproj": `<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup>
</Project>
`,
  "Tools/Club.cs": `public class Club
{
    public void KickOff() { }
}
`,
};

async function analyzed(files: Record<string, string>, prefix: string): Promise<{ dir: string; summary: ProjectAnalysis }> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  for (const [rel, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, "app", rel)), { recursive: true });
    await writeFile(join(dir, "app", rel), text);
  }
  await analyze({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
  return { dir, summary: await loadReportSummary(join(dir, "out")) };
}

const linksIn = (summary: ProjectAnalysis, file: string) => (summary.symbolLinks ?? [])
  .filter((l) => l.sourceFile === file)
  .map((l) => `${l.callName} -> ${l.targetFile}::${l.targetSymbol}`).sort();

describe("C# namesake types looked up from the right scope", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    ({ dir, summary } = await analyzed(FILES, "cd-cs-namesake-scopes-"));
  }, 60_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("types a field a base in another file declares by that file's using", () => {
    expect(linksIn(summary, "App/Keeper.cs")).toEqual(["_held.KickOff -> Other/Model/Club.cs::Club.KickOff"]);
  });

  it("types a field another partial part declares by that part's using", () => {
    expect(linksIn(summary, "App/Team.Play.cs")).toEqual(["_club.KickOff -> Other/Model/Club.cs::Club.KickOff"]);
  });

  it("types a field through an alias whose namespace splits the class over two files", () => {
    expect(linksIn(summary, "App/AliasMix.cs")).toEqual(["_aliased.KickOff -> Other/Model/Club.cs::Club.KickOff"]);
  });

  it("reads a using written inside the namespace block", () => {
    expect(linksIn(summary, "App/InnerUsing.cs")).toEqual(["_c.KickOff -> Other/Model/Club.cs::Club.KickOff"]);
  });

  it("never lets a file-level using win over the namespace block's own", () => {
    expect(linksIn(summary, "App/MixedUsing.cs").filter((l) => l.includes("League/"))).toEqual([]);
  });

  it("binds an alias's name to a namespace an enclosing namespace holds first", () => {
    expect(linksIn(summary, "App/Board.cs")).toEqual(["_c.KickOff -> League/Model/Club.cs::Club.KickOff"]);
  });

  it("keeps the partial parts of a class declared in a file's second namespace block", () => {
    expect(linksIn(summary, "Multi/Engine.Run.cs")).toEqual(["Start -> Multi/Engine.cs::Engine.Start"]);
  });

  it("keeps the partial parts of a class declared beside a nested namespace block", () => {
    expect(linksIn(summary, "Nested/Match.Start.cs")).toEqual(["Whistle -> Nested/Match.cs::Match.Whistle"]);
  });
});

describe("C# namesake types across projects", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    ({ dir, summary } = await analyzed(PROJECTS, "cd-cs-namesake-projects-"));
  }, 60_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("never takes a global-namespace class of a project the consumer's project does not reference", () => {
    expect(linksIn(summary, "App/Fan.cs")).toEqual(["_c.KickOff -> Lib/Other/Model/Club.cs::Club.KickOff"]);
  });

  it("takes the one namespace a referenced project declares the name in, where the using names it", () => {
    expect(linksIn(summary, "Cup/Final.cs")).toEqual(["_c.KickOff -> Pitch/Model/Club.cs::Club.KickOff"]);
  });
});
