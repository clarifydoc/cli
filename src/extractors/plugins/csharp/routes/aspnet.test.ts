import { describe, it, expect } from "vitest";
import "../../../registry.js"; // side effect: registers tree-sitter grammars
import { parseSource } from "../../../../parsers/parser-manager.js";
import { extractAspnetRoutes } from "./aspnet.js";
import type { RouteInfo } from "../../../../types/analysis.js";

/**
 * Regression: ASP.NET controllers reported every route as "/". The extractor
 * read the path via `attr.childForFieldName("arguments")`, but tree-sitter
 * exposes the args as an `attribute_argument_list` child (no `arguments`
 * field), so the lookup always returned null. It also never merged the
 * class-level [Route] prefix or resolved the [controller]/[action] tokens — so
 * the endpoint path was unusable for the frontend→API join. (ticket-rights:
 * 167/188 API routes collapsed to "/".)
 */

async function routesOf(source: string): Promise<string[]> {
  const tree = await parseSource(source, "csharp" as any, "C.cs");
  const routes: RouteInfo[] = [];
  extractAspnetRoutes(tree.rootNode, routes);
  return routes.map((r) => `${r.httpMethod} ${r.path}`);
}

describe("ASP.NET routes — class prefix + tokens + constraints", () => {
  it("merges [Route('[controller]')] with the method template and strips constraints", async () => {
    const SRC = `namespace X;
[AllowAnonymous]
[ApiController]
[Route("[controller]")]
public class AccessReportController : ApiController {
    [HttpGet("roles/{roleId:guid}/holders")]
    public Task<int> GetRoleHolders(Guid roleId) => Task.FromResult(1);

    [HttpPost("permission-set/holders")]
    public Task<int> GetPermissionSetHolders() => Task.FromResult(1);
}`;
    const routes = await routesOf(SRC);
    expect(routes).toContain("GET /AccessReport/roles/{roleId}/holders");
    expect(routes).toContain("POST /AccessReport/permission-set/holders");
    expect(routes).toHaveLength(2);
  });

  it("resolves the api/[controller] prefix and a verb attribute with no template", async () => {
    const SRC = `namespace X;
[ApiController]
[Route("api/[controller]")]
public class PlayersController : ControllerBase {
    [HttpGet]
    public Task<int> GetAll() => Task.FromResult(1);

    [HttpGet("{id}")]
    public Task<int> GetById(int id) => Task.FromResult(1);

    [HttpDelete("{id:int}")]
    public Task<int> Delete(int id) => Task.FromResult(1);
}`;
    const routes = await routesOf(SRC);
    expect(routes).toContain("GET /api/Players");
    expect(routes).toContain("GET /api/Players/{id}");
    expect(routes).toContain("DELETE /api/Players/{id}");
    expect(routes).toHaveLength(3);
  });

  it("ignores a named Name= argument and uses the positional template", async () => {
    const SRC = `namespace X;
[Route("api/[controller]")]
public class CarsController {
    [HttpGet("{id}", Name = "GetCar", Order = 2)]
    public int Get(int id) => 1;
}`;
    const routes = await routesOf(SRC);
    expect(routes).toEqual(["GET /api/Cars/{id}"]);
  });

  it("resolves the [action] token", async () => {
    const SRC = `namespace X;
[Route("api/[controller]/[action]")]
public class StatsController {
    [HttpGet]
    public int Summary() => 1;
}`;
    const routes = await routesOf(SRC);
    expect(routes).toEqual(["GET /api/Stats/Summary"]);
  });

  it("treats a method template starting with / as absolute (ignores the class prefix)", async () => {
    const SRC = `namespace X;
[Route("api/[controller]")]
public class HealthController {
    [HttpGet("/healthz")]
    public int Check() => 1;
}`;
    const routes = await routesOf(SRC);
    expect(routes).toEqual(["GET /healthz"]);
  });

  it("combines a separate method-level [Route] with a bare [HttpGet]", async () => {
    const SRC = `namespace X;
[Route("api/[controller]")]
public class LegacyController {
    [HttpGet]
    [Route("ping")]
    public int Ping() => 1;
}`;
    const routes = await routesOf(SRC);
    expect(routes).toEqual(["GET /api/Legacy/ping"]);
  });
});

