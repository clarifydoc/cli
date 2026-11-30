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
});
