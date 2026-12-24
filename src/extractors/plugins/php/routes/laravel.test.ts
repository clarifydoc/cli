import { describe, it, expect } from "vitest";
import "../../../registry.js"; // side effect: registers tree-sitter grammars
import { parseSource } from "../../../../parsers/parser-manager.js";
import { phpRouteExtractor } from "./index.js";
import type { RouteInfo } from "../../../../types/analysis.js";

/**
 * Laravel declares routes as `Route::` facade calls in routes/web.php /
 * routes/api.php. Before this extractor a Laravel backend produced zero api
 * routes, so no frontend api-call could ever join to it.
 */
async function routesOf(source: string, filePath = "routes/web.php"): Promise<RouteInfo[]> {
  const tree = await parseSource(source, "php" as any, filePath);
  return phpRouteExtractor.extractRoutes(tree, source, filePath);
}

describe("Laravel routes registered in a loop over a literal array (real-repo FP shape)", () => {
  it("registers one route per entry, the key in the path and the value as the controller", async () => {
    const routes = await routesOf(`<?php
use App\\Http\\Controllers\\League\\PingController;
use App\\Http\\Controllers\\League\\GetClubController;

$endpoints = [
    'ping' => PingController::class,
    'getClub' => GetClubController::class,
];

Route::prefix('league')->group(static function () use ($endpoints): void {
    foreach ($endpoints as $endpoint => $controller) {
        Route::match(['get', 'post'], "{$endpoint}{format?}", $controller);
    }
    foreach (['a', 'b'] as $unused) {
        Route::get('/health', fn () => 'ok');
    }
});
`);
    expect(routes.map((r) => `${r.httpMethod} ${r.path} ${r.handler}`)).toEqual([
      "GET /league/ping{format?} PingController#__invoke",
      "POST /league/ping{format?} PingController#__invoke",
      "GET /league/getClub{format?} GetClubController#__invoke",
      "POST /league/getClub{format?} GetClubController#__invoke",
      "GET /league/health null",
    ]);
  });
});

