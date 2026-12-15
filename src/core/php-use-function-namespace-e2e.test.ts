import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";
import type { ProjectAnalysis } from "../types/analysis.js";

/**
 * `use function A\B\f as g` binds `g` to the function `f` of namespace `A\B`, wherever its file sits and whatever it
 * is called; an unqualified call looks in the caller's namespace, then the global one, never in a namespace a
 * `use` names for another function.
 */
const FILES: Record<string, string> = {
  "composer.json": JSON.stringify({ autoload: { "psr-4": { "Club\\": "src/Club/", "League\\": "src/League/", "Lib\\": "src/Lib/" } } }),
  "src/Club/Caller.php": [
    "<?php",
    "namespace Club;",
    "",
    "use function League\\Utils\\format as leagueFormat;",
    "use function League\\Scoring\\tally as countGoals;",
    "",
    "class Caller {",
    "    public function callNoImport() {",
    "        return format('x');",
    "    }",
    "",
    "    public function callImported() {",
    "        return leagueFormat('x', 80);",
    "    }",
    "",
    "    public function callRenamedFile() {",
    "        return countGoals(3);",
    "    }",
    "",
    "    public function callQualified() {",
    "        return \\Lib\\kickOff();",
    "    }",
    "",
    "    public function callIncluded() {",
    "        require_once __DIR__ . '/../Lib/legacy.php';",
    "        return referee_whistle();",
    "    }",
    "}",
    "",
  ].join("\n"),
  "src/Club/Utils/Caller.php": [
    "<?php",
    "namespace Club\\Utils;",
    "",
    "class Caller {",
    "    public function callSameNamespace() {",
    "        return format('x');",
    "    }",
    "}",
    "",
  ].join("\n"),
  "src/Club/Utils/Format.php": "<?php\nnamespace Club\\Utils;\n\nfunction format($s) {\n    return $s;\n}\n",
  "src/League/Utils/Format.php": "<?php\nnamespace League\\Utils;\n\nfunction format($s, $width) {\n    return str_pad($s, $width);\n}\n",
  // The function `League\Scoring\tally` lives in a file named for something else; a namesake file of another namespace is a decoy.
  "src/League/Scoring/Points.php": "<?php\nnamespace League\\Scoring;\n\nfunction tally($goals) {\n    return $goals;\n}\n",
  "src/Club/Scoring/Tally.php": "<?php\nnamespace Club\\Scoring;\n\nfunction tally($goals) {\n    return -$goals;\n}\n",
  "src/Lib/Whistle.php": "<?php\nnamespace Lib;\n\nfunction kickOff() {\n    return 1;\n}\n",
  "src/Lib/legacy.php": "<?php\n\nfunction referee_whistle() {\n    return 2;\n}\n",
};

describe("PHP use function and unqualified calls by namespace", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "clarifydoc-php-use-fn-"));
    const root = join(dir, "app");
    for (const [rel, text] of Object.entries(FILES)) {
      await mkdir(dirname(join(root, rel)), { recursive: true });
      await writeFile(join(root, rel), text);
    }
    await analyze({ projectRoot: root, outputDir: join(dir, "out"), lsp: false, gitHistory: false, stableOutput: true });
    summary = await loadReportSummary(join(dir, "out"));
  }, 120_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const targets = (file: string, symbol: string): string[] =>
    (summary.symbolLinks ?? [])
      .filter((l) => l.sourceFile === file && l.sourceSymbol === symbol)
      .map((l) => `${l.callName} -> ${l.targetFile}:${l.targetLine}`)
      .sort();

  it("an aliased use function links the function of the namespace it names", () => {
    expect(targets("src/Club/Caller.php", "Caller.callImported")).toEqual(["leagueFormat -> src/League/Utils/Format.php:4"]);
  });

  it("an aliased use function finds its function in a file named for something else, not a namesake file of another namespace", () => {
    expect(targets("src/Club/Caller.php", "Caller.callRenamedFile")).toEqual(["countGoals -> src/League/Scoring/Points.php:4"]);
  });

  it("the use function lines reference the functions of the namespaces they name", () => {
    expect(targets("src/Club/Caller.php", "(reference)")).toEqual([
      "countGoals -> src/League/Scoring/Points.php:4",
      "leagueFormat -> src/League/Utils/Format.php:4",
    ]);
  });

  it("an unqualified call with no function in the caller's or the global namespace links nothing", () => {
    expect(targets("src/Club/Caller.php", "Caller.callNoImport")).toEqual([]);
  });

  it("an unqualified call reaches the function of the caller's own namespace", () => {
    expect(targets("src/Club/Utils/Caller.php", "Caller.callSameNamespace")).toEqual(["format -> src/Club/Utils/Format.php:4"]);
  });

  it("a fully qualified call and a function a require puts in scope keep their links", () => {
    expect(targets("src/Club/Caller.php", "Caller.callQualified")).toEqual(["\\Lib\\kickOff -> src/Lib/Whistle.php:4"]);
    expect(targets("src/Club/Caller.php", "Caller.callIncluded")).toEqual(["referee_whistle -> src/Lib/legacy.php:3"]);
  });
});
