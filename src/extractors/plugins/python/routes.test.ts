import { describe, it, expect } from "vitest";
import "../../registry.js"; // side effect: registers tree-sitter grammars
import { parseSource } from "../../../parsers/parser-manager.js";
import { collectFlaskWiring } from "./flask-wiring.js";
import { extractPythonRoutes } from "./routes.js";
import { resolveRouterMounts } from "../../shared/router-mounts.js";
import { buildImportIndex } from "../../../core/import-index.js";
import type { FileAnalysis, RouteInfo } from "../../../types/analysis.js";

async function routesOf(src: string): Promise<RouteInfo[]> {
  const tree = await parseSource(src, "python" as never, "x.py");
  const routes: RouteInfo[] = [];
  extractPythonRoutes(tree.rootNode, routes, undefined, collectFlaskWiring(tree.rootNode)?.views);
  return routes;
}

describe("FastAPI routers declared and included in one file", () => {
  const src = `
app = FastAPI()
clubs = APIRouter()
garages = APIRouter()
@clubs.get("/")
def list_clubs(): ...
@garages.get("/")
def list_garages(): ...
@garages.get("/{gid}")
def get_garage(gid: int): ...
app.include_router(clubs, prefix="/api/clubs")
app.include_router(garages, prefix="/api/garages")
`;

  it("prefixes each router's own routes and adds no mount row", async () => {
    const routes = await routesOf(src);
    expect(routes.map((r) => [r.httpMethod, r.path, r.handler, r.mount ?? false])).toEqual([
      ["GET", "/api/clubs/", "list_clubs", false],
      ["GET", "/api/garages/", "list_garages", false],
      ["GET", "/api/garages/{gid}", "get_garage", false],
    ]);
  });

  it("composes through a receiver router that is itself included, with guards", async () => {
    const routes = await routesOf(`
api = APIRouter(prefix="/v2", dependencies=[Depends(verify_token)])
kits = APIRouter()
@kits.get("/")
def list_kits(): ...
api.include_router(kits, prefix="/kits")
app.include_router(api, prefix="/api")
`);
    expect(routes.map((r) => r.path)).toEqual(["/api/v2/kits/"]);
    expect(routes[0].middleware.length).toBe(1);
  });

  it("keeps a router mounted from another file as a mount and leaves its routes alone", async () => {
    const routes = await routesOf(`
router = APIRouter()
@router.get("/")
def list_clubs(): ...
app.include_router(other.router, prefix="/api/x")
`);
    expect(routes.map((r) => [r.path, r.mount ?? false])).toEqual([["/", false], ["/api/x", true]]);
  });
});

