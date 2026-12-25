import { describe, it, expect } from "vitest";
import { attachFindingEntries, attachPatternEntries, rankPerformanceByReach } from "./finding-entries.js";
import type { BlastRadiusInfo, FileAnalysis, PatternInfo, SecurityIssue, SymbolLink } from "../types/analysis.js";

const fns = (filePath: string, ...defs: Array<[string, number, number]>): FileAnalysis =>
  ({ filePath, functions: defs.map(([name, line, endLine]) => ({ name, line, endLine })), classes: [] }) as unknown as FileAnalysis;
const link = (sf: string, ss: string, tf: string, ts: string, confidence: SymbolLink["confidence"] = "EXTRACTED"): SymbolLink => ({
  sourceFile: sf, sourceSymbol: ss, sourceLine: 1, callName: ts, targetFile: tf, targetSymbol: ts, targetLine: 1, confidence,
});
const sqli = (filePath: string, line: number): SecurityIssue => ({
  category: "sql-injection", severity: "high", message: "SQL built from values.", filePath, line, snippet: "db.query(…)",
});

describe("attachFindingEntries", () => {
  it("names the routes whose handlers reach the function a sink finding sits in", () => {
    const issues = [sqli("repo.ts", 12), { ...sqli("repo.ts", 30), category: "hardcoded-secret" as const }];
    const routes = {
      ...fns("routes.ts"),
      routes: [
        { path: "/search", httpMethod: "POST", kind: "api", handler: "SearchController.run", line: 1, calls: [], middleware: [] },
      ],
    } as unknown as FileAnalysis;
    const n = attachFindingEntries(issues, [fns("repo.ts", ["search", 10, 20], ["other", 28, 40]), routes], [
      link("routes.ts", "route:POST /search", "ctl.ts", "SearchController.run"),
      link("ctl.ts", "SearchController.run", "repo.ts", "search", "INFERRED"),
      link("admin.ts", "route:GET /admin/find", "repo.ts", "search", "AMBIGUOUS"),
    ]);
    expect(n).toBe(1);
    // Over resolved links only: the guessed admin edge is not grounds.
    expect(issues[0]!.entries).toEqual([{ route: "POST /search", file: "routes.ts", distance: 2, confidence: "INFERRED" }]);
    // Only input sinks are traced.
    expect(issues[1]!.entries).toBeUndefined();
  });
});

describe("attachPatternEntries", () => {
  const loop = (filePath: string, line: number, name: string): PatternInfo => ({
    kind: "query-in-loop", name, filePath, line, confidence: "high", detail: "queries Car once per pass",
  });

  it("says which routes and commands pay for a performance pattern, and ranks a request first", () => {
    const routes = {
      ...fns("routes.ts", ["list", 3, 9]),
      routes: [{ path: "/cars", httpMethod: "GET", kind: "api", handler: "list", line: 3, calls: [], middleware: [] }],
    } as unknown as FileAnalysis;
    const patterns = [
      loop("repo.ts", 12, "loadAll"),
      loop("repo.ts", 32, "rebuild"),
      loop("repo.ts", 52, "orphan"),
      { kind: "god-object", name: "Repo", filePath: "repo.ts", line: 12, confidence: "low", detail: "" } as PatternInfo,
    ];
    const n = attachPatternEntries(
      patterns,
      [fns("repo.ts", ["loadAll", 10, 20], ["rebuild", 30, 40], ["orphan", 50, 60]), routes, fns("cli.ts", ["reindex", 1, 9])],
      [
        link("routes.ts", "route:GET /cars", "routes.ts", "list"),
        link("routes.ts", "list", "repo.ts", "loadAll"),
        link("cli.ts", "reindex", "repo.ts", "rebuild"),
      ],
      [{ kind: "cli-command", name: "reindex", handler: "reindex", line: 2, filePath: "cli.ts" }],
    );
    expect(n).toBe(2);
    expect(patterns[0]!.role).toBe("request");
    expect(patterns[0]!.entries).toEqual([{ kind: "route", entry: "GET /cars", file: "routes.ts", distance: 2, confidence: "INFERRED" }]);
    expect(patterns[1]!.role).toBe("command");
    expect(patterns[1]!.entries).toEqual([{ kind: "cli-command", entry: "reindex", file: "cli.ts", distance: 1, confidence: "EXTRACTED" }]);
    // Nothing reaches it: no entry, no role — not "unreached", which a missed link would also look like.
    expect(patterns[2]!.entries).toBeUndefined();
    expect(patterns[2]!.role).toBeUndefined();
    // Only performance patterns are traced.
    expect(patterns[3]!.entries).toBeUndefined();
  });

  it("calls a pattern a consumer or a scheduled job reaches background work", () => {
    const patterns = [loop("worker.ts", 5, "handle")];
    attachPatternEntries(patterns, [fns("worker.ts", ["handle", 1, 9])], [],
      [{ kind: "message-consumer", name: "emails", handler: "handle", line: 1, filePath: "worker.ts" }]);
    expect(patterns[0]!.role).toBe("background");
    expect(patterns[0]!.entries).toEqual([{ kind: "message-consumer", entry: "emails", file: "worker.ts", distance: 0, confidence: "EXTRACTED" }]);
  });
});

