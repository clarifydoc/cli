import { describe, it, expect } from "vitest";
import {
  linkApiCallsToRoutes,
  linkApiCallsToRoutesDetailed,
  normalizeRoutePath,
  dedupeRoutes,
  pairContractTwins,
  pairRegisteredValues,
  implementedContracts,
  isJoinableRoute,
  isRootCatchAll,
  codeTwinsIndex,
} from "./route-linker.js";
import type { CallInfo, DataSourceInfo, RouteInfo } from "../types/analysis.js";

const apiCall = (
  filePath: string,
  name: string,
  target: string,
  line = 1,
): DataSourceInfo & { filePath: string } => ({
  kind: "api-call",
  name,
  target,
  calls: [],
  line,
  filePath,
});

const route = (
  filePath: string,
  httpMethod: string,
  path: string,
  handler: string,
  line = 1,
): RouteInfo & { filePath: string } => ({
  path,
  httpMethod,
  kind: "api",
  handler,
  calls: [],
  middleware: [],
  line,
  filePath,
});

describe("normalizeRoutePath", () => {
  it("collapses [controller] casing/kebab and route params/template literals", () => {
    expect(normalizeRoutePath("/AccessReport/roles/{roleId:guid}/holders")).toBe(
      normalizeRoutePath("/access-report/roles/${roleId}/holders"),
    );
    expect(normalizeRoutePath("/access-report/roles/${roleId}/holders")).toBe(
      "/accessreport/roles/{}/holders",
    );
  });

  it("reads a Ruby `#{…}` interpolation as a hole, not as the start of a fragment", () => {
    expect(normalizeRoutePath("#{league_api_url}/getFixtures")).toBe("/{}/getfixtures");
    expect(normalizeRoutePath("/api/v2/clubs/#{id}#squad")).toBe(normalizeRoutePath("/api/v2/clubs/${id}"));
  });

  it("drops a `.` segment (`./oauth/tokens` from a page at the root)", () => {
    expect(normalizeRoutePath("/./oauth/personal-access-tokens")).toBe(normalizeRoutePath("/oauth/personal-access-tokens"));
    expect(normalizeRoutePath("./api/v1/attachments/${id}/upload")).toBe(normalizeRoutePath("/api/v1/attachments/{id}/upload"));
  });

  it("normalizes express :params and strips host/query", () => {
    expect(normalizeRoutePath("https://api.x.com/players/:id?q=1")).toBe("/players/{}");
    expect(normalizeRoutePath("/api/Players/{id}")).toBe("/api/players/{}");
  });

  it("strips a trailing response-format extension (Rails .json/.xml)", () => {
    expect(normalizeRoutePath("/api/absences/${id}.json")).toBe("/api/absences/{}");
    expect(normalizeRoutePath("/feed.xml")).toBe("/feed");
    expect(normalizeRoutePath("/reports/summary.csv")).toBe("/reports/summary");
    // Only a trailing extension is dropped — a dotted middle segment survives.
    expect(normalizeRoutePath("/a.json/b")).toBe("/ajson/b");
  });

  it("canonicalizes an API-version segment (concrete v4 ≈ templated v{apiVersion})", () => {
    // A client URL carries a concrete version; an ASP.NET/versioned route carries
    // the template. Both must compare equal so the cross-tier join lands.
    expect(normalizeRoutePath("/api/v4/institution/{id}/teamtalk")).toBe(
      normalizeRoutePath("/api/v{apiVersion}/institution/{institutionId}/teamtalk"),
    );
    expect(normalizeRoutePath("/api/v1/license/part")).toBe("/api/v{}/license/part");
    // A non-version segment that merely starts with `v` is untouched.
    expect(normalizeRoutePath("/api/vendors/list")).toBe("/api/vendors/list");
  });
});

describe("linkApiCallsToRoutes", () => {
  const routes = [
    route("Api/AccessReportController.cs", "GET", "/AccessReport/roles/{roleId}/holders", "GetRoleHolders", 29),
    route("Api/AccessReportController.cs", "POST", "/AccessReport/permission-set/holders", "GetPermissionSetHolders", 62),
    route("Api/PlayersController.cs", "GET", "/api/Players/{id}", "GetById", 27),
    route("Api/PlayersController.cs", "DELETE", "/api/Players/{id}", "Delete", 44),
  ];

  it("matches method + normalized path with EXTRACTED confidence", () => {
    const links = linkApiCallsToRoutes(
      [apiCall("web/api/accessReport.ts", "get", "/access-report/roles/${roleId}/holders", 47)],
      routes,
    );
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({
      source: "web/api/accessReport.ts",
      target: "Api/AccessReportController.cs",
      handler: "GetRoleHolders",
      method: "GET",
      confidence: "EXTRACTED",
    });
  });

  it("disambiguates two same-path routes by HTTP method", () => {
    const links = linkApiCallsToRoutes(
      [apiCall("web/api/players.ts", "delete", "/api/players/${id}")],
      routes,
    );
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ handler: "Delete", method: "DELETE", confidence: "EXTRACTED" });
  });

  it("marks AMBIGUOUS when the method can't disambiguate colliding routes", () => {
    const links = linkApiCallsToRoutes(
      [apiCall("web/api/players.ts", "fetch", "/api/players/${id}")], // 'fetch' is not an HTTP verb
      routes,
    );
    expect(links).toHaveLength(1);
    expect(links[0]!.confidence).toBe("AMBIGUOUS");
  });

  it("reads `del` as DELETE, so a superagent-style client disambiguates", () => {
    // `delete` is a reserved word, so superagent and friends spell the verb
    // `del`. Without the alias this matched on path alone and landed on
    // whichever route came first — here the GET — as INFERRED.
    const links = linkApiCallsToRoutes(
      [apiCall("web/api/players.ts", "del", "/api/players/${id}")],
      routes,
    );
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ handler: "Delete", method: "DELETE", confidence: "EXTRACTED" });
  });

  it("reads the verb off a call named with its client (`_leagueDio.put`, `requests.del`)", () => {
    const links = linkApiCallsToRoutes(
      [apiCall("app/lib/players_gateway.dart", "_leagueDio.delete", "/api/players/${id}"), apiCall("tools/sync.py", "session.del", "/api/players/7", 2)],
      routes,
    );
    expect(links.map((l) => [l.method, l.handler, l.confidence])).toEqual([
      ["DELETE", "Delete", "EXTRACTED"],
      ["DELETE", "Delete", "EXTRACTED"],
    ]);
  });

  it("drops unmatched and external calls", () => {
    const links = linkApiCallsToRoutes(
      [
        apiCall("web/api/x.ts", "get", "/nope/missing"),
        apiCall("web/api/x.ts", "get", "https://other.host/AccessReport/roles/${roleId}/holders"),
      ],
      routes,
    );
    expect(links).toHaveLength(0);
  });
});

describe("linkApiCallsToRoutes — Rails behind an /api proxy", () => {
  // Backend routes live at root (`/absences/:id`); the SPA calls `/api/absences/${id}.json`
  // because nginx (`location /api/ { proxy_pass http://app:3000/; }`) strips `/api` and
  // Rails serves the `.json` format. This is the match-centre topology.
  const railsRoutes = [
    route("app/controllers/absences_controller.rb", "GET", "/absences/:id", "AbsencesController#show", 12),
    route("app/controllers/absences_controller.rb", "DELETE", "/absences/:id", "AbsencesController#destroy", 40),
    route("app/controllers/departments_controller.rb", "GET", "/departments", "DepartmentsController#index", 5),
  ];

  it("links a `/api/x/:id.json` call to the proxy-stripped `/x/:id` route (method-exact → INFERRED)", () => {
    const links = linkApiCallsToRoutes(
      [apiCall("spa/src/api/axios/deleteApiAbsencesById.ts", "delete", "/api/absences/${id}.json", 15)],
      railsRoutes,
    );
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({
      target: "app/controllers/absences_controller.rb",
      handler: "AbsencesController#destroy",
      method: "DELETE",
      routePath: "/absences/:id",
      // Path matched only after stripping the conventional `/api` base path, so the
      // otherwise-EXTRACTED match is reported one rung softer.
      confidence: "INFERRED",
    });
  });

  it("links a collection-level `/api/departments.json` GET", () => {
    const links = linkApiCallsToRoutes(
      [apiCall("spa/src/api/axios/getApiDepartments.ts", "get", "/api/departments.json", 9)],
      railsRoutes,
    );
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ handler: "DepartmentsController#index", confidence: "INFERRED" });
  });

  it("downgrades to AMBIGUOUS when a prefix-stripped match can't be disambiguated by method", () => {
    const links = linkApiCallsToRoutes(
      [apiCall("spa/src/api/x.ts", "fetch", "/api/absences/${id}.json")], // 'fetch' is not a verb
      railsRoutes,
    );
    expect(links).toHaveLength(1);
    expect(links[0]!.confidence).toBe("AMBIGUOUS");
  });

  it("prefers a literal match over prefix-stripping (no downgrade)", () => {
    // A backend that genuinely mounts under /api must still match at EXTRACTED.
    const literal = [route("api/PlayersController.cs", "GET", "/api/players/{id}", "GetById", 27)];
    const links = linkApiCallsToRoutes(
      [apiCall("web/players.ts", "get", "/api/players/${id}")],
      literal,
    );
    expect(links[0]).toMatchObject({ confidence: "EXTRACTED", handler: "GetById" });
  });

  it("honors a caller-supplied base path (e.g. discovered from proxy config)", () => {
    const backend = [route("ctrl.rb", "GET", "/balls/:id", "BallsController#show", 3)];
    // Default prefixes wouldn't strip `/internal`; an explicit basePath does.
    expect(linkApiCallsToRoutes([apiCall("c.ts", "get", "/internal/balls/${id}.json")], backend)).toHaveLength(0);
    const links = linkApiCallsToRoutes(
      [apiCall("c.ts", "get", "/internal/balls/${id}.json")],
      backend,
      { basePaths: ["/internal"] },
    );
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ handler: "BallsController#show" });
  });
});

describe("linkApiCallsToRoutes — frontend client omits the base the route carries", () => {
  // `axios.create({ baseURL: "/api" })` then `client.get("/parts")`: the
  // captured call URL is the base-less `/parts`, but the backend route is
  // `/api/parts`. The mirror of proxy-stripping — prepend a conventional base
  // to the call and retry.
  it("links a base-less call to the `/api`-prefixed route (downgraded confidence)", () => {
    const backend = [route("server/parts.ts", "GET", "/api/parts", "list", 5)];
    const links = linkApiCallsToRoutes([apiCall("web/api.ts", "get", "/parts")], backend);
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ routePath: "/api/parts", handler: "list", confidence: "INFERRED" });
  });

  it("still prefers a literal match (no base prepended when the call already matches)", () => {
    const backend = [
      route("server/parts.ts", "GET", "/parts", "bare", 1),
      route("server/parts.ts", "GET", "/api/parts", "prefixed", 2),
    ];
    const links = linkApiCallsToRoutes([apiCall("web/api.ts", "get", "/parts")], backend);
    expect(links[0]).toMatchObject({ handler: "bare", confidence: "EXTRACTED" });
  });
});

