/**
 * Vitest global setup, once per run: gives the tests a temp folder of their own and removes it at the end.
 *
 * Tests analyze projects they write below `os.tmpdir()`, and an analysis lists the folders around its project. What
 * earlier runs left there made every analysis slower, until tests ran into their time limit.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** What `os.tmpdir()` reads: the first on macOS and Linux, the others on Windows. */
const VARIABLES = ["TMPDIR", "TEMP", "TMP"];

export default function ownTempFolder(): () => void {
  const folder = mkdtempSync(join(tmpdir(), "clarifydoc-tests-"));
  const before = VARIABLES.map((name) => [name, process.env[name]] as const);
  for (const name of VARIABLES) process.env[name] = folder;
  return () => {
    for (const [name, value] of before) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    try {
      rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      // A process a test started may still write here. What is left costs the next run one entry, not a failure.
    }
  };
}
