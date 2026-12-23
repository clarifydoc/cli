/**
 * A route whose handler is a bare name, where the file declares that name inside more than one function: the
 * route's handler link and its `routeMap` row name the function the route's line reaches (an app factory's own
 * inner function, or the top-level one for a route at the top level), not a namesake nested in another function.
 */
import { describe, it, expect } from "vitest";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeFile } from "./file-analyzer.js";
import { buildSymbolLinks } from "./symbol-linker.js";
import { dedupSymbolLinks } from "./symbol-dedup.js";
import { qualifyNestedSymbols } from "./owner-paths.js";
import { routeHandlerKey, synthesizeApiRouteSymbolLinks } from "./api-route-symbol-links.js";
import { computeTraceImpact } from "./trace-impact.js";
import { attachHandlerParams } from "./request-schemas.js";
import { handlerInFile } from "./route-handler-scope.js";
import type { FileAnalysis, ProjectAnalysis } from "../types/analysis.js";

async function analyze(rel: string, src: string, language: string): Promise<FileAnalysis> {
  const root = await mkdtemp(join(tmpdir(), "route-nesting-"));
  const out = await mkdtemp(join(tmpdir(), "route-nesting-out-"));
  await writeFile(join(root, rel), src);
  const result = await analyzeFile({
    file: { absolutePath: join(root, rel), relativePath: rel, language: language as never },
    frameworkIds: rel.endsWith(".tsx") ? ["react"] : [], projectId: "root", outputOpts: { outputDir: out, pretty: false }, verbose: false, projectRoot: root, tsconfigAliases: new Map(),
  } as never);
  return result!.analysis;
}

/** The files' handler links and `routeMap` rows, as the finished summary spells them. */
function linked(analyses: FileAnalysis[]) {
  const symbolLinks = dedupSymbolLinks(buildSymbolLinks(analyses));
  const routeMap = analyses.flatMap((a) => a.routes.map((r) => ({ ...r, filePath: a.filePath })));
  qualifyNestedSymbols({ symbolLinks, routeMap } as unknown as ProjectAnalysis, analyses);
  return { links: symbolLinks.filter((l) => l.sourceSymbol.startsWith("route:")), handlers: routeMap.map((r) => `${r.path} ${r.handler}`) };
}

/** The route's handler links (`route:… -> symbol@line`) and its routeMap handlers. */
function routeLinks(a: FileAnalysis): { links: string[]; handlers: string[] } {
  const { links, handlers } = linked([a]);
  return { links: links.map((l) => `${l.sourceSymbol} -> ${l.targetSymbol}@${l.targetLine}`), handlers };
}

describe("a route's bare handler where the file nests namesakes", () => {
  it("an app factory's route links its own inner function, not the namesake a later function nests", async () => {
    const a = await analyze("app.py", `from flask import Flask


def create_app():
    app = Flask(__name__)

    @app.route('/players/<int:pid>')
    def show_player(pid):
        return str(pid)

    return app


def create_garage():
    def show_player():
        return 'decoy'
    return show_player
`, "python");
    expect(routeLinks(a)).toEqual({
      links: ["route:GET /players/<int:pid> -> create_app.show_player@8"],
      handlers: ["/players/<int:pid> create_app.show_player"],
    });
  });

  it("the row names the factory's inner function when the namesake comes first", async () => {
    const a = await analyze("app.py", `from flask import Flask


def create_garage():
    def show_player():
        return 'decoy'
    return show_player


def create_app():
    app = Flask(__name__)

    @app.route('/players/<int:pid>')
    def show_player(pid):
        return str(pid)

    return app
`, "python");
    expect(routeLinks(a)).toEqual({
      links: ["route:GET /players/<int:pid> -> create_app.show_player@14"],
      handlers: ["/players/<int:pid> create_app.show_player"],
    });
  });

  it("a route at the top level links the top-level function, not a later function's inner namesake", async () => {
    const a = await analyze("app.py", `from flask import Flask

app = Flask(__name__)


@app.route('/clubs')
def list_clubs():
    return 'clubs'


def build_league():
    def list_clubs():
        return 'decoy'
    return list_clubs
`, "python");
    expect(routeLinks(a)).toEqual({
      links: ["route:GET /clubs -> list_clubs@7"],
      handlers: ["/clubs list_clubs"],
    });
  });

  it("a routeMap row never takes its handler from a guess among namesakes (an AMBIGUOUS route link)", async () => {
    const a = await analyze("app.py", `def create_garage():
    def show_player():
        return 'decoy'
    return show_player


def create_league():
    def show_player():
        return 'other'
    return show_player
`, "python");
    const routeMap = [{ path: "/players", httpMethod: "GET", kind: "api", handler: "show_player", line: 1, calls: [], middleware: [], filePath: a.filePath }];
    const symbolLinks = [{
      sourceFile: a.filePath, sourceSymbol: "route:GET /players", sourceLine: 1, callName: "show_player", targetFile: a.filePath,
      targetSymbol: "show_player", targetLine: 8, confidence: "AMBIGUOUS", strategy: "unique-global", relation: "calls",
    }];
    qualifyNestedSymbols({ symbolLinks, routeMap } as unknown as ProjectAnalysis, [a]);
    expect(routeMap[0]!.handler).toBe("create_garage.show_player");
    symbolLinks[0]!.targetSymbol = "show_player";
    symbolLinks[0]!.confidence = "EXTRACTED";
    routeMap[0]!.handler = "show_player";
    qualifyNestedSymbols({ symbolLinks, routeMap } as unknown as ProjectAnalysis, [a]);
    expect(routeMap[0]!.handler).toBe("create_league.show_player");
  });

  it("a handler registered by name inside a function takes that function's inner one (JavaScript)", async () => {
    const a = await analyze("server.js", `const express = require("express");

function mountClubs(app) {
  app.get("/clubs", listClubs);
  function listClubs(req, res) {
    res.json([]);
  }
}

function mountGarage() {
  function listClubs() {
    return "decoy";
  }
  return listClubs;
}

module.exports = { mountClubs, mountGarage };
`, "javascript");
    expect(routeLinks(a).links).toEqual(["route:GET /clubs -> mountClubs.listClubs@5"]);
  });
});