describe("dedupeRoutes", () => {
  const call = (name: string): CallInfo => ({ name, kind: "internal", target: null, line: 1 });
  const withCalls = (r: RouteInfo & { filePath: string }, calls: CallInfo[]) => ({ ...r, calls });

  it("keeps two methods on one path that differ only by the media type they accept", () => {
    const create = { ...route("api/PlayerResource.java", "POST", "/v1/players", "createPlayer", 45), consumes: ["application/json"] };
    const search = { ...route("api/PlayerResource.java", "POST", "/v1/players", "findPlayers", 109), consumes: ["application/x-www-form-urlencoded"] };
    const spec = route("openapi.yaml", "POST", "/v1/players", "createPlayer", 3);
    expect(dedupeRoutes([create, search, spec]).map((r) => r.handler)).toEqual(["createPlayer", "findPlayers"]);
    // One declared type, or none: still one endpoint.
    expect(dedupeRoutes([create, spec])).toHaveLength(1);
  });

  it("collapses the Rails routes.rb + controller-convention duplicate, keeping the richer entry", () => {
    // routes.rb produces a code-less entry; the controller produces the real one.
    const fromRoutesRb = route("config/routes.rb", "GET", "/absences/vacation_days", "AbsencesController#vacation_days", 12);
    const fromController = withCalls(
      route("app/controllers/absences_controller.rb", "GET", "/absences/vacation_days", "AbsencesController#vacation_days", 88),
      [call("Absence.where")],
    );
    const out = dedupeRoutes([fromRoutesRb, fromController]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      filePath: "app/controllers/absences_controller.rb", // the one with call edges
      line: 88,
    });
    expect(out[0]!.calls).toHaveLength(1);
  });

  it("prefers a resolved #action handler over a class-only one when neither has calls", () => {
    // ActiveAdmin / resources expansion yields a class-only handler; an explicit
    // `get 'x' => 'ctrl#action'` yields the action-level one. Keep the latter.
    const classOnly = route("config/routes.rb", "POST", "/duties", "DutiesController", 3);
    const actionLevel = route("config/routes.rb", "POST", "/duties", "DutiesController#create", 9);
    expect(dedupeRoutes([classOnly, actionLevel])[0]!.handler).toBe("DutiesController#create");
    // Order-independent: the richer entry wins regardless of declaration order.
    expect(dedupeRoutes([actionLevel, classOnly])[0]!.handler).toBe("DutiesController#create");
  });

  it("keeps the code row over its API-contract twin, however many params the contract declares", () => {
    const contract = {
      ...route("specs/league-api.json", "GET", "/api/clubs", "listClubs", 40),
      params: [{ name: "pageSize", binding: "query" }, { name: "pageIndex", binding: "query" }],
    } as RouteInfo & { filePath: string };
    const code = route("League.API/Apis/ClubApi.cs", "GET", "/api/clubs", "ClubApi.GetClubs", 12);
    const isContract = (r: { filePath: string }) => r.filePath.endsWith(".json");
    expect(dedupeRoutes([contract, code], isContract)[0]!.filePath).toBe("League.API/Apis/ClubApi.cs");
    expect(dedupeRoutes([code, contract], isContract)[0]!.filePath).toBe("League.API/Apis/ClubApi.cs");
  });

  it("keeps the entry carrying call edges (the controller action body)", () => {
    const fromRoutesRb = route("config/routes.rb", "POST", "/duties", "DutiesController#create", 3);
    const fromController = withCalls(
      route("app/controllers/duties_controller.rb", "POST", "/duties", "DutiesController#create", 50),
      [call("Duty.create!")],
    );
    const out = dedupeRoutes([fromRoutesRb, fromController]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ filePath: "app/controllers/duties_controller.rb", line: 50 });
    expect(out[0]!.calls.map((c) => c.name)).toEqual(["Duty.create!"]);
  });

  it("does not merge across method, kind, or distinct paths", () => {
    const routes = [
      route("a.rb", "GET", "/x", "A#i"),
      route("a.rb", "POST", "/x", "A#c"), // different method
      route("a.rb", "GET", "/x/:id", "A#s"), // different path
      { ...route("a.rb", "GET", "/x", "A#i"), kind: "frontend" as const }, // different kind
    ];
    expect(dedupeRoutes(routes)).toHaveLength(4);
  });

  it("preserves order and is a no-op on already-unique routes", () => {
    const routes = [
      route("a.rb", "GET", "/a", "A#i"),
      route("a.rb", "GET", "/b", "B#i"),
      route("a.rb", "GET", "/c", "C#i"),
    ];
    expect(dedupeRoutes(routes).map((r) => r.path)).toEqual(["/a", "/b", "/c"]);
  });
});

describe("dedupeRoutes — identity is per sub-project and API-version set", () => {
  const inProject = (projectId: string, r: RouteInfo & { filePath: string }, extra: Partial<RouteInfo> = {}) => ({
    ...r,
    ...extra,
    projectId,
  });

  it("keeps the same method+path when two sub-projects host it", () => {
    // A real repo: Plan.API/V3/TrainingsV3Controller.cs and
    // Substitutions.API/V2/TrainingV2Controller.cs both serve the path; the
    // repo-wide dedupe kept one and attributed the other service's route to it.
    const plan = inProject("plan-api", route("Plan.API/V3/TrainingsV3Controller.cs", "GET", "/api/v{version}/institution/{id}/trainings", "Get"));
    const substitute = inProject("substitute-api", route("Substitutions.API/V2/TrainingV2Controller.cs", "GET", "/api/v{version}/institution/{id}/trainings", "Get"));
    const out = dedupeRoutes([plan, substitute]);
    expect(out.map((r) => r.filePath)).toEqual([plan.filePath, substitute.filePath]);
  });

  it("keeps versioned twins inside one sub-project apart", () => {
    const v2 = inProject("substitute-api", route("V2/LeagueV4Controller.cs", "GET", "/api/v{version}/leagues/myLeagues", "Get"), { versions: ["4"] });
    const v5 = inProject("substitute-api", route("V5/LeagueV5Controller.cs", "GET", "/api/v{version}/leagues/myLeagues", "Get"), { versions: ["5"] });
    expect(dedupeRoutes([v2, v5])).toHaveLength(2);
    // Same version set declared in a different order is the same identity.
    const a = inProject("p", route("a.cs", "GET", "/x", "A"), { versions: ["3", "4"] });
    const b = inProject("p", route("b.cs", "GET", "/x", "A"), { versions: ["4", "3"] });
    expect(dedupeRoutes([a, b])).toHaveLength(1);
  });

  it("still collapses the Rails duplicate (same project, no versions)", () => {
    const fromRoutesRb = inProject("root", route("config/routes.rb", "GET", "/absences", "AbsencesController#index", 12));
    const fromController = inProject("root", { ...route("app/controllers/absences_controller.rb", "GET", "/absences", "AbsencesController#index", 30), calls: [{ name: "Absence.all", kind: "internal", target: null, line: 31 }] });
    const out = dedupeRoutes([fromRoutesRb, fromController]);
    expect(out).toHaveLength(1);
    expect(out[0]!.filePath).toBe("app/controllers/absences_controller.rb");
  });
});

describe("linkApiCallsToRoutes — API version", () => {
  const versioned = (file: string, versions: string[], path = "/api/v{version}/institution/{institutionId}/leagues/myLeagues") => ({
    ...route(file, "GET", path, "MyLeagues"),
    versions,
  });
  const call = (target: string) => ({
    kind: "api-call" as const,
    name: "get",
    target,
    calls: [],
    line: 7,
    filePath: "spa/src/api/leagues.ts",
  });

  it("picks the twin that serves the version the client names", () => {
    const routes = [versioned("V4/LeagueV4Controller.cs", ["4"]), versioned("V5/LeagueV5Controller.cs", ["5"])];
    const [link] = linkApiCallsToRoutes([call("/api/v5/institution/${id}/leagues/myLeagues")], routes);
    expect(link).toMatchObject({ target: "V5/LeagueV5Controller.cs", confidence: "EXTRACTED", matchedVia: "exact" });
    const [older] = linkApiCallsToRoutes([call("/api/v4/institution/${id}/leagues/myLeagues")], routes);
    expect(older!.target).toBe("V4/LeagueV4Controller.cs");
  });

  it("treats `3` and `3.0` as one version and matches a multi-version controller", () => {
    const routes = [versioned("V2/C.cs", ["2"]), versioned("V3/C.cs", ["3.0", "4.0"])];
    const [link] = linkApiCallsToRoutes([call("/api/v3/institution/${id}/leagues/myLeagues")], routes);
    expect(link!.target).toBe("V3/C.cs");
    expect(link!.confidence).toBe("EXTRACTED");
  });

  it("flags a version no route declares serving, keeping the best guess as a guess", () => {
    // AMBIGUOUS, not merely downgraded: a link to a version the client does not
    // call must never become a trace edge.
    const [link] = linkApiCallsToRoutes([call("/api/v9/institution/${id}/leagues/myLeagues")], [versioned("V2/C.cs", ["2"])]);
    expect(link).toMatchObject({ target: "V2/C.cs", confidence: "AMBIGUOUS", matchedVia: "version-mismatch" });
    // Several twins, none serving it: ambiguous AND flagged.
    const [multi] = linkApiCallsToRoutes(
      [call("/api/v9/institution/${id}/leagues/myLeagues")],
      [versioned("V2/C.cs", ["2"]), versioned("V3/C.cs", ["3"])],
    );
    expect(multi).toMatchObject({ confidence: "AMBIGUOUS", matchedVia: "version-mismatch" });
  });

  it("a route whose own path names the called version serves it, whatever version its document declares", () => {
    // A contract stamps its document release (`info.version`) on every route; the path's `/v1/` is the API version.
    const spec = versioned("league-openapi.yml", ["0.44.0-SNAPSHOT"], "/api/v1/open/clubs/{id}");
    const [link] = linkApiCallsToRoutes([call("/api/v1/open/clubs/${id}")], [spec]);
    expect(link).toMatchObject({ target: "league-openapi.yml", confidence: "EXTRACTED", matchedVia: "exact" });
    // A path that names another version still mismatches.
    const [other] = linkApiCallsToRoutes([call("/api/v2/open/clubs/${id}")], [spec]);
    expect(other).toMatchObject({ confidence: "AMBIGUOUS", matchedVia: "version-mismatch" });
  });

  it("prefers the called version's parameter route over the other version's literal twin", () => {
    const v1 = route("pkg/routes/routes.go", "GET", "/api/v1/migration/derby/auth", "DerbyAuth");
    const v2 = route("pkg/routes/api/v2/migration_oauth.go", "GET", "/api/v2/migration/{name}/auth", "migrationAuth");
    const [link] = linkApiCallsToRoutes([call("/api/v2/migration/derby/auth")], [v1, v2]);
    expect(link).toMatchObject({ target: "pkg/routes/api/v2/migration_oauth.go", matchedVia: "exact" });
    // Without a same-version parameter route the literal twin stays the flagged guess.
    const [only] = linkApiCallsToRoutes([call("/api/v2/migration/derby/auth")], [v1]);
    expect(only).toMatchObject({ target: "pkg/routes/routes.go", matchedVia: "version-mismatch" });
  });

  it("an unversioned route is unknown, not wrong: it wins only when no versioned twin serves the call", () => {
    const literal = route("Legacy/C.cs", "GET", "/api/v3/institution/{id}/leagues/myLeagues", "Old"); // literal version in the template, no [ApiVersion]
    const v5 = versioned("V5/C.cs", ["5"]);
    const [toV5] = linkApiCallsToRoutes([call("/api/v5/institution/${id}/leagues/myLeagues")], [literal, v5]);
    expect(toV5!.target).toBe("V5/C.cs");
    const [toLegacy] = linkApiCallsToRoutes([call("/api/v3/institution/${id}/leagues/myLeagues")], [literal, v5]);
    expect(toLegacy).toMatchObject({ target: "Legacy/C.cs", confidence: "EXTRACTED", matchedVia: "exact" });
  });

  it("is a no-op when the client URL carries no version", () => {
    const routes = [versioned("V4/C.cs", ["4"], "/api/leagues"), versioned("V5/C.cs", ["5"], "/api/leagues")];
    const [link] = linkApiCallsToRoutes([call("/api/leagues")], routes);
    expect(link).toMatchObject({ target: "V4/C.cs", confidence: "AMBIGUOUS" });
  });
});