/**
 * The attribute layer: who may call a route, in which API versions, with what
 * parameters. Previously discarded — every route came out with an empty
 * `middleware`, no versions and no bindings, although the arguments were in
 * the parse (one real API: 154 of 316 routes carry a policy,
 * none surfaced).
 */
async function fullRoutesOf(source: string): Promise<RouteInfo[]> {
  const tree = await parseSource(source, "csharp" as any, "C.cs");
  const routes: RouteInfo[] = [];
  extractAspnetRoutes(tree.rootNode, routes);
  return routes;
}

describe("ASP.NET routes — auth attributes", () => {
  it("parses class-level [Authorize] with scheme + nameof policy, inherited by every action", async () => {
    const SRC = `namespace X;
[Authorize(AuthenticationSchemes = ClubStaff,
    Policy = nameof(Permission.ManageSquad))]
[Route("api/[controller]")]
public class SquadController : ControllerBase {
    [HttpGet("list")]
    public int List() => 1;
}`;
    const [r] = await fullRoutesOf(SRC);
    expect(r!.middleware).toEqual([
      "Authorize(AuthenticationSchemes = ClubStaff, Policy = nameof(Permission.ManageSquad))",
    ]);
    expect(r!.auth).toEqual({
      policies: ["Permission.ManageSquad"],
      roles: [],
      schemes: ["ClubStaff"],
      anonymous: false,
      inherited: true,
    });
  });

  it("merges an action-level [Authorize(Roles=…)] with the class guard and splits the role list", async () => {
    const SRC = `namespace X;
[Authorize(Policy = "Read")]
public class DocsController {
    [HttpDelete("{id}")]
    [Authorize(Roles = "Admin, Editor")]
    public int Delete(int id) => 1;
}`;
    const [r] = await fullRoutesOf(SRC);
    expect(r!.auth).toEqual({
      policies: ["Read"],
      roles: ["Admin", "Editor"],
      schemes: [],
      anonymous: false,
      inherited: false,
    });
    expect(r!.middleware).toHaveLength(2);
  });

  it("[AllowAnonymous] on the action waives the class guard, and a positional policy string is read", async () => {
    const SRC = `namespace X;
[Authorize("Staff")]
public class PublicController {
    [HttpGet("ping")]
    [AllowAnonymous]
    public int Ping() => 1;
}`;
    const [r] = await fullRoutesOf(SRC);
    expect(r!.auth?.anonymous).toBe(true);
    expect(r!.auth?.policies).toEqual(["Staff"]);
    expect(r!.middleware).toEqual(["Authorize(\"Staff\")", "AllowAnonymous"]);
  });

  it("emits no auth and an empty middleware list when nothing is declared", async () => {
    const SRC = `namespace X;
public class BareController {
    [HttpGet("x")]
    public int X() => 1;
}`;
    const [r] = await fullRoutesOf(SRC);
    expect(r!.auth).toBeUndefined();
    expect(r!.middleware).toEqual([]);
  });
});