/** Every file's route links with where they land and how sure they are. */
async function routesOf(files: Record<string, string>): Promise<{ links: string[]; handlers: string[]; analyses: FileAnalysis[] }> {
  const analyses: FileAnalysis[] = [];
  for (const [rel, src] of Object.entries(files)) analyses.push(await analyze(rel, src, rel.endsWith(".py") ? "python" : rel.endsWith(".tsx") ? "typescript" : "javascript"));
  const { links, handlers } = linked(analyses);
  return { links: links.map((l) => `${l.sourceSymbol} -> ${l.targetFile} ${l.targetSymbol}@${l.targetLine} ${l.confidence}`), handlers, analyses };
}

const CARS = `import { Car } from "./models.js";
export async function showCar(req, res) {
  res.json(await Car.findOne({ color: req.query.color }));
}
`;
const NESTED = `function buildGarage() {
  function showCar(req, res) {
    res.json({ size: req.query.size });
  }
  return { showCar };
}
`;

describe("a route's bare handler that the file binds to something else than its nested namesake", () => {
  it("links the import, not the namesake an app factory nests (Python)", async () => {
    const { links, handlers } = await routesOf({
      "views.py": "def show_match():\n    return 'match'\n",
      "app.py": `from flask import Flask
from views import show_match


def create_app():
    def show_match():
        return 'nested'
    return Flask(__name__)


app = create_app()
app.add_url_rule("/matches", view_func=show_match)
`,
    });
    expect(links).toEqual(["route:GET /matches -> views.py show_match@1 EXTRACTED"]);
    expect(handlers).toEqual(["/matches show_match"]);
  });

  it("links the import, under its own name or another (JavaScript)", async () => {
    const { links, handlers } = await routesOf({
      "cars.js": `${CARS}export function displayCar() {}\n`,
      "server.js": `import express from "express";\nimport { showCar } from "./cars.js";\nconst app = express();\n${NESTED}app.get("/cars", showCar);\n`,
      "bays.js": `import express from "express";\nimport { showCar as displayCar } from "./cars.js";\nconst app = express();\nfunction build() {\n  const displayCar = () => 1;\n  return displayCar;\n}\napp.get("/bays", displayCar);\n`,
    });
    expect(links.sort()).toEqual([
      "route:GET /bays -> cars.js showCar@2 EXTRACTED",
      "route:GET /cars -> cars.js showCar@2 EXTRACTED",
    ]);
    expect(handlers.sort()).toEqual(["/bays displayCar", "/cars showCar"]);
  });

  it("links the imported page of a route element, not a component another one nests", async () => {
    const { links } = await routesOf({
      "Dashboard.tsx": "export function Dashboard() { return <div/>; }\n",
      "App.tsx": `import { Routes, Route } from "react-router-dom";
import { Dashboard } from "./Dashboard";
function Shell() {
  const Dashboard = () => <div/>;
  return <Dashboard/>;
}
export default function App() {
  return <Routes><Route path="/dash" element={<Dashboard/>}/></Routes>;
}
`,
    });
    expect(links).toEqual(["route:USE /dash -> Dashboard.tsx Dashboard@1 EXTRACTED"]);
  });

  it("links nothing where the only function of the name is nested out of the route's sight", async () => {
    const js = await routesOf({ "server.js": `const express = require("express");\nconst app = express();\nfunction build() {\n  function showCar(req, res) { res.json({}); }\n  return 1;\n}\napp.get("/cars", showCar);\n` });
    expect(js.links).toEqual([]);
    expect(js.handlers).toEqual(["/cars showCar"]);
    const py = await routesOf({ "app.py": `from flask import Flask\napp = Flask(__name__)\n\n\ndef build():\n    def show_car():\n        return 'nested'\n    return 1\n\n\napp.add_url_rule("/cars", view_func=show_car)\n` });
    expect(py.links).toEqual([]);
    expect(py.handlers).toEqual(["/cars show_car"]);
  });

  it("a nested function that closes its holder is nested (Python states no columns)", async () => {
    const own = await routesOf({ "app.py": `from flask import Flask
app = Flask(__name__)


@app.route("/clubs")
def list_clubs():
    return 'clubs'


def register(app):
    @app.route("/inner")
    def list_clubs():
        return 'nested'
` });
    expect(own.links).toEqual(["route:GET /clubs -> app.py list_clubs@6 EXTRACTED", "route:GET /inner -> app.py register.list_clubs@12 EXTRACTED"]);
    expect(own.handlers).toEqual(["/clubs list_clubs", "/inner register.list_clubs"]);
    const nested = `def register(app):\n    def show_match():\n        return 'nested'\n\n\napp.add_url_rule("/matches", view_func=show_match)\n`;
    const imported = await routesOf({
      "views.py": "def show_match():\n    return 'match'\n",
      "app.py": `from flask import Flask\nfrom views import show_match\napp = Flask(__name__)\n\n\n${nested}`,
    });
    expect(imported.links).toEqual(["route:GET /matches -> views.py show_match@1 EXTRACTED"]);
    const unbound = await routesOf({ "app.py": `from flask import Flask\napp = Flask(__name__)\n\n\n${nested}` });
    expect(unbound.links).toEqual([]);
  });

  it("links the import of the function around the route, not a function outside of it", async () => {
    const { links } = await routesOf({
      "views.py": "def show_match():\n    return 'match'\n",
      "app.py": `from flask import Flask\n\n\ndef show_match():\n    return 'outside'\n\n\ndef create_app():\n    from views import show_match\n    app = Flask(__name__)\n    app.add_url_rule("/matches", view_func=show_match)\n    return app\n`,
    });
    expect(links).toEqual(["route:GET /matches -> views.py show_match@1 EXTRACTED"]);
  });

  it("links nothing for a name another function's result binds", async () => {
    const { links } = await routesOf({ "server.js": `const express = require("express");\nconst { makeBay } = require("./bay");\nconst app = express();\n${NESTED}const { showCar } = makeBay();\napp.get("/cars", showCar);\n` });
    expect(links).toEqual([]);
  });

  it("a middleware name follows the same rule", async () => {
    const { analyses } = await routesOf({ "server.js": `const express = require("express");
const app = express();
function build() {
  function logLap(req, res, next) { next(); }
  return 1;
}
app.get("/laps", logLap, (req, res) => { res.json({}); });
` });
    expect(buildSymbolLinks(analyses).filter((l) => l.sourceSymbol.startsWith("route:"))).toEqual([]);
    const two = await routesOf({ "server.js": `const express = require("express");
const app = express();
function buildLap() {
  function logLap(req, res, next) { next(); }
  return { logLap };
}
function buildPit() {
  function logLap(req, res, next) { next(); }
  return { logLap };
}
const { logLap } = buildLap();
app.get("/laps", logLap, (req, res) => { res.json({}); });
` });
    expect(two.links).toEqual(["route:GET /laps -> server.js buildLap.logLap@4 EXTRACTED"]);
  });

  it("a guard inherited from a mount is not placed by the route's line in another file", async () => {
    const { analyses } = await routesOf({
      "app.js": `const express = require("express");
const cars = require("./cars");
function createApp(db) {
  const app = express();
  function requireBadge(req, res, next) { next(); }
  app.use("/cars", requireBadge, cars);
  return app;
}
module.exports = createApp;
`,
      "cars.js": `const express = require("express");\nconst router = express.Router();\n${"// bay\n".repeat(20)}router.get("/:id", (req, res) => { res.json({}); });\nmodule.exports = router;\n`,
    });
    analyses.find((a) => a.filePath === "cars.js")!.routes[0]!.inheritedMiddleware = [{ file: "app.js", calls: ["requireBadge"] }];
    const links = buildSymbolLinks(analyses).filter((l) => l.callName === "requireBadge" && l.sourceSymbol === "route:GET /:id");
    expect(links).toMatchObject([{ sourceFile: "cars.js", targetFile: "app.js", targetLine: 5, confidence: "EXTRACTED" }]);
  });
});

