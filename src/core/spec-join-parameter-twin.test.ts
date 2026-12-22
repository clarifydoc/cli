import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { scanFiles, type Scan } from "./scan-testkit.js";

/**
 * A Go server registers one route per value of a method call (`"/"+m.Name()+"/state"`), read as one parameterized row;
 * its swagger document lists every value. Each listed row is that one route, handler and data included.
 */
const FILES: Record<string, string> = {
  "go.mod": "module league\n\ngo 1.22\n\nrequire github.com/labstack/echo/v4 v4.11.0\n",
  "docs/swagger.json": JSON.stringify({
    swagger: "2.0",
    info: { title: "League", version: "1.0" },
    paths: {
      "/api/import/fixtures/state": { get: { responses: { 200: { description: "ok" } } } },
      "/api/import/fixtures/state/history": { get: { responses: { 200: { description: "ok" } } } },
      "/api/export/fixtures/state": { get: { responses: { 200: { description: "ok" } } } },
      "/api/import/squads/state": { get: { responses: { 200: { description: "ok" } } } },
    },
  }, null, 2),
  "main.go": `package main

import (
	"github.com/labstack/echo/v4"

	"league/importer"
)

func main() {
	e := echo.New()
	api := e.Group("/api")
	g := api.Group("/import")
	fixtures := &importer.Web{Kind: "fixtures"}
	fixtures.Register(g)
	g.GET("/squads/state", importer.SquadState)
	x := api.Group("/export")
	paper := &importer.Paper{Kind: "fixtures"}
	paper.Register(x)
	sheet := &importer.Sheet{Kind: "tables"}
	sheet.Register(x)
	e.Start(":80")
}
`,
  "importer/sheet.go": `package importer

import "github.com/labstack/echo/v4"

type Sheet struct{ Kind string }

func (s *Sheet) Name() string { return s.Kind }

func (s *Sheet) Register(g *echo.Group) {
	g.GET("/"+s.Name()+"/state", s.State)
}

func (s *Sheet) State(c echo.Context) error { return c.JSON(200, s.Kind) }
`,
  "importer/paper.go": `package importer

import "github.com/labstack/echo/v4"

type Paper struct{ Kind string }

func (p *Paper) Name() string { return p.Kind }

func (p *Paper) Register(g *echo.Group) {
	g.GET("/"+p.Name()+"/state", p.State)
}

func (p *Paper) State(c echo.Context) error { return c.JSON(200, p.Kind) }
`,
  "importer/web.go": `package importer

import "github.com/labstack/echo/v4"

type Web struct{ Kind string }

func (w *Web) Name() string { return w.Kind }

func (w *Web) Register(g *echo.Group) {
	g.GET("/"+w.Name()+"/state", w.State)
}

func (w *Web) State(c echo.Context) error { return c.JSON(200, w.Kind) }

func SquadState(c echo.Context) error { return c.JSON(200, "squads") }
`,
};

describe("a contract row that names a value of a parameterized code route", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles(FILES);
  }, 60_000);
  afterAll(async () => {
    await scan.done();
  });

  const row = (path: string) => scan.summary.routeMap.find((r) => r.filePath === "docs/swagger.json" && r.path === path);

  const code = (path: string) => scan.summary.routeMap.filter((r) => r.filePath?.endsWith(".go") && r.path === path);

  it("is implemented by it, as an inference", () => {
    expect(code("/api/import/{Name}/state")).toMatchObject([{ handler: "w.State", registrar: "Web.Register", registrarHoles: [{ hole: "{Name}" }] }]);
    expect(row("/api/import/fixtures/state")?.implementedBy).toEqual({ filePath: "importer/web.go", line: 10, confidence: "INFERRED" });
  });

  it("is not where the exact route exists or the path is deeper", () => {
    expect(row("/api/import/squads/state")?.implementedBy).toMatchObject({ filePath: "main.go" });
    expect(row("/api/import/squads/state")?.implementedBy?.confidence).toBeUndefined();
    expect(row("/api/import/fixtures/state/history")?.implementedBy).toBeUndefined();
  });

  it("is left open between two registrars of one path, each of which keeps its own row", () => {
    expect(code("/api/export/{Name}/state").map((r) => r.filePath).sort()).toEqual(["importer/paper.go", "importer/sheet.go"]);
    expect(row("/api/export/fixtures/state")).toBeDefined();
    expect(row("/api/export/fixtures/state")?.implementedBy).toBeUndefined();
  });
});
