import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";
import { dropUncalledRegistrarRoutes } from "./route-liveness.js";
import { jsKeepUncalledRoutes } from "../extractors/plugins/javascript/keep-uncalled-routes.js";
import { pythonKeepUncalledRoutes } from "../extractors/plugins/python/keep-uncalled-routes.js";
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

  it("looks a mount up in mountedFrom's file, not a namesake in the route file", () => {
    const clubs = {
      ...createEmptyAnalysis("clubs.js", "javascript"),
      routes: [api("/list", { mountedFrom: [{ file: "app.js", fn: "registerClubs" }] })],
      functions: [fn("registerClubs")],
    };
    const app = {
      ...createEmptyAnalysis("app.js", "javascript"),
      functions: [fn("registerClubs"), fn("boot", ["registerClubs"])],
    };
    dropUncalledRegistrarRoutes([app, clubs], []);
    expect(pathsOf(clubs)).toEqual(["GET /list"]);
  });

  it("strips symbol links whose source is a dropped route", () => {
    const app = {
      ...createEmptyAnalysis("app.js", "javascript"),
      functions: [fn("registerOld"), fn("clubs")],
      routes: [api("/legacy", { declaredIn: "registerOld", handler: "clubs" }), api("/health")],
    };
    const stale: SymbolLink = {
      sourceFile: "app.js", sourceSymbol: "route:GET /legacy", sourceLine: 1, callName: "clubs",
      targetFile: "app.js", targetSymbol: "clubs", targetLine: 2,
    };
    const health: SymbolLink = {
      sourceFile: "app.js", sourceSymbol: "route:GET /health", sourceLine: 3, callName: "h",
      targetFile: "app.js", targetSymbol: "h", targetLine: 3,
    };
    const { symbolLinks } = dropUncalledRegistrarRoutes([app], [stale, health]);
    expect(pathsOf(app)).toEqual(["GET /health"]);
    expect(symbolLinks.map((l) => l.sourceSymbol)).toEqual(["route:GET /health"]);
  });

  it("keeps the live twin's handler link when a dead registrar shares the path", () => {
    const app = {
      ...createEmptyAnalysis("app.py", "python"),
      functions: [fn("register_old"), fn("register_new"), fn("<setup>", ["register_new"])],
      routes: [
        api("/legacy", { declaredIn: "register_old", handler: "legacy_old" }),
        api("/legacy", { declaredIn: "register_new", handler: "legacy_new" }),
      ],
    };
    const live: SymbolLink = {
      sourceFile: "app.py", sourceSymbol: "route:GET /legacy", sourceLine: 8, callName: "legacy_new",
      targetFile: "app.py", targetSymbol: "register_new.legacy_new", targetLine: 8,
    };
    const dead: SymbolLink = {
      sourceFile: "app.py", sourceSymbol: "route:GET /legacy", sourceLine: 4, callName: "legacy_old",
      targetFile: "app.py", targetSymbol: "register_old.legacy_old", targetLine: 4,
    };
    const { symbolLinks } = dropUncalledRegistrarRoutes([app], [live, dead]);
    expect(pathsOf(app)).toEqual(["GET /legacy"]);
    expect(symbolLinks.map((l) => l.targetSymbol)).toEqual(["register_new.legacy_new"]);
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

describe("jsKeepUncalledRoutes / pythonKeepUncalledRoutes", () => {
  it("JS keeps a module.exports default and Python keeps a Flask factory", () => {
    const clubs = {
      ...createEmptyAnalysis("routes/clubs.js", "javascript"),
      functions: [fn("clubRoutes")],
      exports: [{ name: "default", kind: "default" as const, line: 1, sourceName: "clubRoutes" }],
    };
    expect(jsKeepUncalledRoutes(clubs.functions[0]!, clubs)).toBe(true);
    const factory = {
      ...createEmptyAnalysis("app.py", "python"),
      functions: [{ ...fn("create_app"), calls: [{ name: "Flask" } as never] }],
    };
    expect(pythonKeepUncalledRoutes(factory.functions[0]!, factory)).toBe(true);
  });
});

describe("goKeepUncalledRoutes", () => {
  it("keeps an exported function in a package nothing scanned imports, and not an unexported one", () => {
    /** The routes left of a Go library that an importer of `source` is scanned beside. */
    const leftBeside = (source: string): string[] => {
      const lib = {
        ...createEmptyAnalysis("garage/cars.go", "go"),
        functions: [fn("Mount"), fn("registerOld")],
        routes: [api("/cars", { declaredIn: "Mount" }), api("/legacy", { declaredIn: "registerOld" })],
      };
      const importer = {
        ...createEmptyAnalysis("main.go", "go"),
        imports: [{ source, specifiers: [source.split("/").pop()!], isDefault: false, isNamespace: false, isType: false, line: 1 }],
      };
      dropUncalledRegistrarRoutes([importer, lib], []);
      return pathsOf(lib);
    };
    expect(leftBeside("example.com/league/stadium")).toEqual(["GET /cars"]);
    expect(leftBeside("example.com/league/garage")).toEqual([]);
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

describe("Express require()(app) keeps the module.exports registrar", () => {
  it("require(\"./routes/clubs\")(app) keeps GET /clubs; an uncalled named registerOld drops", async () => {
    const { dir, summary } = await project({
      "package.json": JSON.stringify({ name: "league-api", dependencies: { express: "4.18.0" } }),
      "routes/clubs.js": `module.exports = function clubRoutes(app) {
  app.get("/clubs", (req, res) => res.json([]));
};
`,
      "app.js": `const express = require("express");
const app = express();
require("./routes/clubs")(app);
function registerOld(app) {
  app.get("/legacy", (req, res) => res.json([]));
}
app.listen(3000);
`,
    });
    expect(apiPaths(summary)).toEqual(["GET /clubs"]);
    await rm(dir, { recursive: true, force: true });
  }, 180_000);
});

describe("Express require().registerKits keeps the named export that is called", () => {
  it("require(\"./routes/kits\").registerKits(app) keeps GET /kits; uncalled registerOld drops", async () => {
    const { dir, summary } = await project({
      "package.json": JSON.stringify({ name: "league-api", dependencies: { express: "4.18.0" } }),
      "routes/kits.js": `module.exports.registerKits = function registerKits(app) {
  app.get("/kits", (req, res) => res.json([]));
};
module.exports.registerOld = function registerOld(app) {
  app.get("/legacy", (req, res) => res.json([]));
};
`,
      "app.js": `const express = require("express");
const app = express();
require("./routes/kits").registerKits(app);
app.listen(3000);
`,
    });
    expect(apiPaths(summary)).toEqual(["GET /kits"]);
    await rm(dir, { recursive: true, force: true });
  }, 180_000);
});

describe("Flask create_app factory keeps its routes (real-repo FP)", () => {
  it("an uncalled create_app still serves GET /clubs; uncalled register_old drops; leftover route: links go", async () => {
    const { dir, summary } = await project({
      "app.py": `from flask import Flask

def create_app():
    app = Flask(__name__)
    @app.route("/clubs")
    def clubs():
        return []
    return app

def register_old(app):
    @app.route("/legacy")
    def legacy():
        return []
`,
    });
    expect(apiPaths(summary)).toEqual(["GET /clubs"]);
    const leftover = (summary.symbolLinks ?? []).filter((l) =>
      l.sourceSymbol === "route:GET /legacy" || l.targetSymbol === "route:GET /legacy");
    expect(leftover).toEqual([]);
    await rm(dir, { recursive: true, force: true });
  }, 180_000);
});

describe("Quart make_app factory keeps its routes", () => {
  it("an uncalled make_app that constructs Quart still serves GET /clubs", async () => {
    const { dir, summary } = await project({
      "app.py": `from quart import Quart

def make_app():
    app = Quart(__name__)
    @app.route("/clubs")
    def clubs():
        return []
    return app
`,
    });
    expect(apiPaths(summary)).toEqual(["GET /clubs"]);
    await rm(dir, { recursive: true, force: true });
  }, 180_000);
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
