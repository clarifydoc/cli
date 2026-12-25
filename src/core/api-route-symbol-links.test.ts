import { describe, it, expect } from "vitest";
import { handlerKeyByName, routeHandlerKey, ranInstead, moveInheritedCallsToSubclasses, joinInheritedAndHttpLinks, synthesizeApiRouteSymbolLinks, synthesizeQueueSymbolLinks } from "./api-route-symbol-links.js";
import type { ApiRouteLink, FileAnalysis, SymbolDataAccess, SymbolLink } from "../types/analysis.js";

/**
 * Cross-tier trace edges. Without these, the Call Traces graph stops at the
 * HTTP boundary: a click handler's trace dead-ends at fetch() and the route
 * handler's trace starts fresh — the two halves never meet.
 */

function fa(filePath: string, over: Partial<FileAnalysis> = {}): FileAnalysis {
  return {
    filePath,
    functions: [],
    classes: [],
    imports: [],
    exports: [],
    dataSources: [],
    ...over,
  } as unknown as FileAnalysis;
}

function fn(name: string, line: number, endLine: number) {
  return { name, params: [], returnType: null, isAsync: false, isExported: false, decorators: [], calls: [], line, endLine };
}

const link = (over: Partial<ApiRouteLink> = {}): ApiRouteLink => ({
  source: "web/src/api.ts",
  sourceLine: 12,
  method: "GET",
  url: "/api/cars",
  target: "server/Controllers/CarsController.cs",
  targetLine: 20,
  handler: "GetAll",
  routePath: "/api/cars",
  confidence: "EXTRACTED",
  ...over,
});

