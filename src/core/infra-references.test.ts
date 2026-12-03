import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";
import { computeImpactDiff } from "./impact-diff.js";
import { boundReaders } from "./changed-symbols.js";
import { workflowRuns, composeNames, dockerfileSources, infraReferences, kustomizationNames, readInfraReferences, referenceEdges } from "./infra-references.js";
import { parseSimpleYaml } from "./deployment.js";
import { ansibleNames, isPlaybook, isRoleTaskFile } from "./ansible-references.js";
import { makeNames } from "./make-references.js";
import { findMakeFiles } from "./infra-references.js";
import type { ProjectAnalysis } from "../types/analysis.js";

/**
 * A Dockerfile and a compose file name the files they copy, mount and build from: each is a file → file reference,
 * and an edge blast radius and `impact` follow like an import, without closing an import cycle.
 */
describe("the files a Dockerfile names", () => {
  it("reads COPY and ADD sources, in the exec and shell forms, with their lines", () => {
    const refs = dockerfileSources(`FROM node:20\nCOPY scripts/kickoff.sh config/pitch.yml /app/\nADD ["a b.txt", "/dst/"]\nCOPY \\\n  scripts/whistle.sh \\\n  /app/\n`);
    expect(refs).toEqual([
      { construct: "copy", path: "scripts/kickoff.sh", line: 2 },
      { construct: "copy", path: "config/pitch.yml", line: 2 },
      { construct: "copy", path: "a b.txt", line: 3 },
      { construct: "copy", path: "scripts/whistle.sh", line: 4 },
    ]);
  });

  it("leaves out a stage, flags, a URL, a heredoc and a variable path", () => {
    const refs = dockerfileSources([
      "FROM golang AS builder",
      "COPY --from=builder /out/league /usr/bin/league",
      "COPY --chown=1000:1000 --chmod=755 scripts/kickoff.sh /app/",
      "ADD https://example.com/pitch.tar.gz /tmp/",
      "COPY <<EOF /app/note.txt",
      "EOF",
      "COPY ${CONFIG_DIR}/pitch.yml /app/",
      "COPY $ARCHIVE /app/",
      "COPY scripts/only-one-operand",
    ].join("\n"));
    // The reader keeps what it cannot follow as written; `infraReferences` drops it (below).
    expect(refs.map((r) => r.path)).toEqual(["scripts/kickoff.sh", "https://example.com/pitch.tar.gz", "${CONFIG_DIR}/pitch.yml", "$ARCHIVE"]);
  });

  it("makes no reference of a URL or a variable path", async () => {
    const r = await infraReferences({
      composeFiles: [], dockerfiles: ["Dockerfile"], files: ["scripts/kickoff.sh"],
      read: () => "FROM x\nADD https://example.com/pitch.tar.gz /t/\nCOPY ${CONFIG_DIR}/pitch.yml /a\nCOPY --from=builder /out/league /bin/\nCOPY scripts/kickoff.sh /k\n",
      exists: async () => true,
    });
    expect(r).toEqual({ Dockerfile: [{ to: "scripts/kickoff.sh", construct: "copy", line: 5, resolved: true }] });
  });
});

describe("the files a compose file names", () => {
  const doc = parseSimpleYaml(`services:
  league-api:
    build:
      context: ./api
      dockerfile: docker/Api.Dockerfile
    env_file:
      - ./env/league.env
      - path: ./env/extra.env
    volumes:
      - ./config/pitch.yml:/etc/pitch.yml:ro
      - data:/var/lib/league
      - /host/abs:/x
      - \${PITCH_DIR}/pitch.yml:/y
  worker:
    build: ./worker
    env_file: worker.env
configs:
  pitch:
    file: ./config/pitch.yml
secrets:
  token:
    file: ./secrets/token.txt
`);
  it("reads env_file, bind mounts (not named volumes), configs and secrets, and each build", () => {
    const { refs, builds } = composeNames(doc);
    const keep = refs.filter((r) => !r.path.startsWith("/") && !r.path.includes("$"));
    expect(keep.map((r) => `${r.construct}:${r.path}`)).toEqual([
      "env_file:./env/league.env", "env_file:./env/extra.env", "volume:./config/pitch.yml", "env_file:worker.env",
      "config:./config/pitch.yml", "config:./secrets/token.txt",
    ]);
    expect(refs.some((r) => r.path === "data")).toBe(false);
    expect(builds).toEqual([{ context: "./api", dockerfile: "docker/Api.Dockerfile" }, { context: "./worker", dockerfile: "Dockerfile" }]);
  });
});

describe("globs", () => {
  it("expand one path segment per star against the files held", async () => {
    const files = ["scripts/kickoff.sh", "scripts/deep/kickoff.sh", "pitch1.yml", "axb"];
    const r = await infraReferences({ composeFiles: [], dockerfiles: ["Dockerfile"], files, read: () => "FROM x\nCOPY scripts/*.sh pitch?.yml a.b /app/\n", exists: async () => false });
    expect(r["Dockerfile"]!.filter((x) => x.resolved).map((x) => x.to)).toEqual(["scripts/kickoff.sh", "pitch1.yml"]);
    expect(r["Dockerfile"]!.filter((x) => !x.resolved).map((x) => x.to)).toEqual(["a.b"]);
  });
});

describe("infraReferences", () => {
  const present = new Set(["scripts/kickoff.sh", "scripts/whistle.sh", "config/pitch.yml", "api/Dockerfile", "docker/Api.Dockerfile", "league.env"]);
  const texts: Record<string, string> = {
    "docker-compose.yml": `services:
  league-api:
    build:
      context: ./api
      dockerfile: ../docker/Api.Dockerfile
    env_file: ./league.env
    volumes:
      - ./config/pitch.yml:/etc/pitch.yml
      - ../outside/secret.env:/s
      - ./missing.conf:/m
configs:
  pitch:
    file: ../outside.yml
`,
    "docker/Api.Dockerfile": "FROM node\nCOPY scripts/*.sh /app/\nCOPY ../outside/x /x\nCOPY --from=base /a /b\n",
    "tools/Dockerfile": "FROM node\nCOPY kick.sh /k\n",
  };
  const run = () => infraReferences({
    composeFiles: ["docker-compose.yml"],
    dockerfiles: ["docker/Api.Dockerfile", "tools/Dockerfile"],
    files: ["scripts/kickoff.sh", "scripts/whistle.sh", "tools/kick.sh"],
    read: (f) => texts[f],
    exists: async (f) => present.has(f),
  });

  it("resolves the references that exist, expands a glob over the analysis's files, and uses the building service's context", async () => {
    const r = await run();
    expect(r["docker-compose.yml"]!.filter((x) => x.resolved).map((x) => `${x.construct}:${x.to}`)).toEqual([
      "env_file:league.env", "volume:config/pitch.yml", "build.dockerfile:docker/Api.Dockerfile",
    ]);
    // The service's context is `api`, so `scripts/*.sh` is read from `api/scripts` — no such files; the Dockerfile's own folder is not used.
    expect(r["docker/Api.Dockerfile"]?.filter((x) => x.resolved)).toEqual([]);
    expect(r["tools/Dockerfile"]).toEqual([{ to: "tools/kick.sh", construct: "copy", line: 2, resolved: true }]);
  });

  it("keeps a path insideRoot refuses, and a missing one, as written with no edge", async () => {
    const r = await run();
    const open = r["docker-compose.yml"]!.filter((x) => !x.resolved).map((x) => x.to);
    expect(open).toEqual(["../outside/secret.env", "missing.conf", "../outside.yml"]);
    expect(r["docker/Api.Dockerfile"]!.some((x) => x.to === "../outside/x" || x.to.includes("outside"))).toBe(true);
    expect(Object.values(referenceEdges(r)).flat().some((t) => t.includes(".."))).toBe(false);
  });

  it("never asks for a path outside the root", async () => {
    const asked: string[] = [];
    await infraReferences({
      composeFiles: [], dockerfiles: ["Dockerfile"], files: [],
      read: () => "FROM x\nCOPY ../outside/a /a\nCOPY a/../../b /b\nCOPY a/../ok.sh /c\n",
      exists: async (f) => { asked.push(f); return false; },
    });
    expect(asked).toEqual(["ok.sh"]);
  });
});

