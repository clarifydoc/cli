import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import type { ProjectAnalysis } from "../../../types/analysis.js";

const FILES: Record<string, string> = {
  "pyproject.toml": '[project]\nname = "league"\n',
  "league/__init__.py": "",
  "league/report.py": `class MatchReport:
    def publish(self) -> None: ...

    def __enter__(self) -> "MatchReport":
        return self

    def __exit__(self, *a) -> None: ...


class Tally:
    def publish(self) -> None: ...


class Scoreboard:
    def __enter__(self) -> Tally:
        return Tally()

    def __exit__(self, *a) -> None: ...


class Plain:
    def publish(self) -> None: ...

    def __enter__(self):
        return self


def open_plain() -> Plain:
    return Plain()


class Coach:
    def open_report(self) -> MatchReport:
        return MatchReport()

    def run(self):
        with self.open_report() as report:
            report.publish()


class Bare:
    def publish(self) -> None: ...


def open_match_report(league) -> MatchReport:
    return MatchReport()


def open_scoreboard() -> Scoreboard:
    return Scoreboard()


def open_untyped(league):
    return league.pick()


def open_bare() -> Bare:
    return Bare()
`,
  "league/use.py": `from league.report import open_match_report, open_scoreboard, open_untyped, open_bare, open_plain


def factory_self(league):
    with open_match_report(league) as report:
        report.publish()


def factory_other():
    with open_scoreboard() as board:
        board.publish()


def factory_untyped(league):
    with open_untyped(league) as report:
        report.publish()


def factory_plain():
    with open_plain() as p:
        p.publish()


def factory_no_enter():
    with open_bare() as thing:
        thing.publish()
`,
};

describe("Python with-as over a factory call", () => {
  let dir = "";
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "py-with-factory-"));
    for (const [rel, text] of Object.entries(FILES)) {
      await mkdir(dirname(join(dir, "repo", rel)), { recursive: true });
      await writeFile(join(dir, "repo", rel), text);
    }
    await analyze({ projectRoot: join(dir, "repo"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    summary = await loadReportSummary(join(dir, "out"));
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  const target = (from: string, callName: string): string[] =>
    summary.symbolLinks.filter((l) => l.sourceSymbol === from && l.callName === callName).map((l) => l.targetSymbol);

  it("types the alias by the manager the factory returns (__enter__ gives self)", () => {
    expect(target("factory_self", "report.publish")).toEqual(["MatchReport.publish"]);
  });
  it("types the alias by what __enter__ returns, not the factory's return", () => {
    expect(target("factory_other", "board.publish")).toEqual(["Tally.publish"]);
  });
  it("types the alias as the manager when __enter__ returns self unannotated", () => {
    expect(target("factory_plain", "p.publish")).toEqual(["Plain.publish"]);
  });
  it("types the alias through a method factory called on self", () => {
    expect(target("Coach.run", "report.publish")).toEqual(["MatchReport.publish"]);
  });
  it("leaves the alias untyped when the factory states no return", () => {
    expect(target("factory_untyped", "report.publish")).toEqual([]);
  });
  it("leaves the alias untyped when the returned class declares no __enter__", () => {
    expect(target("factory_no_enter", "thing.publish")).toEqual([]);
  });
});
