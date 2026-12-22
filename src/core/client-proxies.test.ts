import { describe, it, expect } from "vitest";
import { clientProxyCalls, dropProxiedDatabaseRows, markConsumedContracts, proxiedOnlyTypes } from "./client-proxies.js";
import type { FileAnalysis } from "../types/analysis.js";

const call = (name: string, line: number) => ({ name, kind: "cross-file" as const, target: null, line });

const registry = {
  filePath: "src/main/resources/clients.xml",
  language: "springxml",
  projectId: "billing",
  imports: [],
  functions: [],
  classes: [],
  httpClientRegistrations: [{ client: "com.acme.api.PlayerApi", scope: "project", proxyOf: "com.acme.api.PlayerApi", line: 4 }],
} as unknown as FileAnalysis;

const caller = {
  filePath: "src/main/java/com/acme/billing/Lookup.java",
  language: "java",
  projectId: "billing",
  imports: [{ source: "com.acme.api.PlayerApi", specifiers: ["PlayerApi"] }],
  functions: [],
  classes: [{
    name: "Lookup",
    properties: [{ name: "playerApi", type: "PlayerApi" }, { name: "cache", type: "Map<String, Player>" }],
    methods: [
      { name: "find", params: [{ name: "id", type: "String" }], calls: [call("playerApi.getPlayer", 10), call("cache.get", 11), call("playerApi.getPlayer(id).getName", 12)] },
      { name: "viaParam", params: [{ name: "api", type: "PlayerApi" }], calls: [call("api.createPlayer", 20), call("this.playerApi.deletePlayer", 21)] },
    ],
  }],
} as unknown as FileAnalysis;

describe("clientProxyCalls", () => {
  it("makes each call on a proxy-typed receiver an api-call naming its operation", () => {
    expect(clientProxyCalls([registry, caller]).map((c) => [c.line, c.name, c.contract, c.baseRef])).toEqual([
      [10, "PlayerApi.getPlayer", { type: "com.acme.api.PlayerApi", method: "getPlayer" }, { kind: "client", key: "com.acme.api.PlayerApi" }],
      [20, "PlayerApi.createPlayer", { type: "com.acme.api.PlayerApi", method: "createPlayer" }, { kind: "client", key: "com.acme.api.PlayerApi" }],
      [21, "PlayerApi.deletePlayer", { type: "com.acme.api.PlayerApi", method: "deletePlayer" }, { kind: "client", key: "com.acme.api.PlayerApi" }],
    ]);
  });

  it("types a name declared in two blocks by the block of each call", () => {
    const blocks = { ...caller, classes: [{ name: "Lookup", properties: [], methods: [{
      name: "find", params: [],
      localTypes: [{ name: "api", type: "PlayerApi", line: 9, endLine: 12 }, { name: "api", type: "Garage", line: 14, endLine: 16 }],
      calls: [call("api.getPlayer", 10), call("api.openDoor", 15)],
    }] }] } as unknown as FileAnalysis;
    expect(clientProxyCalls([registry, blocks]).map((c) => [c.line, c.name])).toEqual([[10, "PlayerApi.getPlayer"]]);
  });

  it("finds nothing when no proxy is registered, or the type imported is another one", () => {
    expect(clientProxyCalls([caller])).toEqual([]);
    const other = { ...caller, imports: [{ source: "com.other.PlayerApi", specifiers: ["PlayerApi"] }] } as unknown as FileAnalysis;
    expect(clientProxyCalls([registry, other])).toEqual([]);
  });

  it("takes the receiver type a plugin states for a proxy built in the call chain", () => {
    const chained = {
      ...caller,
      classes: [{
        name: "Lookup",
        properties: [],
        methods: [{ name: "find", params: [], calls: [
          { ...call("JAXRSClientFactory.fromClient(client, PlayerApi.class, true).getPlayer", 30), receiverType: "PlayerApi" },
          { ...call("ctx.getBean(Cache.class).get", 31), receiverType: "Cache" },
        ] }],
      }],
    } as unknown as FileAnalysis;
    expect(clientProxyCalls([registry, chained]).map((c) => [c.line, c.name, c.contract])).toEqual([
      [30, "PlayerApi.getPlayer", { type: "com.acme.api.PlayerApi", method: "getPlayer" }],
    ]);
  });

  it("follows a method of the class declared to return the proxy", () => {
    const helper = {
      ...caller,
      classes: [{
        name: "Lookup",
        properties: [],
        methods: [
          { name: "find", params: [], calls: [call("playerService(id).getPlayer", 40), call("this.playerService(id).getPlayer(id).getName", 41), call("cache(id).get", 42)] },
          { name: "playerService", params: [{ name: "id", type: "String" }], returnType: "PlayerApi", calls: [] },
          { name: "cache", params: [], returnType: "Map<String, Player>", calls: [] },
        ],
      }],
    } as unknown as FileAnalysis;
    expect(clientProxyCalls([registry, helper]).map((c) => [c.line, c.name])).toEqual([[40, "PlayerApi.getPlayer"]]);
  });
});

