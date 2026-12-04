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
  "league/report.py": `import contextlib
from contextlib import asynccontextmanager, contextmanager
from typing import AsyncIterator, Generator, Iterator, Optional


class MatchReport:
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


class Sub(Plain):
    def publish(self) -> None: ...


class Both:
    def __enter__(self) -> Tally:
        return Tally()

    async def __aenter__(self) -> Plain:
        return Plain()


@contextmanager
def open_generated(league) -> Iterator[Tally]:
    yield Tally()


@contextlib.contextmanager
def open_generated_pair() -> Generator[Plain, None, None]:
    yield Plain()


@asynccontextmanager
async def open_async() -> AsyncIterator[Tally]:
    yield Tally()


@contextmanager
def open_generated_untyped(league):
    yield league.pick()


@contextmanager
def open_optional() -> Iterator[Optional[Tally]]:
    yield Tally()


@contextmanager
def open_quoted() -> Iterator["Tally"]:
    yield Tally()


@traced
@contextmanager
def open_stacked() -> Iterator[Tally]:
    yield Tally()


@contextmanager
def open_nothing() -> Iterator[None]:
    yield None


class Bench:
    @contextmanager
    def open_tally(self) -> Iterator[Tally]:
        yield Tally()

    def run(self):
        with self.open_tally() as t:
            t.publish()


def plain_call_of_generator():
    t = open_generated(1)
    t.publish()


class Bare:
    def publish(self) -> None: ...


def open_match_report(league) -> MatchReport:
    return MatchReport()


def open_scoreboard() -> Scoreboard:
    return Scoreboard()


def open_untyped(league):
    return league.pick()


def open_sub() -> Sub:
    return Sub()


def open_bare() -> Bare:
    return Bare()
`,
  "league/use.py": `from league.report import open_match_report, open_scoreboard, open_untyped, open_bare, open_plain, open_sub, Sub, Both, open_generated, open_generated_pair, open_async, open_generated_untyped, Bench, open_optional, open_quoted, open_stacked, open_nothing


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


def sub_override():
    with Sub() as s:
        s.publish()


def sub_factory():
    with open_sub() as s:
        s.publish()


def sync_both():
    with Both() as b:
        b.publish()


async def async_both():
    async with Both() as b:
        b.publish()


def generated():
    with open_generated(1) as t:
        t.publish()


def generated_pair():
    with open_generated_pair() as p:
        p.publish()


async def generated_async():
    async with open_async() as t:
        t.publish()


def generated_untyped():
    with open_generated_untyped(1) as t:
        t.publish()


def typed_receiver(bench: Bench):
    with bench.open_tally() as t:
        t.publish()


def generated_optional():
    with open_optional() as t:
        t.publish()


def generated_quoted():
    with open_quoted() as t:
        t.publish()


def generated_stacked():
    with open_stacked() as t:
        t.publish()


def generated_nothing():
    with open_nothing() as t:
        t.publish()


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
  it("keeps a subclass's own method when __enter__ returns self", () => {
    expect(target("sub_override", "s.publish")).toEqual(["Sub.publish"]);
    expect(target("sub_factory", "s.publish")).toEqual(["Sub.publish"]);
  });
  it("reads __aenter__ for async with and __enter__ for with", () => {
    expect(target("sync_both", "b.publish")).toEqual(["Tally.publish"]);
    expect(target("async_both", "b.publish")).toEqual(["Plain.publish"]);
  });
  it("types the alias by the type a @contextmanager generator yields", () => {
    expect(target("generated", "t.publish")).toEqual(["Tally.publish"]);
    expect(target("generated_pair", "p.publish")).toEqual(["Plain.publish"]);
    expect(target("generated_async", "t.publish")).toEqual(["Tally.publish"]);
    expect(target("Bench.run", "t.publish")).toEqual(["Tally.publish"]);
  });
  it("reads the generator's yielded type through a typed receiver, a stacked decorator, Optional and a quoted name", () => {
    expect(target("typed_receiver", "t.publish")).toEqual(["Tally.publish"]);
    expect(target("generated_stacked", "t.publish")).toEqual(["Tally.publish"]);
    expect(target("generated_optional", "t.publish")).toEqual(["Tally.publish"]);
    expect(target("generated_quoted", "t.publish")).toEqual(["Tally.publish"]);
  });
  it("states no hop for an Iterator[None] generator", () => {
    expect(target("generated_nothing", "t.publish")).toEqual([]);
  });
  it("leaves a generator's plain call and an untyped generator untyped", () => {
    expect(target("plain_call_of_generator", "t.publish")).toEqual([]);
    expect(target("generated_untyped", "t.publish")).toEqual([]);
  });
  it("leaves the alias untyped when the factory states no return", () => {
    expect(target("factory_untyped", "report.publish")).toEqual([]);
  });
  it("leaves the alias untyped when the returned class declares no __enter__", () => {
    expect(target("factory_no_enter", "thing.publish")).toEqual([]);
  });
});