describe("Laravel Route:: facade routing", () => {
  it("extracts verb routes with tuple, string, and closure handlers", async () => {
    const SRC = `<?php
use App\\Http\\Controllers\\PlayerController;

Route::get('/players/{id}', [PlayerController::class, 'show']);
Route::post('/players', 'PlayerController@store');
Route::delete('/players/{id}', [App\\Http\\Controllers\\PlayerController::class, 'destroy']);
Route::put('/players/{id}', function ($id) {
    return $this->playerService->update($id);
});
`;
    const routes = await routesOf(SRC);
    expect(routes).toHaveLength(4);

    const get = routes.find((r) => r.httpMethod === "GET")!;
    expect(get.path).toBe("/players/{id}");
    expect(get.handler).toBe("PlayerController#show");

    const post = routes.find((r) => r.httpMethod === "POST")!;
    expect(post.handler).toBe("PlayerController#store");

    // Namespaced ::class constant reduces to the bare class name.
    const del = routes.find((r) => r.httpMethod === "DELETE")!;
    expect(del.handler).toBe("PlayerController#destroy");

    // Closure handler: no name, but the body's calls survive for the trace.
    const put = routes.find((r) => r.httpMethod === "PUT")!;
    expect(put.handler).toBeNull();
    expect(put.calls.some((c) => /update/.test(c.name ?? ""))).toBe(true);

    for (const r of routes) expect(r.kind).toBe("api");
  });

  it("expands Route::resource into the 7 CRUD actions, apiResource into 5, update on PUT and PATCH", async () => {
    const SRC = `<?php
Route::resource('photos', PhotoController::class);
Route::apiResource('tags', TagController::class);
`;
    const routes = await routesOf(SRC);
    const photos = routes.filter((r) => r.path.startsWith("/photos"));
    expect(photos.map((r) => `${r.httpMethod} ${r.path}`)).toEqual([
      "GET /photos", "GET /photos/create", "POST /photos", "GET /photos/{photo}",
      "GET /photos/{photo}/edit", "PUT /photos/{photo}", "PATCH /photos/{photo}", "DELETE /photos/{photo}",
    ]);
    expect(photos.find((r) => r.path === "/photos/{photo}" && r.httpMethod === "GET")!.handler)
      .toBe("PhotoController#show");

    const tags = routes.filter((r) => r.path.startsWith("/tags"));
    expect(tags).toHaveLength(6); // no create/edit form endpoints
    expect(tags.some((r) => r.path.includes("/create") || r.path.includes("/edit"))).toBe(false);
  });

  it("serves a nested resource under its parent's member, and honours only / except", async () => {
    const SRC = `<?php
Route::apiResource('clubs.players', ClubPlayerController::class)->only(['index', 'store']);
Route::apiResource('match-reports', MatchReportController::class)->except('show');
Route::resource('categories', CategoryController::class)->only('index');
`;
    const routes = await routesOf(SRC);
    expect(routes.map((r) => `${r.httpMethod} ${r.path} ${r.handler}`)).toEqual([
      "GET /clubs/{club}/players ClubPlayerController#index",
      "POST /clubs/{club}/players ClubPlayerController#store",
      "GET /match-reports MatchReportController#index",
      "POST /match-reports MatchReportController#store",
      "PUT /match-reports/{match_report} MatchReportController#update",
      "PATCH /match-reports/{match_report} MatchReportController#update",
      "DELETE /match-reports/{match_report} MatchReportController#destroy",
      "GET /categories CategoryController#index",
    ]);
  });

  it("reads an empty path as the group's own prefix", async () => {
    const SRC = `<?php
Route::group(['prefix' => 'v1/clubs'], function () {
    Route::get('', ['uses' => 'ShowController@index', 'as' => 'index']);
    Route::post('', ['uses' => 'StoreController@store', 'as' => 'store']);
    Route::get('{club}', ['uses' => 'ShowController@show', 'as' => 'show']);
});
Route::get('', ['uses' => 'HomeController@index']);
`;
    const routes = await routesOf(SRC, "routes/api.php");
    expect(routes.map((r) => `${r.httpMethod} ${r.path}`)).toEqual([
      "GET /api/v1/clubs", "POST /api/v1/clubs", "GET /api/v1/clubs/{club}", "GET /api",
    ]);
  });

  it("composes group prefixes: array options, fluent ->prefix, and nesting", async () => {
    const SRC = `<?php
Route::group(['prefix' => 'admin'], function () {
    Route::get('/dashboard', [AdminController::class, 'index']);
});
Route::prefix('api')->group(function () {
    Route::middleware('auth')->get('/me', [MeController::class, 'show']);
    Route::prefix('v1')->group(function () {
        Route::get('/cars', [CarController::class, 'index']);
    });
});
`;
    const routes = await routesOf(SRC);
    const paths = routes.map((r) => r.path);
    expect(paths).toContain("/admin/dashboard");
    expect(paths).toContain("/api/me"); // fluent verb behind a fluent group
    expect(paths).toContain("/api/v1/cars"); // nested groups compose
  });

  it("handles Route::match (per-verb), Route::any (wildcard), Route::view (GET)", async () => {
    const SRC = `<?php
Route::match(['get', 'post'], '/multi', [MultiController::class, 'handle']);
Route::any('/anything', [CatchController::class, 'all']);
Route::view('/welcome', 'welcome');
`;
    const routes = await routesOf(SRC);
    const multi = routes.filter((r) => r.path === "/multi");
    expect(multi.map((r) => r.httpMethod).sort()).toEqual(["GET", "POST"]);

    expect(routes.find((r) => r.path === "/anything")!.httpMethod).toBeNull();

    const view = routes.find((r) => r.path === "/welcome")!;
    expect(view.httpMethod).toBe("GET");
    expect(view.handler).toBe("welcome");
  });

  it("mounts routes/api.php under /api (RouteServiceProvider convention)", async () => {
    const SRC = `<?php
Route::get('/parts', [PartController::class, 'index']);
Route::apiResource('cars', CarController::class);
`;
    const api = await routesOf(SRC, "routes/api.php");
    expect(api.map((r) => r.path)).toContain("/api/parts");
    expect(api.map((r) => r.path)).toContain("/api/cars/{car}");

    // web.php keeps its paths bare.
    const web = await routesOf(SRC, "routes/web.php");
    expect(web.map((r) => r.path)).toContain("/parts");
  });

  it("does NOT let CodeIgniter convention routing claim Laravel controllers", async () => {
    const SRC = `<?php
namespace App\\Http\\Controllers;

class PartController extends Controller {
  public function index() { return Part::all(); }
}`;
    const routes = await routesOf(SRC, "app/Http/Controllers/PartController.php");
    expect(routes).toEqual([]); // no phantom /partcontroller/... routes
  });

  it("ignores non-route facade calls and non-Route static calls", async () => {
    const SRC = `<?php
Route::middleware('auth')->group(function () {
    Route::get('/inside', [C::class, 'a']);
});
Cache::get('key');
SomeModel::get();
`;
    const routes = await routesOf(SRC);
    expect(routes.map((r) => r.path)).toEqual(["/inside"]); // middleware-only group adds no prefix
  });
});

