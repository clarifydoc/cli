import { describe, it, expect } from "vitest";
import type { FileAnalysis, RouteInfo } from "../../../types/analysis.js";
import { ROUTER_CALL, resolveRouterFunctions } from "./router-functions.js";

const route = (path: string, owner?: string): RouteInfo =>
  ({ path, httpMethod: "GET", kind: "api", handler: null, calls: [], middleware: [], line: 1, ...(owner ? { owner } : {}) }) as RouteInfo;
const file = (filePath: string, routes: RouteInfo[], facts: FileAnalysis["routeFacts"] = []): FileAnalysis =>
  ({ filePath, routes, routeFacts: facts, functions: [], classes: [], imports: [] }) as unknown as FileAnalysis;
const call = (callee: string, prefix: string) => ({ kind: ROUTER_CALL, line: 3, data: { callee, prefix, relative: false, guards: [] } });
const named = (callee: string, _c: FileAnalysis, keysNamed: (fn: string) => string[]) => keysNamed(callee)[0] ?? null;

describe("router functions: the owner marker lives only during the pass", () => {
  it("a package-keyed function (Go shape): served, uncalled and unreached rows lose it", () => {
    const pkg = (p: string) => p.slice(0, p.lastIndexOf("/"));
    const served = file("league/clubs.go", [route("/list", "fn:Register"), route("/idle", "fn:Idle")]);
    const main = file("league/main.go", [], [call("Register", "/clubs")]);
    resolveRouterFunctions([served, main], { unitOf: pkg, target: (c, _a, k) => k(c).find((x) => x.startsWith("league#")) ?? null });
    expect(served.routes.map((r) => r.path).sort()).toEqual(["/clubs/list", "/idle"]);
    expect(served.routes.some((r) => r.owner !== undefined)).toBe(false);
  });

  it("a file-keyed function (Express shape): app-only functions stay as written, owner gone", () => {
    const garage = file("garage.js", [route("/open/", "fn:mountOpen"), route("/cars", "fn:mountGarage")]);
    const app = file("app.js", [], [call("mountOpen", ""), call("mountGarage", "/away")]);
    resolveRouterFunctions([garage, app], { unitOf: (p) => p, target: named, skipPlain: true });
    expect(garage.routes.map((r) => r.path).sort()).toEqual(["/away/cars", "/open/"]);
    expect(garage.routes.some((r) => r.owner !== undefined)).toBe(false);
  });
});

describe("router functions: a mount that knows only the tail of its prefix", () => {
  it("places the rows at the tail, marked prefixUnresolved", () => {
    const clubs = file("clubs.scala", [route("/list", "fn:Clubs.routes")]);
    const server = file("server.scala", [], [{ kind: ROUTER_CALL, line: 3, owner: "Server.app", data: { callee: "Clubs.routes", prefix: "/clubs", relative: true, guards: [], unresolved: "mount:cfg.base" } }]);
    resolveRouterFunctions([clubs, server], { unitOf: (p) => p, target: named });
    expect(clubs.routes.map((r) => [r.path, r.prefixUnresolved])).toEqual([["/clubs/list", "mount:cfg.base"]]);
  });
});

describe("router functions: twin rows nothing places (E-624)", () => {
  const twins = () => [file("scouts.go", [route("/clubs", "fn:Scouts")]), file("youth.go", [route("/clubs", "fn:Youth")])];
  const paired = (a: FileAnalysis[]) => a.map((f) => f.routes.map((r) => [r.path, r.prefixUnresolved]));

  it("marks two uncalled functions of two files stating one path, and nothing else", () => {
    const [scouts, youth] = twins();
    const lone = file("lone.go", [route("/clubs/lone", "fn:Lone"), route("/kept", "fn:Kept")]);
    const main = file("main.go", [], [call("Kept", "")]);
    resolveRouterFunctions([scouts!, youth!, lone, main], { unitOf: (p) => p, target: named });
    expect(paired([scouts!, youth!])).toEqual([[["/clubs", "mount:Scouts"]], [["/clubs", "mount:Youth"]]]);
    expect(lone.routes.map((r) => [r.path, r.prefixUnresolved])).toEqual([["/clubs/lone", undefined], ["/kept", undefined]]);
  });

  it("marks them when no call reaches any function, and leaves a twin placed at the root as written", () => {
    const [scouts, youth] = twins();
    resolveRouterFunctions([scouts!, youth!], { unitOf: (p) => p, target: named });
    expect(paired([scouts!, youth!]).flat()).toEqual([["/clubs", "mount:Scouts"], ["/clubs", "mount:Youth"]]);
    const [a, b] = twins();
    resolveRouterFunctions([a!, b!, file("main.go", [], [call("Scouts", ""), call("Youth", "")])], { unitOf: (p) => p, target: named, skipPlain: true });
    expect(paired([a!, b!]).flat()).toEqual([["/clubs", undefined], ["/clubs", undefined]]);
  });

  it("does not mark twins inside one file, or a function a call placed", () => {
    const one = file("both.go", [route("/clubs", "fn:Scouts"), route("/clubs", "fn:Youth")]);
    resolveRouterFunctions([one], { unitOf: (p) => p, target: named });
    expect(one.routes.map((r) => r.prefixUnresolved)).toEqual([undefined, undefined]);
    const [scouts, youth] = twins();
    resolveRouterFunctions([scouts!, youth!, file("main.go", [], [call("Scouts", "/scouts")])], { unitOf: (p) => p, target: named });
    expect(paired([scouts!, youth!])).toEqual([[["/scouts/clubs", undefined]], [["/clubs", undefined]]]);
  });
});

