/** A run that asks for LSP where Docker does not answer: it says so, and nothing else about the run waits for a server. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { join } from "path";
import type { SymbolLink } from "../types/analysis.js";
import { analyze } from "./analyzer.js";
import { needsLinker, resetEngines } from "./engine-testkit.js";
import { tempTree } from "./files-testkit.js";
import { loadReportSummary } from "./report-payload.js";

/** Two methods of one name call the same function of a generated module. */
const FILES: Record<string, string> = {
  "league/Cargo.toml": `[package]\nname = "league-kit"\n[dependencies]\nuniffi = "0.28"\n`,
  "league/src/lib.rs": `uniffi::setup_scaffolding!();\n\n#[uniffi::export]\npub fn start_match(id: u32) -> u32 { id }\n`,
  "android/Referee.kt": `package com.example.app

import uniffi.league_kit.startMatch

class Referee {
    fun whistle(id: UInt) {
        startMatch(id)
    }
    fun whistle(home: String, away: String) {
        startMatch(2u)
        startMatch(3u)
    }
}
`,
};

interface Ran {
  /** The calls through the generated module. */
  bridges: SymbolLink[];
  lspStats: unknown;
  /** What the run said, with the warnings among it. */
  said: string[];
}

async function run(engine: string, lsp: boolean, files: Record<string, string> = FILES): Promise<Ran> {
  vi.stubEnv("CLARIFYDOC_ENGINE", engine);
  const root = tempTree("clarifydoc-docker-", files);
  const said: string[] = [];
  const hear = (...words: unknown[]): void => void said.push(words.join(" ").trim());
  for (const way of ["log", "warn"] as const) vi.spyOn(console, way).mockImplementation(hear);
  await analyze({ projectRoot: root, outputDir: join(root, "out"), lsp, gitHistory: false, verbose: true });
  vi.restoreAllMocks();
  const { symbolLinks = [], lspStats } = await loadReportSummary(join(root, "out"));
  return { bridges: symbolLinks.filter((link) => link.strategy === "dispatch:foreign-binding"), lspStats, said };
}

/** What stands among the lines, in their order. */
const among = (said: readonly string[], parts: readonly string[]): string[] => said.flatMap((line) => parts.filter((part) => line.includes(part)));

/** Two methods of one name are two callers. One that calls the function twice has one link, on the first of its lines. */
const BRIDGES = ["7 Referee.whistle(UInt)", "10 Referee.whistle(String,String)"];
const told = (link: SymbolLink): string => `${link.sourceLine} ${link.sourceSymbol}`;

const STEP = "Running LSP enhancement...";
const WARNING = "Docker is not available. LSP enhancement will be skipped.";
const IN_TYPESCRIPT = "Edges of the links: worked out in TypeScript";

describe("a run with LSP and without Docker", () => {
  needsLinker();
  resetEngines();
  afterEach(() => vi.restoreAllMocks());

  it.each(["ts", "rust"])("says it at its place and leaves the work to %s", async (engine) => {
    vi.stubEnv("DOCKER_HOST", "unix:///nowhere/docker.sock");
    const { said, lspStats, bridges } = await run(engine, true);
    const lines = ["Calls through generated bindings: 2", STEP, WARNING, "Enriching graphs", IN_TYPESCRIPT];
    expect(among(said, lines)).toEqual(lines.slice(0, 4));
    expect(lspStats).toMatchObject({ serversUsed: [], lspResolvedCount: 0, referenceLinksCount: 0 });
    expect(bridges.map(told)).toEqual(BRIDGES);
  });

  it("without LSP says nothing of it, and lists the same calls", async () => {
    const { said, lspStats, bridges } = await run("rust", false);
    expect(among(said, [STEP, WARNING, IN_TYPESCRIPT])).toEqual([]);
    expect(lspStats).toBeUndefined();
    expect(bridges.map(told)).toEqual(BRIDGES);
  });

  it("asks nobody where no language has a server", async () => {
    const { said, lspStats } = await run("rust", true, { "db/clubs.sql": "CREATE TABLE clubs (id INT PRIMARY KEY);\n" });
    expect(among(said, [STEP, WARNING, IN_TYPESCRIPT])).toEqual([STEP]);
    expect(lspStats).toMatchObject({ serversUsed: [] });
  });
});