/**
 * The attribute layer: middleware from every place Laravel declares it,
 * reduced to `auth`, and a closure handler's params. Controller handlers
 * get their params from the project-level join (`core/request-schemas.ts`)
 * via the PHP plugin's `bindParam` + `requestAccess`, not here.
 */
describe("Laravel middleware → auth", () => {
  it("reads the chain below and above the verb, and inherits from every enclosing group", async () => {
    const SRC = `<?php
Route::middleware(['auth:sanctum', 'role:admin'])->group(function () {
    Route::get('/cars/{car}', [CarController::class, 'show'])->name('cars.show')->middleware('can:view,car');
    Route::prefix('reports')->middleware('throttle:60,1')->group(function () {
        Route::get('/daily', [ReportController::class, 'daily']);
    });
});
Route::group(['prefix' => 'v1', 'middleware' => ['auth']], function () {
    Route::post('/cars', [CarController::class, 'store']);
});
Route::group(['middleware' => 'auth.basic'], function () {
    Route::apiResource('tags', TagController::class);
});
Route::middleware('guest')->get('/login', [AuthController::class, 'form']);
Route::get('/health', fn () => 'ok');
Route::middleware('permission:cars.export')->get('/export', [CarController::class, 'export']);
Route::get('/verified', [ProfileController::class, 'show'])->middleware(['auth', 'verified']);
`;
    const routes = await routesOf(SRC, "routes/api.php");
    const byPath = (p: string) => routes.find((r) => r.path === p)!;

    // Group middleware is inherited; the trailing `->middleware('can:…')` is the route's own.
    const show = byPath("/api/cars/{car}");
    expect(show.middleware).toEqual(["auth:sanctum", "role:admin", "can:view,car"]);
    expect(show.auth).toEqual({
      schemes: ["sanctum"], roles: ["admin"], policies: ["can:view,car"], anonymous: false, inherited: false,
    });

    // A nested group adds its middleware; `throttle` is middleware but not auth.
    const daily = byPath("/api/reports/daily");
    expect(daily.middleware).toEqual(["auth:sanctum", "role:admin", "throttle:60,1"]);
    expect(daily.auth).toEqual({ schemes: ["sanctum"], roles: ["admin"], policies: [], anonymous: false, inherited: true });

    // Options-array group: `'middleware' => ['auth']` + `'prefix' => 'v1'`.
    const store = byPath("/api/v1/cars");
    expect(store.middleware).toEqual(["auth"]);
    expect(store.auth).toMatchObject({ schemes: ["auth"], inherited: true });

    // A string `'middleware' => 'auth.basic'` and a resource expansion inherit alike.
    const tags = routes.filter((r) => r.path.startsWith("/api/tags"));
    expect(tags).toHaveLength(6);
    for (const t of tags) expect(t.auth).toMatchObject({ schemes: ["basic"], inherited: true });

    // `guest` waives auth; a bare route declares nothing at all.
    expect(byPath("/api/login").auth).toMatchObject({ anonymous: true });
    expect(byPath("/api/health").auth).toBeUndefined();
    expect(byPath("/api/health").middleware).toEqual([]);

    // `permission:` is a policy; `->middleware([...])` above the verb with several entries.
    expect(byPath("/api/export").auth).toMatchObject({ policies: ["permission:cars.export"], inherited: false });
    expect(byPath("/api/verified").middleware).toEqual(["auth", "verified"]);
    expect(byPath("/api/verified").auth).toMatchObject({ schemes: ["auth"], policies: ["verified"], inherited: false });
  });

  it("leaves params to the join for controller handlers, but fills them for closures", async () => {
    const SRC = `<?php
Route::get('/players/{id}', [PlayerController::class, 'show']);
Route::put('/players/{id}', function (Request $request, $id) {
    $name = $request->input('name');
    $page = $request->query('page');
    return $this->playerService->update($id, $name);
});
`;
    const routes = await routesOf(SRC);
    expect(routes.find((r) => r.httpMethod === "GET")!.params).toBeUndefined();
    const put = routes.find((r) => r.httpMethod === "PUT")!;
    expect(put.params).toEqual([
      { name: "request", type: "Request", binding: "services", inferred: true },
      { name: "id", type: null, binding: "route", inferred: true },
      { name: "name", type: null, binding: "body", inferred: true },
      { name: "page", type: null, binding: "query", inferred: true },
    ]);
  });
});

