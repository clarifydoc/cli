import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";

/**
 * A class that only its name points at (real-repo FPs): production code never means the stub a test file declares, and of
 * two files declaring the class as near as each other the one named after it is meant, not a stray copy beside it.
 */
let root: string;
let runs = 0;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "cl-test-stubs-"));
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

/** `file call -> file#symbol` of every link between two files but a route's or a reference's, its strategy where that is not `class-name`. */
async function links(files: Record<string, string>): Promise<string[]> {
  const dir = join(root, String(runs++));
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, "src", path)), { recursive: true });
    await writeFile(join(dir, "src", path), text);
  }
  await analyze({ projectRoot: join(dir, "src"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
  const summary = await loadReportSummary(join(dir, "out"));
  return (summary.symbolLinks ?? [])
    .filter((l) => l.sourceFile !== l.targetFile && l.strategy !== "reference" && !l.sourceSymbol.startsWith("route:"))
    .map((l) => `${l.sourceFile} ${l.callName} -> ${l.targetFile}#${l.targetSymbol}${l.strategy === "class-name" ? "" : ` ${l.strategy}`}`)
    .sort();
}

describe("a test's stub is no production caller's class by its name", () => {
  it("leaves a table a spec builds and a library function it replaces (Lua)", async () => {
    expect(
      await links({
        "app/kickoff.lua": `local Pitch = require("ui/surface").pitch\nlocal function start()\n  Pitch.width()\n  os.time()\n  Coach.shout()\nend\nstart()\n`,
        "app/coach.lua": `Coach = {}\nfunction Coach.shout()\n  return 1\nend\nreturn Coach\n`,
        "spec/clock_spec.lua": `local Pitch = {}\nfunction Pitch.width()\n  return 1\nend\nos.time = function()\n  return 0\nend\n`,
        "spec/mock_whistle.lua": `local whistle = {}\nfunction whistle.blow()\n  return 1\nend\nreturn whistle\n`,
        "tools/bench.lua": `local whistle = require("spec.mock_whistle")\nlocal function go()\n  whistle.blow()\nend\ngo()\n`,
        "spec/unit/whistle_spec.lua": `local function run()\n  whistle.blow()\nend\nrun()\n`,
      }),
    ).toEqual([
      "app/kickoff.lua Coach.shout -> app/coach.lua#Coach.shout",
      // Another test, and a script that requires the file.
      "spec/unit/whistle_spec.lua whistle.blow -> spec/mock_whistle.lua#whistle.blow",
      "tools/bench.lua whistle.blow -> spec/mock_whistle.lua#whistle.blow",
    ]);
  });

  it("keeps a class whose own name says test (PHP)", async () => {
    expect(
      await links({
        "lib/models/LabTest.php": `<?php\nclass LabTest { public static function run() {} }\n`,
        "lib/web/Lab.php": `<?php\nclass Lab {\n  function show() { LabTest::run(); Board::pin(); }\n}\n`,
        "lib/models/ClockTest.php": `<?php\nclass Board { public static function pin() {} }\nclass ClockTest { }\n`,
      }),
    ).toEqual(["lib/web/Lab.php LabTest.run -> lib/models/LabTest.php#LabTest.run"]);
  });

  it("keeps a class the caller loads by its name, and one of the namespace the call is written in (Ruby)", async () => {
    expect(
      await links({
        "lib/lab_test.rb": `class LabTest\n  def self.run(name)\n    name\n  end\nend\n`,
        "lib/coach.rb": `class Coach\n  def self.train(x)\n    x\n  end\nend\n`,
        "spec/coach_spec.rb": `class Coach\n  def self.train(x)\n    x\n  end\nend\n`,
        "spec/support/board_helper.rb": `module Board\n  def self.publish(x)\n    x\n  end\nend\n`,
        "spec/support/kits.rb": `module League\n  class Kit\n    def self.wash\n    end\n  end\nend\n`,
        "lib/lab.rb": `class Lab\n  def show\n    LabTest.run("x")\n    Board.publish("z")\n    Coach.train(1)\n    Kit.wash\n  end\nend\n`,
        "lib/league/kickoff.rb": `module League\n  class Kickoff\n    def go\n      Kit.wash\n    end\n  end\nend\n`,
      }),
    ).toEqual([
      "lib/lab.rb Coach.train -> lib/coach.rb#Coach.train",
      "lib/lab.rb LabTest.run -> lib/lab_test.rb#LabTest.run",
      "lib/league/kickoff.rb Kit.wash -> spec/support/kits.rb#League.Kit.wash",
    ]);
  });

  it("keeps a module of the project's own namespace compiled from a test folder (Elixir)", async () => {
    expect(
      await links({
        "mix.exs": `defmodule League.MixProject do\n  use Mix.Project\n  def project do\n    [app: :league, version: "0.1.0"]\n  end\nend\n`,
        "lib/league/clubs.ex": `defmodule League.Clubs do\n  def list do\n    []\n  end\nend\n`,
        "test/support/kits.ex": `defmodule League.Kits do\n  def seed(n) do\n    n\n  end\nend\n`,
        "test/support/badge.ex": `defmodule Badge do\n  def pin(n) do\n    n\n  end\nend\n`,
        "priv/seeds.exs": `League.Kits.seed(4)\nBadge.pin(2)\n`,
      }),
    ).toEqual(["priv/seeds.exs Kits.seed -> test/support/kits.ex#League.Kits.seed"]);
  });

  it("keeps what an import, the caller's own directory or package names (Java)", async () => {
    expect(
      await links({
        "src/com/example/flags/PennantTest.java": `package com.example.flags;\npublic class PennantTest { }\nclass Flag {\n  static void wave() {}\n}\n`,
        "src/com/example/other/KitTest.java": `package com.example.other;\npublic class KitTest { }\nclass Kit {\n  static void wash() {}\n}\n`,
        "src/com/example/league/PitchTest.java": `package com.example.league;\npublic class PitchTest { }\nclass Whistle {\n  static void blow() {}\n}\n`,
        "src/com/example/league/Suite.java": `package com.example.league;\nimport com.example.flags.*;\npublic class Suite {\n  void go() {\n    Whistle.blow();\n    Flag.wave();\n    Kit.wash();\n  }\n}\n`,
      }),
    ).toEqual([
      "src/com/example/league/Suite.java Flag.wave -> src/com/example/flags/PennantTest.java#Flag.wave",
      "src/com/example/league/Suite.java Whistle.blow -> src/com/example/league/PitchTest.java#Whistle.blow",
    ]);
  });

  it("keeps a type of the caller's own or an enclosing namespace (C#)", async () => {
    expect(
      await links({
        "App/App.csproj": `<Project Sdk="Microsoft.NET.Sdk"></Project>\n`,
        "App/Clubs/Match.cs": `namespace App.Clubs;\npublic class Match { public int Go() { return Kit.Wash() + Flag.Wave(); } }\n`,
        "App/Tests/KitTests.cs": `namespace App;\npublic class Kit { public static int Wash() => 1; }\npublic class KitTests { }\n`,
        "App/Tests/PennantTests.cs": `namespace App.Away;\npublic class Flag { public static int Wave() => 1; }\npublic class PennantTests { }\n`,
      }),
    ).toEqual(["App/Clubs/Match.cs Kit.Wash -> App/Tests/KitTests.cs#Kit.Wash"]);
  });

  it("keeps a class written with its full namespace, not a stub of a global one (PHP)", async () => {
    expect(
      await links({
        "src/Club.php": `<?php\nnamespace App;\nclass Club {\n  function go() {\n    \\Tests\\Kit::wash();\n    \\Redis::connect();\n  }\n}\n`,
        "tests/Kit.php": `<?php\nnamespace Tests;\nclass Kit { public static function wash() {} }\n`,
        "tests/Stubs/redis.php": `<?php\nclass Redis { public static function connect() {} }\n`,
      }),
    ).toEqual(["src/Club.php \\Tests\\Kit.wash -> tests/Kit.php#Kit.wash"]);
  });

  it("keeps the body beside a header the caller imports (Objective-C)", async () => {
    expect(
      await links({
        "App/Club.m": `#import "../Tests/Kit.h"\n@implementation Club\n- (void)go { [Kit wash]; [Flag wave]; }\n@end\n`,
        "Tests/Kit.h": `@interface Kit : NSObject\n+ (void)wash;\n@end\n`,
        "Tests/Kit.m": `#import "Kit.h"\n@implementation Kit\n+ (void)wash { }\n@end\n`,
        "Tests/Flag.m": `@implementation Flag\n+ (void)wave { }\n@end\n`,
      }),
    ).toEqual(["App/Club.m Kit.wash -> Tests/Kit.m#Kit.wash"]);
  });

  const kit = `class Kit\n  def self.wash(x)\n    x\n  end\nend\n`;
  const wash = `def go\n  Kit.wash(1)\nend\n`;

  it("keeps what a script requires by a relative path, itself or through a helper of the tests (Ruby)", async () => {
    const files = {
      "spec/support/kit.rb": kit,
      "spec/helper.rb": `require_relative "support/kit"\ndef pitch\n  1\nend\n`,
      "bench/direct.rb": `require_relative "../spec/support/kit"\n${wash}`,
      "bench/chained.rb": `require_relative "../spec/helper"\n${wash}`,
      "bench/from_root.rb": `require "./spec/support/kit"\n${wash}`,
      "bench/expanded.rb": `require File.expand_path("../../spec/support/kit", __FILE__)\n${wash}`,
      "bench/alone.rb": wash,
    };
    expect(await links(files)).toEqual(["chained", "direct", "expanded", "from_root"].map((name) => `bench/${name}.rb Kit.wash -> spec/support/kit.rb#Kit.wash`));
  });

  it("leaves the method a spec adds to a production class (Ruby)", async () => {
    expect(
      await links({
        "lib/kit.rb": kit,
        "spec/kit_extras.rb": `class Kit\n  def self.dry(x)\n    x\n  end\nend\n`,
        "lib/kickoff.rb": `class Kickoff\n  def go\n    Kit.wash(1)\n    Kit.dry(2)\n  end\nend\n`,
      }),
    ).toEqual(["lib/kickoff.rb Kit.wash -> lib/kit.rb#Kit.wash"]);
  });

  it("keeps the class of the package for a benchmark's source set, not for the main one (Java, Kotlin)", async () => {
    expect(
      await links({
        "src/test/java/com/example/Kit.java": `package com.example;\npublic class Kit { public static int wash(int n) { return n; } }\n`,
        "src/jmh/java/com/example/WashBench.java": `package com.example;\npublic class WashBench { public int go() { return Kit.wash(1); } }\n`,
        "src/main/java/com/example/Club.java": `package com.example;\npublic class Club { public int go() { return Kit.wash(1); } }\n`,
        "away/src/commonTest/kotlin/com/example/away/Flag.kt": `package com.example.away\nobject Flag { fun wave(n: Int): Int { return n } }\n`,
        "away/src/jvmBench/kotlin/com/example/away/WaveBench.kt": `package com.example.away\nclass WaveBench { fun go(): Int { return Flag.wave(1) } }\n`,
        "away/src/commonMain/kotlin/com/example/away/Pole.kt": `package com.example.away\nclass Pole { fun go(): Int { return Flag.wave(1) } }\n`,
      }),
    ).toEqual([
      "away/src/jvmBench/kotlin/com/example/away/WaveBench.kt Flag.wave -> away/src/commonTest/kotlin/com/example/away/Flag.kt#Flag.wave",
      "src/jmh/java/com/example/WashBench.java Kit.wash -> src/test/java/com/example/Kit.java#Kit.wash",
    ]);
  });

  it("keeps a class whose package a wildcard import names, whole or from an enclosing package (Scala)", async () => {
    const caller = (name: string, head: string): string => `${head}\nclass ${name} { def go(): Int = Kit.wash(1) }\n`;
    expect(
      await links({
        "src/test/scala/com/example/testkit/Kit.scala": `package com.example.testkit\nobject Kit { def wash(n: Int): Int = n }\n`,
        "bench/Whole.scala": caller("Whole", `package com.example.bench\nimport com.example.testkit._`),
        "bench/Relative.scala": caller("Relative", `package com.example\nimport testkit._`),
        "bench/Other.scala": caller("Other", `package com.example.bench\nimport com.example.clubs._`),
      }),
    ).toEqual(["bench/Relative.scala Kit.wash -> src/test/scala/com/example/testkit/Kit.scala#Kit.wash", "bench/Whole.scala Kit.wash -> src/test/scala/com/example/testkit/Kit.scala#Kit.wash"]);
  });

  it("keeps a class of the caller's own module or of one it imports (Swift)", async () => {
    const type = (name: string): string => `public struct ${name} {\n  public static func start(_ n: Int) -> Int { return n }\n}\n`;
    expect(
      await links({
        "Package.swift": `// swift-tools-version:5.5\nimport PackageDescription\nlet package = Package(name: "League", targets: [.target(name: "League"), .target(name: "TestKit", path: "Tests/TestKit"), .testTarget(name: "LeagueTests")])\n`,
        "Sources/League/Tests/PitchCheck.swift": type("PitchCheck"),
        "Tests/TestKit/Kit.swift": type("Kit"),
        "Tests/LeagueTests/Whistle.swift": type("Whistle"),
        "Sources/League/Home/Home.swift": `import TestKit\nstruct Home {\n  func go() {\n    PitchCheck.start(3)\n    Kit.start(1)\n    Whistle.start(2)\n  }\n}\n`,
      }),
    ).toEqual(["Sources/League/Home/Home.swift Kit.start -> Tests/TestKit/Kit.swift#Kit.start", "Sources/League/Home/Home.swift PitchCheck.start -> Sources/League/Tests/PitchCheck.swift#PitchCheck.start"]);
  });

  it("keeps a class of the caller's own project where no import can name it (VB)", async () => {
    const check = (name: string): string => `Public Class ${name}\n    Public Shared Function Start(n As Integer) As Integer\n        Return n\n    End Function\nEnd Class\n`;
    expect(
      await links({
        "App/App.vbproj": `<Project Sdk="Microsoft.NET.Sdk"></Project>\n`,
        "App/Tests/PitchCheck.vb": check("PitchCheck"),
        "App/Home.vb": `Public Class Home\n    Public Sub Go()\n        PitchCheck.Start(1)\n    End Sub\nEnd Class\n`,
      }),
    ).toEqual(["App/Home.vb PitchCheck.Start -> App/Tests/PitchCheck.vb#PitchCheck.Start"]);
  });

  it("keeps a class of the second namespace of a file, and one a project-wide import reaches (C#)", async () => {
    expect(
      await links({
        "App/App.csproj": `<Project Sdk="Microsoft.NET.Sdk"></Project>\n`,
        "App/Tests/Kit.cs": `namespace League.Other { public class Ball { } }\nnamespace League.Checks { public static class Kit { public static int Wash(int n) => n; } }\n`,
        "App/Home.cs": `using League.Checks;\nnamespace Web;\npublic class Home { public int Go() { return Kit.Wash(1); } }\n`,
        "App/Away.cs": `using League.Other;\nnamespace Web;\npublic class Away { public int Go() { return Kit.Wash(1) + Pole.Wave(2); } }\n`,
        "App/Usings.cs": `global using League.Signals;\n`,
        "App/Tests/Pole.cs": `namespace League.Signals;\npublic static class Pole { public static int Wave(int n) => n; }\n`,
      }),
    ).toEqual(["App/Away.cs Pole.Wave -> App/Tests/Pole.cs#Pole.Wave", "App/Home.cs Kit.Wash -> App/Tests/Kit.cs#Kit.Wash"]);
  });

  it("keeps a class of the caller's own namespace, and one named for the folder it sits in (PHP)", async () => {
    expect(
      await links({
        "tests/Kit.php": `<?php\nnamespace League\\Tests;\nclass Kit { public static function wash($n) { return $n; } }\n`,
        "benchmarks/WashBench.php": `<?php\nnamespace League\\Tests;\nclass WashBench { function go() { Kit::wash(1); } }\n`,
        "modules/tests/TestOrder.php": `<?php\nclass TestOrder { public static function find($x) { return $x; } }\n`,
        "modules/tests/Order.php": `<?php\nclass Order { public static function find($x) { return $x; } }\n`,
        "web/index.php": `<?php\nfunction go() { TestOrder::find(1); Order::find(2); }\n`,
      }),
    ).toEqual(["benchmarks/WashBench.php Kit.wash -> tests/Kit.php#Kit.wash", "web/index.php TestOrder.find -> modules/tests/TestOrder.php#TestOrder.find"]);
  });

  it("keeps a category beside the class a header the caller imports declares (Objective-C)", async () => {
    expect(
      await links({
        "Tests/Kit.h": `@interface Kit : NSObject\n@end\n@interface Kit (Away)\n+ (void)wash;\n@end\n`,
        "Tests/Kit+Away.m": `#import "Kit.h"\n@implementation Kit (Away)\n+ (void)wash { }\n@end\n`,
        "App/Club.m": `#import "../Tests/Kit.h"\n@implementation Club\n- (void)go { [Kit wash]; }\n@end\n`,
      }),
    ).toEqual(["App/Club.m Kit.wash -> Tests/Kit+Away.m#Kit.wash"]);
  });
});

describe("two files declaring a class as near as each other", () => {
  const table = `<?php\nclass League_Table {\n  public static function sort($rows) { return $rows; }\n}\n`;

  it("means the one named after the class, not a copy that sorts first (PHP)", async () => {
    expect(
      await links({
        "lib/League/Table - Copy.php": table,
        "lib/League/Table.php": table,
        "lib/League.php": `<?php\nclass League {\n  function show($rows) { return League_Table::sort($rows); }\n}\n`,
      }),
    ).toEqual(["lib/League.php League_Table.sort -> lib/League/Table.php#League_Table.sort"]);
  });

  it("keeps the first of two directories, whatever the file in an archive is called (PHP)", async () => {
    expect(
      await links({
        "classes/Club.class.php": `<?php\nclass Club { public static function find($x) { return $x; } }\n`,
        "classes/old/Club.php": `<?php\nclass Club { public static function find($x) { return 0; } }\n`,
        "web/index.php": `<?php\nfunction go() { Club::find(3); }\n`,
      }),
    ).toEqual(["web/index.php Club.find -> classes/Club.class.php#Club.find"]);
  });

  it("still reaches a member only the other file declares (Lua)", async () => {
    expect(
      await links({
        "main.lua": `local function go()\n  Garage.open()\n  Garage.shut()\nend\ngo()\n`,
        "shop/a_garage_old.lua": `Garage = {}\nfunction Garage.open()\n  return 1\nend\nfunction Garage.shut()\n  return 1\nend\n`,
        "shop/garage.lua": `Garage = {}\nfunction Garage.open()\n  return 1\nend\n`,
      }),
    ).toEqual(["main.lua Garage.open -> shop/garage.lua#Garage.open", "main.lua Garage.shut -> shop/a_garage_old.lua#Garage.shut"]);
  });

  it("keeps the file of a partial class that holds the member (C#)", async () => {
    expect(
      await links({
        "League/League.csproj": `<Project Sdk="Microsoft.NET.Sdk"></Project>\n`,
        "League/Club.cs": `namespace League;\npublic partial class Club { public static int Size() => 1; }\n`,
        "League/Club.Ops.cs": `namespace League;\npublic partial class Club { public static int Rank() => 1; }\n`,
        "League/Match.cs": `namespace League;\npublic class Match { public int Go() { return Club.Size() + Club.Rank(); } }\n`,
      }),
    ).toEqual(["League/Match.cs Club.Rank -> League/Club.Ops.cs#Club.Rank", "League/Match.cs Club.Size -> League/Club.cs#Club.Size"]);
  });
});