describe("a route's bare handler that a value brings out of the function nesting it", () => {
  const app = `const express = require("express");\nconst app = express();\n`;
  it("keeps the function its factory hands back", async () => {
    const { links, handlers } = await routesOf({ "server.js": `${app}${NESTED}const { showCar } = buildGarage();\napp.get("/cars", showCar);\n` });
    expect(links).toEqual(["route:GET /cars -> server.js buildGarage.showCar@4 EXTRACTED"]);
    expect(handlers).toEqual(["/cars buildGarage.showCar"]);
    const py = await routesOf({ "app.py": `from flask import Flask\napp = Flask(__name__)\n\n\ndef build_garage():\n    def show_car():\n        return 'car'\n    return show_car\n\n\nshow_car = build_garage()\napp.add_url_rule("/cars", view_func=show_car)\n` });
    expect(py.links).toEqual(["route:GET /cars -> app.py build_garage.show_car@6 EXTRACTED"]);
  });

  it("takes the factory the code calls, of two that nest the name", async () => {
    const { links } = await routesOf({ "server.js": `${app}${NESTED}function buildBay() {\n  function showCar(req, res) { res.json([]); }\n  return { showCar };\n}\nconst { showCar } = buildGarage();\napp.get("/cars", showCar);\n` });
    expect(links).toEqual(["route:GET /cars -> server.js buildGarage.showCar@4 EXTRACTED"]);
  });

  it("keeps it as inferred through a value, another function, a parameter, and a binding no fact states", async () => {
    const handedOn = [
      `const garage = buildGarage();\nconst { showCar } = garage;\napp.get("/cars", showCar);\n`,
      `let showCar;\nfunction init() {\n  ({ showCar } = buildGarage());\n}\ninit();\napp.get("/cars", showCar);\n`,
      `function mount(router, showCar) {\n  app.get("/cars", showCar);\n}\nmount(app, buildGarage().showCar);\n`,
      `function mount() {\n  let showCar;\n  ({ showCar } = buildGarage());\n  app.get("/cars", showCar);\n}\nmount();\n`,
      `const { car: showCar } = buildGarage();\napp.get("/cars", showCar);\n`,
      `function withLog(handlers) { return handlers; }\nconst { showCar } = withLog(buildGarage());\napp.get("/cars", showCar);\n`,
      `const one = () => buildGarage();\nconst two = () => one();\nconst three = () => two();\nconst { showCar } = three();\napp.get("/cars", showCar);\n`,
      `buildGarage().then(({ showCar }) => {\n  app.get("/cars", showCar);\n});\n`,
      `connect((db) => {\n  let showCar = null;\n  showCar = buildGarage(db);\n  app.get("/cars", showCar);\n});\n`,
    ];
    for (const rest of handedOn) {
      const { links } = await routesOf({ "server.js": `${app}${NESTED}${rest}` });
      expect(links, rest).toEqual(["route:GET /cars -> server.js buildGarage.showCar@4 INFERRED"]);
    }
  });

  it("reads the factory call in the body of an exported anonymous function", async () => {
    const mount = (path: string) => `${NESTED}module.exports = (app, db) => {\n  const { showCar } = buildGarage(db);\n  app.get("${path}", showCar);\n  app.post("${path}", showCar, (req, res) => res.end());\n};\n`;
    const { links, handlers } = await routesOf({ "cars.js": mount("/cars"), "bays.js": mount("/bays") });
    expect(links.sort()).toEqual([
      "route:GET /bays -> bays.js buildGarage.showCar@2 EXTRACTED",
      "route:GET /cars -> cars.js buildGarage.showCar@2 EXTRACTED",
      "route:POST /bays -> bays.js buildGarage.showCar@2 EXTRACTED",
      "route:POST /cars -> cars.js buildGarage.showCar@2 EXTRACTED",
    ]);
    expect(handlers[0]).toBe("/cars buildGarage.showCar");
  });

  it("keeps it inside an anonymous function whose body no row states", async () => {
    const { links } = await routesOf({ "cars.js": `${NESTED}module.exports = [(app, db) => {\n  const { showCar } = buildGarage(db);\n  app.get("/cars", showCar);\n}];\n` });
    expect(links).toEqual(["route:GET /cars -> cars.js buildGarage.showCar@2 INFERRED"]);
  });

  it("keeps it where the module binds an imported name again, and only then", async () => {
    const views = "def show_match():\n    return 'match'\n";
    const app = (rest: string) => `from flask import Flask\nfrom views import show_match\nfrom kit import login_required\napp = Flask(__name__)\n\n\ndef build_match(base):\n    def show_match():\n        return base()\n    return show_match\n\n\n${rest}app.add_url_rule("/matches", view_func=show_match)\n`;
    const again = await routesOf({ "views.py": views, "app.py": app("show_match = build_match(show_match)\n") });
    expect(again.links).toEqual(["route:GET /matches -> app.py build_match.show_match@8 INFERRED"]);
    const guarded = await routesOf({ "views.py": views, "app.py": app("other = build_match(None)\nshow_match = login_required(show_match)\n") });
    expect(guarded.links).toEqual(["route:GET /matches -> views.py show_match@1 EXTRACTED"]);
  });
});