describe("Laravel handler forms beyond the tuple", () => {
  it("names an invokable controller's __invoke and reads the 'uses' options key", async () => {
    const src = `<?php
use App\\Http\\Controllers\\LoginController;
Route::post('me', LoginController::class);
Route::group(['namespace' => 'App\\Api', 'prefix' => 'v1'], static function (): void {
    Route::get('clubs', ['uses' => 'ClubController@clubs', 'as' => 'clubs']);
});`;
    const routes = await routesOf(src);
    expect(routes.find((r) => r.path === "/me")!.handler).toBe("LoginController#__invoke");
    expect(routes.find((r) => r.path === "/v1/clubs")!.handler).toBe("ClubController#clubs");
  });

  it("drops a resource row for an action the controller does not declare, through its in-project bases and traits", async () => {
    const { laravelResourceResolver } = await import("./laravel-resolver.js");
    const routes = await routesOf(`<?php
Route::apiResource('albums', AlbumController::class);
Route::apiResource('kits', KitController::class);
Route::apiResource('stadiums', StadiumController::class);
`, "routes/api.php");
    const cls = (name: string, methods: string[], ext: string | null = null, impls: string[] = []) => ({
      name, extends: ext, implements: impls, decorators: [], properties: [], isExported: true, line: 1, endLine: 9,
      methods: methods.map((m) => ({ name: m })),
    });
    const analyses = [
      { filePath: "routes/api.php", language: "php", projectId: "league", routes, classes: [] },
      { filePath: "app/Http/Controllers/AlbumController.php", language: "php", projectId: "league", routes: [], classes: [cls("AlbumController", ["index", "show"], "Controller", ["Updates"])] },
      { filePath: "app/Http/Controllers/Updates.php", language: "php", projectId: "league", routes: [], classes: [cls("Updates", ["update"])] },
      { filePath: "app/Http/Controllers/Controller.php", language: "php", projectId: "league", routes: [], classes: [cls("Controller", [], "BaseController", ["AuthorizesRequests"])] },
      { filePath: "app/Http/Controllers/KitController.php", language: "php", projectId: "league", routes: [], classes: [cls("KitController", [], "CrudController")] },
    ] as unknown as import("../../../../types/analysis.js").FileAnalysis[];
    laravelResourceResolver.resolve(analyses, {} as never);
    expect(analyses[0]!.routes.map((r) => `${r.httpMethod} ${r.path}`)).toEqual([
      "GET /api/albums", "GET /api/albums/{album}", "PUT /api/albums/{album}", "PATCH /api/albums/{album}",
      // A CRUD base outside the analysis may serve them; a controller not analysed at all is left alone.
      "GET /api/kits", "POST /api/kits", "GET /api/kits/{kit}", "PUT /api/kits/{kit}", "PATCH /api/kits/{kit}", "DELETE /api/kits/{kit}",
      "GET /api/stadiums", "POST /api/stadiums", "GET /api/stadiums/{stadium}", "PUT /api/stadiums/{stadium}", "PATCH /api/stadiums/{stadium}", "DELETE /api/stadiums/{stadium}",
    ]);
  });
});