describe("router functions: twin rows of functions handed the application (E-634)", () => {
  it("keeps them apart by registrar, not as tails, when the rule says the function is at the root", () => {
    const scouts = file("scouts.js", [route("/api/clubs", "fn:registerScouts")]);
    const youth = file("youth.js", [route("/api/clubs", "fn:registerYouth")]);
    const mounted = file("mounted.js", [route("/api/clubs", "fn:mountClubs")]);
    resolveRouterFunctions([scouts, youth, mounted], { unitOf: (p) => p, target: named, atRoot: (_f, fn) => fn.startsWith("register") });
    expect(scouts.routes.map((r) => [r.registrar, r.prefixUnresolved])).toEqual([["registerScouts", undefined]]);
    expect(youth.routes.map((r) => [r.registrar, r.prefixUnresolved])).toEqual([["registerYouth", undefined]]);
    expect(mounted.routes.map((r) => [r.registrar, r.prefixUnresolved])).toEqual([[undefined, "mount:mountClubs"]]);
  });
});

describe("router functions: path constants a call overrides (E-635)", () => {
  it("serves the constant segment with the call's value, per placement, and the default where none is given", () => {
    const search = file("search.scala", [route("/search", "fn:Search.routes"), route("/search/saved", "fn:Search.routes"), route("/other", "fn:Search.routes")]);
    const consts = new Map([["/search", [{ name: "searchPath", index: 0 }]], ["/search/saved", [{ name: "searchPath", index: 0 }]]]);
    const withOverride = (callee: string, prefix: string, overrides?: Record<string, string>) => ({ kind: ROUTER_CALL, line: 3, data: { callee, prefix, relative: false, guards: [], ...(overrides ? { overrides } : {}) } });
    const main = file("main.scala", [], [withOverride("Search.routes", "/share", { searchPath: "query" }), withOverride("Search.routes", "/own")]);
    resolveRouterFunctions([search, main], { unitOf: (p) => p, target: named, pathConstants: (_f, r) => consts.get(r.path) });
    expect(search.routes.map((r) => r.path).sort()).toEqual(["/own/other", "/own/search", "/own/search/saved", "/share/other", "/share/query", "/share/query/saved"]);
  });
});

describe("router functions: calls a plugin reads itself, and the limits on placements", () => {
  const rel = (callee: string, prefix: string) => ({ callee, prefix, relative: true, guards: [] });
  const abs = (callee: string, prefix: string) => ({ callee, prefix, relative: false, guards: [] });
  const keyed = { unitOf: (p: string) => p, target: (c: string) => c };

  it("composes calls handed in as input through the function each sits in", () => {
    const league = file("league.rs", [route("/table", "fn:league_routes")]);
    const main = file("main.rs", []);
    resolveRouterFunctions([league, main], {
      ...keyed,
      calls: () => [
        { caller: main, owner: "api", call: abs("main.rs#api", "/v1") },
        { caller: main, call: abs("main.rs#api", "/v2") },
        { caller: main, owner: "api", call: rel("league.rs#league_routes", "/league") },
      ],
    });
    expect(league.routes.map((r) => r.path).sort()).toEqual(["/v1/league/table", "/v2/league/table"]);
  });

  it("leaves a function placed past maxPlacements as written, and a chain past maxDepth at the root there", () => {
    const mk = () => file("league.rs", [route("/table", "fn:league_routes")]);
    const main = file("main.rs", []);
    const wide = mk();
    const prefixes = ["/a", "/b", "/c"];
    resolveRouterFunctions([wide, main], { ...keyed, maxPlacements: 2, calls: () => prefixes.map((p) => ({ caller: main, call: abs("league.rs#league_routes", p) })) });
    expect(wide.routes.map((r) => r.path)).toEqual(["/table"]);
    const deep = mk();
    resolveRouterFunctions([deep, main], {
      ...keyed,
      maxDepth: 1,
      calls: () => [
        { caller: main, call: abs("main.rs#outer", "/top") },
        { caller: main, owner: "outer", call: rel("main.rs#inner", "/mid") },
        { caller: main, owner: "inner", call: rel("league.rs#league_routes", "/low") },
      ],
    });
    expect(deep.routes.map((r) => r.path)).toEqual(["/mid/low/table"]);
  });

  it("keepRootPlacement leaves a row alone when the only placement is the bare root", () => {
    const league = file("league.rs", [route("/table/", "fn:league_routes")]);
    const main = file("main.rs", []);
    resolveRouterFunctions([league, main], { ...keyed, keepRootPlacement: true, calls: () => [{ caller: main, call: abs("league.rs#league_routes", "") }] });
    expect(league.routes.map((r) => r.path)).toEqual(["/table/"]);
  });

  it("keepRootPlacement respells a row nested at an explicit slash", () => {
    const league = file("league.rs", [route("/table/", "fn:league_routes")]);
    const main = file("main.rs", []);
    resolveRouterFunctions([league, main], { ...keyed, keepRootPlacement: true, calls: () => [{ caller: main, call: abs("league.rs#league_routes", "/") }] });
    expect(league.routes.map((r) => r.path)).toEqual(["/table"]);
  });
});

