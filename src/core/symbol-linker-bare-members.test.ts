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
