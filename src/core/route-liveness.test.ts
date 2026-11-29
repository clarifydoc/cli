import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";
import { dropUncalledRegistrarRoutes } from "./route-liveness.js";
import { goKeepUncalledRoutes } from "../extractors/plugins/go/router-fn-resolver.js";
import { createEmptyAnalysis, type FileAnalysis, type FunctionInfo, type ProjectAnalysis, type RouteInfo, type SymbolLink } from "../types/analysis.js";

const fn = (name: string, calls: string[] = []): FunctionInfo =>
  ({ name, params: [], returnType: null, isAsync: false, isExported: false, decorators: [], calls: calls.map((c) => ({ name: c }) as never), line: 1, endLine: 1 });

const api = (path: string, extra: Partial<RouteInfo> = {}): RouteInfo =>
  ({ path, httpMethod: "GET", kind: "api", handler: "h", calls: [], middleware: [], line: 1, ...extra });

const pathsOf = (a: FileAnalysis) => a.routes.filter((r) => r.kind === "api").map((r) => `${r.httpMethod} ${r.path}`).sort();

describe("dropUncalledRegistrarRoutes", () => {
  it("drops API routes whose registrar nothing calls, and keeps a called registrar and module-level routes", () => {
    const app = {
      ...createEmptyAnalysis("app.js", "javascript"),
      functions: [fn("registerOld"), fn("registerClubs")],
      routes: [api("/legacy", { declaredIn: "registerOld" }), api("/clubs", { declaredIn: "registerClubs" }), api("/health")],
    };
    const boot = { ...createEmptyAnalysis("boot.js", "javascript"), functions: [fn("boot", ["registerClubs"])] };
    dropUncalledRegistrarRoutes([app, boot], []);
    expect(pathsOf(app)).toEqual(["GET /clubs", "GET /health"]);
  });

  it("keeps a registrar a symbol link targets, an entry, and <setup>", () => {
    const app = {
      ...createEmptyAnalysis("app.js", "javascript"),
      functions: [fn("registerOld"), fn("main")],
      entryPoints: [{ kind: "cli-command" as const, name: "kickoff", handler: "registerOld", line: 1 }],
      routes: [
        api("/legacy", { declaredIn: "registerOld" }),
        api("/boot", { declaredIn: "main" }),
        api("/init", { declaredIn: "<setup>" }),
      ],
    };
    const link: SymbolLink = {
      sourceFile: "boot.js", sourceSymbol: "boot", sourceLine: 2, callName: "registerOld",
      targetFile: "app.js", targetSymbol: "registerOld", targetLine: 1,
    };
    dropUncalledRegistrarRoutes([app], [link]);
    expect(pathsOf(app)).toEqual(["GET /boot", "GET /init", "GET /legacy"]);
  });

  it("drops a composed mount whose registrar nothing calls", () => {
    const clubs = {
      ...createEmptyAnalysis("clubs.js", "javascript"),
      routes: [api("/list", { declaredIn: "registerClubs", mountedFrom: [{ file: "app.js", fn: "registerClubs" }] })],
      functions: [fn("listClubs")],
    };
    const old = {
      ...createEmptyAnalysis("old.js", "javascript"),
      routes: [api("/legacy", { mountedFrom: [{ file: "app.js", fn: "registerOld" }] })],
      functions: [fn("listOld")],
    };
    const app = {
      ...createEmptyAnalysis("app.js", "javascript"),
      functions: [fn("registerClubs"), fn("registerOld"), fn("boot", ["registerClubs"])],
    };
    dropUncalledRegistrarRoutes([app, clubs, old], []);
    expect(pathsOf(clubs)).toEqual(["GET /list"]);
    expect(pathsOf(old)).toEqual([]);
  });

  it("keeps a registrar handed on as a passed argument", () => {
    const app = {
      ...createEmptyAnalysis("app.js", "javascript"),
      functions: [
        fn("leagueRoutes"),
        { ...fn("<setup>"), calls: [{ name: "app.register" }, { name: "leagueRoutes", passed: "argument" }] as never },
      ],
      routes: [api("/stadiums/:id", { declaredIn: "leagueRoutes" })],
    };
    dropUncalledRegistrarRoutes([app], []);
    expect(pathsOf(app)).toEqual(["GET /stadiums/:id"]);
  });
});

describe("goKeepUncalledRoutes", () => {
  it("keeps an exported function in a package nothing scanned imports, and not an unexported one", () => {
    const lib = { ...createEmptyAnalysis("garage/cars.go", "go"), functions: [fn("Mount"), fn("registerOld")] };
    const user = { ...createEmptyAnalysis("main.go", "go"), imports: [] };
    expect(goKeepUncalledRoutes(lib.functions[0]!, lib, [user, lib])).toBe(true);
    expect(goKeepUncalledRoutes(lib.functions[1]!, lib, [user, lib])).toBe(false);
    const importer = {
      ...createEmptyAnalysis("main.go", "go"),
      imports: [{ source: "example.com/league/garage", specifiers: ["garage"], isDefault: false, isNamespace: false, isType: false, line: 1 }],
    };
    expect(goKeepUncalledRoutes(lib.functions[0]!, lib, [importer, lib])).toBe(false);
  });
});

