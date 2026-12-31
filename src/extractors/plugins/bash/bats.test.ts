import { describe, it, expect } from "vitest";
import { analyzeFile } from "../../../core/file-analyzer.js";
import { batsSource } from "./bats.js";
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

/** A project on disk: every file written, the first one analyzed (a bats file reads its helper and `PATH` folders). */
async function analyzeIn(files: Record<string, string>, rel: string): Promise<FileAnalysis> {
  const root = await mkdtemp(join(tmpdir(), "bats-path-"));
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(root, dirname(path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
  const out = await mkdtemp(join(tmpdir(), "bats-path-out-"));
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

describe("a bats command found through PATH", () => {
  const SCRIPT = "#!/usr/bin/env bash\necho parked\n";
  const HELPER = 'setup() {\n  PATH="${BATS_TEST_DIRNAME}/../libexec:$PATH"\n  export PATH\n}\nref_whistle() { :; }\n';
  const TEST = [
    "load helper",
    "",
    '@test "parks the car" {',
    "  run car-park --all",
    "  car-wash",
    "  run git status",
    "  run ls",
    "  run ref_whistle",
    "}",
  ].join("\n");
  const FILES = {
    "test/club.bats": TEST,
    "test/helper.bash": HELPER,
    "libexec/car-park": SCRIPT,
    "libexec/car-wash": SCRIPT,
    "libexec/git": SCRIPT.replace("parked", "shadow"),
    "libexec/ref_whistle": SCRIPT,
  };

  it("is an executes import of the script in a folder the loaded helper puts on the PATH", async () => {
    const a = await analyzeIn(FILES, "test/club.bats");
    const runs = a.imports.filter((i) => i.executes).map((i) => [i.source, i.line]);
    expect(runs).toContainEqual(["libexec/car-park", 4]);
    expect(runs).toContainEqual(["libexec/car-wash", 5]);
    // the call stays a call of the test as well
    expect(a.functions[0]!.calls.map((c) => c.name)).toContain("car-park");
  });

  it("leaves a function the test defines alone, and a name no PATH folder holds", async () => {
    const a = await analyzeIn({ ...FILES, "test/club.bats": `${TEST}\nref_whistle() { :; }\n`, "test/helper.bash": HELPER }, "test/club.bats");
    const sources = a.imports.filter((i) => i.executes).map((i) => i.source);
    expect(sources).not.toContain("libexec/ref_whistle");
    expect(sources).not.toContain("libexec/ls");
  });

  it("reads nothing when no folder is stated, a folder spelled through another variable or one outside the root", async () => {
    const bare = await analyzeIn({ ...FILES, "test/helper.bash": "setup() { :; }\n" }, "test/club.bats");
    expect(bare.imports.some((i) => i.executes)).toBe(false);
    const other = await analyzeIn({ ...FILES, "test/helper.bash": 'setup() {\n  PATH="${CAR_DIR}/libexec:$PATH"\n}\n' }, "test/club.bats");
    expect(other.imports.some((i) => i.executes)).toBe(false);
    const out = await analyzeIn({ ...FILES, "test/helper.bash": 'setup() {\n  PATH="${BATS_TEST_DIRNAME}/../../../libexec:$PATH"\n}\n' }, "test/club.bats");
    expect(out.imports.some((i) => i.executes)).toBe(false);
  });

  it("is found from a test in the root of the project, below that and beside the test", async () => {
    const test = (folder: string): string => `PATH="\${BATS_TEST_DIRNAME}${folder}:$PATH"\n@test "parks" {\n  run car-park\n}\n`;
    for (const [folder, script] of [["/bin", "bin/car-park"], ["", "car-park"]] as const) {
      const a = await analyzeIn({ "club.bats": test(folder), [script]: SCRIPT }, "club.bats");
      expect(a.imports.filter((i) => i.executes).map((i) => i.source)).toEqual([script]);
    }
  });

  it("starts again at a PATH that drops the old value, and puts a later folder first", async () => {
    const reset = await analyzeIn({ ...FILES, "test/helper.bash": 'setup() {\n  PATH="${BATS_TEST_DIRNAME}/../libexec:$PATH"\n  PATH=/usr/bin:/bin\n}\n' }, "test/club.bats");
    expect(reset.imports.some((i) => i.executes)).toBe(false);
    const first = await analyzeIn(
      { ...FILES, "test/helper.bash": 'setup() {\n  PATH="${BATS_TEST_DIRNAME}/../libexec:$PATH"\n  PATH="${BATS_TEST_DIRNAME}/libexec:$PATH"\n}\n', "test/libexec/car-park": SCRIPT },
      "test/club.bats",
    );
    expect(first.imports.filter((i) => i.executes).map((i) => i.source)).toContain("test/libexec/car-park");
  });
});

describe("a PATH written inside one test", () => {
  it("is that test's own and leaves the folders of the file alone", async () => {
    const own = ["load helper", "", '@test "parks" {', '  export PATH="/usr/bin:/bin"', "  run car-park", "}", "", '@test "washes" {', "  run car-wash", "}"].join("\n");
    const a = await analyzeIn(
      {
        "test/club.bats": own,
        "test/helper.bash": 'setup() {\n  PATH="${BATS_TEST_DIRNAME}/../libexec:$PATH"\n}\n',
        "libexec/car-park": "#!/usr/bin/env bash\n:\n",
        "libexec/car-wash": "#!/usr/bin/env bash\n:\n",
      },
      "test/club.bats",
    );
    expect(a.imports.filter((i) => i.executes).map((i) => i.source)).toEqual(["libexec/car-park", "libexec/car-wash"]);
  });
});

describe("a run with the environment set in front", () => {
  it("is the command, with the script it finds through PATH", async () => {
    const a = await analyzeIn(
      {
        "test/club.bats": 'load helper\n\n@test "parks" {\n  CAR_COLOUR=red CAR_NAME="old car" run car-park now\n}\n',
        "test/helper.bash": 'setup() {\n  PATH="${BATS_TEST_DIRNAME}/../libexec:$PATH"\n}\n',
        "libexec/car-park": "#!/usr/bin/env bash\n:\n",
      },
      "test/club.bats",
    );
    expect(a.imports.filter((i) => i.executes).map((i) => [i.source, i.line])).toEqual([["libexec/car-park", 4]]);
    expect(a.functions[0]!.calls.map((c) => [c.name, c.line])).toEqual([["car-park", 4]]);
  });
});

describe("long lines are read once", () => {
  it("a whitespace run, a long list of assignments or many lines before a run cost no more than a line each", () => {
    const spaces = " ".repeat(100_000);
    const lines = [`${spaces}x`, `${spaces}run`, `${"A=1 ".repeat(25_000)}x`, `${"\t".repeat(100_000)}run car`, ...Array.from({ length: 20_000 }, () => "  A=1 run car-park")];
    const start = Date.now();
    batsSource(lines.join("\n"));
    expect(Date.now() - start).toBeLessThan(1500);
  });
});

describe("a PATH folder's files that are not analyzed scripts", () => {
  const HELPER = 'setup() {\n  PATH="${BATS_TEST_DIRNAME}/../libexec:$PATH"\n}\n';
  const TEST = 'load helper\n\n@test "parks" {\n  run car-notes\n  run car-park\n  run car-wash\n}\n';
  it("link no import to a data file, and leave an alias alone", async () => {
    const a = await analyzeIn(
      {
        "test/club.bats": `alias car-wash=true\n${TEST}`,
        "test/helper.bash": HELPER,
        "libexec/car-notes": "just data\n",
        "libexec/car-park": "#!/usr/bin/env bash\n:\n",
        "libexec/car-wash": "#!/usr/bin/env bash\n:\n",
      },
      "test/club.bats",
    );
    expect(a.imports.filter((i) => i.executes).map((i) => i.source)).toEqual(["libexec/car-park"]);
  });
  it("link a script of another language that discovery reads", async () => {
    const a = await analyzeIn(
      { "test/club.bats": TEST, "test/helper.bash": HELPER, "libexec/car-park": "#!/usr/bin/env python3\nprint(1)\n" },
      "test/club.bats",
    );
    expect(a.imports.filter((i) => i.executes).map((i) => i.source)).toEqual(["libexec/car-park"]);
  });
});