describe("FastAPI include_router mounts", () => {
  it("emits a mount carrying the prefix and the module identifier", async () => {
    const routes = await routesOf(`
router = APIRouter()
router.include_router(authentication.router, tags=["auth"], prefix="/players")
router.include_router(tags.router, prefix="/tags")
`);
    expect(routes).toEqual([
      expect.objectContaining({ path: "/players", httpMethod: null, kind: "api", handler: "authentication", mount: true }),
      expect.objectContaining({ path: "/tags", httpMethod: null, kind: "api", handler: "tags", mount: true }),
    ]);
  });

  it("mounts at the receiving router's own prefix, with or without an include prefix (real-repo FP)", async () => {
    const routes = await routesOf(`
router = APIRouter(prefix="/api")
router.include_router(app.router)
router.include_router(players.router, prefix="/players")
`);
    expect(routes.map((r) => [r.path, r.handler, r.mount])).toEqual([
      ["/api", "app", true],
      ["/api/players", "players", true],
    ]);
  });

  it("still emits a prefix-less mount on a prefix-less router, so mounts compose", async () => {
    const routes = await routesOf(`router.include_router(reports.router, tags=["reports"])`);
    expect(routes).toEqual([expect.objectContaining({ path: "", handler: "reports", mount: true })]);
  });

  it("resolves a module constant prefix, and marks one it cannot know", async () => {
    const routes = await routesOf(`
prefix = "/tactics"
router = APIRouter()
router.include_router(comments.router, prefix=prefix)
app.include_router(api_router, prefix=settings.api_prefix)
`);
    expect(routes[0]).toMatchObject({ path: "/tactics", handler: "comments" });
    expect(routes[1]).toMatchObject({ path: "", handler: "api_router", prefixUnresolved: "mount:settings.api_prefix" });
  });

  it("reads a project router class's prefix and puts the receiver's guards on the mount", async () => {
    const routes = await routesOf(`
router = PlayerAPIRouter(prefix="/tactics", route_class=LeagueCrudRoute)

@router.get("/{slug}")
def get_one(slug: str): ...

admin = APIRouter(prefix="/admin", dependencies=[Depends(get_admin_user)])
admin.include_router(about.router)
`);
    expect(routes.find((r) => r.handler === "get_one")!.path).toBe("/tactics/{slug}");
    const mounted = routes.find((r) => r.mount)!;
    expect(mounted).toMatchObject({ path: "/admin", middleware: ["Depends(get_admin_user)"] });
  });

  it("reads a Flask blueprint registration as a mount", async () => {
    const routes = await routesOf(`app.register_blueprint(admin_bp, url_prefix="/admin")`);
    expect(routes).toEqual([expect.objectContaining({ path: "/admin", handler: "admin_bp", mount: true })]);
  });

  it("names the enclosing function on an include_router inside register_old", async () => {
    const routes = await routesOf(`
def register_clubs(app):
    app.include_router(clubs, prefix="/api/v2/clubs")
def register_old(app):
    app.include_router(old, prefix="/api/v2/old")
app.include_router(live, prefix="/live")
`);
    const byHandler = Object.fromEntries(routes.filter((r) => r.mount).map((r) => [r.handler, r.declaredIn]));
    expect(byHandler).toEqual({ clubs: "register_clubs", old: "register_old", live: undefined });
  });

  it("keeps the decorator path as written — composition is a project-level pass", async () => {
    const routes = await routesOf(`
@router.get("", response_model=ListOfReports)
async def list_reports():
    ...
`);
    expect(routes).toEqual([
      expect.objectContaining({ path: "", httpMethod: "GET", handler: "list_reports" }),
    ]);
  });
});

/** Minimal FileAnalysis carrying only what the mount pass and import index read. */
function file(filePath: string, routes: RouteInfo[], imports: FileAnalysis["imports"] = []): FileAnalysis {
  return { filePath, routes, imports } as unknown as FileAnalysis;
}

const get = (path: string, line = 1): RouteInfo => ({
  path, httpMethod: "GET", kind: "api", handler: "h", calls: [], middleware: [], line,
});
const mount = (prefix: string, handler: string, line = 1): RouteInfo => ({
  path: prefix, httpMethod: null, kind: "api", handler, calls: [], middleware: [], line, mount: true,
});