describe("linkApiCallsToRoutes — target alternatives", () => {
  it("falls back to the next alternative URL when the primary reaches no route", () => {
    // A `staffOrAdminUrl(sub)` helper resolves to `/api/staff/<sub>`
    // for employees and `/api/<sub>` for admins; only the admin twin exists
    // for this endpoint, so the link must follow the alternative.
    const call = { ...apiCall("svc.ts", "get", "/api/staff/request_absence/absence_requests"), targetAlternatives: ["/api/request_absence/absence_requests"] };
    const rt = route("routes.rb", "GET", "/request_absence/absence_requests", "RequestAbsenceController#get_absence_requests");
    const links = linkApiCallsToRoutes([call], [rt]);
    expect(links).toHaveLength(1);
    expect(links[0]!.url).toBe("/api/request_absence/absence_requests");
    expect(links[0]!.matchedVia).toBe("base-prefix:/api");
  });

  it("prefers the primary URL when both branches reach a route", () => {
    const call = { ...apiCall("svc.ts", "get", "/api/staff/duties"), targetAlternatives: ["/api/duties"] };
    const staff = route("staff/duties_controller.rb", "GET", "/staff/duties", "Staff::DutiesController#index");
    const admin = route("duties_controller.rb", "GET", "/duties", "DutiesController#index");
    const links = linkApiCallsToRoutes([call], [admin, staff]);
    expect(links).toHaveLength(1);
    expect(links[0]!.handler).toBe("Staff::DutiesController#index");
  });
});

describe("linkApiCallsToRoutes — an id written into the path", () => {
  const routes = [
    route("Api/ClubsApi.cs", "GET", "/api/clubs/{id}", "GetClub"),
    route("Api/ClubsApi.cs", "GET", "/api/clubs/type/all/kit/{kitId}", "GetAllKits"),
    route("Api/ClubsApi.cs", "GET", "/api/clubs/type/{typeId}/kit/{kitId}", "GetKits"),
    route("Api/ClubsApi.cs", "GET", "/api/clubs/by/{name}", "GetByName"),
  ];
  const linked = (url: string) => linkApiCallsToRoutes([apiCall("tests/ClubsTests.cs", "get", url)], routes).map((l) => l.handler);

  it("fills a route parameter with a number or a GUID, the most literal route first", () => {
    expect(linked("/api/clubs/7")).toEqual(["GetClub"]);
    expect(linked("/api/clubs/3f2504e0-4f89-11d3-9a0c-0305e82c3301")).toEqual(["GetClub"]);
    expect(linked("/api/clubs/type/all/kit/3?pageSize=5")).toEqual(["GetAllKits"]);
    expect(linked("/api/clubs/type/3/kit/3")).toEqual(["GetKits"]);
  });

  it("fills one with a name only for the one route agreeing on two literal segments, inferred", () => {
    const links = linkApiCallsToRoutes([apiCall("tests/ClubsTests.cs", "get", "/api/clubs/by/Rovers")], routes);
    expect(links.map((l) => `${l.handler} ${l.confidence}`)).toEqual(["GetByName INFERRED"]);
    // `/kits/{}` and `/badges/{}` both take `/{x}/home`: no one route is meant.
    const twoRoutes = [route("Api/KitsApi.cs", "GET", "/kits/{kit}/home", "KitHome"), route("Api/KitsApi.cs", "GET", "/kits/home/{colour}", "HomeKit")];
    expect(linkApiCallsToRoutes([apiCall("web/kits.ts", "get", "/kits/home/home")], twoRoutes)).toEqual([]);
    // One literal segment anchors nothing.
    expect(linkApiCallsToRoutes([apiCall("web/kits.ts", "get", "/kits/away")], [route("Api/KitsApi.cs", "GET", "/kits/{kit}", "Kit")])).toEqual([]);
  });
});

describe("linkApiCallsToRoutes — wildcard-only URLs", () => {
  it("never joins a URL whose path is nothing but wildcards", () => {
    // `configService.APIUrl(url)` with a bare variable resolves to `/api/{}`;
    // after the `/api` base is stripped that is `/{}`, which must not land on
    // a `/:id` route by accident.
    const links = linkApiCallsToRoutes(
      [apiCall("svc.ts", "get", "/api/{}"), apiCall("svc.ts", "get", "/${id}"), apiCall("svc.ts", "get", "/{}/{}")],
      [route("routes.rb", "GET", "/:id", "BallsController#show"), route("routes.rb", "GET", "/:a/:b", "PairsController#show")],
    );
    expect(links).toHaveLength(0);
  });

  it("still joins the root route — `/` has no segments, not a wildcard one", () => {
    const links = linkApiCallsToRoutes(
      [apiCall("server.spec.ts", "get", "/")],
      [route("main.ts", "GET", "/", "root")],
    );
    expect(links).toHaveLength(1);
  });
});

describe("normalizeRoutePath — holes before separators", () => {
  it("keeps a `?` inside a template-literal hole from cutting the path", () => {
    expect(normalizeRoutePath("/api/${isAdmin ? 'a' : 'b'}/items")).toBe("/api/{}/items");
  });

  it("counts nested braces, so one hole stays one hole", () => {
    expect(normalizeRoutePath("/api/${fn({ a: 1 })}/x")).toBe("/api/{}/x");
  });

  it("reads Flask/Django converters as parameters", () => {
    expect(normalizeRoutePath("/items/<int:id>/")).toBe("/items/{}");
    expect(normalizeRoutePath("players/<pk>/notes")).toBe("/players/{}/notes");
  });

  it("reads a converter with arguments and a parameter with its own pattern as one parameter", () => {
    expect(normalizeRoutePath('/leagues/<regex("[0-9]+"):lid>')).toBe("/leagues/{}");
    expect(normalizeRoutePath("/garages/<string(length=3):code>/cars")).toBe("/garages/{}/cars");
    expect(normalizeRoutePath("/drivers/<any(a,b):kind>")).toBe("/drivers/{}");
    expect(normalizeRoutePath("/clubs/:id(\\d+)")).toBe("/clubs/{}");
    expect(normalizeRoutePath("/files/:name(.+/x)/raw")).toBe("/files/{}/raw");
  });

  it("reduces a Django re_path regex to the path it matches", () => {
    expect(normalizeRoutePath("^players/(?P<pk>[^/.]+)/$")).toBe("/players/{}");
    expect(normalizeRoutePath("^documents/(?P<pk>\\d+)/versions/(?P<version_id>\\d+)/?$")).toBe(
      "/documents/{}/versions/{}",
    );
    expect(normalizeRoutePath("^$")).toBe("/");
    expect(normalizeRoutePath("^api/statistics/$")).toBe("/api/statistics");
  });

  it("drops a format-suffix group like a response extension", () => {
    expect(normalizeRoutePath("^players\\.(?P<format>[a-z0-9]+)/?$")).toBe("/players");
    expect(normalizeRoutePath("/players.{format}")).toBe("/players");
  });

  it("keeps ASP.NET constraints and catch-alls as one parameter", () => {
    expect(normalizeRoutePath("/api/files/{id:regex(^\\d+$)}")).toBe("/api/files/{}");
    expect(normalizeRoutePath("/spa/{*path}")).toBe("/spa/{}");
  });
});

describe("linkApiCallsToRoutes — normalized base prefixes", () => {
  it("strips a concrete `/api/vN` base, not just `/api/v1` and `/api/v2`", () => {
    const links = linkApiCallsToRoutes(
      [apiCall("web/trophy.js", "post", "/api/v3/trophy")],
      [route("api/TrophyController.cs", "POST", "/trophy", "AddTrophy")],
    );
    expect(links[0]).toMatchObject({ target: "api/TrophyController.cs", matchedVia: "base-prefix:/api/v{}" });
  });

  it("mirrors a versioned base the route carries but the call omits", () => {
    const links = linkApiCallsToRoutes(
      [apiCall("web/trophy.js", "post", "/trophy")],
      [route("openapi.json", "POST", "/api/v3/trophy", "post_trophy")],
    );
    expect(links[0]).toMatchObject({ target: "openapi.json", matchedVia: "base-prefix:/api/v{}", confidence: "INFERRED" });
  });

  it("joins a route path written without a slash", () => {
    const links = linkApiCallsToRoutes([apiCall("web/a.js", "get", "/health")], [route("urls.py", "GET", "health", "health")]);
    expect(links).toHaveLength(1);
  });
});

describe("linkApiCallsToRoutes — what the call itself knows", () => {
  it("never makes a link surer than the URL the extractor was unsure of", () => {
    const call = { ...apiCall("web/a.js", "get", "/api/x"), targetConfidence: "AMBIGUOUS" as const };
    const links = linkApiCallsToRoutes([call], [route("srv/x.ts", "GET", "/api/x", "x")]);
    expect(links[0]!.confidence).toBe("AMBIGUOUS");
  });

  it("reads the API version from `?api-version=` when the path carries none", () => {
    const v = (file: string, versions: string[]) => ({ ...route(file, "GET", "/api/catalog/items", "Items"), versions });
    const links = linkApiCallsToRoutes(
      [apiCall("web/catalog.ts", "get", "/api/catalog/items?api-version=2.0")],
      [v("Catalog/V1.cs", ["1.0"]), v("Catalog/V2.cs", ["2.0"])],
    );
    expect(links[0]).toMatchObject({ target: "Catalog/V2.cs", confidence: "EXTRACTED" });
  });
});

describe("linkApiCallsToRoutes — method policy", () => {
  it("refuses a route that serves another method, whichever tier found it (real-repo FP)", () => {
    // `POST /trophy`: the literal path is BlocklistController's GET; the
    // /api/v3 contract row serving POST is one tier further.
    const blocklist = route("Blocklist/BlocklistController.cs", "GET", "/trophy", "GetTrophyBlocklist");
    const contract = route("openapi.json", "POST", "/api/v3/trophy", "post_trophy");
    const links = linkApiCallsToRoutes([apiCall("web/addTrophy.js", "post", "/trophy")], [blocklist, contract]);
    expect(links[0]).toMatchObject({ target: "openapi.json", matchedVia: "base-prefix:/api/v{}" });
  });

  it("refuses outright when only another method is served, and counts it", () => {
    const { links, stats } = linkApiCallsToRoutesDetailed(
      [apiCall("web/a.js", "put", "/api/filters")],
      [route("srv/filters.go", "POST", "/api/filters", "create")],
    );
    expect(links).toEqual([]);
    expect(stats).toMatchObject({ calls: 1, joinable: 1, linked: 0, refused: { methodMismatch: 1 } });
  });

  it("gives an expanded request factory's own row no link, and an unmarked one keeps its guess", () => {
    const catchAll = route("srv/app.ts", "GET", "/api/v1/{*path}", "proxy");
    const own = apiCall("web/leagueClient.ts", "fetch", "/api/v1/clubs/${path}");
    expect(linkApiCallsToRoutesDetailed([own], [catchAll], { factoryCovered: new Set([own]) }).links).toEqual([]);
    expect(linkApiCallsToRoutes([own], [catchAll])).toHaveLength(1);
  });

  it("falls back to a route that takes any method, as INFERRED", () => {
    const anyRoute = { ...route("app.clj", "ANY", "/legacy", "legacy") };
    const links = linkApiCallsToRoutes([apiCall("web/a.js", "post", "/legacy")], [anyRoute]);
    expect(links[0]).toMatchObject({ confidence: "INFERRED", matchedVia: "method-fallback" });
  });

  it("reads a request descriptor without a method as a GET (real-repo FP: createFetchHandler)", () => {
    const routes = [route("TrophyController.cs", "GET", "/trophy", "AllTrophy"), route("TrophyController.cs", "POST", "/trophy", "AddTrophy")];
    const [link] = linkApiCallsToRoutes([apiCall("web/trophyActions.js", "request", "/trophy")], routes);
    expect(link).toMatchObject({ handler: "AllTrophy", confidence: "EXTRACTED" });
    // Two GETs on the path stay ambiguous.
    const [twin] = linkApiCallsToRoutes(
      [apiCall("web/trophyActions.js", "request", "/trophy")],
      [...routes, route("Other/OtherController.cs", "GET", "/trophy", "Other")],
    );
    expect(twin!.confidence).toBe("AMBIGUOUS");
    // A path with no GET: the wrapper set the verb, the path decides.
    const [post] = linkApiCallsToRoutes([apiCall("web/trophyActions.js", "request", "/trophy")], [route("TrophyController.cs", "POST", "/trophy", "AddTrophy")]);
    expect(post).toMatchObject({ handler: "AddTrophy", confidence: "INFERRED" });
  });

  it("serves HEAD with GET", () => {
    const links = linkApiCallsToRoutes([apiCall("web/a.js", "head", "/api/x")], [route("srv/x.ts", "GET", "/api/x", "x")]);
    expect(links[0]!.confidence).toBe("EXTRACTED");
  });

  it("still links a call whose method is unknown, on path alone", () => {
    const links = linkApiCallsToRoutes([apiCall("web/a.js", "fetch", "/api/x")], [route("srv/x.ts", "POST", "/api/x", "x")]);
    expect(links[0]).toMatchObject({ confidence: "INFERRED", matchedVia: "method-fallback" });
  });

  it("reads a version written in the route path: v2 is not v1", () => {
    const v1 = route("pkg/routes.go", "GET", "/api/v1/tasks/:id", "getTask");
    const [link] = linkApiCallsToRoutes([apiCall("e2e/task.spec.ts", "get", "/api/v2/tasks/${id}")], [v1]);
    expect(link).toMatchObject({ confidence: "AMBIGUOUS", matchedVia: "version-mismatch" });
  });
});

