import { describe, it, expect } from "vitest";
import { grpcRegisterFacts } from "./grpc-register.js";

const py = (text: string): string[] => grpcRegisterFacts(text, "python").map((f) => {
  const d = f.data as { service: string; class: string };
  return `${d.service}:${d.class}`;
});
const go = (text: string): string[] => grpcRegisterFacts(text, "go").map((f) => {
  const d = f.data as { service: string; class: string };
  return `${d.service}:${d.class}`;
});

describe("gRPC register facts", () => {
  it("reads Python add_<Service>Servicer_to_server(<Class>(), s)", () => {
    expect(py("add_MatchServiceServicer_to_server(Referee(), s)")).toEqual(["MatchService:Referee"]);
    expect(py("league_pb2_grpc.add_MatchServiceServicer_to_server(Referee(), server)")).toEqual(["MatchService:Referee"]);
    expect(py("r = Referee()\nadd_MatchServiceServicer_to_server(r, s)")).toEqual(["MatchService:Referee"]);
  });

  it("skips the generated Python def and a commented-out call", () => {
    expect(py("def add_MatchServiceServicer_to_server(servicer, server):\n    pass")).toEqual([]);
    expect(py("# add_MatchServiceServicer_to_server(Referee(), s)")).toEqual([]);
  });

  it("reads Go Register<Service>Server(s, &class{}) and new(T)", () => {
    expect(go("pb.RegisterMatchServiceServer(s, &referee{})")).toEqual(["MatchService:referee"]);
    expect(go("RegisterMatchServiceServer(s, new(T))")).toEqual(["MatchService:T"]);
    expect(go("h := &referee{}\npb.RegisterMatchServiceServer(s, h)")).toEqual(["MatchService:referee"]);
    expect(go("h := new(T)\npb.RegisterMatchServiceServer(s, h)")).toEqual(["MatchService:T"]);
  });

  it("skips the generated Go func and a commented-out call", () => {
    expect(go("func RegisterMatchServiceServer(s grpc.ServiceRegistrar, srv MatchServiceServer) {}")).toEqual([]);
    expect(go("// pb.RegisterMatchServiceServer(s, &referee{})")).toEqual([]);
  });
});
