import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";
import type { ProjectAnalysis } from "../types/analysis.js";

/**
 * A C++ namespace alias (`namespace detail = league::table::detail;`) keeps its qualifier: `detail::rank(c)` calls the
 * `rank` of the one namespace the alias names, never a namesake in another `detail` namespace or another namespace
 * (real-repo FP shape: a file-level alias of a deep internal namespace, its calls read as bare names).
 */
const FILES: Record<string, string> = {
  "league/rank.h": [
    `#pragma once`,
    `namespace league {`,
    `namespace table {`,
    `namespace detail {`,
    `int rank(int club);`,
    `int points(int club);`,
    `int tally(int club);`,
    `int tally(int club, int match);`,
    `class card {`,
    ` public:`,
    `  explicit card(int club);`,
    `};`,
    `}  // namespace detail`,
    `}  // namespace table`,
    `}  // namespace league`,
    ``,
  ].join("\n"),
  "league/rank.cc": [
    `#include "league/rank.h"`,
    `namespace league {`,
    `namespace table {`,
    `namespace detail {`,
    `int rank(int club) { return club; }`,
    `int points(int club) { return club * 3; }`,
    `int tally(int club) { return club; }`,
    `int tally(int club, int match) { return club + match; }`,
    `card::card(int club) {}`,
    `}  // namespace detail`,
    `}  // namespace table`,
    `}  // namespace league`,
    ``,
  ].join("\n"),
  "cup/rank.cc": [
    `namespace cup {`,
    `namespace detail {`,
    `int rank(int club) { return club + 1; }`,
    `int points(int club) { return club + 2; }`,
    `}  // namespace detail`,
    `}  // namespace cup`,
    `namespace garage {`,
    `int rank(int car) { return car; }`,
    `int seconds(int car) { return car; }`,
    `int tally(int car, int lap) { return car + lap; }`,
    `class card { public: explicit card(int car) {} };`,
    `}  // namespace garage`,
    ``,
  ].join("\n"),
  "pitch/match.cc": [
    `#include "league/rank.h"`,
    `#include <chrono>`,
    ``,
    `namespace detail = league::table::detail;`,
    `namespace chrono = std::chrono;`,
    ``,
    `namespace pitch {`,
    `int play(int club) { return detail::rank(club) + chrono::seconds(club); }`,
    `}  // namespace pitch`,
    ``,
  ].join("\n"),
  "pitch/inner.cc": [
    `#include "league/rank.h"`,
    `namespace league {`,
    `namespace standings = table::detail;`,
    `int score(int club) { return standings::points(club); }`,
    `}  // namespace league`,
    ``,
  ].join("\n"),
  "pitch/block.cc": [
    `#include "league/rank.h"`,
    `namespace kickoff {`,
    `int first(int club) {`,
    `  namespace detail = league::table::detail;`,
    `  return detail::points(club);`,
    `}`,
    `int second(int club) { return detail::points(club); }`,
    `int third(int club) {`,
    `  namespace detail = league::table::detail;`,
    `  detail::card(club);`,
    `  return detail::tally(club, 2);`,
    `}`,
    `}  // namespace kickoff`,
    ``,
  ].join("\n"),
  "pitch/aliases.h": [`#pragma once`, `#include "league/rank.h"`, `namespace table = league::table;`, ``].join("\n"),
  "pitch/referee.cc": [
    `#include "pitch/aliases.h"`,
    `namespace referee {`,
    `int whistle(int club) { return table::detail::rank(club); }`,
    `}  // namespace referee`,
    ``,
  ].join("\n"),
};

describe("C++ namespace alias", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-cpp-ns-alias-"));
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

  const from = (file: string, caller: string) =>
    summary.symbolLinks.filter((l) => l.sourceFile === file && l.sourceSymbol === caller && l.relation === "calls").map((l) => `${l.callName} -> ${l.targetFile} ${l.targetSymbol}`);

  it("links a call through a file-level alias to the namespace it names, and a library alias to nothing", () => {
    expect(from("pitch/match.cc", "play")).toEqual(["detail.rank -> league/rank.cc rank"]);
  });
  it("reads a relative alias target from the namespace the alias is declared in", () => {
    expect(from("pitch/inner.cc", "score")).toEqual(["standings.points -> league/rank.cc points"]);
  });
  it("keeps a block's alias to the block", () => {
    expect(from("pitch/block.cc", "first")).toEqual(["detail.points -> league/rank.cc points"]);
    expect(from("pitch/block.cc", "second")).toEqual([]);
  });
  it("links an overload of one file and a class of the namespace the alias names", () => {
    const links = summary.symbolLinks.filter((l) => l.sourceFile === "pitch/block.cc" && l.sourceSymbol === "third");
    expect(links.map((l) => `${l.callName} -> ${l.targetFile} ${l.targetLine}`).sort()).toEqual([
      "detail.card -> league/rank.cc 9",
      "detail.tally -> league/rank.cc 8",
    ]);
  });
  it("follows an alias an included header declares", () => {
    expect(from("pitch/referee.cc", "whistle")).toEqual(["detail.rank -> league/rank.cc rank"]);
  });
});