const files: Record<string, string> = {
  "league/docker-compose.yml": `services:
  league-api:
    build: .
    env_file: ./config/league.env
    volumes:
      - ./config/pitch.yml:/etc/pitch.yml
      - standings:/var/lib/standings
volumes:
  standings: {}
`,
  "league/Dockerfile": "FROM node:20\nCOPY --from=base /a /b\nCOPY scripts/kickoff.sh /usr/bin/kickoff\nCOPY server.js /app/\nCMD [\"node\", \"server.js\"]\n",
  "league/scripts/kickoff.sh": "#!/bin/sh\necho kickoff\n",
  "league/config/pitch.yml": "grass: true\n",
  "league/config/league.env": "LEAGUE=1\n",
  "league/server.js": "const express = require(\"express\");\nconst app = express();\napp.get(\"/clubs\", (req, res) => res.json([]));\napp.listen(8080);\n",
};

describe("fileReferences in an analysis", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "clarifydoc-infra-refs-"));
    const root = join(dir, "app");
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), text);
    }
    const out = join(dir, "out");
    await analyze({ projectRoot: root, outputDir: out, lsp: false, gitHistory: false, stableOutput: true });
    summary = await loadReportSummary(out);
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("states each reference by construct, and none of the decoys", () => {
    const refs = summary.fileReferences!;
    expect(refs["league/docker-compose.yml"]!.map((r) => `${r.construct}:${r.to}`)).toEqual([
      "env_file:league/config/league.env", "volume:league/config/pitch.yml", "build.dockerfile:league/Dockerfile",
    ]);
    expect(refs["league/Dockerfile"]!.map((r) => `${r.construct}:${r.to}`)).toEqual(["copy:league/scripts/kickoff.sh", "copy:league/server.js"]);
  });

  it("keeps the references out of the persisted componentGraph (no cycle in any reader), yet in the blast radius", () => {
    expect(summary.componentGraph["league/Dockerfile"] ?? []).not.toContain("league/scripts/kickoff.sh");
    const blast = summary.blastRadius?.find((b) => b.filePath === "league/scripts/kickoff.sh");
    expect(blast?.affectedFiles).toContain("league/Dockerfile");
    expect(blast?.transitiveFiles).toContain("league/docker-compose.yml");
  });

  it("makes impact on the copied script list both", () => {
    const r = computeImpactDiff(summary, ["league/scripts/kickoff.sh"]);
    const named = JSON.stringify(r);
    expect(named).toContain("league/Dockerfile");
    expect(named).toContain("league/docker-compose.yml");
  });

  it("charges that Dockerfile alike in the diff walk and in the readers of a bound name", async () => {
    const file = "league/scripts/kickoff.sh";
    const readers = await boundReaders("/nonexistent", summary, new Map([[file, ["KICKOFF"]]]), async () => null);
    expect(readers[file]).toContain("league/Dockerfile");
    expect(JSON.stringify(computeImpactDiff(summary, [file]))).toContain("league/Dockerfile");
  });
});

describe("review defects", () => {
  const run = (text: string, extra: Partial<Parameters<typeof infraReferences>[0]> = {}) => infraReferences({
    composeFiles: [], dockerfiles: ["api/Dockerfile"], files: ["api/a.sh", "shared/league.conf", "api/b.sh"],
    read: () => text, exists: async (f) => ["api/a.sh", "shared/league.conf", "api/b.sh"].includes(f), ...extra,
  });

  it("does not read an instruction inside a heredoc body", async () => {
    const r = await run("FROM x\nRUN <<EOT\nCOPY a.sh /fake\nEOT\nRUN <<-'END'\nADD b.sh /fake\nEND\n");
    expect(r).toEqual({});
  });

  it("makes no edge for a source outside the build context, whatever the spelling", async () => {
    const r = await infraReferences({
      composeFiles: ["docker-compose.yml"], dockerfiles: ["api/Dockerfile"], files: ["shared/league.conf"],
      read: (f) => (f === "api/Dockerfile" ? "FROM x\nCOPY ../shared/league.conf /c\n" : "services:\n  a:\n    build: ./api\n"),
      exists: async () => true,
    });
    expect(r["api/Dockerfile"]!.every((x) => !x.resolved)).toBe(true);
    const back = await run("FROM x\nCOPY a\\b.sh /c\n");
    expect(back["api/Dockerfile"]?.some((x) => x.resolved || x.to.includes("\\"))).toBeFalsy();
  });

  it("joins continuation lines in linear time", async () => {
    const text = "FROM x\nCOPY \\\n" + "  \\\n".repeat(80000) + "  a.sh /a\n";
    const t = Date.now();
    const r = await run(text, { dockerfiles: ["Dockerfile"], exists: async (f) => f === "a.sh" });
    expect(Date.now() - t).toBeLessThan(1000);
    expect(r["Dockerfile"]?.[0]?.to).toBe("a.sh");
  });

  it("marks a directory source as such", async () => {
    const r = await run("FROM x\nCOPY src /s\n", { dockerfiles: ["Dockerfile"], files: ["src/a.sh"], exists: async () => false });
    expect(r["Dockerfile"]).toEqual([{ to: "src", construct: "copy", line: 2, resolved: false, kind: "directory" }]);
  });
});

describe("GitHub workflows and local actions", () => {
  const present = new Set([
    ".github/actions/setup-garage/action.yml", ".github/actions/pit-stop/action.yaml", ".github/workflows/league-release.yml",
    "garage/.github/actions/tune/action.yml", "garage/.github/workflows/car-build.yml",
  ]);
  const texts: Record<string, string> = {
    ".github/workflows/match-day.yml": `name: Match day
on: push
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: ./.github/actions/setup-garage
        with:
          team: home
      - uses: "./.github/actions/pit-stop" # tyres
      - uses: ./.github/actions/missing
      - uses: docker://league/runner:1
      - uses: ../outside/action
      - uses: ./\${{ matrix.club }}
      - run: |
          echo "uses: ./.github/actions/setup-garage"
  release:
    uses: ./.github/workflows/league-release.yml
    secrets: inherit
`,
    ".github/actions/setup-garage/action.yml": `runs:
  using: composite
  steps:
    - uses: ./.github/actions/pit-stop
`,
    "garage/.github/workflows/car-build.yml": "jobs:\n  b:\n    steps:\n      - uses: ./.github/actions/tune\n",
  };
  const run = () => infraReferences({
    composeFiles: [], dockerfiles: [], files: [],
    workflowFiles: [".github/workflows/match-day.yml", ".github/actions/setup-garage/action.yml", "garage/.github/workflows/car-build.yml"],
    read: (f) => texts[f],
    exists: async (f) => present.has(f),
  });

  it("links a step's local action and a job's reusable workflow, from the repository root, and none of the decoys", async () => {
    const r = await run();
    expect(r[".github/workflows/match-day.yml"]!.filter((x) => x.resolved).map((x) => `${x.construct}:${x.to}@${x.line}`)).toEqual([
      "uses:.github/actions/setup-garage/action.yml@8",
      "uses:.github/actions/pit-stop/action.yaml@11",
      "uses:.github/workflows/league-release.yml@19",
    ]);
    expect(r[".github/workflows/match-day.yml"]!.filter((x) => !x.resolved).map((x) => x.to)).toEqual([".github/actions/missing/action.yml", "../outside/action"]);
    expect(r[".github/actions/setup-garage/action.yml"]).toEqual([{ to: ".github/actions/pit-stop/action.yaml", construct: "uses", line: 4, resolved: true }]);
    // A repository nested in the analysis root resolves from its own root.
    expect(r["garage/.github/workflows/car-build.yml"]).toEqual([{ to: "garage/.github/actions/tune/action.yml", construct: "uses", line: 4, resolved: true }]);
  });

  it("never asks the filesystem about a path outside the root", async () => {
    const asked: string[] = [];
    await infraReferences({
      composeFiles: [], dockerfiles: [], files: [], workflowFiles: [".github/workflows/a.yml"],
      read: () => "steps:\n  - uses: ../x\n  - uses: ./../x\n  - uses: ./a/../../x\n",
      exists: async (f) => { asked.push(f); return false; },
    });
    expect(asked).toEqual([]);
  });

  it("reads uses lines of a long file in linear time", async () => {
    const t = Date.now();
    await infraReferences({ composeFiles: [], dockerfiles: [], files: [], workflowFiles: [".github/workflows/a.yml"], read: () => " ".repeat(300000) + "\n" + "- uses: x\n".repeat(20000), exists: async () => false });
    expect(Date.now() - t).toBeLessThan(1000);
  });
});

