import { describe, expect, it } from "vitest";
import { composeStartPaths, dockerfileReads, mappedPaths, stageCopies, stageIndex } from "./docker-references.js";
import { composeNames, dockerfileSources, infraReferences } from "./infra-references.js";
import { parseSimpleYaml } from "./deployment.js";

const paths = (text: string) => dockerfileReads(text).starts.map((s) => `${s.path}@${s.line}`);

describe("the scripts a Dockerfile starts", () => {
  it("reads RUN, CMD and ENTRYPOINT in both forms, from WORKDIR, through cd, and skips what it cannot place", () => {
    expect(paths([
      "FROM node:20",
      "WORKDIR /app",
      "COPY . .",
      "RUN ./scripts/build-car.sh --fast",
      "RUN cd tools && python3 seed.py",
      'RUN ["./exec/form.sh", "arg"]',
      "RUN --mount=type=cache,target=/x bash scripts/cached.sh",
      "RUN npm ci && ./scripts/after-install.sh",
      "RUN echo hi > /app/out.txt",
      "RUN cd /opt && ./scripts/absolute-cd.sh",
      "RUN cd $HOME && ./scripts/unknown.sh",
      "RUN ./scripts/$NAME.sh",
      "RUN (cd sub && ./inner.sh) && ./outer.sh",
      "ENTRYPOINT [\"/app/docker-entrypoint.sh\"]",
      "CMD /app/start.sh",
    ].join("\n"))).toEqual([
      "/app/scripts/build-car.sh@4", "/app/tools/seed.py@5", "/app/exec/form.sh@6", "/app/scripts/cached.sh@7", "/app/scripts/after-install.sh@8",
      "/opt/scripts/absolute-cd.sh@10", "/app/sub/inner.sh@13", "/app/outer.sh@13", "/app/docker-entrypoint.sh@14", "/app/start.sh@15",
    ]);
  });

  it("starts each stage over and leaves heredoc bodies alone", () => {
    const r = dockerfileReads("FROM a AS build\nWORKDIR /build\nCOPY src/ ./\nRUN ./one.sh\nFROM b\nRUN ./two.sh\nRUN <<EOT\n./three.sh\nEOT\n");
    expect(r.starts.map((s) => `${s.path}@${s.line}:${s.stage}:${stageCopies(r, s.stage, s.to).length}`)).toEqual(["/build/one.sh@4:0:1", "/two.sh@6:1:0"]);
    expect(r.stages.map((s) => s.workdir)).toEqual(["/build", "/"]);
  });

  it("keeps reading after shell arithmetic, which is not a heredoc", () => {
    const text = "FROM a\nRUN echo $((1<<n))\nCOPY scripts/ /app/scripts/\nRUN /app/scripts/x.sh\nRUN cat <<EOT\n/app/scripts/inside.sh\nEOT\nRUN /app/scripts/y.sh\nRUN x=$(( 2 << 3 ))\nRUN /app/scripts/z.sh\n";
    const r = dockerfileReads(text);
    expect(r.copies.map((c) => c.src)).toEqual(["scripts"]);
    expect(r.starts.map((s) => s.path)).toEqual(["/app/scripts/x.sh", "/app/scripts/y.sh", "/app/scripts/z.sh"]);
    expect(dockerfileSources(text).map((c) => c.path)).toEqual(["scripts/"]);
  });

  it("keeps a file's name when it is copied into the working directory or a folder already seen", () => {
    const copies = dockerfileReads("FROM a\nWORKDIR /app\nCOPY start.sh /app\nCOPY scripts/ /opt/kit/\nCOPY run.sh /opt/kit\nCOPY lone.sh /plain\n").copies;
    const at = (p: string) => copies.flatMap((c) => mappedPaths(p, c));
    expect(at("/app/start.sh")).toContain("start.sh");
    expect(at("/opt/kit/run.sh")).toContain("run.sh");
    // An unknown destination is the file itself.
    expect(at("/plain")).toEqual(["lone.sh"]);
    expect(at("/plain/lone.sh")).not.toContain("lone.sh");
  });

  it("follows a stage that continues another, and a compose build target picks its own stage", () => {
    const r = dockerfileReads("FROM a AS base\nWORKDIR /base\nCOPY common.sh ./\nFROM base AS dev\nCOPY dev.sh ./\nRUN ./common.sh\nFROM node AS prod\nCOPY prod.sh /prod/\n");
    expect(stageCopies(r, 1).map((c) => c.src)).toEqual(["common.sh", "dev.sh"]);
    expect(stageCopies(r, stageIndex(r, "dev")!).map((c) => c.src)).toEqual(["common.sh", "dev.sh"]);
    expect(stageCopies(r, stageIndex(r)!).map((c) => c.src)).toEqual(["prod.sh"]);
    expect(stageIndex(r, "missing")).toBeUndefined();
    expect(r.starts.map((s) => s.path)).toEqual(["/base/common.sh"]);
    expect(r.stages.map((s) => s.workdir)).toEqual(["/base", "/base", "/"]);
  });

  it("reads a cd after then, if and do, and does not trust one after || or else", () => {
    expect(paths("FROM a\nWORKDIR /w\nRUN if cd tools; then ./a.sh; fi\nRUN for x in 1; do cd kit; ./b.sh; done\nRUN cd one || cd two; ./c.sh\nRUN cd one || cd two\nRUN ./d.sh\nRUN test -d x || mkdir x && cd x && ./e.sh\nRUN cd one && ./f.sh || ./g.sh\nRUN if true; then cd one; else cd two; fi; ./h.sh")).toEqual(["/w/tools/a.sh@3", "/w/kit/b.sh@4", "/w/d.sh@7", "/w/one/f.sh@9", "/w/one/g.sh@9"]);
  });

  it("maps a container path to the repository only through a COPY or ADD, never a guess", () => {
    const copies = dockerfileReads([
      "FROM a", "WORKDIR /srv", "COPY scripts/ /app/scripts/", "COPY entry.sh /usr/local/bin/entry", "COPY kit.sh /opt/", "ADD tools ./tools", "COPY --from=build /out /app/out", "COPY ../outside.sh /x/", "COPY $SRC /y/", "COPY *.sh /glob/",
    ].join("\n")).copies;
    const at = (p: string) => copies.flatMap((c) => mappedPaths(p, c));
    expect(at("/app/scripts/x.sh")).toEqual(["scripts/x.sh"]);
    expect(at("/usr/local/bin/entry")).toEqual(["entry.sh"]);
    // A file source and a folder source cannot both exist, so the caller's existence check picks the one that does.
    expect(at("/opt/kit.sh")).toEqual(["kit.sh", "kit.sh/kit.sh"]);
    expect(at("/srv/tools/seed.py")).toEqual(["tools/seed.py"]);
    // The container's own files, a stage's output, a path above the context and a variable one map to nothing.
    expect([at("/bin/sh"), at("/app/out/x.sh"), at("/x/outside.sh"), at("/y/z.sh"), at("/glob/a.sh")]).toEqual([[], [], [], [], []]);
  });
});

