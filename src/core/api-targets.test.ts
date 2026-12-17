import { describe, it, expect } from "vitest";
import { expandRequestFactories, finalizeApiTargets, splitUnknownBase } from "./api-targets.js";
import type { DataSourceInfo, FileAnalysis, FunctionInfo, PathArgCall } from "../types/analysis.js";
import type { ClassIndex, ImportIndex } from "../types/project.js";

describe("splitUnknownBase", () => {
  it("reads a scheme hole, then a host hole (and a port hole), as an absolute URL of unknown origin", () => {
    expect(splitUnknownBase("${protocol}://${host}/api/clubs")?.target).toBe("/api/clubs");
    expect(splitUnknownBase("${protocol}://${host}:${port}/api/clubs/1")?.target).toBe("/api/clubs/1");
    // A literal host after the scheme hole is a host, not an unknown base.
    expect(splitUnknownBase("${protocol}://league.example/api/clubs")?.target).not.toBe("/api/clubs");
  });
  it("splits a leading hole off, at the segment boundary it implies", () => {
    expect(splitUnknownBase("${this.baseUrl}email/all")).toEqual({ target: "/email/all", baseExpr: "this.baseUrl" });
    expect(splitUnknownBase("${environment.apiBaseUrl}statistics/")).toEqual({
      target: "/statistics/",
      baseExpr: "environment.apiBaseUrl",
    });
    expect(splitUnknownBase("${this.itemRoute(itemId)}/duplicate")).toEqual({
      target: "/duplicate",
      baseExpr: "this.itemRoute(itemId)",
    });
  });

  it("consumes every leading hole, braces balanced", () => {
    expect(splitUnknownBase("${this.baseUrl}${this.endpoint}/totp/")).toEqual({
      target: "/totp/",
      baseExpr: "this.baseUrl + this.endpoint",
    });
    expect(splitUnknownBase("{}{}/bulk_delete/")).toEqual({ target: "/bulk_delete/", baseExpr: "" });
    expect(splitUnknownBase("${fn({ a: 1 })}/x")).toEqual({ target: "/x", baseExpr: "fn({ a: 1 })" });
  });

  it("drops a loopback origin — a server on this machine, named by its port — but leaves another host's URL alone", () => {
    expect(splitUnknownBase("http://localhost:5000/api/series")).toEqual({ target: "/api/series", origin: "http://localhost:5000" });
    expect(splitUnknownBase("http://10.0.2.2:5000/api/series")).toEqual({ target: "/api/series", origin: "http://10.0.2.2:5000" });
    expect(splitUnknownBase("https://api.github.com/repos")).toBeNull();
  });

  it("reads a host left as a hole as an unknown base, never as this machine", () => {
    expect(splitUnknownBase("http://${IP}:5000/api/series")).toEqual({ target: "/api/series", baseExpr: "http://${IP}:5000" });
    expect(splitUnknownBase("http://${host}/api/${path}")).toEqual({ target: "/api/${path}", baseExpr: "http://${host}" });
  });

  it("reads a bare relative path as relative to an unknown base", () => {
    expect(splitUnknownBase("me")).toEqual({ target: "/me", baseExpr: "" });
    expect(splitUnknownBase("api/v1/clubs.json")).toEqual({ target: "/api/v1/clubs.json", baseExpr: "" });
  });

  it("leaves an app path, a lone hole and a query-only URL as written", () => {
    expect(splitUnknownBase("/api/x")).toBeNull();
    expect(splitUnknownBase("${this.url}")).toBeNull();
    expect(splitUnknownBase("${this.url}?filter_type=1")).toBeNull();
  });
});

describe("splitUnknownBase — websocket and protocol-relative hosts", () => {
  it("splits a host hole off a ws:// or //-relative URL, and keeps a loopback ws origin", () => {
    expect(splitUnknownBase("//${env.socketHost}/ws/scores/")).toMatchObject({ target: "/ws/scores/" });
    expect(splitUnknownBase("wss://${host}/ws/scores/")).toMatchObject({ target: "/ws/scores/" });
    expect(splitUnknownBase("ws://localhost:8000/ws/scores/")).toEqual({ target: "/ws/scores/", origin: "ws://localhost:8000" });
    expect(splitUnknownBase("${env.socketProtocol}//${env.socketHost}/ws/scores/")).toMatchObject({ target: "/ws/scores/" });
  });
});

