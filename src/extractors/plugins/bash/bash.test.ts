import { describe, it, expect } from "vitest";
import { analyzeFile } from "../../../core/file-analyzer.js";
import { mkdtemp, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import type { FileAnalysis } from "../../../types/analysis.js";

/** Through the real per-file pipeline (tree-sitter parse + every extractor). */
async function analyze(src: string, rel = "scripts/run.sh"): Promise<FileAnalysis> {
  const root = await mkdtemp(join(tmpdir(), "bash-"));
  await mkdir(join(root, dirname(rel)), { recursive: true });
  await writeFile(join(root, rel), src);
  const out = await mkdtemp(join(tmpdir(), "bash-out-"));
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

describe("Bash functions and calls", () => {
  it("reads both function forms and their commands — never builtins or keywords", async () => {
    const a = await analyze([
      "set -euo pipefail",
      "deploy() {",
      "  local env=\"$1\"",
      "  if [[ -z \"$env\" ]] && ! confirm \"go?\"; then return 1; fi",
      "  result=$(get_status \"$env\")",
      "  sudo docker compose up -d",
      "  echo done",
      "}",
      "function rollback { notify ops; }",
      "deploy \"${1:-staging}\"",
    ].join("\n"));
    const fns = Object.fromEntries(a.functions.map((f) => [f.name, f.calls.map((c) => c.name)]));
    expect(fns).toEqual({ "<setup>": ["deploy"], deploy: ["confirm", "get_status", "docker"], rollback: ["notify"] });
    // 1 + the `if` + the `&&` in its condition
    expect(a.complexities?.find((c) => c.functionName === "deploy")?.complexity).toBe(3);
  });
});

describe("Bash imports", () => {
  it("loads sourced files, anchored on the script's directory or not, and records scripts it runs", async () => {
    const a = await analyze([
      'DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"',
      'source "$DIR/../lib/common.sh"',
      '. "$(dirname "$0")/helpers.sh"',
      "source lib/env.sh",
      "./scripts/build.sh --release",
      "bash tools/lint.sh",
      'source "$HOME/.profile"',
    ].join("\n"));
    expect(a.imports.map((i) => `${i.source}${i.executes ? " (run)" : ""}`)).toEqual([
      "../lib/common.sh", "./helpers.sh", "lib/env.sh", "scripts/build.sh (run)", "tools/lint.sh (run)",
    ]);
  });
});

describe("the folder of a script", () => {
  const runs = async (lines: string[]): Promise<string[]> => (await analyze(lines.join("\n"))).imports.map((i) => `${i.source}${i.executes ? " (run)" : ""}`);

  it("is known through a variable, wherever the path stands", async () => {
    expect(await runs([
      'DIR=$(dirname "$0")',
      "$DIR/tools/wash.sh",
      '"$DIR/tools/wax.sh" --all',
      '"${DIR}"/tools/dry.sh',
      "sudo $DIR/tools/park.sh",
      'exec "$DIR/start.sh"',
      '"$(dirname "$0")/stop.sh"',
      '"./tools/tow.sh"',
      'KIT="$DIR/kit.sh"',
      'source "$KIT"',
      '"$KIT" --home',
    ])).toEqual([
      "./tools/wash.sh (run)", "./tools/wax.sh (run)", "./tools/dry.sh (run)", "./tools/park.sh (run)", "./start.sh (run)", "./stop.sh (run)", "tools/tow.sh (run)",
      "./kit.sh", "./kit.sh (run)",
    ]);
  });

  it("is known in each way to write it, and so is a folder that is named from it", async () => {
    const spelled = ['$(cd -- "$(dirname -- "$0")" && pwd)', '$( cd "$( dirname "${BASH_SOURCE[0]:-$0}" )" >/dev/null 2>&1 && pwd )', "$(cd -P -- $(dirname $BASH_SOURCE) &> /dev/null; pwd -P)", '"${BASH_SOURCE%/*}"', "${0%/*}"];
    for (const folder of spelled) expect(await runs([`HERE=${folder}`, "$HERE/wash.sh"]), folder).toEqual(["./wash.sh (run)"]);
    expect(await runs([
      'ROOT="$(cd "$(dirname "$0")/../.." && pwd)"',
      'KITS="$ROOT/kits/"',
      'HOME_KITS="$(cd "$KITS/home" && pwd)"',
      '"$ROOT/tools/wash.sh"',
      ". $KITS/fold.sh",
      "$HOME_KITS/iron.sh",
    ])).toEqual(["../../tools/wash.sh (run)", "../../kits/fold.sh", "../../kits/home/iron.sh (run)"]);
  });

  it("is not that of a file it is given, nor a folder that is not known", async () => {
    expect(await runs([
      'CAR=$(cd "$(dirname "$1")" && pwd)',
      'TEAM=$(cd "$(dirname "$BADGE")" && pwd)',
      'LAP="$(dirname "$0")/$1"',
      "$CAR/wash.sh", "$TEAM/wash.sh", "$LAP/wash.sh", "$GARAGE/wash.sh", 'source "$CAR/kit.sh"',
      'DIR=$(dirname "$0")',
      "DIR=/opt/garage",
      "$DIR/wash.sh",
      "sudo apt install wash",
      "$DIR",
    ])).toEqual([]);
  });

  it("is not changed by what is set for one command alone", async () => {
    expect(await runs(['DIR=$(dirname "$0")', "DIR=/opt/garage tidy", "$DIR/wash.sh", 'KITS="$DIR/kits" tidy', "$KITS/fold.sh"])).toEqual(["./wash.sh (run)"]);
  });

  it("stays known when it is written again from itself", async () => {
    expect(await runs(["DIR=$(dirname $0)", 'DIR="$(readlink -f "$DIR")"', "$DIR/wash.sh"])).toEqual(["./wash.sh (run)"]);
  });
});

describe("the comment below #!", () => {
  it("is the doc of a function without that line", async () => {
    const doc = async (lines: string[]): Promise<string | undefined> => (await analyze(lines.join("\n"))).functions[0]!.doc;
    expect(await doc(["#!/bin/bash", "# Says which club plays.", "kick_off() { play; }"])).toBe("Says which club plays.");
    expect(await doc(["#!/usr/bin/env bash", "kick_off() { play; }"])).toBeUndefined();
    expect(await doc(["", "#!home", "# and away.", "kick_off() { play; }"])).toBe("home and away.");
  });
});

describe("Bash data access", () => {
  it("reads HTTP clients, a URL's base variable kept apart", async () => {
    const a = await analyze([
      'curl -sf -X POST "$API_URL/api/releases/$env"',
      'curl -d "{}" "${HOOK_URL:-http://x}/services/hooks"',
      "wget --post-data='x=1' https://example.com/api/form",
      "http PUT localhost:3000/api/items name=x",
      "curl -I https://example.com/health",
    ].join("\n"));
    expect(a.dataSources.map((d) => `${d.name}${d.baseEnv ? ` (${d.baseEnv})` : ""}`)).toEqual([
      "POST /api/releases/{env} (API_URL)",
      "POST /services/hooks (HOOK_URL)",
      "POST https://example.com/api/form",
      "HEAD https://example.com/health",
    ]);
  });

  it("skips the value of a flag that takes one", async () => {
    const a = await analyze([
      'curl -s -o /dev/null -w "%{http_code}" -H "Accept: application/json" "$API/api/health"',
      "wget -O /tmp/out.json https://example.com/api/export",
      "curl -O https://example.com/files/a.tgz",
    ].join("\n"));
    expect(a.dataSources.map((d) => d.name)).toEqual([
      "GET /api/health",
      "GET https://example.com/api/export",
      "GET https://example.com/files/a.tgz",
    ]);
  });

  it("reads SQL given to database clients — operands, here-documents, through docker — and no prose", async () => {
    const a = await analyze([
      'psql "$DATABASE_URL" -c "INSERT INTO deploys (env) VALUES (\'prod\')"',
      "cat <<SQL | sqlite3 cache.db",
      "DELETE FROM sessions WHERE expired = 1;",
      "UPDATE stats SET n = 0;",
      "SQL",
      'docker exec db mysql -e "SELECT id FROM cars"',
      'echo "Select a file from disk"',
      'psql -c "Select a file from disk"',
      'psql -c "select name from clubs"',
      "psql <<SQL",
      'UPDATE "Players" SET cups = 1;',
      "SQL",
      'psql -c "DELETE FROM \\"Laps\\""',
    ].join("\n"));
    expect(a.dataSources.map((d) => `${d.name} ${d.entity}@${d.line}`)).toEqual([
      "INSERT INTO deploys@1", "DELETE FROM sessions@3", "UPDATE stats@4", "SELECT cars@6", "SELECT clubs@9", "UPDATE Players@11", "DELETE FROM Laps@13",
    ]);
  });
});
