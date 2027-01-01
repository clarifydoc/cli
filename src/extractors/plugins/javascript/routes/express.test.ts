import { describe, it, expect } from "vitest";
import "../../../registry.js"; // side effect: registers tree-sitter grammars
import { parseSource } from "../../../../parsers/parser-manager.js";
import { isRoutePath, extractExpressRoutes, applyRouterLevelGuards, regexRoutePaths } from "./express.js";
import type { RouteInfo } from "../../../../types/analysis.js";

/**
 * Guards the path-shape filter that stops `.get()`-shaped calls that aren't
 * routes from leaking into the inbound-routes table. Regression: a jQuery
 * plugin's `options.get('minSpotColor')` and Cypress `cy.get('button')` were
 * reported as `GET <string>` endpoints.
 */
describe("isRoutePath", () => {
  it.each(["/", "/players", "/players/:id", "/api/v1/cars", "*", "/*", "/players/${id}"])(
    "accepts route-shaped path %j",
    (p) => expect(isRoutePath(p)).toBe(true),
  );

  it.each([
    "minSpotColor", // jquery.sparkline options.get(...)
    "numberFormatter",
    "button", // Cypress cy.get(...)
    "input[name=player]",
    ".multiselect__tags",
    "etag", // res.get('etag')
    "content-type",
    "",
  ])("rejects non-route string %j", (p) => expect(isRoutePath(p)).toBe(false));
});

/**
 * Regression: a hand-written API client (`clubApiClient.get('/x', { params })`)
 * was extracted as an inbound API route — the receiver denylist can't enumerate
 * every client name (`clubApiClient`, `licenseApiClient`, …). Real routes
 * carry a handler; outbound client calls carry only a URL + optional config.
 */
async function routesOf(src: string): Promise<string[]> {
  const tree = await parseSource(src, "typescript" as any, "C.ts");
  const routes: RouteInfo[] = [];
  extractExpressRoutes(tree.rootNode, routes);
  return routes.map((r) => `${r.httpMethod} ${r.path}`);
}

describe("Express routes — handler gating", () => {
  it("does NOT treat an HTTP-client call as a route (no handler)", async () => {
    const routes = await routesOf(
      `const res = await clubApiClient.get('/access-report/roles/' + roleId + '/holders', { params: { page } });
       await clubApiClient.post('/access-report/permission-set/holders', body);
       await apiClient.delete(\`/owners/\${id}\`);`,
    );
    expect(routes).toEqual([]);
  });

  it("still extracts real Express routes (function and identifier handlers)", async () => {
    const routes = await routesOf(
      `app.get('/players', (req, res) => res.json([]));
       router.post('/players', createPlayer);
       app.get('/players/:id', auth, getPlayer);`,
    );
    expect(routes).toContain("GET /players");
    expect(routes).toContain("POST /players");
    expect(routes).toContain("GET /players/:id");
    expect(routes).toHaveLength(3);
  });
});

async function fullRoutesOf(src: string): Promise<RouteInfo[]> {
  const tree = await parseSource(src, "typescript" as any, "routes.ts");
  const routes: RouteInfo[] = [];
  extractExpressRoutes(tree.rootNode, routes);
  return routes;
}

/**
 * Regression: with `router.get('/', requireAuth, async (req, res) => …)` the
 * guard became the `handler` and `middleware` stayed empty. The last argument
 * is the handler; everything before it is middleware.
 */