describe("FastAPI mounts resolved across files", () => {
  it("prefixes each router's routes and drops the mounts", () => {
    // `from app.api.routes import authentication, tags` names two DIFFERENT
    // files in one statement — the import index has to resolve per specifier.
    const api = file(
      "app/api/routes/api.py",
      [mount("/players", "authentication"), mount("/tags", "tags")],
      [{ source: "app.api.routes", specifiers: ["authentication", "tags"], isDefault: false, isNamespace: false, isType: false, line: 1 }],
    );
    const auth = file("app/api/routes/authentication.py", [get("/login")]);
    const tags = file("app/api/routes/tags.py", [get("")]);

    const analyses = [api, auth, tags];
    const prefixed = resolveRouterMounts(analyses, buildImportIndex(analyses));

    expect(prefixed).toBe(2);
    expect(auth.routes.map((r) => r.path)).toEqual(["/players/login"]);
    expect(tags.routes.map((r) => r.path)).toEqual(["/tags"]);
    expect(api.routes).toEqual([]); // wiring, not endpoints
  });

  it("composes transitively through a nested router package", () => {
    // app/api/routes/reports/api.py mounts its siblings at /reports, and is
    // itself included from api.py — a demo FastAPI app's layout.
    const inner = file(
      "app/api/routes/reports/api.py",
      [mount("/reports", "reports_resource")],
      [{ source: "app.api.routes.reports", specifiers: ["reports_resource"], isDefault: false, isNamespace: false, isType: false, line: 1 }],
    );
    const resource = file("app/api/routes/reports/reports_resource.py", [get(""), get("/{slug}")]);

    const analyses = [inner, resource];
    resolveRouterMounts(analyses, buildImportIndex(analyses));

    expect(resource.routes.map((r) => r.path)).toEqual(["/reports", "/reports/{slug}"]);
  });

  it("composes the receiving router's prefix through prefix-less includes (real-repo FP: /api/app/about)", async () => {
    const api = file(
      "league/routes/__init__.py",
      [mount("/api", "app")],
      [{ source: ".", specifiers: ["app"], isDefault: false, isNamespace: false, isType: false, line: 1 }],
    );
    const appPkg = file(
      "league/routes/app/__init__.py",
      [mount("/app", "app_about")],
      [{ source: ".", specifiers: ["app_about"], isDefault: false, isNamespace: false, isType: false, line: 1 }],
    );
    const about = file("league/routes/app/app_about.py", [get("/about")]);
    const analyses = [api, appPkg, about];
    resolveRouterMounts(analyses, buildImportIndex(analyses));
    expect(about.routes.map((r) => r.path)).toEqual(["/api/app/about"]);
  });

  it("drops an empty mount that resolves to nothing", () => {
    const api = file("app/main.py", [mount("", "external_router"), get("/health")]);
    resolveRouterMounts([api], buildImportIndex([api]));
    expect(api.routes.map((r) => r.path)).toEqual(["/health"]);
  });

  it("gives colliding empty paths distinct identities, which is what dedupe needs", async () => {
    // Several routers each declare `@router.get("")`. Un-prefixed they are all
    // literally `GET ""`, and dedupeRoutes — which keys on method+path —
    // collapses five endpoints into one. This is why route-path F1 measured
    // 0.000 while declaration-site F1 was 0.848.
    const players = file("app/api/routes/players.py", [get("")]);
    const tags = file("app/api/routes/tags.py", [get("")]);
    const api = file(
      "app/api/routes/api.py",
      [mount("/player", "players"), mount("/tags", "tags")],
      [{ source: "app.api.routes", specifiers: ["players", "tags"], isDefault: false, isNamespace: false, isType: false, line: 1 }],
    );

    const analyses = [api, players, tags];
    resolveRouterMounts(analyses, buildImportIndex(analyses));

    const { dedupeRoutes } = await import("../../../core/route-linker.js");
    const all = analyses.flatMap((a) => a.routes.map((r) => ({ ...r, filePath: a.filePath })));
    expect(dedupeRoutes(all).map((r) => r.path).sort()).toEqual(["/player", "/tags"]);
  });
});