describe("ASP.NET routes — API versions", () => {
  it("collects class-level [ApiVersion]s, flags deprecated ones, and reads numeric literals", async () => {
    const SRC = `namespace X;
[ApiVersion("2", Deprecated = true)]
[ApiVersion(3.0)]
[Route("api/v{version:apiVersion}/[controller]")]
public class LeagueController {
    [HttpGet("myLeagues")]
    public int Get() => 1;
}`;
    const [r] = await fullRoutesOf(SRC);
    expect(r!.path).toBe("/api/v{version}/League/myLeagues");
    expect(r!.versions).toEqual(["2", "3.0"]);
    expect(r!.deprecatedVersions).toEqual(["2"]);
  });

  it("[MapToApiVersion] narrows an action to a subset of the class versions", async () => {
    const SRC = `namespace X;
[ApiVersion("3")]
[ApiVersion("4")]
public class InjuryController {
    [HttpGet("a")]
    [MapToApiVersion("4")]
    public int A() => 1;
    [HttpGet("b")]
    public int B() => 1;
}`;
    const [a, b] = await fullRoutesOf(SRC);
    expect(a!.versions).toEqual(["4"]);
    expect(b!.versions).toEqual(["3", "4"]);
    expect(a!.deprecatedVersions).toBeUndefined();
  });

  it("leaves versions undefined for unversioned and [ApiVersionNeutral] controllers", async () => {
    const SRC = `namespace X;
public class PlainController {
    [HttpGet("a")]
    public int A() => 1;
}
[ApiVersionNeutral]
[ApiVersion("1")]
public class NeutralController {
    [HttpGet("b")]
    public int B() => 1;
}`;
    const [a, b] = await fullRoutesOf(SRC);
    expect(a!.versions).toBeUndefined();
    expect(b!.versions).toBeUndefined();
  });
});

describe("ASP.NET routes — parameter bindings", () => {
  it("reads explicit [FromX] attributes and infers route/query/body under [ApiController]", async () => {
    const SRC = `namespace X;
[ApiController]
[Route("api/institution/{institutionId}/[controller]")]
public class TrainingController {
    [HttpPost("{id}")]
    public int Save([FromRoute] Guid institutionId, [FromBody] SaveRequest body,
        [FromQuery(Name = "q")] string? q, [FromHeader] string tenant,
        Guid id, int page = 1, List<Guid> ids = null, Filter filter = null,
        CancellationToken ct = default) => 1;
}`;
    const [r] = await fullRoutesOf(SRC);
    expect(r!.params).toEqual([
      { name: "institutionId", type: "Guid", binding: "route" },
      { name: "body", type: "SaveRequest", binding: "body" },
      { name: "q", type: "string?", binding: "query" },
      { name: "tenant", type: "string", binding: "header" },
      { name: "id", type: "Guid", binding: "route", inferred: true },
      { name: "page", type: "int", binding: "query", inferred: true },
      { name: "ids", type: "List<Guid>", binding: "query", inferred: true },
      { name: "filter", type: "Filter", binding: "body", inferred: true },
    ]);
  });

  it("without [ApiController] only the route-token rule is applied; the rest is null", async () => {
    const SRC = `namespace X;
public class LegacyController {
    [HttpPost("{id}")]
    public int Save(int id, Filter filter) => 1;
}`;
    const [r] = await fullRoutesOf(SRC);
    expect(r!.params).toEqual([
      { name: "id", type: "int", binding: "route", inferred: true },
      { name: "filter", type: "Filter", binding: null },
    ]);
  });

  it("omits params on a parameterless action", async () => {
    const SRC = `namespace X;
public class C { [HttpGet("x")] public int X() => 1; }`;
    const [r] = await fullRoutesOf(SRC);
    expect(r!.params).toBeUndefined();
  });
});

describe("ASP.NET routes — verbs, qualified attributes, regex constraints, Async", () => {
  it("reads [AcceptVerbs] as one row per verb, with its Route argument", async () => {
    const routes = await routesOf(`public class ClubsController : ControllerBase {
    [AcceptVerbs("POST", "PUT", Route = "api/clubs/archive")]
    public IActionResult Archive() => Ok();
}`);
    expect(routes.sort()).toEqual(["POST /api/clubs/archive", "PUT /api/clubs/archive"]);
  });

  it("reads a fully qualified [HttpHeadAttribute] and an absolute ~/ template", async () => {
    const routes = await routesOf(`[Route("api/[controller]")]
public class ClubsController : ControllerBase {
    [Microsoft.AspNetCore.Mvc.HttpHeadAttribute("~/ping")]
    public IActionResult Ping() => Ok();
}`);
    expect(routes).toEqual(["HEAD /ping"]);
  });

  it("keeps the whole path after a regex constraint holding braces", async () => {
    const routes = await routesOf(`[Route("api/cars")]
public class CarsController : ControllerBase {
    [HttpGet("plate/{code:regex(^\\\\d{{3}}$)}/{id:int}")]
    public IActionResult ByCode(string code, int id) => Ok();
}`);
    expect(routes).toEqual(["GET /api/cars/plate/{code}/{id}"]);
  });

  it("drops MVC's Async suffix from the [action] token, but not from [ActionName]", async () => {
    const routes = await routesOf(`[Route("api/[controller]")]
public class ClubsController : ControllerBase {
    [HttpGet("[action]")]
    public async Task<IActionResult> ListAsync() => Ok();
    [HttpGet("[action]")]
    [ActionName("FetchAsync")]
    public async Task<IActionResult> Other() => Ok();
}`);
    expect(routes.sort()).toEqual(["GET /api/Clubs/FetchAsync", "GET /api/Clubs/List"]);
  });
});

