import { describe, it, expect } from "vitest";
import { analyzeFile } from "../../../core/file-analyzer.js";
import { isTestFile } from "../../../core/test-file-detector.js";
import { mkdtemp, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import type { FileAnalysis } from "../../../types/analysis.js";

async function analyze(src: string, rel: string): Promise<FileAnalysis> {
  const root = await mkdtemp(join(tmpdir(), "bats-"));
  await mkdir(join(root, dirname(rel)), { recursive: true });
  await writeFile(join(root, rel), src);
  const out = await mkdtemp(join(tmpdir(), "bats-out-"));
  const result = await analyzeFile({
    file: { absolutePath: join(root, rel), relativePath: rel, language: "bash" },
    frameworkIds: [],
    projectId: "root",
    outputOpts: { outputDir: out, pretty: false },
    verbose: false,
    projectRoot: root,
    tsconfigAliases: new Map(),
  } as never);
  return result!.analysis;
}

const SPEC = [
  "#!/usr/bin/env bats",
  "",
  "load helper",
  'source "${BATS_TEST_DIRNAME}/../lib/club.sh"',
  "",
  "setup() {",
  "  prepare_pitch",
  "}",
  "",
  '@test "parks the club" {',
  "  run club_park",
  '  [ "$status" -eq 0 ]',
  "}",
  "",
  '@test "prints the table" {',
  "  run -0 ./bin/league-table --all",
  "}",
  "",
  "@test 'reads the fixture' {",
  '  run "${BATS_TEST_DIRNAME}/../bin/referee" 3',
  "}",
].join("\n");

describe("bats tests as functions", () => {
  it("makes each @test a case named by its title, setup a hook, and run's command the call", async () => {
    const a = await analyze(SPEC, "test/club.bats");
    const rows = a.functions.map((f) => [f.name, f.testCase?.kind, f.calls.map((c) => c.name)]);
    expect(rows).toEqual([
      ["setup", "hook", ["prepare_pitch"]],
      ["parks the club", "case", ["club_park"]],
      ["prints the table", "case", []],
      ["reads the fixture", "case", []],
    ]);
    expect(a.functions[1]).toMatchObject({ line: 10, endLine: 13, testCase: { title: "parks the club", path: [], kind: "case" } });
  });

  it("reads load as a source of the helper, and a run by a path as a script it executes", async () => {
    const a = await analyze(SPEC, "test/club.bats");
    expect(a.imports.map((i) => [i.source, i.executes ?? false])).toEqual([
      ["./helper.bash", false],
      ["../lib/club.sh", false],
      ["bin/league-table", true],
      ["../bin/referee", true],
    ]);
  });

  it("is a test file, and a helper without @test marks nothing", async () => {
    expect(isTestFile("test/club.bats", "bash")).toBe(true);
    const helper = await analyze("load_helper() {\n  run club_park\n}\nsetup() { :; }\n", "test/helper.bash");
    expect(helper.functions.map((f) => f.testCase)).toEqual([undefined, undefined]);
    expect(helper.functions[0]!.calls.map((c) => c.name)).toEqual(["run", "club_park"].slice(0, 1));
  });

  it("leaves run and load in a plain script alone", async () => {
    const a = await analyze("go() {\n  run club_park\n  load pitch\n}\n", "scripts/go.sh");
    expect(a.functions[0]!.calls.map((c) => c.name)).toEqual(["run", "load"]);
  });

  it("leaves a heredoc body alone", async () => {
    const a = await analyze(['@test "writes a helper" {', "  cat > helper.bats <<'EOF'", '@test "inner" {', "  run club_park", "EOF", "  club_park", "}"].join("\n"), "test/gen.bats");
    expect(a.functions.map((f) => f.name)).toEqual(["writes a helper"]);
    expect(a.imports).toEqual([]);
  });
});