describe("FastAPI route attributes", () => {
  it("binds the handler signature: explicit markers, path tokens, scalar → query, model → body", async () => {
    const [route] = await routesOf(`
@router.post("/{player_id}")
async def create(player_id: int, body: PlayerCreate, q: str | None = Query(None), token: str = Header(...), current=Depends(get_current_user), page=1):
    ...
`);
    expect(route!.params).toEqual([
      { name: "player_id", type: "int", binding: "route", inferred: true },
      { name: "body", type: "PlayerCreate", binding: "body", inferred: true },
      { name: "q", type: "str | None", binding: "query" },
      { name: "token", type: "str", binding: "header" },
      { name: "current", type: null, binding: "services" },
      { name: "page", type: null, binding: "query", inferred: true },
    ]);
    // An auth-looking dependency is also a guard on the action.
    expect(route!.middleware).toEqual(["Depends(get_current_user)"]);
    expect(route!.auth).toEqual({ policies: ["get_current_user"], roles: [], schemes: [], anonymous: false, inherited: false });
  });

  it("reads Annotated[...] markers, injected types, UploadFile and Security scopes", async () => {
    const [route] = await routesOf(`
@app.put("/balls/{ball_id}")
async def put_ball(ball_id: int, q: Annotated[str | None, Query(max_length=50)] = None, request: Request, file: UploadFile, tasks: BackgroundTasks, db: Session = Depends(get_db), user: User = Security(get_user, scopes=["balls:write"]), ids: list[int] = Query([]), payload: dict = Body(...)):
    ...
`);
    expect(route!.params).toEqual([
      { name: "ball_id", type: "int", binding: "route", inferred: true },
      { name: "q", type: "str | None", binding: "query" },
      { name: "request", type: "Request", binding: "services", inferred: true },
      { name: "file", type: "UploadFile", binding: "form" },
      { name: "tasks", type: "BackgroundTasks", binding: "services", inferred: true },
      { name: "db", type: "Session", binding: "services" },
      { name: "user", type: "User", binding: "services" },
      { name: "ids", type: "list[int]", binding: "query" },
      { name: "payload", type: "dict", binding: "body" },
    ]);
    // `get_db` is not an auth check; `Security(...)` always is.
    expect(route!.auth).toEqual({ policies: ["get_user"], roles: ["balls:write"], schemes: [], anonymous: false, inherited: false });
  });

  it("inherits router-level dependencies and prefix, adds route-level dependencies", async () => {
    const routes = await routesOf(`
router = APIRouter(prefix="/admin", tags=["admin"], dependencies=[Depends(verify_token)])
public = APIRouter()

@router.get("/players", dependencies=[Depends(require_admin)])
async def list_players():
    ...

@router.get("/stats")
async def stats():
    ...

@public.get("/ping")
async def ping():
    ...
`);
    expect(routes.map((r) => r.path)).toEqual(["/admin/players", "/admin/stats", "/ping"]);
    expect(routes[0]!.middleware).toEqual(["Depends(verify_token)", "Depends(require_admin)"]);
    expect(routes[0]!.auth).toEqual({ policies: ["verify_token", "require_admin"], roles: [], schemes: [], anonymous: false, inherited: false });
    expect(routes[1]!.auth).toEqual({ policies: ["verify_token"], roles: [], schemes: [], anonymous: false, inherited: true });
    expect(routes[2]!.auth).toBeUndefined();
    expect(routes[2]!.middleware).toEqual([]);
    expect(routes[2]!.params).toBeUndefined();
  });

  it("names the callables of router-level and decorator dependencies as middleware calls, guards or not", async () => {
    const routes = await routesOf(`
router = APIRouter(dependencies=[Depends(load_season)])

@router.delete("/clubs/{club_id}", dependencies=[Depends(check_club_permission), Security(get_authorizer(), scopes=["x"])])
async def delete_club(club_id: int):
    ...

@router.get("/cars")
async def cars(_=Depends(check_car_permission)):
    ...

@public.get("/garage")
async def garage():
    ...
`);
    expect(routes[0]!.middlewareCalls).toEqual(["load_season", "check_club_permission", "get_authorizer"]);
    // A parameter's Depends is already a call of the route, not a middleware call.
    expect(routes[1]!.middlewareCalls).toEqual(["load_season"]);
    expect(routes[2]!.middlewareCalls).toBeUndefined();
  });

  it("leaves a route without declarations untouched", async () => {
    const [route] = await routesOf(`
@app.get("/health")
def health():
    return {"ok": True}
`);
    expect(route).toEqual({ path: "/health", httpMethod: "GET", kind: "api", handler: "health", calls: [], middleware: [], line: 2 });
  });
});

