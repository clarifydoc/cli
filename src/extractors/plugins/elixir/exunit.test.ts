/**
 * An ExUnit `test "…" do` block is a function of its test module (`testCase`, the RSpec shape): the calls inside are
 * its own, so a module a test calls reads tested, and one the test never calls stays untested. No subject is read
 * from the test module's name.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { analyze } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import { fileTestVerdict, testVerdictContext } from "../../../core/test-functions.js";
import type { FileAnalysis } from "../../../types/analysis.js";

let dir = "";
const files: Record<string, string> = {
  "mix.exs": `defmodule League.MixProject do\n  use Mix.Project\n  def project, do: [app: :league, version: "0.1.0"]\nend\n`,
  "lib/league/clubs.ex": "defmodule League.Clubs do\n  def park(c), do: c\n  def scrap(c), do: c\nend\n",
  "lib/league/players.ex": "defmodule League.Players do\n  def sign(p), do: p\nend\n",
  "lib/league/coaches.ex": "defmodule League.Coaches do\n  def train(c), do: c\nend\n",
  "lib/league/staff.ex": "defmodule League.Staff do\n  def hire(p), do: p\n  def hire!(p), do: p\nend\n",
  "lib/league/audit/repo.ex": "defmodule League.Audit.Repo do\n  defmacro __using__(_opts) do\n    quote do\n      def update_with_audit(c, e), do: c\n    end\n  end\nend\n",
  "lib/league/repo.ex": "defmodule League.Repo do\n  use League.Audit.Repo\n\n  defmacro __using__(_) do\n    quote do\n      alias League.Repo\n    end\n  end\nend\n",
  "test/support/data_case.ex": "defmodule League.DataCase do\n  use ExUnit.CaseTemplate\n\n  using do\n    quote do\n      use League.Repo\n    end\n  end\nend\n",
  "test/league/clubs_test.exs": [
    "defmodule League.ClubsTest do",
    "  use ExUnit.Case",
    "",
    "  setup do",
    "    {:ok, club: League.Staff.hire(1)}",
    "  end",
    "",
    "  describe \"parking\" do",
    "    defp coach(c) do",
    "      League.Coaches.train(c)",
    "    end",
    "",
    "    test \"parks the car\", %{club: club} do",
    "      assert League.Clubs.park(club)",
    "    end",
    "",
    "    test \"signs inline\", do: League.Players.sign(1)",
    "",
    "    test \"hires\" do",
    "      assert %{} =",
    "               League.Staff.hire!(1)",
    "    end",
    "  end",
    "end",
    "",
  ].join("\n"),
  "lib/league/trophies.ex": "defmodule League.Trophies do\n  def award(c), do: c\n  def polish(c), do: c\n  def melt(c), do: c\nend\n",
  "test/league/header_test.exs": [
    "defmodule League.HeaderTest do",
    "  use ExUnit.Case",
    "",
    "  describe \"cups\" do",
    "    setup do",
    "      League.Trophies.polish(1)",
    "    end",
    "",
    "    setup do",
    "      League.Trophies.melt(1)",
    "    end",
    "",
    "    test \"sorts\",",
    "         %{conn: conn}",
    "         do",
    "      League.Trophies.award(conn)",
    "    end",
    "",
    "    test \"multi",
    "      line\", ctx do",
    "      League.Trophies.award(ctx)",
    "    end",
    "  end",
    "end",
    "",
  ].join("\n"),
  "lib/league/referees.ex": "defmodule League.Referees do\n  def assign(m), do: m\n  def retire(m), do: m\nend\n",
  "lib/league/fixtures.ex": "defmodule League.Fixtures do\n  def draw(m), do: m\n  def postpone(m), do: m\nend\n",
  "lib/league/stadiums.ex": "defmodule League.Stadiums do\n  def renovate(m), do: m\n  def demolish(m), do: m\nend\n",
  "lib/league/mascots.ex": "defmodule League.Mascots do\n  def dance(m), do: m\n  def name(m), do: m\nend\n",
  "test/league/parenless_test.exs": [
    "defmodule League.ParenlessTest do",
    "  use ExUnit.Case",
    "",
    "  test \"assigns without parentheses\", %{club: club} do",
    "    League.Referees.assign club",
    "  end",
    "",
    "  test \"pipes into a remote function\" do",
    "    club = %{}",
    "    club |> League.Fixtures.draw",
    "  end",
    "",
    "  test \"one line\" do League.Stadiums.renovate(1) end",
    "",
    "  test \"again\" do",
    "    League.Referees.assign club",
    "  end",
    "",
    "  test \"mixed\" do",
    "    League.Fixtures.draw(1)",
    "    club |> League.Fixtures.draw",
    "  end",
    "",
    "  test \"field and word\" do",
    "    club = %{name: 1}",
    "    club.name",
    "    assert club.name",
    "    League.Mascots.dance(club.name)",
    "  end",
    "end",
    "",
  ].join("\n"),
  "test/league/audit_test.exs": [
    "defmodule League.AuditTest do",
    "  use League.DataCase",
    "",
    "  test \"renames\" do",
    "    Repo.update_with_audit(%{}, \"x\")",
    "  end",
    "end",
    "",
  ].join("\n"),
};

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "elixir-exunit-"));
  for (const [rel, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, "app", rel)), { recursive: true });
    await writeFile(join(dir, "app", rel), text);
  }
  await analyze({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
}, 180_000);
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function verdictOf(path: string): Promise<string> {
  const summary = await loadReportSummary(join(dir, "out"));
  const file = JSON.parse(await readFile(join(dir, "out", `${path}.json`), "utf-8")) as FileAnalysis;
  return fileTestVerdict(summary, path, file, testVerdictContext(summary)).state;
}

describe("ExUnit blocks as test functions", () => {
  it("names each describe, test and setup by its title path", async () => {
    const summary = await loadReportSummary(join(dir, "out"));
    const rows = (summary.testFunctions?.["test/league/clubs_test.exs"] ?? []).map((r) => `${r.kind}:${[...(r.path ?? []), r.title].join(" > ")}`);
    expect(rows).toEqual(["hook:setup", "suite:parking", "case:parking > parks the car", "case:parking > signs inline", "case:parking > hires"]);
    expect((summary.testFunctions?.["test/league/clubs_test.exs"] ?? []).some((r) => r.subject)).toBe(false);
  });

  it("reads a test head written over several lines and keeps two hooks of one scope apart", async () => {
    const summary = await loadReportSummary(join(dir, "out"));
    const rows = (summary.testFunctions?.["test/league/header_test.exs"] ?? []).map((r) => `${r.kind}:${[...(r.path ?? []), r.title].join(" > ")}`);
    expect(rows).toEqual(["suite:cups", "hook:cups > setup", "hook:cups > setup at line 9", "case:cups > sorts", "case:cups > multi line"]);
    const links = summary.symbolLinks.filter((l) => l.sourceFile === "test/league/header_test.exs").map((l) => `${l.sourceSymbol.split(".").slice(2).join(".")} ${l.callName}`).sort();
    expect(links).toEqual([
      "cups › multi line Trophies.award",
      "cups › setup Trophies.polish",
      "cups › setup at line 9 Trophies.melt",
      "cups › sorts Trophies.award",
    ]);
  });

  it("credits the module a test calls fully qualified, from a block, an inline test and a setup; a function it does not call stays", async () => {
    expect(await verdictOf("lib/league/clubs.ex")).toBe("tested");
    expect(await verdictOf("lib/league/players.ex")).toBe("tested");
    expect(await verdictOf("lib/league/staff.ex")).toBe("tested");
  });

  it("links the call through an alias a case template's quote injects", async () => {
    const summary = await loadReportSummary(join(dir, "out"));
    const rows = summary.symbolLinks.filter((l) => l.sourceFile === "test/league/audit_test.exs").map((l) => `${l.callName} -> ${l.targetFile}`);
    expect(rows).toEqual(["Repo.update_with_audit -> lib/league/audit/repo.ex"]);
  });

  it("reads a remote call written without parentheses, a pipe into one and a one-line test; a field and a word are no call", async () => {
    const summary = await loadReportSummary(join(dir, "out"));
    const links = summary.symbolLinks.filter((l) => l.sourceFile === "test/league/parenless_test.exs").map((l) => l.callName).sort();
    expect(links).toEqual(["Fixtures.draw", "Fixtures.draw", "Mascots.dance", "Referees.assign", "Referees.assign", "Stadiums.renovate"]);
    expect(await verdictOf("lib/league/referees.ex")).toBe("tested");
    expect(await verdictOf("lib/league/fixtures.ex")).toBe("tested");
    expect(await verdictOf("lib/league/stadiums.ex")).toBe("tested");
    const rows = (summary.testFunctions?.["test/league/parenless_test.exs"] ?? []).map((r) => r.title);
    expect(rows).toContain("one line");
  });

  it("links only the calls a test writes (never scrap), and a test module's name is no subject", async () => {
    expect(await verdictOf("lib/league/audit/repo.ex")).toBe("tested");
    const summary = await loadReportSummary(join(dir, "out"));
    const links = summary.symbolLinks.filter((l) => l.sourceFile.startsWith("test/league/clubs_test"));
    expect(links.map((l) => l.callName).sort()).toEqual(["Clubs.park", "Coaches.train", "Players.sign", "Staff.hire", "Staff.hire!"]);
    expect(links.some((l) => l.callName.endsWith("scrap"))).toBe(false);
    // a helper `defp` written inside a `describe` owns its calls; the suite does not
    expect(links.filter((l) => l.callName === "Coaches.train").map((l) => l.sourceSymbol)).toEqual(["League.ClubsTest.parking.coach"]);
  });
});
