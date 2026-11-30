import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { existsSync } from "fs";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { execFile } from "child_process";
import { promisify } from "util";
import { fileURLToPath } from "url";
import { analyzeFileOutcome, type FileResult, type FileTask } from "./file-analyzer.js";
import { setProjectTestDirectories } from "./test-file-detector.js";
import type { FileAnalysis } from "../types/analysis.js";

/**
 * The folders a manifest declares test code (an unpublished harness crate) are decided on the main thread; a worker
 * thread has its own module state, so they travel with the task. The same bytes must read the same inline and pooled.
 */
const ROUTES = `use axum::{routing::get, Router};\n\nasync fn list_clubs() -> &'static str { "clubs" }\n\npub fn app() -> Router {\n    Router::new().route("/clubs", get(list_clubs))\n}\n`;
const FILES: Record<string, string> = {
  "Cargo.toml": `[workspace]\nmembers = ["crates/league", "crates/tests-league"]\n`,
  "crates/league/Cargo.toml": `[package]\nname = "league"\nversion = "0.1.0"\n\n[dependencies]\naxum = "0.7"\n`,
  "crates/league/src/lib.rs": ROUTES.replace("/clubs", "/matches"),
  "crates/tests-league/Cargo.toml": `[package]\nname = "tests-league"\nversion = "0.0.0"\npublish = false\n\n[dependencies]\naxum = "0.7"\n`,
  "crates/tests-league/src/lib.rs": ROUTES,
};
const HARNESS = "crates/tests-league/src/lib.rs";
// A pooled run needs the built worker script (`npm run build`); without a build the case is skipped.
const CLI = fileURLToPath(new URL("../../dist/cli.js", import.meta.url));
const WORKER_BUILT = existsSync(CLI) && existsSync(CLI.replace("cli.js", "analyze-worker.js"));
const execFileAsync = promisify(execFile);

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "cd-harness-dirs-"));
  for (const [rel, text] of Object.entries(FILES)) {
    await mkdir(dirname(join(dir, "app", rel)), { recursive: true });
    await writeFile(join(dir, "app", rel), text);
  }
  // Enough files to cross the pool threshold without any setting.
  for (let i = 0; i < 200; i++) await writeFile(join(dir, "app", "crates/league/src", `filler_${i}.rs`), `pub fn filler_${i}() {}\n`);
}, 60_000);
afterAll(async () => {
  setProjectTestDirectories([]);
  await rm(dir, { recursive: true, force: true });
});

/** The built CLI, so a pooled run really starts worker threads (from source the pool has no worker script and runs inline). */
async function perFileJson(workers: string): Promise<string> {
  const out = join(dir, `out-${workers}`);
  await execFileAsync(process.execPath, [CLI, "analyze", join(dir, "app"), "-o", out, "--no-lsp", "--no-git-history", "--stable-output"], {
    env: { ...process.env, CLARIFYDOC_WORKERS: workers },
    maxBuffer: 64 * 1024 * 1024,
  });
  return readFile(join(out, "app", `${HARNESS}.json`), "utf8");
}

describe("harness-crate test folders reach the per-file analysis", () => {
  it("reads a harness file as test code from the task alone (a worker thread's state)", async () => {
    const task = (testDirectories?: readonly string[]): FileTask => ({
      file: { absolutePath: join(dir, "app", HARNESS), relativePath: HARNESS, language: "rust", size: ROUTES.length } as FileTask["file"],
      frameworkIds: [], projectId: "root", outputOpts: { outputDir: join(dir, "unit-out"), pretty: false } as FileTask["outputOpts"],
      verbose: false, projectRoot: join(dir, "app"), tsconfigAliases: new Map(), deferWrite: true,
      ...(testDirectories ? { testDirectories } : {}),
    });
    setProjectTestDirectories([]);
    const production = (await analyzeFileOutcome(task())) as FileResult;
    expect(production.analysis.routes.length).toBeGreaterThan(0);
    setProjectTestDirectories([]);
    const harness = (await analyzeFileOutcome(task(["crates/tests-league"]))) as FileResult;
    expect(harness.analysis.routes).toEqual([]);
  });

  it.skipIf(!WORKER_BUILT)("gives the same per-file JSON pooled and inline, with no route from the harness file", async () => {
    const [inline, pooled] = [await perFileJson("0"), await perFileJson("2")];
    expect((JSON.parse(inline) as FileAnalysis).routes ?? []).toEqual([]);
    expect(pooled).toBe(inline);
  }, 180_000);
});