describe("synthesizeApiRouteSymbolLinks", () => {
  const frontend = fa("web/src/api.ts", { functions: [fn("loadCars", 10, 15)] });

  it("links the enclosing frontend function to the enclosing route method (annotation-routed)", () => {
    const backend = fa("server/Controllers/CarsController.cs", {
      classes: [{ name: "CarsController", methods: [fn("GetAll", 18, 25)] }] as any,
    });
    const [l] = synthesizeApiRouteSymbolLinks([link()], [frontend, backend]);
    expect(l).toMatchObject({
      sourceFile: "web/src/api.ts",
      sourceSymbol: "loadCars",
      targetFile: "server/Controllers/CarsController.cs",
      targetSymbol: "CarsController.GetAll",
      callName: "GET /api/cars",
      confidence: "EXTRACTED",
    });
  });

  it("falls back to the handler NAME in the route file when the route line is top-level (Express)", () => {
    const routes = fa("server/routes/cars.js", { functions: [fn("listCars", 30, 40)] });
    const [l] = synthesizeApiRouteSymbolLinks(
      [link({ target: "server/routes/cars.js", targetLine: 5, handler: "listCars" })],
      [frontend, routes],
    );
    expect(l?.targetSymbol).toBe("listCars");
  });

  it("resolves a handler defined in ANOTHER file when the name is globally unique", () => {
    const routes = fa("server/routes/cars.js"); // route def file, no functions
    const controller = fa("server/controllers/carController.js", { functions: [fn("listCars", 8, 20)] });
    const [l] = synthesizeApiRouteSymbolLinks(
      [link({ target: "server/routes/cars.js", targetLine: 5, handler: "listCars" })],
      [frontend, routes, controller],
    );
    expect(l?.targetFile).toBe("server/controllers/carController.js");
    expect(l?.targetSymbol).toBe("listCars");
  });

  it("goes to the route's own symbol where the linker found the route to run something else, or only guessed the name", () => {
    const routes = fa("server/routes/cars.js", { routes: [{ path: "/api/cars", httpMethod: "GET", kind: "api", handler: "listCars", calls: [], middleware: [], middlewareCalls: ["guard"], line: 5 }] as never });
    const controller = fa("server/controllers/carController.js", { functions: [fn("listCars", 8, 20)] });
    const others = [
      fa("server/garage.js", { functions: [fn("parkCar", 3, 6)] }),
      fa("server/guard.js", { functions: [fn("guard", 1, 3)] }),
      fa("server/controllers/bays.js", { functions: [fn("<setup>", 1, 9)] }),
    ];
    const target = (over: Partial<SymbolLink>[]) => {
      const own = over.map((o) => ({ sourceFile: "server/routes/cars.js", sourceSymbol: "route:GET /api/cars", sourceLine: 5, callName: "listCars", targetFile: "server/controllers/carController.js", targetSymbol: "listCars", targetLine: 8, confidence: "EXTRACTED", ...o }) as SymbolLink);
      const [l] = synthesizeApiRouteSymbolLinks([link({ target: "server/routes/cars.js", targetLine: 5, handler: "listCars" })], [frontend, routes, controller, ...others], own);
      return l?.targetSymbol;
    };
    expect(target([{ targetFile: "server/garage.js", targetSymbol: "parkCar" }])).toBe("route:GET /api/cars");
    // A value bearing another name (an alias of a barrel's export), or one the route's own file declares where the route is.
    expect(target([{ targetFile: "server/index.js", targetSymbol: "listBays" }])).toBe("route:GET /api/cars");
    expect(target([{ targetFile: "server/routes/cars.js", targetLine: 5 }])).toBe("route:GET /api/cars");
    expect(target([{ confidence: "AMBIGUOUS" }])).toBe("route:GET /api/cars");
    // The linker agrees, found nothing, named only the imported file, a value of the name (a barrel's
    // `export const listCars = cars.listCars`, one above the route) or the route's middleware: the name stands.
    expect(target([{ targetFile: "server/index.js", targetSymbol: "<component>" }])).toBe("listCars");
    expect(target([{ targetFile: "server/controllers/bays.js", targetSymbol: "<setup>" }])).toBe("listCars");
    expect(target([{ targetFile: "server/index.js", targetSymbol: "listCars" }])).toBe("listCars");
    expect(target([{ targetFile: "server/routes/cars.js", targetLine: 2 }])).toBe("listCars");
    expect(target([{}])).toBe("listCars");
    expect(target([])).toBe("listCars");
    expect(target([{ callName: "guard", targetFile: "server/guard.js", targetSymbol: "guard" }])).toBe("listCars");
    expect(target([{ targetFile: "server/garage.js", targetSymbol: "Car", relation: "reference" }])).toBe("listCars");
  });

  it("takes the linker's guess for a receiver's method, which no import names", () => {
    const guess = { sourceFile: "main.go", sourceSymbol: "route:POST /intake", sourceLine: 4, callName: "intake.Handle", targetFile: "garage/intake.go", targetSymbol: "Intake.Handle", targetLine: 7, confidence: "AMBIGUOUS" } as SymbolLink;
    const route = { filePath: "main.go", path: "/intake", httpMethod: "POST", kind: "api", handler: "intake.Handle", calls: [], middleware: [], line: 4 } as never;
    const instead = ranInstead([guess], [fa("garage/intake.go", { classes: [{ name: "Intake", methods: [fn("Handle", 7, 9)] }] as never })]);
    expect(instead(route, "garage/intake.go::Intake.Handle", true)).toBeNull();
    expect(instead(route, "pit/pit.go::Pit.Handle", true)).toEqual({ file: "main.go", symbol: "route:POST /intake", line: 4 });
  });

  it("follows a contract row's join to the spelling a code route registers on to what that route runs", () => {
    const contract = { filePath: "league.json", path: "/clubs", httpMethod: "GET", kind: "api", handler: "showClub", calls: [], middleware: [], line: 9 } as never;
    const row = { path: "/clubs", httpMethod: "GET", kind: "api", handler: "repo.ShowClub", calls: [], middleware: [], line: 12 };
    const join = { sourceFile: "league.json", sourceSymbol: "route:GET /clubs", sourceLine: 9, callName: "showClub", targetFile: "api.go", targetSymbol: "repo.ShowClub", targetLine: 12, confidence: "INFERRED", strategy: "spec-join" } as SymbolLink;
    const run = { sourceFile: "api.go", sourceSymbol: "route:GET /clubs", sourceLine: 12, callName: "repo.ShowClub", targetFile: "repo/club.go", targetSymbol: "ShowClub", targetLine: 3, confidence: "INFERRED" } as SymbolLink;
    const files = [fa("api.go", { routes: [row] as never }), fa("repo/club.go", { functions: [fn("ShowClub", 3, 8)] }), fa("web/client.js", { functions: [fn("showClub", 1, 3)] })];
    // The client's function shares the operation's name; the server's is what the code route runs.
    expect(ranInstead([join, run], files)(contract, "web/client.js::showClub")).toEqual({ file: "api.go", symbol: "route:GET /clubs", line: 12, confidence: "INFERRED" });
    expect(ranInstead([join, run], files)(contract, "repo/club.go::ShowClub")).toBeNull();
    // The code route leads nowhere: nothing says the name is wrong.
    expect(ranInstead([join], files)(contract, "web/client.js::showClub")).toBeNull();
  });

  it("does NOT guess when the handler name exists in several files", () => {
    const a = fa("server/a.js", { functions: [fn("handler", 1, 5)] });
    const b = fa("server/b.js", { functions: [fn("handler", 1, 5)] });
    const out = synthesizeApiRouteSymbolLinks(
      [link({ target: "server/routes.js", targetLine: 3, handler: "handler" })],
      [frontend, fa("server/routes.js"), a, b],
    );
    expect(out).toHaveLength(0);
  });

  it("targets the route's synthetic symbol when the handler is inline (Express)", () => {
    // `router.get("/profiles/:username", auth.optional, async (req, res) => …)`:
    // no span at the route line, and `handler` is the middleware's name. The
    // symbol linker's `route:GET /profiles/:username` is still there — without
    // it, no frontend call in such a repo crossed into the backend at all.
    const backend = fa("server/profile.controller.ts", {
      routes: [{ path: "/profiles/:username", httpMethod: "GET", kind: "api", handler: "auth.optional", calls: [], middleware: [], line: 14 }],
    } as any);
    const out = synthesizeApiRouteSymbolLinks(
      [link({ target: "server/profile.controller.ts", targetLine: 14, handler: "auth.optional", routePath: "/profiles/:username" })],
      [frontend, backend],
    );
    expect(out.map((l) => `${l.targetFile}::${l.targetSymbol}`)).toEqual(["server/profile.controller.ts::route:GET /profiles/:username"]);
  });

  it("targets the route's symbol, not the function that registers it", () => {
    // `func RegisterTaskRoutes(api huma.API) { Register(api, op, tasksRead) }`:
    // the route line sits inside the registrar, which never calls the handler;
    // the route's own symbol is what links to `tasksRead`.
    const backend = fa("pkg/routes/tasks.go", {
      functions: [fn("RegisterTaskRoutes", 10, 40), fn("tasksRead", 50, 70)],
      routes: [{ path: "/tasks/{task}", httpMethod: "GET", kind: "api", handler: "tasksRead", calls: [], middleware: [], line: 14 }],
    } as any);
    const out = synthesizeApiRouteSymbolLinks(
      [link({ target: "pkg/routes/tasks.go", targetLine: 14, handler: "tasksRead", routePath: "/tasks/{task}" })],
      [frontend, backend],
    );
    expect(out.map((l) => l.targetSymbol)).toEqual(["route:GET /tasks/{task}"]);
  });

  it("targets the route's symbol for a route with no handler registered inside a function, and the function a route is declared on", () => {
    // `r.GET("/ping", timeout.New(…))` in a `main` that migrates: the plugin read no handler, and `main` is no part
    // of the request. A route on a method's first line (a decorator with no handler named) is that method's.
    const backend = fa("cmd/main.go", {
      functions: [fn("main", 10, 60), fn("ping", 70, 75)],
      routes: [
        { path: "/ping", httpMethod: "GET", kind: "api", handler: null, calls: [], middleware: [], line: 30 },
        { path: "/health", httpMethod: "GET", kind: "api", handler: null, calls: [], middleware: [], line: 70 },
      ],
    } as any);
    const out = synthesizeApiRouteSymbolLinks(
      [
        link({ target: "cmd/main.go", targetLine: 30, handler: null, routePath: "/ping" }),
        link({ target: "cmd/main.go", targetLine: 70, handler: null, routePath: "/health" }),
      ],
      [frontend, backend],
    );
    expect(out.map((l) => l.targetSymbol)).toEqual(["route:GET /ping", "ping"]);
  });

  it("finds the route of a mixin action shared by two includers when the link spells the path with {holes}", () => {
    // `BadgeConcern#create` is the line of both includers' rows; the link's path is the normalized `{id}` spelling.
    const row = (path: string, handler: string) => ({ path, httpMethod: "POST", kind: "api", handler, calls: [{ name: "x" }], middleware: [], line: 2 });
    const backend = fa("app/controllers/concerns/badge_concern.rb", {
      classes: [{ name: "BadgeConcern", methods: [fn("create", 2, 5)] }] as any,
      routes: [row("/clubs/:club_id/badges", "ClubBadgesController#create"), row("/players/:player_id/badges", "PlayerBadgesController#create")],
    } as any);
    const out = synthesizeApiRouteSymbolLinks(
      [
        link({ target: backend.filePath, targetLine: 2, handler: "ClubBadgesController#create", routePath: "/clubs/{club_id}/badges", method: "POST" }),
        link({ target: backend.filePath, targetLine: 2, handler: "PlayerBadgesController#create", routePath: "/players/{player_id}/badges", method: "POST" }),
      ],
      [frontend, backend],
    );
    expect(out.map((l) => l.targetSymbol)).toEqual(["route:POST /clubs/:club_id/badges", "route:POST /players/:player_id/badges"]);
  });

  it("targets the route serving the call's method among routes sharing the line and the path", () => {
    // A framework-supplied CRUD set anchored on its class's line: one path, four methods.
    const backend = fa("league/views.py", {
      classes: [{ name: "ClubViewSet", line: 8, endLine: 20, methods: [] }],
      routes: ["GET", "PUT", "PATCH", "DELETE"].map((m) => ({ path: "/api/clubs/{pk}/", httpMethod: m, kind: "api", handler: `ClubViewSet.${m.toLowerCase()}`, calls: [], middleware: [], line: 8 })),
    } as any);
    const out = synthesizeApiRouteSymbolLinks(
      [link({ method: "PATCH", target: "league/views.py", targetLine: 8, handler: "ClubViewSet.partial_update", routePath: "/api/clubs/{pk}/" })],
      [frontend, backend],
    );
    expect(out.map((l) => l.targetSymbol)).toEqual(["route:PATCH /api/clubs/{pk}/"]);
  });

  it("starts a base-class request resolved for a subclass at that subclass's member, and moves inherited calls onto it", () => {
    // `this.requests.post(this.baseRoute)` in BaseCRUDAPI.createOne, fanned out
    // per subclass: each URL is its subclass's, so its edge starts there.
    const base = fa("web/api/base.ts", { classes: [{ name: "BaseCRUDAPI", methods: [fn("createOne", 5, 8)], line: 1 }] } as any);
    const trainings = fa("web/api/trainingplans.ts", { classes: [{ name: "TrainingPlanAPI", methods: [], line: 3 }] } as any);
    const plays = fa("web/api/playbooks.ts", { classes: [{ name: "PlaybookAPI", methods: [], line: 4 }] } as any);
    const alias = fa("web/api/plan-alias.ts", { classes: [{ name: "PlanAliasAPI", methods: [], line: 2 }] } as any);
    const backend = fa("srv/training.py", { classes: [{ name: "Training", methods: [fn("create", 10, 20)] }] } as any);
    const backend2 = fa("srv/plays.py", { classes: [{ name: "Plays", methods: [fn("create", 10, 20)] }] } as any);
    const http = synthesizeApiRouteSymbolLinks(
      [
        link({ source: "web/api/base.ts", sourceLine: 6, method: "POST", target: "srv/training.py", targetLine: 12, handler: "create", routePath: "/api/trainingplans", viaSubclasses: ["TrainingPlanAPI", "PlanAliasAPI"] }),
        link({ source: "web/api/base.ts", sourceLine: 6, method: "POST", target: "srv/plays.py", targetLine: 12, handler: "create", routePath: "/api/playbooks", viaSubclasses: ["PlaybookAPI"] }),
      ],
      [base, trainings, plays, alias, backend, backend2],
    );
    expect(http.map((l) => `${l.sourceFile}::${l.sourceSymbol} → ${l.targetFile}`)).toEqual([
      "web/api/trainingplans.ts::TrainingPlanAPI.createOne → srv/training.py",
      "web/api/plan-alias.ts::PlanAliasAPI.createOne → srv/training.py",
      "web/api/playbooks.ts::PlaybookAPI.createOne → srv/plays.py",
    ]);
    const click: SymbolLink = {
      sourceFile: "web/AddTraining.vue", sourceSymbol: "add", sourceLine: 9, callName: "api.trainingplans.createOne",
      targetFile: "web/api/base.ts", targetSymbol: "BaseCRUDAPI.createOne", targetLine: 5, viaType: "TrainingPlanAPI", viaTypeFile: "web/api/trainingplans.ts",
    };
    const other: SymbolLink = { ...click, sourceSymbol: "other", viaType: "UnlinkedAPI", viaTypeFile: "web/api/unlinked.ts" };
    moveInheritedCallsToSubclasses([click, other], http);
    expect(click).toEqual({ ...click, targetFile: "web/api/trainingplans.ts", targetSymbol: "TrainingPlanAPI.createOne", targetLine: 3 });
    expect("viaType" in click).toBe(false);
    expect([other.targetSymbol, "viaType" in other]).toEqual(["BaseCRUDAPI.createOne", false]);
  });

  it("starts no edge on the shared base method for a subclass it cannot pin while another subclass's edge starts on its own", () => {
    // Two test callbacks each declare `class GuestClubAPI extends ClubAPI`: the name is no one class, and the base
    // method is every subclass's, so the subclass that resolves carries the edge alone.
    const base = fa("web/api/base.ts", { classes: [{ name: "BaseCRUDAPI", methods: [fn("getAll", 5, 8)], line: 1 }] } as any);
    const clubs = fa("web/api/clubs.ts", { classes: [{ name: "ClubAPI", methods: [], line: 3 }] } as any);
    const guests = fa("web/api/clubs.test.ts", {
      functions: [fn("<callback>", 3, 8), fn("<callback>", 11, 16)],
      classes: [{ name: "GuestClubAPI", methods: [], line: 4, endLine: 6 }, { name: "GuestClubAPI", methods: [], line: 12, endLine: 14 }],
    } as any);
    const lone = fa("web/api/referees.ts", { classes: [{ name: "RefereeAPI", methods: [], line: 2 }] } as any);
    const lone2 = fa("web/api/referees-v2.ts", { classes: [{ name: "RefereeAPI", methods: [], line: 2 }] } as any);
    const backend = fa("srv/clubs.py", { classes: [{ name: "Clubs", methods: [fn("list", 10, 20)] }] } as any);
    const backend2 = fa("srv/referees.py", { classes: [{ name: "Referees", methods: [fn("list", 10, 20)] }] } as any);
    const http = synthesizeApiRouteSymbolLinks(
      [
        link({ source: "web/api/base.ts", sourceLine: 6, target: "srv/clubs.py", targetLine: 12, handler: "list", routePath: "/api/clubs", viaSubclasses: ["ClubAPI", "GuestClubAPI"] }),
        link({ source: "web/api/base.ts", sourceLine: 6, target: "srv/referees.py", targetLine: 12, handler: "list", routePath: "/api/referees", viaSubclasses: ["RefereeAPI"] }),
      ],
      [base, clubs, guests, lone, lone2, backend, backend2],
    );
    // A request no subclass of it pins at all still starts where it is written.
    expect(http.map((l) => `${l.sourceFile}::${l.sourceSymbol} → ${l.targetFile}`)).toEqual([
      "web/api/clubs.ts::ClubAPI.getAll → srv/clubs.py",
      "web/api/base.ts::BaseCRUDAPI.getAll → srv/referees.py",
    ]);
  });

  it("starts the edge on the shared base method for a subclass two files declare at top level, beside one pinned", () => {
    // `class StadiumAPI extends ClubAPI` in two production files: callers of its inherited members link the base
    // method, so the edge starts there as well as on the subclass that pins.
    const base = fa("web/api/base.ts", { classes: [{ name: "BaseCRUDAPI", methods: [fn("getAll", 5, 8)], line: 1, endLine: 10 }] } as any);
    const clubs = fa("web/api/clubs.ts", { classes: [{ name: "ClubAPI", methods: [], line: 3, endLine: 5 }] } as any);
    const home = fa("web/api/stadium.ts", { classes: [{ name: "StadiumAPI", methods: [], line: 2, endLine: 4 }] } as any);
    const away = fa("web/portal/stadium.ts", { classes: [{ name: "StadiumAPI", methods: [], line: 2, endLine: 4 }] } as any);
    const backend = fa("srv/clubs.py", { classes: [{ name: "Clubs", methods: [fn("list", 10, 20)] }] } as any);
    const http = synthesizeApiRouteSymbolLinks(
      [link({ source: "web/api/base.ts", sourceLine: 6, target: "srv/clubs.py", targetLine: 12, handler: "list", routePath: "/api/clubs", viaSubclasses: ["ClubAPI", "StadiumAPI"] })],
      [base, clubs, home, away, backend],
    );
    expect(http.map((l) => `${l.sourceFile}::${l.sourceSymbol} → ${l.targetFile}`)).toEqual([
      "web/api/clubs.ts::ClubAPI.getAll → srv/clubs.py",
      "web/api/base.ts::BaseCRUDAPI.getAll → srv/clubs.py",
    ]);
  });

  it("lists a call once when two subclasses reached its inherited method and neither has a request of its own", () => {
    const base = {
      sourceFile: "web/Club.vue", sourceSymbol: "load", sourceLine: 9, callName: "api.getAll",
      targetFile: "web/api/base.ts", targetSymbol: "BaseCRUDAPI.getAll", targetLine: 5, confidence: "INFERRED" as const, strategy: "injection" as const,
    };
    const links: SymbolLink[] = [
      { ...base, viaType: "ClubAPI", viaTypeFile: "web/api/clubs.ts" },
      { ...base, viaType: "GuestClubApi", viaTypeFile: "web/api/guest.ts" },
      { ...base, sourceSymbol: "other", viaType: "ClubAPI", viaTypeFile: "web/api/clubs.ts" },
    ];
    const joined = joinInheritedAndHttpLinks(links, [], []);
    expect(joined.map((l) => `${l.sourceSymbol} → ${l.targetSymbol}`)).toEqual(["load → BaseCRUDAPI.getAll", "other → BaseCRUDAPI.getAll"]);
    expect(joined.some((l) => "viaType" in l)).toBe(false);
  });

  it("keeps two calls of one caller on two lines that reach one inherited method through two subclasses", () => {
    const base = {
      sourceFile: "src/Kickoff.java", sourceSymbol: "Kickoff.makeNode", callName: "setType",
      targetFile: "src/Node.java", targetSymbol: "Node.setType", targetLine: 40, confidence: "INFERRED" as const, strategy: "injection" as const,
    };
    const links: SymbolLink[] = [
      { ...base, sourceLine: 969, viaType: "MatchNode", viaTypeFile: "src/MatchNode.java" },
      { ...base, sourceLine: 975, viaType: "RefereeNode", viaTypeFile: "src/RefereeNode.java" },
      { ...base, sourceLine: 975, viaType: "RefereeNode", viaTypeFile: "src/RefereeNode.java" },
    ];
    const joined = joinInheritedAndHttpLinks(links, [], []);
    expect(joined.map((l) => l.sourceLine)).toEqual([969, 975]);
  });

  it("lists a call once when an HTTP link exists but matches no subclass, and keeps the retargeted one apart", () => {
    const base = {
      sourceFile: "web/Club.vue", sourceSymbol: "load", sourceLine: 9, callName: "api.getAll",
      targetFile: "web/api/base.ts", targetSymbol: "BaseCRUDAPI.getAll", targetLine: 5, confidence: "INFERRED" as const, strategy: "injection" as const,
    };
    const mk = (): SymbolLink[] => [
      { ...base, viaType: "ClubAPI", viaTypeFile: "web/api/clubs.ts" },
      { ...base, viaType: "GuestClubApi", viaTypeFile: "web/api/guest.ts" },
      { ...base, viaType: "RefereeAPI", viaTypeFile: "web/api/referees.ts" },
    ];
    const http = (file: string, symbol: string): SymbolLink => ({
      sourceFile: file, sourceSymbol: symbol, sourceLine: 3, callName: "POST /api/x",
      targetFile: "srv/x.py", targetSymbol: "X.create", targetLine: 4, confidence: "INFERRED", strategy: "injection",
    } as SymbolLink);
    // The HTTP link's member is on no subclass of the call: only `viaType` goes, one row stays.
    const unmatched = joinInheritedAndHttpLinks(mk(), [http("web/api/other.ts", "OtherAPI.getAll")], []);
    expect(unmatched.filter((l) => l.sourceSymbol === "load").map((l) => l.targetSymbol)).toEqual(["BaseCRUDAPI.getAll"]);
    // One subclass has its own request: that link moves there, the other two collapse to one base row.
    const moved = joinInheritedAndHttpLinks(mk(), [http("web/api/clubs.ts", "ClubAPI.getAll")], []);
    expect(moved.filter((l) => l.sourceSymbol === "load").map((l) => l.targetSymbol)).toEqual(["ClubAPI.getAll", "BaseCRUDAPI.getAll"]);
    expect(moved.some((l) => "viaType" in l)).toBe(false);
  });

  it("skips AMBIGUOUS links and top-level (unanchored) calls", () => {
    const backend = fa("server/Controllers/CarsController.cs", {
      classes: [{ name: "CarsController", methods: [fn("GetAll", 18, 25)] }] as any,
    });
    expect(synthesizeApiRouteSymbolLinks([link({ confidence: "AMBIGUOUS" })], [frontend, backend])).toHaveLength(0);
    expect(synthesizeApiRouteSymbolLinks([link({ sourceLine: 500 })], [frontend, backend])).toHaveLength(0);
  });
});