describe("Express routes — middleware, handler and auth", () => {
  it("keeps guards out of handler for an inline function and derives auth", async () => {
    const [r] = await fullRoutesOf(
      `router.get('/', requireAuth, authorize('admin'), passport.authenticate('jwt', { session: false }), validate(schema), async (req, res) => res.json([]));`,
    );
    expect(r!.handler).toBeNull();
    expect(r!.middleware).toEqual([
      "requireAuth",
      "authorize('admin')",
      "passport.authenticate('jwt', { session: false })",
      "validate(schema)",
    ]);
    expect(r!.auth).toEqual({
      policies: ["requireAuth"],
      roles: ["admin"],
      schemes: ["jwt"],
      anonymous: false,
      inherited: false,
    });
  });

  it("takes an identifier last argument as the handler with the rest as middleware", async () => {
    const [r] = await fullRoutesOf(`router.post('/players', auth.required, upload.single('avatar'), createPlayer);`);
    expect(r!.handler).toBe("createPlayer");
    expect(r!.middleware).toEqual(["auth.required", "upload.single('avatar')"]);
    expect(r!.auth?.policies).toEqual(["auth.required"]);
    // Declared elsewhere: params come from the project-level join, not here.
    expect(r!.params).toBeUndefined();
  });

  it("flattens a middleware array and leaves non-auth middleware out of auth", async () => {
    const [r] = await fullRoutesOf(`app.get('/x', [cors(), express.json()], handler);`);
    expect(r!.middleware).toEqual(["cors()", "express.json()"]);
    expect(r!.auth).toBeUndefined();
  });

  it("applies a router-level use(guard) declared earlier to later routes on that receiver only", async () => {
    const routes = await fullRoutesOf(
      `router.get('/before', (req, res) => {});
       router.use(express.json());
       router.use(ensureLoggedIn);
       app.use(cors());
       router.get('/after', (req, res) => {});
       router.post('/after', requireRole('editor'), (req, res) => {});
       app.get('/other', (req, res) => {});`,
    );
    const by = (m: string, p: string) => routes.find((r) => r.httpMethod === m && r.path === p)!;
    expect(by("GET", "/before").auth).toBeUndefined();
    expect(by("GET", "/after").middleware).toEqual(["ensureLoggedIn"]);
    expect(by("GET", "/after").auth).toEqual({
      policies: ["ensureLoggedIn"], roles: [], schemes: [], anonymous: false, inherited: true,
    });
    expect(by("POST", "/after").middleware).toEqual(["ensureLoggedIn", "requireRole('editor')"]);
    expect(by("POST", "/after").auth?.roles).toEqual(["editor"]);
    expect(by("POST", "/after").auth?.inherited).toBe(false);
    expect(by("GET", "/other").auth).toBeUndefined();
  });
});

describe("Express routes — inline handler params", () => {
  it("reads path tokens and request accesses from the handler body", async () => {
    const [r] = await fullRoutesOf(
      `router.put('/players/:id/games/:gameId', upload.single('cover'), async (req: AuthRequest, res: Response) => {
         const { title, tags = [] } = req.body;
         const page = req.query.page;
         const token = req.headers.authorization;
         const key = req.get('x-api-key');
         await update(Number(req.params.id), req.body);
         if (req.file) {}
       });`,
    );
    expect(r!.params).toEqual([
      { name: "id", type: null, binding: "route", inferred: true },
      { name: "gameid", type: null, binding: "route", inferred: true },
      { name: "title", type: null, binding: "body", inferred: true },
      { name: "tags", type: null, binding: "body", inferred: true },
      { name: "page", type: null, binding: "query", inferred: true },
      { name: "authorization", type: null, binding: "header", inferred: true },
      { name: "x-api-key", type: null, binding: "header", inferred: true },
      { name: "body", type: null, binding: "body", inferred: true },
      { name: "file", type: null, binding: "form", inferred: true },
      { name: "cover", type: null, binding: "form", inferred: true },
    ]);
  });

  it("follows Koa's ctx.request.body and ctx.params", async () => {
    const [r] = await fullRoutesOf(
      `router.post('/items/:id', async (ctx) => { const { name } = ctx.request.body; ctx.body = ctx.params.id + ctx.query.q; });`,
    );
    expect(r!.params).toEqual([
      { name: "id", type: null, binding: "route", inferred: true },
      { name: "name", type: null, binding: "body", inferred: true },
      { name: "q", type: null, binding: "query", inferred: true },
    ]);
  });

  it("omits params when the handler reads nothing and the path has no tokens", async () => {
    const [r] = await fullRoutesOf(`app.get('/health', (req, res) => res.json({ ok: true }));`);
    expect(r!.params).toBeUndefined();
  });
});

