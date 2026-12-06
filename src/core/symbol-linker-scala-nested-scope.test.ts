import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";

/**
 * Scala: a bare type name is the package's top-level class, never a class another imported file nests in its object
 * (`object Scouting { case class Config }`); a private method is its own class's, never the target of a name guess from
 * another file (real-repo FP: a library receiver's `parseMatch` linked to a private helper of a cache class).
 */
const FILES: Record<string, string> = {
  "analysis/Scouting.scala": "package club.league.analysis\n\nobject Scouting {\n  case class Config(size: Int) {\n    def doubled: Int = size * 2\n  }\n  def apply(c: Config): Int = c.size\n}\n",
  "squad/Config.scala": [
    "package club.league.squad",
    "",
    "import club.league.analysis.Scouting",
    "",
    "case class Config(",
    "    title: String,",
    "    training: Config.Training",
    ")",
    "",
    "object Config {",
    "  case class Training(maxLength: Int, name: String) {",
    "    def trainingPlan: String = name",
    "  }",
    "}",
    "",
  ].join("\n"),
  "squad/Coach.scala": [
    "package club.league.squad",
    "",
    "import club.league.analysis.Scouting",
    "",
    "object Coach {",
    "  def plan(cfg: Config, n: Int): String = {",
    "    val a = cfg.training.trainingPlan",
    "    a + n",
    "  }",
    "}",
    "",
  ].join("\n"),
  "fans/Stand.scala": "package club.league.fans\n\nimport club.league.analysis.Scouting.Config\n\nobject Stand {\n  def seats(c: Config): Int = c.doubled\n}\n",
  "merge/Cache.scala": [
    "package club.league.merge",
    "",
    "class MatchCache(id: String) {",
    "  def tick(): Int = parseMatch(id)",
    "  private def parseMatch(s: String): Int = s.length",
    "}",
    "",
  ].join("\n"),
  "svc/Referee.scala": [
    "package club.league.svc",
    "",
    "class Referee {",
    "  def check(repo: Whistle): Int = {",
    "    Using.resource(new Whistle(repo)) { whistle =>",
    "      whistle.parseMatch(\"x\")",
    "    }",
    "  }",
    "}",
    "",
  ].join("\n"),
};

describe("Scala: nested namesakes and private methods", () => {
  let dir: string;
  let links: Array<{ sourceFile: string; sourceLine: number; callName: string; targetFile: string; targetSymbol: string }>;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-scala-nested-"));
    for (const [rel, text] of Object.entries(FILES)) {
      await mkdir(dirname(join(dir, "app", rel)), { recursive: true });
      await writeFile(join(dir, "app", rel), text);
    }
    await analyze({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false, stableOutput: true });
    links = ((await loadReportSummary(join(dir, "out"))).symbolLinks ?? []) as typeof links;
  }, 180_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("types a parameter to the package's class, not the one an imported object nests", () => {
    expect(links.find((l) => l.sourceFile === "squad/Coach.scala" && l.callName === "cfg.training.trainingPlan"))
      .toMatchObject({ targetFile: "squad/Config.scala", targetSymbol: "Training.trainingPlan" });
  });

  it("keeps a nested class an import names by its path", () => {
    expect(links.find((l) => l.sourceFile === "fans/Stand.scala" && l.callName === "c.doubled")).toMatchObject({ targetFile: "analysis/Scouting.scala", targetSymbol: "Config.doubled" });
  });

  it("keeps the owning class's own call of its private method", () => {
    expect(links.find((l) => l.sourceFile === "merge/Cache.scala" && l.callName === "parseMatch")).toMatchObject({ targetSymbol: "MatchCache.parseMatch" });
  });

  it("never guesses another file's private method from a receiver's name", () => {
    expect(links.filter((l) => l.sourceFile === "svc/Referee.scala" && l.callName === "whistle.parseMatch")).toEqual([]);
  });
});
