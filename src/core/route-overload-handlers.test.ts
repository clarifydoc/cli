import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { methodAtRoute } from "./route-handler-scope.js";
import { scanFiles, type Scan } from "./scan-testkit.js";
import type { FileAnalysis } from "../types/analysis.js";

/**
 * A route runs the method it is written on: of an overloaded action neither the first of the name nor all of them, of two
 * controllers in one file the one around the route. Its tables, inputs, redirect, view and the screens calling it follow.
 * (real-repo FP)
 */
const J = "src/main/java/com/example/league";
const FILES: Record<string, string> = {
  "server/League.csproj": `<Project Sdk="Microsoft.NET.Sdk.Web"><ItemGroup><PackageReference Include="Microsoft.EntityFrameworkCore" Version="8.0.0" /></ItemGroup></Project>\n`,
  "server/LeagueContext.cs": `using Microsoft.EntityFrameworkCore;
public class Club { public int Id { get; set; } }
public class Player { public int Id { get; set; } }
public class Referee { public int Id { get; set; } }
public class LeagueContext : DbContext {
  public DbSet<Club> Clubs { get; set; }
  public DbSet<Player> Players { get; set; }
  public DbSet<Referee> Referees { get; set; }
}
`,
  "server/Controllers/MatchController.cs": `using Microsoft.AspNetCore.Mvc;
[ApiController]
[Route("api/matches")]
public class MatchController : ControllerBase
{
    private readonly LeagueContext _db;
    public MatchController(LeagueContext db) { _db = db; }

    [HttpPost("one")]
    public IActionResult Publish(int id)
    {
        _db.Clubs.Add(new Club());
        return RedirectToAction("Fixtures");
    }

    [HttpPost("sheet")]
    [Produces("application/json")]
    public IActionResult Publish(IFormFile sheet)
    {
        _db.Players.Add(new Player());
        return RedirectToAction("Standings");
    }

    // called by code only
    private void Publish(string name) { _db.Referees.Add(new Referee()); }

    [HttpGet("fixtures")]
    public IActionResult Fixtures() => Ok();

    [HttpGet("standings")]
    public IActionResult Standings() => Ok();

    [HttpGet("first")] public IActionResult Peek() { return Ok(_db.Clubs.Find(1)); } [HttpGet("second")] public IActionResult Peek(int id) { return Ok(_db.Players.Find(id)); }
}
`,
  "server/Controllers/KickoffController.cs": `using Microsoft.AspNetCore.Mvc;
public partial class KickoffController : ControllerBase
{
    private readonly LeagueContext _db;
    [HttpGet("kickoffs/one")]
    public IActionResult Show(int id) { return Ok(_db.Players.Find(id)); }
}
public partial class KickoffController
{
    [HttpGet("kickoffs/all")]
    public IActionResult Show() { return Ok(_db.Clubs.Find(1)); }
    [HttpPost("kickoffs/move")]
    public IActionResult Move() { return RedirectToAction("Early"); }
    [HttpPost("kickoffs/move/{id}")]
    public IActionResult Move(int id) { return RedirectToAction("Late"); }
    [HttpGet("kickoffs/early")]
    public IActionResult Early() { return Ok(); }
    [HttpGet("kickoffs/late")]
    public IActionResult Late() { return Ok(); }
    [HttpPost("kickoffs/whistle")]
    public IActionResult Whistle(int id) { return this?.Whistle(id, "long"); }
    private IActionResult Whistle(int id, string tone) { _db.Referees.Add(new Referee()); return Ok(); }
}
`,
  "phoenix/mix.exs": `defmodule League.MixProject do
  use Mix.Project
  def project, do: [app: :league, version: "0.1.0", deps: deps()]
  defp deps, do: [{:phoenix, "~> 1.7"}]
end
`,
  "phoenix/lib/league_web/router.ex": `defmodule LeagueWeb.Router do
  use LeagueWeb, :router
  scope "/", LeagueWeb do
    get "/transfer", TransferController, :form
    get "/transfer/done", TransferController, :done
  end
end
`,
  "phoenix/lib/league_web/controllers/transfer_controller.ex": `defmodule LeagueWeb.TransferController do
  use LeagueWeb, :controller

  def form(conn, %{"club" => club}) do
    render(conn, "form.html", club: club)
  end

  def form(conn, _params) do
    send_resp(conn, 400, "")
  end

  def done(conn, _params) do
    render(conn, "done.html")
  end
end
`,
  "phoenix/lib/league_web/templates/transfer/form.html.heex": `<a href="/transfer/done">Done</a>\n`,
  "phoenix/lib/league_web/templates/transfer/done.html.heex": `<a href="/transfer">Back</a>\n`,
  "web/package.json": `{"name":"web","dependencies":{"react":"18.0.0"}}`,
  "web/src/SheetPage.tsx": `export function SheetPage() {
  const send = () => fetch("/api/matches/sheet", { method: "POST" });
  return <button onClick={send}>Send</button>;
}
`,
  "nest/package.json": `{"name":"nest","dependencies":{"@nestjs/common":"10.0.0"}}`,
  "nest/src/controllers.ts": `import { Controller, Get } from "@nestjs/common";

@Controller("clubs")
export class ClubController {
  @Get()
  async list() { return []; }
}

@Controller("garages")
export class GarageController {
  @Get()
  async list() { return []; }
}
`,
  "nest/src/client.ts": `export async function openGarages() { return fetch("/garages"); }
export async function openClubs() { return fetch("/clubs"); }
`,
  "pages/pom.xml": `<project><modelVersion>4.0.0</modelVersion><groupId>com.example</groupId><artifactId>league</artifactId><version>1</version><dependencies><dependency><groupId>org.springframework.boot</groupId><artifactId>spring-boot-starter-thymeleaf</artifactId></dependency></dependencies></project>\n`,
  [`pages/${J}/GarageController.java`]: `package com.example.league;
import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.*;
@Controller
public class GarageController {
    @GetMapping("/bays")
    public String show() {
        return "bay/all";
    }
    @GetMapping("/bays/{id}")
    public String show(@PathVariable Long id) {
        return "bay/one";
    }
    @GetMapping("/lifts")
    public String lift() {
        return overview();
    }
    @GetMapping("/lifts/{id}")
    public String lift(@PathVariable Long id) {
        return detail();
    }
    @GetMapping("/tools")
    public String tool() {
        return toolPage();
    }
    @GetMapping("/tools/{id}")
    public String tool(@PathVariable Long id) {
        return toolPage();
    }
    private String overview() { return "lift/all"; }
    private String detail() { return "lift/one"; }
    private String toolPage() { return "tool/all"; }
}
`,
  "pages/src/main/resources/templates/bay/all.html": `<html xmlns:th="http://www.thymeleaf.org"><body><h1>Bays</h1><form th:action="@{/bays}" method="post"><button>Add</button></form></body></html>\n`,
  "pages/src/main/resources/templates/lift/all.html": `<html xmlns:th="http://www.thymeleaf.org"><body><h1>Lift</h1><form th:action="@{/lifts/up}" method="post"><button>Move</button></form></body></html>\n`,
  "pages/src/main/resources/templates/lift/one.html": `<html xmlns:th="http://www.thymeleaf.org"><body><h1>Lift</h1><form th:action="@{/lifts/down}" method="post"><button>Move</button></form></body></html>\n`,
  "pages/src/main/resources/templates/tool/all.html": `<html xmlns:th="http://www.thymeleaf.org"><body><h1>Tools</h1><form th:action="@{/tools/lend}" method="post"><button>Lend</button></form></body></html>\n`,
  "pages/src/main/resources/templates/bay/one.html": `<html xmlns:th="http://www.thymeleaf.org"><body><h1>Bay</h1><form th:action="@{/bays/close}" method="post"><button>Close</button></form></body></html>\n`,
};