describe("synthesizeQueueSymbolLinks", () => {
  const row = (over: Partial<SymbolDataAccess>): SymbolDataAccess => ({
    file: "f.cs",
    symbol: "S.m",
    symbolLine: 1,
    entity: "car.sold",
    entityMatched: false,
    datastore: "shop-events",
    sites: [{ name: "x", line: 3 }],
    ...over,
  });

  it("links a publish to every consume naming the same destination", () => {
    const out = synthesizeQueueSymbolLinks([
      row({ file: "Pub.cs", symbol: "Pub.Send", access: "queue-publish", datastore: "car-sold" }),
      row({ file: "Con.cs", symbol: "Con.Start", access: "queue-consume", datastore: "car-sold" }),
      row({ file: "worker.js", symbol: "main", access: "queue-consume", datastore: "car-sold" }),
    ]);
    expect(out.map((l) => `${l.sourceSymbol}->${l.targetSymbol}`)).toEqual(["Pub.Send->Con.Start", "Pub.Send->main"]);
    expect(out[0]!.callName).toBe("MQ car-sold");
  });

  it("keeps the place of each further publish on the one link", () => {
    const [out] = synthesizeQueueSymbolLinks([
      row({ file: "Pub.cs", symbol: "Pub.Send", access: "queue-publish", datastore: "a", sites: [{ name: "x", line: 3 }, { name: "x", line: 9 }] }),
      row({ file: "Con.cs", symbol: "Con.Start", access: "queue-consume", datastore: "a" }),
    ]);
    expect(out).toMatchObject({ sourceLine: 3, alsoAt: [{ line: 9, confidence: "INFERRED" }] });
  });

  it("creates no edge across DIFFERENT destinations or for plain DB rows", () => {
    const out = synthesizeQueueSymbolLinks([
      row({ file: "Pub.cs", symbol: "Pub.Send", access: "queue-publish", datastore: "a" }),
      row({ file: "Con.cs", symbol: "Con.Start", access: "queue-consume", datastore: "b" }),
      row({ file: "Db.cs", symbol: "Db.Save" }), // database access, no `access`
    ]);
    expect(out).toHaveLength(0);
  });
});