describe("linkApiCallsToRoutes — code rows and their API-contract twins", () => {
  const isContract = (r: { filePath: string }) => r.filePath.endsWith(".json");

  it("prefers the implementing code row over the contract row for the same endpoint (real-repo FP)", () => {
    const ctl = route("server/src/controllers/album.controller.ts", "GET", "/api/albums", "getAllAlbums", 40);
    const spec = route("open-api/league-openapi-specs.json", "GET", "/api/albums", "getAllAlbums", 900);
    const twins = pairContractTwins([ctl, spec], [], isContract);
    const links = linkApiCallsToRoutes([apiCall("web/albums.ts", "get", "/api/albums")], [spec, ctl], {
      isContract,
      contractTwins: twins,
    });
    expect(links[0]).toMatchObject({ target: ctl.filePath, confidence: "EXTRACTED", matchedVia: "exact" });
  });

  it("still ranks code above an unpaired contract row", () => {
    const ctl = route("srv/a.ts", "GET", "/api/x", "x");
    const spec = route("spec.json", "GET", "/api/x", "x2");
    const links = linkApiCallsToRoutes([apiCall("web/a.ts", "get", "/api/x")], [spec, ctl], { isContract });
    expect(links[0]).toMatchObject({ target: "srv/a.ts", confidence: "EXTRACTED" });
  });

  it("lands on the code twin a spec join found when the code row knows only its tail", () => {
    // Real-repo shape: the controller row is prefix-less (`/trophy`), the contract row
    // carries the real path; the symbol linker's spec join tied the operation
    // to TrophyController.AddTrophy.
    const ctl = route("Trophies/TrophyController.cs", "POST", "/trophy", "AddTrophy", 120);
    const spec = route("openapi.json", "POST", "/api/v3/trophy", "post_api_v3_trophy", 5000);
    const join = {
      sourceFile: "openapi.json",
      sourceLine: 5000,
      targetFile: "Trophies/TrophyController.cs",
      targetSymbol: "TrophyController.AddTrophy",
      targetLine: 121,
      strategy: "spec-join",
    };
    const twins = pairContractTwins([ctl, spec], [join], isContract);
    expect(twins.get(spec)).toBe(ctl);
    const [link] = linkApiCallsToRoutes([apiCall("web/addTrophy.js", "post", "/api/v3/trophy")], [ctl, spec], {
      isContract,
      contractTwins: twins,
    });
    expect(link).toMatchObject({ target: ctl.filePath, targetLine: 120, routePath: "/api/v3/trophy", confidence: "EXTRACTED" });
  });

  it("pairs a contract row with the twin serving its own API version, not another version's (real-repo FP)", () => {
    // Real-repo shape: the v1 API is routed one way, the v2 API another, and the
    // contract documents v1. Path normalization folds both versions into one key.
    const v1 = route("pkg/routes/routes.go", "GET", "/api/v1/clubs/:club", "clubHandler.ReadOneWeb", 816);
    const v2 = route("pkg/routes/api/v2/clubs.go", "GET", "/api/v2/clubs/{id}", "clubsRead", 51);
    const spec = route("pkg/swagger/swagger.json", "GET", "/api/v1/clubs/{id}", "", 944);
    expect(pairContractTwins([v1, v2, spec], [], isContract).get(spec)).toBe(v1);
  });

  it("fills a literal contract segment into a parameter row, by segment count and first literal (loose index)", () => {
    const kind = route("garage/cars.go", "POST", "/garage/:kind/start", "start", 10);
    const other = route("garage/other.go", "POST", "/depot/:kind/start", "startOther", 11);
    const longer = route("garage/long.go", "POST", "/garage/:kind/start/now", "startNow", 12);
    const wrongMethod = route("garage/get.go", "GET", "/garage/:kind/start", "show", 13);
    const index = codeTwinsIndex([other, longer, wrongMethod, kind]);
    const spec = route("spec.json", "POST", "/garage/Sedan/start", "", 1);
    expect(index(spec)).toEqual([]);
    expect(index(spec, true)).toEqual([kind]);
    expect(index(route("spec.json", "POST", "/garage/Sedan/start", "", 2), true)).toEqual([kind]);
    expect(index(route("spec.json", "POST", "/parking/{Name}/start", "", 3), true)).toEqual([]);
  });

  it("reads the contract row's version off its path, not the document version a spec states", () => {
    const code = route("app/controllers/platform/api/v1/clubs_controller.rb", "PATCH", "/platform/api/v1/clubs/:id", "update", 18);
    const spec = { ...route("swagger/swagger.json", "PATCH", "/platform/api/v1/clubs/{club_id}", "update-a-club", 126), versions: ["1.1.0"] };
    expect(pairContractTwins([code, spec], [], isContract).get(spec)).toBe(code);
  });

  it("never pairs a contract row with a code row of another API version (real-repo FP)", () => {
    const v2 = route("pkg/routes/api/v2/clubs.go", "PUT", "/api/v2/clubs/{id}", "clubsUpdate", 69);
    const spec = route("pkg/swagger/swagger.json", "PUT", "/api/v1/clubs/{id}", "", 997);
    const join = {
      sourceFile: "pkg/swagger/swagger.json",
      sourceLine: 997,
      targetFile: "pkg/routes/api/v2/clubs.go",
      targetSymbol: "clubsUpdate",
      targetLine: 69,
      strategy: "spec-join",
    };
    expect(pairContractTwins([v2, spec], [join], isContract).size).toBe(0);
  });

  it("pairs nothing when several code rows could be the twin", () => {
    const a = route("svcA/x.ts", "GET", "/api/x", "x");
    const b = route("svcB/x.ts", "GET", "/api/x", "x");
    const spec = route("spec.json", "GET", "/api/x", "x");
    expect(pairContractTwins([a, b, spec], [], isContract).size).toBe(0);
  });

  describe("a contract row naming a value a registrar serves", () => {
    type Row = ReturnType<typeof route>;
    const registered = (row: Row, ...holes: string[]): Row => Object.assign({}, row, { registrar: "Web.Register", registrarHoles: holes.map((hole) => ({ hole })) });
    const spec = route("spec.json", "GET", "/api/v1/transfers/loan/status", "", 10);
    const code = registered(route("srv/transfers.go", "GET", "/api/v1/transfers/{Kind}/status", "w.Status", 5), "{Kind}");
    const paired = (rows: Row[], joins: Parameters<typeof pairRegisteredValues>[1] = [], values?: Parameters<typeof pairRegisteredValues>[4]) =>
      pairRegisteredValues(rows, joins, isContract, pairContractTwins(rows, joins, isContract), values);

    it("is served by the registrar's row, each value the document lists", () => {
      const sale = route("spec.json", "GET", "/api/v1/transfers/sale/status", "", 20);
      const found = paired([code, spec, sale]);
      expect(found.get(spec)).toBe(code);
      expect(found.get(sale)).toBe(code);
    });

    it("never by a parameter of the request: the literal row is another endpoint", () => {
      const byId = route("srv/clubs.go", "GET", "/api/clubs/{id}", "ReadClub", 4);
      const active = route("spec.json", "GET", "/api/clubs/active", "", 41);
      expect(paired([byId, active]).size).toBe(0);
      // Beside a registered value, a request parameter still takes no literal.
      const both = registered(route("srv/kinds.go", "GET", "/api/transfers/{Kind}/{id}", "One", 6), "{Kind}");
      expect(paired([both, route("spec.json", "GET", "/api/transfers/loan/latest", "", 42)]).size).toBe(0);
      expect(paired([both, route("spec.json", "GET", "/api/transfers/loan/{transferId}", "", 43)]).size).toBe(1);
    });

    it("is not where the method, the segment count, the API version or the sub-project differs", () => {
      expect(paired([{ ...code, httpMethod: "POST" }, spec]).size).toBe(0);
      expect(paired([{ ...code, path: "/api/v1/transfers/{Kind}/status/now" }, spec]).size).toBe(0);
      expect(paired([{ ...code, path: "/api/v2/transfers/{Kind}/status" }, spec]).size).toBe(0);
      expect(paired([Object.assign({}, code, { projectId: "server" }), Object.assign({}, spec, { projectId: "client" })]).size).toBe(0);
    });

    it("goes to the exact code row, and to none where a row spells the value under any prefix or method", () => {
      const exact = route("srv/loan.go", "GET", "/api/v1/transfers/loan/status", "LoanStatus", 7);
      expect(pairContractTwins([code, exact, spec], [], isContract).get(spec)).toBe(exact);
      expect(paired([code, exact, spec]).size).toBe(0);
      expect(paired([code, exact, { ...exact, filePath: "srv/loan2.go" }, spec]).size).toBe(0);
      expect(paired([code, { ...exact, httpMethod: null }, spec]).size).toBe(0);
      expect(paired([code, { ...exact, path: "/loan/status" }, spec]).size).toBe(0);
      expect(paired([code, { ...exact, path: "/loan/status", httpMethod: "DELETE" }, spec]).size).toBe(1);
      expect(paired([code, { ...exact, path: "/status" }, spec]).size).toBe(1);
    });

    it("of two registrars takes the one with more literals, and neither when they tie", () => {
      const wide = registered(route("srv/any.go", "GET", "/api/v1/transfers/{kind}/{part}", "Any", 9), "{kind}", "{part}");
      expect(paired([wide, code, spec]).get(spec)).toBe(code);
      expect(paired([code, { ...code, filePath: "srv/other.go" }, spec]).size).toBe(0);
    });

    it("is not a hole the path also writes for a parameter of the request", () => {
      const mounted = registered(route("srv/kinds.go", "GET", "/leagues/{name}/{name}/state", "w.State", 6), "{name}");
      expect(paired([mounted, route("spec.json", "GET", "/leagues/active/fixtures/state", "", 44)]).size).toBe(0);
    });

    it("needs a literal in common past the base path", () => {
      const generic = registered(route("srv/crud.go", "GET", "/api/v1/{Name}", "List", 3), "{Name}");
      expect(paired([generic, route("spec.json", "GET", "/api/v1/clubs", "", 30)]).size).toBe(0);
    });

    it("is none of the values the registrar's calls state, or the operation of another function", () => {
      expect(paired([code, spec], [], new Map([[code, new Map([["{Kind}", new Set(["sale"])]])]])).size).toBe(0);
      expect(paired([code, spec], [], new Map([[code, new Map([["{Kind}", new Set(["loan"])]])]])).size).toBe(1);
      const join = (targetSymbol: string) => ({ sourceFile: "spec.json", sourceLine: 10, targetFile: "srv/transfers.go", targetSymbol, targetLine: 90, strategy: "spec-join" });
      expect(paired([code, spec], [join("Web.LoanStatus")]).size).toBe(0);
    });

    it("makes a client's call an inference, by path and by operation", () => {
      const op = { ...spec, contract: { type: "TransfersApi", method: "loanStatus" } };
      const found = paired([code, op]);
      const opts = { isContract, contractTwins: found, inferredTwins: new Set(found.keys()) };
      const [byPath] = linkApiCallsToRoutes([apiCall("web/loans.ts", "get", "/api/v1/transfers/loan/status")], [op, code], opts);
      expect(byPath).toMatchObject({ target: code.filePath, confidence: "INFERRED" });
      const [byOperation] = linkApiCallsToRoutes([{ ...apiCall("web/loans.ts", "loanStatus", null as never), contract: { type: "TransfersApi", method: "loanStatus" } }], [op, code], opts);
      expect(byOperation).toMatchObject({ target: code.filePath, confidence: "INFERRED", matchedVia: "contract" });
    });
  });

  it("leaves a client's vendored copy of a contract for the copy its service implements", () => {
    const isProto = (r: { filePath: string }) => r.filePath.endsWith(".proto");
    const path = "/league.fixtures.v1.FixtureService/GetFixture";
    const vendored = { ...route("fans/proto/fixtures.proto", "POST", path, "GetFixture", 5), projectId: "fans" };
    const served = { ...route("fixtures/proto/fixtures.proto", "POST", path, "GetFixture", 5), projectId: "fixtures" };
    // The spec join ties BOTH copies to the one implementation, in the fixtures service.
    const joins = [vendored, served].map((r) => ({
      sourceFile: r.filePath, sourceLine: 5, targetFile: "fixtures/server/main.go", targetSymbol: "server.GetFixture", targetLine: 11, strategy: "spec-join",
    }));
    const projectOf = (f: string) => f.split("/")[0];
    const implemented = implementedContracts([vendored, served], joins, isProto, projectOf);
    expect([...implemented]).toEqual([served]);
    const call = apiCall("fans/client/main.go", "POST", path, 12);
    const [link] = linkApiCallsToRoutes([call], [vendored, served], { isContract: isProto, projectOf, implementedContracts: implemented });
    expect(link).toMatchObject({ target: "fixtures/proto/fixtures.proto", confidence: "EXTRACTED" });
    // Without an implementation anywhere, the caller's own copy stays the answer.
    const [own] = linkApiCallsToRoutes([call], [vendored, served], { isContract: isProto, projectOf });
    expect(own).toMatchObject({ target: "fans/proto/fixtures.proto" });
  });
});