describe("a workflow step's run scripts", () => {
  const wf = `name: Match day
on: push
defaults:
  run:
    working-directory: stadium
jobs:
  kickoff:
    steps:
      - run: ./scripts/kickoff.sh
      - run: bash scripts/kit.sh home
      - name: tools
        run: node tools/table.mjs && python3 -m league.table
      - run: |
          # ./scripts/comment.sh
          sudo ./scripts/whistle.sh --loud
          python3 -c "print(1)"
          cat <<EOF
          ./scripts/inside-heredoc.sh
          EOF
          ./scripts/long.sh \\
            ./scripts/continued.sh
          cd pitch
          ./scripts/after-cd.sh
      - run: ./scripts/\${{ matrix.club }}.sh
      - run: make -C pitch
      - run: npm test
      - run: ../../escape.sh
      - run: bash https://example.com/x.sh
      - run: ./scripts/missing.sh
      - run: ./scripts/step-dir.sh
        working-directory: academy
  other:
    defaults:
      run:
        working-directory: garage
    steps:
      - run: ./scripts/job-dir.sh
      - run: ./scripts/with-var.sh
        working-directory: \${{ github.workspace }}
`;
  it("reads each command that starts a file, with the working directory in force", () => {
    expect(workflowRuns(wf).map((r) => `${r.path}@${r.line}${r.workingDirectory ? "#" + r.workingDirectory : ""}`)).toEqual([
      "./scripts/kickoff.sh@9#stadium", "scripts/kit.sh@10#stadium", "tools/table.mjs@12#stadium",
      "./scripts/whistle.sh@15#stadium", "./scripts/long.sh@20#stadium", "pitch/scripts/after-cd.sh@23#stadium",
      "./scripts/${{@24#stadium", "../../escape.sh@27#stadium", "./scripts/missing.sh@29#stadium", "./scripts/step-dir.sh@30#academy",
      "./scripts/job-dir.sh@37#garage", "./scripts/with-var.sh@38#\${{ github.workspace }}",
    ]);
  });

  const present = new Set(["stadium/scripts/kickoff.sh", "stadium/scripts/kit.sh", "stadium/tools/table.mjs", "stadium/scripts/whistle.sh", "academy/scripts/step-dir.sh", "garage/scripts/job-dir.sh", "escape.sh", "scripts/with-var.sh"]);
  const resolve = (text: string) => infraReferences({ composeFiles: [], dockerfiles: [], files: [], workflowFiles: [".github/workflows/match-day.yml"], read: () => text, exists: async (f) => present.has(f) });

  it("moves a script's folder with cd and pushd, and stops at one it cannot know", () => {
    const runs = (script: string) => workflowRuns(`jobs:\n  a:\n    steps:\n      - run: |\n${script.split("\n").map((l) => "          " + l).join("\n")}\n`).map((r) => `${r.path}@${r.line}`);
    expect(runs("cd tools && ./kick.sh\n./next.sh\ncd ../academy\nbash train.sh\npushd pitch\n./in.sh\npopd\n./out.sh")).toEqual(["tools/kick.sh@5", "tools/next.sh@6", "academy/train.sh@8", "academy/pitch/in.sh@10", "academy/out.sh@12"]);
    expect(runs("cd \"$HOME\" && ./a.sh\n./b.sh")).toEqual([]);
    // Which of two cds ran is not known: nothing after `cd a || cd b` is placed; a cd after then/if/do is read.
    expect(runs("cd a || cd b\n./x.sh\ncd c && ./y.sh || ./z.sh")).toEqual([]);
    expect(runs("[ -d t ] || mkdir t && cd t && ./k.sh\ncd u; ./l.sh")).toEqual([]);
    expect(runs("if cd tools; then ./m.sh; fi\nfor i in 1; do cd kit; ./n.sh; done")).toEqual(["tools/m.sh@5", "tools/kit/n.sh@6"]);
    expect(runs("cd /srv\n./c.sh")).toEqual([]);
    // A subshell keeps its own folder: the `cd` inside it does not reach the next command.
    expect(runs("(cd tools && ./sub.sh)\n./top.sh")).toEqual(["tools/sub.sh@5", "./top.sh@6"]);
    expect(runs("cd academy\n( cd ../tools; ./sub.sh ); ./after.sh\n(pushd pitch && ./deep.sh) && ./last.sh")).toEqual(["tools/sub.sh@6", "academy/after.sh@6", "academy/pitch/deep.sh@7", "academy/last.sh@7"]);
    // Another step starts in its own folder.
    expect(workflowRuns("jobs:\n  a:\n    steps:\n      - run: cd tools && ./a.sh\n      - run: ./b.sh\n").map((r) => r.path)).toEqual(["tools/a.sh", "./b.sh"]);
  });

  it("resolves from the working directory, only existing files, only inside the root", async () => {
    const r = await resolve(wf);
    expect(r[".github/workflows/match-day.yml"]!.map((x) => `${x.construct}:${x.to}@${x.line}:${x.resolved}`)).toEqual([
      "run:stadium/scripts/kickoff.sh@9:true", "run:stadium/scripts/kit.sh@10:true", "run:stadium/tools/table.mjs@12:true", "run:stadium/scripts/whistle.sh@15:true",
      "run:academy/scripts/step-dir.sh@30:true", "run:garage/scripts/job-dir.sh@37:true",
    ]);
  });

  it("resolves from the repository root when no working directory is set", async () => {
    const r = await resolve("jobs:\n  a:\n    steps:\n      - run: ./scripts/with-var.sh\n      - run: echo ./scripts/with-var.sh\n");
    expect(r[".github/workflows/match-day.yml"]).toEqual([{ to: "scripts/with-var.sh", construct: "run", line: 4, resolved: true }]);
  });

  it("never asks the filesystem about a path outside the root", async () => {
    const asked: string[] = [];
    await infraReferences({ composeFiles: [], dockerfiles: [], files: [], workflowFiles: [".github/workflows/a.yml"], read: () => "jobs:\n  a:\n    steps:\n      - run: ../x.sh\n      - run: bash ./a/../../y.sh\n", exists: async (f) => { asked.push(f); return false; } });
    expect(asked).toEqual([]);
  });

  it("ends a block script at a sibling working-directory, in either order, and reads it", () => {
    const after = workflowRuns("jobs:\n  a:\n    steps:\n      - run: |\n          ./scripts/kickoff.sh\n        working-directory: sub\n");
    const before = workflowRuns("jobs:\n  a:\n    steps:\n      - working-directory: sub\n        run: |\n          ./scripts/kickoff.sh\n");
    expect(after.map((r) => `${r.path}#${r.workingDirectory}`)).toEqual(["./scripts/kickoff.sh#sub"]);
    expect(before.map((r) => `${r.path}#${r.workingDirectory}`)).toEqual(["./scripts/kickoff.sh#sub"]);
  });

  it("joins a folded scalar, ignores here-strings and shifts, skips flag values, reads if/while prefixes", () => {
    const runs = workflowRuns([
      "steps:",
      "  - run: >",
      "      ./a.sh",
      "      ./b.sh",
      "  - run: |",
      "      grep x <<< \"$y\"",
      "      echo $(( 1 << n ))",
      "      ./after-herestring.sh",
      "      node --require ./pre.js app.js",
      "      if ./check.sh; then ./yes.sh; fi",
      "      while ./loop.sh; do :; done",
    ].join("\n"));
    expect(runs.map((r) => r.path)).toEqual(["./a.sh", "./after-herestring.sh", "app.js", "./check.sh", "./yes.sh", "./loop.sh"]);
  });

  it("reads long scripts in linear time", () => {
    const t = Date.now();
    workflowRuns("jobs:\n  a:\n    steps:\n      - run: |\n" + "          bash x.sh && ./y.sh | node z.mjs ; \n".repeat(20000) + " ".repeat(300000) + "\n");
    workflowRuns("jobs:\n  a:\n    steps:\n      - run: " + "bash ".repeat(100000) + "\n");
    workflowRuns("steps:\n" + "- run: a\n  working-directory: b\n".repeat(20000));
    expect(Date.now() - t).toBeLessThan(1500);
  });
});

