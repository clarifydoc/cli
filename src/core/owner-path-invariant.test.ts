import { describe, it, expect } from "vitest";
import { readdir, readFile, access } from "fs/promises";
import { join } from "path";
import { ownerIndex, bareSymbol, functionIds } from "./owner-paths.js";
import type { FileAnalysis, ProjectAnalysis } from "../types/analysis.js";

/**
 * Invariant: every finished-summary complexity row that names a declaration in a nested file must
 * equal `ownerIndex.functionSymbol` for that declaration. The next unqualified section fails here.
 */

const ROOT = join(import.meta.dirname, "../../../test-output");

async function exists(path: string): Promise<boolean> {
  try { await access(path); return true; } catch { return false; }
}

describe("owner-path invariant over fixture summaries", () => {
  it("complexity symbols of nested files match ownerIndex", async () => {
    if (!(await exists(ROOT))) return;
    const dirs = (await readdir(ROOT)).filter((d) => !d.startsWith("."));
    const misses: string[] = [];
    let checked = 0;
    for (const dir of dirs) {
      const summaryPath = join(ROOT, dir, "project-summary.json");
      const filesDir = join(ROOT, dir, "files");
      if (!(await exists(summaryPath)) || !(await exists(filesDir))) continue;
      const summary = JSON.parse(await readFile(summaryPath, "utf8")) as ProjectAnalysis;
      const analyses = new Map<string, FileAnalysis>();
      for (const name of await readdir(filesDir)) {
        if (!name.endsWith(".json")) continue;
        const a = JSON.parse(await readFile(join(filesDir, name), "utf8")) as FileAnalysis;
        if (a.filePath) analyses.set(a.filePath, a);
      }
      for (const row of summary.complexity ?? []) {
        const a = analyses.get(row.filePath);
        if (!a) continue;
        const ix = ownerIndex(a);
        if (!ix.nested) continue;
        const byLine = new Map(functionIds(a).map((x) => [x.fn.line, x.symbol]));
        for (const f of row.functions) {
          const expected = byLine.get(f.line) ?? ix.functionSymbol(bareSymbol(f.functionName), f.line);
          if (expected !== f.functionName) misses.push(`${dir}/${row.filePath}::${f.functionName} ≠ ${expected}`);
          checked++;
        }
      }
      if (checked > 5000) break;
    }
    expect(misses.slice(0, 15), `${misses.length} misses (checked ${checked})`).toEqual([]);
  }, 180_000);
});