describe("anonymousWriteFindings", () => {
  const route = (method: string, path: string, anonymous: boolean | undefined) =>
    ({ path, httpMethod: method, kind: "api", handler: "h", line: 5, calls: [], middleware: [], filePath: "Ctl.cs",
       ...(anonymous === undefined ? {} : { auth: { policies: [], roles: [], schemes: [], anonymous } }) }) as never;
  const flow = (label: string, effect: string) =>
    ({ entryKind: "route", entryLabel: label, entryFile: "Ctl.cs", effect, resource: "Cars", distance: 2, confidence: "INFERRED" }) as never;

  it("flags an anonymous mutating route that writes, and nothing else", async () => {
    const { anonymousWriteFindings } = await import("./finding-entries.js");
    const found = anonymousWriteFindings(
      [route("POST", "/cars", true), route("GET", "/cars", true), route("DELETE", "/cars/{id}", false), route("PUT", "/cars/{id}", undefined)],
      [flow("POST /cars", "db-write"), flow("GET /cars", "db-read"), flow("DELETE /cars/{id}", "db-write"), flow("PUT /cars/{id}", "db-write")],
    );
    expect(found.map((f) => [f.category, f.snippet, f.cwe])).toEqual([["missing-auth", "POST /cars → h", "CWE-306"]]);
  });
});

describe("safeMethodWriteFindings", () => {
  const route = (method: string, path: string) =>
    ({ path, httpMethod: method, kind: "api", handler: "h", line: 5, calls: [], middleware: [], filePath: "Ctl.cs" }) as never;
  const flow = (label: string, effect: string, resource = "Cars") =>
    ({ entryKind: "route", entryLabel: label, entryFile: "Ctl.cs", effect, resource, distance: 2, confidence: "INFERRED" }) as never;

  it("flags a GET or HEAD that writes, naming the tables, and no other method", async () => {
    const { safeMethodWriteFindings } = await import("./finding-entries.js");
    const found = safeMethodWriteFindings(
      [route("GET", "/cars/{id}/confirm"), route("GET", "/cars"), route("POST", "/cars"), route("HEAD", "/ping")],
      [flow("GET /cars/{id}/confirm", "db-write"), flow("GET /cars/{id}/confirm", "db-write", "AuditLog"), flow("GET /cars", "db-read"), flow("POST /cars", "db-write"), flow("HEAD /ping", "db-write", "Repairs")],
    );
    expect(found.map((f) => [f.category, f.snippet, f.cwe])).toEqual([
      ["safe-method-write", "GET /cars/{id}/confirm → h", "CWE-650"],
      ["safe-method-write", "HEAD /ping → h", "CWE-650"],
    ]);
    expect(found[0]!.message).toContain("writes AuditLog, Cars");
  });

  it("leaves out what only the middleware writes, unless the route names no handler", async () => {
    const { safeMethodWriteFindings } = await import("./finding-entries.js");
    const viaMiddleware = (label: string, resource: string) => ({ ...(flow(label, "db-write", resource) as object), viaMiddleware: true }) as never;
    const found = safeMethodWriteFindings(
      [route("GET", "/cars"), route("GET", "/repairs"), { ...(route("GET", "/manual") as object), handler: null } as never],
      [viaMiddleware("GET /cars", "Session"), viaMiddleware("GET /repairs", "Session"), flow("GET /repairs", "db-write", "Repairs"), viaMiddleware("GET /manual", "Manual")],
    );
    expect(found.map((f) => f.message.split(":")[0])).toEqual(["GET /repairs writes Repairs", "GET /manual writes Manual"]);
  });
});