describe("a workflow's local action in an analysis", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "clarifydoc-wf-refs-"));
    const root = join(dir, "app");
    const wf: Record<string, string> = {
      ".github/workflows/match-day.yml": "on: push\njobs:\n  b:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - uses: ./.github/actions/setup-garage\n",
      ".github/actions/setup-garage/action.yml": "runs:\n  using: composite\n  steps:\n    - run: echo tune\n      shell: bash\n",
      "src/club.ts": "export const club = 1;\n",
    };
    for (const [path, text] of Object.entries(wf)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), text);
    }
    const out = join(dir, "out");
    await analyze({ projectRoot: root, outputDir: out, lsp: false, gitHistory: false, stableOutput: true });
    summary = await loadReportSummary(out);
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("states the edge, keeps it out of componentGraph, and impact on the action lists the workflow", () => {
    expect(summary.fileReferences![".github/workflows/match-day.yml"]).toEqual([
      { to: ".github/actions/setup-garage/action.yml", construct: "uses", line: 7, resolved: true },
    ]);
    expect(summary.componentGraph[".github/workflows/match-day.yml"] ?? []).not.toContain(".github/actions/setup-garage/action.yml");
    expect(JSON.stringify(computeImpactDiff(summary, [".github/actions/setup-garage/action.yml"]))).toContain(".github/workflows/match-day.yml");
  });
});

describe("Terraform file functions and local modules", () => {
  const texts: Record<string, string> = {
    "infra/pitch/main.tf": `# file("commented.sh")
resource "aws_instance" "stand" {
  user_data = filebase64("\${path.module}/kickoff.sh")
  config    = templatefile("config/line-up.tpl", { club = var.club })
  other     = file(var.script)
  more      = file("\${path.root}/root.sh")
  bad       = file("\${path.module}/../../../outside.sh")
  gone      = file("\${path.module}/missing.sh")
  scan      = fileset(path.module, "*.sh")
  note      = <<EOT
file("heredoc.sh")
EOT
  /* file("block.sh") */
}
module "squad" {
  source = "../modules/club"
  tags   = { source = "./modules/decoy" }
}
module "registry" {
  source = "hashicorp/consul/aws"
}
module "remote" {
  source = "git::https://example.com/league.git//club"
}
module "outside" {
  source = "../../../../elsewhere"
}
`,
  };
  const files = ["infra/pitch/main.tf", "infra/modules/club/main.tf", "infra/modules/club/vars.tf", "infra/modules/club/README.md", "infra/pitch/kickoff.sh", "infra/pitch/config/line-up.tpl", "infra/pitch/root.sh"];
  const present = new Set(files);

  it("links literal and path.module paths and local module folders, and none of the decoys", async () => {
    const r = await infraReferences({ composeFiles: [], dockerfiles: [], files, read: (f) => texts[f], exists: async (f) => present.has(f) });
    const refs = r["infra/pitch/main.tf"]!;
    expect(refs.filter((x) => x.resolved).map((x) => `${x.construct}:${x.to}@${x.line}`)).toEqual([
      "terraform-file:infra/pitch/kickoff.sh@3",
      "terraform-file:infra/pitch/config/line-up.tpl@4",
      "module-source:infra/modules/club/main.tf@16",
      "module-source:infra/modules/club/vars.tf@16",
    ]);
    const open = refs.filter((x) => !x.resolved).map((x) => x.to);
    expect(open).toContain("infra/pitch/missing.sh");
    expect(open.some((p) => p.includes("outside.sh") || p.includes("elsewhere"))).toBe(true);
    expect(refs.some((x) => /root\.sh|decoy|consul|heredoc|commented|block\.sh|league\.git/.test(x.to))).toBe(false);
  });

  it("never asks the filesystem about a path outside the root", async () => {
    const asked: string[] = [];
    await infraReferences({ composeFiles: [], dockerfiles: [], files: ["main.tf"], read: () => 'x = file("../out.sh")\nmodule "m" {\n  source = "../mod"\n}\n', exists: async (f) => { asked.push(f); return false; } });
    expect(asked).toEqual([]);
  });

  it("reads a long file with many strings in linear time", async () => {
    const t = Date.now();
    await infraReferences({ composeFiles: [], dockerfiles: [], files: ["main.tf"], read: () => 'x = file("a.sh")\n'.repeat(5000) + "  ".repeat(200000), exists: async () => false });
    expect(Date.now() - t).toBeLessThan(2000);
  });
});

