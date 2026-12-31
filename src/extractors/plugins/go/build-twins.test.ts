import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import type { ProjectAnalysis } from "../../../types/analysis.js";

/**
 * One function of a package written once per build (`//go:build`, a file name): a caller the default build compiles
 * runs the one of that build. A tag a run may set decides nothing.
 */
const FILES: Record<string, string> = {
  "go.mod": "module example.com/league\n\ngo 1.22\n",
  "club/club.go": `package club

type Fixtures interface{ Upcoming() []string }

type Table struct{}

func NewTable() *Table { return &Table{} }

func (t *Table) Upcoming() []string { return nil }

type Friendlies struct{}

func (f *Friendlies) Upcoming() []string { return nil }

type Server struct{ fixtures Fixtures }

func NewServer(fixtures Fixtures) *Server { return &Server{fixtures: fixtures} }

func (s *Server) Routes() []string { return s.fixtures.Upcoming() }

type Bus struct{}

func (b *Bus) Routes() []string { return nil }
`,
  "app/wire.go": `//go:build wireinject

package app

import (
	"example.com/league/club"
	"github.com/google/wire"
)

func Initialize() *club.Server {
	wire.Build(club.NewTable, wire.Bind(new(club.Fixtures), new(*club.Table)), club.NewServer)
	return nil
}
`,
  "app/wire_gen.go": `//go:build !wireinject

package app

import "example.com/league/club"

func Initialize() *club.Server {
	table := club.NewTable()
	return club.NewServer(table)
}
`,
  "app/pitch_unix.go": "//go:build !windows\n\npackage app\n\nfunc Pitch() int { return 1 }\n",
  "app/pitch_windows.go": "package app\n\nfunc Pitch() int { return 2 }\n",
  "app/trace.go": "//go:build !integration\n\npackage app\n\nfunc Trace() int { return 1 }\n",
  "app/trace_on.go": "//go:build integration\n\npackage app\n\nfunc Trace() int { return 2 }\n",
  "app/whistle_windows.go": "package app\n\nfunc Whistle() int { return 1 }\n",
  "app/stand.go": "package app\n\ntype Stand struct{}\n\nfunc (s *Stand) Whistle() int { return 2 }\n",
  "app/start.go": `package app

func Start() {
	Initialize().Routes()
	Pitch()
	Trace()
	Whistle()
}
`,
  "app/start_windows.go": "package app\n\nfunc StartHere() { Pitch() }\n",
  "cup/wire.go": `//go:build wireinject

package cup

func Draw() int { return 0 }
`,
  "cup/cup.go": "package cup\n\nfunc Begin() { Draw() }\n",
  "main.go": `package main

import "example.com/league/app"

func main() {
	server := app.Initialize()
	server.Routes()
	app.Pitch()
	app.Trace()
	app.Whistle()
}
`,
};

let dir: string;
let analysis: ProjectAnalysis;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "go-build-twins-"));
  for (const [file, source] of Object.entries(FILES)) {
    await mkdir(dirname(join(dir, "src", file)), { recursive: true });
    await writeFile(join(dir, "src", file), source);
  }
  await analyze({ projectRoot: join(dir, "src"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
  analysis = (await loadReportSummary(join(dir, "out"))) as ProjectAnalysis;
}, 60_000);

afterAll(() => rm(dir, { recursive: true, force: true }));

/** `call name -> file:symbol` for every call of one function. */
const linksOf = (file: string, symbol: string) =>
  (analysis.symbolLinks ?? [])
    .filter((l) => l.sourceFile === file && l.sourceSymbol === symbol && !l.navigational)
    .map((l) => `${l.callName} -> ${l.targetFile}:${l.targetSymbol} ${l.confidence}`)
    .sort();

describe("Go functions written once per build", () => {
  it("links a caller of the package to the one of the default build", () => {
    expect(linksOf("app/start.go", "Start").filter((l) => !l.includes("Routes"))).toEqual([
      "Initialize -> app/wire_gen.go:Initialize EXTRACTED",
      "Pitch -> app/pitch_unix.go:Pitch EXTRACTED",
      "Whistle -> app/whistle_windows.go:Whistle EXTRACTED",
    ]);
  });

  it("links a caller of another package, and types what the function returns", () => {
    expect(linksOf("main.go", "main")).toEqual([
      "app.Initialize -> app/wire_gen.go:Initialize INFERRED",
      "app.Pitch -> app/pitch_unix.go:Pitch INFERRED",
      "app.Whistle -> app/whistle_windows.go:Whistle INFERRED",
      "server.Routes -> club/club.go:Server.Routes INFERRED",
    ]);
  });

  it("leaves a caller of another build alone, and an injector with no written twin linked", () => {
    expect(linksOf("app/start_windows.go", "StartHere")).toEqual([]);
    expect(linksOf("cup/cup.go", "Begin")).toEqual(["Draw -> cup/wire.go:Draw EXTRACTED"]);
  });

  it("keeps what the injector binds", () => {
    expect(linksOf("club/club.go", "Server.Routes")).toEqual(["fixtures.Upcoming -> club/club.go:Table.Upcoming INFERRED"]);
  });
});
