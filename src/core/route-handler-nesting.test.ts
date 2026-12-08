/**
 * A route whose handler is a bare name, where the file declares that name inside more than one function: the
 * route's handler link and its `routeMap` row name the function the route's line reaches (an app factory's own
 * inner function, or the top-level one for a route at the top level), never a namesake nested in another function.
 */
import { describe, it, expect } from "vitest";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeFile } from "./file-analyzer.js";
import { buildSymbolLinks } from "./symbol-linker.js";
import { dedupSymbolLinks } from "./symbol-dedup.js";
import { qualifyNestedSymbols } from "./owner-paths.js";
import type { FileAnalysis, ProjectAnalysis } from "../types/analysis.js";

async function analyze(rel: string, src: string, language: string): Promise<FileAnalysis> {
  const root = await mkdtemp(join(tmpdir(), "route-nesting-"));
  const out = await mkdtemp(join(tmpdir(), "route-nesting-out-"));
  await writeFile(join(root, rel), src);
  const result = await analyzeFile({
    file: { absolutePath: join(root, rel), relativePath: rel, language: language as never },
    frameworkIds: [], projectId: "root", outputOpts: { outputDir: out, pretty: false }, verbose: false, projectRoot: root, tsconfigAliases: new Map(),
  } as never);
  return result!.analysis;
}

/** The route's handler links (`route:… -> symbol@line`) and its routeMap handlers, as the finished summary spells them. */
function routeLinks(a: FileAnalysis): { links: string[]; handlers: string[] } {
  const symbolLinks = dedupSymbolLinks(buildSymbolLinks([a]));
  const routeMap = a.routes.map((r) => ({ ...r, filePath: a.filePath }));
  qualifyNestedSymbols({ symbolLinks, routeMap } as unknown as ProjectAnalysis, [a]);
  return {
    links: symbolLinks.filter((l) => l.sourceSymbol.startsWith("route:")).map((l) => `${l.sourceSymbol} -> ${l.targetSymbol}@${l.targetLine}`),
    handlers: routeMap.map((r) => `${r.path} ${r.handler}`),
  };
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