describe("review fixes", () => {
  const wf = (text: string, extra: Partial<Parameters<typeof infraReferences>[0]> = {}) => infraReferences({
    composeFiles: [], dockerfiles: [], files: [], workflowFiles: [".github/workflows/a.yml"], read: () => text,
    exists: async (f) => f.endsWith("action.yml"), ...extra,
  });
  const tf = (text: string) => infraReferences({ composeFiles: [], dockerfiles: [], files: ["main.tf", "a.sh"], read: () => text, exists: async (f) => f === "a.sh" });

  it("reads uses only at a step or job key: not under with/env, not in a continued scalar", async () => {
    const r = await wf("jobs:\n  b:\n    steps:\n      - name: x\n        with:\n          uses: ./under/with\n        env:\n          uses: ./under/env\n        if: a ==\n          uses: ./continued\n      - uses: ./real\n");
    expect(r[".github/workflows/a.yml"]!.map((x) => x.to)).toEqual(["real/action.yml"]);
  });

  it("cuts a trailing comment in linear time", async () => {
    const t = Date.now();
    await wf("- uses: x" + " ".repeat(200000) + "y\n");
    await wf("- uses: ./x" + " ".repeat(200000) + "# note\n");
    expect(Date.now() - t).toBeLessThan(1000);
  });

  it("skips an action with no repository root above it", async () => {
    const r = await infraReferences({
      composeFiles: [], dockerfiles: [], files: [], workflowFiles: ["vend/other/action.yml"],
      read: () => "steps:\n  - uses: ./tools/x\n", exists: async () => true,
    });
    expect(r).toEqual({});
    const ok = await infraReferences({
      composeFiles: [], dockerfiles: [], files: [], workflowFiles: ["vend/other/action.yml"],
      read: () => "steps:\n  - uses: ./tools/x\n", exists: async () => true, isRepoRoot: async (d) => d === "vend",
    });
    expect(ok["vend/other/action.yml"]![0]!.to).toBe("vend/tools/x/action.yml");
  });

  it("reads Terraform lines and module blocks in linear time", async () => {
    const t = Date.now();
    await tf('x = file("a.sh")\n'.repeat(60000));
    await tf('module "a" {\n'.repeat(20000));
    await tf('module "a" {\n  source = "./a"\n}\n'.repeat(20000));
    expect(Date.now() - t).toBeLessThan(3000);
  });

  it("keeps a ${file()} interpolation inside a heredoc, not the bare text, and ignores a module's own folder", async () => {
    const r = await tf('x = <<EOT\nfile("bare.sh")\n${file("a.sh")}\nEOT\nmodule "m" {\n  source = "./"\n}\n');
    expect(r["main.tf"]!.map((x) => `${x.to}@${x.line}`)).toEqual(["a.sh@3"]);
  });

  it("a repository holding only a .tf gets its edges from the analysis", async () => {
    const dir = await mkdtemp(join(tmpdir(), "clarifydoc-tf-only-"));
    try {
      await writeFile(join(dir, "main.tf"), 'resource "x" "y" {\n  data = file("${path.module}/kick.sh")\n}\n');
      await writeFile(join(dir, "kick.sh"), "echo\n");
      const r = await readInfraReferences(dir, [{ filePath: "main.tf" }, { filePath: "kick.sh" }]);
      expect(r["main.tf"]).toEqual([{ to: "kick.sh", construct: "terraform-file", line: 2, resolved: true }]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("states that impact knows every referenced file (an env file or script, not only a workflow) by its edge", () => {
    // Intended by E-380: impact on a file an infra file names lists that infra file, whatever the file's kind.
    const summary = { files: ["a.ts"], componentGraph: {}, fileReferences: { Dockerfile: [{ to: ".env", construct: "copy", resolved: true }] } } as unknown as ProjectAnalysis;
    expect(computeImpactDiff(summary, [".env"]).unknownFiles).toEqual([]);
  });
});

describe("kustomize references", () => {
  const texts: Record<string, string> = {
    "deploy/overlays/home/kustomization.yaml": `apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
resources:
  - ../../base
  - stadium.yaml
  - "club-ingress.yaml" # the gate
  - github.com/example/league//base?ref=v1
  - https://example.com/league/pitch.yaml
  - ../../../../elsewhere
  - /etc/pitch.yaml
  - missing.yaml
components:
  - ../../components/floodlights
configMapGenerator:
  - name: squad
    files:
      - line-up.txt
      - roster=players/roster.json
    envs:
      - club.env
    literals:
      - captain=nine
  - name: bench
    files: [bench.txt]
secretGenerator:
- name: keys
  files:
  - keys/gate.key
patchesStrategicMerge:
  - tune.yaml
  - |-
    apiVersion: v1
    kind: Pod
patches:
  - path: engine.patch.yaml
    target:
      kind: Car
  - patch: |-
      - op: replace
        path: /spec/replicas
        value: 3
    target:
      kind: Car
patchesJson6902:
  - target:
      kind: Car
    path: json-patch.yaml
crds:
  - crds/car.yaml
images:
  - name: engine
    newTag: v2
`,
    "deploy/base/kustomization.yml": "resources:\n- engine.yaml\n",
    "deploy/components/floodlights/kustomization.yaml": "kind: Component\nresources:\n  - lamp.yaml\n",
  };
  const present = new Set([
    "deploy/base/kustomization.yml", "deploy/base/engine.yaml", "deploy/components/floodlights/kustomization.yaml", "deploy/components/floodlights/lamp.yaml",
    "deploy/overlays/home/stadium.yaml", "deploy/overlays/home/club-ingress.yaml", "deploy/overlays/home/line-up.txt", "deploy/overlays/home/players/roster.json",
    "deploy/overlays/home/club.env", "deploy/overlays/home/bench.txt", "deploy/overlays/home/keys/gate.key", "deploy/overlays/home/tune.yaml",
    "deploy/overlays/home/engine.patch.yaml", "deploy/overlays/home/json-patch.yaml", "deploy/overlays/home/crds/car.yaml",
  ]);
  const files = Object.keys(texts);
  const run = (kustomizationFiles = files, exists = async (f: string) => present.has(f)) =>
    infraReferences({ composeFiles: [], dockerfiles: [], kustomizationFiles, files: [], read: (f) => texts[f], exists });

  it("reads every construct with its line and none of the decoys", () => {
    const names = kustomizationNames(texts["deploy/overlays/home/kustomization.yaml"]!);
    expect(names.map((n) => `${n.construct}:${n.path}@${n.line}`)).toEqual([
      "resource:../../base@4", "resource:stadium.yaml@5", "resource:club-ingress.yaml@6", "resource:github.com/example/league//base?ref=v1@7",
      "resource:https://example.com/league/pitch.yaml@8", "resource:../../../../elsewhere@9", "resource:/etc/pitch.yaml@10", "resource:missing.yaml@11",
      "component:../../components/floodlights@13",
      "generator:line-up.txt@17", "generator:players/roster.json@18", "generator:club.env@20", "generator:bench.txt@24", "generator:keys/gate.key@28",
      "patch:tune.yaml@30", "patch:engine.patch.yaml@35", "patch:json-patch.yaml@47", "crd:crds/car.yaml@49",
    ]);
  });

  it("reads transformers, generators, configurations and a replacement's path, and not a replacement's inline fields", () => {
    const names = kustomizationNames([
      "transformers:", "  - labels/club-label.yaml", "  - ../images/stable", "generators:", "  - gen/squad.yaml", "configurations:", "  - name-reference.yaml",
      "replacements:", "  - path: swap.yaml", "  - source:", "      kind: ConfigMap", "      fieldPath: data.club", "    targets:", "      - select:", "          kind: Car", "        fieldPaths:", "          - spec.club",
      "labels:", "  - pairs:", "      path: not-a-file",
    ].join("\n"));
    expect(names.map((n) => `${n.construct}:${n.path}@${n.line}`)).toEqual([
      "transformer:labels/club-label.yaml@2", "transformer:../images/stable@3", "generator:gen/squad.yaml@5", "config:name-reference.yaml@7", "patch:swap.yaml@9",
    ]);
  });

  it("skips null scalars and reads a tagged one without its tag", () => {
    const names = kustomizationNames("resources:\n  - ~\n  - null\n  - Null\n  - NULL\n  - !!str club.yaml\n  - !tag \"stadium.yaml\"\n  -\ncomponents: [~, !!str lamp, null]\n");
    expect(names.map((n) => `${n.construct}:${n.path}`)).toEqual(["resource:club.yaml", "resource:stadium.yaml", "component:lamp"]);
  });

  it("resolves files, folders to their kustomization file and components, and keeps the decoys out", async () => {
    const r = (await run())["deploy/overlays/home/kustomization.yaml"]!;
    expect(r.filter((x) => x.resolved).map((x) => `${x.construct}:${x.to}@${x.line}`)).toEqual([
      "resource:deploy/base/kustomization.yml@4",
      "resource:deploy/overlays/home/stadium.yaml@5",
      "resource:deploy/overlays/home/club-ingress.yaml@6",
      "component:deploy/components/floodlights/kustomization.yaml@13",
      "generator:deploy/overlays/home/line-up.txt@17",
      "generator:deploy/overlays/home/players/roster.json@18",
      "generator:deploy/overlays/home/club.env@20",
      "generator:deploy/overlays/home/bench.txt@24",
      "generator:deploy/overlays/home/keys/gate.key@28",
      "patch:deploy/overlays/home/tune.yaml@30",
      "patch:deploy/overlays/home/engine.patch.yaml@35",
      "patch:deploy/overlays/home/json-patch.yaml@47",
      "crd:deploy/overlays/home/crds/car.yaml@49",
    ]);
    const open = r.filter((x) => !x.resolved).map((x) => x.to);
    expect(open).toContain("deploy/overlays/home/missing.yaml");
    expect(open.some((p) => p.includes("elsewhere"))).toBe(true);
    expect(r.some((x) => /github|example\.com|pitch\.yaml|captain|replicas/.test(x.to))).toBe(false);
    expect((await run())["deploy/base/kustomization.yml"]).toEqual([{ to: "deploy/base/engine.yaml", construct: "resource", line: 2, resolved: true }]);
  });

  it("never asks the filesystem about a path outside the root", async () => {
    const asked: string[] = [];
    await infraReferences({
      composeFiles: [], dockerfiles: [], files: [], kustomizationFiles: ["kustomization.yaml"],
      read: () => "resources:\n  - ../x\n  - ./../x\n  - a/../../x\n  - ..\\x\n  - /abs\n  - C:/x\npatches:\n  - path: ../../p.yaml\nconfigMapGenerator:\n  - name: a\n    files:\n      - k=../../f\n",
      exists: async (f) => { asked.push(f); return false; },
    });
    expect(asked).toEqual([]);
  });

  it("reads a long file in linear time", async () => {
    const t = Date.now();
    await infraReferences({
      composeFiles: [], dockerfiles: [], files: [], kustomizationFiles: ["kustomization.yaml"],
      read: () => " ".repeat(300000) + "\nresources:\n" + "  - a.yaml # c\n".repeat(20000) + "  " + " #".repeat(100000) + "\nconfigMapGenerator:\n- name: x\n  files:\n" + "  - k=v#".repeat(20000),
      exists: async () => false,
    });
    expect(Date.now() - t).toBeLessThan(2000);
  });
});

describe("a kustomization in an analysis", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "clarifydoc-kustomize-refs-"));
    const root = join(dir, "app");
    const files: Record<string, string> = {
      "deploy/base/kustomization.yaml": "resources:\n  - stadium.yaml\nconfigMapGenerator:\n  - name: squad\n    files:\n      - line-up.txt\n",
      "deploy/base/stadium.yaml": "kind: Deployment\n",
      "deploy/base/line-up.txt": "nine\n",
      "deploy/overlays/home/kustomization.yaml": "resources:\n  - ../../base\n",
      "src/club.ts": "export const club = 1;\n",
      "src/match.ts": "import { club } from './club';\nexport const match = club;\n",
    };
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), text);
    }
    const out = join(dir, "out");
    await analyze({ projectRoot: root, outputDir: out, lsp: false, gitHistory: false, stableOutput: true });
    summary = await loadReportSummary(out);
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("states the edges, keeps them out of componentGraph, and impact on a named file lists the kustomization", () => {
    expect(summary.fileReferences!["deploy/overlays/home/kustomization.yaml"]).toEqual([
      { to: "deploy/base/kustomization.yaml", construct: "resource", line: 2, resolved: true },
    ]);
    expect(summary.fileReferences!["deploy/base/kustomization.yaml"]!.map((r) => `${r.construct}:${r.to}`)).toEqual([
      "resource:deploy/base/stadium.yaml", "generator:deploy/base/line-up.txt",
    ]);
    expect(summary.componentGraph["deploy/base/kustomization.yaml"] ?? []).not.toContain("deploy/base/line-up.txt");
    const impact = JSON.stringify(computeImpactDiff(summary, ["deploy/base/line-up.txt"]));
    expect(impact).toContain("deploy/base/kustomization.yaml");
    expect(impact).toContain("deploy/overlays/home/kustomization.yaml");
  });

  it("rates no infra row: kind infra, safe and low, no verdict, while a code row keeps its verdict", () => {
    const infra = summary.blastRadius!.filter((b) => /\.ya?ml$|\.txt$/.test(b.filePath));
    expect(infra.length).toBeGreaterThan(0);
    for (const b of infra) expect(b).toMatchObject({ kind: "infra", changeRisk: "safe", level: "low" });
    for (const b of infra) expect(b.verdict).toBeUndefined();
    const code = summary.blastRadius!.find((b) => b.filePath === "src/club.ts")!;
    expect(code.kind).toBeUndefined();
    expect(code.verdict).toBeDefined();
  });
});

