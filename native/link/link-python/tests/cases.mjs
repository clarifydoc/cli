import { dispatchWorlds } from "./dispatch.mjs";
import { FILES } from "../../link-plugins/tests/answers.mjs";
import { SERVICE_CLASSES } from "../../link-plugins/tests/service-classes.mjs";
import { SHARED_TYPES, TUPLES } from "../../link-plugins/tests/written-types.mjs";

/** `.pyw` is of no language by its ending alone. */
const at = (...paths) => paths.map((path) => ({ path, language: path.endsWith(".js") ? "javascript" : "python" }));

const files = at(
  ...["manage.py", "clubs/__init__.py", "clubs/models.py", "clubs/views.py", "clubs/admin/__init__.py", "clubs/admin/forms.py", "clubs/tests/test_models.py"],
  ...["league/base.py", "league/window.pyw", "league/cup.pyi", "calendar/__init__.py", "calendar/days.py", "league/json.py", "küche/pan.py", "season/2026_start.py"],
  "notes.js", "clubs/models.js",
);

/** The code of the project below directories that no path around the importing file leads to. */
const roots = at(
  ...["src/league/models.py", "src/league/kit/__init__.py", "src/league/kit/pads.py", "src/cup/seed.py", "apps/one/cup/seed.py", "e2e/seed.py", "e2e/league.py", "league/cup.py"],
  ...["src/deep/league/cup/tie.py", "xleague/cup/tie.py", "models.py", "src/two/__init__.py"],
);

const SOURCES = [
  ...["clubs", "clubs.models", "clubs.models.Club", "clubs.admin", "clubs.admin.forms", "league", "league.base", "league.window", "league.cup", "models", "admin.forms", "test_models"],
  ...["calendar", "calendar.days", "json", "json.decoder", "os", "os.path", "asyncio", "__future__", "_thread", "Json"],
  ...["küche.pan", "season.2026_start", "2026_start", "clubs..models", "clubs.", "clubs models", "clubs/models", "clubs-models", "clubs.models\n", "", "@league"],
  ...[".", "..", "...", "....", ".models", "..models", "..base", "...clubs.models", ".admin", ".admin.forms", "..league.window", "....clubs.models", ".küche", "..calendar"],
];
const NAMES = [null, "", "models", "Club", "forms", "admin", "base", "days"];
const ELSEWHERE = [
  ...["league.models", "league.kit", "league.kit.pads", "league.kit.Pad", "cup.seed", "league.cup", "league.cup.tie", "cup.tie", "models", "seed", "two", "src.league.models", "deep.league.cup.tie"],
  ...["league.2026", ".league.models", "league..models", "none.models"],
];

const PACKAGES = [
  ...["django.db.models", "django", "Django", "typing_extensions", "yaml", "PIL", "PIL.Image", "pil", "cv2", "sklearn.svm", "bs4", "dotenv", "google", "google.cloud", "google.cloud.storage", "google.protobuf.message"],
  ...["google.auth", "attr", "attrs", "jwt", "zope.interface", "ruamel.yaml", "", ".", ".models", "..models", "league-kit", "league.kit", "Küche.pan", "a_b.c_d", "a.b_c", "psycopg2.extras", "mpl_toolkits.mplot3d", "serial", "Crypto.Cipher"],
];

const PYTHON = files.map((file) => file.path).filter((path) => !path.endsWith(".js"));

export const worlds = [
  { files, ask: [["resolveImport", PYTHON, SOURCES, NAMES], ["resolveImportByFiles", PYTHON, [...SOURCES, "/clubs", "/models"], NAMES], ["standardImport", PYTHON, SOURCES]] },
  { files: roots, ask: [["resolveImport", FILES, ELSEWHERE, [null, "models", "pads", "seed", "Tie"]], ["resolveImportByFiles", FILES, ELSEWHERE, [null, "pads"]]] },
  { files: at("league.py"), ask: [["importKey", ["pypi"], PACKAGES], ["standardImport", FILES, ["tomllib", "distutils", "distutils.core", "zoneinfo", "Queue", "queue", "sys.", "league"]]] },
  { files: [{ path: "kits.py" }], ask: [["collectionElementOf", ["python"], SHARED_TYPES, [null]], ["tupleElementsOf", ["python"], TUPLES]] },
  { files: [{ path: "Keepers.py", classes: SERVICE_CLASSES }], ask: [["grpcServiceOf", FILES]] },
  {
    // Functions that make the application, by the calls in them, and near misses.
    files: [{
      path: "app.py",
      functions: [["Flask"], ["flask.Flask"], ["log", "fastapi.FastAPI"], ["Quart"], ["Sanic"], ["connexion.FlaskApp"], ["connexion.App"], ["App"], ["league.connexion.App"], ["FlaskForm"], ["Flask.run"], ["flask"], []].map((calls) => ({ name: "create_app", calls })),
    }],
    ask: [["keepUncalledRoutes", FILES]],
  },
  ...dispatchWorlds,
];