describe("Express routes — wrapped handlers", () => {
  it("reads the function an async/error adapter wraps", async () => {
    const routes = await fullRoutesOf(`
      app.get('/a', asyncHandler(async (req, res) => { res.json(await svc.list()); }));
      app.post('/b', requireAuth, catchAsync(createBall));
      app.get('/c', wrap(ctrl.show));
      app.get('/d', passport.authenticate('jwt'));`);
    expect(routes.map((r) => `${r.httpMethod} ${r.path} ${r.handler ?? "<inline>"}`)).toEqual([
      "GET /a <inline>",
      "POST /b createBall",
      "GET /c ctrl.show",
    ]);
    expect(routes[0]!.calls.map((c) => c.name)).toContain("svc.list");
    expect(routes[1]!.middleware).toEqual(["requireAuth"]);
  });
});

describe("Express routes — routers mounted in their own file", () => {
  it("prefixes a local router's routes and drops the mount row", async () => {
    const routes = await fullRoutesOf(`
      const app = express();
      const api = express.Router();
      const admin = express.Router();
      api.get('/players', listPlayers);
      api.post('/players', createPlayer);
      admin.delete('/players/:id', removePlayer);
      api.use('/admin', requireAdmin, admin);
      app.use('/api', api);
      app.get('/health', (req, res) => res.send('ok'));`);
    expect(routes.map((r) => `${r.httpMethod} ${r.path}`).sort()).toEqual([
      "DELETE /api/admin/players/:id",
      "GET /api/players",
      "GET /health",
      "POST /api/players",
    ]);
    const del = routes.find((r) => r.httpMethod === "DELETE")!;
    expect(del.middleware).toEqual(["requireAdmin"]);
    expect(del.auth?.inherited).toBe(true);
  });

  it("leaves a mount of an imported router for the project pass", async () => {
    const routes = await fullRoutesOf(`import players from './players'; app.use('/players', players); app.get('/x', h);`);
    expect(routes.filter((r) => r.mount).map((r) => r.path)).toEqual(["/players"]);
  });

  it("names the enclosing function on app.get and app.use inside registerOld", async () => {
    const routes = await fullRoutesOf(`
      function registerClubs(app) { app.get("/clubs", (req, res) => res.json([])); }
      function registerOld(app) {
        app.get("/legacy", (req, res) => res.json([]));
        app.use("/api/v2/old", old);
      }
      app.get("/health", (req, res) => res.send("ok"));
    `);
    const named = Object.fromEntries(routes.map((r) => [`${r.httpMethod ?? "USE"} ${r.path}`, r.declaredIn]));
    expect(named).toMatchObject({
      "GET /clubs": "registerClubs",
      "GET /legacy": "registerOld",
      "USE /api/v2/old": "registerOld",
      "GET /health": undefined,
    });
  });
});

