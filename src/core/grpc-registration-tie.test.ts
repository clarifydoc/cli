import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";
import type { ProjectAnalysis } from "../types/analysis.js";

const proto = (svc: string): string => `syntax = "proto3";
package league;
service ${svc} { rpc Kickoff (Req) returns (Res); }
message Req {}
message Res {}
`;

const FILES: Record<string, string> = {
  "py/league.proto": proto("MatchService"),
  "py/referee.py": `class Referee:
    def Kickoff(self, request, context):
        return None
`,
  "py/serve.py": `import league_pb2_grpc

def serve(s):
    league_pb2_grpc.add_MatchServiceServicer_to_server(Referee(), s)
`,
  "py/garage.py": `class Garage:
    def Kickoff(self):
        pass
`,
  "py/player.proto": proto("PlayerService"),
  "py/player.py": `import league_pb2_grpc

class PlayerServicer(league_pb2_grpc.PlayerServiceServicer):
    def Kickoff(self, request, context):
        return None
`,
  "go/go.mod": "module example.com/league\n\ngo 1.22\n",
  "go/club.proto": proto("ClubService"),
  "go/referee.go": `package league

type referee struct{}

func (r *referee) Kickoff(ctx context.Context, req *pb.Req) (*pb.Res, error) { return nil, nil }

func serve(s grpc.ServiceRegistrar) {
	pb.RegisterClubServiceServer(s, &referee{})
}
`,
  "go/garage.go": `package league

type Garage struct{}

func (g *Garage) Kickoff(ctx context.Context) error { return nil }
`,
  "go/table.proto": proto("TableService"),
  "go/table.go": `package league

import pb "example.com/league/leaguepb"

type tableServer struct {
	pb.UnimplementedTableServiceServer
}

func (t *tableServer) Kickoff(ctx context.Context, req *pb.Req) (*pb.Res, error) { return nil, nil }
`,
};

const BOTH: Record<string, string> = {
  "league.proto": proto("MatchService"),
  "impl.py": `import league_pb2_grpc

class MatchServicer(league_pb2_grpc.MatchServiceServicer):
    def Kickoff(self, request, context):
        return None
`,
  "referee.py": `class Referee:
    def Kickoff(self, request, context):
        return None

def serve(s):
    add_MatchServiceServicer_to_server(Referee(), s)
`,
};

describe("a gRPC handler tied only by registration", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-grpc-reg-"));
    for (const [rel, text] of Object.entries(FILES)) {
      await mkdir(dirname(join(dir, "app", rel)), { recursive: true });
      await writeFile(join(dir, "app", rel), text);
    }
    await analyze({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    summary = await loadReportSummary(join(dir, "out"));
  }, 60_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const joined = (rpcPath: string): string[] =>
    summary.symbolLinks
      .filter((l) => l.strategy === "spec-join" && l.sourceSymbol.includes(rpcPath))
      .map((l) => `${l.targetFile} ${l.targetSymbol}`)
      .sort();

  it("joins Python add_MatchServiceServicer_to_server(Referee(), s) and not a namesake decoy", () => {
    expect(joined("MatchService/Kickoff")).toEqual(["py/referee.py Referee.Kickoff"]);
  });

  it("joins Go RegisterClubServiceServer without an Unimplemented embed, not a namesake decoy", () => {
    expect(joined("ClubService/Kickoff")).toEqual(["go/referee.go referee.Kickoff"]);
  });

  it("still joins a Python Servicer subclass and a Go Unimplemented embed", () => {
    expect(joined("PlayerService/Kickoff")).toEqual(["py/player.py PlayerServicer.Kickoff"]);
    expect(joined("TableService/Kickoff")).toEqual(["go/table.go tableServer.Kickoff"]);
  });
});

describe("a Servicer subclass and a registration-only class of the same rpc", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-grpc-both-"));
    for (const [rel, text] of Object.entries(BOTH)) {
      await mkdir(dirname(join(dir, "app", rel)), { recursive: true });
      await writeFile(join(dir, "app", rel), text);
    }
    await analyze({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    summary = await loadReportSummary(join(dir, "out"));
  }, 60_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("joins neither: unique-or-nothing", () => {
    expect(summary.symbolLinks.filter((l) => l.strategy === "spec-join" && l.sourceSymbol.includes("MatchService/Kickoff"))).toEqual([]);
  });
});