describe("the scripts a compose service starts", () => {
  it("reads a command as a string or a list, and an entrypoint instead of its arguments", () => {
    const doc = parseSimpleYaml("services:\n  a:\n    command: /app/run.sh --fast\n  b:\n    entrypoint: [\"/app/entry.sh\"]\n    command: [\"/app/args.sh\"]\n  c:\n    command: [\"bash\", \"./local.sh\"]\n    working_dir: /work\n");
    const starts = composeNames(doc).services.map((s) => s.starts.flatMap((x) => composeStartPaths(x, "/work")));
    expect(starts).toEqual([["/app/run.sh"], ["/app/entry.sh"], ["/work/local.sh"]]);
    // With no working directory a relative script is not placed.
    expect(composeStartPaths({ text: "./local.sh" }, undefined)).toEqual([]);
  });
});

describe("run references from containers", () => {
  const files: Record<string, string> = {
    "docker-compose.yml": [
      "services:",
      "  league:", "    build: ./league", "    command: /app/scripts/serve.sh",
      "  referee:", "    image: whistle", "    volumes:", "      - ./tools:/opt/tools:ro", "    entrypoint: /opt/tools/ref.sh",
      "  mystery:", "    image: x", "    command: /app/scripts/serve.sh",
      "  dev:", "    build:", "      context: ./stages", "      target: dev", "    command: /app/dev.sh",
      "  prod:", "    build:", "      context: ./stages", "    command: /app/dev.sh",
    ].join("\n"),
    "stages/Dockerfile": "FROM a AS dev\nWORKDIR /app\nCOPY dev.sh .\nFROM b AS prod\nCOPY prod.sh /app/\n",
    "league/Dockerfile": ["FROM node", "WORKDIR /app", "COPY scripts/ ./scripts/", "COPY seed.py /seed/", "RUN ./scripts/build-car.sh", "RUN cd /seed && python3 seed.py", "RUN /usr/bin/true", "RUN ./scripts/missing.sh", "RUN /elsewhere/x.sh"].join("\n"),
  };
  const present = new Set(["stages/dev.sh", "stages/prod.sh", "stages/Dockerfile", "league/scripts/build-car.sh", "league/scripts/serve.sh", "league/seed.py", "tools/ref.sh", "scripts/serve.sh", "league/Dockerfile", "docker-compose.yml"]);
  it("resolves each through its own mapping, only to existing files, and nothing for an image it cannot map", async () => {
    const r = await infraReferences({ composeFiles: ["docker-compose.yml"], dockerfiles: ["league/Dockerfile", "stages/Dockerfile"], files: [...present], read: (f) => files[f], exists: async (f) => present.has(f) });
    const runs = (f: string) => (r[f] ?? []).filter((x) => x.construct === "run").map((x) => `${x.to}${x.line ? "@" + x.line : ""}:${x.resolved}`);
    expect(runs("league/Dockerfile")).toEqual(["league/scripts/build-car.sh@5:true", "league/seed.py@6:true"]);
    // `target: dev` reads the dev stage\u2019s copies (and its `/app` working directory); the default is the last stage, which never copied dev.sh.\n    expect(runs("docker-compose.yml")).toEqual(["league/scripts/serve.sh:true", "tools/ref.sh:true", "stages/dev.sh:true"]);
  });
});