describe("ASP.NET routes — names", () => {
  it("reads `Name = ` of a verb attribute or of the [Route] beside it", async () => {
    const tree = await parseSource(`namespace X;
[ApiController]
[Route("api/clubs")]
public class ClubsController : ControllerBase {
    [HttpGet("{id}", Name = "GetClub")]
    public IActionResult Get(int id) => Ok();
    [HttpPost]
    [Route("sign", Name = "SignPlayer")]
    public IActionResult Sign() => Ok();
    [HttpGet("plain")]
    public IActionResult Plain() => Ok();
}`, "csharp" as any, "C.cs");
    const routes: RouteInfo[] = [];
    extractAspnetRoutes(tree.rootNode, routes);
    expect(routes.map((r) => `${r.httpMethod} ${r.path} ${r.name}`)).toEqual([
      "GET /api/clubs/{id} GetClub",
      "POST /api/clubs/sign SignPlayer",
      "GET /api/clubs/plain undefined",
    ]);
  });

  it("expands [controller]/[action] in Name=, and never treats Name= as the path", async () => {
    const tree = await parseSource(`namespace X;
[ApiController]
[Route("api/[controller]")]
public class ClubsController : ControllerBase {
    [HttpGet("{id}", Name = "[controller]_[action]")]
    public IActionResult GetById(int id) => Ok();
    [HttpPost(Name = "CreateClub")]
    public IActionResult Create() => Ok();
}`, "csharp" as any, "C.cs");
    const routes: RouteInfo[] = [];
    extractAspnetRoutes(tree.rootNode, routes);
    expect(routes.map((r) => `${r.httpMethod} ${r.path} ${r.name}`)).toEqual([
      "GET /api/Clubs/{id} Clubs_GetById",
      "POST /api/Clubs CreateClub",
    ]);
  });
});