describe("a route on an overloaded or namesake method", () => {
  let scan: Scan;
  beforeAll(async () => { scan = await scanFiles(FILES); }, 120_000);
  afterAll(() => scan.done());

  const route = (path: string) => scan.summary.routeMap!.find((r) => r.kind === "api" && r.path === path)!;
  const targets = (symbol: string): string[] => scan.summary.symbolLinks!.filter((l) => l.sourceSymbol === symbol).map((l) => l.targetSymbol);
  const tables = (entry: string): string[] => scan.summary.dataFlows!.filter((d) => d.entryLabel === entry).map((d) => d.resource).sort();

  it("links the overload it is written on", () => {
    expect(targets("route:POST /api/matches/one")).toEqual(["MatchController.Publish(int)"]);
    expect(targets("route:POST /api/matches/sheet")).toEqual(["MatchController.Publish(IFormFile)"]);
    expect(route("/api/matches/sheet").handler).toBe("MatchController.Publish(IFormFile)");
  });

  it("reaches that overload's tables alone", () => {
    expect(tables("POST /api/matches/one")).toEqual(["Club"]);
    expect(tables("POST /api/matches/sheet")).toEqual(["Player"]);
  });

  it("tells the overloads of a class's two parts apart", () => {
    expect(tables("GET /kickoffs/one")).toEqual(["Player"]);
    expect(tables("GET /kickoffs/all")).toEqual(["Club"]);
  });

  it("takes the redirect of an overload in the class's second part", () => {
    expect(route("/kickoffs/move").redirectsTo).toEqual(["/kickoffs/early"]);
    expect(route("/kickoffs/move/{id}").redirectsTo).toEqual(["/kickoffs/late"]);
  });

  it("reaches the sibling that overload calls on itself", () => {
    expect(tables("POST /kickoffs/whistle")).toEqual(["Referee"]);
  });

  it("takes that overload's inputs and redirect", () => {
    expect(route("/api/matches/sheet").params!.map((p) => p.name)).toEqual(["sheet"]);
    expect(route("/api/matches/one").redirectsTo).toEqual(["/api/matches/fixtures"]);
    expect(route("/api/matches/sheet").redirectsTo).toEqual(["/api/matches/standings"]);
  });

  it("hands a screen calling the route that overload's tables", () => {
    expect(scan.summary.dataFlows!.filter((d) => d.entryFile === "web/src/SheetPage.tsx" && d.effect === "db-write").map((d) => d.resource)).toEqual(["Player"]);
  });

  it("keeps every overload where one line holds several", () => {
    expect(tables("GET /api/matches/first")).toEqual(["Club", "Player"]);
    expect(tables("GET /api/matches/second")).toEqual(["Club", "Player"]);
  });

  it("leads a request to the controller around the route, not the file's first method of the name", () => {
    expect(targets("openGarages")).toEqual(["GarageController.list"]);
    expect(targets("openClubs")).toEqual(["ClubController.list"]);
  });

  const pageOf = (path: string) => scan.summary.screens!.filter((s) => s.renderedBy?.some((r) => r.path === path)).map((s) => s.filePath.split("/").slice(-2).join("/"));

  it("reads the first clause where the route names none of an action's clauses", () => {
    expect(pageOf("/transfer")).toEqual(["transfer/form.html.heex"]);
    expect(pageOf("/transfer/done")).toEqual(["transfer/done.html.heex"]);
  });

  it("serves the view that overload renders", () => {
    expect(pageOf("/bays")).toEqual(["bay/all.html"]);
    expect(pageOf("/bays/{id}")).toEqual(["bay/one.html"]);
    // Through what that overload calls.
    expect(pageOf("/lifts")).toEqual(["lift/all.html"]);
    expect(pageOf("/lifts/{id}")).toEqual(["lift/one.html"]);
    // Through one helper both overloads call.
    expect(pageOf("/tools")).toEqual(["tool/all.html"]);
    expect(pageOf("/tools/{id}")).toEqual(["tool/all.html"]);
  });
});

