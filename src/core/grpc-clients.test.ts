import { describe, it, expect } from "vitest";
import "../extractors/registry.js";
import { grpcClientCalls } from "./grpc-clients.js";
import { csharpGrpcStub, goGrpcStub, jsGrpcStub, jvmGrpcStub, pythonGrpcStub } from "../extractors/plugins/shared/grpc-stubs.js";
import type { CallInfo, FileAnalysis, FunctionInfo, RouteInfo } from "../types/analysis.js";

const file = (language: string, extra: Partial<FileAnalysis> = {}) => ({ filePath: `x.${language}`, language, imports: [], functions: [], classes: [], ...extra }) as unknown as FileAnalysis;
const goFile = file("go", { imports: [{ source: "google.golang.org/grpc", specifiers: [], isDefault: false, isNamespace: false, isType: false, line: 1 }] });

describe("protoc stub naming", () => {
  it("reads each language's stub types and the calls that build them", () => {
    expect(goGrpcStub("pb.NewCarServiceClient()", goFile)).toEqual({ service: "CarService", certain: true });
    expect(goGrpcStub("pb.CarServiceClient", file("go"))).toEqual({ service: "CarService", certain: false });
    expect(goGrpcStub("http.Client", goFile)).toBeNull();
    expect(goGrpcStub("redis.NewClient()", goFile)).toBeNull();
    expect(pythonGrpcStub("helloworld_pb2_grpc.GreeterStub")).toEqual({ service: "Greeter", certain: true });
    expect(pythonGrpcStub("GreeterStub")).toEqual({ service: "Greeter", certain: false });
    expect(jvmGrpcStub("CarServiceGrpc.CarServiceBlockingStub")).toEqual({ service: "CarService", certain: true });
    expect(jvmGrpcStub("CarServiceGrpc.newFutureStub()")).toEqual({ service: "CarService", certain: true });
    // The bare nested class, as the file imports it.
    const imports = { imports: [{ source: "demo.CarServiceGrpc.CarServiceBlockingStub", specifiers: [], isDefault: false, isNamespace: false, isType: false, line: 1 }] } as unknown as FileAnalysis;
    expect(jvmGrpcStub("CarServiceBlockingStub", imports)).toEqual({ service: "CarService", certain: true });
    expect(jvmGrpcStub("GarageBlockingStub", imports)).toBeNull();
    expect(jvmGrpcStub("CarServiceGrpcKt.CarServiceCoroutineStub")).toEqual({ service: "CarService", certain: true });
    expect(csharpGrpcStub("Greeter.GreeterClient")).toEqual({ service: "Greeter", certain: true });
    expect(csharpGrpcStub("Api.HttpClient")).toBeNull();
    const aliased = { imports: [{ source: "League.Grpc.Squad.SquadClient", specifiers: ["GrpcSquadClient"], isDefault: false, isNamespace: false, line: 1 }] } as unknown as FileAnalysis;
    expect(csharpGrpcStub("GrpcSquadClient", aliased)).toEqual({ service: "Squad", certain: true });
    expect(csharpGrpcStub("SquadClient", aliased)).toBeNull();
    expect(jsGrpcStub("CarService", file("typescript"))).toBeNull();
    expect(jsGrpcStub("CarService", file("typescript", { imports: [{ source: "@grpc/grpc-js" } as never] }))).toEqual({ service: "CarService", certain: false });
  });
});