describe("linkApiCallsToRoutes — same sub-project breaks a tie", () => {
  it("prefers the route the call's own service declares", () => {
    const own = { ...route("svcA/routes.ts", "GET", "/api/x", "x"), projectId: "svcA" };
    const other = { ...route("svcB/routes.ts", "GET", "/api/x", "x"), projectId: "svcB" };
    const projectOf = (f: string) => f.split("/")[0];
    const links = linkApiCallsToRoutes([apiCall("svcA/test/x.spec.ts", "get", "/api/x")], [other, own], { projectOf });
    expect(links[0]).toMatchObject({ target: "svcA/routes.ts", confidence: "EXTRACTED" });
    const fromWeb = linkApiCallsToRoutes([apiCall("web/x.ts", "get", "/api/x")], [other, own], { projectOf });
    expect(fromWeb[0]!.confidence).toBe("AMBIGUOUS");
  });
});

describe("linkApiCallsToRoutes — an optional trailing parameter (real-repo FP)", () => {
  it("lets a route ending in {version?} or :version? answer the path without it", () => {
    const notes = route("routes/api.php", "GET", "/api/v1/release-notes/{version?}", "ReleaseNotesController#show");
    const kits = route("server/routes.js", "GET", "/api/kits/:season?", "listKits");
    const links = linkApiCallsToRoutes([apiCall("web/notes.js", "get", "/api/v1/release-notes"), apiCall("web/kits.js", "get", "/api/kits")], [notes, kits]);
    expect(links.map((l) => `${l.url} -> ${l.target}`)).toEqual(["/api/v1/release-notes -> routes/api.php", "/api/kits -> server/routes.js"]);
  });
});

describe("linkApiCallsToRoutes — the file's other calls break a tie between services (real-repo FP)", () => {
  it("sends a load script's GET / to the service its other requests reach", () => {
    const projectOf = (f: string) => f.split("/")[0];
    const webRoot = { ...route("web/main.go", "GET", "/", "home"), projectId: "web" };
    const webCart = { ...route("web/main.go", "POST", "/cart", "addToCart"), projectId: "web" };
    const banner = { ...route("kits/Startup.cs", "GET", "/", null as never), projectId: "kits" };
    const calls = [apiCall("loadgen/locustfile.py", "get", "/"), apiCall("loadgen/locustfile.py", "post", "/cart")];
    const links = linkApiCallsToRoutes(calls, [banner, webRoot, webCart], { projectOf });
    expect(links.map((l) => `${l.method} ${l.target} ${l.confidence}`)).toEqual(["GET web/main.go INFERRED", "POST web/main.go EXTRACTED"]);
    // With nothing else to go by, it stays a named guess.
    const alone = linkApiCallsToRoutes([apiCall("loadgen/locustfile.py", "get", "/")], [banner, webRoot], { projectOf });
    expect(alone[0]!.confidence).toBe("AMBIGUOUS");
  });
});

describe("linkApiCallsToRoutes — the call's own spelling breaks a tie first (real-repo FP)", () => {
  it("takes /getquote over the caller's own /get-quote", () => {
    const own = { ...route("shipping/server.rs", "POST", "/get-quote", "get_quote"), projectId: "shipping" };
    const quote = { ...route("quote/routes.php", "POST", "/getquote", null as never), projectId: "quote" };
    const projectOf = (f: string) => f.split("/")[0];
    const links = linkApiCallsToRoutes([apiCall("shipping/quote.rs", "post", "/getquote")], [own, quote], { projectOf });
    expect(links[0]).toMatchObject({ target: "quote/routes.php" });
  });
});

describe("linkApiCallsToRoutesDetailed — stats", () => {
  it("accounts for every call", () => {
    const { stats } = linkApiCallsToRoutesDetailed(
      [
        apiCall("web/a.js", "get", "/api/x"),
        apiCall("web/a.js", "get", "/${kind}/${id}"),
        apiCall("web/a.js", "get", "/nothing/here"),
        apiCall("web/a.js", "get", "https://example.com/x"),
      ],
      [route("srv/x.ts", "GET", "/api/x", "x")],
    );
    expect(stats).toEqual({
      calls: 4,
      joinable: 3,
      linked: 1,
      refused: { methodMismatch: 0, wildcardOnly: 1, ambiguousSuffix: 0, originMismatch: 0 },
      unmatched: 1,
      crossProject: 0,
      otherHost: 1,
      unresolvedBase: 0,
      misses: [{ file: "web/a.js", line: 1, method: "GET", url: "/nothing/here", reason: "unmatched" }],
    });
  });

  it("counts calls behind an unknown base, whether or not they link", () => {
    const { stats } = linkApiCallsToRoutesDetailed(
      [
        { ...apiCall("web/a.js", "get", "/x"), baseExpr: "this.baseUrl" },
        { ...apiCall("web/a.js", "get", "/nowhere"), baseExpr: "" },
      ],
      [route("srv/x.ts", "GET", "/api/x", "x")],
    );
    expect(stats).toMatchObject({ linked: 1, unresolvedBase: 2 });
  });
});

describe("linkApiCallsToRoutes — the sub-projects of both ends", () => {
  const projectOf = (f: string) => f.split("/")[0];
  const cars = { ...route("cars/CarsController.cs", "GET", "/api/cars", "List"), projectId: "cars" };
  const web = { ...route("web/routes.ts", "GET", "/api/session", "session"), projectId: "web" };

  it("names the calling and the serving project, and counts a link between two", () => {
    const { links, stats } = linkApiCallsToRoutesDetailed(
      [apiCall("web/cars.ts", "get", "/api/cars"), apiCall("web/session.ts", "get", "/api/session")],
      [cars, web],
      { projectOf },
    );
    expect(links.map((l) => [l.sourceProject, l.targetProject])).toEqual([
      ["web", "cars"],
      ["web", "web"],
    ]);
    expect(stats.crossProject).toBe(1);
  });

  it("leaves an end it cannot place unnamed, and never counts unknown as a difference", () => {
    const { links, stats } = linkApiCallsToRoutesDetailed([apiCall("web/cars.ts", "get", "/api/cars")], [cars]);
    expect(links[0]).not.toHaveProperty("sourceProject");
    expect(links[0]).toMatchObject({ targetProject: "cars" });
    expect(stats.crossProject).toBe(0);
  });
});

describe("linkApiCallsToRoutes — a call whose base is unknown", () => {
  const withBase = (target: string, name = "get", baseExpr = "this.baseUrl") => ({
    ...apiCall("web/series.service.ts", name, target),
    baseExpr,
  });

  it("matches through a known base prefix, as base-unresolved and at most INFERRED", () => {
    const links = linkApiCallsToRoutes([withBase("/series/${id}")], [route("Api/SeriesController.cs", "GET", "/api/Series/{seriesId}", "GetSeries")]);
    expect(links[0]).toMatchObject({ confidence: "INFERRED", matchedVia: "base-unresolved:/api" });
  });

  it("falls back to a unique same-method suffix (real-repo FP: `email/all`)", () => {
    const routes = [
      // A base no conventional prefix covers.
      route("Api/EmailController.cs", "GET", "/league/api/Email/all", "GetEmails"),
      route("Api/AnnotationController.cs", "GET", "/league/api/Annotation/all", "GetAll"),
    ];
    const links = linkApiCallsToRoutes([withBase("/email/all")], routes);
    expect(links[0]).toMatchObject({ target: "Api/EmailController.cs", confidence: "INFERRED", matchedVia: "base-unresolved:suffix" });
  });

  it("lets the unknown base hold an API version, which is no route parameter", () => {
    const linked = (path: string) => linkApiCallsToRoutes([withBase("/${id}/fixtures")], [route("api/clubs.py", "GET", path, "fixtures")]);
    expect(linked("/api/v2/clubs/{club_id}/fixtures")[0]).toMatchObject({ target: "api/clubs.py", confidence: "INFERRED", matchedVia: "base-unresolved:suffix" });
    expect(linked("/api/v2/leagues/{league_id}/clubs/{club_id}/fixtures")).toEqual([]);
  });

  it("takes the code route whose path a spec states under a gateway's base", () => {
    const code = route("api/clubs.py", "GET", "/api/v2/clubs/{club_id}/fixtures", "fixtures");
    const spec = (path: string) => route("docs/league.yaml", "GET", path, "fixtures");
    const linked = (...routes: Parameters<typeof linkApiCallsToRoutes>[1]) =>
      linkApiCallsToRoutes([withBase("/${id}/fixtures")], routes, { isContract: (r) => r.filePath.startsWith("docs/") });
    expect(linked(spec("/league/api/v2/clubs/{club_id}/fixtures"), code)).toMatchObject([{ target: "api/clubs.py", confidence: "INFERRED" }]);
    // Another path of the spec, or a second code route, leaves the choice open.
    expect(linked(spec("/league/api/v2/players/{player_id}/fixtures"), code)).toEqual([]);
    expect(linked(route("api/gateway.py", "GET", "/league/api/v2/clubs/{club_id}/fixtures", "proxy"), code)).toEqual([]);
  });

  it("refuses an ambiguous suffix, and one whose method is unknown or different", () => {
    const routes = [
      route("Api/EmailController.cs", "GET", "/x/Email/all", "a"),
      route("Api/LegacyController.cs", "GET", "/y/Email/all", "b"),
    ];
    const { links, stats } = linkApiCallsToRoutesDetailed([withBase("/email/all")], routes);
    expect(links).toEqual([]);
    expect(stats.refused.ambiguousSuffix).toBe(1);
    expect(linkApiCallsToRoutes([withBase("/email/all", "post")], [routes[0]!])).toEqual([]);
    expect(linkApiCallsToRoutes([withBase("/email/all", "fetch")], [routes[0]!])).toEqual([]);
  });

  it("never lets an unsplit leading hole stand for a path segment (real-repo FP: /duplicate)", () => {
    const links = linkApiCallsToRoutes(
      [apiCall("web/base-clients.ts", "post", "${this.itemRoute(itemId)}/duplicate")],
      [route("tactics.py", "POST", "/{slug}/duplicate", "duplicate_one")],
    );
    expect(links).toEqual([]);
  });

  it("does not link the bare base: `/` behind an unknown base names nothing", () => {
    expect(linkApiCallsToRoutes([withBase("/", "post")], [route("srv/root.ts", "POST", "/", "upload")])).toEqual([]);
  });

  it("does not take two fused holes for a literal segment", () => {
    expect(linkApiCallsToRoutes([apiCall("web/a.ts", "get", "/{}{}/")], [route("srv/x.ts", "GET", "/:a/", "x")])).toEqual([]);
  });
});

