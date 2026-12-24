import { describe, it, expect } from "vitest";
import { scanFiles } from "./scan-testkit.js";

/**
 * A single-type import (`import org.thirdparty.Club;`) binds the simple name to that class, which beats a class of
 * the same name in the caller's own package (JLS 6.4.1); a wildcard import does not (the package's own type wins over
 * an on-demand import). A class no project file declares is a library's: its simple name links no project namesake.
 * (real-repo FP shape: a library type imported beside a same-named project class of another package.)
 */
const CLUB = `package com.example.league;
public class Club { public String getName() { return ""; } public String getKit() { return ""; } }
`;
const REGISTRY = `package com.example.league;
class Registry { <T> T get(Class<T> c) { return null; } }
`;

describe("an imported library class beats a project namesake (Java)", () => {
  it("links no project member through a parameter, field, local or class literal", async () => {
    const scan = await scanFiles({
      "src/com/example/league/Club.java": CLUB,
      "src/com/example/league/Registry.java": REGISTRY,
      "src/com/example/league/Referee.java": `package com.example.league;
import org.thirdparty.Club;
class Referee {
  Club own;
  String name(Club club) { return club.getName(); }
  String kit(Registry registry) { return registry.get(Club.class).getKit(); }
  String field() { return own.getKit(); }
  String local() { Club c = null; return c.getName(); }
}
`,
      "src/com/example/league/Linesman.java": `package com.example.league;
class Linesman {
  Club own;
  String name(Club club) { return club.getName(); }
  String field() { return own.getKit(); }
}
`,
      "src/com/example/league/Steward.java": `package com.example.league;
import org.thirdparty.*;
class Steward {
  String name(Club club) { return club.getName(); }
}
`,
    });
    try {
      const into = (file: string) => scan.summary.symbolLinks.filter((l) => l.sourceFile.endsWith(file) && l.targetFile.endsWith("Club.java"));
      expect(into("Referee.java")).toEqual([]);
      expect(into("Linesman.java").map((l) => l.callName).sort()).toEqual(["club.getName", "own.getKit"]);
      expect(into("Steward.java").map((l) => l.callName)).toEqual(["club.getName"]);
    } finally {
      await scan.done();
    }
  });

  it("keeps the link of a single-type import that names the project class, nested ones included", async () => {
    const scan = await scanFiles({
      "src/com/example/league/Club.java": CLUB,
      "src/com/example/league/Fixtures.java": `package com.example.league;
public class Fixtures { public static class Kickoff { public String time() { return ""; } } }
`,
      "src/com/example/cup/Scout.java": `package com.example.cup;
import com.example.league.Club;
import com.example.league.Fixtures.Kickoff;
class Scout {
  String name(Club club) { return club.getName(); }
  String when(Kickoff k) { return k.time(); }
}
`,
    });
    try {
      const calls = scan.summary.symbolLinks.filter((l) => l.sourceFile.endsWith("Scout.java")).map((l) => l.callName).sort();
      expect(calls).toEqual(["Club", "Kickoff", "club.getName", "k.time"]);
    } finally {
      await scan.done();
    }
  });
});

describe("an imported library class beats a project namesake (Kotlin)", () => {
  it("links no project member through a parameter, and keeps a same-package one", async () => {
    const scan = await scanFiles({
      "src/com/example/league/Club.kt": `package com.example.league
class Club { fun getName(): String = "" }
`,
      "src/com/example/league/Referee.kt": `package com.example.league
import org.thirdparty.Club
class Referee { fun name(club: Club): String = club.getName() }
`,
      "src/com/example/league/Linesman.kt": `package com.example.league
class Linesman { fun name(club: Club): String = club.getName() }
`,
    });
    try {
      const into = (file: string) => scan.summary.symbolLinks.filter((l) => l.sourceFile.endsWith(file) && l.targetFile.endsWith("Club.kt"));
      expect(into("Referee.kt")).toEqual([]);
      expect(into("Linesman.kt").map((l) => l.callName)).toEqual(["club.getName"]);
    } finally {
      await scan.done();
    }
  });
});

