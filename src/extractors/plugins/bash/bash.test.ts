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

describe("a variable for the folder of a script", () => {
  const loads = async (...lines: string[]): Promise<string> => (await analyze(lines.join("\n"))).imports.map((i) => i.source).join(" ");

  it("keeps it where another value is set only in a rare case, or for a part of the script", async () => {
    const kept = [
      'if [[ ! -d "$DIR" ]]; then DIR="$PWD"; fi', 'if [ -n "$1" ]; then DIR="$1"; fi', '[ -d "$DIR" ] || DIR=/opt', "case $1 in a) DIR=/opt ;; esac",
      "pack() { local DIR=/tmp; }", "pack() { local DIR; DIR=..; }", "( DIR=/tmp; wash )", "X=$(DIR=/tmp; wash)", "wash <(DIR=/tmp; wash)", "while wash; do DIR=$(pwd); done",
    ];
    for (const set of kept) expect(await loads('DIR="${BASH_SOURCE%/*}"', set, '. "$DIR/kit.sh"'), set).toBe("./kit.sh");
  });

  it("loses it where the script always sets another value, and where the folder is another one in each way", async () => {
    const lost = [
      "DIR=/opt", "if wash; then DIR=/opt; else DIR=/srv; fi", "for DIR in /opt/*; do wash; done", "read -r DIR", "unset DIR", "DIR+=s", "DIR=${DIR_HOME:-/opt}",
      "while wash; do DIR=$(dirname $DIR); done", "pack() { DIR=${DIR%/*}; }",
    ];
    for (const set of lost) expect(await loads('DIR="${BASH_SOURCE%/*}"', set, '. "$DIR/kit.sh"'), set).toBe("");
    expect(await loads("DIR=${0%/*}", "if wash; then DIR=/opt; $DIR/a.sh; else $DIR/b.sh; fi")).toBe("./b.sh");
  });

  it("keeps a folder that is only written in another way", async () => {
    const sames = [
      'KITS="$(realpath "$KITS")"', 'KITS="$(cd "$KITS" && pwd)" || exit 1', "KITS=$KITS/", 'KITS="${KITS%/}"', "KITS=`cd $KITS && pwd`", 'KITS=$(cd "$KITS" || exit 1; pwd)',
      'KITS=$( cd "$KITS" || exit ; pwd -P )', 'KITS=$(cd "$KITS" >/dev/null 2>&1 || return 1; pwd || exit 1)',
    ];
    for (const same of sames) {
      for (const set of [same, `if wash; then ${same}; fi`, `if wash; then ${same}; else KITS=$KITS/; fi`, `for k in a b; do ${same}; done`, `case "$KITS" in /*) ;; *) ${same} ;; esac`, `wash && ${same}`]) {
        expect(await loads('KITS="$(dirname "$0")/kits"', set, 'source "$KITS/fold.sh"', '"$KITS/wash.sh"'), set).toBe("./kits/fold.sh ./kits/wash.sh");
      }
    }
    expect(await loads('ROOT="${0%/*}/.."', 'if [ -d "$ROOT" ]; then ROOT="$(cd "$ROOT" && pwd)"; fi', '. "$ROOT/kit.sh"')).toBe("../kit.sh");
    expect(await loads("SELF=$0", 'if [ -L "$0" ]; then SELF=$(readlink -f "$0"); fi', '. "$(dirname "$SELF")/kit.sh"')).toBe("./kit.sh");
    expect(await loads("DIR=${0%/*}", "case $DIR in */) ;; *) DIR=$DIR/ ;; esac", ". ${DIR}kit.sh")).toBe("./kit.sh");
    expect(await loads("DIR=${0%/*}/..", "if wash; then DIR=${0%/*}/kits; fi", ". $DIR/kit.sh")).toBe("");
  });

  it("is that of the script where all of `BASH_SOURCE` is named, and where the command stands in backticks", async () => {
    for (const own of ['$(dirname "${BASH_SOURCE[@]}")', '$(cd "$(dirname "${BASH_SOURCE[*]}")" && pwd)', "`dirname $0`", '`cd "$(dirname "$0")" && pwd`']) {
      expect(await loads(`DIR=${own}`, '. "$DIR/kit.sh"'), own).toBe("./kit.sh");
    }
    expect(await loads(". `dirname $0`/kit.sh", "`dirname $0`/wash.sh", ". `dirname $0)/none.sh")).toBe("./kit.sh ./wash.sh");
  });

  it("is what the commands before it in a chain made it", async () => {
    const chain = (...lines: string[]) => loads('DIR=$(dirname "$0")', ...lines);
    expect(await chain('[ -d /opt/league ] && DIR=/opt/league && . "$DIR/none.sh"', '. "$DIR/kit.sh"')).toBe("./kit.sh");
    expect(await chain('wash && dry && # shine', 'DIR=/opt && dry && . "$DIR/none.sh" && . "$DIR/none.sh" || . "$DIR/kit.sh"')).toBe("./kit.sh");
    expect(await chain('wash || DIR=/opt && . "$DIR/kit.sh"')).toBe("./kit.sh");
    expect(await chain('wash && DIR=$DIR/kits && . "$DIR/kit.sh"', '. "$DIR/none.sh"')).toBe("./kits/kit.sh");
  });

  it("loses it behind a case that sets another value whatever comes", async () => {
    const behind = (cases: string) => loads("DIR=${0%/*}", `case $1 in ${cases} esac`, '. "$DIR/kit.sh"');
    for (const all of ["a) DIR=/opt ;; *) DIR=/srv ;;", "*) DIR=/opt ;;", "a) DIR=/opt ;; b|*) DIR=/srv ;;", "(*) DIR=/opt ;;"]) expect(await behind(all), all).toBe("");
    for (const some of ["a) DIR=/opt ;; b) DIR=/srv ;;", "a) DIR=/opt ;; *) wash ;;", 'a) DIR=/opt ;; "*") DIR=/srv ;;']) expect(await behind(some), some).toBe("./kit.sh");
    expect(await behind("a) DIR=$DIR/kits ;; *) DIR=$DIR/kits/ ;;")).toBe("./kits/kit.sh");
  });

  it("is run by a shell through a variable for the file", async () => {
    expect(await loads("DIR=${0%/*}", 'SCRIPT="$DIR/wash.sh"', 'bash "$SCRIPT"', "sh $SCRIPT --fast", 'bash "$DIR"', 'bash "$1"', "bash $0", "bash tools/dry.sh")).toBe("./wash.sh ./wash.sh tools/dry.sh");
  });

  it("is found through a variable for the script itself", async () => {
    expect(await loads("SCRIPT=$0", 'DIR=$(cd "$(dirname "$SCRIPT")" && pwd)', 'source "$DIR/kit.sh"')).toBe("./kit.sh");
    expect(await loads(
      'FILE="${BASH_SOURCE[0]}"', 'while [ -h "$FILE" ]; do', '  DIR=$(cd -P "$(dirname "$FILE")" && pwd)', '  FILE=$(readlink "$FILE")', '  [[ $FILE != /* ]] && FILE="$DIR/$FILE"', "done",
      'DIR=$(cd -P "$(dirname "$FILE")" && pwd)', 'source "$DIR/kit.sh"',
    )).toBe("./kit.sh");
    expect(await loads("SCRIPT=$1", 'DIR=$(dirname "$SCRIPT")', 'source "$DIR/kit.sh"', "source $0")).toBe("");
  });

  it("is told by its level, or not at all", async () => {
    const of = (folder: string) => loads(`DIR=${folder}`, ". $DIR/kit.sh");
    for (const up of ['$(dirname "${0%/*}")', '$(dirname "$(dirname "$0")")', '$(dirname "$(cd "$(dirname "$0")" && pwd)")', "$(dirname $0)\nDIR=$(dirname $DIR)", "${0%/*}\nDIR=${DIR%/*}"]) expect(await of(up), up).toBe("../kit.sh");
    expect(await of("$(dirname $(cd ${0%/*}/../.. && pwd))")).toBe("../../../kit.sh");
    expect(await of("${0%/*}\nDIR+=/kits")).toBe("./kits/kit.sh");
    // What a folder ends with is a slash of its own.
    expect(await loads("DIR=$(dirname $0)/kits/", ". ${DIR}kit.sh", ". $DIR/kit.sh", "$(dirname $DIR)/dry.sh", "${DIR%/*}/wash.sh")).toBe("./kits/kit.sh ./kits/kit.sh ./dry.sh ./kits/wash.sh");
    for (const other of ["$(cd $0/.. && pwd)", "$0/..", "$(dirname ${BASH_SOURCE[1]})", "$(dirname $0 | xargs dirname)", "${0%/x}", "${0##*/}", "$(cd ${0%/*})", "$(dirname $PWD)"]) expect(await of(other), other).toBe("");
    expect(await loads("DIR=${0%/*}", "'$DIR/wash.sh'", "bash '$DIR/dry.sh'", "source '$DIR/kit.sh'")).toBe("");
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
      'psql -c "select name from clubs"',
      "psql <<SQL",
      'UPDATE "Players" SET cups = 1;',
      "SQL",
      'psql -c "DELETE FROM \\"Laps\\""',
    ].join("\n"));
    expect(a.dataSources.map((d) => `${d.name} ${d.entity}@${d.line}`)).toEqual([
      "INSERT INTO deploys@1", "DELETE FROM sessions@3", "UPDATE stats@4", "SELECT cars@6", "SELECT clubs@8", "UPDATE Players@10", "DELETE FROM Laps@12",
    ]);
  });
});
