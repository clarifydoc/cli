import { describe, it, expect, afterAll } from "vitest";
import { analyzeEach, scanFiles } from "../../core/scan-testkit.js";
import { parseSource } from "../../parsers/parser-manager.js";
import { extractTopLevelCalls } from "./call-graph.js";

/** A script's module-level statements run in order: a name called again on another line is a `<setup>` row of its own. */
type L = { sourceFile: string; sourceSymbol: string; sourceLine: number; callName: string; targetFile: string; targetSymbol: string };

const setupLines = (calls: Array<{ name: string; line: number }> | undefined, name: string): number[] =>
  (calls ?? []).filter((c) => c.name === name).map((c) => c.line);

describe("module-level call rows per line", () => {
  const done: Array<() => Promise<void>> = [];
  afterAll(async () => {
    for (const d of done) await d();
  });

  const python = {
    "league/__init__.py": "",
    "league/officials.py": "def referee(side):\n    return side\n",
    "league/stadium.py": "class Stadium:\n    def referee(self, side):\n        return side\n",
    "league/fixtures.py": [
      "from league.officials import referee",
      "",
      "HOME = referee('home')",
      "print('kickoff')",
      "AWAY = referee('away')",
      "print('halftime')",
      "",
      "",
      "def play():",
      "    referee('a')",
      "    referee('b')",
      "",
    ].join("\n"),
  };

  const php = {
    "officials.php": "<?php\nfunction referee($side) { return $side; }\n",
    "Stadium.php": "<?php\nclass Stadium {\n    public function referee($side) { return $side; }\n}\n",
    "fixtures.php": [
      "<?php",
      "require_once 'officials.php';",
      "$home = referee('home');",
      "$names = array_map('strtoupper', ['a']);",
      "$away = referee('away');",
      "$more = array_map('strtolower', ['b']);",
      "",
      "function play() {",
      "    referee('a');",
      "    referee('b');",
      "}",
      "",
    ].join("\n"),
  };

  it("Python: `<setup>` lists each line calling a name; a function body keeps one row per name", async () => {
    const files = await analyzeEach(python, { language: "python" as never });
    const fixtures = files.find((f) => f.filePath === "league/fixtures.py")!;
    expect(setupLines(fixtures.functions.find((f) => f.name === "<setup>")?.calls, "referee")).toEqual([3, 5]);
    expect(setupLines(fixtures.functions.find((f) => f.name === "<setup>")?.calls, "print")).toEqual([4, 6]);
    expect(setupLines(fixtures.functions.find((f) => f.name === "play")?.calls, "referee")).toEqual([10]);
  });

  it("PHP: `<setup>` lists each line calling a name; a function body keeps one row per name", async () => {
    const files = await analyzeEach(php, { language: "php" as never });
    const fixtures = files.find((f) => f.filePath === "fixtures.php")!;
    expect(setupLines(fixtures.functions.find((f) => f.name === "<setup>")?.calls, "referee")).toEqual([3, 5]);
    expect(setupLines(fixtures.functions.find((f) => f.name === "<setup>")?.calls, "array_map")).toEqual([4, 6]);
    expect(setupLines(fixtures.functions.find((f) => f.name === "play")?.calls, "referee")).toEqual([9]);
  });

  it("the module's link stays one per name, to the imported function and never the method namesake", async () => {
    for (const [files, file, target] of [[python, "league/fixtures.py", "league/officials.py"], [php, "fixtures.php", "officials.php"]] as const) {
      const scan = await scanFiles(files);
      done.push(scan.done);
      const links = ((scan.summary.symbolLinks ?? []) as unknown as L[]).filter((l) => l.sourceFile === file && l.sourceSymbol === "<setup>" && l.callName === "referee");
      expect(links.map((l) => [l.sourceLine, l.targetFile, l.targetSymbol])).toEqual([[3, target, "referee"]]);
    }
  }, 120_000);

  it("one line calling a name twice stays one row; a language that does not ask keeps one row per name", async () => {
    const py = await parseSource("x = referee(referee(1))\ny = referee(2)\n", "python" as never, "match.py");
    expect(extractTopLevelCalls(py, "python" as never).filter((c) => c.name === "referee").map((c) => c.line)).toEqual([1, 2]);
    const ts = await parseSource("const a = referee(1);\nconst b = referee(2);\n", "typescript" as never, "match.ts");
    expect(extractTopLevelCalls(ts, "typescript" as never).filter((c) => c.name === "referee").map((c) => c.line)).toEqual([1]);
  });
});
