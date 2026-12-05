/**
 * A dotted call of an internal name whose last name no file declares is refused before its receiver is walked;
 * a dispatch map's key, which no file declares, still reaches the function the map holds.
 */
import { describe, it, expect } from "vitest";
import { join } from "node:path";
import { buildSymbolLinks } from "./symbol-linker.js";
import type { FileAnalysis, Language } from "../types/analysis.js";
import { analyzeEach } from "./scan-testkit.js";

async function analyzeAll(files: Record<string, string>, language: Language): Promise<FileAnalysis[]> {
  return analyzeEach(files, { language });
}

describe("a dotted call naming nothing the project declares", () => {
  it("links the declared member, refuses the library's, and keeps a dispatch map's key", async () => {
    const analyses = await analyzeAll({
      "src/club.ts": [
        "export class Club {",
        "  sign(): void {}",
        "}",
        "export function signClub(): void {}",
      ].join("\n"),
      "src/desk.ts": [
        'import { Club, signClub } from "./club";',
        "const handlers = { enlist: signClub };",
        "export function run(club: Club, rows: string[]) {",
        "  club.sign();",
        "  club.release();",
        "  rows.join(',');",
        "  handlers.enlist();",
        "}",
      ].join("\n"),
    }, "typescript");
    const links = buildSymbolLinks(analyses)
      .filter((l) => l.sourceFile === "src/desk.ts" && l.sourceSymbol === "run")
      .map((l) => `${l.callName} -> ${l.targetFile}::${l.targetSymbol}`)
      .sort();
    expect(links).toEqual(["club.sign -> src/club.ts::Club.sign", "handlers.enlist -> src/club.ts::signClub"]);
  });
});
