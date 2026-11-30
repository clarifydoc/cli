import { describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { analyze as analyzeProject } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";

describe("Elixir `use` injects the functions of the module's `__using__` quote", () => {
  it("links a call on the using module to the quote's def; an override, an outside module and an unknown name stay as they are", async () => {
    const dir = await mkdtemp(join(tmpdir(), "elixir-use-"));
    const files: Record<string, string> = {
      "mix.exs": `defmodule League.MixProject do\n  use Mix.Project\n  def project, do: [app: :league, version: "0.1.0"]\nend\n`,
      "lib/league/audit/repo.ex": [
        "defmodule League.Audit.Repo do",
        "  defmacro __using__(_opts) do",
        "    quote do",
        "      def update_with_audit(changeset, entry), do: update(changeset)",
        "      def audit_note(entry), do: entry",
        "    end",
        "  end",
        "",
        "  def plain_helper(entry), do: entry",
        "end",
        "",
      ].join("\n"),
      "lib/league/repo.ex": [
        "defmodule League.Repo do",
        "  use League.Audit.Repo",
        "  use Ecto.Repo, otp_app: :league",
        "",
        "  def audit_note(entry), do: {:own, entry}",
        "end",
        "",
      ].join("\n"),
      "lib/league/clubs.ex": [
        "defmodule League.Clubs do",
        "  alias League.Repo",
        "",
        "  def rename(c), do: Repo.update_with_audit(c, \"renamed\")",
        "  def note(c), do: Repo.audit_note(c)",
        "  def missing(c), do: Repo.not_defined(c)",
        "  def outside(c), do: Repo.insert(c)",
        "  def helper(c), do: Repo.plain_helper(c)",
        "end",
        "",
      ].join("\n"),
    };
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(dir, "app", path)), { recursive: true });
      await writeFile(join(dir, "app", path), text);
    }
    await analyzeProject({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    const summary = await loadReportSummary(join(dir, "out"));
    const rows = summary.symbolLinks
      .filter((l) => l.sourceFile === "lib/league/clubs.ex")
      .map((l) => `${l.callName} -> ${l.targetFile}#${l.targetSymbol}`)
      .sort();
    expect(rows).toEqual([
      // the using module's own def wins over the quote's
      "Repo.audit_note -> lib/league/repo.ex#League.Repo.audit_note",
      // a function the quote defines is a member of the module that `use`s it (`plain_helper`, defined for the module itself, is not)
      "Repo.update_with_audit -> lib/league/audit/repo.ex#League.Audit.Repo.__using__.update_with_audit",
    ]);
    await rm(dir, { recursive: true, force: true });
  }, 120_000);

  it("a `use` of a module outside the project links nothing", async () => {
    const dir = await mkdtemp(join(tmpdir(), "elixir-use-out-"));
    const files: Record<string, string> = {
      "mix.exs": `defmodule League.MixProject do\n  use Mix.Project\n  def project, do: [app: :league, version: "0.1.0"]\nend\n`,
      "lib/league/repo.ex": "defmodule League.Repo do\n  use Ecto.Repo, otp_app: :league\nend\n",
      "lib/league/clubs.ex": "defmodule League.Clubs do\n  alias League.Repo\n\n  def rename(c), do: Repo.update_with_audit(c, \"x\")\nend\n",
    };
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(dir, "app", path)), { recursive: true });
      await writeFile(join(dir, "app", path), text);
    }
    await analyzeProject({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    const summary = await loadReportSummary(join(dir, "out"));
    expect(summary.symbolLinks.filter((l) => l.sourceFile === "lib/league/clubs.ex")).toEqual([]);
    await rm(dir, { recursive: true, force: true });
  }, 120_000);

  it("a `use` inside another function's quote or inside a heredoc is not the module's own mixin", async () => {
    const dir = await mkdtemp(join(tmpdir(), "elixir-use-decoy-"));
    const files: Record<string, string> = {
      "mix.exs": `defmodule League.MixProject do\n  use Mix.Project\n  def project, do: [app: :league, version: "0.1.0"]\nend\n`,
      "lib/league/audit/repo.ex": [
        "defmodule League.Audit.Repo do",
        "  defmacro __using__(_opts) do",
        "    quote do",
        "      def update_with_audit(changeset, entry), do: update(changeset)",
        "    end",
        "  end",
        "end",
        "",
      ].join("\n"),
      "lib/league_web.ex": [
        "defmodule League.Web do",
        "  def controller do",
        "    quote do",
        "      use League.Audit.Repo",
        "    end",
        "  end",
        "",
        "  def run(c), do: update_with_audit(c, \"x\")",
        "end",
        "",
      ].join("\n"),
      "lib/league/docs.ex": [
        "defmodule League.Docs do",
        "  @moduledoc \"\"\"",
        "  Example:",
        "",
        "      defmodule Mine do",
        "        use League.Audit.Repo",
        "      end",
        "  \"\"\"",
        "",
        "  def run(c), do: update_with_audit(c, \"x\")",
        "end",
        "",
      ].join("\n"),
    };
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(dir, "app", path)), { recursive: true });
      await writeFile(join(dir, "app", path), text);
    }
    await analyzeProject({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    const summary = await loadReportSummary(join(dir, "out"));
    expect(summary.symbolLinks.filter((l) => l.sourceFile === "lib/league_web.ex" || l.sourceFile === "lib/league/docs.ex")).toEqual([]);
    await rm(dir, { recursive: true, force: true });
  }, 120_000);

  it("an alias or a use inside the quote reaches the modules that use it; the user's own alias wins, a plain def's quote is not read", async () => {
    const dir = await mkdtemp(join(tmpdir(), "elixir-use-quote-"));
    const mix = `defmodule League.MixProject do\n  use Mix.Project\n  def project, do: [app: :league, version: "0.1.0"]\nend\n`;
    const files: Record<string, string> = {
      "mix.exs": mix,
      "lib/league/audit/repo.ex": "defmodule League.Audit.Repo do\n  defmacro __using__(_opts) do\n    quote do\n      def update_with_audit(c, e), do: c\n    end\n  end\nend\n",
      "lib/league/repo.ex": "defmodule League.Repo do\n  use League.Audit.Repo\nend\n",
      "lib/league/other/repo.ex": "defmodule League.Other.Repo do\n  def update_with_audit(c, e), do: {:other, c}\nend\n",
      "lib/league/helpers.ex": "defmodule League.Helpers do\n  defmacro __using__(_opts) do\n    quote do\n      def shared_name(x), do: x\n      defp hidden_name(x), do: x\n    end\n  end\nend\n",
      "lib/league/data_case.ex": [
        "defmodule League.DataCase do",
        "  defmacro __using__(_opts) do",
        "    quote do",
        "      alias League.Repo",
        "      use League.Helpers",
        "      use Ecto.Schema",
        "    end",
        "  end",
        "end",
        "",
      ].join("\n"),
      "lib/league/web.ex": [
        "defmodule League.Web do",
        "  def controller do",
        "    quote do",
        "      use League.Helpers",
        "    end",
        "  end",
        "",
        "  defmacro __using__(which) when is_atom(which), do: apply(__MODULE__, which, [])",
        "end",
        "",
      ].join("\n"),
      "test/clubs_test.exs": "defmodule League.ClubsTest do\n  use League.DataCase\n\n  def rename, do: Repo.update_with_audit(%{}, \"x\")\n  def name, do: shared_name(1)\n  def hidden, do: League.ClubsTest.hidden_name(1)\nend\n",
      "test/own_test.exs": "defmodule League.OwnTest do\n  use League.DataCase\n  alias League.Other.Repo\n\n  def rename, do: Repo.update_with_audit(%{}, \"x\")\nend\n",
      "lib/league/club_controller.ex": "defmodule League.ClubController do\n  use League.Web, :controller\n\n  def show, do: shared_name(1)\nend\n",
    };
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(dir, "app", path)), { recursive: true });
      await writeFile(join(dir, "app", path), text);
    }
    await analyzeProject({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    const summary = await loadReportSummary(join(dir, "out"));
    const rows = summary.symbolLinks
      .filter((l) => /^(test|lib\/league\/club_controller)/.test(l.sourceFile))
      .map((l) => `${l.sourceFile}: ${l.callName} -> ${l.targetFile}#${l.targetSymbol}`)
      .sort();
    expect(rows).toEqual([
      // the alias the quote injects, then the function a module the quote `use`s injects
      "test/clubs_test.exs: Repo.update_with_audit -> lib/league/audit/repo.ex#League.Audit.Repo.__using__.update_with_audit",
      "test/clubs_test.exs: shared_name -> lib/league/helpers.ex#League.Helpers.__using__.shared_name",
      // the user module's own alias wins over the quote's
      "test/own_test.exs: Repo.update_with_audit -> lib/league/other/repo.ex#League.Other.Repo.update_with_audit",
    ]);
    await rm(dir, { recursive: true, force: true });
  }, 120_000);

  it("a case template's `using do` quote hands its users the alias a module it `use`s injects", async () => {
    const dir = await mkdtemp(join(tmpdir(), "elixir-use-template-"));
    const files: Record<string, string> = {
      "mix.exs": `defmodule League.MixProject do\n  use Mix.Project\n  def project, do: [app: :league, version: "0.1.0"]\nend\n`,
      "lib/league/audit/repo.ex": "defmodule League.Audit.Repo do\n  defmacro __using__(_opts) do\n    quote do\n      def update_with_audit(c, e), do: c\n    end\n  end\nend\n",
      "lib/league/repo.ex": [
        "defmodule League.Repo do",
        "  use Ecto.Repo, otp_app: :league",
        "  use League.Audit.Repo",
        "",
        "  defmacro __using__(_) do",
        "    quote do",
        "      alias League.Repo",
        "    end",
        "  end",
        "end",
        "",
      ].join("\n"),
      "test/support/data_case.ex": [
        "defmodule League.DataCase do",
        "  use ExUnit.CaseTemplate",
        "",
        "  using do",
        "    quote do",
        "      use League.Repo",
        "      import League.DataCase",
        "    end",
        "  end",
        "end",
        "",
      ].join("\n"),
      "test/clubs_test.exs": "defmodule League.ClubsTest do\n  use League.DataCase\n\n  def rename, do: Repo.update_with_audit(%{}, \"x\")\nend\n",
    };
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(dir, "app", path)), { recursive: true });
      await writeFile(join(dir, "app", path), text);
    }
    await analyzeProject({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    const summary = await loadReportSummary(join(dir, "out"));
    const rows = summary.symbolLinks
      .filter((l) => l.sourceFile === "test/clubs_test.exs")
      .map((l) => `${l.callName} -> ${l.targetFile}#${l.targetSymbol}`);
    expect(rows).toEqual(["Repo.update_with_audit -> lib/league/audit/repo.ex#League.Audit.Repo.__using__.update_with_audit"]);
    await rm(dir, { recursive: true, force: true });
  }, 120_000);

  it("an alias a module's use injects is not the alias of a sibling module in the same file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "elixir-use-sibling-"));
    const files: Record<string, string> = {
      "mix.exs": `defmodule League.MixProject do\n  use Mix.Project\n  def project, do: [app: :league, version: "0.1.0"]\nend\n`,
      "lib/league/repo.ex": "defmodule League.Repo do\n  def save(c), do: c\nend\n",
      "lib/league/other/repo.ex": "defmodule League.Other.Repo do\n  def save(c), do: c\nend\n",
      "lib/league/base.ex": "defmodule League.Base do\n  defmacro __using__(_opts) do\n    quote do\n      alias League.Repo\n    end\n  end\nend\n",
      "lib/league/pair.ex": "defmodule League.C do\n  use League.Base\n  def own(c), do: Repo.save(c)\nend\ndefmodule League.D do\n  def other(c), do: Repo.save(c)\nend\n",
    };
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(dir, "app", path)), { recursive: true });
      await writeFile(join(dir, "app", path), text);
    }
    await analyzeProject({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    const summary = await loadReportSummary(join(dir, "out"));
    const rows = summary.symbolLinks.filter((l) => l.sourceFile === "lib/league/pair.ex").map((l) => `${l.sourceSymbol} ${l.callName} -> ${l.targetSymbol}`);
    expect(rows).toEqual(["League.C.own Repo.save -> League.Repo.save"]);
    await rm(dir, { recursive: true, force: true });
  }, 120_000);
});