describe("the files an Ansible playbook names", () => {
  const playbook = [
    "---",
    "- hosts: clubs",
    "  vars_files:",
    "    - vars/league.yml",
    "  roles:",
    "    - striker",
    "    - { role: keeper, tags: [goal] }",
    "    - role: galaxy.coach",
    "      vars:",
    "        squad:",
    "          - winger",
    "  tasks:",
    "    - name: Squad sheet",
    "      template:",
    "        src: templates/squad.conf.j2",
    "        dest: /etc/squad.conf",
    "    - copy: src=files/kit.txt dest=/etc/kit.txt",
    "    - name: Remote copy",
    "      copy:",
    "        src: files/remote.txt",
    "        remote_src: yes",
    "        dest: /tmp/x",
    "    - copy:",
    "        content: |",
    "          src: files/fake.txt",
    "        dest: /tmp/y",
    "    - template: src=\"templates/{{ item }}.j2\" dest=/etc/x",
    "    - script: scripts/kickoff.sh --now",
    "    - template:",
    "        src: ../../outside/secret.j2",
    "        dest: /etc/z",
    "    - import_tasks: tasks/warmup.yml",
    "    - include_role:",
    "        name: keeper",
    "- import_playbook: second-half.yml",
  ].join("\n");

  it("reads each family by construct, with its line, and none of the decoys", () => {
    expect(ansibleNames(playbook).map((r) => `${r.construct}:${r.path}@${r.line}`)).toEqual([
      "include:vars/league.yml@4", "role:striker@6", "role:keeper@7", "role:galaxy.coach@8",
      "ansible-src:templates/squad.conf.j2@14", "ansible-src:files/kit.txt@17",
      "ansible-src:scripts/kickoff.sh@28", "ansible-src:../../outside/secret.j2@29",
      "include:tasks/warmup.yml@32", "role:keeper@33", "include:second-half.yml@35",
    ]);
  });

  it("is a playbook by its shape, never a workflow, a compose file or a manifest", () => {
    expect(isPlaybook(playbook)).toBe(true);
    expect(isPlaybook("- import_playbook: x.yml\n")).toBe(true);
    expect(isPlaybook("name: build\non: push\njobs:\n  test:\n    steps:\n      - uses: ./hosts\n        with:\n          hosts: all\n")).toBe(false);
    expect(isPlaybook("services:\n  api:\n    image: x\n    hosts: [a]\n")).toBe(false);
    expect(isPlaybook("apiVersion: networking.k8s.io/v1\nkind: Ingress\nspec:\n  tls:\n  - hosts:\n    - league.example.com\n")).toBe(false);
    expect(isRoleTaskFile("ops/roles/keeper/tasks/main.yml")).toBe(true);
    expect(isRoleTaskFile("ops/keeper/tasks/main.yml")).toBe(false);
  });

  const files: Record<string, string> = {
    "ops/match.yml": playbook,
    "ops/second-half.yml": "- hosts: all\n  tasks:\n    - debug: msg=hi\n",
    "ops/vars/league.yml": "club: Rovers\n",
    "ops/templates/squad.conf.j2": "squad\n",
    "ops/files/kit.txt": "kit\n",
    "ops/files/remote.txt": "r\n",
    "ops/scripts/kickoff.sh": "echo go\n",
    "ops/tasks/warmup.yml": "- name: Stretch\n  template:\n    src: warmup.j2\n    dest: /etc/w\n",
    "ops/tasks/warmup.j2": "w\n",
    "ops/roles/striker/tasks/main.yml": "- name: Shoot\n  copy:\n    src: boots.txt\n    dest: /etc/boots\n",
    "ops/roles/striker/files/boots.txt": "b\n",
    "ops/roles/keeper/tasks/main.yml": "- import_tasks: gloves.yml\n",
    "ops/roles/keeper/tasks/gloves.yml": "- template:\n    src: gloves.j2\n    dest: /etc/g\n",
    "ops/roles/keeper/templates/gloves.j2": "g\n",
    "web/.github/workflows/ci.yml": "name: ci\non: push\njobs:\n  t:\n    steps:\n      - copy: src=files/kit.txt\n",
    "web/compose.yml": "services:\n  api:\n    image: x\n    volumes:\n      - ./files/kit.txt:/kit\n",
    "web/pods.yaml": "apiVersion: v1\nkind: Pod\nspec:\n  template:\n    src: files/kit.txt\n",
    "web/files/kit.txt": "k\n",
  };
  const run = () => infraReferences({
    composeFiles: [], dockerfiles: [], files: Object.keys(files),
    ansibleFiles: ["ops/match.yml", "ops/second-half.yml", "ops/roles/striker/tasks/main.yml", "ops/roles/keeper/tasks/main.yml", "ops/roles/keeper/tasks/gloves.yml"],
    read: (f) => files[f], exists: async (f) => f in files,
  });

  it("resolves each path the way Ansible searches, follows includes and roles, and states a path that leaves the root as written", async () => {
    const r = await run();
    const rows = (f: string) => r[f]!.map((x) => `${x.construct}:${x.to}${x.resolved ? "" : " (unresolved)"}`);
    expect(rows("ops/match.yml")).toEqual([
      "include:ops/vars/league.yml", "role:ops/roles/striker/tasks/main.yml", "role:ops/roles/keeper/tasks/main.yml",
      "ansible-src:ops/templates/squad.conf.j2", "ansible-src:ops/files/kit.txt", "ansible-src:ops/scripts/kickoff.sh",
      "ansible-src:../../outside/secret.j2 (unresolved)", "include:ops/tasks/warmup.yml", "include:ops/second-half.yml",
    ]);
    expect(rows("ops/tasks/warmup.yml")).toEqual(["ansible-src:ops/tasks/warmup.j2"]);
    expect(rows("ops/roles/striker/tasks/main.yml")).toEqual(["ansible-src:ops/roles/striker/files/boots.txt"]);
    expect(rows("ops/roles/keeper/tasks/gloves.yml")).toEqual(["ansible-src:ops/roles/keeper/templates/gloves.j2"]);
    expect(rows("ops/roles/keeper/tasks/main.yml")).toEqual(["include:ops/roles/keeper/tasks/gloves.yml"]);
    // The workflow, the compose file and the manifest hold no Ansible reading.
    for (const f of ["web/.github/workflows/ci.yml", "web/compose.yml", "web/pods.yaml"]) expect(r[f]).toBeUndefined();
    expect(Object.values(r).flat().some((x) => x.to === "web/files/kit.txt")).toBe(false);
  });

  it("makes the playbook a dependent of its template, its role and its script in the edges", async () => {
    const edges = referenceEdges(await run());
    expect(edges["ops/match.yml"]).toEqual(expect.arrayContaining(["ops/templates/squad.conf.j2", "ops/scripts/kickoff.sh", "ops/roles/keeper/tasks/main.yml"]));
    expect(edges["ops/roles/keeper/tasks/gloves.yml"]).toEqual(["ops/roles/keeper/templates/gloves.j2"]);
  });
});

