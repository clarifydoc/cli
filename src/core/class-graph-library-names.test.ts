import { describe, it, expect } from "vitest";
import type { TypeReference } from "../types/analysis.js";
import { writtenNames } from "./library-type-names.js";
import { scanFiles } from "./scan-testkit.js";

/**
 * The class graph and a file's type usages read `typeReferences` by the type's name. A name the file takes from a library
 * is that library's class there too, as the symbol linker decides it (real-repo FP shape: a library's `Club` typed in a
 * constructor beside the project's own `Club`): the class's edge goes to an external node, and the project class counts no use.
 */

/** Per class, the declarations its edges lead to (`file::Club`, `::Club` for a class outside the project), and the files each project type counts uses from. */
async function classEdges(files: Record<string, string>): Promise<{ edges: Record<string, string[]>; uses: Record<string, string[]> }> {
  const scan = await scanFiles(files);
  try {
    const short = (id: string): string => id.replace(/^file::(.*)::$/, "$1").replace(/^.*\//, "");
    const edges: Record<string, string[]> = {};
    for (const e of scan.summary.classGraph?.edges ?? []) (edges[short(e.source).replace(/^.*::/, "")] ??= []).push(short(e.target));
    for (const targets of Object.values(edges)) targets.sort();
    const uses: Record<string, string[]> = {};
    for (const info of scan.summary.blastRadius ?? []) for (const t of info.typeUsages ?? []) uses[`${short(info.filePath)}::${t.typeName}`] = t.usagesByFile.map((u) => short(u.filePath)).sort();
    return { edges, uses };
  } finally {
    await scan.done();
  }
}

// Several scans a test: more than the default five seconds on a loaded machine.
describe("a class typed by a library's class has no class-graph edge to a project namesake", { timeout: 30_000 }, () => {
  it("TypeScript: a package's class, interface and base; not a relative import, an alias, a workspace package or an unknown one", async () => {
    const { edges, uses } = await classEdges({
      "package.json": JSON.stringify({ name: "league", workspaces: ["packages/*"], dependencies: { "@stadium/clubs": "1.0.0", "@league/kit": "*" } }),
      "src/model/club.ts": "export class Club { kickoff() { return 1; } }\nexport interface Badge { id: string }\n",
      "src/app/referee.ts": "import { Club, Badge } from '@stadium/clubs';\nexport class Referee {\n  badge: Badge;\n  constructor(private c: Club) {}\n}\n",
      "src/app/reserve.ts": "import { Club } from '@stadium/clubs';\nexport class Reserve extends Club { }\n",
      "src/app/linesman.ts": "import * as clubs from '@stadium/clubs';\nexport class Linesman { constructor(private c: clubs.Club) {} }\n",
      "src/app/scout.ts": "import { Club, Badge } from '../model/club';\nexport class Scout { b: Badge; constructor(private c: Club) {} }\n",
      "src/app/usher.ts": "import * as model from '../model/club';\nimport { Club } from '@stadium/clubs';\nexport class Usher { constructor(private side: model.Club, private all: Map<string, Club>) {} }\n",
      "src/app/mystery.ts": "import { Club } from 'mystery';\nexport class Mystery { constructor(private c: Club) {} }\n",
      "packages/kit/package.json": JSON.stringify({ name: "@league/kit", main: "src/index.ts" }),
      "packages/kit/src/index.ts": "export class Shirt { wash() { return 1; } }\n",
      "src/app/steward.ts": "import { Shirt } from '@league/kit';\nexport class Steward { constructor(private shirt: Shirt) {} }\n",
    });
    expect(edges).toEqual({
      Referee: ["::Badge", "::Club"],
      Reserve: ["::Club"],
      Linesman: ["::Club"],
      Scout: ["club.ts::Badge", "club.ts::Club"],
      Usher: ["::Club", "club.ts::Club"],
      Mystery: ["club.ts::Club"],
      Steward: ["index.ts::Shirt"],
    });
    expect(uses["club.ts::Club"]).toEqual(["mystery.ts", "scout.ts", "usher.ts"]);
    expect(uses["club.ts::Badge"]).toEqual(["scout.ts"]);
  });

  it("two project namesakes: neither is meant", async () => {
    const { edges, uses } = await classEdges({
      "package.json": JSON.stringify({ name: "league", dependencies: { "@stadium/clubs": "1.0.0" } }),
      "src/men/club.ts": "export class Club { a() { return 1; } }\n",
      "src/women/club.ts": "export class Club { b() { return 1; } }\n",
      "src/app/referee.ts": "import { Club } from '@stadium/clubs';\nexport class Referee { constructor(private c: Club) {} }\n",
    });
    expect(edges).toEqual({ Referee: ["::Club"] });
    expect(uses).toEqual({});
  });

  it("Python: a listed requirement, not a project module or a package kept in the repository", async () => {
    const cls = (from: string, name: string, type: string): string => `from ${from} import ${type}\n\nclass ${name}:\n    def __init__(self, club: ${type}):\n        self.club = club\n`;
    const { edges } = await classEdges({
      "requirements.txt": "stadium==1.0\nturf-lib>=1\n",
      "model/__init__.py": "",
      "model/club.py": "class Club:\n    def kickoff(self):\n        return 1\n",
      "copies/turf/turf_lib/grass.py": "class Grass:\n    def cut(self):\n        return 3\n",
      "app/referee.py": cls("stadium.clubs", "Referee", "Club"),
      "app/scout.py": cls("model.club", "Scout", "Club"),
      "app/warden.py": cls("turf_lib.grass", "Warden", "Grass"),
      "app/linesman.py": "import stadium\n\nclass Linesman:\n    def __init__(self, club: stadium.Club):\n        self.club = club\n",
    });
    expect(edges).toEqual({ Referee: ["::Club"], Scout: ["club.py::Club"], Warden: ["grass.py::Grass"], Linesman: ["::Club"] });
  });

  it("Java: an import or an unseen package, not the class's own package, a wildcard over it or its full path", async () => {
    const { edges } = await classEdges({
      "src/com/example/league/Club.java": "package com.example.league;\npublic class Club { public String getName() { return \"\"; } }\n",
      "src/com/example/league/Referee.java": "package com.example.league;\nimport org.thirdparty.Club;\nclass Referee { Club own; }\n",
      "src/com/example/league/Linesman.java": "package com.example.league;\nclass Linesman { Club own; }\n",
      "src/com/example/desk/Wild.java": "package com.example.desk;\nimport org.thirdparty.*;\nclass Wild { Club own; }\n",
      "src/com/example/desk/Scout.java": "package com.example.desk;\nimport com.example.league.*;\nclass Scout { Club own; }\n",
      "src/com/example/desk/Porter.java": "package com.example.desk;\nimport org.thirdparty.Club;\nclass Porter { com.example.league.Club ours; Club theirs; }\n",
    });
    expect(edges).toEqual({ Referee: ["::Club"], Linesman: ["Club.java::Club"], Wild: ["::Club"], Scout: ["Club.java::Club"], Porter: ["::Club", "Club.java::Club"] });
  });

  it("Java: a project living under a well-known package prefix keeps the edges its own imports name", async () => {
    const { edges } = await classEdges({
      "src/org/apache/league/model/Club.java": "package org.apache.league.model;\npublic class Club { }\n",
      "src/org/apache/league/spare/Club.java": "package org.apache.league.spare;\npublic class Club { }\n",
      "src/org/apache/league/desk/Scout.java": "package org.apache.league.desk;\nimport org.apache.league.model.Club;\nclass Scout { Club own; }\n",
      "src/org/apache/league/model/Kit.java": "package org.apache.league.model;\npublic class Kit { }\n",
      "src/org/apache/league/desk/Porter.java": "package org.apache.league.desk;\nimport org.apache.league.model.Kit;\nclass Porter { Kit kit; }\n",
      "src/org/apache/league/attic/Attic.java": "package org.apache.league.attic;\nclass Shirt { }\n",
      "src/org/apache/league/model/Shirt.java": "package org.apache.league.model;\npublic class Shirt { }\n",
      "src/org/apache/league/desk/Kitman.java": "package org.apache.league.desk;\nimport org.apache.league.model.Shirt;\nclass Kitman { Shirt shirt; }\n",
    });
    expect(edges).toEqual({ Scout: ["Club.java::Club"], Porter: ["Kit.java::Kit"], Kitman: ["Shirt.java::Shirt"] });
  });

  it("C#: a namespace out of scope or an alias of a library's type, not one the file is in or opens", async () => {
    const cls = (name: string, head: string, namespace: string, type = "Club"): string => `${head}\nnamespace ${namespace};\npublic class ${name} { private readonly ${type} club; }\n`;
    const { edges } = await classEdges({
      "App/App.csproj": "<Project Sdk=\"Microsoft.NET.Sdk\"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>",
      "App/Model/Club.cs": "namespace League.Model;\npublic class Club { public int Kickoff() { return 1; } }\n",
      "App/Referee.cs": cls("Referee", "using Stadium.Clubs;", "League.Desk"),
      "App/Reserve.cs": "using Stadium.Clubs;\nnamespace League.Desk;\npublic class Reserve : Club { }\n",
      "App/Aliased.cs": cls("Aliased", "using League.Model;\nusing Club = Stadium.Club;", "League.Desk"),
      "App/Scout.cs": cls("Scout", "using League.Model;", "League.Desk"),
      "App/Steward.cs": cls("Steward", "using Stadium.Clubs;", "League.Model.Desk"),
      "App/Enclosed.cs": cls("Enclosed", "using Club = Stadium.Club;", "League.Model.Desk"),
      "App/Keeper.cs": cls("Keeper", "using Club = League.Model.Club;", "League.Desk"),
      "App/Relative.cs": "namespace League { using Club = Model.Club; public class Relative { private readonly Club club; } }\n",
      "App/Either.cs": cls("Either", "using League.Model;\n#if NET\nusing Club = Stadium.Club;\n#else\nusing Club = League.Model.Club;\n#endif", "League.Desk"),
      "App/Usher.cs": cls("Usher", "using Stadium.Clubs;", "League.Desk", "League.Model.Club"),
    });
    const own = ["Club.cs::Club"];
    expect(edges).toEqual({ Referee: ["::Club"], Reserve: ["::Club"], Aliased: ["::Club"], Scout: own, Steward: own, Enclosed: own, Keeper: own, Relative: own, Either: own, Usher: own });
  });

  it("PHP: another namespace's class, not one named by its full path beside that import", async () => {
    const { edges } = await classEdges({
      "composer.json": JSON.stringify({ name: "league/app", autoload: { "psr-4": { "League\\": "src/" } } }),
      "src/Model/Club.php": "<?php\nnamespace League\\Model;\nclass Club { public function kickoff() { return 1; } }\n",
      "src/App/Referee.php": "<?php\nnamespace League\\App;\nuse Stadium\\Club;\nclass Referee { public function __construct(private Club $club) {} }\n",
      "src/App/Scout.php": "<?php\nnamespace League\\App;\nuse League\\Model\\Club;\nclass Scout { public function __construct(private Club $club) {} }\n",
      "src/App/Porter.php": "<?php\nnamespace League\\App;\nuse Stadium\\Club;\nclass Porter { private \\League\\Model\\Club $ours; }\n",
      "src/App/Desk.php": "<?php\nnamespace League\\App;\nuse Stadium\\Club;\nclass Desk { public function sign(\\League\\Model\\Club $ours) { return 1; } }\n",
      "src/App/Reserve.php": "<?php\nnamespace League\\App;\nuse Stadium\\Club;\nclass Reserve extends \\League\\Model\\Club { }\n",
    });
    const own = ["Club.php::Club"];
    expect(edges).toEqual({ Referee: ["::Club"], Scout: own, Porter: own, Desk: own, Reserve: own });
  });

  it("Go: a type written through a library's package, not through the module's own", async () => {
    const { edges, uses } = await classEdges({
      "go.mod": "module example.com/league\n\ngo 1.22\n\nrequire github.com/stadium/clubs v1.0.0\n",
      "model/club.go": "package model\n\ntype Club struct{ Name string }\n\ntype Context struct{ Name string }\n",
      "app/referee.go": "package app\n\nimport (\n\t\"context\"\n\n\t\"github.com/stadium/clubs\"\n)\n\ntype Referee struct {\n\tclub *clubs.Club\n\tctx  context.Context\n}\n",
      "app/scout.go": "package app\n\nimport \"example.com/league/model\"\n\ntype Scout struct {\n\tclub *model.Club\n}\n",
    });
    expect(edges).toEqual({ Referee: ["::Club", "::Context"], Scout: ["club.go::Club"] });
    expect(uses).toEqual({ "club.go::Club": ["scout.go"] });
  });

  it("a schema or another language's type the name may be generated from stays, whatever class of the source's language is ruled out", async () => {
    const proto = "syntax = \"proto3\";\npackage league.v1;\noption java_package = \"com.example.league.proto\";\noption csharp_namespace = \"League.Proto\";\nmessage Club { string name = 1; }\n";
    const java = await classEdges({
      "api/club.proto": proto,
      "src/com/example/league/model/Club.java": "package com.example.league.model;\npublic class Club { }\n",
      "src/com/example/league/desk/Referee.java": "package com.example.league.desk;\nimport com.example.league.proto.Club;\nclass Referee { Club club; }\n",
    });
    expect(java.edges.Referee).toEqual(["club.proto::Club"]);
    const csharp = await classEdges({
      "App/App.csproj": "<Project Sdk=\"Microsoft.NET.Sdk\"/>",
      "App/Api/club.proto": proto,
      "App/Model/Club.cs": "namespace League.Model;\npublic class Club { public int Kickoff() { return 1; } }\n",
      "App/Referee.cs": "using League.Proto;\nnamespace League.Desk;\npublic class Referee { private readonly Club club; }\n",
    });
    expect(csharp.edges.Referee).toEqual(["club.proto::Club"]);
    const bindings = await classEdges({
      "Cargo.toml": "[package]\nname = \"league_core\"\nversion = \"0.1.0\"\n",
      "src/lib.rs": "#[derive(uniffi::Record)]\npub struct Club { pub name: String }\n",
      "app/src/main/kotlin/desk/Referee.kt": "package league.desk\nimport uniffi.league_core.Club\nclass Referee(val club: Club)\n",
    });
    expect(bindings.edges.Referee).toEqual(["lib.rs::Club"]);
  });

  it("under a declared dependency's import another language's type is a namesake, a schema only beside a class of the source's language", async () => {
    const files = {
      "go.mod": "module example.com/league\n\ngo 1.22\n\nrequire github.com/stadium/clubs v1.0.0\n",
      "api/openapi.json": JSON.stringify({ openapi: "3.0.0", info: { title: "League", version: "1" }, paths: {}, components: { schemas: { Club: { type: "object", properties: { name: { type: "string" } } } } } }),
      "web/club.ts": "export class Club { kickoff() { return 1; } }\n",
      "app/referee.go": "package app\n\nimport \"github.com/stadium/clubs\"\n\ntype Referee struct {\n\tclub *clubs.Club\n}\n",
    };
    const lone = await classEdges(files);
    expect(lone.edges.Referee).toHaveLength(1);
    expect(lone.edges.Referee![0]).toMatch(/openapi/);
    const beside = await classEdges({ ...files, "model/club.go": "package model\n\ntype Club struct{ Name string }\n" });
    expect(beside.edges.Referee).toEqual(["::Club"]);
    expect(beside.uses).toEqual({});
    // A dependency named after a package of the repository may be a client generated from it.
    const client = (name: string) => classEdges({
      "server/Cargo.toml": "[package]\nname = \"league_server\"\nversion = \"0.1.0\"\n",
      "server/src/lib.rs": "pub struct Club {\n    pub name: String,\n}\n",
      "web/package.json": JSON.stringify({ name: "ui", dependencies: { [name]: "1.0.0" } }),
      "web/src/desk.ts": `import { Club } from '${name}';\nexport class Desk { constructor(private club: Club) {} }\n`,
    });
    expect((await client("league-js-client")).edges).toEqual({ Desk: ["lib.rs::Club"] });
    expect((await client("stadium-kit")).edges).toEqual({ Desk: ["::Club"] });
    const generated = await classEdges({
      "pyproject.toml": "[project]\nname = \"league\"\nversion = \"0.1.0\"\ndependencies = [\"league-gen\"]\n",
      "api/club.proto": "syntax = \"proto3\";\npackage league.v1;\nmessage Club { string name = 1; }\n",
      "model/club.py": "class Club:\n    def kickoff(self):\n        return 1\n",
      "app/referee.py": "from league_gen.v1.club_pb2 import Club\n\nclass Referee:\n    def __init__(self, club: Club):\n        self.club = club\n",
    });
    expect(generated.edges.Referee).toEqual(["club.proto::Club"]);
  });

  it("a known package's name is no namesake the linker does not judge: another language's type, a schema, a nested class", async () => {
    const schema = JSON.stringify({ openapi: "3.0.0", info: { title: "League", version: "1" }, paths: {}, components: { schemas: { State: { type: "object", properties: { name: { type: "string" } } } } } });
    const php = await classEdges({
      "js/cache.ts": "export class Cache { get() { return 1; } }\n",
      "app/Desk.php": "<?php\nnamespace League\\App;\nuse Illuminate\\Support\\Facades\\Cache;\nclass Desk { public function sign(Cache $cache) { return 1; } }\n",
    });
    expect(php.edges).toEqual({ Desk: ["::Cache"] });
    const java = await classEdges({
      "api/openapi.json": schema,
      "src/com/example/Desk.java": "package com.example;\nimport org.apache.kafka.common.State;\nclass Desk { State state; }\n",
      "src/com/example/Resolver.java": "package com.example;\nclass Resolver { static class MatchResult { int hits; } MatchResult last; }\n",
      "src/com/example/Porter.java": "package com.example;\nimport java.util.regex.MatchResult;\nclass Porter { MatchResult result; }\n",
    });
    expect(java.edges).toMatchObject({ Desk: ["::State"], Resolver: ["Resolver.java::MatchResult"], Porter: ["::MatchResult"] });
    // The file declares the class itself: an import of the name still wins over it.
    const kotlin = await classEdges({ "src/tree.kt": "package com.example\nimport com.fasterxml.jackson.core.Tree\nclass Tree\nclass Desk(val tree: Tree)\n" });
    expect(kotlin.edges).toEqual({ Desk: ["::Tree"] });
  });

  it("Elm: a project module spelled like another language's library is the project's", async () => {
    const { edges } = await classEdges({
      "elm.json": JSON.stringify({ type: "application", "source-directories": ["src"], "elm-version": "0.19.1", dependencies: { direct: {}, indirect: {} }, "test-dependencies": { direct: {}, indirect: {} } }),
      "src/Messages/Desk.elm": "module Messages.Desk exposing (Club)\n\n\ntype Club\n    = Home\n    | Away\n",
      "src/Desk.elm": "module Desk exposing (Referee, side)\n\nimport Messages.Desk exposing (Club)\n\n\ntype Referee\n    = Referee Club\n\n\nside : Club -> Int\nside club =\n    1\n",
    });
    expect(Object.values(edges).flat()).toContain("Desk.elm::Club");
  });

  it("Java: an import of a class more files declare than the index keeps", async () => {
    const files: Record<string, string> = {};
    for (let i = 10; i < 44; i++) files[`src/com/example/m${i}/Club.java`] = `package com.example.m${i};\npublic class Club { }\n`;
    const { edges } = await classEdges({ ...files, "src/com/example/desk/Reserve.java": "package com.example.desk;\nimport com.example.m43.Club;\nclass Reserve extends Club { }\n" });
    expect(edges).toEqual({ Reserve: ["Club.java::Club"] });
  });

  it("Scala: an import through a name another import binds, a chained package clause and a package object leave the class in sight", async () => {
    const { edges } = await classEdges({
      "src/model/Club.scala": "package league.model\nclass Club { }\n",
      "src/service/Fixtures.scala": "package league.service\ntrait Fixtures { }\nobject Fixtures {\n  case class Kickoff(at: String)\n}\n",
      "src/data/package.scala": "package league\npackage object data {\n  case class Badge(id: String)\n}\n",
      "src/desk/Referee.scala": "package league.desk\nimport league.service.Fixtures\nimport Fixtures.Kickoff\nclass Referee(kickoff: Kickoff)\n",
      "src/desk/Scout.scala": "package league.desk\nimport league.{model => m}\nimport m.Club\nclass Scout(club: Club)\n",
      "src/desk/Steward.scala": "package league.desk\nimport league.model\nimport model._\nclass Steward(club: Club)\n",
      "src/model/Usher.scala": "package league.model\npackage sub\nclass Usher(club: Club)\n",
      "src/data/Porter.scala": "package league.data\nclass Porter(badge: Badge)\n",
      "src/desk/Warden.scala": "package league.desk\nimport org.thirdparty.Club\nclass Warden(club: Club)\n",
    });
    const own = ["Club.scala::Club"];
    expect(edges).toMatchObject({ Referee: ["Fixtures.scala::Kickoff"], Scout: own, Steward: own, Usher: own, Porter: ["package.scala::Badge"], Warden: ["::Club"] });
  });

  it("Rust: a file with an `impl` for a library's type declares none", async () => {
    const { edges, uses } = await classEdges({
      "Cargo.toml": "[package]\nname = \"app\"\nversion = \"0.1.0\"\n[dependencies]\nstadium = \"1\"\n",
      "src/main.rs": "mod scoring;\nmod referee;\nfn main() {}\n",
      "src/scoring.rs": "pub trait Scored { fn score(&self) -> u32; }\nimpl Scored for stadium::Club {\n    fn score(&self) -> u32 { 3 }\n}\n",
      "src/referee.rs": "use stadium::{Club, Pitch};\npub struct Referee { club: Club }\n",
    });
    expect(edges.Referee).toEqual(["::Club"]);
    expect(uses["scoring.rs::Club"]).toBeUndefined();
  });

  it("Kotlin, Scala, Groovy, Rust and Dart: an import of a library's class", async () => {
    const jvm = (ext: string, sep: string, body: (name: string) => string): Record<string, string> => ({
      [`src/model/Club.${ext}`]: `package league.model${sep}\nclass Club {\n}\n`,
      [`src/desk/Referee.${ext}`]: `package league.desk${sep}\nimport org.thirdparty.Club${sep}\n${body("Referee")}`,
      [`src/desk/Scout.${ext}`]: `package league.desk${sep}\nimport league.model.Club${sep}\n${body("Scout")}`,
    });
    for (const [ext, files] of [
      ["kt", jvm("kt", "", (n) => `class ${n}(val club: Club)\n`)],
      ["scala", jvm("scala", "", (n) => `class ${n}(club: Club) { def f(c: Club): Club = c }\n`)],
      ["groovy", jvm("groovy", "", (n) => `class ${n} {\n  void run(Club c) { }\n}\n`)],
    ] as const) {
      const { edges } = await classEdges(files);
      expect(edges, ext).toEqual({ Referee: ["::Club"], Scout: [`Club.${ext}::Club`] });
    }
    const rust = await classEdges({
      "Cargo.toml": "[package]\nname = \"app\"\nversion = \"0.1.0\"\n[dependencies]\nstadium = \"1\"\n",
      "src/main.rs": "mod club;\nmod referee;\nmod scout;\nfn main() {}\n",
      "src/club.rs": "pub struct Club {}\n",
      "src/referee.rs": "use stadium::Club;\npub struct Referee { club: Club }\n",
      "src/scout.rs": "use crate::club::Club;\npub struct Scout { club: Club }\n",
    });
    expect(rust.edges).toEqual({ Referee: ["::Club"], Scout: ["club.rs::Club"] });
    const dart = await classEdges({
      "pubspec.yaml": "name: league\ndependencies:\n  stadium: ^1.0.0\n",
      "lib/club.dart": "class Club {\n  void send() {}\n}\n",
      "lib/referee.dart": "import 'package:stadium/stadium.dart';\nclass Referee {\n  Club? club;\n}\n",
      "lib/scout.dart": "import 'club.dart';\nclass Scout {\n  Club? club;\n}\n",
    });
    expect(dart.edges).toEqual({ Referee: ["::Club"], Scout: ["club.dart::Club"] });
  });
});

describe("writtenNames", () => {
  const names = (rawType: string, typeName = "Club"): string[] => writtenNames({ rawType, typeName } as TypeReference);

  it("tells the bare name from one behind a qualifier, once per time it is written", () => {
    expect(names("Club")).toEqual(["Club"]);
    expect(names("")).toEqual(["Club"]);
    expect(names("Map<string, Club>")).toEqual(["Club"]);
    expect(names("*clubs.Club")).toEqual(["clubs.Club"]);
    expect(names("[]clubs.Club")).toEqual(["clubs.Club"]);
    expect(names("\\League\\Model\\Club")).toEqual(["\\League\\Model\\Club"]);
    expect(names("league::Club")).toEqual(["league::Club"]);
    expect(names("Map<clubs.Club, Club>")).toEqual(["clubs.Club", "Club"]);
  });

  it("reads no part of a longer name, no label and no rest marker as a qualifier or the type", () => {
    expect(names("ClubHouse<Club>")).toEqual(["Club"]);
    expect(names("(club:Club) => MyClub")).toEqual(["Club"]);
    expect(names("...Club[]")).toEqual(["Club"]);
    expect(names("Fixture")).toEqual(["Club"]);
  });
});