describe("linkApiCallsToRoutes — a route whose prefix is unknown", () => {
  const tail = (file: string, method: string, path: string, owner: string, line = 1) => ({
    ...route(file, method, path, "h", line),
    prefixUnresolved: "base:BaseApiController",
    owner,
  });

  it("is reached only as a tail of the call, at most INFERRED", () => {
    const links = linkApiCallsToRoutes([apiCall("web/a.ts", "get", "/api/series/${id}")], [tail("SeriesController.cs", "GET", "/{seriesId}/details", "SeriesController")]);
    expect(links).toEqual([]);
    const hit = linkApiCallsToRoutes(
      [apiCall("web/a.ts", "get", "/api/series/${id}/details")],
      [tail("SeriesController.cs", "GET", "/{seriesId}/details", "SeriesController")],
    );
    expect(hit[0]).toMatchObject({ confidence: "INFERRED", matchedVia: "route-prefix-unresolved" });
  });

  it("never wins over a route whose path is complete", () => {
    const links = linkApiCallsToRoutes(
      [apiCall("web/a.ts", "get", "/api/email/all")],
      [tail("AnnotationController.cs", "GET", "/all", "AnnotationController"), route("EmailController.cs", "GET", "/api/email/all", "GetEmails")],
    );
    expect(links[0]).toMatchObject({ target: "EmailController.cs", matchedVia: "exact" });
  });

  it("keeps two controllers' same tail apart in dedupe", () => {
    const rows = dedupeRoutes([
      tail("EmailController.cs", "GET", "/all", "EmailController"),
      tail("AnnotationController.cs", "GET", "/all", "AnnotationController"),
    ]);
    expect(rows).toHaveLength(2);
  });
});

describe("linkApiCallsToRoutes — the service a call names", () => {
  const fleet = { ...route("fleet/ItemsController.cs", "GET", "/api/items", "List"), projectId: "fleet" };
  const legacy = { ...route("legacy/ItemsController.cs", "GET", "/api/items", "Items"), projectId: "legacy" };
  const toward = (project: string, confidence: "EXTRACTED" | "INFERRED" | "AMBIGUOUS") => ({
    ...apiCall("cars/FleetClient.cs", "GetFromJsonAsync", "/api/items"),
    origin: { project, host: project, confidence, evidence: [] },
  });

  it("joins only the named service's routes, and says so", () => {
    const links = linkApiCallsToRoutes([toward("legacy", "EXTRACTED")], [fleet, legacy]);
    expect(links[0]).toMatchObject({ target: "legacy/ItemsController.cs", confidence: "EXTRACTED", matchedVia: "service:legacy" });
  });

  it("refuses rather than fall back to another service's route", () => {
    const { links, stats } = linkApiCallsToRoutesDetailed([toward("billing", "EXTRACTED")], [fleet, legacy]);
    expect(links).toEqual([]);
    expect(stats.refused.originMismatch).toBe(1);
  });

  it("ranks an inferred service first without excluding the others", () => {
    expect(linkApiCallsToRoutes([toward("legacy", "INFERRED")], [fleet, legacy])[0]).toMatchObject({ target: "legacy/ItemsController.cs" });
    expect(linkApiCallsToRoutes([toward("billing", "INFERRED")], [fleet, legacy])[0]!.confidence).toBe("AMBIGUOUS");
  });

  it("reaches a route in a library the named service imports", () => {
    const libRoute = { ...route("shop-api/ItemsController.cs", "GET", "/api/items", "List"), projectId: "shop-api" };
    const servedBy = (p: string) => new Set(p === "shop-server" ? ["shop-server", "shop-api"] : [p]);
    const links = linkApiCallsToRoutes([toward("shop-server", "EXTRACTED")], [legacy, libRoute], { servedBy });
    expect(links[0]).toMatchObject({ target: "shop-api/ItemsController.cs", confidence: "EXTRACTED", matchedVia: "service:shop-server" });
  });

  it("never counts a contract operation the named service only consumes as served there", () => {
    const consumed = { ...legacy, consumed: true as const };
    const { links, stats } = linkApiCallsToRoutesDetailed([toward("legacy", "EXTRACTED")], [fleet, consumed]);
    expect(links).toEqual([]);
    expect(stats.refused.originMismatch).toBe(1);
  });

  it("ignores an origin that could not choose between services", () => {
    const call = { ...apiCall("cars/FleetClient.cs", "GetFromJsonAsync", "/api/items"), origin: { confidence: "AMBIGUOUS" as const, evidence: [] } };
    expect(linkApiCallsToRoutes([call], [fleet, legacy])[0]!.confidence).toBe("AMBIGUOUS");
  });
});

describe("linkApiCallsToRoutes — a call through a client proxy", () => {
  const contract = { type: "com.acme.api.PersonRepository", method: "getPerson" };
  const declared = { ...route("person-api/PersonRepository.java", "GET", "/v1/persons/{personId}", "getPerson", 15), projectId: "person-api", contract };
  const proxyCall = (extra: Record<string, unknown> = {}) => ({
    ...apiCall("billing/Lookup.java", "PersonRepository.getPerson", null as unknown as string, 11),
    contract,
    ...extra,
  });

  it("joins the route declaring the same operation, though the call states no URL", () => {
    expect(linkApiCallsToRoutes([proxyCall()], [declared])[0]).toMatchObject({
      method: "GET", routePath: "/v1/persons/{personId}", target: "person-api/PersonRepository.java", confidence: "EXTRACTED", matchedVia: "contract",
    });
  });

  it("names a guess when two routes declare the operation, and refuses outside the service the call names", () => {
    const twin = { ...declared, filePath: "vendored/PersonRepository.java", projectId: "vendored" };
    expect(linkApiCallsToRoutes([proxyCall()], [declared, twin])[0]!.confidence).toBe("AMBIGUOUS");
    const { links, stats } = linkApiCallsToRoutesDetailed(
      [proxyCall({ origin: { project: "billing", confidence: "EXTRACTED", evidence: [] } })],
      [declared],
    );
    expect(links).toEqual([]);
    expect(stats.refused.originMismatch).toBe(1);
  });

  it("joins a spec's operation, whose interface the spec names without its package, by simple name", () => {
    const spec = { ...declared, filePath: "person-api/openapi.yaml", contract: { type: "PersonRepository", method: "getPerson" } };
    expect(linkApiCallsToRoutes([proxyCall()], [spec])[0]).toMatchObject({ target: "person-api/openapi.yaml", matchedVia: "contract" });
    // A row naming the qualified type answers first; another package's interface of the same name does not.
    expect(linkApiCallsToRoutes([proxyCall()], [spec, declared])[0]).toMatchObject({ target: "person-api/PersonRepository.java", confidence: "EXTRACTED" });
    const other = { ...declared, contract: { type: "com.other.PersonRepository", method: "getPerson" } };
    expect(linkApiCallsToRoutes([proxyCall()], [other])[0]?.matchedVia).not.toBe("contract");
  });

  it("lands on the code route implementing the spec operation it joined (real-repo FP)", () => {
    const isContract = (r: { filePath: string }) => r.filePath.endsWith(".json");
    const spec = { ...route("api-docs/openapi.json", "GET", "/apis/league/v1/clubs/{name}", "getClub", 4702), contract: { type: "ClubV1Api", method: "getClub" } };
    const code = route("app/ClubEndpoint.java", "GET", "/apis/league/v1/clubs/{name}", "getClub", 80);
    const call = { ...apiCall("ui/ClubPage.vue", "ClubV1Api.getClub", null as unknown as string, 30), contract: { type: "ClubV1Api", method: "getClub" } };
    const [link] = linkApiCallsToRoutes([call], [spec, code], { isContract, contractTwins: pairContractTwins([spec, code], [], isContract) });
    expect(link).toMatchObject({ target: "app/ClubEndpoint.java", targetLine: 80, matchedVia: "contract", confidence: "EXTRACTED" });
    // The generator's spelling of an operationId (`ListClubs`, `list_clubs` → `listClubs`) is the same operation.
    const listed = { ...route("api-docs/openapi.json", "GET", "/apis/league/v1/clubs", "ListClubs", 4800), contract: { type: "ClubV1Api", method: "ListClubs" } };
    const listCall = { ...call, contract: { type: "ClubV1Api", method: "listClubs" } };
    expect(linkApiCallsToRoutes([listCall], [listed])[0]).toMatchObject({ routePath: "/apis/league/v1/clubs", matchedVia: "contract" });
  });
});

describe("linkApiCallsToRoutes — a runtime segment where the route has a version", () => {
  it("reads the segment as the version, INFERRED and labelled so", () => {
    const links = linkApiCallsToRoutes(
      [apiCall("LeagueData.HttpClients/BaseClient.cs", "GetAsync", "/api/{BaseVersion}/institution/byclubcode/{clubcode}")],
      [route("LeagueData.Api/InstitutionController.cs", "GET", "/api/v{apiVersion}/institution/byclubcode/{clubcode}", "ByClubCode")],
    );
    expect(links.map((l) => [l.handler, l.confidence, l.matchedVia])).toEqual([["ByClubCode", "INFERRED", "version-assumed"]]);
  });

  it("prefers a route that takes a runtime segment there as written", () => {
    const links = linkApiCallsToRoutes(
      [apiCall("web/client.ts", "get", "/api/${tenant}/cars")],
      [route("api/Cars.cs", "GET", "/api/v{apiVersion}/cars", "Versioned"), route("api/Tenant.cs", "GET", "/api/{tenant}/cars", "PerTenant")],
    );
    expect(links.map((l) => [l.handler, l.matchedVia])).toEqual([["PerTenant", "exact"]]);
  });
});

