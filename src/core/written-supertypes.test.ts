/**
 * A base class or interface written through its package, namespace or import is that one's declaration, or a library's:
 * never the project class that only shares its last name (real-repo FP).
 */
import { afterAll, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";

const dirs: string[] = [];
afterAll(() => Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))));

/** `links`: `Caller.method -call-> file:Target.method`; `bases`: `Class => file::Base` (no file for a library's). */
async function linksOf(files: Record<string, string>): Promise<{ links: string[]; bases: string[] }> {
  const dir = await mkdtemp(join(tmpdir(), "cd-written-supertypes-"));
  dirs.push(dir);
  for (const [rel, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, "app", rel)), { recursive: true });
    await writeFile(join(dir, "app", rel), text);
  }
  await analyze({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
  const summary = await loadReportSummary(join(dir, "out"));
  return {
    links: summary.symbolLinks
      .filter((l) => l.strategy !== "constructor" && l.strategy !== "reference")
      .map((l) => `${l.sourceSymbol} -${l.callName}-> ${l.targetFile}:${l.targetSymbol}`)
      .sort(),
    bases: (summary.classGraph?.edges ?? []).map((e) => `${e.source.split("::").pop()} => ${e.target}`).sort(),
  };
}

describe("PHP", () => {
  const CLUB = "public function kick() { return 1; }\n    public static function chant() { return 2; }";
  const FILES = {
    "src/Away/League/Club.php": `<?php\nnamespace Away\\League;\nclass Club {\n    ${CLUB}\n}\n`,
    "src/Away/League/Whistle.php": "<?php\nnamespace Away\\League;\ninterface Whistle { public function blow(); }\n",
    "src/Home/Club.php": `<?php\nnamespace Home;\nclass Club {\n    ${CLUB}\n}\n`,
    "src/Home/Whistle.php": "<?php\nnamespace Home;\ninterface Whistle { public function blow(); }\n",
    "src/Home/Teams.php": `<?php
namespace Home;
use Away\\League;
class Derby extends \\Away\\League\\Club {
    public function play() { return $this->kick(); }
    public function sing() { return parent::chant(); }
}
class Visitor extends \\Vendor\\Club {
    public function play() { return $this->kick(); }
    public function sing() { return parent::chant(); }
}
class Cup extends League\\Club { public function play() { return $this->kick(); } }
class Friendly extends namespace\\Club { public function play() { return $this->kick(); } }
class Referee implements League\\Whistle { public function blow() { return 1; } }
class Linesman implements \\Vendor\\Whistle { public function blow() { return 1; } }
`,
  };

  it("reads a base, an interface and `parent` from the namespace written", async () => {
    const { links, bases } = await linksOf(FILES);
    expect(links).toEqual([
      "Cup.play -this.kick-> src/Away/League/Club.php:Club.kick",
      "Derby.play -this.kick-> src/Away/League/Club.php:Club.kick",
      "Derby.sing -parent.chant-> src/Away/League/Club.php:Club.chant",
      "Friendly.play -this.kick-> src/Home/Club.php:Club.kick",
      "Whistle.blow -blow-> src/Home/Teams.php:Referee.blow",
    ]);
    expect(bases).toEqual(expect.arrayContaining([
      "Cup => src/Away/League/Club.php::Club",
      "Derby => src/Away/League/Club.php::Club",
      "Friendly => src/Home/Club.php::Club",
      "Referee => src/Away/League/Whistle.php::Whistle",
    ]));
    expect(bases.filter((b) => /^(?:Visitor|Linesman) => src/.test(b))).toEqual([]);
  });

  it("two classes of one line keep their own base", async () => {
    const { links } = await linksOf({
      ...FILES,
      "src/Home/Teams.php": `<?php
namespace Home;
class Derby extends \\Away\\League\\Club { function play() { return $this->kick(); } } class Cup extends \\Home\\Club { function play() { return $this->kick(); } }
`,
    });
    expect(links).toEqual(["Cup.play -this.kick-> src/Home/Club.php:Club.kick", "Derby.play -this.kick-> src/Away/League/Club.php:Club.kick"]);
  });

  it("reads a trait from the namespace written", async () => {
    const { links } = await linksOf({
      "src/Rivals/Kit.php": "<?php\nnamespace App\\Rivals;\ntrait Kit { public function wash() { return 1; } }\n",
      "src/Home/Club.php": `<?php
namespace App\\Home;
use App\\Rivals;
trait Kit { public function wash() { return 1; } }
class Club { use Rivals\\Kit; public function play() { return $this->wash(); } }
`,
    });
    expect(links).toEqual(["Club.play -this.wash-> src/Rivals/Kit.php:Kit.wash"]);
  });
});

describe("Java", () => {
  const FILES = {
    "com/example/league/Club.java": `package com.example.league;
public class Club {
  protected Kit kit;
  public void kick() {}
  public void stop() {}
  public static class Scarf { public void wave() {} }
}
`,
    "com/example/league/Kit.java": "package com.example.league;\npublic class Kit { public void wash() {} }\n",
    "com/example/league/Match.java": "package com.example.league;\npublic interface Match { void whistle(); }\n",
    "com/example/home/Club.java": `package com.example.home;
public class Club {
  public void kick() {}
  public void stop() {}
  public static class Scarf { public void wave() {} }
}
`,
    "com/example/home/Kit.java": "package com.example.home;\npublic class Kit { public void wash() {} }\n",
    "com/example/home/Match.java": "package com.example.home;\npublic interface Match { void whistle(); }\n",
  };

  it("reads a base, its fields and an interface from the package written", async () => {
    const { links, bases } = await linksOf({
      ...FILES,
      "com/example/home/Derby.java": `package com.example.home;
public class Derby extends com.example.league.Club {
  public void stop() { super.stop(); }
  public void play() { kick(); kit.wash(); }
}
`,
      "com/example/home/Cup.java": "package com.example.home;\npublic class Cup implements com.example.league.Match { public void whistle() {} }\n",
      "com/example/home/Fan.java": "package com.example.home;\npublic class Fan extends com.example.league.Club.Scarf { public void cheer() { wave(); } }\n",
    });
    expect(links).toEqual([
      "Derby.play -kick-> com/example/league/Club.java:Club.kick",
      "Derby.play -kit.wash-> com/example/league/Kit.java:Kit.wash",
      "Derby.stop -super.stop-> com/example/league/Club.java:Club.stop",
      "Fan.cheer -wave-> com/example/league/Club.java:Club.Scarf.wave",
      "Match.whistle -whistle-> com/example/home/Cup.java:Cup.whistle",
    ]);
    expect(bases).toEqual(expect.arrayContaining([
      "Cup => com/example/league/Match.java::Match",
      "Derby => com/example/league/Club.java::Club",
    ]));
  });

  it("gives a library's base no project namesake", async () => {
    const { links, bases } = await linksOf({
      ...FILES,
      "com/example/home/Visitor.java": `package com.example.home;
public class Visitor extends org.vendor.Club {
  public void stop() { super.stop(); }
  public void play() { this.kick(); }
}
`,
      "com/example/home/Tour.java": "package com.example.home;\npublic class Tour implements org.vendor.Match { public void whistle() {} }\n",
    });
    expect(links).toEqual([]);
    expect(bases.filter((b) => /^(?:Visitor|Tour) => com/.test(b))).toEqual([]);
  });

  it("types an inherited field in the base's own package when the base is imported", async () => {
    const { links } = await linksOf({
      ...FILES,
      "com/example/home/Derby.java": `package com.example.home;
import com.example.league.Club;
public class Derby extends Club { public void play() { kit.wash(); } }
`,
    });
    expect(links).toEqual(["Derby.play -kit.wash-> com/example/league/Kit.java:Kit.wash"]);
  });
});

describe("C#", () => {
  it("looks a namespace up from the inside out, through a using alias and across the parts of a partial class", async () => {
    const { links } = await linksOf({
      "App.csproj": `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>`,
      "League/Club.Play.cs": "namespace Example.League;\npublic partial class Club\n{\n    public void Kick() { }\n}\n",
      "League/Club.Sing.cs": "namespace Example.League;\npublic partial class Club\n{\n    public void Chant() { }\n}\n",
      "Home/Club.cs": "namespace Example.Home;\npublic class Club\n{\n    public void Kick() { }\n    public void Chant() { }\n}\n",
      "Home/Teams.cs": `using Rivals = Example.League;
namespace Example.Home;
public class Derby : League.Club
{
    public void Play() { Kick(); base.Chant(); }
}
public class Cup : Rivals.Club
{
    public void Play() { Kick(); }
}
public class Tour : global::Example.League.Club
{
    public void Play() { Kick(); }
}
public class Visitor : Vendor.Pitch.Club
{
    public void Play() { Kick(); }
}
`,
    });
    expect(links).toEqual([
      "Cup.Play -Kick-> League/Club.Play.cs:Club.Kick",
      "Derby.Play -Kick-> League/Club.Play.cs:Club.Kick",
      "Derby.Play -base.Chant-> League/Club.Sing.cs:Club.Chant",
      "Tour.Play -Kick-> League/Club.Play.cs:Club.Kick",
    ]);
  });
});

describe("Kotlin, Groovy and Scala", () => {
  it("Kotlin reads a base from the package written", async () => {
    const club = (pkg: string): string => `package com.example.${pkg}\n\nopen class Club {\n    fun kick() {}\n}\n`;
    const { links } = await linksOf({
      "com/example/league/Club.kt": club("league"),
      "com/example/home/Club.kt": club("home"),
      "com/example/home/Derby.kt": `package com.example.home

class Derby : com.example.league.Club() {
    fun play() {
        kick()
    }
}

class Visitor : org.vendor.Club() {
    fun play() {
        kick()
    }
}
`,
    });
    expect(links).toEqual(["Derby.play -kick-> com/example/league/Club.kt:Club.kick"]);
  });

  it("an interface nested in another counts every implementer: in its own package, imported, or by a wildcard", async () => {
    const { links } = await linksOf({
      "com/example/league/Club.kt": `package com.example.league

interface Club {
    interface Match {
        fun whistle()
    }
}

class Derby : Club.Match {
    override fun whistle() {}
}
`,
      "com/example/home/Teams.kt": `package com.example.home

import com.example.league.Club

interface Cup {
    interface Match {
        fun whistle()
    }
}

class Friendly : Club.Match {
    override fun whistle() {}
}

class Final : Cup.Match {
    override fun whistle() {}
}

class Referee(val match: Club.Match) {
    fun run() {
        match.whistle()
    }
}
`,
      "com/example/home/Tour.kt": `package com.example.home

import com.example.league.*

class Tour : Club.Match {
    override fun whistle() {}
}
`,
    });
    expect(links).toEqual([
      "Club.Match.whistle -whistle-> com/example/home/Teams.kt:Friendly.whistle",
      "Club.Match.whistle -whistle-> com/example/home/Tour.kt:Tour.whistle",
      "Club.Match.whistle -whistle-> com/example/league/Club.kt:Derby.whistle",
      "Cup.Match.whistle -whistle-> com/example/home/Teams.kt:Final.whistle",
      // Three may answer: the call stays on the interface.
      "Referee.run -match.whistle-> com/example/league/Club.kt:Club.Match.whistle",
    ]);
  });

  it("Groovy reads a base from the package written", async () => {
    const club = (pkg: string): string => `package com.example.${pkg}\nclass Club {\n  void kick() {}\n  void stop() {}\n}\n`;
    const { links } = await linksOf({
      "com/example/league/Club.groovy": club("league"),
      "com/example/home/Club.groovy": club("home"),
      "com/example/home/Derby.groovy": `package com.example.home
class Derby extends com.example.league.Club {
  void stop() { super.stop() }
  void play() {
    kick()
  }
}
class Visitor extends org.vendor.Club {
  void stop() { super.stop() }
  void play() {
    kick()
  }
}
`,
    });
    expect(links).toEqual([
      "Derby.play -kick-> com/example/league/Club.groovy:Club.kick",
      "Derby.stop -super.stop-> com/example/league/Club.groovy:Club.stop",
    ]);
  });

  it("Scala reads a base from the package written, imported or renamed", async () => {
    const club = (pkg: string): string => `package com.example.${pkg}\nclass Club {\n  def kick(): Unit = {}\n}\n`;
    const team = (name: string, base: string): string => `class ${name} extends ${base} {\n  def play(): Unit = {\n    kick()\n  }\n}\n`;
    const { links } = await linksOf({
      "com/example/league/Club.scala": club("league"),
      "com/example/rivals/Club.scala": club("rivals"),
      "com/example/home/Teams.scala": `package com.example.home
import com.example.league
import com.example.{rivals => away}
${team("Derby", "com.example.rivals.Club")}${team("Final", "_root_.com.example.league.Club")}${team("Cup", "league.Club")}${team("Tour", "away.Club")}${team("Visitor", "org.vendor.Club")}`,
    });
    expect(links).toEqual([
      "Cup.play -kick-> com/example/league/Club.scala:Club.kick",
      "Derby.play -kick-> com/example/rivals/Club.scala:Club.kick",
      "Final.play -kick-> com/example/league/Club.scala:Club.kick",
      "Tour.play -kick-> com/example/rivals/Club.scala:Club.kick",
    ]);
  });

  it("Scala: a base read through a library's imported package or a value names no project namesake", async () => {
    const { links, bases } = await linksOf({
      "com/example/away/Club.scala": "package com.example.away\nclass Club {\n  def kick(): Unit = {}\n}\n",
      "com/example/home/Kit.scala": "package com.example.home\nclass Kit {\n  def wash(): Unit = {}\n}\n",
      "com/example/league/Locker.scala": "package com.example.league\ntrait Locker {\n  class Kit {\n    def wash(): Unit = {}\n  }\n}\n",
      "com/example/league/Fixtures.scala": "package com.example.league\nobject Fixtures {\n  class Final {\n    def play(): Unit = {}\n  }\n}\n",
      "com/example/home/Teams.scala": `package com.example.home
import org.vendor.kits
import com.example.league.Fixtures
import com.example.league.Locker
class Derby extends kits.Club {
  def go(): Unit = {
    kick()
  }
}
class Cup extends Fixtures.Final {
  def go(): Unit = {
    play()
  }
}
class Room(val locker: Locker) {
  class Mine extends locker.Kit {
    def go(): Unit = {
      wash()
    }
  }
}
`,
    });
    expect(links).toEqual(["Cup.go -play-> com/example/league/Fixtures.scala:Final.play"]);
    expect(bases.filter((b) => /^(?:Derby|Mine) => com/.test(b))).toEqual([]);
  });
});

describe("the type of an inherited field its own file only names", () => {
  const KIT = "#pragma once\nclass Kit {\npublic:\n  void wash() {}\n};\n";
  const team = (name: string): string => `#include "../../shared/Base.h"\n#include "Kit.h"\nclass ${name} : public Base {\npublic:\n  void go() {\n    kit->wash();\n  }\n};\n`;

  it("C++: a class the base's header forward-declares is the one the heir includes", async () => {
    const { links } = await linksOf({
      "shared/Base.h": "#pragma once\nclass Kit;\nclass Base {\nprotected:\n  Kit* kit;\n};\n",
      "shared/other/Kit.h": KIT,
      "teams/away/Kit.h": KIT,
      "teams/away/Cup.cpp": team("Cup"),
      "teams/home/Kit.h": KIT,
      "teams/home/Derby.cpp": team("Derby"),
    });
    expect(links).toEqual(["Cup.go -kit.wash-> teams/away/Kit.h:Kit.wash", "Derby.go -kit.wash-> teams/home/Kit.h:Kit.wash"]);
  });

  it("C++: a class the base's header includes stays the header's", async () => {
    const { links } = await linksOf({
      "shared/Base.h": '#pragma once\n#include "other/Kit.h"\nclass Base {\nprotected:\n  Kit* kit;\n};\n',
      "shared/other/Kit.h": KIT,
      "teams/home/Kit.h": KIT,
      "teams/home/Derby.cpp": team("Derby"),
    });
    expect(links).toEqual(["Derby.go -kit.wash-> shared/other/Kit.h:Kit.wash"]);
  });

  it("C++: a class of another namespace the heir includes is not the one the base's header names", async () => {
    const kit = (space: string): string => `#pragma once\nnamespace ${space} {\nclass Kit {\npublic:\n  void wash() {}\n};\n}\n`;
    const { links } = await linksOf({
      "league/Base.h": "#pragma once\nnamespace league {\nclass Kit;\nclass Base {\nprotected:\n  Kit* kit;\n};\n}\n",
      "league/gear/Kit.h": kit("league"),
      "league/Kit.h": kit("rival"),
      "home/Derby.cpp": '#include "../league/Base.h"\n#include "../league/gear/Kit.h"\nnamespace league {\nclass Derby : public Base {\npublic:\n  void go() {\n    kit->wash();\n  }\n};\n}\n',
    });
    expect(links).toEqual(["Derby.go -kit.wash-> league/gear/Kit.h:Kit.wash"]);
  });

  it("Objective-C: a property typed by `@class` is the class the implementation imports", async () => {
    const { links } = await linksOf({
      "kit/Kit.h": "@interface Kit : NSObject\n- (void)wash;\n@end\n",
      "kit/Kit.m": '#import "Kit.h"\n@implementation Kit\n- (void)wash {\n}\n@end\n',
      "home/Boot.h": "@interface Boot : NSObject\n- (void)wash;\n@end\n",
      "home/Boot.m": '#import "Boot.h"\n@implementation Boot\n- (void)wash {\n}\n@end\n',
      "league/Club.h": "@class Kit;\n@interface Club : NSObject\n@property (nonatomic, strong) Kit *kit;\n@end\n",
      "league/Club.m": '#import "Club.h"\n#import "../kit/Kit.h"\n@implementation Club\n- (void)play {\n  [self.kit wash];\n}\n@end\n',
    });
    expect(links).toEqual(["Club.play -kit.wash-> kit/Kit.m:Kit.wash"]);
  });

  it("Python: a type written as text without an import is the one the heir imports", async () => {
    const kit = "class Kit:\n    def wash(self):\n        return 1\n";
    const { links } = await linksOf({
      "shared/base.py": 'class Base:\n    kit: "Kit"\n',
      "teams/away/kit.py": kit,
      "teams/home/kit.py": kit,
      "teams/home/derby.py": "from shared.base import Base\nfrom teams.home.kit import Kit\n\nclass Derby(Base):\n    def go(self):\n        return self.kit.wash()\n",
    });
    expect(links).toEqual(["Derby.go -self.kit.wash-> teams/home/kit.py:Kit.wash"]);
  });
});

describe("a base read off a whole imported module", () => {
  it("TypeScript: a package outside the project has no project class, a module of it has its own", async () => {
    const { links } = await linksOf({
      "package.json": '{ "name": "league", "dependencies": { "react": "^19.0.0" } }',
      "src/component.ts": "export class Component { setState() { return 1; } }\n",
      "src/view.ts": `import * as React from "react";
import * as Kit from "./component";
export class Badge extends React.Component { show() { return this.setState(); } }
export class Shirt extends Kit.Component { show() { return this.setState(); } }
`,
    });
    expect(links).toEqual(["Shirt.show -this.setState-> src/component.ts:Component.setState"]);
  });

  it("TypeScript: a module no manifest names and no file answers may be a bundler's alias, so the bare name decides", async () => {
    const { links, bases } = await linksOf({
      "babel.config.js": 'module.exports = { plugins: [["module-resolver", { alias: { core: "./src/kernel" } }]] };\n',
      "src/kernel/index.js": "export class Club { kick() { return 1; } }\n",
      "src/web/derby.js": 'import * as core from "core";\nexport class Derby extends core.Club { play() { return this.kick(); } }\n',
    });
    expect(links).toEqual(["Derby.play -this.kick-> src/kernel/index.js:Club.kick"]);
    expect(bases).toEqual(["Derby => src/kernel/index.js::Club"]);
  });

  it("Python: a project module that shares a well-known package's name is the project's, a declared package is not", async () => {
    const { links, bases } = await linksOf({
      "requirements.txt": "floodlights==1.0\n",
      "application/__init__.py": "",
      "application/models.py": "class Club:\n    def kick(self):\n        return 1\n",
      "jobs/teams.py": `from application import models
import application.models as am
import floodlights as lights

class Derby(models.Club):
    def play(self):
        return self.kick()

class Cup(am.Club):
    def play(self):
        return self.kick()

class Lamp(lights.Club):
    def play(self):
        return self.kick()
`,
    });
    expect(links).toEqual([
      "Cup.play -self.kick-> application/models.py:Club.kick",
      "Derby.play -self.kick-> application/models.py:Club.kick",
    ]);
    expect(bases.filter((b) => b.includes("application"))).toEqual(["Cup => application/models.py::Club", "Derby => application/models.py::Club"]);
  });
});

describe("Go", () => {
  it("promotes the methods and fields of the type an embedded alias stands for in its own package", async () => {
    const { links } = await linksOf({
      "go.mod": "module example.com/league\n\ngo 1.22\n",
      "squad/player.go": `package squad

type Kit struct{}

func (k *Kit) Wash() {}

type Player struct {
	Kit *Kit
}

func (p *Player) Kick() {}
`,
      "squad/pro.go": "package squad\n\ntype Pro = Player\n",
      "rivals/pro.go": `package rivals

type Kit struct{}

func (k *Kit) Wash() {}

type Pro struct {
	Kit *Kit
}

func (p *Pro) Kick() {}
`,
      "vendorkit/vice.go": `package vendorkit

import "github.com/vendor/pkg"

type Pro = pkg.Player

type Vice struct {
	Pro
}

func Use(v *Vice) {
	v.Kick()
}
`,
      "match/match.go": `package match

import "example.com/league/squad"

type Captain struct {
	*squad.Pro
}

func Play(c *Captain) {
	c.Kick()
	c.Kit.Wash()
}
`,
    });
    expect(links).toEqual([
      "Play -c.Kick-> squad/player.go:Player.Kick",
      "Play -c.Kit.Wash-> squad/player.go:Kit.Wash",
    ]);
  });
});
