import { describe, it, expect } from "vitest";
import "../../registry.js"; // side effect: registers tree-sitter grammars
import { parseSource } from "../../../parsers/parser-manager.js";
import { extractClasses, extractFunctions } from "../../functions-classes/index.js";
import { extractImports } from "../../imports-exports/index.js";
import { pythonRouteExtractor } from "./routes.js";
import { extractPythonModuleValues } from "./module-values.js";
import { pythonMeta } from "./meta.js";
import { flaskBlueprintPrefixes, flaskPlacedFunctions } from "./flask-blueprint-prefixes.js";
import { flaskClassViews } from "./flask-class-views.js";
import { reconcileProjectRoutes } from "../../route-resolvers/index.js";
import { resolveRouterMounts } from "../../shared/router-mounts.js";
import { dropUnchangedLocalPaths, stateLocalPaths } from "../../../core/route-bases.js";
import { buildImportIndex, resolveImportSource } from "../../../core/import-index.js";
import { buildClassIndex } from "../../../core/class-index.js";
import { buildModuleValueLookup } from "../../../core/module-values.js";
import type { FileAnalysis, RouteFact, RouteInfo } from "../../../types/analysis.js";
import type { ProjectContext } from "../../../types/project.js";

async function analyze(files: Record<string, string>, projectOf: (file: string) => string = () => "root"): Promise<FileAnalysis[]> {
  const out: FileAnalysis[] = [];
  for (const [filePath, src] of Object.entries(files)) {
    const tree = await parseSource(src, "python" as never, filePath);
    const facts: RouteFact[] = [];
    out.push({
      filePath,
      language: "python",
      projectId: projectOf(filePath),
      imports: extractImports(tree, src, "python" as never),
      exports: [],
      entityRelations: [],
      classes: extractClasses(tree, src, "python" as never),
      functions: extractFunctions(tree, src, "python" as never),
      routes: pythonRouteExtractor.extractRoutes(tree, src, filePath, facts),
      dataSources: [],
      moduleValues: extractPythonModuleValues(tree),
      routeFacts: facts,
    } as unknown as FileAnalysis);
  }
  const importIndex = buildImportIndex(out);
  const classes = buildClassIndex(out, importIndex);
  const known = new Set(out.map((a) => a.filePath));
  const ctx: ProjectContext = {
    importIndex,
    classes,
    resolveModule: (from, spec) => resolveImportSource(from, spec, known),
    fileOf: (p) => out.find((a) => a.filePath === p),
    moduleValue: buildModuleValueLookup(out, importIndex, classes),
  };
  reconcileProjectRoutes(out, ctx, [flaskBlueprintPrefixes, flaskClassViews]);
  stateLocalPaths(out);
  resolveRouterMounts(out, importIndex);
  dropUnchangedLocalPaths(out);
  reconcileProjectRoutes(out, ctx, [flaskPlacedFunctions, flaskClassViews], "after-mounts");
  return out;
}

const rows = (files: FileAnalysis[]): Array<RouteInfo & { file: string }> =>
  files.flatMap((a) => a.routes.filter((r) => r.kind === "api").map((r) => ({ ...r, file: a.filePath })));
const sig = (files: FileAnalysis[]): string[] =>
  rows(files).map((r) => `${r.httpMethod} ${r.prefixUnresolved ? `(${r.prefixUnresolved}) ` : ""}${r.path} ${r.handler}${r.mount ? " mount" : ""} ${r.file}:${r.line}`).sort();
const one = async (src: string): Promise<string[]> => (await sig(await analyze({ "app.py": src }))).map((s) => s.replace(/ app\.py:\d+$/, ""));