describe("normalizeRoutePath — a hole glued to the last segment", () => {
  it("drops a generated client's query-string hole but keeps a real path parameter", async () => {
    const { normalizeRoutePath } = await import("./route-linker.js");
    expect(normalizeRoutePath("/albums${QS.query(QS.explode({ assetId, id }))}")).toBe(normalizeRoutePath("/albums"));
    expect(normalizeRoutePath("/albums/${encodeURIComponent(id)}${QS.query({ key })}")).toBe(normalizeRoutePath("/albums/{id}"));
    expect(normalizeRoutePath("/players/${id}")).toBe(normalizeRoutePath("/players/:id"));
  });
});

describe("linkApiCallsToRoutesDetailed — misses are listed, not only counted", () => {
  it("names each call that reached no route, with why", () => {
    const { stats } = linkApiCallsToRoutesDetailed(
      [
        apiCall("web/cars.ts", "get", "/api/cars", 3),
        apiCall("web/backups.ts", "get", "/api/backups/available", 7),
        apiCall("web/cars.ts", "delete", "/api/cars", 9),
        apiCall("web/x.ts", "get", "route(`${base}/x`)", 11),
      ],
      [route("api/cars.py", "GET", "/api/cars", "list_cars")],
    );
    expect(stats.linked).toBe(1);
    expect(stats.misses).toEqual([
      { file: "web/backups.ts", line: 7, method: "GET", url: "/api/backups/available", reason: "unmatched" },
      {
        file: "web/cars.ts", line: 9, method: "DELETE", url: "/api/cars", reason: "method-mismatch",
        // The route that does serve the path, so the miss says "the backend accepts GET".
        existing: [{ method: "GET", path: "/api/cars", file: "api/cars.py", line: 1 }],
      },
    ]);
  });
});

describe("linkApiCallsToRoutesDetailed — rows fanned out per subclass", () => {
  it("links them when a route serves them, and never reports them as misses", () => {
    const { links, stats } = linkApiCallsToRoutesDetailed(
      [
        { ...apiCall("web/base-clients.ts", "patch", "/api/foods/{}", 70), viaSubclass: "FoodsApi" },
        { ...apiCall("web/base-clients.ts", "patch", "/api/units/{}", 70), viaSubclass: "UnitsApi" },
      ],
      [route("api/foods.py", "PATCH", "/api/foods/{item_id}", "patch_food")],
    );
    expect(links.map((l) => l.url)).toEqual(["/api/foods/{}"]);
    expect(stats.misses).toBeUndefined();
    expect(stats.unmatched + stats.refused.methodMismatch).toBe(0);
  });

  it("joins two subclasses requesting the same URL into one link naming both", () => {
    const { links } = linkApiCallsToRoutesDetailed(
      [
        { ...apiCall("web/base-clients.ts", "patch", "/api/documents/{}", 70), viaSubclass: "DocumentService" },
        { ...apiCall("web/base-clients.ts", "patch", "/api/documents/{}", 70), viaSubclass: "DocumentNotesService" },
      ],
      [route("api/documents.py", "PATCH", "/api/documents/{pk}", "patch_document")],
    );
    expect(links.map((l) => l.viaSubclasses)).toEqual([["DocumentService", "DocumentNotesService"]]);
  });
});


describe("linkApiCallsToRoutes — an unresolved mount is not an endpoint", () => {
  it("never links a call to a mount row", () => {
    const mount = { ...route("server.ts", "", "/static", "serveStatic"), httpMethod: null, mount: true as const };
    const links = linkApiCallsToRoutes([apiCall("web/a.ts", "get", "/static")], [mount]);
    expect(links).toEqual([]);
  });
});

describe("route aliases", () => {
  const ci = (path: string, aliases: string[]): RouteInfo & { filePath: string } => ({
    ...route("application/controllers/ajax/garage.php", null as unknown as string, path, "car", 1),
    httpMethod: null,
    aliases,
  });

  it("joins a call that carries the segments a method binds, onto the one route", () => {
    const r = ci("/ajax/garage/car", ["/ajax/garage/car/{car_id}"]);
    const { links } = linkApiCallsToRoutesDetailed([apiCall("public/js/garage.js", "GET", "/ajax/garage/car/${id}")], [r]);
    expect(links).toHaveLength(1);
    expect(links[0]!.routePath).toBe("/ajax/garage/car");
  });

  it("lets a literal segment fill an alias argument only when nothing matched as written", () => {
    const download = ci("/admin/garage/download", ["/admin/garage/download/{kind}"]);
    const manual = { ...ci("/admin/garage/download/manual", []), handler: "manual" };
    const calls = [apiCall("views/garage.php", "GET", "/admin/garage/download/brochure", 1), apiCall("views/garage.php", "GET", "/admin/garage/download/manual", 2)];
    const { links } = linkApiCallsToRoutesDetailed(calls, [download, manual]);
    expect(links.map((l) => [l.sourceLine, l.routePath, l.confidence])).toEqual([
      [1, "/admin/garage/download", "INFERRED"],
      [2, "/admin/garage/download/manual", "INFERRED"],
    ]);
  });

  it("matches a route-table alias as the route's own path", () => {
    const r = ci("/showroom/index", ["/autos"]);
    const { links } = linkApiCallsToRoutesDetailed([apiCall("views/home.php", "GET", "/autos")], [r]);
    expect(links[0]?.routePath).toBe("/showroom/index");
  });
});

describe("one predicate: a call can name this route by URL", () => {
  const joined = (call: string, routes: Array<RouteInfo & { filePath: string }>) =>
    linkApiCallsToRoutes([apiCall("web/a.ts", "get", call)], routes).map((l) => l.routePath);

  it("joins a route with no path of its own by its alias", () => {
    const r = { ...route("server/clubs.php", "GET", "", "clubs"), aliases: ["/api/clubs"] };
    expect(isJoinableRoute(r)).toBe(true);
    expect(joined("/api/clubs", [r])).toEqual([""]);
  });

  it("joins a holed route by an alias that states no hole, and not by the holed path", () => {
    const r = { ...route("server/clubs.ts", "GET", "/api/${Paths.MISSING}/clubs", "clubs"), pathUnresolved: ["Paths.MISSING"], aliases: ["/api/clubs", "/api/${Paths.MISSING}/teams"] };
    expect(isJoinableRoute(r)).toBe(true);
    expect(joined("/api/clubs", [r])).toHaveLength(1);
    expect(joined("/api/x/teams", [r])).toEqual([]);
    expect(isJoinableRoute({ ...r, aliases: ["/api/${Paths.MISSING}/teams"] })).toBe(false);
  });

  it("never joins a mount or a contract-jar row by path", () => {
    const mount = { ...route("server.ts", "", "/static", "serveStatic"), httpMethod: null, mount: true as const, aliases: ["/assets"] };
    const jar = { ...route("api/ClubApi.java", "GET", "/clubs", "list"), prefixUnresolved: "contract:com.example.league.ClubApi", aliases: ["/teams"] };
    expect(isJoinableRoute(mount)).toBe(false);
    expect(isJoinableRoute(jar)).toBe(false);
    expect(joined("/assets", [mount])).toEqual([]);
    expect(joined("/teams", [jar])).toEqual([]);
  });
});

describe("a root catch-all route", () => {
  const joined = (call: string, routes: Array<RouteInfo & { filePath: string }>) =>
    linkApiCallsToRoutes([apiCall("web/a.ts", "get", call)], routes).map((l) => l.routePath);

  it("takes every path and joins no call: `/{proxy+}`, `*`, `/{*path}`", () => {
    const proxy = { ...route("api/serverless.yml", "", "/{proxy+}", "garage"), httpMethod: null };
    const star = route("server/app.ts", "GET", "*", "spa");
    const rest = route("Web/FrontendController.cs", "GET", "/{*path}", "Index");
    for (const r of [proxy, star, rest]) expect(isRootCatchAll(r)).toBe(true);
    expect(joined("/referees", [proxy, star, rest])).toEqual([]);
  });

  it("is not a route with a literal segment, a plain parameter, the root, or an alias with a literal", () => {
    expect(isRootCatchAll(route("api/clubs.ts", "GET", "/clubs/{proxy+}", "club"))).toBe(false);
    expect(isRootCatchAll(route("api/clubs.ts", "GET", "/:id", "club"))).toBe(false);
    expect(isRootCatchAll(route("api/home.ts", "GET", "/", "home"))).toBe(false);
    expect(isRootCatchAll({ ...route("api/pages.ts", "GET", "/{proxy+}", "page"), aliases: ["/pages/{proxy+}"] })).toBe(false);
    const mount = { ...route("server.ts", "", "/static", "serveStatic"), httpMethod: null, mount: true as const };
    expect(isRootCatchAll(mount)).toBe(false);
  });

  it("API Gateway's `{proxy+}` below a literal takes the rest of the path", () => {
    const league = route("api/template.yaml", "GET", "/league/{proxy+}", "LeagueFunction");
    expect(joined("/league/clubs", [league])).toEqual(["/league/{proxy+}"]);
    expect(joined("/league/clubs/7/players", [league])).toEqual(["/league/{proxy+}"]);
    expect(joined("/league", [league])).toEqual([]);
  });
});

describe("routes with a parameter that takes the rest of the path", () => {
  const link = (target: string, routes: Array<RouteInfo & { filePath: string }>) =>
    linkApiCallsToRoutes([apiCall("web/files.ts", "get", target)], routes).map((l) => l.routePath);

  it("joins a multi-segment tail in every greedy syntax, in the middle of a path too", () => {
    const routes = [
      route("server/files.py", "GET", "/api/clubs/{club_id}/files/{file_path:path}", "get_file"),
      route("server/kits.py", "GET", "/api/kits/{kit_key:path}/usage", "kit_usage"),
      route("server/Docs.cs", "GET", "/api/docs/{*slug}", "Docs"),
      route("server/media.js", "GET", "/api/media/:rest+", "media"),
      route("server/badges.go", "GET", "/api/badges/{name...}", "badges"),
      route("server/crests.rb", "GET", "/api/crests/*path", "crests"),
    ];
    expect(link("/api/clubs/7/files/docs/kits/home.pdf", routes)).toEqual(["/api/clubs/{club_id}/files/{file_path:path}"]);
    expect(link("/api/kits/home/away/usage", routes)).toEqual(["/api/kits/{kit_key:path}/usage"]);
    expect(link("/api/docs/league/rules", routes)).toEqual(["/api/docs/{*slug}"]);
    expect(link("/api/media/2026/finals/goal.mp4", routes)).toEqual(["/api/media/:rest+"]);
    expect(link("/api/badges/a/b", routes)).toEqual(["/api/badges/{name...}"]);
    expect(link("/api/crests/north/east", routes)).toEqual(["/api/crests/*path"]);
  });

  it("prefers a specific route, needs a segment for a required tail and never joins a catch-all at the root", () => {
    const routes = [
      route("server/files.py", "GET", "/api/files/{file_path:path}", "get_file"),
      route("server/files.py", "GET", "/api/files/recent/list", "recent"),
      route("server/spa.js", "GET", "*", "spa"),
    ];
    expect(link("/api/files/recent/list", routes)).toEqual(["/api/files/recent/list"]);
    expect(link("/api/files", routes)).toEqual([]);
    expect(link("/players/7/stats", routes)).toEqual([]);
  });
});

describe("the unknown-base suffix tier", () => {
  it("never absorbs a route parameter into the unknown base (real-repo FP)", () => {
    const routes = [route("server/providers.py", "GET", "/api/providers/{provider_id}/models", "list_models")];
    const call = (target: string) => ({ ...apiCall("server/llm/openai.py", "get", target), baseExpr: "base_url" }) as never;
    expect(linkApiCallsToRoutes([call("/models")], routes)).toEqual([]);
    // A literal prefix is what an unknown base may stand for.
    expect(linkApiCallsToRoutes([call("/{}/models")], routes).map((l) => l.routePath)).toEqual(["/api/providers/{provider_id}/models"]);
  });
});