describe("finalizeApiTargets", () => {
  it("rewrites api-call rows only", () => {
    const rows = [
      { kind: "api-call", name: "get", target: "${this.baseUrl}series/${id}", line: 1, calls: [], filePath: "a.ts" },
      { kind: "env", name: "X", target: "${y}z", line: 2, calls: [], filePath: "a.ts" },
    ] as (DataSourceInfo & { filePath: string })[];
    expect(finalizeApiTargets(rows)).toBe(1);
    expect(rows[0]).toMatchObject({ target: "/series/${id}", baseExpr: "this.baseUrl" });
    expect(rows[1]!.target).toBe("${y}z");
  });

  it("states no URL for a method called on a runtime value where the URL would be (real-repo FP)", () => {
    const rows = [
      { kind: "api-call", name: "get", target: "${this.api}.previewUrl()", line: 1, calls: [], filePath: "a.ts" },
      { kind: "api-call", name: "get", target: "${this.matches}.getDownloadUrl( this.matchId(), false )", line: 2, calls: [], filePath: "a.ts" },
      { kind: "api-call", name: "get", target: "${this.api}clubs/${id}", line: 3, calls: [], filePath: "a.ts" },
    ] as (DataSourceInfo & { filePath: string })[];
    expect(finalizeApiTargets(rows)).toBe(3);
    expect(rows.map((r) => r.target)).toEqual([null, null, "/clubs/${id}"]);
  });
});