describe("methodAtRoute", () => {
  const method = (name: string, line: number, endLine: number, decorators: string[] = []) => ({ name, line, endLine, decorators, params: [], calls: [], returnType: null, isAsync: false, isExported: true });
  const at = (methods: ReturnType<typeof method>[], line: number) => {
    const file = { classes: [{ name: "Garage", line: 1, endLine: 40, methods }], functions: [] } as unknown as FileAnalysis;
    const hit = methodAtRoute(file, "list", line);
    return hit && [hit.fn.line, hit.declared];
  };
  const overloads = [method("list", 10, 12, ["Get"]), method("open", 15, 18, ["Get"]), method("list", 21, 24, ["Get"])];

  it("takes the method holding the line, else the decorated one below it", () => {
    expect(at(overloads, 22)).toEqual([21, true]);
    expect(at(overloads, 20)).toEqual([21, true]);
    expect(at(overloads, 9)).toEqual([10, true]);
  });

  it("claims none where another method comes first, holds the line or the route is the class's", () => {
    expect(at(overloads, 14)).toEqual([10, false]);
    expect(at(overloads, 16)).toEqual([10, false]);
    expect(at(overloads, 1)).toEqual([10, false]);
    expect(at(overloads, 30)).toEqual([10, false]);
  });

  it("claims none a method of the handler's name registers in its body", () => {
    expect(at([method("list", 10, 14), method("list", 20, 24)], 21)).toEqual([10, false]);
    expect(at([method("list", 10, 14), method("list", 20, 24)], 20)).toEqual([20, true]);
  });

  it("claims none a method written on one line registers there", () => {
    const passes = { ...method("list", 10, 10), calls: [{ name: "list", kind: "internal", target: null, line: 10, passed: "argument" }] };
    const runs = { ...method("list", 10, 10), calls: [{ name: "open", kind: "internal", target: null, line: 10 }] };
    expect(at([passes as never], 10)).toEqual([10, false]);
    expect(at([runs as never], 10)).toEqual([10, true]);
  });

  it("claims none below a route list the class states above undecorated methods", () => {
    expect(at([method("list", 10, 12), method("list", 14, 16)], 9)).toEqual([10, false]);
  });

  it("answers null outside every class declaring the name", () => {
    expect(at([method("open", 10, 12)], 11)).toBeNull();
    expect(at(overloads, 60)).toBeNull();
  });
});
