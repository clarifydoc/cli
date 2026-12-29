import { afterAll, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { dirname, join } from "path";

const dir = mkdtempSync(join(tmpdir(), "clarifydoc-cold-plugins-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// Discovery takes a `.h` for C; its own text makes it Objective-C. The file read from the cache (or by a worker) brings
// that language along, and nothing loaded its plugin in this process. (real-repo crash)
it("finishes a run whose cached header is of a language discovery did not load", async () => {
  const root = join(dir, "league");
  const outputDir = join(dir, "out");
  mkdirSync(root);
  writeFileSync(join(root, "Garage.h"), "#import <Foundation/Foundation.h>\n@interface Garage : NSObject\n- (void)openDoor;\n@end\n");
  const referee = "def format(goals)\n  goals.to_s\nend\n\ndef report\n  format(3)\nend\n";
  writeFileSync(join(root, "referee.rb"), referee);
  const options = { projectRoot: root, outputDir, incremental: true, lsp: false, gitHistory: false };
  await (await import("./analyzer.js")).analyze(options);

  writeFileSync(join(root, "referee.rb"), `${referee}\nclass Linesman\nend\n`);
  vi.resetModules();
  await (await import("./analyzer.js")).analyze(options);

  const read = (file: string) => JSON.parse(readFileSync(join(outputDir, file), "utf8"));
  expect(read("Garage.h.json").language).toBe("objc");
  expect(read("project-summary.json").symbolLinks.map((l: { callName: string }) => l.callName)).toContain("format");
}, 60_000);

// An import may name a type of a language no file of the project is in, whose plugin nothing loads then: a folder of
// Lightning Web Components without its Apex class.
const COMPONENT = "import getClubs from '@salesforce/apex/ClubController.getClubs';\n\nexport function refresh() {\n  return getClubs({ league: 1 });\n}\n";
const APEX_CLASS = "public class ClubController {\n  @AuraEnabled\n  public static List<Club__c> getClubs() {\n    return null;\n  }\n}\n";

/** Writes `files` under a folder of its own, for the runs of one test. */
function project(name: string, files: Record<string, string>) {
  const root = join(dir, name);
  const outputDir = join(dir, `${name}-out`);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return {
    root,
    outputDir,
    /** Analyzes the folder as a new process does: with no plugin loaded. Answers the links of the component's calls. */
    async analyze(incremental = false): Promise<string[]> {
      vi.resetModules();
      await (await import("./analyzer.js")).analyze({ projectRoot: root, outputDir, incremental, lsp: false, gitHistory: false });
      const { symbolLinks } = await (await import("./report-payload.js")).loadReportSummary(outputDir);
      return symbolLinks!.filter((l) => l.sourceSymbol === "refresh").map((l) => `${l.targetFile} ${l.targetSymbol}`);
    },
    calls: () => JSON.parse(readFileSync(join(outputDir, "src/clubList/clubList.js.json"), "utf8")).functions.map((f: { name: string; calls: { name: string }[] }) => `${f.name}: ${f.calls.map((c) => c.name).join(", ")}`),
  };
}

it("finishes a run whose import names a class of a language no file is in, and leaves the call unlinked", async () => {
  // The class of that name in another language is never the one the import means.
  const namesake = "export class ClubController {\n  static getClubs() {\n    return [];\n  }\n}\n";
  const league = project("components", { "src/clubList/clubList.js": COMPONENT, "src/clubController.js": namesake });
  expect(await league.analyze()).toEqual([]);
  expect(league.calls()).toEqual(["refresh: getClubs"]);
}, 60_000);

it("links that call where one file declares the class, in any case of letters", async () => {
  const written = COMPONENT.replace("ClubController.getClubs", "clubcontroller.GETCLUBS");
  const one = project("one-class", { "src/clubList/clubList.js": written, "classes/ClubController.cls": APEX_CLASS });
  expect(await one.analyze()).toEqual(["classes/ClubController.cls ClubController.getClubs"]);
  const two = project("two-classes", { "src/clubList/clubList.js": written, "classes/ClubController.cls": APEX_CLASS, "archive/ClubController.cls": APEX_CLASS });
  expect(await two.analyze()).toEqual([]);
}, 60_000);

it("finishes an incremental run after the last file of that language is deleted", async () => {
  const league = project("deleted-class", { "src/clubList/clubList.js": COMPONENT, "classes/ClubController.cls": APEX_CLASS });
  expect(await league.analyze(true)).toEqual(["classes/ClubController.cls ClubController.getClubs"]);
  rmSync(join(league.root, "classes"), { recursive: true });
  expect(await league.analyze(true)).toEqual([]);
}, 60_000);

// `lsp-update` reads a finished analysis, never a source file: nothing else loads the plugins its passes ask. Here they
// ask whether the imported base class is the one of that name in the project.
it("adds a language server's answers to an analysis of an earlier process", async () => {
  const club = "from django.db import models\n\n\nclass Club(models.Model):\n    def promote(self):\n        return 1\n";
  const player = "class Model:\n    pass\n\n\nclass Player(Model):\n    def promote(self):\n        return 2\n";
  const league = project("answers", { "club.py": club, "player.py": player, "season.py": "def finish(winner):\n    return winner.promote()\n" });
  await league.analyze();
  const answers = join(dir, "answers.json");
  writeFileSync(answers, JSON.stringify({ source: "editor", servers: ["python"], answers: [{ file: "season.py", line: 2, column: 18, targets: [{ file: "club.py", line: 5 }] }] }));

  vi.resetModules();
  const updated = await (await import("./lsp-updater.js")).updateLsp({ analysisDir: league.outputDir, projectRoot: league.root, answers });
  expect(updated).toMatchObject({ source: "editor", lspResolvedCount: 1 });
}, 60_000);