describe("Express routes — routers mounted in a circle and many times over", () => {
  const head = "const app = express();\n";

  it("a router used on itself, and two used on each other, keep their routes", async () => {
    const own = await fullRoutesOf(`${head}const clubs = Router();\nclubs.use("/clubs", checkSeason, clubs);\nclubs.get("/list", list);`);
    expect(own.filter((r) => !r.mount).map((r) => r.path)).toEqual(["/list"]);
    const alone = await fullRoutesOf(`${head}app.use("/clubs", store, app);\napp.get("/clubs/list", list);`);
    expect(alone.filter((r) => !r.mount).map((r) => [r.path, r.middlewareCalls])).toEqual([["/clubs/list", ["store"]]]);
    const both = await fullRoutesOf(`${head}const clubs = Router(), cars = Router();\nclubs.get("/one", list);\ncars.get("/two", list);\nclubs.use("/cars", cars);\ncars.use("/clubs", clubs);`);
    expect(both.map((r) => r.path)).toEqual(["/cars/clubs/one", "/cars/two"]);
  });

  it("the ways to one router are followed up to 4,096", async () => {
    // Each of the routers in a row is mounted twice on the next: one more doubles the ways.
    const row = (n: number) => {
      const routers = Array.from({ length: n }, (_, i) => `r${i + 1}.use("/a", r${i}); r${i + 1}.use("/b", r${i});`);
      return fullRoutesOf(`${head}r0.get("/clubs", list);\n${routers.join("\n")}`);
    };
    expect(await row(11)).toHaveLength(2048);
    const full = await row(12);
    expect(full).toHaveLength(4096);
    expect(full.at(-1)!.path).toBe(`${"/b".repeat(12)}/clubs`);
    const more = await row(30);
    expect(more).toHaveLength(4096);
    expect(more[1]!.path).toBe(`/b${"/a".repeat(29)}/clubs`);
    // 17 ways to a router that is mounted 241 times are 4,097.
    const uneven = `${head}${Array.from({ length: 17 }, (_, i) => `cups.use("/m${i}", clubs);`).join("\n")}\n${Array.from({ length: 241 }, (_, i) => `app.use("/q${i}", cups);`).join("\n")}`;
    const paths = (await fullRoutesOf(`${head}clubs.get("/list", list);\n${uneven}`)).map((r) => r.path);
    expect([paths.length, paths.at(-1)]).toEqual([4096, "/q239/m16/list"]);
  });

  it("a row of 8,000 routers, each mounted on the next, is followed to its end", async () => {
    const row = Array.from({ length: 8000 }, (_, i) => `r${i + 1}.use("/a", r${i});`).join("\n");
    expect((await fullRoutesOf(`${head}r0.get("/clubs", list);\n${row}`)).map((r) => r.path)).toEqual([`${"/a".repeat(8000)}/clubs`]);
  });
});

describe("Express routes — a router that only mounts routers", () => {
  it("composes the whole chain", async () => {
    const routes = await fullRoutesOf(`
      const app = express(); const apiRouter = express.Router(); const playersRouter = express.Router();
      playersRouter.get('/:id', (req, res) => res.json({}));
      apiRouter.use('/players', playersRouter);
      app.use('/api/v1', apiRouter);`);
    expect(routes.map((r) => `${r.httpMethod} ${r.path}`)).toEqual(["GET /api/v1/players/:id"]);
  });
});

describe("Express routes — a client building a URL is no route", () => {
  it("refuses a path whose holes compute a value, keeps one mounted under a base constant", async () => {
    const out = await routesOf(`import * as api from '../../api'
const kit = () => api.get(\`/api/clubs/\${encodeURIComponent(club.slug)}/kits/\${kitMeta.id}\`, queryKey[1].state)
router.get(\`/\${SEASON}/clubs\`, listClubs)`);
    expect(out).toEqual(["GET /${SEASON}/clubs"]);
  });
});

describe("Express routes with a regex path", () => {
  it.each([
    ["^\\/clubs\\/([^/]+)\\/?$", ["/clubs/:param"]],
    ["^\\/(clubs|leagues)(\\/|$)", ["/clubs/*", "/leagues/*"]],
    ["^\\/api\\/([^/]+)\\/([^/]+)\\/?(squad)?$", ["/api/:param/:param/*"]],
    ["^\\/kits\\.json$", ["/kits.json"]],
    ["\\/clubs\\/\\d+", []],
    ["^.*$", []],
  ])("reads %s", (pattern, paths) => expect(regexRoutePaths(pattern)).toEqual(paths));

  it("registers each path of a regex route", async () => {
    const src = `app.get(/^\\/(clubs|leagues)(\\/|$)/, (req, res) => res.sendFile(indexHtml));\napp.use(/^\\/old/, legacy);`;
    const tree = await parseSource(src, "javascript" as never, "server.js");
    const routes: RouteInfo[] = [];
    extractExpressRoutes(tree.rootNode, routes);
    expect(routes.map((r) => `${r.httpMethod} ${r.path}`)).toEqual(["GET /clubs/*", "GET /leagues/*"]);
  });
});