describe("Flask routes", () => {
  it("expands @bp.route methods, applies url_prefix and reads guards and request access", async () => {
    const routes = await routesOf(`
bp = Blueprint("reports", __name__, url_prefix="/reports")

@bp.route("/x/<int:id>", methods=["POST", "PUT"])
@login_required
@jwt_required()
@roles_required("admin")
@permission_required("reports.edit")
def update_report(id):
    q = request.args.get("q")
    data = request.get_json()
    f = request.form["f"]
    token = request.headers.get("X-Token")
    return {}
`);
    expect(routes.map((r) => [r.httpMethod, r.path, r.handler])).toEqual([
      ["POST", "/reports/x/<int:id>", "update_report"],
      ["PUT", "/reports/x/<int:id>", "update_report"],
    ]);
    const route = routes[0]!;
    expect(route.middleware).toEqual(["login_required", "jwt_required()", 'roles_required("admin")', 'permission_required("reports.edit")']);
    expect(route.auth).toEqual({
      policies: ["login_required", "reports.edit"],
      roles: ["admin"],
      schemes: ["jwt"],
      anonymous: false,
      inherited: false,
    });
    expect(route.params).toEqual([
      { name: "id", type: "int", binding: "route", inferred: true },
      { name: "q", type: null, binding: "query", inferred: true },
      { name: "body", type: null, binding: "body", inferred: true },
      { name: "f", type: null, binding: "form", inferred: true },
      { name: "X-Token", type: null, binding: "header", inferred: true },
    ]);
  });

  it("defaults @app.route to GET and understands the verb shorthands and other guard spellings", async () => {
    const routes = await routesOf(`
@app.route("/a")
@auth.login_required
def a():
    ...

@app.post("/b")
@roles_accepted("editor", "admin")
@admin_required
def b():
    ...

@api_view(["GET"])
@permission_classes([IsAuthenticated, IsAdminUser])
@authentication_classes([TokenAuthentication])
def c(request):
    ...
`);
    // DRF's `@api_view` carries no path (that is urls.py's) — no route.
    expect(routes.map((r) => [r.httpMethod, r.path])).toEqual([["GET", "/a"], ["POST", "/b"]]);
    expect(routes[0]!.middleware).toEqual(["auth.login_required"]);
    expect(routes[0]!.auth!.policies).toEqual(["login_required"]);
    expect(routes[1]!.auth).toEqual({ policies: ["admin_required"], roles: ["editor", "admin"], schemes: [], anonymous: false, inherited: false });
  });
});

describe("FastAPI router prefixes as f-strings", () => {
  it("folds module string constants into an f-string prefix, and leaves an unknown one unresolved", async () => {
    const routes = await routesOf(`from fastapi import APIRouter
base_prefix = "/organizers"
kits_router = APIRouter(prefix=f"{base_prefix}/kits")
crests_router = APIRouter(prefix=f"{settings.prefix}/crests")

@kits_router.get("")
def list_kits():
    pass

@kits_router.get("/{item_id}")
def get_kit(item_id: str):
    pass

@crests_router.get("")
def list_crests():
    pass
`);
    expect(routes.map((r) => `${r.httpMethod} ${r.path}`)).toEqual(["GET /organizers/kits", "GET /organizers/kits/{item_id}", "GET "]);
  });
});

describe("FastAPI dependencies the route runs", () => {
  it("calls a dependency named as a callable before the handler, and a dependency factory that hands one out", async () => {
    const routes = await routesOf(`
router = APIRouter()

@router.get("/{club_slug}")
async def retrieve_club(club: Club = Depends(get_club_from_path), user: User = Depends(get_current_user_authorizer()), repo: Annotated[ClubsRepo, Depends(deps.get_clubs_repo)] = None):
    return ClubInResponse(club=club)
`);
    expect(routes[0]!.calls.map((c) => c.name)).toEqual(["get_club_from_path", "get_current_user_authorizer", "deps.get_clubs_repo"]);
  });
});