describe("Laravel facade spellings and controller groups", () => {
  it("reads an aliased and a fully qualified Route facade", async () => {
    const routes = await routesOf(`<?php
use Illuminate\\Support\\Facades\\Route as Router;
use App\\Http\\Controllers\\ClubController;
Router::get('/clubs', [ClubController::class, 'index']);
\\Illuminate\\Support\\Facades\\Route::post('/clubs', [ClubController::class, 'store']);
Router::prefix('v2')->get('/cars', [ClubController::class, 'cars']);
Other::get('/nope', [ClubController::class, 'nope']);
`);
    expect(routes.map((r) => `${r.httpMethod} ${r.path} ${r.handler}`)).toEqual([
      "GET /clubs ClubController#index",
      "POST /clubs ClubController#store",
      "GET /v2/cars ClubController#cars",
    ].map((x) => x));
  });

  it("reads a Route facade through its imported namespace: `use Illuminate\\Support\\Facades;` and `Facades\\Route::get`", async () => {
    const routes = await routesOf(`<?php
use Illuminate\\Support\\Facades;
use Illuminate\\Support\\Facades as F;
use App\\Http\\Controllers\\ClubController;
Facades\\Route::get('/clubs', [ClubController::class, 'index']);
F\\Route::post('/clubs', [ClubController::class, 'store']);
Other\\Route::get('/nope', [ClubController::class, 'nope']);
`);
    expect(routes.map((r) => `${r.httpMethod} ${r.path} ${r.handler}`)).toEqual(["GET /clubs ClubController#index", "POST /clubs ClubController#store"]);
  });

  it("names a controller imported under an alias by its class, not the alias", async () => {
    const routes = await routesOf(`<?php
use App\\Http\\Controllers\\Admin\\OrderController as AdminOrders;
use App\\Http\\Controllers\\OrderController;
Route::get('/admin/orders', [AdminOrders::class, 'index']);
Route::get('/orders', [OrderController::class, 'index']);
Route::resource('admin/kits', AdminOrders::class)->only(['show']);
`);
    expect(routes.map((r) => `${r.httpMethod} ${r.path} ${r.handler} ${r.owner ?? ""}`)).toEqual([
      "GET /admin/orders OrderController#index App\\Http\\Controllers\\Admin\\OrderController",
      "GET /orders OrderController#index App\\Http\\Controllers\\OrderController",
      "GET /admin/kits/{kit} OrderController#show App\\Http\\Controllers\\Admin\\OrderController",
    ]);
  });

  it("gives the bare actions of Route::controller(X::class)->group the controller", async () => {
    const routes = await routesOf(`<?php
use App\\Http\\Controllers\\MatchController;
Route::controller(MatchController::class)->prefix('matches')->group(function () {
    Route::get('/', 'index');
    Route::post('/{id}/settle', 'settle');
    Route::get('/closure', fn () => 1);
});
`);
    expect(routes.map((r) => `${r.httpMethod} ${r.path} ${r.handler} ${r.owner ?? ""}`)).toEqual([
      "GET /matches MatchController#index App\\Http\\Controllers\\MatchController",
      "POST /matches/{id}/settle MatchController#settle App\\Http\\Controllers\\MatchController",
      "GET /matches/closure null ",
    ]);
  });
});

