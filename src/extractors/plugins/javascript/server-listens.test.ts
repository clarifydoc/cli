import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import { extractServerListens } from "./server-listens.js";
import { parseSource } from "../../../parsers/parser-manager.js";

/**
 * A loopback request with a literal port reaches a route only on a server that listens there, or that a port
 * mapping, a dev proxy or a port read from the environment or a flag can bridge. The referee probes the pitch
 * server on 4141 (nothing listens there) and on 4142 (the pitch server).
 */
const REFEREE =
  "export const probeWrong = () => fetch('http://127.0.0.1:4141/pitch/health');\n" +
  "export const probeRight = () => fetch('http://127.0.0.1:4142/pitch/health');\n";
const pkg = (name: string) => JSON.stringify({ name, type: "module", dependencies: { express: "^4.0.0" } });
const pitch = (listen: string, head = "") =>
  "import express from 'express';\nimport http from 'node:http';\n" + head +
  "const app = express();\napp.get('/pitch/health', (req, res) => res.send('ok'));\n" + listen + "\n";

const PROJECTS: Record<string, Record<string, string>> = {
  literal: { "pitch/server.mjs": pitch("app.listen(4142);") },
  constant: { "pitch/server.mjs": pitch("app.listen(PITCH_PORT, () => {});", "const PITCH_PORT = 4142;\n") },
  createServer: { "pitch/server.mjs": pitch("const server = http.createServer(app);\nserver.listen({ port: 4142 });") },
  env: { "pitch/server.mjs": pitch("app.listen(process.env.PORT ?? 4142);") },
  flag: { "pitch/server.mjs": pitch("app.listen(port);", "const port = Number(process.argv.find((a) => a.startsWith('--port='))?.slice(7) ?? 4142);\n") },
  compose: {
    "pitch/server.mjs": pitch("app.listen(4142);"),
    "docker-compose.yml": "services:\n  pitch:\n    build: ./pitch\n    ports:\n      - \"4141:4142\"\n",
  },
  // A file-routed API route no server file reaches, beside a sidecar that listens on 4142: served on its own port.
  fileRouted: {
    "pitch/package.json": JSON.stringify({ name: "pitch", dependencies: { next: "^14.0.0", express: "^4.0.0" } }),
    "pitch/pages/api/pitch/health.js": "export default function handler(req, res) {\n  res.status(200).send('ok');\n}\n",
    "pitch/sidecar.mjs": "import express from 'express';\nconst app = express();\napp.listen(4142);\n",
    "referee/probe.mjs": REFEREE.replaceAll("/pitch/health", "/api/pitch/health"),
  },
  // Routers the server file imports, two hops away.
  mounted: {
    "pitch/server.mjs": "import express from 'express';\nimport app from './app.mjs';\nexpress().use(app).listen(4142);\n",
    "pitch/app.mjs": "import express from 'express';\nimport health from './routes/health.mjs';\nconst app = express();\napp.use(health);\nexport default app;\n",
    "pitch/routes/health.mjs": "import { Router } from 'express';\nconst router = Router();\nrouter.get('/pitch/health', (req, res) => res.send('ok'));\nexport default router;\n",
  },
  proxy: {
    "pitch/server.mjs": pitch("app.listen(4142);"),
    "referee/vite.config.js":
      "import { defineConfig } from 'vite';\nexport default defineConfig({ server: { port: 4141, proxy: { '/pitch': 'http://localhost:4142' } } });\n",
  },
};

describe("a loopback request to a port no server here listens on", () => {
  let dir: string;
  const routed: Record<string, string[]> = {};

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-listen-"));
    for (const [project, files] of Object.entries(PROJECTS)) {
      const all: Record<string, string> = { "pitch/package.json": pkg("pitch"), "referee/package.json": pkg("referee"), "referee/probe.mjs": REFEREE, ...files };
      for (const [rel, text] of Object.entries(all)) {
        await mkdir(dirname(join(dir, project, rel)), { recursive: true });
        await writeFile(join(dir, project, rel), text);
      }
      await analyze({ projectRoot: join(dir, project), outputDir: join(dir, `out-${project}`), lsp: false, gitHistory: false });
      const summary = await loadReportSummary(join(dir, `out-${project}`));
      routed[project] = (summary.apiRouteLinks ?? [])
        .filter((l) => l.source.startsWith("referee/probe.mjs"))
        .map((l) => `line ${l.sourceLine} ${l.routePath}`)
        .sort();
    }
  }, 240_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const both = ["line 1 /pitch/health", "line 2 /pitch/health"];
  const right = ["line 2 /pitch/health"];

  it("links only the request to the port the server listens on", () => {
    expect(routed.literal).toEqual(right);
    expect(routed.constant).toEqual(right);
    expect(routed.createServer).toEqual(right);
    expect(routed.mounted).toEqual(right);
  });

  it("keeps the link when a route file is one no server file reaches", () => {
    expect(routed.fileRouted).toEqual(["line 1 /api/pitch/health", "line 2 /api/pitch/health"]);
  });

  it("keeps the link when the port comes from the environment or a flag", () => {
    expect(routed.env).toEqual(both);
    expect(routed.flag).toEqual(both);
  });

  it("keeps the link when a port mapping or a dev proxy bridges the two ports", () => {
    expect(routed.compose).toEqual(both);
    expect(routed.proxy).toEqual(both);
  });
});

describe("extractServerListens", () => {
  const listens = async (src: string) => extractServerListens((await parseSource(src, "javascript" as never, "x.mjs"))!, src);

  it("reads literal, constant and option-object ports of servers, and an open port otherwise", async () => {
    expect(await listens("const app = express();\napp.listen(4142);\n")).toEqual([{ line: 2, port: 4142 }]);
    expect(await listens("const PORT = 4142;\nconst app = express();\napp.listen(PORT);\n")).toEqual([{ line: 3, port: 4142 }]);
    expect(await listens("const app = fastify();\nawait app.listen({ port: 4142, host: '0.0.0.0' });\n")).toEqual([{ line: 2, port: 4142 }]);
    expect(await listens("http.createServer(handler).listen('4142');\n")).toEqual([{ line: 1, port: 4142 }]);
    expect(await listens("const app = new Koa();\napp.listen(process.env.PORT || 4142);\n")).toEqual([{ line: 2 }]);
    expect(await listens("const app = express();\napp.listen(0);\n")).toEqual([{ line: 2 }]);
  });

  it("skips a TCP server and a listener callback", async () => {
    expect(await listens("const s = net.createServer();\ns.listen(4142);\n")).toEqual([]);
    expect(await listens("history.listen((location) => track(location));\n")).toEqual([]);
  });
});
