import { beforeAll, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { analyze as analyzeProject, buildComponentGraph } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import { createEmptyAnalysis, type ClassInfo, type FileAnalysis } from "../../../types/analysis.js";
import { ensureLanguagesLoaded } from "../../registry.js";

/** An Elixir file declaring `modules` and aliasing `imports` (each bound by its last segment, as `alias` does). */
function ex(filePath: string, modules: string[], imports: string[] = []): FileAnalysis {
  const a = createEmptyAnalysis(filePath, "elixir");
  a.classes = modules.map((name) => ({ name, extends: null, implements: [], decorators: [], methods: [], properties: [], isExported: true, line: 1, endLine: 2 }) as unknown as ClassInfo);
  a.exports = modules.map((name) => ({ name, kind: "class", line: 1 }));
  a.imports = imports.map((source) => ({ source, specifiers: [source.split(".").pop()!], isDefault: false, isNamespace: false, isType: false, line: 2 }));
  return a;
}

describe("Elixir imports name a module by its whole declared name", () => {
  beforeAll(async () => {
    await ensureLanguagesLoaded(["elixir"]);
  });

  it("reaches a module whose last segment is two words (`MatchReport` → match_report.ex)", () => {
    const graph = buildComponentGraph([
      ex("lib/league/clubs/match_report.ex", ["League.Clubs.MatchReport"]),
      ex("test/league/clubs/match_report_test.exs", ["League.Clubs.MatchReportTest"], ["League.Clubs.MatchReport"]),
    ]);
    expect(graph["test/league/clubs/match_report_test.exs"]).toEqual(["lib/league/clubs/match_report.ex"]);
  });

  it("never takes a namesake by its last segment: `League.Repo` is not `League.Audit.Repo` beside the importer (real-repo FP)", () => {
    const graph = buildComponentGraph([
      ex("lib/league/repo.ex", ["League.Repo"]),
      ex("lib/league/audit/repo.ex", ["League.Audit.Repo"]),
      ex("lib/league/audit/log.ex", ["League.Audit.Log"], ["League.Repo"]),
    ]);
    expect(graph["lib/league/audit/log.ex"]).toEqual(["lib/league/repo.ex"]);
  });

  it("gives a module the project does not declare no file, even where a file of its last segment exists", () => {
    const graph = buildComponentGraph([
      ex("lib/league/club.ex", ["League.Club"]),
      ex("lib/league/garage.ex", ["League.Garage"], ["Fleet.Club"]),
    ]);
    expect(graph["lib/league/garage.ex"]).toBeUndefined();
  });

  it("finds a module nested in another's body in the file declaring both", () => {
    const graph = buildComponentGraph([
      ex("lib/league.ex", ["League", "Club"]),
      ex("lib/other/club.ex", ["Other.Club"]),
      ex("lib/league/garage.ex", ["League.Garage"], ["League.Club"]),
    ]);
    expect(graph["lib/league/garage.ex"]).toEqual(["lib/league.ex"]);
  });

  it("names no file when two declarers are equally close", () => {
    const graph = buildComponentGraph([
      ex("ce/lib/league/club.ex", ["League.Club"]),
      ex("ee/lib/league/club.ex", ["League.Club"]),
      ex("test/league/club_test.exs", ["League.ClubTest"], ["League.Club"]),
    ]);
    expect(graph["test/league/club_test.exs"]).toBeUndefined();
  });

  it("takes the declarer nearer the importer when two declare the module", () => {
    const graph = buildComponentGraph([
      ex("ce/lib/league/club.ex", ["League.Club"]),
      ex("ee/lib/league/club.ex", ["League.Club"]),
      ex("ee/lib/league/garage.ex", ["League.Garage"], ["League.Club"]),
    ]);
    expect(graph["ee/lib/league/garage.ex"]).toEqual(["ee/lib/league/club.ex"]);
  });
});

describe("Elixir modules named whole, end to end", () => {
  it("links an aliased call beside a namesake leaf module, and a live route to its LiveView, not a namesake file (real-repo FP)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "elixir-modules-"));
    const files: Record<string, string> = {
      "mix.exs": `defmodule League.MixProject do\n  use Mix.Project\n  def project, do: [app: :league, version: "0.1.0"]\nend\n`,
      "lib/league/clubs.ex": `defmodule League.Clubs do\n  def get_by_owner(user) do\n    user\n  end\nend\n`,
      // A namesake whose last segment is the alias's: the call must still reach `League.Clubs`.
      "lib/league/billing/feature.ex": `defmodule League.Billing.Feature do\n  def list, do: []\nend\n\ndefmodule League.Billing.Feature.Clubs do\n  def check_availability(club), do: club\nend\n`,
      "extra/lib/league/auth/sso.ex": `defmodule League.Auth.SSO do\n  alias League.Clubs\n\n  def ensure(user) do\n    Clubs.get_by_owner(user)\n  end\nend\n`,
      "lib/league_web/router.ex": `defmodule LeagueWeb.Router do\n  use Phoenix.Router\n\n  scope "/cup", LeagueWeb.Live do\n    live "/teams/team/:id", CupSupport.Team, :show\n  end\nend\n`,
      "extra/lib/league_web/live/cup_support/team.ex": `defmodule LeagueWeb.Live.CupSupport.Team do\n  use Phoenix.LiveView\n\n  def mount(_params, _session, socket), do: {:ok, socket}\nend\n`,
      // The namesake `team.ex` a last-segment guess took for the route's LiveView.
      "lib/league_web/live/components/team.ex": `defmodule LeagueWeb.Live.Components.Team do\n  def badge(team), do: team\nend\n`,
    };
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(dir, "app", path)), { recursive: true });
      await writeFile(join(dir, "app", path), text);
    }
    await analyzeProject({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    const summary = await loadReportSummary(join(dir, "out"));
    const rows = summary.symbolLinks
      .filter((l) => l.strategy !== "reference")
      .map((l) => `${l.sourceFile} -${l.callName}-> ${l.targetFile}#${l.targetSymbol}`)
      .sort();
    expect(rows).toEqual([
      "extra/lib/league/auth/sso.ex -Clubs.get_by_owner-> lib/league/clubs.ex#League.Clubs.get_by_owner",
      "lib/league_web/router.ex -CupSupport.Team.show-> extra/lib/league_web/live/cup_support/team.ex#<component>",
    ]);
    await rm(dir, { recursive: true, force: true });
  }, 120_000);
});