describe("expandRequestFactories", () => {
  const fn = (name: string, line: number, endLine: number, params: string[]) =>
    ({ name, line, endLine, params: params.map((p) => ({ name: p, type: null, defaultValue: null })), calls: [] }) as unknown as FunctionInfo;
  const analysis = (filePath: string, functions: FunctionInfo[], pathArgCalls: PathArgCall[] = []) =>
    ({ filePath, functions, classes: [], exports: [], pathArgCalls }) as unknown as FileAnalysis;
  const factoryFile = analysis("Store/Creators/createFetchHandler.js", [
    fn("createFetchHandler", 5, 40, ["section", "url"]),
    fn("handler", 6, 39, ["getState", "payload", "dispatch"]),
  ]);
  const factoryRow = () => ({
    kind: "api-call" as const,
    name: "request",
    target: "${url}",
    targetAlternatives: ["${url}/${id}"],
    line: 14,
    calls: [],
    filePath: "Store/Creators/createFetchHandler.js",
  });
  const index = (imports: Record<string, string>): ImportIndex => ({
    localFor: (_f, n) => imports[n] ?? null,
    sourceFor: () => null,
    namespacesFor: () => [],
  });

  it("finds a helper the caller's class inherits, and only up that chain", () => {
    const base = { ...analysis("Clients/BaseHttpClient.cs", []), classes: [{ name: "BaseHttpClient", line: 1, endLine: 60, methods: [fn("Get", 40, 45, ["uri", "ct"])] }] } as unknown as FileAnalysis;
    const client = { ...analysis("Clients/LeagueDataV2HttpClient.cs", [], [{ callee: "Get", args: ["${this.BasePath}/v2/person/{id}", null], line: 30 }]),
      classes: [{ name: "LeagueDataV2HttpClient", line: 5, endLine: 80, methods: [] }] } as unknown as FileAnalysis;
    const other = { ...analysis("Other/ReportService.cs", [], [{ callee: "Get", args: ["reports/x", null], line: 12 }]),
      classes: [{ name: "ReportService", line: 3, endLine: 50, methods: [] }] } as unknown as FileAnalysis;
    const ref = (a: FileAnalysis) => ({ filePath: a.filePath, projectId: "p", language: "csharp", cls: a.classes[0]! });
    const classes = {
      classesIn: (f: string) => [base, client, other].filter((a) => a.filePath === f).map(ref),
      ancestors: (r: { cls: { name: string } }) => (r.cls.name === "LeagueDataV2HttpClient" ? [{ written: "BaseHttpClient", ref: ref(base) }] : []),
    } as unknown as ClassIndex;
    const calls: Array<DataSourceInfo & { filePath: string }> = [
      { kind: "api-call", name: "GetAsync", target: "${uri}", line: 42, calls: [], filePath: base.filePath },
    ];
    expect(expandRequestFactories(calls, [base, client, other], index({}), classes)).toBe(1);
    expect(calls[1]).toMatchObject({ filePath: client.filePath, line: 30, target: "${this.BasePath}/v2/person/{id}", via: "Get" });
  });

  it("fills the factory's URL parameter from each call site's literal (real-repo FP)", () => {
    const calls: Array<DataSourceInfo & { filePath: string }> = [factoryRow()];
    const site = analysis("Store/Actions/systemActions.js", [], [
      { callee: "createFetchHandler", args: ["system.status", "/system/status"], line: 256 },
      { callee: "createFetchHandler", args: ["system.health", "/health"], line: 260 },
    ]);
    const added = expandRequestFactories(calls, [factoryFile, site], index({ createFetchHandler: factoryFile.filePath }));
    expect(added).toBe(2);
    expect(calls[1]).toMatchObject({
      filePath: "Store/Actions/systemActions.js",
      line: 256,
      target: "/system/status",
      targetAlternatives: ["/system/status/${id}"],
      via: "createFetchHandler",
    });
    expect(calls[2]!.target).toBe("/health");
  });

  it("marks the factory's own row once a call site filled its holes, and its sites' rows stay unmarked", () => {
    const calls: Array<DataSourceInfo & { filePath: string }> = [{ ...factoryRow(), targetAlternatives: undefined }];
    const site = analysis("Store/Actions/clubActions.js", [], [
      { callee: "createFetchHandler", args: ["club.list", "/clubs"], line: 3 },
      { callee: "createFetchHandler", args: ["club.form", "/forms"], line: 4 },
    ]);
    const covered = new Set<DataSourceInfo & { filePath: string }>();
    expandRequestFactories(calls, [factoryFile, site], index({ createFetchHandler: factoryFile.filePath }), undefined, undefined, covered);
    expect(covered.has(calls[0]!)).toBe(true);
    expect(calls.slice(1).some((c) => covered.has(c))).toBe(false);
  });

  it("leaves a factory unmarked when one of its callers hands a variable and adds no row (decoy)", () => {
    const calls: Array<DataSourceInfo & { filePath: string }> = [{ ...factoryRow(), targetAlternatives: undefined }];
    const site = {
      ...analysis("Store/Actions/clubActions.js", [], [{ callee: "createFetchHandler", args: ["club.list", "/clubs"], line: 3 }]),
      functions: [{ ...fn("list", 2, 4, []), calls: [{ name: "createFetchHandler", kind: "cross-file", target: null, line: 3 }] }, { ...fn("any", 6, 8, ["v"]), calls: [{ name: "createFetchHandler", kind: "cross-file", target: null, line: 7 }] }],
    } as unknown as FileAnalysis;
    const covered = new Set<DataSourceInfo & { filePath: string }>();
    expandRequestFactories(calls, [factoryFile, site], index({ createFetchHandler: factoryFile.filePath }), undefined, undefined, covered);
    expect(calls).toHaveLength(2);
    expect(covered.size).toBe(0);
  });

  it("leaves a factory no call site filled unmarked (decoy)", () => {
    const calls: Array<DataSourceInfo & { filePath: string }> = [{ ...factoryRow(), targetAlternatives: undefined }];
    const site = analysis("Store/Actions/clubActions.js", [], [{ callee: "createFetchHandler", args: ["club.list", null], line: 3 }]);
    const covered = new Set<DataSourceInfo & { filePath: string }>();
    expandRequestFactories(calls, [factoryFile, site], index({ createFetchHandler: factoryFile.filePath }), undefined, undefined, covered);
    expect(covered.size).toBe(0);
  });

  it("leaves a row unmarked when one of its holes is not the function's parameter (decoy)", () => {
    const calls: Array<DataSourceInfo & { filePath: string }> = [{ ...factoryRow(), target: "${url}/${stadium}", targetAlternatives: undefined }];
    const site = analysis("Store/Actions/clubActions.js", [], [{ callee: "createFetchHandler", args: ["club.list", "/clubs"], line: 3 }]);
    const covered = new Set<DataSourceInfo & { filePath: string }>();
    expandRequestFactories(calls, [factoryFile, site], index({ createFetchHandler: factoryFile.filePath }), undefined, undefined, covered);
    expect(covered.size).toBe(0);
  });

  it("a call site that omits the verb parameter of a conditional-method fetch requests GET, one that passes it keeps its verb", () => {
    const sendFile = analysis("client/league.ts", [fn("send", 2, 9, ["path", "method"])]);
    const row = { kind: "api-call" as const, name: "fetch", target: "/api/v1${path}", methodParam: 1, line: 4, calls: [], filePath: "client/league.ts" };
    const calls: Array<DataSourceInfo & { filePath: string }> = [row];
    const site = analysis("client/kit.ts", [], [
      { callee: "send", args: ["/kit"], line: 3 },
      { callee: "send", args: ["/kit/drop", "DELETE"], method: "DELETE", line: 4 },
      { callee: "send", args: ["/kit/any", null], line: 5 },
    ]);
    expandRequestFactories(calls, [sendFile, site], index({ send: "client/league.ts" }));
    expect(calls.slice(1).map((c) => [c.target, c.name, c.methodParam])).toEqual([
      ["/api/v1/kit", "GET", undefined],
      ["/api/v1/kit/drop", "DELETE", undefined],
      ["/api/v1/kit/any", "fetch", undefined],
    ]);
  });

  it("a bare-word argument fills the hole with its verb, and a slash on both sides of the join is one slash", () => {
    const sendFile = analysis("client/league.ts", [fn("send", 2, 9, ["path", "method"])]);
    const row = { kind: "api-call" as const, name: "fetch", target: "/api/${path}", methodParam: 1, line: 4, calls: [], filePath: "client/league.ts" };
    const calls: Array<DataSourceInfo & { filePath: string }> = [row];
    const site = analysis("client/kit.ts", [], [
      { callee: "send", args: ["players", "POST"], method: "POST", bare: true, line: 3 },
      { callee: "send", args: ["/clubs"], line: 4 },
      { callee: "log", args: ["players"], line: 5 },
    ]);
    expandRequestFactories(calls, [sendFile, site], index({ send: "client/league.ts" }));
    expect(calls.slice(1).map((c) => [c.target, c.name])).toEqual([["/api/players", "POST"], ["/api/clubs", "GET"]]);
  });

  it("a bare word is no query value", () => {
    const searchFile = analysis("client/league.ts", [fn("search", 2, 9, ["term"])]);
    const row = { kind: "api-call" as const, name: "get", target: "/api/clubs/search?q=${term}", line: 4, calls: [], filePath: "client/league.ts" };
    const calls: Array<DataSourceInfo & { filePath: string }> = [row];
    const site = analysis("client/kit.ts", [], [{ callee: "search", args: ["striker"], line: 3 }]);
    expect(expandRequestFactories(calls, [searchFile, site], index({ search: "client/league.ts" }))).toBe(0);
  });

  it("a bare word in a test file adds no row", () => {
    const sendFile = analysis("client/league.ts", [fn("send", 2, 9, ["path"])]);
    const row = { kind: "api-call" as const, name: "get", target: "/api/${path}", line: 4, calls: [], filePath: "client/league.ts" };
    const site = analysis("client/league.spec.ts", [], [{ callee: "send", args: ["club-1"], bare: true, line: 3 }]);
    expect(expandRequestFactories([row], [sendFile, site], index({ send: "client/league.ts" }))).toBe(0);
  });

  it("keeps the two slashes of a scheme", () => {
    const sendFile = analysis("client/league.ts", [fn("send", 2, 9, ["path"])]);
    const row = { kind: "api-call" as const, name: "fetch", target: "https://${path}", line: 4, calls: [], filePath: "client/league.ts" };
    const calls: Array<DataSourceInfo & { filePath: string }> = [row];
    const site = analysis("client/kit.ts", [], [{ callee: "send", args: ["/club.example/x"], line: 3 }]);
    expandRequestFactories(calls, [sendFile, site], index({ send: "client/league.ts" }));
    expect(calls[1]!.target).toBe("https:///club.example/x");
  });

  it("a site's URL that is one of several values becomes alternatives of one choice", () => {
    const calls: Array<DataSourceInfo & { filePath: string }> = [{ ...factoryRow(), targetAlternatives: undefined }];
    const site = analysis("Store/Actions/exportActions.js", [], [
      { callee: "createFetchHandler", args: ["export", "/export/club"], argAlternatives: [null, ["/export/player", "/export/match"]], line: 9 },
    ]);
    expect(expandRequestFactories(calls, [factoryFile, site], index({ createFetchHandler: factoryFile.filePath }))).toBe(1);
    expect(calls[1]).toMatchObject({ target: "/export/club", targetAlternatives: ["/export/player", "/export/match"], targetChoice: true });
  });

  it("follows a default export imported under another name", () => {
    const calls: Array<DataSourceInfo & { filePath: string }> = [factoryRow()];
    const exporting = { ...factoryFile, exports: [{ name: "default", kind: "default", line: 5 }] } as unknown as FileAnalysis;
    const site = analysis("a.js", [], [{ callee: "fetchIt", args: ["x", "/y"], line: 3 }]);
    expect(expandRequestFactories(calls, [exporting, site], index({ fetchIt: factoryFile.filePath }))).toBe(1);
    expect(calls[1]!.target).toBe("/y");
  });

  it("falls back to the one factory of that name when the import does not resolve", () => {
    const calls: Array<DataSourceInfo & { filePath: string }> = [factoryRow()];
    const site = analysis("Store/Actions/Settings/tags.js", [], [{ callee: "createFetchHandler", args: ["tags", "/tag"], line: 9 }]);
    expect(expandRequestFactories(calls, [factoryFile, site], index({}))).toBe(1);
    expect(calls[1]!.target).toBe("/tag");
  });

  it("adds nothing when the argument is not a literal or the callee is unknown", () => {
    const calls: Array<DataSourceInfo & { filePath: string }> = [factoryRow()];
    const site = analysis("a.js", [], [
      { callee: "createFetchHandler", args: ["x", null], line: 1 },
      { callee: "somethingElse", args: ["x", "/y"], line: 2 },
    ]);
    expect(expandRequestFactories(calls, [factoryFile, site], index({ createFetchHandler: factoryFile.filePath }))).toBe(0);
    expect(calls).toHaveLength(1);
  });

  it("does not treat a hole that is the inner function's own parameter as the factory's", () => {
    const row = { ...factoryRow(), target: "/items/${payload}", targetAlternatives: undefined };
    const calls: Array<DataSourceInfo & { filePath: string }> = [row];
    const site = analysis("a.js", [], [{ callee: "createFetchHandler", args: ["x", "/y", "/z"], line: 1 }]);
    expect(expandRequestFactories(calls, [factoryFile, site], index({ createFetchHandler: factoryFile.filePath }))).toBe(0);
  });
});