describe("Flask routes served by a class", () => {
  it("both resolvers are registered", () => {
    expect(pythonMeta.routeResolvers).toEqual(expect.arrayContaining([flaskBlueprintPrefixes, flaskClassViews]));
  });

  it("flask-restx: one route per verb method, under blueprint, namespace and base class of other files", async () => {
    const files = await analyze({
      "league/__init__.py": `
from flask import Blueprint
from flask_restx import Api
from .clubs import API as CLUBS_API
from .bays import API as BAYS_API

LEAGUE_BP = Blueprint("league", __name__, url_prefix="/api/v1")
API = Api(LEAGUE_BP)
API.add_namespace(CLUBS_API, path="/clubs")
API.add_namespace(CLUBS_API, path="/teams")

GARAGE_BP = Blueprint("garage", __name__, url_prefix="/garage")
GARAGE = Api(GARAGE_BP)
GARAGE.add_namespace(BAYS_API, path="/")
`,
      "tests/test_clubs.py": `
from league import API
from league.clubs import API as CLUBS_API
API.add_namespace(CLUBS_API, path="/only-in-a-test")
`,
      "league/app.py": `
from league import LEAGUE_BP, GARAGE_BP
def create_app():
    app.register_blueprint(LEAGUE_BP)
    app.register_blueprint(GARAGE_BP)
`,
      "league/clubs.py": `
from flask import request
from flask_restx import Namespace, Resource
API = Namespace("clubs")

@API.route("/<club_id>")
@API.route("/by-code/<club_id>", methods=["GET"])
class Club(Resource):
    @staticmethod
    @jwt.requires_referee
    def get(club_id): return {}
    def delete(self, club_id): return {}
`,
      "league/players.py": `
from flask_restx import Resource
from .clubs import API
from .base import ListBase

@API.route("/<int:club_id>/players")
class Players(ListBase):
    def post(self, club_id):
        return request.json["name"]
`,
      "league/base.py": `
from flask_restx import Resource
class ListBase(Resource):
    def get(self, club_id): return []
`,
      "league/bays.py": `
from flask_restx import Namespace, Resource
API = Namespace("bays")
@API.route("bays")
class Bays(Resource):
    def get(self): return {}
`,
    });
    expect(sig(files)).toEqual([
      "DELETE /api/v1/clubs/<club_id> Club.delete league/clubs.py:12",
      "GET /api/v1/clubs/<club_id> Club.get league/clubs.py:11",
      "GET /api/v1/clubs/<int:club_id>/players ListBase.get league/base.py:4",
      "GET /api/v1/clubs/by-code/<club_id> Club.get league/clubs.py:11",
      "GET /garage/bays Bays.get league/bays.py:6",
      "POST /api/v1/clubs/<int:club_id>/players Players.post league/players.py:8",
    ]);
    const all = rows(files);
    // The API ignores the second path a namespace is added under.
    expect(all.some((r) => r.aliases)).toBe(false);
    expect(all.find((r) => r.handler === "Club.get")!.auth?.policies?.length ?? all.find((r) => r.handler === "Club.get")!.middleware.length).toBeGreaterThan(0);
    expect(all.find((r) => r.handler === "Club.delete")!.middleware).toEqual([]);
    expect(all.find((r) => r.handler === "ListBase.get")).toMatchObject({ owner: "Players", registeredAt: { file: "league/players.py", line: 6 } });
    expect(all.find((r) => r.handler === "Players.post")!.params?.map((p) => `${p.name}:${p.binding}`)).toEqual(["club_id:route", "name:body"]);
    expect(files.some((a) => a.routeFacts?.some((f) => f.kind === "py:flask-wiring"))).toBe(false);
  });

  it("flask-restful: add_resource with several paths, an api on a blueprint, one started later, one handed in", async () => {
    expect(await one(`
from flask import Blueprint
from flask_restful import Api, Resource
bp = Blueprint("league", __name__, url_prefix="/v2")
api = Api(bp, prefix="/api")
late = Api()
late.init_app(bp)
class Match(Resource):
    def get(self, match_id): pass
    def put(self, match_id): pass
class Scores(Resource):
    def get(self): pass
api.add_resource(Match, "/matches/<match_id>", "/m/<match_id>", endpoint="match")
late.add_resource(Scores, "/scores")
def register(api):
    api.add_resource(Scores, "/live")
`)).toEqual([
      "GET (mount:api) /live Scores.get",
      "GET /v2/api/m/<match_id> Match.get",
      "GET /v2/api/matches/<match_id> Match.get",
      "GET /v2/scores Scores.get",
      "PUT /v2/api/m/<match_id> Match.put",
      "PUT /v2/api/matches/<match_id> Match.put",
    ]);
  });

  it("flask-smorest: a blueprint of its own, registered through an app factory; a plain function stays as it is", async () => {
    const files = await analyze({
      "garage/cars.py": `
from flask.views import MethodView
from flask_smorest import Blueprint
blp = Blueprint("cars", __name__, url_prefix="/cars")
@blp.route("/")
class Cars(MethodView):
    def get(self): pass
    @blp.arguments(CarSchema)
    def post(self, data): pass
@blp.route("/plain")
def plain(): pass
`,
      "garage/app.py": `
from flask_smorest import Api
from garage.cars import blp as cars_blp
def create_app():
    api = Api(app)
    api.register_blueprint(cars_blp)
`,
    });
    expect(sig(files)).toEqual([
      "GET /cars/ Cars.get garage/cars.py:7",
      "GET /cars/plain plain garage/cars.py:10",
      "POST /cars/ Cars.post garage/cars.py:9",
    ]);
    expect(rows(files).map((r) => r.name)).toEqual(expect.arrayContaining(["cars.Cars", "cars.plain"]));
  });

  it("MethodView: as_view in place, through a local, wrapped in a guard, narrowed; two on one line; View.dispatch_request", async () => {
    const files = await analyze({ "app.py": `
from http import HTTPMethod
from flask import Flask
from flask.views import MethodView, View
app = Flask(__name__)
class Clubs(MethodView):
    decorators = [login_required]
    def get(self): pass
    def post(self): pass
class Table(View):
    methods = ["GET", "POST"]
    def dispatch_request(self): pass
class Frozen(MethodView):
    methods = ["GET"]
    def get(self): pass
    def post(self): pass
view = Clubs.as_view("clubs")
app.add_url_rule("/clubs", view_func=view)
app.add_url_rule("/clubs/new", view_func=admin_required(Clubs.as_view("new")), methods=[HTTPMethod.POST])
app.add_url_rule("/a", view_func=Clubs.as_view("a"), methods=["GET"]); app.add_url_rule("/b", view_func=Table.as_view("b"))
app.add_url_rule("/frozen", view_func=Frozen.as_view("frozen"))
@app.route("/gone", methods=[HTTPMethod.DELETE])
def gone(): pass
` });
    expect(sig(files).map((s) => s.replace(/ app\.py:\d+$/, ""))).toEqual([
      "DELETE /gone gone",
      "GET /a Clubs.get",
      "GET /b Table.dispatch_request",
      "GET /clubs Clubs.get",
      "GET /frozen Frozen.get",
      "POST /b Table.dispatch_request",
      "POST /clubs Clubs.post",
      "POST /clubs/new Clubs.post",
    ]);
    expect(rows(files).find((r) => r.path === "/clubs")!.name).toBe("clubs");
    const guards = (path: string) => rows(files).find((r) => r.path === path)!.middleware;
    expect(guards("/clubs")).toEqual(["login_required"]);
    expect([...guards("/clubs/new")].sort()).toEqual(["admin_required", "login_required"]);
  });

  it("no verb method, no route; a base nobody can read, an unknown verb", async () => {
    expect(await one(`
from flask_restx import Namespace, Resource, Api
from garage_kit import CrudResource
api = Api(app)
ns = api.namespace("bays")
@ns.route("/empty")
class Empty(Resource):
    def helper(self): pass
@ns.route("/kit")
class Kit(CrudResource):
    schema = None
`)).toEqual(["null /bays/kit Kit"]);
  });

  it("follows the object, not its name: a nearer binding, a re-export, a name used twice", async () => {
    expect(sig(await analyze({
      "league/ns.py": `
from flask_restx import Namespace
clubs = Namespace("clubs", path="/clubs")
`,
      "league/shared/__init__.py": `
from league.ns import clubs as clubs_ns
`,
      "league/app.py": `
from flask_restx import Api
from league import ns
api = Api(app, prefix="/api")
api.add_namespace(ns.clubs)
`,
      "league/views.py": `
from flask_restx import Resource, Namespace
from league.shared import clubs_ns
@clubs_ns.route("/one")
class One(Resource):
    def get(self): pass
def build(clubs_ns):
    @clubs_ns.route("/two")
    class Two(Resource):
        def get(self): pass
`,
      "league/twice.py": `
from flask_restx import Resource, Api
def first():
    api = Api(app, prefix="/first")
    api.add_resource(Car, "/cars")
def second():
    api = Api(app, prefix="/second")
    api.add_resource(Car, "/cars")
class Car(Resource):
    def get(self): pass
`,
    }))).toEqual([
      "GET /api/clubs/one One.get league/views.py:6",
      "GET /first/cars Car.get league/twice.py:10",
      "GET /second/cars Car.get league/twice.py:10",
      "GET /two Two.get league/views.py:10",
    ]);
  });

  it("a prefix or path from another module is read there, or the row says it is unknown", async () => {
    expect(sig(await analyze({
      "league/paths.py": `CLUBS = "/clubs"\n`,
      "league/app.py": `
from flask import Blueprint, Flask
from flask_restx import Api, Namespace, Resource
from league.paths import CLUBS
bp = Blueprint("api", __name__)
app = Flask(__name__)
app.register_blueprint(bp, url_prefix=settings.PREFIX)
api = Api(bp)
ns = Namespace("x")
api.add_namespace(ns, CLUBS)
@ns.route("/<club_id>")
class Club(Resource):
    def get(self, club_id): pass
other = Namespace("bays")
for item in [other]:
    root.add_namespace(item)
@other.route("/bay")
class Bay(Resource):
    def get(self): pass
root = Api(app, prefix="/v1")
twice = Blueprint("twice", __name__)
app.register_blueprint(twice, url_prefix=settings.PREFIX)
app.register_blueprint(twice, url_prefix="/known")
@twice.route("/car")
class Car(MethodView):
    def get(self): pass
@root.route(CLUBS)
class Direct(Resource):
    def get(self): pass
`,
    }))).toEqual([
      "GET (mount:other) /bays/bay Bay.get league/app.py:19",
      "GET (mount:settings.PREFIX) /clubs/<club_id> Club.get league/app.py:13",
      "GET /known/car Car.get league/app.py:26",
      "GET /v1/clubs Direct.get league/app.py:29",
    ]);
  });

  it("a namespace on two APIs is served under both; an empty path is its name", async () => {
    const files = await analyze({ "app.py": `
from flask_restx import Api, Namespace, Resource
first = Api(app, prefix="/v1")
second = Api(app, prefix="/v2")
ns = Namespace("clubs", path="")
first.add_namespace(ns, path="")
first.add_namespace(ns, "/ignored")
second.add_namespace(ns, "/teams")
built = second.namespace("bays")
second.add_namespace(built, "/ignored")
@ns.route("/one")
class One(Resource):
    def get(self): pass
@built.route("/two")
class Two(Resource):
    def get(self): pass
` });
    expect(sig(files)).toEqual(["GET /v1/clubs/one One.get app.py:13", "GET /v2/bays/two Two.get app.py:16"]);
    expect(rows(files).map((r) => r.aliases)).toEqual([["/v2/teams/one"], undefined]);
  });

  it("finds a view class imported under another name, a package's own included", async () => {
    expect(sig(await analyze({
      "league/app.py": `
from flask import Flask
from flask_restful import Api
from league.views import Match as GameView, CarView
from league import views as v
app = Flask(__name__)
api = Api(app)
app.add_url_rule("/games", view_func=GameView.as_view("games"))
app.add_url_rule("/cars", view_func=CarView.as_view("cars"))
api.add_resource(v.CarView, "/v")
`,
      "league/other.py": `
class Match:
    def delete(self): pass
`,
      "league/views/__init__.py": `
from .match import Match
from .cars import Cars as CarView
`,
      "league/views/match.py": `
from flask.views import MethodView
class Match(MethodView):
    def get(self): pass
`,
      "league/views/cars.py": `
from flask.views import MethodView
class Cars(MethodView):
    def put(self): pass
`,
    }))).toEqual([
      "GET /games Match.get league/views/match.py:4",
      "PUT /cars Cars.put league/views/cars.py:4",
      "PUT /v Cars.put league/views/cars.py:4",
    ]);
  });

  it("each function's own import names its blueprint", async () => {
    const view = (name: string) => `
from flask import Blueprint
bp = Blueprint("${name}", __name__, url_prefix="/old")
@bp.route("/view")
class ${name}(MethodView):
    def get(self): pass
@bp.route("/x")
def ${name}_x(): pass
`;
    expect(sig(await analyze({
      "league/clubs.py": view("Clubs"),
      "league/cars.py": view("Cars"),
      "league/app.py": `
def clubs(app):
    from league.clubs import bp
    app.register_blueprint(bp, url_prefix="/v1/clubs")
def others(app):
    from league.cars import bp
    app.register_blueprint(bp, url_prefix="/v1/cars")
    from league.kits import bp
    app.register_blueprint(bp, url_prefix="/v1/kits")
try:
    from league.fast import bays
except ImportError:
    from league.slow import bays
app.register_blueprint(bays, url_prefix="/v1/bays")
`,
      "league/kits.py": view("Kits"),
      "league/fast.py": view("Fast").replaceAll("bp", "bays").split("@bays.route(\"/x")[0]!,
      "league/slow.py": view("Slow").replaceAll("bp", "bays").split("@bays.route(\"/x")[0]!,
    })).filter((s) => !s.includes(" mount "))).toEqual([
      "GET /old/view Fast.get league/fast.py:6",
      "GET /old/view Slow.get league/slow.py:6",
      "GET /v1/cars/view Cars.get league/cars.py:6",
      "GET /v1/cars/x Cars_x league/cars.py:7",
      "GET /v1/clubs/view Clubs.get league/clubs.py:6",
      "GET /v1/clubs/x Clubs_x league/clubs.py:7",
      "GET /v1/kits/view Kits.get league/kits.py:6",
      "GET /v1/kits/x Kits_x league/kits.py:7",
    ]);
  });

  it("two classes on one inherited verb each keep their route, also over a base of a shared library", async () => {
    const service = (name: string) => `
from flask_restful import Api
from common.health import HealthBase
api = Api(app)
class ${name}(HealthBase): pass
api.add_resource(${name}, "/health")
`;
    const files = await analyze({
      "clubs/app.py": service("ClubHealth"),
      "cars/app.py": service("CarHealth"),
      "common/health.py": `
class HealthBase(Resource):
    def get(self): pass
`,
    }, (file) => file.split("/")[0]!);
    expect(rows(files).map((r) => `${r.path} ${r.handler} ${r.owner} ${r.file}:${r.line}`)).toEqual([
      "/health HealthBase.get ClubHealth clubs/app.py:6",
      "/health HealthBase.get CarHealth cars/app.py:6",
    ]);
    const together = await analyze({ "clubs/app.py": service("ClubHealth"), "cars/app.py": service("CarHealth"), "common/health.py": `
class HealthBase(Resource):
    def get(self): pass
` });
    expect(rows(together).map((r) => r.owner)).toEqual(["ClubHealth", "CarHealth"]);
  });

  it("add_resource of a container that is no API is no route", async () => {
    expect(await one(`
@registry.resource("club")
class Club:
    def get(self): pass
class ClubTable:
    def get(self): pass
container.add_resource(ClubTable, "club-table")
container.add_resource(Session, "db")
api.add_resource(ClubTable, "/clubs")
`)).toEqual(["GET /clubs ClubTable.get"]);
  });

  it("verbs written another way: assigned, under a condition, HEAD beside GET, on_get; a class nobody can read", async () => {
    expect(await one(`
class Trophy(MethodView):
    get = make_view("trophy")
    post = staticmethod(show)
    put = None
class Bay(MethodView):
    if FEATURE:
        def get(self): pass
    def put(self): pass
app.add_url_rule("/trophy", view_func=Trophy.as_view("trophy"))
app.add_url_rule("/bay", view_func=Bay.as_view("bay"))
app.add_url_rule("/head", view_func=Bay.as_view("head"), methods=["GET", "HEAD"])
@api.route("/clubs")
class Club:
    def on_get(self, req, resp): pass
@api.route("/unread")
class Unread:
    def handle(self): pass
`)).toEqual([
      "GET /bay Bay.get", "GET /clubs Club.on_get", "GET /head Bay.get", "GET /trophy Trophy.get",
      "HEAD /head Bay.get", "POST /trophy Trophy.post", "PUT /bay Bay.put", "null /unread Unread",
    ]);
  });

  it("method_decorators guard every verb as a list, one verb each as a dictionary", async () => {
    const files = await analyze({ "app.py": `
api = Api(app)
class Club(Resource):
    method_decorators = [login_required]
    def get(self): pass
class Car(Resource):
    method_decorators = {"post": [admin_required]}
    def get(self): pass
    def post(self): pass
api.add_resource(Club, "/clubs")
api.add_resource(Car, "/cars")
` });
    expect(rows(files).map((r) => `${r.httpMethod} ${r.path} ${r.middleware.join()}`).sort()).toEqual(["GET /cars ", "GET /clubs login_required", "POST /cars admin_required"]);
  });
});