describe("ASP.NET routes — which attribute argument is the template", () => {
  /** `verb path <- pathTemplate #name`, the last two only when present. */
  async function rowsOf(source: string): Promise<string[]> {
    const tree = await parseSource(source, "csharp" as any, "C.cs");
    const routes: RouteInfo[] = [];
    extractAspnetRoutes(tree.rootNode, routes, undefined, source);
    return routes.map((r) => `${r.httpMethod} ${r.path}${r.pathTemplate ? ` <- ${r.pathTemplate}` : ""}${r.name ? ` #${r.name}` : ""}`);
  }

  it("gives an attribute with only named arguments the controller's own path", async () => {
    expect(await rowsOf(`[ApiController]
[Route("api/clubs")]
public class ClubsController : ControllerBase {
    [HttpGet(Name = "GetClubs")]
    public IActionResult List() => Ok();
    [HttpPost(/* sign one */ Name = "CreateClub" /* by hand */)]
    public IActionResult Create() => Ok();
    [HttpDelete(Name = nameof(Drop))]
    public IActionResult Drop() => Ok();
    [HttpPatch(Order = 1)]
    public IActionResult Patch() => Ok();
    [HttpPut(/* one */ "{id}" /* club */, Name = "UpdateClub")]
    public IActionResult Update(int id) => Ok();
    [HttpGet(ClubPaths.Crest, Name = "ShowCrest")]
    public IActionResult Crest() => Ok();
}`)).toEqual([
      "GET /api/clubs #GetClubs",
      "POST /api/clubs #CreateClub",
      "DELETE /api/clubs #Drop",
      "PATCH /api/clubs",
      "PUT /api/clubs/{id} #UpdateClub",
      "GET /api/clubs <- /api/clubs/${ClubPaths.Crest} #ShowCrest",
    ]);
  });

  it("reads the template written by its parameter's name, and one joined from literals", async () => {
    expect(await rowsOf(`[Route(template: "api/cars")]
public class CarsController : ControllerBase {
    [HttpGet(template: "{id}", Name = "GetCar")]
    public IActionResult Get(int id) => Ok();
    [HttpGet(template: CarPaths.Bay)]
    public IActionResult Bay() => Ok();
    [HttpGet("garages" + "/{id}")]
    public IActionResult Garage(int id) => Ok();
}`)).toEqual([
      "GET /api/cars/{id} #GetCar",
      "GET /api/cars <- /api/cars/${CarPaths.Bay}",
      "GET /api/cars/garages/{id}",
    ]);
  });

  it("routes a [Route] without a template at the class path, one beside a verb only names it", async () => {
    expect(await rowsOf(`using System.Web.Http;
[RoutePrefix("api/players")]
public class PlayersController : ApiController {
    [Route(Name = "ListPlayers")]
    public IHttpActionResult GetPlayers() => Ok();
    [Route]
    public IHttpActionResult PostPlayer() => Ok();
    [HttpDelete, Route(Name = "ReleasePlayer")]
    public IHttpActionResult Release() => Ok();
}`)).toEqual(["GET /api/players #ListPlayers", "POST /api/players", "DELETE /api/players #ReleasePlayer"]);
  });

  it("takes a [Route] without a template for a route only under Web API 2, which allows one", async () => {
    expect(await rowsOf(`public class MatchConsumer {
    [Route]
    public void Kickoff(string message) {}
    [Route(Topic = "matches")]
    public void Whistle(string message) {}
}`)).toEqual([]);
  });

  it("reads a raw, an interpolated and a nameof template", async () => {
    expect(await rowsOf(`[Route("api/bays")]
public class BaysController : ControllerBase {
    [HttpPost("""lifts/{id:regex(^\\d+$)}""")]
    public IActionResult Lift(int id) => Ok();
    [HttpGet($"{BayPaths.Free}/today/{{id}}")]
    public IActionResult Free(int id) => Ok();
    [HttpPut(nameof(BaysController.Sweep))]
    public IActionResult Sweep() => Ok();
    [HttpDelete(null)]
    public IActionResult Clear() => Ok();
}`)).toEqual([
      "POST /api/bays/lifts/{id}",
      "GET /api/bays <- /api/bays/${BayPaths.Free}/today/{id}",
      "PUT /api/bays/Sweep",
      "DELETE /api/bays",
    ]);
  });

  it("reads a class-level [Route] that sets only a property as no prefix", async () => {
    expect(await rowsOf(`[Route(Order = 1)]
public class KitsController : ControllerBase {
    [HttpGet("kits")]
    public IActionResult List() => Ok();
}`)).toEqual(["GET /kits"]);
  });

  it("reads the constant and the name an [AcceptVerbs] sets", async () => {
    expect(await rowsOf(`[Route("api/matches")]
public class MatchesController : ControllerBase {
    [AcceptVerbs("PUT", "PATCH", Route = MatchPaths.Replay, Name = "ReplayMatch")]
    public IActionResult Replay() => Ok();
    [AcceptVerbs("POST", Name = "PlayMatch")]
    public IActionResult Play() => Ok();
}`)).toEqual([
      "PUT /api/matches <- /api/matches/${MatchPaths.Replay} #ReplayMatch",
      "PATCH /api/matches <- /api/matches/${MatchPaths.Replay} #ReplayMatch",
      "POST /api/matches #PlayMatch",
    ]);
  });
});
