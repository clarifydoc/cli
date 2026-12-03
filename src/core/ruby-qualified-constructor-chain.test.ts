import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";
import type { ProjectAnalysis } from "../types/analysis.js";

/**
 * `Club::Player.new.score`, in a file that declares `Club::Player` and `League::Player`: the receiver is the
 * constant the call writes, not the namesake the bare name `Player` reaches first.
 */
const FILES: Record<string, string> = {
  "teams.rb": `module Club
  class Player
    def score; end
  end
end

module League
  class Player
    def score; end
  end
end

class Kicker
  def kick; Club::Player.new.score; end
  def kick_with_args
    Club::Player.new(1).score
  end
  def both
    Club::Player.new.score
    League::Player.new.score
  end
end
`,
};

describe("a qualified constructor chain in a file declaring two classes of one name", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-ruby-qualified-new-"));
    for (const [rel, text] of Object.entries(FILES)) {
      await mkdir(dirname(join(dir, "repo", rel)), { recursive: true });
      await writeFile(join(dir, "repo", rel), text);
    }
    await analyze({ projectRoot: join(dir, "repo"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    summary = await loadReportSummary(join(dir, "out"));
  }, 180_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const scores = (owner: string) => summary.symbolLinks
    .filter((l) => l.sourceSymbol === owner && l.callName === "new.score")
    .map((l) => l.targetSymbol)
    .sort();

  it("links `new.score` to the written constant's method", () => {
    expect(scores("Kicker.kick")).toEqual(["Club.Player.score"]);
    expect(scores("Kicker.kick_with_args")).toEqual(["Club.Player.score"]);
  });

  it("keeps both constructors of one method apart", () => {
    expect(scores("Kicker.both")).toEqual(["Club.Player.score", "League.Player.score"]);
  });
});