describe("an imported library class beats a project namesake (Groovy)", () => {
  it("links no project member, construction or import reference through a library import", async () => {
    const scan = await scanFiles({
      "src/main/groovy/league/Club.groovy": `package league
class Club { void kickoff() {} }
`,
      "src/main/groovy/app/Referee.groovy": `package app
import org.thirdparty.Club
class Referee {
  Club own
  void run() { def made = new Club(); own.kickoff(); made.kickoff() }
}
`,
      "src/main/groovy/app/Scout.groovy": `package app
import league.Club
class Scout {
  Club own
  void run() { own.kickoff() }
}
`,
      "src/main/groovy/league/Steward.groovy": `package league
class Steward {
  Club own
  void run() { own.kickoff() }
}
`,
    });
    try {
      const into = (file: string) => scan.summary.symbolLinks.filter((l) => l.sourceFile.endsWith(file) && l.targetFile.endsWith("Club.groovy"));
      expect(into("Referee.groovy")).toEqual([]);
      expect(into("Scout.groovy").map((l) => l.callName).sort()).toEqual(["Club", "own.kickoff"]);
      expect(into("Steward.groovy").map((l) => l.callName)).toEqual(["own.kickoff"]);
    } finally {
      await scan.done();
    }
  });
});

describe("a class no import of the file reaches is a library's (Dart)", () => {
  it("links no project class through a library import, and keeps imports, exports, parts and unknown imports", async () => {
    const scan = await scanFiles({
      "pubspec.yaml": "name: league\ndependencies:\n  http: ^1.0.0\n",
      "lib/client.dart": `class Client {
  void send() {}
}
`,
      "lib/referee.dart": `import 'package:http/http.dart';
class Referee {
  Client client = Client();
  void run(Client c) { c.send(); client.send(); }
}
`,
      "lib/scout.dart": `import 'client.dart';
class Scout {
  void run(Client c) { c.send(); }
}
`,
      "lib/barrel.dart": `export 'client.dart';
`,
      "lib/steward.dart": `import 'package:league/barrel.dart';
class Steward {
  void run(Client c) { c.send(); }
}
`,
      "lib/match.dart": `import 'client.dart';
part 'match_part.dart';
class Match {}
`,
      "lib/match_part.dart": `part of 'match.dart';
class MatchReport {
  void run(Client c) { c.send(); }
}
`,
      "lib/warden.dart": `import 'generated.dart';
class Warden {
  void run(Client c) { c.send(); }
}
`,
    });
    try {
      const into = (file: string) => scan.summary.symbolLinks.filter((l) => l.sourceFile === file && l.targetFile === "lib/client.dart" && l.callName.endsWith("send"));
      expect(into("lib/referee.dart")).toEqual([]);
      for (const file of ["lib/scout.dart", "lib/steward.dart", "lib/match_part.dart", "lib/warden.dart"]) expect(into(file).length, file).toBe(1);
    } finally {
      await scan.done();
    }
  });
});

/** The project's own `Club`, and a base that declares the inherited member, per language. */
const linksInto = (scan: Awaited<ReturnType<typeof scanFiles>>, file: string, targets: RegExp): string[] =>
  scan.summary.symbolLinks.filter((l) => l.sourceFile === file && targets.test(l.targetFile) && l.relation === "calls").map((l) => `${l.callName} -> ${l.targetSymbol}`).sort();

