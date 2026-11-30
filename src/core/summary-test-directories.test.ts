import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";
import { isTestFile, setProjectTestDirectories } from "./test-file-detector.js";

/**
 * The folders a manifest makes test code are decided during the run; a reader of the finished summary classifies by
 * path alone unless the summary carries them. `ProjectAnalysis.testDirectories` is that record, and the summary
 * loader seeds the detector from it (and clears it for a summary without the field).
 */
const HARNESS = "crates/league-harness/src/lib.rs";
const FILES: Record<string, string> = {
  "Cargo.toml": `[workspace]\nmembers = ["crates/league", "crates/league-harness"]\n`,
  "crates/league/Cargo.toml": `[package]\nname = "league"\nversion = "0.1.0"\n`,
  "crates/league/src/lib.rs": `pub fn score_match(home: u32, away: u32) -> u32 {\n    home + away\n}\n`,
  "crates/league-harness/Cargo.toml": `[package]\nname = "league-harness"\nversion = "0.0.0"\npublish = false\n\n[dependencies]\nleague = { path = "../league" }\n`,
  [HARNESS]: `use league::score_match;\n\npub fn replay_total() -> u32 {\n    score_match(1, 2)\n}\n`,
};

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "cd-summary-testdirs-"));
  for (const [rel, text] of Object.entries(FILES)) {
    await mkdir(dirname(join(dir, "app", rel)), { recursive: true });
    await writeFile(join(dir, "app", rel), text);
  }
  await analyze({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false, stableOutput: true } as Parameters<typeof analyze>[0]);
  // A summary written before the field existed, beside the real one.
  const summary = JSON.parse(await readFile(join(dir, "out", "project-summary.json"), "utf8"));
  delete summary.testDirectories;
  await mkdir(join(dir, "old"), { recursive: true });
  await writeFile(join(dir, "old", "project-summary.json"), JSON.stringify(summary));
}, 60_000);
afterAll(async () => {
  setProjectTestDirectories([]);
  await rm(dir, { recursive: true, force: true });
});

describe("a finished summary keeps the folders a manifest made test code", () => {
  it("records them on the summary", async () => {
    const summary = JSON.parse(await readFile(join(dir, "out", "project-summary.json"), "utf8"));
    expect(summary.testDirectories).toEqual(["crates/league-harness"]);
  });

  it("seeds the detector when a summary is loaded, and clears it for one without the field", async () => {
    setProjectTestDirectories([]);
    expect(isTestFile(HARNESS, "rust")).toBe(false);
    await loadReportSummary(join(dir, "out"));
    expect(isTestFile(HARNESS, "rust")).toBe(true);
    // Another root loaded in the same process (the MCP server switches roots) does not keep the first one's folders.
    await loadReportSummary(join(dir, "old"));
    expect(isTestFile(HARNESS, "rust")).toBe(false);
  });
});