describe("the prefix of a Flask blueprint's function routes", () => {
  it("a prefix at the registration replaces the blueprint's own, in another file or in its own", async () => {
    const files = await analyze({
      "league/kits.py": `
from flask import Blueprint
bp = Blueprint("kits", __name__, url_prefix="/kits")
@bp.route("/info")
def info(): pass
kept = Blueprint("kept", __name__, url_prefix="/kept")
@kept.get("/one")
def one(): pass
`,
      "league/bays.py": `
from flask import Blueprint
bp = Blueprint("bays", __name__, url_prefix="/old")
@bp.route("bays")
def bays(): pass
bp.add_url_rule("/lifts", view_func=lifts)
`,
      "league/app.py": `
from .kits import bp as kits_bp
from .bays import bp as bays_bp
def create_app(app):
    app.register_blueprint(url_prefix="/garage", blueprint=bays_bp)
`,
      "league/single.py": `
from flask import Blueprint, Flask
app = Flask(__name__)
v1 = Blueprint("v1", __name__, url_prefix="/none")
@v1.route("/cars")
def cars(): pass
@app.route("/plain")
def plain(): pass
app.register_blueprint(v1, url_prefix="/v1")
app.register_blueprint(v1, name="again", url_prefix="/latest")
`,
    });
    expect(sig(files)).toEqual([
      "GET /garage/bays bays league/bays.py:4",
      "GET /garage/lifts lifts league/bays.py:6",
      "GET /kept/one one league/kits.py:7",
      "GET /kits/info info league/kits.py:4",
      "GET /latest/cars cars league/single.py:5",
      "GET /plain plain league/single.py:7",
      "GET /v1/cars cars league/single.py:5",
    ]);
  });

  it("reaches a blueprint through a package's re-export, a module attribute and a constant of another module", async () => {
    const bp = (name: string) => `
from flask import Blueprint
${name}_bp = Blueprint("${name}", __name__, url_prefix="/old")
@${name}_bp.route("/<int:id>")
def ${name}_one(id): pass
`;
    const files = await analyze({
      "league/clubs/__init__.py": "from .views import clubs_bp\n",
      "league/clubs/views.py": bp("clubs"),
      "league/cars.py": bp("cars"),
      "league/kits.py": bp("kits"),
      "league/paths.py": `KITS = "/v1/kits"\n`,
      "league/app.py": `
from league.clubs import clubs_bp
from league.kits import kits_bp
from league.paths import KITS
import league.cars
app.register_blueprint(clubs_bp, url_prefix="/clubs")
app.register_blueprint(league.cars.cars_bp, url_prefix="/cars")
app.register_blueprint(kits_bp, url_prefix=KITS)
`,
    });
    expect(sig(files)).toEqual([
      "GET /cars/<int:id> cars_one league/cars.py:4",
      "GET /clubs/<int:id> clubs_one league/clubs/views.py:4",
      "GET /v1/kits/<int:id> kits_one league/kits.py:4",
    ]);
  });

  it("a prefix no file states leaves the routes as their file writes them", async () => {
    const files = await analyze({
      "league/clubs.py": `
from flask import Blueprint
bp = Blueprint("clubs", __name__, url_prefix="/clubs")
@bp.route("/<id>")
def club(id): pass
`,
      "league/app.py": `
from league.clubs import bp as clubs_bp
from flask import Blueprint
app.register_blueprint(clubs_bp, url_prefix=f"{settings.ROOT}/clubs")
one = Blueprint("one", __name__, url_prefix="/one")
two = Blueprint("two", __name__)
@one.route("/x")
def one_x(): pass
@two.route("/x")
def two_x(): pass
app.register_blueprint(one, url_prefix=prefix)
app.register_blueprint(two, url_prefix=prefix or "/two")
`,
    });
    expect(sig(files).filter((s) => !s.includes(" mount "))).toEqual([
      "GET /clubs/<id> club league/clubs.py:4",
      "GET /one/x one_x league/app.py:7",
      "GET /x two_x league/app.py:9",
    ]);
  });

  it("several modules on one blueprint they import take its prefix, an enum's member included", async () => {
    const files = await analyze({
      "league/paths.py": `
from enum import Enum
class Paths(str, Enum):
    CLUBS = "/api/v2/clubs"
`,
      "league/clubs/bp.py": `
from flask import Blueprint
from league.paths import Paths
bp = Blueprint("clubs", __name__, url_prefix=Paths.CLUBS.value)
`,
      "league/clubs/players.py": `
from .bp import bp
@bp.route("/<id>/players", methods=["GET", "POST"])
def players(id): pass
@bp.route("")
def clubs(): pass
`,
      "league/app.py": `
from .clubs.bp import bp as clubs_bp
from .clubs import players
app.register_blueprint(clubs_bp)
`,
    });
    expect(sig(files)).toEqual([
      "GET /api/v2/clubs clubs league/clubs/players.py:5",
      "GET /api/v2/clubs/<id>/players players league/clubs/players.py:3",
      "POST /api/v2/clubs/<id>/players players league/clubs/players.py:3",
    ]);
  });

  it("a nested blueprint, two blueprints of one file, a rule without a slash and its local path", async () => {
    const files = await analyze({
      "league/kid.py": `
from flask import Blueprint
kid = Blueprint("kid", __name__, url_prefix="/kid")
@kid.route("/f")
def f(): pass
`,
      "league/parent.py": `
from flask import Blueprint
from league.kid import kid
parent = Blueprint("parent", __name__, url_prefix="/parent")
parent.register_blueprint(kid)
`,
      "league/ops.py": `
from flask import Blueprint
ops = Blueprint("ops", __name__)
bays = Blueprint("bays", __name__)
@ops.route("healthz")
def healthz(): pass
@bays.route("/lift")
def lift(): pass
`,
      "league/app.py": `
from league.parent import parent
from league.ops import ops, bays
app.register_blueprint(parent, url_prefix="/v1")
app.register_blueprint(ops, url_prefix="/ops")
app.register_blueprint(bays, url_prefix="/bays")
`,
    });
    expect(sig(files)).toEqual([
      "GET /bays/lift lift league/ops.py:7",
      "GET /ops/healthz healthz league/ops.py:5",
      "GET /v1/kid/f f league/kid.py:4",
    ]);
    expect(rows(files).map((r) => r.localPath)).toEqual(["/kid/f", "/healthz", "/lift"]);
  });
});
