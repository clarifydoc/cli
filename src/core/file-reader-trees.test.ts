/** A file of a language with a grammar comes out of its module in Rust as it comes out of TypeScript, to the byte. */
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { manifestFor } from "../extractors/registry.js";
import { getLanguageForFile } from "../parsers/language-map.js";
import type { FileAnalysis } from "../types/analysis.js";
import { takeEngineDifferences } from "./engine-switch.js";
import { analyzeFileOutcome, type FileTask } from "./file-analyzer.js";
import { hasNativeModule } from "./native-module.js";

/** The modules that were opened, and whether the unit `files` was loaded. */
const { opened, unit } = vi.hoisted(() => ({ opened: new Set<string>(), unit: { isLoaded: false } }));
vi.mock("./regex-file.js", (original) => {
  unit.isLoaded = true;
  return original();
});
vi.mock("./native-module.js", async (original) => {
  const real = await original<typeof import("./native-module.js")>();
  const nativeInstance = (...given: Parameters<typeof real.nativeInstance>) => {
    opened.add(given[0]);
    return real.nativeInstance(...given);
  };
  return { ...real, nativeInstance };
});

/** The files of a project, those that are read by a grammar and those that they name. */
const FILES: Record<string, string> = {
  "garage/kickoff.sh": [
    "#!/bin/bash", "", "# Kicks the match off. Then more.", "# @param none", "kickoff() {", "  sudo -u coach docker ps; env CUP=1 make -s", '  echo "$(whistle)" | tee log', "  if away && home || draw; then", "    for club in a b; do (while rain; do wait_for \"$club\"; done); done",
    "  elif [[ -n $x ]]; then case $x in a) shoot;; b|c) pass;; esac", "  fi", "  inner() { throw_in; }", "}", "function rest ( halftime )", 'swap() { :; } > "$(target)"', "Club.find; kit.map; 🏆 \"é\"; go-far", "",
  ].join("\n"),
  "garage/imports.sh": 'DIR=$(cd "$(dirname "$0")" && pwd)\nsource "$DIR/lib/kit.sh"\n. ./lines.sh\nsource pitch/goal.sh\nsource ./\nsource /etc/profile\nbash tidy.sh\n./run/away.sh a\nsource pitch/goal.sh\nsource vue/x.sh\n',
  "garage/requests.sh": 'curl -X POST -d x "$API_URL/clubs/$ID"\nwget --method=delete https://league.example/a\nhttp PUT /b\ncurl -sS "${api:-http://x}/v1/${B}"\n',
  "garage/statements.sh": 'psql -c "SELECT * FROM clubs JOIN players ON 1 = 1; DELETE FROM kits"\ncat <<SQL | mysql -e "INSERT INTO shirts VALUES (1)"\nUPDATE clubs\n  SET a = 1;\nSELECT 1 FROM kits k, shirts;\nSQL\nsqlite3 x.db "CALL train(1)"\n',
  "garage/handed.sh": 'source <<< "$kit" ./kit.sh\nbash <<< "x" tidy.sh\ncat <<EOF\nSELECT * FROM fans\nEOF\nmysql -e "x"\n',
  "garage/broken.sh": "pass\nfor (( ;;\nkickoff() {\n",
  "garage/broken-letters.sh": 'pass "é🏆"\nfor (( ;; é "🏆"\nkickoff() {\n',
  "garage/broken-twice.sh": "f() ) ",
  "garage/line-ends.sh": "a() {\r\n  b\r\n}\r\nsource kit.sh\r\nc\rd\n",
  "garage/secret.sh": "api_key='Zx81kPq0vLw3TnB7'\n# TODO: tidy the pitch\neval \"$1\"\n",
  "garage/empty.sh": "",
  "garage/marked.sh": "\ufeffkickoff\n",
  "tests/kit_test.sh": "kickoff() { pass; }\nkickoff\n",
  "tests/club.bats": 'load kit\nload "tools.sh"\nsetup() { wash; }\n@test "parks  the \\"club\\"" {\n  A=1 run -1 club-park a\n  run ./bin/table\n  club-sell\n  run kickoff\n  run wash\n}\n\t@test \'é\' { pass; }\n@test "" { pass; }\ncat <<\'EOF\'\n@test "none" {\nEOF\n',
  "tests/kit.bash": 'PATH="${BATS_TEST_DIRNAME}/../libexec:$PATH"\nwash() { :; }\n',
  "tests/tools.sh": "PATH=$BATS_TEST_DIRNAME/bin:$PATH\n",
  "tests/over.bats": 'PATH="$BATS_TEST_DIRNAME/../../clarifydoc-trees/libexec:$PATH"\n@test "a" {\n  run club-park\n}\n',
  "tests/own.bats": '@test "a" {\n  pass() { :; }\n  PATH="$BATS_TEST_DIRNAME/../libexec:$PATH"\n}\n@test "b" {\n  run club-park\n}\n',
  "tests/bin/kickoff": "#!/bin/sh\n",
  "libexec/club-park": "#!/bin/sh\n",
  "libexec/club-sell": "#!/bin/sh\n",
  "libexec/wash": "#!/bin/sh\n",
};
const ROOT = join(tmpdir(), "clarifydoc-trees");
for (const [path, text] of Object.entries(FILES)) {
  mkdirSync(dirname(join(ROOT, path)), { recursive: true });
  writeFileSync(join(ROOT, path), text);
}
const read = Object.keys(FILES).filter((path) => manifestFor(getLanguageForFile(path)!)?.readInRust);