describe("proxiedOnlyTypes", () => {
  it("names a proxied API interface no class of the project implements (real-repo FP)", () => {
    const leagueRegistry = { ...registry, httpClientRegistrations: [
      ...registry.httpClientRegistrations!,
      { client: "com.acme.api.LeagueApi", scope: "project", proxyOf: "com.acme.api.LeagueApi", line: 9 },
    ] } as FileAnalysis;
    const server = { ...caller, filePath: "src/main/java/com/acme/billing/LeagueApiImpl.java", classes: [{ name: "LeagueApiImpl", extends: null, implements: ["LeagueApi"], methods: [], properties: [] }] } as unknown as FileAnalysis;
    expect([...proxiedOnlyTypes([leagueRegistry, caller, server])]).toEqual(["com.acme.api.PlayerApi"]);
    expect([...proxiedOnlyTypes([caller])]).toEqual([]);
  });
});

describe("markConsumedContracts", () => {
  type Row = { kind: string; path: string; filePath: string; contract?: { type: string; method: string }; consumed?: true };
  const wsdl = (type: string, method: string): Row => ({ kind: "api", path: `/${method}`, filePath: "src/main/resources/wsdl/fixtures.wsdl", contract: { type, method } });
  const isContract = (r: Row) => r.filePath.endsWith(".wsdl") || r.filePath.endsWith(".yaml");

  it("marks the bundled document's operations a project only calls through getPort (real-repo FP)", () => {
    const getFixture = wsdl("FixturesPort", "getFixture");
    const served = wsdl("LeaguePort", "getTable");
    const code: Row = { kind: "api", path: "/clubs", filePath: "src/ClubController.java", contract: { type: "com.acme.FixturesPort", method: "x" } };
    const n = markConsumedContracts([getFixture, served, code], new Set(["com.acme.fixtures.FixturesPort"]), isContract, () => false);
    expect(n).toBe(1);
    expect([getFixture.consumed, served.consumed, code.consumed]).toEqual([true, undefined, undefined]);
  });

  it("keeps an operation a code route implements, and a qualified type of another package", () => {
    const implemented = wsdl("FixturesPort", "getFixture");
    const otherPackage = { ...wsdl("com.acme.other.FixturesPort", "getFixture"), filePath: "api/openapi.yaml" };
    markConsumedContracts([implemented, otherPackage], new Set(["com.acme.fixtures.FixturesPort"]), isContract, (r) => r === implemented);
    expect([implemented.consumed, otherPackage.consumed]).toEqual([undefined, undefined]);
  });
});

describe("clientProxyCalls — a proxy held by another object", () => {
  it("reaches a proxy one member down a project class the receiver is typed as (real-repo FP)", () => {
    const apiDart = (filePath: string) => ({
      filePath,
      language: "dart",
      projectId: "mobile",
      imports: [],
      functions: [],
      classes: [{ name: "LeagueService", properties: [{ name: "clubsApi", type: "ClubsApi" }], methods: [] }],
      httpClientRegistrations: [{ client: "ClubsApi", scope: "project", proxyOf: "ClubsApi", line: 3 }],
    }) as unknown as FileAnalysis;
    const server = { filePath: "server/src/league.service.ts", language: "typescript", projectId: "server", imports: [], functions: [], classes: [{ name: "LeagueService", properties: [], methods: [] }] } as unknown as FileAnalysis;
    const repo = {
      filePath: "lib/repositories/club.repository.dart",
      language: "dart",
      projectId: "mobile",
      imports: [],
      functions: [],
      classes: [{ name: "ClubRepository", properties: [{ name: "_service", type: "LeagueService" }], methods: [{ name: "load", params: [], calls: [call("_service.clubsApi.getClub", 9), call("_service.other.getClub", 10)] }] }],
    } as unknown as FileAnalysis;
    expect(clientProxyCalls([apiDart("lib/services/league.service.dart"), server, repo]).filter((c) => c.filePath === repo.filePath).map((c) => [c.line, c.name])).toEqual([[9, "ClubsApi.getClub"]]);
  });
});

describe("dropProxiedDatabaseRows — a gRPC stub call", () => {
  it("drops the database row a stub call on the same line shadows, whatever the rpc's case", () => {
    const a = { filePath: "src/standings/client.js", dataSources: [
      { kind: "database", name: "client.getStandings", target: null, line: 54, calls: [] },
      { kind: "database", name: "db.query", target: null, line: 60, calls: [] },
    ] } as unknown as FileAnalysis;
    const dropped = dropProxiedDatabaseRows([a], [
      { kind: "api-call", name: "POST /league.StandingsService/GetStandings", target: "/league.StandingsService/GetStandings", line: 54, calls: [], filePath: "src/standings/client.js" },
    ]);
    expect(dropped).toBe(1);
    expect(a.dataSources.map((d) => d.name)).toEqual(["db.query"]);
  });
});

describe("clientProxyCalls column", () => {
  it("carries the source call's column, and none when the call has none", () => {
    const withCol = { ...caller, classes: [{ ...(caller as any).classes[0], methods: [{ name: "find", params: [], calls: [{ ...call("playerApi.getPlayer", 10), column: 12 }, call("playerApi.createPlayer", 11)] }] }] } as unknown as FileAnalysis;
    expect(clientProxyCalls([registry, withCol]).map((c) => [c.line, c.column])).toEqual([[10, 12], [11, undefined]]);
  });
});