describe("filterGapFindings", () => {
  const route = (method: string, path: string, filters: Array<{ text: string; kind: "rate-limit" | "csrf"; enabled?: false }> = []) =>
    ({ path, httpMethod: method, kind: "api", handler: "h", line: 5, calls: [], middleware: [], filePath: "Ctl.cs", owner: "CarsController", filters }) as never;
  const limited = [{ text: 'EnableRateLimiting("fixed")', kind: "rate-limit" as const }];

  it("flags a write route without the rate limit its siblings have, not one that waives it on purpose", async () => {
    const { filterGapFindings } = await import("./finding-entries.js");
    const found = filterGapFindings([
      route("POST", "/cars", limited),
      route("PUT", "/cars/{id}", limited),
      route("DELETE", "/cars/{id}"),
      route("PATCH", "/cars/{id}/note", [{ text: "DisableRateLimiting", kind: "rate-limit", enabled: false }]),
      route("GET", "/cars"),
    ]);
    expect(found.map((f) => [f.category, f.snippet, f.cwe])).toEqual([["missing-rate-limit", "DELETE /cars/{id} → h", "CWE-770"]]);
    expect(found[0]!.message).toContain('`EnableRateLimiting("fixed")`');
  });

  it("says nothing when the siblings are not protected either", async () => {
    const { filterGapFindings } = await import("./finding-entries.js");
    expect(filterGapFindings([route("POST", "/a", limited), route("PUT", "/b"), route("DELETE", "/c")])).toEqual([]);
  });
});

describe("rankPerformanceByReach", () => {
  const perf = (kind: PatternInfo["kind"], filePath: string, name: string, routes = 0): PatternInfo => ({
    kind, name, filePath, line: 1, confidence: "high", detail: "x",
    ...(routes ? { entries: Array.from({ length: routes }, (_, i) => ({ kind: "route" as const, entry: `GET /r${i}`, file: "r.ts", distance: 1, confidence: "EXTRACTED" as const })) } : {}),
  });
  const impact = (filePath: string, routeCount: number, screenCount: number): BlastRadiusInfo =>
    ({ filePath, traceImpact: { screens: [], screenCount, routes: [], routeCount, entities: [], entityCount: 0, queues: [], queueCount: 0 } }) as unknown as BlastRadiusInfo;

  for (const kind of ["query-in-loop", "blocking-in-async"] as const) {
    it(`${kind}: a finding two routes and a screen reach sorts above an unreached one`, () => {
      const patterns = [perf(kind, "quiet.ts", "unreached"), perf(kind, "wide.ts", "wide", 2)];
      const n = rankPerformanceByReach(patterns, [impact("wide.ts", 2, 1)]);
      expect(n).toBe(1);
      expect(patterns.map((p) => p.name)).toEqual(["wide", "unreached"]);
      expect(patterns[0]!.reach).toEqual({ routes: 2, screens: 1 });
      expect(patterns[1]!.reach).toBeUndefined();
    });
  }

  it("keeps the set, leaves other patterns in their slots and ties in their order", () => {
    const god = { kind: "god-object", name: "Repo", filePath: "g.ts", line: 1, confidence: "low", detail: "" } as PatternInfo;
    const patterns = [perf("query-in-loop", "a.ts", "a"), god, perf("blocking-in-async", "b.ts", "b"), perf("query-in-loop", "c.ts", "c", 1)];
    rankPerformanceByReach(patterns, []);
    expect(patterns.map((p) => p.name)).toEqual(["c", "Repo", "a", "b"]);
  });
});