describe("Hono prefixes", () => {
  it("composes `app.route(path, sub)` in one file and a `basePath` on the instance", async () => {
    const tree = await parseSource(
      `import { Hono } from 'hono'
const clubs = new Hono()
clubs.get('/', (c) => c.json([]))
clubs.post('/:id/sign', (c) => c.json({}))
const app = new Hono().basePath('/api')
app.route('/clubs', clubs)
app.get('/health', (c) => c.text('ok'))
const v2 = app.basePath('/v2')
v2.get('/cars', (c) => c.json([]))`,
      "typescript" as any,
      "C.ts",
    );
    const routes: RouteInfo[] = [];
    extractExpressRoutes(tree.rootNode, routes);
    applyRouterLevelGuards(tree.rootNode, routes);
    expect(routes.map((r) => `${r.httpMethod} ${r.path}`).sort()).toEqual(["GET /api/clubs", "GET /api/health", "GET /api/v2/cars", "POST /api/clubs/:id/sign"]);
  });

  it("composes registrations chained on one expression: `new Hono().basePath(…).get(…)`, `.route(…)`, `app.basePath(…).get(…)`", async () => {
    const via = async (src: string) => {
      const tree = await parseSource(src, "typescript" as any, "C.ts");
      const routes: RouteInfo[] = [];
      extractExpressRoutes(tree.rootNode, routes);
      applyRouterLevelGuards(tree.rootNode, routes);
      return routes.map((r) => `${r.httpMethod} ${r.path}`).sort();
    };
    expect(await via(`import { Hono } from 'hono'
const app = new Hono().basePath('/api').get('/x', (c) => c.text('')).post('/y', (c) => c.text(''))`)).toEqual(["GET /api/x", "POST /api/y"]);
    expect(await via(`import { Hono } from 'hono'
export default new Hono().basePath('/api').get('/x', (c) => c.text(''))`)).toEqual(["GET /api/x"]);
    expect(await via(`import { Hono } from 'hono'
const clubs = new Hono().get('/', (c) => c.json([])).post('/', (c) => c.json([]))
const app = new Hono().route('/clubs', clubs).get('/health', (c) => c.text(''))`)).toEqual(["GET /clubs", "GET /health", "POST /clubs"]);
    expect(await via(`import { Hono } from 'hono'
const app = new Hono()
app.basePath('/v1').get('/cars', (c) => c.text(''))`)).toEqual(["GET /v1/cars"]);
  });

  it("leaves Express's chained `router.route(path)` alone", async () => {
    expect(await routesOf(`const router = express.Router();
router.route('/clubs', clubs)
app.get('/x', (req, res) => res.send(''))`)).toEqual(["GET /x"]);
  });
});