/** The JSON of a file, as a run with this engine has it. */
async function json(engine: string, path: string, further: Partial<FileTask> = {}): Promise<string> {
  vi.stubEnv("CLARIFYDOC_ENGINE", engine);
  const outcome = await analyzeFileOutcome({
    file: { absolutePath: join(ROOT, path), relativePath: path, language: getLanguageForFile(path)! },
    frameworkIds: [], projectId: "league", outputOpts: { outputDir: join(ROOT, "none"), pretty: false }, verbose: false, projectRoot: ROOT, deferWrite: true, testDirectories: ["drills"],
    tsconfigAliases: new Map([["pitch/*", [join(ROOT, "a/pitch/*")]]]),
    ...further,
  });
  if (!outcome || "skipped" in outcome || !outcome.json) throw new Error(`${path} is not read`);
  const text = new TextDecoder().decode(outcome.json);
  // What is in memory is what is written.
  expect(JSON.parse(text)).toEqual(JSON.parse(JSON.stringify(outcome.analysis)));
  return text;
}

// The first of the tests: what is loaded stays.
it("a run in TypeScript alone loads nothing of the unit, unless it writes the calls down", async () => {
  const plain = await json("", "garage/kickoff.sh");
  expect(unit.isLoaded).toBe(false);
  const folder = mkdtempSync(join(tmpdir(), "clarifydoc-calls-"));
  vi.stubEnv("CLARIFYDOC_RECORD_SEAM", folder);
  expect(await json("ts", "garage/kickoff.sh")).toBe(plain);
  vi.unstubAllEnvs();
  expect(readdirSync(join(folder, "files")).length).toBe(1);
});

describe("the languages whose grammar is in a module in Rust", () => {
  beforeEach((context) => context.skip(!hasNativeModule("file-bash"), "native/file-bash.wasm is not built: node scripts/build-engine.mjs"));
  afterEach(() => {
    vi.unstubAllEnvs();
    takeEngineDifferences();
  });

  it.each(read)("give the bytes of the TypeScript for %s", async (path) => {
    const warn = vi.spyOn(console, "warn");
    for (const pretty of [false, true]) {
      const layout = { outputOpts: { outputDir: join(ROOT, "none"), pretty } };
      const ts = await json("ts", path, layout);
      expect(await json("rust", path, layout)).toBe(ts);
      expect(await json("both", path, layout)).toBe(ts);
    }
    expect(warn).not.toHaveBeenCalled();
    expect(opened).toContain(manifestFor(getLanguageForFile(path)!)!.readInRust);
    warn.mockRestore();
  });

  it("find something of each kind in these files", async () => {
    const all = new Map<string, FileAnalysis>();
    for (const path of read) all.set(path, JSON.parse(await json("rust", path)) as FileAnalysis);
    const of = (path: string) => all.get(path)!;
    expect(of("garage/kickoff.sh").functions.map(({ name, doc }) => [name, doc])).toEqual([["<setup>", undefined], ["kickoff", "Kicks the match off."], ["inner", undefined], ["rest", undefined], ["swap", undefined]]);
    expect(of("garage/kickoff.sh").complexities![0]!.complexity).toBeGreaterThan(6);
    // A name that the project gives a file comes from here, and the module is asked again with it.
    expect(of("garage/imports.sh").imports.map(({ source, rewritten }) => (rewritten ? `=${source}` : source))).toEqual(["./lib/kit.sh", "lines.sh", "=a/pitch/goal.sh", "tidy.sh", "run/away.sh", "=a/pitch/goal.sh", "vue/x.sh"]);
    expect(of("garage/requests.sh").dataSources.map(({ name }) => name)).toEqual(["POST /clubs/{ID}", "DELETE https://league.example/a", "PUT /b", "GET /v1/{B}"]);
    expect(of("garage/statements.sh").dataSources.length).toBeGreaterThan(5);
    expect(of("garage/broken.sh").parseErrors!.nodes).toBeGreaterThan(0);
    expect(of("garage/secret.sh").securityIssues!.map(({ category }) => category)).toContain("hardcoded-secret");
    // An error in an error is part of it, and a letter counts as many units as JavaScript gives it.
    expect(of("garage/broken-letters.sh").parseErrors).toEqual({ nodes: 1, missing: 0, ratio: 0.975 });
    expect(of("garage/broken-twice.sh").parseErrors!.nodes).toBe(1);
    expect(of("garage/handed.sh").imports.map(({ source }) => source)).toEqual(["kit.sh", "tidy.sh"]);
    expect(of("garage/handed.sh").dataSources).toEqual([]);
    const test = of("tests/club.bats");
    expect(test.functions.flatMap(({ testCase }) => (testCase ? [testCase.title] : []))).toEqual(["setup", 'parks the "club"', "é"]);
    expect(test.imports.filter(({ executes }) => executes).map(({ source }) => source)).toEqual(["libexec/club-park", "bin/table", "libexec/club-sell", "tests/bin/kickoff"]);
    expect(of("tests/own.bats").imports).toEqual([]);
    expect(of("tests/over.bats").imports.map(({ source }) => source)).toEqual(["libexec/club-park"]);
  });
});