describe("linkApiCallsToRoutes — a hole inside a segment", () => {
  it("joins the routes whose literal segment the fixed parts agree with (real-repo FP)", () => {
    const routes = [
      route("api/DownloadController.cs", "GET", "/api/download/match-size", "MatchSize"),
      route("api/DownloadController.cs", "GET", "/api/download/season-size", "SeasonSize"),
      route("api/DownloadController.cs", "GET", "/api/download/season", "Season"),
    ];
    const { links } = linkApiCallsToRoutesDetailed([
      apiCall("web/download.service.ts", "get", "/api/download/${kind}-size?${kind}Id=${id}"),
      apiCall("web/download.service.ts", "get", "/api/download/bulk-${kind}-size", 2),
    ], routes);
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ sourceLine: 1, confidence: "AMBIGUOUS" });
    expect(["/api/download/match-size", "/api/download/season-size"]).toContain(links[0]!.routePath);
  });
});

describe("linkApiCallsToRoutes — the verb of a call named with its client in any syntax", () => {
  const fixtures = [route("routes/api.php", "GET", "/api/fixtures", "FixtureController#index", 3), route("routes/api.php", "POST", "/api/fixtures", "FixtureController#store", 4)];

  it("reads `$client->post`, `Http::post` and a curl session's stated method", () => {
    const calls = [
      apiCall("app/Sync.php", "$client->post", "/api/fixtures", 8),
      apiCall("app/Sync.php", "Http::get", "/api/fixtures", 9),
      { ...apiCall("app/Sync.php", "curl", "/api/fixtures", 11), httpMethod: "POST" },
    ];
    const links = linkApiCallsToRoutes(calls, fixtures);
    expect(links.map((l) => `${l.sourceLine} ${l.method} ${l.handler} ${l.confidence} ${l.matchedVia}`)).toEqual([
      "8 POST FixtureController#store EXTRACTED exact",
      "9 GET FixtureController#index EXTRACTED exact",
      "11 POST FixtureController#store EXTRACTED exact",
    ]);
  });
});

describe("a route declared with a query part", () => {
  it("is the route of the call that asks for that query; a call without one takes the sibling without", () => {
    const routes = [route("src/routes/clubs/+page.server.ts", "POST", "/clubs?/rename", "actions.rename", 2), route("src/routes/clubs/+page.server.ts", "POST", "/clubs", "actions.default", 3)];
    const calls = [apiCall("a.svelte", "POST /clubs?/rename", "/clubs?/rename", 1), apiCall("a.svelte", "POST /clubs", "/clubs", 2)];
    const links = linkApiCallsToRoutes(calls, routes);
    expect(links.map((l) => `${l.url} -> ${l.handler} ${l.confidence}`)).toEqual([
      "/clubs?/rename -> actions.rename EXTRACTED",
      "/clubs -> actions.default EXTRACTED",
    ]);
  });
});

describe("linkApiCallsToRoutes — a query-string hole", () => {
  const routes = [
    route("api/clubs.py", "GET", "/api/clubs/{id}/logs", "club_logs", 10),
    route("api/clubs.py", "POST", "/api/clubs/{id}/logs", "add_log", 20),
    route("api/clubs.py", "GET", "/api/clubs/{id}", "club", 30),
    route("api/cars.py", "GET", "/api/cars/search", "search_cars", 5),
  ];

  it("joins a call whose query holes are glued by a second `?`", () => {
    const links = linkApiCallsToRoutes([apiCall("web/clubs.ts", "get", "/api/cars/search?club_id={}?name={}")], routes);
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ handler: "search_cars", method: "GET" });
  });

  it("a query string never makes a call join the route of a longer path or another method", () => {
    const longer = linkApiCallsToRoutes([apiCall("web/clubs.ts", "get", "/api/clubs/{}?lines={}")], routes);
    expect(longer.map((l) => l.handler)).toEqual(["club"]);
    const other = linkApiCallsToRoutes([apiCall("web/clubs.ts", "delete", "/api/clubs/{}/logs?lines={}")], routes);
    expect(other).toHaveLength(0);
  });

  it("a path the project has no route for stays unlinked whatever its query", () => {
    const links = linkApiCallsToRoutes([apiCall("web/clubs.ts", "get", "/api/clubs/{}/clean/logs?lines={}")], routes);
    expect(links).toHaveLength(0);
  });
});

describe("linkApiCallsToRoutes — a route states the path below its mount", () => {
  const mounted = { ...route("league/clubs.ts", "GET", "/svc/league/clubs", "list", 3), localPath: "/clubs", projectId: "league" };
  it("links a call below an unconventional mount through the stated path, INFERRED", () => {
    const links = linkApiCallsToRoutes([apiCall("web/clubs.ts", "get", "/clubs")], [mounted]);
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ routePath: "/svc/league/clubs", confidence: "INFERRED", matchedVia: "base-prefix:/svc/league" });
  });
  it("a route naming the call's path as written still wins over the stated path", () => {
    const decoy = { ...route("garage/clubs.ts", "GET", "/clubs", "decoy", 3), projectId: "garage" };
    const links = linkApiCallsToRoutes([apiCall("web/clubs.ts", "get", "/clubs")], [mounted, decoy]);
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ handler: "decoy" });
  });
  it("without a stated path the same route is not found below an unlisted base", () => {
    const bare = route("league/clubs.ts", "GET", "/svc/league/clubs", "list", 3);
    expect(linkApiCallsToRoutes([apiCall("web/clubs.ts", "get", "/clubs")], [bare])).toHaveLength(0);
  });
});

describe("linkApiCallsToRoutes — a namesake router mounted in two services", () => {
  it("leaves a mount-less call unplaced rather than choosing a service", () => {
    const a = { ...route("league/clubs.ts", "GET", "/svc/league/clubs", "list", 3), localPath: "/clubs", projectId: "league" };
    const b = { ...route("garage/clubs.ts", "GET", "/internal/garage/clubs", "list", 3), localPath: "/clubs", projectId: "garage" };
    expect(linkApiCallsToRoutes([apiCall("web/clubs.ts", "get", "/clubs")], [a, b])).toHaveLength(0);
  });
});

describe("a registration read as a request", () => {
  it("never links to the route declared by that very line", () => {
    const registered = { ...route("api/clubs.ts", "GET", "/api/v2/clubs/:id/bench", "benchHandler", 12), localPath: "/:id/bench" };
    const own = apiCall("api/clubs.ts", "r.get", "/:id/bench", 12);
    const other = apiCall("web/clubs.ts", "fetch", "/api/v2/clubs/7/bench", 3);
    const sameLineProxy = apiCall("api/clubs.ts", "axios.get", "/api/v2/clubs/7/bench", 12);
    const { links } = linkApiCallsToRoutesDetailed([own, other, sameLineProxy], [registered]);
    expect(links.map((l) => `${l.source}:${l.sourceLine}`).sort()).toEqual(["api/clubs.ts:12", "web/clubs.ts:3"]);
  });

  it("still links the call to another route at that path in another file", () => {
    const misread = route("web/post.js", "POST", "/chant/submit", "submit", 27);
    const real = route("Controllers/ChantController.cs", "POST", "/Chant/Submit", "Submit", 34);
    const call = apiCall("web/post.js", "$.post", "/chant/submit", 27);
    const { links } = linkApiCallsToRoutesDetailed([call], [misread, real]);
    expect(links.map((l) => l.target)).toEqual(["Controllers/ChantController.cs"]);
  });

  it("counts the call whose only route is its own line as a self-registration miss", () => {
    const registered = route("api/clubs.ts", "GET", "/api/v2/clubs/bench", "benchHandler", 12);
    const own = apiCall("api/clubs.ts", "r.get", "/api/v2/clubs/bench", 12);
    const { links, stats } = linkApiCallsToRoutesDetailed([own], [registered]);
    const misses = stats.misses;
    expect(links).toEqual([]);
    expect(misses).toEqual([expect.objectContaining({ file: "api/clubs.ts", line: 12, reason: "self-registration" })]);
  });
});

describe("linkApiCallsToRoutes — registrar twins (E-648)", () => {
  const twin = (file: string, registrar: string, projectId = "league") => ({ ...route(file, "POST", "/api/clubs/transfer", "", 4), registrar, projectId });
  const call = apiCall("web/club.ts", "post", "/api/clubs/transfer");

  it("links each of two registrars serving one method and path, AMBIGUOUS, the first named first", () => {
    const links = linkApiCallsToRoutes([call], [twin("src/clubs.ts", "registerClubs"), twin("src/players.ts", "registerPlayers")]);
    expect(links.map((l) => [l.target, l.confidence, l.variant])).toEqual([
      ["src/clubs.ts", "AMBIGUOUS", true],
      ["src/players.ts", "AMBIGUOUS", true],
    ]);
  });

  it("keeps one link for an ordinary tie: two controllers with no registrar, or twins in two sub-projects", () => {
    const plain = [route("src/a.ts", "POST", "/api/clubs/transfer", "a"), route("src/b.ts", "POST", "/api/clubs/transfer", "b")];
    expect(linkApiCallsToRoutes([call], plain)).toHaveLength(1);
    expect(linkApiCallsToRoutes([call], [twin("src/clubs.ts", "registerClubs", "east"), twin("src/players.ts", "registerPlayers", "west")])).toHaveLength(1);
  });
});

describe("linkApiCallsToRoutes — registrars called once per parameter (E-648)", () => {
  it("links one route when the call writes a value where the twins hold a parameter", () => {
    const row = (file: string, registrar: string) => ({ ...route(file, "POST", "/api/leagues/{name}/join", "", 4), registrar, projectId: "league" });
    const links = linkApiCallsToRoutes([apiCall("web/league.ts", "post", "/api/leagues/premier/join")], [row("src/files.ts", "registerFileLeague"), row("src/shared.ts", "registerSharedLeague")]);
    expect(links).toHaveLength(1);
  });
});

describe("linkApiCallsToRoutes — registrar values (E-664)", () => {
  const row = (file: string, registrar: string) => ({ ...route(file, "POST", "/api/leagues/{name}/join", "", 4), registrar, projectId: "league" });
  const files = row("src/files.ts", "registerFileLeague");
  const shared = row("src/shared.ts", "registerSharedLeague");
  const values = new Map([
    [files, new Map([["{name}", new Set(["premier", "serie-a"])]])],
    [shared, new Map([["{name}", new Set(["bundesliga"])]])],
  ]);

  it("links only the registrar called with the value the call writes", () => {
    const at = (name: string) => linkApiCallsToRoutes([apiCall("web/league.ts", "post", `/api/leagues/${name}/join`)], [files, shared], { registrarValues: values }).map((l) => [l.target, l.confidence]);
    expect(at("premier")).toEqual([["src/files.ts", "INFERRED"]]);
    expect(at("serie-a")).toEqual([["src/files.ts", "INFERRED"]]);
    expect(at("bundesliga")).toEqual([["src/shared.ts", "INFERRED"]]);
  });

  it("links both twins where the value is a hole, and decides nothing where no registrar is called with it", () => {
    const hole = linkApiCallsToRoutes([apiCall("web/league.ts", "post", "/api/leagues/${name}/join")], [files, shared], { registrarValues: values });
    expect(hole.map((l) => [l.target, l.confidence]).sort()).toEqual([["src/files.ts", "AMBIGUOUS"], ["src/shared.ts", "AMBIGUOUS"]]);
    const none = linkApiCallsToRoutes([apiCall("web/league.ts", "post", "/api/leagues/ligue-1/join")], [files, shared], { registrarValues: values });
    expect(none.map((l) => [l.target, l.confidence])).toEqual([["src/files.ts", "AMBIGUOUS"]]);
  });
});