describe("a tie among nested namesakes", () => {
  it("is a guess in the link and no name in the row", async () => {
    const { links, handlers } = await routesOf({ "server.js": `const express = require("express");
const app = express();
${NESTED}function buildBay() {
  function showCar(req, res) { res.json([]); }
  return { showCar };
}
function mount(router, showCar) {
  app.get("/cars", showCar);
}
module.exports = { buildGarage, buildBay, mount };
` });
    expect(links).toEqual(["route:GET /cars -> server.js buildBay.showCar@10 AMBIGUOUS"]);
    expect(handlers).toEqual(["/cars showCar"]);
  });
});

describe("readers that find a route's handler by name agree with its link", () => {
  it("no root, parameter or client link on the namesake the file nests beside an import", async () => {
    const { analyses } = await routesOf({
      "cars.js": CARS,
      "server.js": `import express from "express";\nimport { showCar } from "./cars.js";\nconst app = express();\n${NESTED}app.get("/api/cars", showCar);\n`,
      "client.js": `export async function loadCars() {\n  return fetch("/api/cars");\n}\n`,
    });
    const server = analyses.find((a) => a.filePath === "server.js")!;
    const route = { ...server.routes[0]!, filePath: "server.js" };
    expect(handlerInFile(server, "showCar", route.line)).toBeNull();
    const spans = server.functions.map((f) => ({ symbol: f.name, line: f.line, endLine: f.endLine }));
    expect(routeHandlerKey(route, spans, () => null, undefined)).not.toBeNull();
    expect(routeHandlerKey(route, spans, () => null, server)).toBeNull();

    const link = { source: "client.js", sourceLine: 2, method: "GET", url: "/api/cars", target: "server.js", targetLine: route.line, handler: "showCar", routePath: "/api/cars", confidence: "EXTRACTED" as const };
    const [client] = synthesizeApiRouteSymbolLinks([link], analyses);
    expect(client).toMatchObject({ sourceSymbol: "loadCars", targetFile: "server.js", targetSymbol: "route:GET /api/cars", targetLine: route.line });

    const rows = [{ ...route, projectId: "root", params: undefined }];
    attachHandlerParams(rows as never, analyses);
    const names = ((rows[0]!.params ?? []) as { name: string }[]).map((p) => p.name);
    expect(names).toContain("color");
    expect(names).not.toContain("size");

    const impact = computeTraceImpact({
      analyses, routes: [route], screens: [], symbolDataAccess: [],
      symbolLinks: [{ sourceFile: "server.js", sourceSymbol: "buildGarage.showCar", sourceLine: 5, callName: "polish", targetFile: "polish.js", targetSymbol: "polish", targetLine: 1 }],
    } as never);
    expect(JSON.stringify([...impact])).not.toContain("polish.js");
  });
});