async function project(files: Record<string, string>): Promise<{ dir: string; summary: ProjectAnalysis }> {
  const dir = await mkdtemp(join(tmpdir(), "cd-route-liveness-"));
  for (const [rel, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, "app", rel)), { recursive: true });
    await writeFile(join(dir, "app", rel), text);
  }
  await analyze({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
  return { dir, summary: await loadReportSummary(join(dir, "out")) };
}

const apiPaths = (summary: ProjectAnalysis) =>
  summary.routeMap.filter((r) => r.kind === "api").map((r) => `${r.httpMethod ?? "ANY"} ${r.path}`).sort();

describe("FastAPI include_router in an uncalled register_old (real-repo FP)", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    ({ dir, summary } = await project({
      "clubs.py": `from fastapi import APIRouter
router = APIRouter()
@router.get("/list")
def list_clubs():
    return []
`,
      "old.py": `from fastapi import APIRouter
router = APIRouter()
@router.get("/legacy")
def list_legacy():
    return []
`,
      "app.py": `from fastapi import FastAPI
from clubs import router as clubs
from old import router as old

app = FastAPI()

def register_clubs(app):
    app.include_router(clubs, prefix="/api/v2/clubs")

def register_old(app):
    app.include_router(old, prefix="/api/v2/old")

register_clubs(app)
`,
    }));
  }, 180_000);
  afterAll(async () => { await rm(dir, { recursive: true, force: true }); });

  it("keeps the called register_clubs mount and drops the uncalled register_old mount", () => {
    expect(apiPaths(summary)).toEqual(["GET /api/v2/clubs/list"]);
  });
});

describe("Express app.get in an uncalled registerOld", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    ({ dir, summary } = await project({
      "package.json": JSON.stringify({ name: "league-api", dependencies: { express: "4.18.0" } }),
      "app.js": `const express = require("express");
const app = express();
function registerClubs(app) {
  app.get("/clubs", (req, res) => res.json([]));
}
function registerOld(app) {
  app.get("/legacy", (req, res) => res.json([]));
}
registerClubs(app);
app.listen(3000);
`,
    }));
  }, 180_000);
  afterAll(async () => { await rm(dir, { recursive: true, force: true }); });

  it("keeps registerClubs and drops registerOld", () => {
    expect(apiPaths(summary)).toEqual(["GET /clubs"]);
  });
});

describe("Fastify register(plugin) keeps the plugin's routes", () => {
  it("a plugin handed to register is live, not an uncalled registrar", async () => {
    const { dir, summary } = await project({
      "package.json": JSON.stringify({ name: "league-api", dependencies: { fastify: "4.0.0" } }),
      "server.js": `const fastify = require("fastify");
const app = fastify();
async function leagueRoutes(server) {
  server.get("/stadiums/:id", async () => ({}));
}
app.register(leagueRoutes, { prefix: "/api" });
module.exports = app;
`,
    });
    expect(apiPaths(summary)).toEqual(["GET /api/stadiums/:id"]);
    await rm(dir, { recursive: true, force: true });
  }, 180_000);
});

describe("Express app.use in an uncalled registerOld", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    ({ dir, summary } = await project({
      "package.json": JSON.stringify({ name: "league-api", dependencies: { express: "4.18.0" } }),
      "clubs.js": `const { Router } = require("express");
const r = Router();
r.get("/list", (req, res) => res.json([]));
module.exports = r;
`,
      "old.js": `const { Router } = require("express");
const r = Router();
r.get("/legacy", (req, res) => res.json([]));
module.exports = r;
`,
      "app.js": `const express = require("express");
const clubs = require("./clubs");
const old = require("./old");
const app = express();
function registerClubs(app) {
  app.use("/api/v2/clubs", clubs);
}
function registerOld(app) {
  app.use("/api/v2/old", old);
}
registerClubs(app);
app.listen(3000);
`,
    }));
  }, 180_000);
  afterAll(async () => { await rm(dir, { recursive: true, force: true }); });

  it("keeps the called mount's prefix and drops the uncalled one", () => {
    expect(apiPaths(summary)).toEqual(["GET /api/v2/clubs/list"]);
  });
});

describe("Go registerOld is still dropped; func-ref still keeps a value-held registrar", () => {
  it("an uncalled registerOld is no live route beside a called registerClubs", async () => {
    const { dir, summary } = await project({
      "go.mod": "module example.com/league\n\ngo 1.22\n",
      "main.go": `package main

func registerClubs(g *gin.RouterGroup) { g.GET("/clubs", listClubs) }
func registerOld(g *gin.RouterGroup) { g.GET("/legacy", listClubs) }
func main() {
	r := gin.Default()
	registerClubs(r.Group("/api/v2"))
}
`,
    });
    expect(apiPaths(summary)).toEqual(["GET /api/v2/clubs"]);
    await rm(dir, { recursive: true, force: true });
  }, 180_000);

  it("a function stored as a value (func-ref) keeps its route", async () => {
    const { dir, summary } = await project({
      "go.mod": "module example.com/league\n\ngo 1.22\n",
      "main.go": `package main

func registerOld(g *gin.RouterGroup) { g.GET("/legacy", listClubs) }
var registerDocs = registerOld
func main() {
	r := gin.Default()
}
`,
    });
    expect(apiPaths(summary)).toEqual(["GET /legacy"]);
    await rm(dir, { recursive: true, force: true });
  }, 180_000);
});