describe("an Ansible playbook in an analysis", () => {
  it("lists the playbook in impact on its template, and not a workflow with the same file name", async () => {
    const dir = await mkdtemp(join(tmpdir(), "clarifydoc-ansible-refs-"));
    try {
      const root = join(dir, "app");
      const tree: Record<string, string> = {
        "ops/site.yml": "- hosts: clubs\n  tasks:\n    - template:\n        src: templates/lineup.j2\n        dest: /etc/lineup\n",
        "ops/templates/lineup.j2": "lineup\n",
        ".github/workflows/lineup.yml": "name: lineup\non: push\njobs:\n  t:\n    runs-on: x\n    steps:\n      - run: echo hi\n",
        "src/club.ts": "export const club = 1;\n",
      };
      for (const [path, text] of Object.entries(tree)) {
        await mkdir(dirname(join(root, path)), { recursive: true });
        await writeFile(join(root, path), text);
      }
      const out = join(dir, "out");
      await analyze({ projectRoot: root, outputDir: out, lsp: false, gitHistory: false, stableOutput: true });
      const summary = await loadReportSummary(out);
      expect(summary.fileReferences!["ops/site.yml"]!.map((r) => `${r.construct}:${r.to}`)).toEqual(["ansible-src:ops/templates/lineup.j2"]);
      expect(summary.fileReferences![".github/workflows/lineup.yml"]).toBeUndefined();
      expect(JSON.stringify(computeImpactDiff(summary, ["ops/templates/lineup.j2"]))).toContain("ops/site.yml");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("Ansible review defects", () => {
  it("detects a playbook with CRLF line ends", () => {
    expect(isPlaybook("---\r\n- hosts: clubs\r\n  tasks: []\r\n")).toBe(true);
    expect(ansibleNames("- hosts: x\r\n  tasks:\r\n    - import_tasks: a.yml\r\n").map((r) => r.path)).toEqual(["a.yml"]);
  });

  it("reads include_vars file=, and no module key under vars:", () => {
    const text = "- hosts: x\n  vars:\n    sample:\n      template: src=nope.j2\n  tasks:\n    - include_vars: file=squad.yml name=s\n";
    expect(ansibleNames(text).map((r) => `${r.construct}:${r.path}`)).toEqual(["include:squad.yml"]);
  });

  it("finds a role in the repository root's roles/ from a playbook in a subfolder, and never asks exists for a refused path", async () => {
    const asked: string[] = [];
    const files: Record<string, string> = {
      "playbooks/site.yml": "- hosts: x\n  roles:\n    - striker\n  tasks:\n    - template: src=../../../etc/passwd dest=/x\n",
      "roles/striker/tasks/main.yml": "- debug: msg=hi\n",
    };
    const r = await infraReferences({
      composeFiles: [], dockerfiles: [], files: Object.keys(files), ansibleFiles: ["playbooks/site.yml"],
      read: (f) => files[f], exists: async (f) => { asked.push(f); return f in files; },
    });
    expect(r["playbooks/site.yml"]!.map((x) => `${x.construct}:${x.to}:${x.resolved}`)).toEqual(["role:roles/striker/tasks/main.yml:true", "ansible-src:../../../etc/passwd:false"]);
    expect(asked.some((f) => f.startsWith(".."))).toBe(false);
  });
});

describe("the files a makefile names", () => {
  const mk = [
    "CC := gcc",
    "SCRIPTS := tools",
    "KIT = kits",
    "KIT += extra",
    "TWICE := a",
    "TWICE := b",
    "FROM_OTHER := $(SCRIPTS)/x",
    "include config.mk",
    "-include $(SCRIPTS)/local.mk",
    "sinclude missing.mk",
    ".PHONY: build all",
    "garage.o: garage.c garage.h | build-dir",
    "\t$(CC) -c garage.c",
    "build: $(SCRIPTS)/paint.sh clean",
    "\t@./scripts/build-car.sh --fast",
    "\t-bash $(SCRIPTS)/wax.sh && python3 tools/tune.py",
    "\t$(KIT)/shirt.sh",
    "\t$(TWICE)/x.sh",
    "\t$(FROM_OTHER).sh",
    "\t@echo ./scripts/comment-only.sh",
    "\tnpm test",
    "\tcd pitch && ./scripts/after-cd.sh",
    "\t./scripts/with-var.sh $$HOME",
    "\t./scripts/$@.sh",
    "\t$(MAKE) -C engine",
    "\tmake -C engine -f race.mk all",
    "\t./scripts/long.sh \\",
    "\t   ./scripts/continued.sh",
    "clean:",
    "\trm -f garage.o",
    "%.o: %.c",
    "\t./scripts/pattern.sh",
    "define kit",
    "\t./scripts/inside-define.sh",
    "endef",
    "fast: ; ./scripts/inline.sh",
    "\t@sed -e 's|@PATH@|x|' tools/paint.sh | wc -l",
    "\techo \"a; ./scripts/quoted.sh\" ; ./scripts/after-quote.sh",
    "tag: VERSION = 2",
    "# ./scripts/comment.sh",
  ].join("\n");

  it("reads recipe scripts, includes and prerequisites, expanding only simple variables", () => {
    expect(makeNames(mk).map((r) => `${r.construct}:${r.path}@${r.line}${r.folder ? "/" : ""}`)).toEqual([
      "include:config.mk@8", "include:tools/local.mk@9", "include:missing.mk@10",
      "prerequisite:garage.c@12", "prerequisite:garage.h@12",
      "prerequisite:tools/paint.sh@14", "prerequisite:clean@14",
      "run:./scripts/build-car.sh@15", "run:tools/wax.sh@16", "run:tools/tune.py@16",
      // The caller drops a `$` path (`./scripts/$@.sh`) and a script that does not exist; a pattern rule's recipe runs its script too.
      "run:pitch/scripts/after-cd.sh@22", "run:./scripts/with-var.sh@23", "run:./scripts/$@.sh@24", "run:engine@25/", "run:engine/race.mk@26",
      "run:./scripts/long.sh@27", "run:./scripts/pattern.sh@32", "run:./scripts/inline.sh@36", "run:./scripts/after-quote.sh@38",
    ]);
  });

  const present = new Set(["Makefile", "config.mk", "tools/local.mk", "garage.c", "garage.h", "tools/paint.sh", "scripts/build-car.sh", "tools/wax.sh", "tools/tune.py", "engine/GNUmakefile", "engine/race.mk", "scripts/long.sh", "scripts/inline.sh", "outside.sh", "pitch/scripts/after-cd.sh"]);
  const resolve = (text: string, file = "Makefile") => infraReferences({ composeFiles: [], dockerfiles: [], files: ["garage.c"], makeFiles: [file], read: () => text, exists: async (f) => present.has(f) });

  it("keeps a row only for an existing file: a target, a phony name and a missing include are no edge", async () => {
    const r = await resolve(mk);
    expect(r["Makefile"]!.map((x) => `${x.construct}:${x.to}@${x.line}:${x.resolved}`)).toEqual([
      "include:config.mk@8:true", "include:tools/local.mk@9:true",
      "prerequisite:garage.c@12:true", "prerequisite:garage.h@12:true", "prerequisite:tools/paint.sh@14:true",
      "run:scripts/build-car.sh@15:true", "run:tools/wax.sh@16:true", "run:tools/tune.py@16:true",
      "run:pitch/scripts/after-cd.sh@22:true", "run:engine/GNUmakefile@25:true", "run:engine/race.mk@26:true",
      "run:scripts/long.sh@27:true", "run:scripts/inline.sh@36:true",
    ]);
  });

  it("resolves a command after cd from that folder, per recipe line, and stops at a folder it cannot know", () => {
    const rows = (text: string) => makeNames(text).map((r) => `${r.construct}:${r.path}@${r.line}${r.folder ? "/" : ""}`);
    expect(rows([
      "a:", "\tcd pitch && ./kick.sh", "\t./plain.sh", "\tcd pitch; cd ../academy && bash train.sh && make -C sub", "\tcd $(DIR) && ./var.sh", "\tcd /srv && ./abs.sh",
      "\tpushd tools && ./one.sh && popd && ./two.sh", "\tcd .. && ./up.sh",
    ].join("\n"))).toEqual(["run:pitch/kick.sh@2", "run:./plain.sh@3", "run:academy/train.sh@4", "run:academy/sub@4/", "run:tools/one.sh@7", "run:./two.sh@7", "run:../up.sh@8"]);
  });

  it("does not place a command after a cd that may not have run", () => {
    const rows = (text: string) => makeNames(text).map((r) => `${r.path}@${r.line}`);
    expect(rows("a:\n\tcd pitch || cd bench && ./kick.sh\n\tcd pitch && ./kick.sh || ./fallback.sh\n")).toEqual(["pitch/kick.sh@3", "pitch/fallback.sh@3"]);
  });

  it("keeps a subshell's folder to the subshell", () => {
    const rows = (text: string) => makeNames(text).map((r) => `${r.path}@${r.line}`);
    expect(rows("a:\n\t(cd pitch && ./kick.sh) && ./top.sh\n\t$(shell ls) ./plain.sh\n")).toEqual(["pitch/kick.sh@2", "./top.sh@2"]);
  });

  it("resolves from the makefile's own folder", async () => {
    const r = await infraReferences({ composeFiles: [], dockerfiles: [], files: [], makeFiles: ["engine/Makefile"], read: () => "all: part.c\n\t./run.sh\n", exists: async (f) => f === "engine/part.c" || f === "engine/run.sh" });
    expect(r["engine/Makefile"]!.map((x) => `${x.construct}:${x.to}`)).toEqual(["prerequisite:engine/part.c", "run:engine/run.sh"]);
  });

  it("never asks the filesystem about a path outside the root or a variable one", async () => {
    const asked: string[] = [];
    await infraReferences({
      composeFiles: [], dockerfiles: [], files: [], makeFiles: ["Makefile"],
      read: () => "all: ../outside.c $(UNKNOWN)/a.c /etc/hosts\n\t../escape.sh\n\tbash ./a/../../y.sh\n\t$(UNKNOWN)/b.sh\ninclude ../outside.mk\n",
      exists: async (f) => { asked.push(f); return false; },
    });
    expect(asked).toEqual([]);
  });

  it("reads a long makefile in linear time", () => {
    const text = `all: ${"a.c ".repeat(50000)}\n\t${" ".repeat(160000)}./x.sh\n${"\t".repeat(100000)}\n`;
    const t = Date.now();
    makeNames(text);
    expect(Date.now() - t).toBeLessThan(2000);
  });
});

describe("a makefile in an analysis", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "clarifydoc-make-refs-"));
    const root = join(dir, "garage");
    const files: Record<string, string> = {
      "Makefile": "SCRIPTS := tools\ninclude rules.mk\ngarage.o: garage.c garage.h\n\t$(CC) -c garage.c\nbuild: garage.o\n\t@$(SCRIPTS)/build-car.sh\n\tpython3 tools/tune.py\n\tnpm test\n",
      "rules.mk": "paint:\n\t./tools/paint.sh\n",
      "garage.c": "int main(void) { return 0; }\n",
      "garage.h": "int tune(void);\n",
      "tools/build-car.sh": "#!/bin/sh\necho build\n",
      "tools/paint.sh": "#!/bin/sh\necho paint\n",
      "tools/tune.py": "print('tune')\n",
      "third_party/kit/Makefile": "all: kit.c\n\t./run.sh\n",
      "third_party/kit/kit.c": "int kit(void) { return 1; }\n",
      "third_party/kit/run.sh": "#!/bin/sh\n",
    };
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), text);
    }
    const out = join(dir, "out");
    await analyze({ projectRoot: root, outputDir: out, lsp: false, gitHistory: false, stableOutput: true });
    summary = await loadReportSummary(out);
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("states the include, the prerequisite files and the recipe scripts, and nothing for a target or a system tool", () => {
    const refs = summary.fileReferences!;
    expect(refs["Makefile"]!.map((r) => `${r.construct}:${r.to}`)).toEqual([
      "include:rules.mk", "prerequisite:garage.c", "prerequisite:garage.h", "run:tools/build-car.sh", "run:tools/tune.py",
    ]);
    expect(refs["rules.mk"]!.map((r) => `${r.construct}:${r.to}`)).toEqual(["run:tools/paint.sh"]);
  });

  it("reads no reference from a vendored library's makefile", () => {
    expect(summary.fileReferences!["third_party/kit/Makefile"]).toBeUndefined();
  });

  it("keeps a prerequisite as a fact but not as a dependent edge: a build source list charges no .c file", () => {
    const refs = summary.fileReferences!["Makefile"]!;
    expect(refs.some((r) => r.construct === "prerequisite" && r.to === "garage.c")).toBe(true);
    expect(referenceEdges(summary.fileReferences)["Makefile"]).not.toContain("garage.c");
    expect(referenceEdges(summary.fileReferences)["Makefile"]).toEqual(expect.arrayContaining(["rules.mk", "tools/build-car.sh"]));
    expect(JSON.stringify(computeImpactDiff(summary, ["garage.c"]).dependents)).not.toContain("Makefile");
  });

  it("makes impact on a recipe script name the makefile", () => {
    expect(JSON.stringify(computeImpactDiff(summary, ["tools/build-car.sh"]))).toContain("Makefile");
    expect(JSON.stringify(computeImpactDiff(summary, ["tools/paint.sh"]))).toContain("rules.mk");
  });
});

describe("which makefile of a folder is read", () => {
  it("takes GNUmakefile, else makefile, else Makefile, and every *.mk", async () => {
    const dir = await mkdtemp(join(tmpdir(), "clarifydoc-make-names-"));
    try {
      for (const f of ["a/GNUmakefile", "a/Makefile", "a/rules.mk", "b/makefile", "b/Makefile", "c/Makefile"]) {
        await mkdir(dirname(join(dir, f)), { recursive: true });
        await writeFile(join(dir, f), "all:\n");
      }
      expect(await findMakeFiles(dir)).toEqual(["a/GNUmakefile", "a/rules.mk", "b/makefile", "c/Makefile"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
