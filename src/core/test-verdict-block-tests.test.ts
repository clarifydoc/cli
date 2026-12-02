/**
 * A Rails `test "…" do` block and a bats `@test` block are test functions: the model the block calls, and the script
 * a bats test runs, read tested; a file no test calls stays untested.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";
import { fileTestVerdict, testVerdictContext } from "./test-functions.js";
import type { FileAnalysis, ProjectAnalysis } from "../types/analysis.js";

let dir = "";
const files: Record<string, string> = {
  "Gemfile": "source 'https://rubygems.org'\ngem 'rails'\n",
  "app/models/car.rb": "class Car < ApplicationRecord\n  def park\n    1\n  end\nend\n",
  "app/models/scrap.rb": "class Scrap < ApplicationRecord\n  def melt\n    2\n  end\nend\n",
  // A production class with a `test` call of its own: not a test.
  "app/models/garage.rb": "class Garage\n  def self.test(name)\n    name\n  end\n\n  def open\n    test \"x\" do\n      Scrap.new.melt\n    end\n  end\nend\n",
  "test/models/car_test.rb": "require \"test_helper\"\n\nclass CarTest < ActiveSupport::TestCase\n  test \"parks\" do\n    Car.new.park\n  end\nend\n",
  "bin/league-table": "#!/usr/bin/env bash\nshow_table() {\n  echo table\n}\nshow_table\n",
  "bin/idle-table": "#!/usr/bin/env bash\nshow_idle() {\n  echo idle\n}\nshow_idle\n",
  "lib/club.sh": "club_park() {\n  echo parked\n}\n",
  "test/helper.bash": "helper_note() { :; }\n",
  "test/club.bats": "#!/usr/bin/env bats\n\nload helper\nsource \"${BATS_TEST_DIRNAME}/../lib/club.sh\"\n\n@test \"prints the table\" {\n  run ./bin/league-table\n  club_park\n}\n",
};

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "clarifydoc-verdict-blocks-"));
  for (const [rel, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, "app", rel)), { recursive: true });
    await writeFile(join(dir, "app", rel), text);
  }
  await analyze({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
}, 180_000);
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function stateOf(path: string): Promise<string> {
  const summary: ProjectAnalysis = await loadReportSummary(join(dir, "out"));
  const file = JSON.parse(await readFile(join(dir, "out", `${path}.json`), "utf-8")) as FileAnalysis;
  return fileTestVerdict(summary, path, file, testVerdictContext(summary)).state;
}

describe("test verdict: block-shaped tests", () => {
  it("counts the model a Rails test block calls, not one only a production `test` call names", async () => {
    expect(await stateOf("app/models/car.rb")).toBe("tested");
    expect(await stateOf("app/models/scrap.rb")).toBe("untested");
  });

  it("counts the script and the sourced library a bats test runs, not a script no test runs", async () => {
    expect(await stateOf("bin/league-table")).toBe("tested");
    expect(await stateOf("lib/club.sh")).toBe("tested");
    expect(await stateOf("bin/idle-table")).toBe("untested");
  });
});