describe("FastAPI dependencies that guard a route", () => {
  it("takes a dependency for a guard only when its callable checks the caller, never a repository factory or an optional caller", async () => {
    const routes = await routesOf(`
router = APIRouter()

@router.post("/clubs/login")
async def login(repo: ClubsRepository = Depends(get_repository(UsersRepository))):
    pass

@router.get("/managers/{username}")
async def manager(profile: Profile = Depends(get_profile_by_username_from_path), viewer = Depends(get_current_user_authorizer(required=False)), fan = Depends(try_get_current_user)):
    pass

@router.put("/clubs/{slug}")
async def update(club = Depends(check_club_modification_permissions), user = Depends(get_current_user_authorizer()), owner = Depends(deps.get_current_active_user), key = Depends(verifyApiKey)):
    pass

@router.get("/fixtures", dependencies=[Depends(get_db), Depends(require_admin)])
async def fixtures():
    pass
`);
    expect(routes.map((r) => r.auth?.policies ?? [])).toEqual([
      [],
      [],
      ["check_club_modification_permissions", "get_current_user_authorizer()", "deps.get_current_active_user", "verifyApiKey"],
      ["require_admin"],
    ]);
  });
});

describe("Python route registration calls", () => {
  const sig = (rs: RouteInfo[]) => rs.map((r) => `${r.httpMethod} ${r.path} ${r.handler}${r.mount ? " mount" : ""}`);

  it("reads Flask add_url_rule, keyword and positional, with methods and the blueprint prefix", async () => {
    const routes = await routesOf(`
from flask import Flask, Blueprint
import handlers
app = Flask(__name__)
garage = Blueprint("garage", __name__, url_prefix="/garage")
app.add_url_rule("/cars", view_func=handlers.list_cars)
app.add_url_rule("/cars/add", "add", add_car, methods=["POST", "PUT"])
garage.add_url_rule("/parts", view_func=PartView.as_view("parts"))
`);
    expect(sig(routes)).toEqual([
      "GET /cars handlers.list_cars",
      "POST /cars/add add_car",
      "PUT /cars/add add_car",
      "GET /garage/parts PartView",
    ]);
  });

  it("mounts a blueprint registered by keyword as one registered by position", async () => {
    const routes = await routesOf(`
from .cars import bp as cars_endpoint
def register(app):
    app.register_blueprint(url_prefix="/cars", blueprint=cars_endpoint)
    app.register_blueprint(cars_endpoint, url_prefix="/garage")
`);
    expect(sig(routes)).toEqual(["null /cars cars_endpoint mount", "null /garage cars_endpoint mount"]);
  });

  it("reads FastAPI add_api_route and websocket registrations, a local handler giving its parameters", async () => {
    const routes = await routesOf(`
from fastapi import APIRouter
router = APIRouter(prefix="/garage")
def list_cars(limit: int = 10): return []
router.add_api_route("/cars", endpoint=list_cars, methods=["GET"])
router.add_api_route("/cars2", add_car, methods=["POST"])
router.add_api_websocket_route("/live", live)
@router.websocket("/feed")
async def feed(ws): pass
@app.websocket_route("/ws")
async def ws2(ws): pass
`);
    expect(sig(routes).sort()).toEqual([
      "GET /garage/cars list_cars",
      "GET /garage/feed feed",
      "GET /garage/live live",
      "GET /ws ws2",
      "POST /garage/cars2 add_car",
    ]);
    expect(routes.find((r) => r.handler === "list_cars")!.params?.map((p) => p.name)).toEqual(["limit"]);
  });

  it("mounts a sub-application of a FastAPI/Starlette file, and nothing else called mount", async () => {
    const routes = await routesOf(`
from fastapi import FastAPI
app = FastAPI()
app.mount("/api", sub_app)
app.mount("/static", StaticFiles(directory="static"))
session.mount("https://", adapter)
`);
    expect(sig(routes)).toEqual(["null /api sub_app mount"]);
  });
});
