/**
 * A chain headed by a call is typed by the function the call links to, not by the last declaration of its name:
 * a function nested in another (or declared later) under the same name does not retype the chain (real-repo FP shape).
 */
import { describe, it, expect } from "vitest";
import { buildSymbolLinks } from "./symbol-linker.js";
import type { FileAnalysis, Language } from "../types/analysis.js";
import { analyzeEach } from "./scan-testkit.js";

async function chainTargets(files: Record<string, string>, language: Language, from: string, call: string): Promise<string[]> {
  const analyses: FileAnalysis[] = await analyzeEach(files, { language });
  return buildSymbolLinks(analyses)
    .filter((l) => l.sourceFile === from && l.callName === call)
    .map((l) => `${l.targetFile}::${l.targetSymbol}`);
}

const CLUBS = "export class Club { train() { return 1; } }\nexport class Player { train() { return 2; } }\n";

describe("a call's result type follows the function it links to", () => {
  it("types a same-file chain head by the top-level function, not a nested namesake declared later", async () => {
    const targets = await chainTargets({
      "club.ts": CLUBS,
      "main.ts": [
        'import { Club, Player } from "./club";',
        "function pick() {",
        "  return new Club();",
        "}",
        "function setup() {",
        "  function pick() {",
        "    return new Player();",
        "  }",
        "  return pick;",
        "}",
        "export function run() {",
        "  pick().train();",
        "}",
        "",
      ].join("\n"),
    }, "typescript", "main.ts", "pick().train");
    expect(targets).toEqual(["club.ts::Club.train"]);
  });

  it("still types a chain inside the function that declares the nested one by the nested one", async () => {
    const targets = await chainTargets({
      "club.ts": CLUBS,
      "main.ts": [
        'import { Club, Player } from "./club";',
        "function pick() {",
        "  return new Club();",
        "}",
        "export function setup() {",
        "  function pick() {",
        "    return new Player();",
        "  }",
        "  pick().train();",
        "}",
        "",
      ].join("\n"),
    }, "typescript", "main.ts", "pick().train");
    expect(targets).toEqual(["club.ts::Player.train"]);
  });

  it("types a Python chain head by the module-level function, not a nested def of the name", async () => {
    const targets = await chainTargets({
      "club.py": "class Club:\n    def train(self):\n        return 1\n\n\nclass Player:\n    def train(self):\n        return 2\n",
      "main.py": [
        "from club import Club, Player",
        "",
        "",
        "def pick():",
        "    return Club()",
        "",
        "",
        "def setup():",
        "    def pick():",
        "        return Player()",
        "    return pick",
        "",
        "",
        "def run():",
        "    pick().train()",
        "",
      ].join("\n"),
    }, "python", "main.py", "pick().train");
    expect(targets).toEqual(["club.py::Club.train"]);
  });
});