describe("Middleware mounted at a path covers only that path", () => {
  const byPath = async (src: string) => Object.fromEntries((await fullRoutesOf(src)).map((r) => [r.path, r]));

  it("applies use('/admin', mw) to routes under /admin, never to /administrator or /open", async () => {
    const r = await byPath(`app.use('/admin', requireAuth);
app.get('/admin/players', listPlayers);
app.get('/administrator/x', listPlayers);
app.get('/open/cars', listCars);`);
    expect(r["/admin/players"]!.middleware).toEqual(["requireAuth"]);
    expect(r["/admin/players"]!.auth?.policies).toEqual(["requireAuth"]);
    expect(r["/administrator/x"]!.middleware).toEqual([]);
    expect(r["/open/cars"]!.middleware).toEqual([]);
    expect(r["/open/cars"]!.auth).toBeUndefined();
    expect(r["/open/cars"]!.middlewareCalls).toBeUndefined();
  });

  it("reads a Hono glob path and keeps a path-less use for every later route", async () => {
    const r = await byPath(`app.use('/admin/*', basicAuth({ username: 'a' }));
app.use(logger);
app.get('/admin/players', (c) => c.json([]));
app.get('/open/cars', (c) => c.json([]));`);
    expect(r["/admin/players"]!.auth?.policies).toEqual(["basicAuth"]);
    expect(r["/open/cars"]!.auth).toBeUndefined();
    expect(r["/open/cars"]!.middlewareCalls).toEqual(["logger"]);
  });

  it("does not hand a router mounted at a path to a route outside it", async () => {
    const r = await byPath(`clubsRouter.use('/v2/clubs/:clubId', playersRouter);
clubsRouter.get('/clubs', listClubs);`);
    expect(r["/clubs"]!.middlewareCalls).toBeUndefined();
  });

  it("keeps a guard on the mount row of a router whose routes sit under the guarded path", async () => {
    const r = await byPath(`app.use('/api/admin', requireAuth);
app.use('/api', leagueRouter);`);
    expect(r["/api"]!.middleware).toEqual(["requireAuth"]);
    expect(r["/api"]!.auth?.policies).toEqual(["requireAuth"]);
  });

  it("keeps a guard whose name ends in Routes, which is no router", async () => {
    const r = await byPath(`app.use('/garage', protectRoutes);
app.use('/pit', secureRoutes);
app.get('/garage/cars', listCars);
app.get('/pit/tyres', listTyres);`);
    expect(r["/garage/cars"]!.middleware).toEqual(["protectRoutes"]);
    expect(r["/garage/cars"]!.auth?.policies).toEqual(["protectRoutes"]);
    expect(r["/pit/tyres"]!.middlewareCalls).toEqual(["secureRoutes"]);
  });

  it("reads an imported router named for auth as a mount, never as a guard", async () => {
    const r = await byPath(`import clubAuthRouter from './routes/club-auth';
app.use('/auth', clubAuthRouter);
app.get('/cars', listCars);`);
    expect(r["/cars"]!.middleware).toEqual([]);
    expect(r["/cars"]!.auth).toBeUndefined();
  });

  it("does not hand a scoped guard to a root route", async () => {
    const routes = await fullRoutesOf(`app.use('/admin', requireAuth);
app.get('/', home);
app.get('/admin/players', listPlayers);`);
    const home = routes.find((r) => r.path === "/" && !r.mount)!;
    expect(home.middleware).toEqual([]);
    expect(home.auth).toBeUndefined();
    expect(routes.find((r) => r.path === "/admin/players")!.middleware).toEqual(["requireAuth"]);
  });

  it("keeps a scoped guard on a router from another file mounted at the root: its routes may sit under the guarded path", async () => {
    const routes = await fullRoutesOf(`import publicRouter from './routes/public';
app.use('/admin', requireAuth);
app.get('/', home);
app.use('/', publicRouter);`);
    const mountRow = routes.find((r) => r.mount && r.handler === "publicRouter")!;
    expect(mountRow.middleware).toEqual(["requireAuth"]);
    expect(mountRow.auth?.policies).toEqual(["requireAuth"]);
    expect(routes.find((r) => r.path === "/" && !r.mount)!.auth).toBeUndefined();
  });

  it("scopes a guard against a route mounted under a path-less root mount", async () => {
    const r = await byPath(`app.use('/admin', requireAuth);
app.use('/', ownerRouter);
ownerRouter.get('/cars', listCars);
ownerRouter.get('/admin/players', listPlayers);`);
    expect(r["/cars"]!.middleware).toEqual([]);
    expect(r["/admin/players"]!.middleware).toEqual(["requireAuth"]);
  });

  it("reads a route of a mounted router under its mount path, not as written, against a guard on the outer app", async () => {
    const r = await byPath(`app.use('/admin', requireAuth);
const api = express.Router();
api.get('/admin/cars', listCars);
app.use('/api', api);
const panel = express.Router();
panel.get('/cars', listCars);
app.use('/admin', panel);`);
    expect(r["/api/admin/cars"]!.middleware).toEqual([]);
    expect(r["/api/admin/cars"]!.auth).toBeUndefined();
    expect(r["/admin/cars"]!.middleware).toEqual(["requireAuth"]);
  });

  it("covers a route written under a parameter segment", async () => {
    const r = await byPath(`app.use('/clubs/:clubId', loadClub);
app.get('/clubs/:clubId/players', listPlayers);
app.get('/cars', listCars);`);
    expect(r["/clubs/:clubId/players"]!.middlewareCalls).toEqual(["loadClub"]);
    expect(r["/cars"]!.middlewareCalls).toBeUndefined();
  });
});
