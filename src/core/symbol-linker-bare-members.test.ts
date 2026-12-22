import { describe, it, expect } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";

/** Targets of the calls named `callName` made from `use.py`, over any files. */
async function targetsOf(files: Record<string, string>, callName: string): Promise<string[]> {
  const dir = await mkdtemp(join(tmpdir(), "bare-members-"));
  try {
    for (const [rel, text] of Object.entries(files)) {
      await mkdir(dirname(join(dir, "repo", rel)), { recursive: true });
      await writeFile(join(dir, "repo", rel), text);
    }
    await analyze({ projectRoot: join(dir, "repo"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    const summary = await loadReportSummary(join(dir, "out"));
    return (summary.symbolLinks ?? []).filter((l) => l.sourceFile === "use.py" && l.callName === callName).map((l) => l.targetSymbol);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("the file's bare member entry is none when two classes declare the name", () => {
  const two = "class Club:\n    def relegated(self): ...\n\nclass Stadium:\n    def relegated(self): ...\n";
  const use = ["from garage import club", "", "def use():", "    club.relegated()", ""].join("\n");

  it("makes no import-file link to the first declared class", async () => {
    expect(await targetsOf({ "garage.py": two, "use.py": use }, "club.relegated")).toEqual([]);
  });

  it("keeps a module-level function of that name and a one-class file", async () => {
    const withFn = two + "\ndef relegated(): ...\n";
    expect(await targetsOf({ "garage.py": withFn, "use.py": ["from garage import relegated", "", "def use():", "    relegated()", ""].join("\n") }, "relegated")).toContain("relegated");
    const one = "class Club:\n    def relegated(self): ...\n";
    expect(await targetsOf({ "garage.py": one, "use.py": ["from garage import Club", "", "def use():", "    Club.relegated()", ""].join("\n") }, "Club.relegated")).toEqual(["Club.relegated"]);
  });

  it("counts an override as its base's member, not a second declarer", async () => {
    const family = "class Club:\n    def relegated(self): ...\n\nclass Academy(Club):\n    def relegated(self): ...\n";
    const got = await targetsOf({ "garage.py": family, "use.py": use }, "club.relegated");
    expect(got).toEqual(["Club.relegated"]);
  });

  it("counts a three-level chain, and a subclass declared before its base, as one declarer", async () => {
    const chain = "class Club:\n    def relegated(self): ...\n\nclass Academy(Club):\n    def relegated(self): ...\n\nclass Youth(Academy):\n    def relegated(self): ...\n";
    expect(await targetsOf({ "garage.py": chain, "use.py": use }, "club.relegated")).toEqual(["Club.relegated"]);
    const reversed = "class Academy(Club):\n    def relegated(self): ...\n\nclass Club:\n    def relegated(self): ...\n";
    expect(await targetsOf({ "garage.py": reversed, "use.py": use }, "club.relegated")).toEqual(["Club.relegated"]);
  });
});

describe("a call whose written class path names the declaring class", () => {
  it("links each nested builder's build to the class the path names (Java)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "java-builders-"));
    try {
      const files: Record<string, string> = {
        "src/league/LeagueSetting.java": "package league;\nimport lombok.Builder;\npublic class LeagueSetting {\n  @Builder\n  public record Club(Options home) {\n    @Builder\n    public record Options(String policyName) {}\n  }\n}\n",
        "src/test/league/LeagueTest.java": "package league;\nimport league.LeagueSetting;\npublic class LeagueTest {\n  void kickoff() {\n    LeagueSetting.Club.builder().home(null).build();\n    LeagueSetting.Club.Options.builder().policyName(\"x\").build();\n  }\n}\n",
      };
      for (const [rel, text] of Object.entries(files)) {
        await mkdir(dirname(join(dir, "repo", rel)), { recursive: true });
        await writeFile(join(dir, "repo", rel), text);
      }
      await analyze({ projectRoot: join(dir, "repo"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
      const summary = await loadReportSummary(join(dir, "out"));
      const to = (call: string) => (summary.symbolLinks ?? []).filter((l) => l.callName === call).map((l) => l.targetSymbol);
      expect(to('LeagueSetting.Club.builder().home(null).build')).toEqual(["LeagueSetting.Club.ClubBuilder.build"]);
      expect(to('LeagueSetting.Club.Options.builder().policyName("x").build')).toEqual(["LeagueSetting.Club.Options.OptionsBuilder.build"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("a free function body that is a fixture's member when two classes declare the name (C++)", () => {
  it("links the call to the fixture the test names", async () => {
    const dir = await mkdtemp(join(tmpdir(), "cpp-fixture-"));
    try {
      const src = [
        "#include <gtest/gtest.h>", "class FakeBackend {", " public:", "  int load_model(int id) { return id; }", "};", "",
        "class RuntimeTest {", " public:", "  int load_model(int id) { return id + 1; }", "};", "",
        "TEST_F(RuntimeTest, LoadsTheModel) {", "  load_model(3);", "}", "",
      ].join("\n");
      await mkdir(join(dir, "repo", "test"), { recursive: true });
      await writeFile(join(dir, "repo", "test", "runtime_test.cc"), src);
      await analyze({ projectRoot: join(dir, "repo"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
      const summary = await loadReportSummary(join(dir, "out"));
      const got = (summary.symbolLinks ?? []).filter((l) => l.callName === "load_model").map((l) => l.targetSymbol);
      expect(got).toEqual(["RuntimeTest.load_model"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

/** `callName -> targetSymbol` of every link made from `file`, over any files. */
async function linksFrom(files: Record<string, string>, file: string): Promise<string[]> {
  const dir = await mkdtemp(join(tmpdir(), "bare-members-"));
  try {
    for (const [rel, text] of Object.entries(files)) {
      await mkdir(dirname(join(dir, "repo", rel)), { recursive: true });
      await writeFile(join(dir, "repo", rel), text);
    }
    await analyze({ projectRoot: join(dir, "repo"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    const summary = await loadReportSummary(join(dir, "out"));
    return (summary.symbolLinks ?? []).filter((l) => l.sourceFile === file).map((l) => `${l.callName} -> ${l.targetSymbol}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("a name several classes declare, called on the caller's own class or an enclosing one", () => {
  it("links `this.init()` of a constructor function to its own class, never another's (JS)", async () => {
    const club = [
      "function Club(){this.init();}",
      "Club.prototype.init=function(){}",
      "function Academy(){this.init();}",
      "Academy.prototype.init=function(){}",
      "function Rink(){this.init();}",
      "Rink.prototype.open=function(){}",
      "",
    ].join("\n");
    const got = await linksFrom({ "club.js": club }, "club.js");
    expect(got).toContain("this.init -> Club.init");
    expect(got).toContain("this.init -> Academy.init");
    expect(got.filter((l) => l.startsWith("this.init"))).toHaveLength(2);
  });

  it("links a bare call in a nested class to the enclosing class's member (Kotlin)", async () => {
    const kt = [
      "class GlContext {",
      "    fun check(op: String) {}",
      "    inner class RenderBuffer {",
      "        fun draw() { check(\"draw\") }",
      "    }",
      "    inner class TextureBuffer {",
      "        fun check(op: String) {}",
      "    }",
      "}",
      "",
    ].join("\n");
    expect(await linksFrom({ "GlContext.kt": kt }, "GlContext.kt")).toContain("check -> GlContext.check");
  });

  it("takes the enclosing class's member where a nested class declares the name too (C++)", async () => {
    const files = {
      "src/cord.h": [
        "class Cord {", " public:", "  unsigned size() const { return 1; }", " private:", "  class InlineRep {", "   public:", "    unsigned size() const { return 1; }", "  };", "};", "",
      ].join("\n"),
      "src/cord_test.cc": ["#include \"cord.h\"", "void check(Cord cord) {", "  cord.size();", "}", ""].join("\n"),
    };
    expect(await linksFrom(files, "src/cord_test.cc")).toContain("cord.size -> Cord.size");
  });

  it("keeps an interface's member for a receiver typed as the interface, its implementers declaring it too (Go)", async () => {
    const files = {
      "go.mod": "module example.com/league\n\ngo 1.22\n",
      "pkg/filter/filter.go": [
        "package filter", "",
        "type Filter interface {", "\tSelect(col string) string", "\tIsEmpty() bool", "}", "",
        "type FilterString struct{ Eq *string }", "",
        "func (f FilterString) Select(col string) string { return col }",
        "func (f FilterString) IsEmpty() bool            { return f.Eq == nil }", "",
        "type FilterInt struct{ Eq *int }", "",
        "func (f FilterInt) Select(col string) string { return col }",
        "func (f FilterInt) IsEmpty() bool            { return f.Eq == nil }", "",
      ].join("\n"),
      "pkg/filter/filter_test.go": [
        "package filter_test", "",
        "import (", "\t\"testing\"", "", "\t\"example.com/league/pkg/filter\"", ")", "",
        "func TestSelect(t *testing.T) {",
        "\ttests := []struct {", "\t\tname   string", "\t\tfilter filter.Filter", "\t}{{\"a\", filter.FilterString{}}}",
        "\tfor _, tt := range tests {", "\t\ttt.filter.Select(\"x\")", "\t}", "}", "",
      ].join("\n"),
    };
    expect(await linksFrom(files, "pkg/filter/filter_test.go")).toContain("tt.filter.Select -> Filter.Select");
  });

  it("takes `pkg.Name` for the package's type, not a method of that name in the same package (Go)", async () => {
    const files = {
      "go.mod": "module example.com/league\n\ngo 1.22\n",
      "git/ref.go": "package git\n\ntype RefName struct{ short string }\n\nfunc (r RefName) Short() string { return r.short }\n",
      "git/commit.go": [
        "package git", "",
        "type Named interface {", "\tRefName() string", "}", "",
        "type Commit struct{ ref string }", "",
        "func (c Commit) RefName() string { return c.ref }", "",
      ].join("\n"),
      "app/main.go": [
        "package app", "",
        "import \"example.com/league/git\"", "",
        "func Kickoff(name string) git.RefName {", "\treturn git.RefName(name)", "}", "",
      ].join("\n"),
    };
    expect(await linksFrom(files, "app/main.go")).toContain("git.RefName -> RefName");
  });
});

describe("a call on the caller's own instance whose class inherits from a library (real-repo FP)", () => {
  const selfLinks = async (files: Record<string, string>, file: string) => (await linksFrom(files, file)).filter((l) => /^(?:self|this)\./.test(l)).sort();

  it("is no member of another class of the file, and keeps a mixin's and a base's calls into the class they make up (Python)", async () => {
    const views = [
      "from courts.views import ListMixin, GenericView",
      "",
      "class ClubArchive(ListMixin, GenericView):",
      "    def get(self, request):",
      "        return self.list(request)",
      "",
      "class RefereeDesk(GenericView):",
      "    def list(self, request):",
      "        return []",
      "",
      "class DumpMixin:",
      "    def index(self):",
      "        return self.dump()",
      "",
      "class LeagueDesk(GenericView):",
      "    def dump(self):",
      "        return []",
      "",
      "class ReportBase(GenericView):",
      "    def run(self):",
      "        return self.render_report()",
      "",
      "class MatchReport(ReportBase):",
      "    def render_report(self):",
      "        return []",
      "",
    ].join("\n");
    // The class mixing the two together is another file's.
    const stadium = "from views import DumpMixin, LeagueDesk\n\nclass Stadium(DumpMixin, LeagueDesk):\n    pass\n";
    expect(await selfLinks({ "views.py": views, "stadium.py": stadium }, "views.py")).toEqual(["self.dump -> LeagueDesk.dump", "self.render_report -> MatchReport.render_report"]);
  });

  it("keeps the file's member where the class does not state all its instances answer (Python)", async () => {
    const desk = [
      "from typing import TYPE_CHECKING, Protocol",
      "from django.db import models",
      "",
      "class Local:",
      "    def kick(self): ...",
      "",
      "Alias = Local",
      "",
      "class Winger(Alias):",
      "    def go(self):",
      "        self.kick()",
      "",
      "class Stats:",
      "    def tally(self): ...",
      "",
      "if TYPE_CHECKING:",
      "    MixBase = Stats",
      "else:",
      "    MixBase = object",
      "",
      "class Tallier(MixBase):",
      "    def run(self):",
      "        self.tally()",
      "",
      "class HasScore(Protocol):",
      "    def score(self): ...",
      "",
      "class Shower:",
      "    def show(self: HasScore):",
      "        self.score()",
      "",
      "class SquadQuerySet(models.QuerySet):",
      "    def create(self): ...",
      "",
      "class SquadManager(models.Manager):",
      "    def get_queryset(self):",
      "        return SquadQuerySet(self.model, using=self._db)",
      "    def top(self):",
      "        return self.create()",
      "",
      "class Registry(type):",
      "    def enlist(cls): ...",
      "",
      "class Listed(metaclass=Registry):",
      "    @classmethod",
      "    def join(cls):",
      "        cls.enlist()",
      "",
    ].join("\n");
    const got = (await linksFrom({ "desk.py": desk }, "desk.py")).filter((l) => /^(?:self|cls)\./.test(l)).sort();
    expect(got).toEqual(["cls.enlist -> Registry.enlist", "self.create -> SquadQuerySet.create", "self.kick -> Local.kick", "self.score -> HasScore.score", "self.tally -> Stats.tally"]);
  });

  it("follows a mixin imported under an alias, and reads no type argument as a base (Python)", async () => {
    const rows = "class RowMixin:\n    def index(self):\n        return self.dump_rows()\n\nclass PageView:\n    def dump_rows(self): ...\n";
    const both = "from rows import RowMixin as Rows, PageView as Page\n\nclass Both(Rows, Page):\n    pass\n";
    expect(await selfLinks({ "rows.py": rows, "both.py": both }, "rows.py")).toEqual(["self.dump_rows -> PageView.dump_rows"]);
    // A base read off a value the module builds (`db.Model`) is the library's.
    const car = "from courts import Database\n\ndb = Database()\n\nclass Car(db.Model):\n    def run(self):\n        self.refuel()\n\nclass Garage(db.Model):\n    def refuel(self): ...\n";
    expect(await selfLinks({ "car.py": car }, "car.py")).toEqual([]);
    const repo = "from courts import Repo, Model\n\nclass Player(Model):\n    def run(self):\n        self.fetch_all()\n\nclass PlayerRepo(Repo[Player]):\n    def fetch_all(self): ...\n";
    expect(await selfLinks({ "repo.py": repo }, "repo.py")).toEqual([]);
  });

  it("keeps the file's member where a base may be set by a statement (JavaScript prototypes)", async () => {
    const js = [
      "function Banner() {}",
      "Banner.prototype.tip = function () {};",
      "function Scoreboard() {}",
      "Scoreboard.prototype = Object.create(Banner.prototype);",
      "Scoreboard.prototype.show = function () { this.tip(); };",
      "",
    ].join("\n");
    expect(await selfLinks({ "board.js": js }, "board.js")).toEqual(["this.tip -> Banner.tip"]);
  });
});