describe("expandRequestFactories — a call on an interface-typed field", () => {
  it("fills the one implementation's factory", () => {
    const fn = (name: string, line: number, endLine: number, params: string[]) =>
      ({ name, line, endLine, params: params.map((p) => ({ name: p, type: null, defaultValue: null })), calls: [] }) as unknown as FunctionInfo;
    const iface = { filePath: "Services/IRequestProvider.cs", functions: [], exports: [], classes: [{ name: "IRequestProvider", kind: "interface", line: 1, endLine: 5, methods: [fn("GetAsync", 2, 2, ["uri"])] }] } as unknown as FileAnalysis;
    const impl = { filePath: "Services/RequestProvider.cs", functions: [], exports: [], classes: [{ name: "RequestProvider", line: 1, endLine: 40, implements: ["IRequestProvider"], methods: [fn("GetAsync", 10, 20, ["uri"])] }] } as unknown as FileAnalysis;
    const site = { filePath: "Services/FixtureService.cs", functions: [], exports: [], classes: [],
      pathArgCalls: [{ callee: "GetAsync", args: ["{base}/api/fixtures/{id}"], line: 8, receiverType: "IRequestProvider" }] } as unknown as FileAnalysis;
    const ref = (a: FileAnalysis) => ({ filePath: a.filePath, projectId: "p", language: "csharp", cls: a.classes[0]! });
    const classes = {
      resolve: (_f: string, t: string) => (t === "IRequestProvider" ? ref(iface) : null),
      classesIn: (f: string) => [iface, impl].filter((a) => a.filePath === f).map(ref),
      ancestors: () => [],
      descendants: (r: { cls: { name: string } }) => (r.cls.name === "IRequestProvider" ? [ref(impl)] : []),
    } as unknown as ClassIndex;
    const calls: Array<DataSourceInfo & { filePath: string }> = [
      { kind: "api-call", name: "GetAsync", target: "${uri}", line: 12, calls: [], filePath: impl.filePath },
    ];
    const index: ImportIndex = { localFor: () => null, sourceFor: () => null, namespacesFor: () => [] };
    // An overload of the same method requesting alike is the same request.
    impl.classes[0]!.methods.push(fn("GetAsync", 22, 30, ["uri"]));
    calls.push({ kind: "api-call", name: "GetAsync", target: "${uri}", line: 25, calls: [], filePath: impl.filePath });
    expect(expandRequestFactories(calls, [iface, impl, site], index, classes)).toBe(1);
    expect(calls[2]).toMatchObject({ filePath: "Services/FixtureService.cs", target: "{base}/api/fixtures/{id}" });
  });
});
