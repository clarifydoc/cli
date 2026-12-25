import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";
import type { ProjectAnalysis } from "../types/analysis.js";

/** Analyze `files` as one project and return its summary. */
async function analyzed(files: Record<string, string>): Promise<{ summary: ProjectAnalysis; dir: string }> {
  const dir = await mkdtemp(join(tmpdir(), "cd-includer-members-"));
  for (const [rel, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, "repo", rel)), { recursive: true });
    await writeFile(join(dir, "repo", rel), text);
  }
  await analyze({ projectRoot: join(dir, "repo"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
  return { summary: await loadReportSummary(join(dir, "out")), dir };
}

const linksOf = (summary: ProjectAnalysis, symbol: string, callName: string) =>
  summary.symbolLinks.filter((l) => l.sourceSymbol === symbol && l.callName === callName).map((l) => `${l.targetFile}::${l.targetSymbol}:${l.targetLine}`);

const mod = (name: string, ...body: string[]) => `module ${name}\n${body.map((l) => `  ${l}\n`).join("")}end\n`;
const def = (name: string, ...body: string[]) => [`def ${name}`, ...body.map((l) => `  ${l}`), "end"];
const cls = (name: string, ...body: string[]) => `class ${name}\n${body.map((l) => `  ${l}\n`).join("")}end\n`;

describe("a call in a module's method on what its includers have beside it (Ruby)", () => {
  let summary: ProjectAnalysis;
  let dir: string;
  beforeAll(async () => {
    ({ summary, dir } = await analyzed({
      Gemfile: 'source "https://rubygems.org"\n',
      // One class takes both modules: its other module and its own body answer.
      "app/models/concerns/scoring.rb": mod("Scoring",
        ...def("report", "tally(1)", "self.streak", "settle(2)", "whistle(3)", "unknown(4)", "audit(5)"),
        ...def("audit", "super.audit(1)"),
        ...def("locate", "Time.zone.at(1)"),
        ...def("rebuild", "Match.new(1).kick", "new(2)"),
        ...def("self.table", "tally(9)")),
      "app/models/concerns/tallying.rb": mod("Tallying", ...def("tally(n)", "n"), ...def("streak", "1"), ...def("zone", "1"), ...def("self.whistle(n)", "n")),
      "app/models/match.rb": cls("Match", "include Scoring", "include Tallying", ...def("initialize(n)", "@n = n"), ...def("settle(n)", "n"), ...def("kick", "1"), ...def("new", "1")),
      // A namesake of the partner module at another constant path, and a module of the names nobody mixes in.
      "lib/garage/tallying.rb": mod("Garage", "module Tallying", ...def("tally(n)", "n * 2"), ...def("lift", "settle(1)"), "end"),
      "lib/spare_scoring.rb": mod("SpareScoring", ...def("tally(n)", "n"), ...def("spare", "settle(1)")),

      // Two classes that answer differently, and one of two that alone declares the member.
      "app/models/concerns/ranking.rb": mod("Ranking", ...def("rank", "points(1)", "bonus(2)", "margin(3)")),
      "app/models/concerns/home_points.rb": mod("HomePoints", ...def("points(n)", "n")),
      "app/models/concerns/away_points.rb": mod("AwayPoints", ...def("points(n)", "n")),
      "app/models/concerns/margins.rb": mod("Margins", ...def("margin(n)", "n")),
      "app/models/home_side.rb": cls("HomeSide", "include Ranking", "include HomePoints", "include Margins", ...def("bonus(n)", "n")),
      "app/models/away_side.rb": cls("AwaySide", "include Ranking", "include AwayPoints"),

      // The class side: one concern's `ClassMethods` beside another's.
      "app/models/concerns/car/tuning.rb": cls("Car", "module Tuning", "extend ActiveSupport::Concern", "class_methods do", ...def("engine(n)", "n"), "end", "end"),
      "app/models/concerns/car/painting.rb": cls("Car", "module Painting", "extend ActiveSupport::Concern", "class_methods do", ...def("badge", "engine(1)", "trim(2)", "doors(3)"), "end", "end"),
      "app/models/car.rb": cls("Car", "include Tuning", "include Painting", ...def("self.trim(n)", "n"), ...def("doors(n)", "n")),

      // `module_function` gives an includer the method too.
      "lib/kit.rb": mod("Kit", "module_function", "", ...def("lace(n)", "n")),
      "lib/boots.rb": mod("Boots", ...def("wear", "lace(1)")),
      "lib/striker.rb": cls("Striker", "include Boots", "include Kit"),

      // A module of the tests' own classes: nothing there answers for production code, and a stub beside a real class is not asked.
      "lib/drill.rb": mod("Drill", ...def("warm_up", "stretch(1)")),
      "spec/drill_spec.rb": cls("DrillStub", "include Drill", ...def("stretch(n)", "n")),
      "lib/passing.rb": mod("Passing", ...def("pass", "aim(1)")),
      "lib/midfielder.rb": cls("Midfielder", "include Passing", ...def("aim(n)", "n")),
      "spec/passing_spec.rb": cls("PassingStub", "include Passing", ...def("aim(n)", "0")),

      // Two classes of the caller's file declare the name; the module there does not have it.
      "lib/lineup.rb": `${mod("Lineup", ...def("fill", "pick(1)"))}${cls("Coach", ...def("pick(n)", "n"))}${cls("Scout", ...def("pick(n)", "n"))}`,
      "lib/choosing.rb": mod("Choosing", ...def("pick(n)", "n")),
      "lib/squad.rb": cls("Squad", "include Lineup", "include Choosing"),

      // A module that reaches the class through another one, and modules on the class object.
      "lib/lacing.rb": mod("Lacing", ...def("tie", "knot(1)")),
      "lib/knotting.rb": mod("Knotting", ...def("knot(n)", "n")),
      "lib/dressing.rb": mod("Dressing", "include Lacing"),
      "lib/keeper.rb": cls("Keeper", "include Dressing", "include Knotting"),
      "lib/seating.rb": mod("Seating", ...def("seat", "row(1)", "gate(2)", "stand(3)")),
      "lib/numbering.rb": mod("Numbering", ...def("row(n)", "n")),
      "lib/stadium.rb": cls("Stadium", "extend Seating", "extend Numbering", ...def("self.gate(n)", "n"), ...def("stand(n)", "n")),
      "lib/greeting.rb": mod("Greeting", ...def("greet", "cheer(1)", "wave(2)", "sing(3)")),
      "lib/cheering.rb": mod("Cheering", ...def("cheer(n)", "n")),
      "lib/crowd.rb": cls("Crowd", "class << self", "  include Greeting", "  include Cheering", ...def("wave(n)", "n").map((l) => `  ${l}`), "end", ...def("sing(n)", "n")),

      // Calls written with `::` on a receiver, and a reader's own call after one cut from a chain.
      "lib/fouling.rb": mod("Fouling", ...def("foul(car)", "Whistle::blow(1)", "car::polish(2)", "car.bay::polish(3)"), ...def("sound", "Loud::blast(1)"), ...def("spot", "Time.pitch.at(1)", "pitch.mark(2)")),
      "lib/loud.rb": mod("Loud", ...def("self.blast(n)", "n")),
      "lib/blowing.rb": mod("Blowing", ...def("blow(n)", "n"), ...def("polish(n)", "n"), ...def("blast(n)", "n"), ...def("pitch", "1")),
      "lib/other_polish.rb": cls("Detailer", ...def("polish(n)", "n")),
      "lib/referee.rb": cls("Referee", "include Fouling", "include Blowing"),
    }));
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it("links the member another module of the class declares, and the class's own", () => {
    expect(linksOf(summary, "Scoring.report", "tally")).toEqual(["app/models/concerns/tallying.rb::Tallying.tally:2"]);
    expect(linksOf(summary, "Scoring.report", "self.streak")).toEqual(["app/models/concerns/tallying.rb::Tallying.streak:5"]);
    expect(linksOf(summary, "Scoring.report", "settle")).toEqual(["app/models/match.rb::Match.settle:7"]);
  });

  it("gives nothing for a module's own `def self.x`, for `super`, a member of a chain, a constructor or from the module object", () => {
    expect(linksOf(summary, "Scoring.report", "whistle")).toEqual([]);
    expect(linksOf(summary, "Scoring.report", "unknown")).toEqual([]);
    expect(linksOf(summary, "Scoring.audit", "super.audit")).toEqual([]);
    expect(linksOf(summary, "Scoring.locate", "zone")).toEqual([]);
    expect(linksOf(summary, "Scoring.rebuild", "new")).toEqual([]);
    expect(linksOf(summary, "Scoring.table", "tally")).toEqual([]);
    expect(linksOf(summary, "SpareScoring.spare", "settle")).toEqual([]);
    expect(linksOf(summary, "Garage.Tallying.lift", "settle")).toEqual([]);
  });

  it("asks every class that takes the module: two answers are none, one class's own member is not the module's", () => {
    expect(linksOf(summary, "Ranking.rank", "points")).toEqual([]);
    expect(linksOf(summary, "Ranking.rank", "bonus")).toEqual([]);
    expect(linksOf(summary, "Ranking.rank", "margin")).toEqual(["app/models/concerns/margins.rb::Margins.margin:2"]);
  });

  it("reads the class side: a concern's `ClassMethods` beside another's, and the class's own `def self.x`", () => {
    expect(linksOf(summary, "Car.Painting.ClassMethods.badge", "engine")).toEqual(["app/models/concerns/car/tuning.rb::Car.Tuning.ClassMethods.engine:5"]);
    expect(linksOf(summary, "Car.Painting.ClassMethods.badge", "trim")).toEqual(["app/models/car.rb::Car.trim:4"]);
    expect(linksOf(summary, "Car.Painting.ClassMethods.badge", "doors")).toEqual([]);
  });

  it("takes a `module_function` method as the includer's own", () => {
    expect(linksOf(summary, "Boots.wear", "lace")).toEqual(["lib/kit.rb::Kit.lace:4"]);
  });

  it("answers production code from production classes alone", () => {
    expect(linksOf(summary, "Drill.warm_up", "stretch")).toEqual([]);
    expect(linksOf(summary, "Passing.pass", "aim")).toEqual(["lib/midfielder.rb::Midfielder.aim:3"]);
  });

  it("asks the includers where two classes of the module's file declare the name", () => {
    expect(linksOf(summary, "Lineup.fill", "pick")).toEqual(["lib/choosing.rb::Choosing.pick:2"]);
  });

  it("follows a module that another module hands to the class", () => {
    expect(linksOf(summary, "Lacing.tie", "knot")).toEqual(["lib/knotting.rb::Knotting.knot:2"]);
  });

  it("reads a module a class extends, or includes in `class << self`, on the class object alone", () => {
    expect(linksOf(summary, "Seating.seat", "row")).toEqual(["lib/numbering.rb::Numbering.row:2"]);
    expect(linksOf(summary, "Seating.seat", "gate")).toEqual(["lib/stadium.rb::Stadium.gate:4"]);
    expect(linksOf(summary, "Seating.seat", "stand")).toEqual([]);
    expect(linksOf(summary, "Greeting.greet", "cheer")).toEqual(["lib/cheering.rb::Cheering.cheer:2"]);
    expect(linksOf(summary, "Greeting.greet", "wave")).toEqual(["lib/crowd.rb::Crowd.wave:5"]);
    expect(linksOf(summary, "Greeting.greet", "sing")).toEqual([]);
  });

  it("takes a call written `Whistle::blow(1)` for the receiver's, never for its own", () => {
    expect(summary.symbolLinks.filter((l) => l.sourceSymbol === "Fouling.foul")).toEqual([]);
    expect(linksOf(summary, "Fouling.sound", "Loud.blast")).toEqual(["lib/loud.rb::Loud.blast:2"]);
  });

  it("links a reader's own call after the same words cut from a chain", () => {
    expect(linksOf(summary, "Fouling.spot", "pitch")).toEqual(["lib/blowing.rb::Blowing.pitch:11"]);
  });
});

describe("modules of one name in two applications of a repository (Ruby)", () => {
  it("asks the classes of the module's own application, and another's only where it has no such module", async () => {
    const gemfile = 'source "https://rubygems.org"\n';
    const { summary, dir } = await analyzed({
      "apps/league/Gemfile": gemfile,
      "apps/league/lib/scoring.rb": mod("Scoring", ...def("report", "tally(1)", "crank(2)")),
      "apps/league/lib/match.rb": cls("Match", "include Scoring", ...def("crank(n)", "n")),
      "apps/garage/Gemfile": gemfile,
      "apps/garage/lib/scoring.rb": mod("Scoring", ...def("lift", "crank(1)")),
      "apps/garage/lib/tallying.rb": mod("Tallying", ...def("tally(n)", "n")),
      "apps/garage/lib/bay.rb": cls("Bay", "include Scoring", "include Tallying", "include Whistling", ...def("crank(n)", "n"), ...def("volume", "1")),
      "apps/league/lib/whistling.rb": mod("Whistling", ...def("blow", "volume()")),
    });
    try {
      expect(linksOf(summary, "Scoring.report", "tally")).toEqual([]);
      expect(linksOf(summary, "Scoring.report", "crank")).toEqual(["apps/league/lib/match.rb::Match.crank:3"]);
      expect(linksOf(summary, "Scoring.lift", "crank")).toEqual(["apps/garage/lib/bay.rb::Bay.crank:5"]);
      expect(linksOf(summary, "Whistling.blow", "volume")).toEqual(["apps/garage/lib/bay.rb::Bay.volume:8"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("a call in a trait's method on what the classes using it have (PHP)", () => {
  let summary: ProjectAnalysis;
  let dir: string;
  const php = (name: string, body: string) => `<?php\nnamespace App\\League;\n\n${name}\n{\n${body}}\n`;
  beforeAll(async () => {
    ({ summary, dir } = await analyzed({
      "composer.json": '{"autoload":{"psr-4":{"App\\\\":"src/"}}}',
      "src/League/Scoring.php": php("trait Scoring", "    public function report()\n    {\n        $this->tally(1);\n        $this->settle(2);\n        $this->bonus(3);\n        tally(4);\n        $this->fetch(5);\n    }\n"),
      "src/League/Tallying.php": php("trait Tallying", "    protected function tally($n)\n    {\n        return $n;\n    }\n\n    protected function bonus($n)\n    {\n        return $n;\n    }\n"),
      // Asks for `tally`, which `Tallying` has, for `fetch`, which only the library base has.
      "src/League/Auditing.php": php("trait Auditing", "    abstract protected function tally($n);\n\n    abstract protected function fetch($n);\n"),
      "src/League/Drawing.php": php("abstract class Drawing", "    use Drafting;\n\n    abstract protected function draw($n);\n"),
      "src/League/Drafting.php": php("trait Drafting", "    public function draft()\n    {\n        $this->draw(1);\n    }\n"),
      "src/League/Fixture.php": php("class Fixture extends \\Kit\\Form", "    use Scoring;\n    use Tallying;\n    use Auditing;\n\n    private function settle($n)\n    {\n        return $n;\n    }\n"),
      "src/League/Cup.php": php("class Cup extends \\Kit\\Form", "    use Scoring;\n    use Tallying;\n    use Auditing;\n\n    private function settle($n)\n    {\n        return $n;\n    }\n"),
    }));
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it("links `$this->x()` where every class agrees, and leaves a function call alone", () => {
    expect(linksOf(summary, "Scoring.report", "this.tally")).toEqual(["src/League/Tallying.php::Tallying.tally:6"]);
    expect(linksOf(summary, "Scoring.report", "this.bonus")).toEqual(["src/League/Tallying.php::Tallying.bonus:11"]);
    expect(linksOf(summary, "Scoring.report", "this.settle")).toEqual([]);
    expect(linksOf(summary, "Scoring.report", "tally")).toEqual([]);
  });

  it("passes a declaration without a body in another trait by, and keeps one the class itself makes", () => {
    expect(linksOf(summary, "Scoring.report", "this.fetch")).toEqual([]);
    expect(linksOf(summary, "Drafting.draft", "this.draw")).toEqual(["src/League/Drawing.php::Drawing.draw:8"]);
  });
});

describe("a call in a mixin whose language asks the mixin itself for its members (Dart)", () => {
  it("is never the member of a class taking the mixin", async () => {
    const { summary, dir } = await analyzed({
      "pubspec.yaml": "name: league\n",
      "lib/scoring.dart": "import 'package:kit/kit.dart';\n\nmixin Scoring {\n  void report() {\n    showBoard(1);\n  }\n}\n",
      "lib/fixture.dart": "import 'scoring.dart';\n\nclass Fixture with Scoring {\n  void showBoard(int n) {\n    print(n);\n  }\n}\n",
    });
    try {
      expect(linksOf(summary, "Scoring.report", "showBoard")).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