describe("a type an import takes from a package is that package's (TypeScript)", () => {
  const FILES = {
    "package.json": JSON.stringify({ name: "league", workspaces: ["packages/*"], dependencies: { "@stadium/clubs": "1.0.0", "@league/kit": "*", stands: "file:libs/stands" } }),
    "src/model/base.ts": "export class ClubBase { train(day: string) { return day; } }\n",
    "src/model/club.ts": "import { ClubBase } from './base';\nexport class Club extends ClubBase { kickoff() { return 1; } }\n",
    "src/app/referee.ts": `import { Club } from '@stadium/clubs';
export class Referee {
  spare: Club;
  constructor(private club: Club) {}
  field() { return this.club.train('mon'); }
  own() { return this.spare.kickoff(); }
  param(c: Club) { return c.kickoff(); }
  local() { const c: Club = pick(); return c.train('tue'); }
  made() { const c = new Club(); return c.kickoff(); }
}
`,
    "src/app/linesman.ts": `import { Side as Club } from '@stadium/clubs';
export class Linesman {
  constructor(private club: Club) {}
  field() { return this.club.train('mon'); }
}
`,
    "src/app/scout.ts": `import { Club } from '../model/club';
export class Scout {
  constructor(private club: Club) {}
  field() { return this.club.train('mon'); }
  own() { return this.club.kickoff(); }
}
`,
    "packages/kit/package.json": JSON.stringify({ name: "@league/kit", main: "src/index.ts" }),
    "packages/kit/src/index.ts": "export class Shirt { wash() { return 1; } }\n",
    "libs/stands/package.json": JSON.stringify({ name: "stands", main: "index.ts" }),
    "libs/stands/index.ts": "export class Seat { fold() { return 1; } }\n",
    // The package's class through a project module that hands it on, and in a binding of the module.
    "src/app/barrel.ts": "export { Club } from '@stadium/clubs';\n",
    "src/app/porter.ts": `import { Club } from './barrel';
export class Porter {
  constructor(private club: Club) {}
  field() { return this.club.train('mon'); }
}
`,
    "src/app/warden.ts": `import { Club } from '@stadium/clubs';
const club: Club = pick();
export function start() { return club.kickoff(); }
`,
    // The project's class under an alias beside the package's own: each name is what its own import says.
    "src/app/usher.ts": `import { Club as Side } from '../model/club';
import { Club } from '@stadium/clubs';
export class Usher extends Side {
  spare: Side;
  constructor(private side: Side, private club: Club) { super(); }
  field() { return this.side.train('mon') + this.spare.kickoff(); }
  base() { return this.train('tue'); }
  theirs() { return this.club.train('wed'); }
}
`,
    "src/app/steward.ts": `import { Shirt } from '@league/kit';
import { Seat } from 'stands';
export class Steward {
  constructor(private shirt: Shirt, private seat: Seat) {}
  tidy() { this.shirt.wash(); this.seat.fold(); }
}
`,
  };

  it("links no project class or base, and keeps relative, workspace and vendored imports", async () => {
    const scan = await scanFiles(FILES);
    try {
      expect(linksInto(scan, "src/app/referee.ts", /src\/model\//)).toEqual([]);
      for (const file of ["linesman", "porter", "warden"]) expect(linksInto(scan, `src/app/${file}.ts`, /src\/model\//), file).toEqual([]);
      expect(linksInto(scan, "src/app/scout.ts", /src\/model\//)).toEqual(["this.club.kickoff -> Club.kickoff", "this.club.train -> ClubBase.train"]);
      expect(linksInto(scan, "src/app/steward.ts", /packages|libs/)).toEqual(["this.seat.fold -> Seat.fold", "this.shirt.wash -> Shirt.wash"]);
      expect(linksInto(scan, "src/app/usher.ts", /src\/model\//)).toEqual(["this.side.train -> ClubBase.train", "this.spare.kickoff -> Club.kickoff", "this.train -> ClubBase.train"]);
    } finally {
      await scan.done();
    }
  });

  it("keeps a package of the repository a dependency names by another key, not the registry's", async () => {
    const kit = (name: string, type: string): Record<string, string> => ({
      [`kits/${name}/package.json`]: JSON.stringify({ name: `${name}-kit`, main: "index.ts" }),
      [`kits/${name}/index.ts`]: `export class ${type} { wash() { return 1; } }\n`,
    });
    const scan = await scanFiles({
      "app/package.json": JSON.stringify({ name: "app", dependencies: { shirts: "link:../kits/home", socks: "file:../kits/away", boots: "portal:../kits/keeper", gloves: "workspace:training-kit@*", bibs: "npm:spare-kit@^1", caps: "npm:stadium-caps@^1" } }),
      ...kit("home", "Shirt"), ...kit("away", "Sock"), ...kit("keeper", "Boot"), ...kit("training", "Glove"), ...kit("spare", "Bib"), ...kit("souvenir", "Cap"),
      "app/src/steward.ts": `import { Shirt } from 'shirts';
import { Sock } from 'socks';
import { Boot } from 'boots';
import { Glove } from 'gloves';
import { Bib } from 'bibs';
import { Cap } from 'caps';
export class Steward {
  constructor(private shirt: Shirt, private sock: Sock, private boot: Boot, private glove: Glove, private bib: Bib, private cap: Cap) {}
  tidy() { this.shirt.wash(); this.sock.wash(); this.boot.wash(); this.glove.wash(); this.bib.wash(); this.cap.wash(); }
}
`,
    });
    try {
      expect(linksInto(scan, "app/src/steward.ts", /kits/)).toEqual(["this.boot.wash -> Boot.wash", "this.glove.wash -> Glove.wash", "this.shirt.wash -> Shirt.wash", "this.sock.wash -> Sock.wash"]);
      const packages = scan.summary.externalPackages!;
      expect(packages.filter((p) => p.local === undefined).map((p) => p.name)).toEqual(["bibs", "caps"]);
      expect(packages.some((p) => "standsFor" in p)).toBe(false);
    } finally {
      await scan.done();
    }
  });
});

describe("a type an import takes from a package is that package's (Python)", () => {
  it("links no project class through a listed requirement, and keeps the project's own module and package", async () => {
    const service = (name: string, from: string, type = "Club"): string => `from ${from} import ${type}

class ${name}:
    def __init__(self, club: ${type}):
        self.club = club

    def field(self):
        return self.club.kickoff()

    def param(self, c: ${type}):
        return c.kickoff()
`;
    const scan = await scanFiles({
      "requirements.txt": "stadium==1.0\nsquad==2.0\nturf-lib>=1\n",
      "model/__init__.py": "",
      "model/club.py": "class Club:\n    def kickoff(self):\n        return 1\n",
      "squad/__init__.py": "",
      "squad/roster.py": "class Roster:\n    def kickoff(self):\n        return 2\n",
      "app/__init__.py": "",
      "app/referee.py": service("Referee", "stadium.clubs"),
      "app/scout.py": service("Scout", "model.club"),
      // A directory of the project named like a requirement is the module the import loads.
      "app/steward.py": service("Steward", "squad.roster", "Roster"),
      "app/usher.py": `from stadium import Club
from model.club import Club as Side

class Usher:
    def __init__(self, side: Side, club: Club):
        self.side = side
        self.club = club

    def ours(self):
        return self.side.kickoff()

    def theirs(self):
        return self.club.kickoff()
`,
      // A copy of a listed package, kept where no import path of the project leads.
      "copies/turf/turf_lib/grass.py": "class Grass:\n    def kickoff(self):\n        return 3\n",
      "app/warden.py": service("Warden", "turf_lib.grass", "Grass"),
    });
    try {
      expect(linksInto(scan, "app/referee.py", /club|roster/)).toEqual([]);
      expect(linksInto(scan, "app/scout.py", /model\/club/)).toEqual(["c.kickoff -> Club.kickoff", "self.club.kickoff -> Club.kickoff"]);
      expect(linksInto(scan, "app/steward.py", /squad\/roster/)).toEqual(["c.kickoff -> Roster.kickoff", "self.club.kickoff -> Roster.kickoff"]);
      expect(linksInto(scan, "app/usher.py", /model\/club/)).toEqual(["self.side.kickoff -> Club.kickoff"]);
      expect(linksInto(scan, "app/warden.py", /grass/)).toContain("self.club.kickoff -> Grass.kickoff");
    } finally {
      await scan.done();
    }
  });
});

describe("a type a `use` takes from a crate is that crate's (Rust)", () => {
  it("links no project struct, and keeps the crate's own module, a workspace crate and an `impl` on the library's type", async () => {
    const service = (use: string): string => `use ${use};
pub struct Desk { club: Club }
impl Desk {
    pub fn field(&self) -> i32 { self.club.kickoff() }
    pub fn param(&self, c: &Club) -> i32 { c.kickoff() }
}
`;
    const scan = await scanFiles({
      "Cargo.toml": '[workspace]\nmembers = ["app", "kit", "seats", "gates"]\n',
      "app/Cargo.toml": '[package]\nname = "app"\nversion = "0.1.0"\n[dependencies]\nstadium = "1"\nkit = { path = "../kit" }\nstands = { package = "seats", path = "../seats" }\n\n[dependencies.gates]\npackage = "gate-kit"\npath = "../gates"\n',
      "app/src/main.rs": "mod club;\nmod referee;\nmod scout;\nmod steward;\nmod usher;\nmod warden;\nmod porter;\nfn main() {}\n",
      "app/src/club.rs": "pub struct Club {}\nimpl Club { pub fn kickoff(&self) -> i32 { 1 } }\n",
      "app/src/referee.rs": service("stadium::Club"),
      "app/src/scout.rs": service("crate::club::Club"),
      "app/src/warden.rs": "use stadium::Club;\nuse crate::club::Club as Side;\npub struct Gatehouse { side: Side, club: Club }\nimpl Gatehouse {\n    pub fn ours(&self) -> i32 { self.side.kickoff() }\n    pub fn theirs(&self) -> i32 { self.club.kickoff() }\n}\n",
      "app/src/porter.rs": "use stands::Seat;\nuse gates::Barrier;\npub struct Porter { seat: Seat, barrier: Barrier }\nimpl Porter { pub fn tidy(&self) -> i32 { self.seat.fold() + self.barrier.lift() } }\n",
      "seats/Cargo.toml": '[package]\nname = "seats"\nversion = "0.1.0"\n',
      "seats/src/lib.rs": "pub struct Seat {}\nimpl Seat { pub fn fold(&self) -> i32 { 1 } }\n",
      "gates/Cargo.toml": '[package]\nname = "gate-kit"\nversion = "0.1.0"\n',
      "gates/src/lib.rs": "pub struct Barrier {}\nimpl Barrier { pub fn lift(&self) -> i32 { 1 } }\n",
      "app/src/steward.rs": "use kit::Shirt;\npub fn wash(s: &Shirt) -> i32 { s.wash() }\n",
      "app/src/usher.rs": "use stadium::Gate;\nuse crate::gates::Swing;\npub fn open(g: &Gate) -> i32 { g.swing() }\n",
      "app/src/gates.rs": "use stadium::Gate;\npub trait Swing { fn swing(&self) -> i32; }\nimpl Swing for Gate { fn swing(&self) -> i32 { 1 } }\n",
      "kit/Cargo.toml": '[package]\nname = "kit"\nversion = "0.1.0"\n',
      "kit/src/lib.rs": "pub struct Shirt {}\nimpl Shirt { pub fn wash(&self) -> i32 { 1 } }\n",
    });
    try {
      expect(linksInto(scan, "app/src/referee.rs", /club\.rs/)).toEqual([]);
      expect(linksInto(scan, "app/src/scout.rs", /club\.rs/)).toEqual(["c.kickoff -> Club.kickoff", "club.kickoff -> Club.kickoff"]);
      expect(linksInto(scan, "app/src/steward.rs", /kit/)).toEqual(["s.wash -> Shirt.wash"]);
      expect(linksInto(scan, "app/src/usher.rs", /gates\.rs/)).toEqual(["g.swing -> Gate.swing"]);
      expect(linksInto(scan, "app/src/warden.rs", /club\.rs/)).toEqual(["side.kickoff -> Club.kickoff"]);
      expect(linksInto(scan, "app/src/porter.rs", /seats|gates/)).toEqual(["barrier.lift -> Barrier.lift", "seat.fold -> Seat.fold"]);
    } finally {
      await scan.done();
    }
  });
});

describe("a type a `use` names in another namespace is no project class (PHP)", () => {
  it("links no project class through a promoted property, and keeps the project's own namespace", async () => {
    const service = (name: string, use: string): string => `<?php
namespace League\\App;
use ${use};
class ${name} {
  public function __construct(private Club $club) {}
  public function field() { return $this->club->kickoff(); }
}
`;
    const scan = await scanFiles({
      "composer.json": JSON.stringify({ name: "league/app", autoload: { "psr-4": { "League\\": "src/" } } }),
      "src/Model/Club.php": "<?php\nnamespace League\\Model;\nclass Club { public function kickoff() { return 1; } }\n",
      "src/App/Referee.php": service("Referee", "Stadium\\Club"),
      "src/App/Scout.php": service("Scout", "League\\Model\\Club"),
      "src/App/Usher.php": `<?php
namespace League\\App;
use League\\Model\\Club as Side;
use Stadium\\Club;
use Stadium\\Club as Guest;
class Usher {
  private Side $spare;
  private Guest $guest;
  public function __construct(private Side $side, private Club $club) {}
  public function ours() { return $this->side->kickoff() + $this->spare->kickoff(); }
  public function made() { $made = new Side(); return $made->kickoff(); }
  public function theirs() { return $this->club->kickoff() + $this->guest->kickoff(); }
  public function madeGuest() { return new Guest(); }
}
`,
      "src/App/Warden.php": `<?php
namespace League\\App;
use Stadium\\Club;
class Warden {
  /** @var \\League\\Model\\Club */
  private $ours;
  /** @var Club */
  private $theirs;
  /** @param \\League\\Model\\Club $side */
  public function param($side) { return $side->kickoff(); }
  public function field() { return $this->ours->kickoff(); }
  public function other() { return $this->theirs->kickoff(); }
}
`,
    });
    try {
      expect(linksInto(scan, "src/App/Referee.php", /Model\/Club/)).toEqual([]);
      expect(linksInto(scan, "src/App/Scout.php", /Model\/Club/)).toEqual(["this.club.kickoff -> Club.kickoff"]);
      expect(linksInto(scan, "src/App/Usher.php", /Model\/Club/)).toEqual(["made.kickoff -> Club.kickoff", "this.side.kickoff -> Club.kickoff", "this.spare.kickoff -> Club.kickoff"]);
      const built = scan.summary.symbolLinks.filter((l) => l.sourceFile === "src/App/Usher.php" && l.relation === "instantiates");
      expect(built.map((l) => l.callName)).toEqual(["new Side"]);
      expect(linksInto(scan, "src/App/Warden.php", /Model\/Club/)).toEqual(["side.kickoff -> Club.kickoff", "this.ours.kickoff -> Club.kickoff"]);
    } finally {
      await scan.done();
    }
  });
});

describe("a type whose namespace is out of the file's scope is no project class (C#)", () => {
  it("links no project class or base through a library's `using`, and keeps every way a namespace comes into scope", async () => {
    const service = (name: string, head: string, namespace: string, type = "Club"): string => `${head}
namespace ${namespace};
public class ${name} {
  private readonly ${type} club;
  public ${name}(${type} club) { this.club = club; }
  public string Field() { return club.Train("mon"); }
  public int Own() { return club.Kickoff(); }
}
`;
    const scan = await scanFiles({
      "App/App.csproj": '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>',
      "App/Model/Club.cs": `namespace League.Model;
public class ClubBase { public string Train(string day) { return day; } }
public class Club : ClubBase { public int Kickoff() { return 1; } }
`,
      "App/Referee.cs": service("Referee", "using Stadium.Clubs;", "League.Desk"),
      "App/Scout.cs": service("Scout", "using League.Model;", "League.Desk"),
      "App/Steward.cs": service("Steward", "using Stadium.Clubs;", "League.Model.Desk"),
      "App/Usher.cs": service("Usher", "using Stadium.Clubs;", "League.Desk", "League.Model.Club"),
      "App/Keeper.cs": service("Keeper", "using Club = League.Model.Club;", "League.Desk"),
      "App/Porter.cs": `namespace League {
  using Model;
  namespace Desk {
    public class Porter {
      public string Field(Club club) { return club.Train("mon"); }
      public int Own(Club club) { return club.Kickoff(); }
    }
  }
}
`,
      // One branch of a conditional `using` names the project's namespace.
      "App/Guard.cs": service("Guard", "#if NET8_0_OR_GREATER\nusing Stadium.Clubs;\n#else\nusing League.Model;\n#endif", "League.Desk"),
      // Global usings in a file no project's folder holds: a build compiles it in (`<Compile Include="..\\Common\\Usings.cs" />`).
      "Common/Usings.cs": "global using League.Extra;\n",
      "App/Extra/Ticket.cs": "namespace League.Extra;\npublic class Ticket { public int Print() { return 1; } }\n",
      "App/Clerk.cs": "namespace League.Desk;\npublic class Clerk { private readonly Ticket ticket; public int Go() { return ticket.Print(); } }\n",
      "Web/Web.csproj": '<Project Sdk="Microsoft.NET.Sdk"><ItemGroup><ProjectReference Include="../App/App.csproj" /></ItemGroup></Project>',
      "Web/Usings.cs": "global using League.Model;\n",
      "Web/Warden.cs": service("Warden", "using Stadium.Clubs;", "League.Web"),
    });
    try {
      const into = (file: string) => linksInto(scan, file, /Model\/Club\.cs/);
      const both = ["club.Kickoff -> Club.Kickoff", "club.Train -> ClubBase.Train"];
      expect(into("App/Referee.cs")).toEqual([]);
      for (const file of ["App/Scout.cs", "App/Steward.cs", "App/Usher.cs", "App/Keeper.cs", "App/Porter.cs", "App/Guard.cs", "Web/Warden.cs"]) expect(into(file), file).toEqual(both);
      expect(linksInto(scan, "App/Clerk.cs", /Ticket\.cs/)).toEqual(["ticket.Print -> Ticket.Print"]);
    } finally {
      await scan.done();
    }
  });
});

describe("a class of a package the file does not import is no project class (Java)", () => {
  it("links no project member behind a wildcard import of a library package", async () => {
    const service = (name: string, imported: string): string => `package com.example.desk;
import ${imported}.*;
class ${name} {
  private final Club club;
  ${name}(Club club) { this.club = club; }
  String field() { return club.getName(); }
}
`;
    const scan = await scanFiles({
      "src/com/example/league/Club.java": CLUB,
      "src/com/example/desk/Referee.java": service("Referee", "org.thirdparty"),
      "src/com/example/desk/Scout.java": service("Scout", "com.example.league"),
    });
    try {
      expect(linksInto(scan, "src/com/example/desk/Referee.java", /Club\.java/)).toEqual([]);
      expect(linksInto(scan, "src/com/example/desk/Scout.java", /Club\.java/)).toEqual(["club.getName -> Club.getName"]);
    } finally {
      await scan.done();
    }
  });
});

describe("a type is read in the file that writes it", () => {
  it("types an inherited field by its base's imports, whatever the subclass imports or leaves out (Java)", async () => {
    const scan = await scanFiles({
      "src/com/example/league/Club.java": CLUB,
      "src/com/example/base/DeskBase.java": `package com.example.base;
import com.example.league.Club;
public class DeskBase { protected Club club; }
`,
      "src/com/example/base/StandBase.java": `package com.example.base;
import org.thirdparty.Club;
public class StandBase { protected Club side; }
`,
      "src/com/example/desk/Referee.java": `package com.example.desk;
import com.example.base.DeskBase;
class Referee extends DeskBase { String name() { return club.getName(); } }
`,
      "src/com/example/desk/Scout.java": `package com.example.desk;
import com.example.base.DeskBase;
import org.thirdparty.Club;
class Scout extends DeskBase { String name() { return club.getName(); } }
`,
      "src/com/example/desk/Usher.java": `package com.example.desk;
import com.example.base.StandBase;
import com.example.league.Club;
class Usher extends StandBase { String name() { return side.getName(); } }
`,
    });
    try {
      const into = (file: string) => linksInto(scan, `src/com/example/desk/${file}.java`, /Club\.java/);
      expect(into("Referee")).toEqual(["club.getName -> Club.getName"]);
      expect(into("Scout")).toEqual(["club.getName -> Club.getName"]);
      expect(into("Usher")).toEqual([]);
    } finally {
      await scan.done();
    }
  });

  it("types a base's field by the class the controller hands it, as the controller's file names it (C#)", async () => {
    const scan = await scanFiles({
      "App.csproj": '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>',
      "Store/IStore.cs": "namespace League.Store;\npublic interface IStore<T> { T All(); }\npublic class Store<T> : IStore<T> { public T All() { return default; } }\n",
      "Clubs/IClubStore.cs": "namespace League.Clubs;\nusing League.Store;\npublic interface IClubStore : IStore<Club> { }\npublic class ClubStore : Store<Club>, IClubStore { }\npublic class Club { }\n",
      "Api/ResourceControllerBase.cs": `using Microsoft.AspNetCore.Mvc;
using League.Store;
namespace League.Api;
public abstract class ResourceControllerBase<T> : ControllerBase {
  private readonly IStore<T> _store;
  protected ResourceControllerBase(IStore<T> store) { _store = store; }
  [HttpGet]
  public T GetAll() { return _store.All(); }
}
`,
      "Api/ClubController.cs": `using Microsoft.AspNetCore.Mvc;
using League.Clubs;
namespace League.Api;
[Route("api/clubs")]
public class ClubController : ResourceControllerBase<Club> {
  public ClubController(IClubStore clubStore) : base(clubStore) { }
}
`,
    });
    try {
      const links = scan.summary.symbolLinks.filter((l) => l.strategy === "route-override" && l.callName === "_store.All").map((l) => l.targetSymbol);
      expect(links).toEqual(["Store.All"]);
    } finally {
      await scan.done();
    }
  });

  it("reads an import from the root package as the absolute path, in every language", async () => {
    const scan = await scanFiles({
      "src/league/Club.java": "package com.example.league;\npublic class Club { public Club copy() { return this; } }\n",
      "src/league/Kit.kt": "package com.example.league\nclass Kit { fun copy(): Kit = this }\n",
      "src/desk/Referee.java": "package com.example.desk;\nimport _root_.com.example.league.Club;\nclass Referee { Club take(Club club) { return club.copy(); } }\n",
      "src/desk/Usher.kt": "package com.example.desk\nimport _root_.com.example.league.Kit\nclass Usher { fun take(kit: Kit) = kit.copy() }\n",
      "src/desk/Linesman.java": "package com.example.desk;\nimport _root_.org.thirdparty.Club;\nclass Linesman { Club take(Club club) { return club.copy(); } }\n",
    });
    try {
      expect(linksInto(scan, "src/desk/Referee.java", /Club\.java/)).toEqual(["club.copy -> Club.copy"]);
      expect(linksInto(scan, "src/desk/Usher.kt", /Kit\.kt/)).toEqual(["kit.copy -> Kit.copy"]);
      expect(linksInto(scan, "src/desk/Linesman.java", /Club\.java/)).toEqual([]);
    } finally {
      await scan.done();
    }
  });

  it("keeps a property constructed through its package, which needs no import (Kotlin)", async () => {
    const scan = await scanFiles({
      "src/league/Club.kt": "package com.example.league\nclass Club { fun kickoff(): Int = 1 }\n",
      "src/desk/Referee.kt": "package com.example.desk\nclass Referee {\n  private val club = com.example.league.Club().apply { kickoff() }\n  fun start() = club.kickoff()\n}\n",
      "src/desk/Usher.kt": "package com.example.desk\nclass Usher {\n  private val club = org.thirdparty.kit.Club()\n  fun start() = club.kickoff()\n}\n",
    });
    try {
      expect(linksInto(scan, "src/desk/Referee.kt", /Club\.kt/)).toEqual(["club.kickoff -> Club.kickoff"]);
      expect(linksInto(scan, "src/desk/Usher.kt", /Club\.kt/)).toEqual([]);
    } finally {
      await scan.done();
    }
  });
});