describe("Laravel resource options", () => {
  /** `Class#action` per registered action, in order, once for `update`'s two verbs. */
  const actionsOf = async (body: string): Promise<string[]> => [...new Set((await routesOf(`<?php\n${body}`)).map((r) => r.handler!))];
  const ofCar = (...actions: string[]): string[] => actions.map((a) => `CarController#${a}`);

  it("takes every name a filter is given, one by one or in an array", async () => {
    const left = ofCar("index", "store", "show", "update");
    expect(await actionsOf("Route::resource('cars', CarController::class)->except('destroy', 'create', 'edit');")).toEqual(left);
    expect(await actionsOf("Route::resource('cars', CarController::class)->except(['destroy', 'create', 'edit']);")).toEqual(left);
    expect(await actionsOf("Route::resource('cars', CarController::class)->only('index', 'store', 'show', 'update');")).toEqual(left);
    expect(await actionsOf("Route::resource('cars', CarController::class)->only(methods: ['index', 'store', /* no form */ 'show', 'update']);")).toEqual(left);
  });

  it("reads the filters of the options array, positional or named", async () => {
    expect(await actionsOf("Route::resource('cars', CarController::class, ['only' => ['index']]);")).toEqual(ofCar("index"));
    expect(await actionsOf("Route::resource('cars', CarController::class, array('only' => 'index'));")).toEqual(ofCar("index"));
    expect(await actionsOf("Route::resource('cars', CarController::class, options: ['except' => ['create', 'edit', 'destroy']]);")).toEqual(ofCar("index", "store", "show", "update"));
    expect(await actionsOf("Route::apiResource('cars', CarController::class, ['except' => ['show']]);")).toEqual(ofCar("index", "store", "update", "destroy"));
  });

  it("lets a later filter of one kind replace the earlier, and applies both kinds", async () => {
    expect(await actionsOf("Route::resource('cars', CarController::class, ['only' => ['index']])->only('show');")).toEqual(ofCar("show"));
    expect(await actionsOf("Route::apiResource('cars', CarController::class)->except('show')->except('destroy');")).toEqual(ofCar("index", "store", "show", "update"));
    expect(await actionsOf("Route::resource('cars', CarController::class)->only('index', 'show')->except('show');")).toEqual(ofCar("index"));
    expect(await actionsOf("Route::apiResource('cars', CarController::class)->only('index', 'create');")).toEqual(ofCar("index", "create"));
  });

  it("takes nothing away for a filter it cannot read, and goes by the names of one it reads in part", async () => {
    const all = ofCar("index", "store", "show", "update", "destroy");
    expect(await actionsOf("Route::apiResource('cars', CarController::class)->only($open);")).toEqual(all);
    expect(await actionsOf("Route::apiResource('cars', CarController::class)->only(...$open);")).toEqual(all);
    expect(await actionsOf("Route::apiResource('cars', CarController::class)->only('index', ...$open);")).toEqual(ofCar("index"));
    expect(await actionsOf("Route::apiResource('cars', CarController::class)->only(['index', CarController::SHOW]);")).toEqual(ofCar("index"));
    expect(await actionsOf("Route::apiResource('cars', CarController::class)->only([]);")).toEqual([]);
    expect(await actionsOf("Route::apiResource('cars', CarController::class)->only(...['index', 'show']);")).toEqual(ofCar("index", "show"));
    expect(await actionsOf("Route::apiResource('cars', CarController::class)->only(['index', ...['show']]);")).toEqual(ofCar("index", "show"));
    expect(await actionsOf("Route::apiResource('cars', CarController::class, ['only' => self::OPEN]);")).toEqual(all);
    expect(await actionsOf("Route::apiResource('cars', CarController::class, $options);")).toEqual(all);
    expect(await actionsOf("Route::apiResource('cars', CarController::class)->except(['show', ...$closed]);")).toEqual(ofCar("index", "store", "update", "destroy"));
  });

  it("does not take the arguments of another call in the chain for action names", async () => {
    const routes = await routesOf(`<?php
Route::apiResource('cars', CarController::class)->only('index', 'show')->names('destroy')->middleware('auth', 'verified');
`);
    expect(routes.map((r) => `${r.httpMethod} ${r.path} ${r.name} ${r.middleware.join()}`)).toEqual([
      "GET /cars destroy.index auth,verified",
      "GET /cars/{car} destroy.show auth,verified",
    ]);
  });

  it("registers a map of resources, each at its own line, under the map's options", async () => {
    const routes = await routesOf(`<?php
use App\\Http\\Controllers\\ClubController;
Route::middleware('auth')->prefix('league')->group(function () {
    Route::resources([
        'clubs' => ClubController::class,
        'clubs.players' => 'PlayerController',
        $extra => KitController::class,
        ...$more,
    ], ['only' => ['index', 'show']]);
    Route::apiResources(['cars' => CarController::class]);
});
`);
    expect(routes.map((r) => `${r.line} ${r.httpMethod} ${r.path} ${r.handler} ${r.name} ${r.owner ?? "-"}`)).toEqual([
      "5 GET /league/clubs ClubController#index clubs.index App\\Http\\Controllers\\ClubController",
      "5 GET /league/clubs/{club} ClubController#show clubs.show App\\Http\\Controllers\\ClubController",
      "6 GET /league/clubs/{club}/players PlayerController#index clubs.players.index -",
      "6 GET /league/clubs/{club}/players/{player} PlayerController#show clubs.players.show -",
      "10 GET /league/cars CarController#index cars.index -",
      "10 POST /league/cars CarController#store cars.store -",
      "10 GET /league/cars/{car} CarController#show cars.show -",
      "10 PUT /league/cars/{car} CarController#update cars.update -",
      "10 PATCH /league/cars/{car} CarController#update cars.update -",
      "10 DELETE /league/cars/{car} CarController#destroy cars.destroy -",
    ]);
    expect(routes.every((r) => r.middleware.includes("auth"))).toBe(true);
  });

  it("names the routes and the member parameter as the registration says", async () => {
    const rows = async (body: string): Promise<string[]> => (await routesOf(`<?php\n${body}`)).map((r) => `${r.path} ${r.name}`);
    expect(await rows("Route::name('league.')->group(fn () => Route::resource('clubs', ClubController::class, ['only' => ['index', 'show'], 'names' => 'squad', 'parameters' => ['clubs' => 'home-club']]));")).toEqual([
      "/clubs league.squad.index",
      "/clubs/{home_club} league.squad.show",
    ]);
    expect(await rows("Route::resource('clubs.players', PlayerController::class)->only('index', 'show')->names(['index' => 'squad.list'])->parameters(['clubs' => 'team', 'players' => $param]);")).toEqual([
      "/clubs/{team}/players squad.list",
      "/clubs/{team}/players/{player} clubs.players.show",
    ]);
    expect(await rows("Route::resource('clubs', ClubController::class)->only('index', 'show')->name('show', 'club.page')->parameter('clubs', 'team');")).toEqual([
      "/clubs clubs.index",
      "/clubs/{team} club.page",
    ]);
    // A name it cannot read is no name; a prefix in the resource's path is no part of it.
    expect(await rows("Route::resource('clubs', ClubController::class)->only('index')->names($names);")).toEqual(["/clubs undefined"]);
    expect(await rows("Route::resource('clubs', ClubController::class)->only('index', 'show')->names(['index' => 'squad.list', ...$names]);")).toEqual(["/clubs squad.list", "/clubs/{club} undefined"]);
    expect(await rows("Route::resource('admin/clubs', ClubController::class)->only('index');")).toEqual(["/admin/clubs clubs.index"]);
    expect(await rows("Route::resource('/', ClubController::class)->only('index');")).toEqual(["/ index"]);
  });

  it("puts the registration's own `as` before the names it makes, never before one written whole", async () => {
    const names = async (body: string): Promise<Array<string | undefined>> => (await routesOf(`<?php\n${body}`)).map((r) => r.name);
    const admin = ["admin.clubs.index", "admin.clubs.show"];
    expect(await names("Route::resource('admin/clubs', ClubController::class, ['as' => 'admin', 'only' => ['index', 'show']]);")).toEqual(admin);
    expect(await names("Route::as('admin')->resource('admin/clubs', ClubController::class)->only('index', 'show');")).toEqual(admin);
    expect(await names("Route::name('admin')->prefix('admin')->resource('clubs', ClubController::class)->only('index', 'show');")).toEqual(admin);
    // What the chain sets wins over the array; a group's prefix goes before both.
    expect(await names("Route::as('league.')->group(fn () => Route::as('admin')->resource('clubs', ClubController::class, ['as' => 'staff'])->only('index'));")).toEqual(["league.admin.clubs.index"]);
    expect(await names("Route::resources(['clubs' => ClubController::class, 'cars' => CarController::class], ['as' => 'admin', 'only' => 'index']);")).toEqual(["admin.clubs.index", "admin.cars.index"]);
    expect(await names("Route::resource('clubs', ClubController::class, ['as' => 'admin'])->only('index', 'show')->names(['index' => 'squad.list']);")).toEqual(["squad.list", "admin.clubs.show"]);
    expect(await names("Route::resource('clubs', ClubController::class, ['as' => 'admin'])->only('index')->names('squad');")).toEqual(["admin.squad.index"]);
    // One it cannot read leaves no name, but for the action named whole; `null` is none given.
    expect(await names("Route::resource('admin/clubs', ClubController::class, ['as' => $area])->only('index', 'show')->names(['index' => 'squad.list']);")).toEqual(["squad.list", undefined]);
    expect(await names("Route::as($area)->resource('admin/clubs', ClubController::class)->only('index');")).toEqual([undefined]);
    expect(await names("Route::resource('clubs', ClubController::class, ['as' => null])->only('index');")).toEqual(["clubs.index"]);
  });
});
