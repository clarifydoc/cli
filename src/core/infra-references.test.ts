import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";
import { computeImpactDiff } from "./impact-diff.js";
import { boundReaders } from "./changed-symbols.js";
import { composeNames, dockerfileSources, infraReferences, referenceEdges } from "./infra-references.js";
import { parseSimpleYaml } from "./deployment.js";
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