describe("routeHandlerKey / handlerKeyByName — a route registered inside another function", () => {
  const spans = [
    { symbol: "main", line: 1, endLine: 20 },
    { symbol: "Handler.List", line: 30, endLine: 40 },
  ];
  const lookup = (leaf: string) => (leaf === "List" ? "clubs/handler.go::Handler.List" : leaf === "Open" ? "garage/open.go::Open" : null);
  const route = { filePath: "main.go", line: 10, handler: "h.List" };

  it("roots at the handler's own name", () => {
    expect(routeHandlerKey(route, spans, lookup, undefined)).toBe("clubs/handler.go::Handler.List");
  });

  it("a handler naming a receiver is no free function of that leaf; a bare name may be", () => {
    expect(handlerKeyByName("main.go", spans, "h.Open", lookup)).toBeNull();
    expect(handlerKeyByName("main.go", spans, "Open", lookup)).toBe("garage/open.go::Open");
    // Several matches in the file are a refusal, not a project-wide guess.
    const twice = [...spans, { symbol: "Other.List", line: 50, endLine: 60 }];
    expect(handlerKeyByName("main.go", twice, "List", lookup)).toBeNull();
    expect(handlerKeyByName("main.go", spans, "main", lookup)).toBe("main.go::main");
  });
});