describe("gRPC client calls", () => {
  const call = (name: string, line = 5): CallInfo => ({ name, kind: "internal", target: null, line }) as CallInfo;
  const fn = (name: string, calls: string[], localTypes: FunctionInfo["localTypes"] = []): FunctionInfo =>
    ({ name, params: [], calls: calls.map((c) => call(c)), localTypes, line: 1, endLine: 9, decorators: [], isExported: true, isAsync: false }) as unknown as FunctionInfo;
  const rpc = (type: string, method: string) => ({ path: `/${type}/${method}`, httpMethod: "POST", kind: "api", handler: method, contract: { type, method }, calls: [], middleware: [], line: 1 }) as RouteInfo;

  it("calls a declared service at its rpc's path, the method as declared, plumbing left out", () => {
    const go = { ...goFile, functions: [fn("main", ["pb.NewCarServiceClient", "client.GetCar", "client.Close"], [{ name: "client", type: "", from: "pb.NewCarServiceClient()" }])] } as FileAnalysis;
    const java = file("java", { classes: [{ name: "C", properties: [{ name: "stub", type: "CarServiceGrpc.CarServiceBlockingStub" }], methods: [fn("get", ["stub.withDeadlineAfter", "stub.getCar"])] } as never] });
    const cs = file("csharp", { functions: [fn("Greet", ["client.SayHelloAsync"], [{ name: "client", type: "Greeter.GreeterClient" }])] });
    const calls = grpcClientCalls([go, java, cs], [rpc("acme.cars.v1.CarService", "GetCar"), rpc("helloworld.Greeter", "SayHello")]);
    expect(calls.map((c) => [c.filePath, c.name, c.target, c.contract])).toEqual([
      ["x.go", "POST /acme.cars.v1.CarService/GetCar", "/acme.cars.v1.CarService/GetCar", undefined],
      ["x.java", "POST /acme.cars.v1.CarService/GetCar", "/acme.cars.v1.CarService/GetCar", undefined],
      ["x.csharp", "POST /helloworld.Greeter/SayHello", "/helloworld.Greeter/SayHello", undefined],
    ]);
  });

  it("reads a chain on a fresh stub, a bare rpc after it, and a module-level stub, but never a response getter of the same name", () => {
    const go = { ...goFile, functions: [
      { ...fn("getAd", ["pb.NewAdServiceClient().GetAds", "resp.GetAds"]), calls: [call("pb.NewAdServiceClient().GetAds", 3), call("resp.GetAds", 6)] },
      { ...fn("currencies", []), calls: [call("pb.NewCurrencyServiceClient", 10), call("GetSupportedCurrencies", 11), call("Unrelated", 14)] },
    ] } as FileAnalysis;
    const py = file("python", { functions: [
      { ...fn("<setup>", []), calls: [call("demo_pb2_grpc.ProductCatalogServiceStub", 40)] },
      fn("ListRecommendations", ["product_catalog_stub.ListProducts", "response.ListProducts"]),
      // The project's own wrapper, typed: not the stub.
      fn("main", ["client.ListProducts"], [{ name: "client", type: "CatalogClient" }]),
    ] });
    const routes = [rpc("league.AdService", "GetAds"), rpc("league.CurrencyService", "GetSupportedCurrencies"), rpc("league.ProductCatalogService", "ListProducts")];
    expect(grpcClientCalls([go, py], routes).map((c) => `${c.filePath}:${c.line} ${c.name}`)).toEqual([
      "x.go:3 POST /league.AdService/GetAds",
      "x.go:11 POST /league.CurrencyService/GetSupportedCurrencies",
      "x.python:5 POST /league.ProductCatalogService/ListProducts",
    ]);
  });

  it("reads the stub the nearest binding of a name states, never the function's own of that name", () => {
    const outer: FunctionInfo["localTypes"] = [{ name: "client", type: "CarServiceGrpc.CarServiceBlockingStub" }];
    const nearer = (facts: Partial<CallInfo>) => file("java", { functions: [{ ...fn("get", [], outer), calls: [{ ...call("client.getCar"), receiverUntyped: true, ...facts } as CallInfo] }] });
    const found = (f: FileAnalysis) => grpcClientCalls([f], [rpc("cup.CarService", "GetCar"), rpc("cup.GarageService", "GetCar")]).map((c) => c.name);
    expect(found(nearer({}))).toEqual([]);
    expect(found(nearer({ receiverType: "GarageServiceGrpc.GarageServiceBlockingStub" }))).toEqual(["POST /cup.GarageService/GetCar"]);
    expect(found(nearer({ receiverFrom: { from: "GarageServiceGrpc.newBlockingStub()" } }))).toEqual(["POST /cup.GarageService/GetCar"]);
  });

  it("reads an rpc on the stub a function of the file returns, and nothing when that function builds two (real-repo FP)", () => {
    const cs = file("csharp", { classes: [{ name: "GarageService", properties: [], methods: [
      // `private Garage.GarageClient GetGarageClient() => _client ??= new Garage.GarageClient(_channel);`
      { ...fn("GetGarageClient", []), calls: [call("new Garage.GarageClient", 30)] },
      { ...fn("LoadAsync", []), calls: [call("GetGarageClient().GetCarAsync", 12)] },
      { ...fn("ParkAsync", []), calls: [call("this.GetGarageClient().ParkCarAsync", 18)] },
      // A helper building two different stubs says nothing about which one its result is.
      { ...fn("GetAnyClient", []), calls: [call("new Garage.GarageClient", 40), call("new Pitlane.PitlaneClient", 41)] },
      { ...fn("StopAsync", []), calls: [call("GetAnyClient().GetCarAsync", 22)] },
    ] } as never] });
    const routes = [rpc("league.Garage", "GetCar"), rpc("league.Garage", "ParkCar"), rpc("league.Pitlane", "GetCar")];
    expect(grpcClientCalls([cs], routes).map((c) => `${c.line} ${c.name}`)).toEqual([
      "12 POST /league.Garage/GetCar",
      "18 POST /league.Garage/ParkCar",
    ]);
  });

  it("names a service no .proto here declares by its contract, and an uncertain spelling only when declared", () => {
    const py = file("python", { functions: [fn("run", ["stub.SayHello"], [{ name: "stub", type: "helloworld_pb2_grpc.GreeterStub" }])] });
    const js = file("typescript", { imports: [{ source: "@grpc/grpc-js" } as never], functions: [fn("go", ["client.getCar", "cache.get"], [{ name: "client", type: "CarService" }, { name: "cache", type: "Cache" }])] });
    const calls = grpcClientCalls([py, js], []);
    expect(calls.map((c) => [c.name, c.target, c.contract])).toEqual([["Greeter.SayHello", null, { type: "Greeter", method: "SayHello" }]]);
  });
});

describe("gRPC client calls column", () => {
  it("carries the call's column when it has one", () => {
    const c = (name: string, line: number, column?: number) => ({ name, kind: "internal", target: null, line, ...(column !== undefined ? { column } : {}) }) as unknown as CallInfo;
    const go = { ...goFile, functions: [{ name: "main", params: [], localTypes: [{ name: "client", type: "", from: "pb.NewCarServiceClient()" }], calls: [c("pb.NewCarServiceClient", 2, 4), c("client.GetCar", 3, 9), c("client.GetCar", 4)], line: 1, endLine: 9, decorators: [], isExported: true, isAsync: false }] } as unknown as FileAnalysis;
    const routes = [{ path: "/acme.CarService/GetCar", httpMethod: "POST", kind: "api", handler: "GetCar", contract: { type: "acme.CarService", method: "GetCar" }, calls: [], middleware: [], line: 1 }] as unknown as RouteInfo[];
    expect(grpcClientCalls([go], routes).map((x) => [x.line, x.column])).toEqual([[3, 9], [4, undefined]]);
  });
});
