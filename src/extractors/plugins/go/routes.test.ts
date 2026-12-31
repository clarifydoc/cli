import { describe, it, expect } from "vitest";
import { extractGoRoutes } from "./routes.js";
import type { RouteFact } from "../../../types/analysis.js";
import { ROUTER_CALL, type RouterCall } from "../shared/router-functions.js";
import { extractGoDataSources, normalizeRawStrings } from "./data-sources.js";

/**
 * Go route extraction previously covered only Go 1.22 "VERB /path" patterns
 * and ALL-CAPS gin/echo verbs with a named handler — chi/fiber (Title-case),
 * gorilla `.Methods(...)`, and every group/subrouter prefix were dropped, so
 * gin's `players.GET("", h)` behind two groups never joined a client call.
 */
const lines = (src: string) => src.split("\n");

describe("Go routes: gin's other registrations (real-repo FP)", () => {
  it("reads Match, Any and Handle, paths behind a base helper or ending in a variable", () => {
    const routes = extractGoRoutes(lines(`
func registerRoutes(router *gin.Engine, conf *config.Config) {
	router.GET(conf.BaseUri("/livez"), Livez)
	share := router.Group(conf.BaseUri("/s"))
	share.GET("/:token", ShareToken)
}

func BatchFixturesEdit(router *gin.RouterGroup) {
	router.Match([]string{http.MethodPut, http.MethodPost}, "/batch/fixtures/edit", EditFixtures)
	router.Any("/echo", Echo)
	router.Handle(http.MethodGet, "/standings", Standings)
	router.GET("/folders/"+root, SearchFolders)
}
`));
    expect(routes.map((r) => `${r.httpMethod ?? "*"} ${r.path} ${r.handler}`)).toEqual([
      "GET /livez Livez",
      "GET /s/:token ShareToken",
      "PUT /batch/fixtures/edit EditFixtures",
      "POST /batch/fixtures/edit EditFixtures",
      "* /echo Echo",
      "GET /standings Standings",
      "GET /folders/{root} SearchFolders",
    ]);
  });
});

describe("Go routes: gin/echo groups", () => {
  it("composes chained Group prefixes onto ALL-CAPS verbs", () => {
    const routes = extractGoRoutes(lines(`
r := gin.Default()
api := r.Group("/api")
v1 := api.Group("/v1")
v1.GET("/players", handlers.ListPlayers)
v1.POST("/players", handlers.CreatePlayer)
r.GET("/health", healthCheck)
`));
    expect(routes.map((r) => `${r.httpMethod} ${r.path}`)).toEqual([
      "GET /api/v1/players",
      "POST /api/v1/players",
      "GET /health",
    ]);
    expect(routes[0]!.handler).toBe("handlers.ListPlayers");
  });
});

describe("Go routes: chi", () => {
  it("stacks Route(...) block prefixes and reads Title-case verbs", () => {
    const routes = extractGoRoutes(lines(`
r := chi.NewRouter()
r.Route("/api", func(r chi.Router) {
	r.Get("/health", health)
	r.Route("/players", func(r chi.Router) {
		r.Get("/", listPlayers)
		r.Post("/", createPlayer)
		r.Get("/{id}", getPlayer)
	})
})
r.Get("/version", version)
`));
    expect(routes.map((r) => `${r.httpMethod} ${r.path}`)).toEqual([
      "GET /api/health",
      "GET /api/players",
      "POST /api/players",
      "GET /api/players/{id}",
      "GET /version",
    ]);
  });

  it("scopes a Route(...) closure written on one line to its own registrations", () => {
    const routes = extractGoRoutes(lines(`
r := chi.NewRouter()
r.Route("/api/v2", func(r chi.Router) {
	r.Get("/matches", listMatches)
	r.Route("/clubs", func(r chi.Router) { r.Post("/", createClub) })
	r.Group(func(r chi.Router) { r.Use(requireReferee); r.Delete("/fixtures/{id}", dropFixture) })
	r.Get("/clubs-table", clubsTable)
})
r.Get("/health", health)
`));
    expect(routes.map((r) => `${r.httpMethod} ${r.path} ${r.handler}`)).toEqual([
      "GET /api/v2/matches listMatches",
      "POST /api/v2/clubs createClub",
      "DELETE /api/v2/fixtures/{id} dropFixture",
      "GET /api/v2/clubs-table clubsTable",
      "GET /health health",
    ]);
    // A guard used inside the one-line block stays in it.
    expect(routes.find((r) => r.handler === "dropFixture")!.middleware).toEqual(["requireReferee"]);
    expect(routes.find((r) => r.handler === "clubsTable")!.middleware).toEqual([]);
  });

  it("gives a one-line block's prefix only to what the line registers inside it", () => {
    const routes = extractGoRoutes(lines(`
r := chi.NewRouter()
r.Route("/garage", func(r chi.Router) {
	r.Get("/cars", listCars); r.Route("/vans", func(r chi.Router) { r.Get("/", listVans) })
	r.Get("/bikes", listBikes)
})
`));
    expect(routes.map((r) => `${r.httpMethod} ${r.path} ${r.handler}`)).toEqual([
      "GET /garage/cars listCars",
      "GET /garage/bikes listBikes",
    ]);
  });

  it("keeps a Use written before a one-line block on the enclosing block", () => {
    const routes = extractGoRoutes(lines(`
r := chi.NewRouter()
r.Route("/league", func(r chi.Router) {
	r.Use(requireAuth); r.Group(func(r chi.Router) { r.Get("/inner", innerTable) })
	r.Get("/table", leagueTable)
})
r.Get("/health", health)
`));
    expect(routes.map((r) => `${r.httpMethod} ${r.path} [${r.middleware.join(",")}]`)).toEqual([
      "GET /league/inner [requireAuth]",
      "GET /league/table [requireAuth]",
      "GET /health []",
    ]);
  });

  it("mounts a router under a one-line block's prefix", () => {
    const facts: RouteFact[] = [];
    extractGoRoutes(lines(`
func Routes() *chi.Mux {
	r := chi.NewRouter()
	r.Route("/cup", func(r chi.Router) { r.Mount("/fixtures", fixtureRoutes()) })
	return r
}
`), facts);
    const calls = facts.filter((f) => f.kind === ROUTER_CALL).map((f) => (f.data as RouterCall).prefix);
    expect(calls).toEqual(["/cup/fixtures"]);
  });

  it("reads no route in a one-line Group whose closure takes no router", () => {
    const routes = extractGoRoutes(lines(`
r := chi.NewRouter()
sf.Group(func() { cache.Get("clubs", nil) })
r.Get("/health", health)
`));
    expect(routes.map((r) => `${r.httpMethod} ${r.path}`)).toEqual(["GET /health"]);
  });
});

describe("Go routes: gorilla mux", () => {
  it("expands .Methods(...) and applies PathPrefix subrouters", () => {
    const routes = extractGoRoutes(lines(`
r := mux.NewRouter()
s := r.PathPrefix("/api").Subrouter()
s.HandleFunc("/players", ListPlayers).Methods("GET")
s.HandleFunc("/players", CreatePlayer).Methods("POST", "PUT")
r.HandleFunc("/legacy", LegacyHandler)
`));
    expect(routes.map((r) => `${r.httpMethod} ${r.path}`)).toEqual([
      "GET /api/players",
      "POST /api/players",
      "PUT /api/players",
      "null /legacy",
    ]);
    expect(routes[3]!.httpMethod).toBeNull(); // no Methods constraint = all verbs
  });

  it("reads a path under a deployment base (`baseUrl+\"/x\"`) and net/http method constants", () => {
    const routes = extractGoRoutes(lines(`
r := mux.NewRouter()
r.HandleFunc(baseUrl+"/", svc.homeHandler).Methods(http.MethodGet, http.MethodHead)
r.HandleFunc(baseUrl+"/garage/empty", svc.emptyGarageHandler).Methods(http.MethodPost)
r.HandleFunc(cfg.Base + "/part/{id}", svc.partHandler).Methods("GET")
r.HandleFunc(prefix(x)+"/no", h)
`));
    expect(routes.map((r) => `${r.httpMethod} ${r.path} ${r.handler}`)).toEqual([
      "GET / svc.homeHandler",
      "HEAD / svc.homeHandler",
      "POST /garage/empty svc.emptyGarageHandler",
      "GET /part/{id} svc.partHandler",
    ]);
  });
});

describe("Go routes: net/http + fiber", () => {
  it("keeps Go 1.22 pattern strings and reads fiber Title verbs with groups", () => {
    const routes = extractGoRoutes(lines(`
mux.HandleFunc("GET /api/players/{id}", h.GetPlayer)
app := fiber.New()
grp := app.Group("/api")
grp.Get("/cars/:id", getCar)
`));
    expect(routes.map((r) => `${r.httpMethod} ${r.path}`)).toEqual([
      "GET /api/players/{id}",
      "GET /api/cars/:id",
    ]);
  });
});

describe("Go routes: middleware and auth", () => {
  it("inherits r.Use / Group guards in line order and reads inline guards on the registration", () => {
    const routes = extractGoRoutes(lines(`
r := gin.Default()
r.Use(gin.Logger(), gin.Recovery())
r.GET("/health", handler.Health)
api := r.Group("/api")
api.Use(middleware.JWTAuth(secret))
api.GET("/me", handler.Me)
admin := r.Group("/admin", AuthRequired())
admin.DELETE("/parts/:id", handler.DeletePart)
admin.POST("/parts", RequireRole("admin", "editor"), handler.CreatePart)
`));
    const byPath = Object.fromEntries(routes.map((r) => [`${r.httpMethod} ${r.path}`, r]));
    expect(byPath["GET /health"]!.middleware).toEqual(["gin.Logger()", "gin.Recovery()"]);
    expect(byPath["GET /health"]!.auth).toBeUndefined(); // plain middleware says nothing about auth
    expect(byPath["GET /api/me"]!.middleware).toEqual(["gin.Logger()", "gin.Recovery()", "middleware.JWTAuth(secret)"]);
    expect(byPath["GET /api/me"]!.auth).toEqual({
      policies: [], roles: [], schemes: ["middleware.JWTAuth"], anonymous: false, inherited: true,
    });
    expect(byPath["DELETE /admin/parts/:id"]!.auth).toEqual({
      policies: ["AuthRequired"], roles: [], schemes: [], anonymous: false, inherited: true,
    });
    expect(byPath["DELETE /admin/parts/:id"]!.handler).toBe("handler.DeletePart");
    const post = byPath["POST /admin/parts"]!;
    expect(post.handler).toBe("handler.CreatePart");
    expect(post.middleware).toEqual(["gin.Logger()", "gin.Recovery()", "AuthRequired()", 'RequireRole("admin", "editor")']);
    expect(post.auth).toEqual({
      policies: ["AuthRequired"], roles: ["admin", "editor"], schemes: [], anonymous: false, inherited: false,
    });
  });

  it("scopes chi block Use to the block and reads With(...) and handler wrappers", () => {
    const routes = extractGoRoutes(lines(`
r := chi.NewRouter()
r.Use(middleware.Logger)
r.Route("/api", func(r chi.Router) {
	r.Use(jwtauth.Verifier(tokenAuth), jwtauth.Authenticator)
	r.Get("/me", me)
	r.With(RequireAdmin).Delete("/players/{id}", deletePlayer)
})
r.Get("/version", version)
r.Method("GET", "/metrics", promhttp.Handler())
mux.Handle("GET /secure", auth(http.HandlerFunc(secure)))
`));
    const byPath = Object.fromEntries(routes.map((r) => [`${r.httpMethod} ${r.path}`, r]));
    expect(byPath["GET /api/me"]!.middleware).toEqual(["middleware.Logger", "jwtauth.Verifier(tokenAuth)", "jwtauth.Authenticator"]);
    expect(byPath["GET /api/me"]!.auth!.schemes).toEqual(["jwtauth.Verifier", "jwtauth.Authenticator"]);
    expect(byPath["DELETE /api/players/{id}"]!.auth).toEqual({
      policies: ["RequireAdmin"], roles: [], schemes: ["jwtauth.Verifier", "jwtauth.Authenticator"], anonymous: false, inherited: false,
    });
    // Block-scoped Use does not leak past the block.
    expect(byPath["GET /version"]!.middleware).toEqual(["middleware.Logger"]);
    expect(byPath["GET /version"]!.auth).toBeUndefined();
    expect(byPath["GET /metrics"]!.handler).toBeNull(); // promhttp.Handler() is a value, not a name
    expect(byPath["GET /secure"]!.handler).toBe("secure");
    expect(byPath["GET /secure"]!.middleware).toEqual(["auth(http.HandlerFunc(secure))"]);
    expect(byPath["GET /secure"]!.auth!.policies).toEqual(["auth"]);
  });

  it("does not mistake single-argument Get calls or client requests for routes", () => {
    const routes = extractGoRoutes(lines(`
v := c.Get("player")
resp, _ := http.Get("/internal/cars")
q := r.URL.Query().Get("q")
`));
    expect(routes).toEqual([]);
  });
});

describe("Go data sources", () => {
  it("normalizes backtick raw SQL into per-line quoted fragments", () => {
    const norm = normalizeRawStrings('q := `SELECT id\nFROM players\nWHERE active = 1`');
    expect(norm.split("\n")).toEqual([
      'q := "SELECT id"',
      '"FROM players"',
      '"WHERE active = 1"',
    ]);
  });

  it("extracts the table from multi-line backtick SQL (entity set)", () => {
    const s = extractGoDataSources(lines(`
func (r *Repo) List(ctx context.Context) ([]Player, error) {
	rows, err := r.db.Query(\`
		SELECT id, name, email
		FROM players
		WHERE active = 1\`)
	return scan(rows), err
}
`));
    expect(s.some((d) => d.kind === "database" && d.entity === "players")).toBe(true);
  });

  it("captures GORM verbs (entity from struct literal), HTTP clients, env and MQ", () => {
    const s = extractGoDataSources(lines(`
db.Model(&Player{}).Where("age > ?", 18).Find(&players)
resp, _ := http.Get("https://api.example.com/items")
req, _ := http.NewRequest("POST", "/internal/cars", body)
token := os.Getenv("API_TOKEN")
ch.PublishWithContext(ctx, "cars", key, false, false, msg)
msgs, _ := ch.Consume("cars-queue", "", true, false, false, false, nil)
`));
    expect(s.some((d) => d.kind === "database" && d.entity === "Player")).toBe(true);
    // A struct literal of another package names its type too.
    expect(extractGoDataSources(lines(`db.Delete(&entity.Referee{})`)).map((d) => d.entity)).toEqual(["Referee"]);
    expect(s.some((d) => d.kind === "api-call" && d.name === "GET" && d.target === "https://api.example.com/items")).toBe(true);
    expect(s.some((d) => d.kind === "api-call" && d.name === "POST" && d.target === "/internal/cars")).toBe(true);
    expect(s.some((d) => d.kind === "env" && d.target === "API_TOKEN")).toBe(true);
    expect(s.some((d) => d.kind === "queue-publish" && d.target === "cars")).toBe(true);
    expect(s.some((d) => d.kind === "queue-consume" && d.target === "cars-queue")).toBe(true);
  });

  it("reads no HTTP request from a cache client's Get / Delete (real-repo FP)", () => {
    const api = (src: string) => extractGoDataSources(lines(src)).filter((d) => d.kind === "api-call").map((d) => `${d.name} ${d.target}`);
    expect(api(`
import "github.com/bradfitz/gomemcache/memcache"
func (c *MemcacheCache) Get(key string) (string, bool) {
	item, err := c.client.Get(key)
	_ = c.client.Delete(key)
}`)).toEqual([]);
    expect(api(`
func (c *RedisCache) Get(ctx context.Context, key string) string {
	v, _ := c.client.Get(ctx, key).Result()
	resp, _ := httpClient.Get(scoreURL)
	other, _ := c.client.Get("https://league.example.com/table")
}`)).toEqual(["GET null", "GET https://league.example.com/table"]);
  });

  it("names an AMQP destination by the default exchange's routing key, a constant or a declared queue", () => {
    const s = extractGoDataSources(lines(`
const transfersQueue = "transfers"

func run(ch *amqp.Channel) {
	q, err := ch.QueueDeclare(transfersQueue, true, false, false, false, nil)
	ch.Publish("", "injuries", false, false, msg)
	ch.PublishWithContext(ctx, "", q.Name, false, false, msg)
	msgs, _ := ch.Consume(q.Name, "", true, false, false, false, nil)
	nc.Publish(transfersQueue, data)
}
`));
    expect(s.filter((d) => d.kind === "queue-publish").map((d) => d.target)).toEqual(["injuries", "transfers", "transfers"]);
    expect(s.filter((d) => d.kind === "queue-consume").map((d) => d.target)).toEqual(["transfers"]);
  });

  it("reads a request made with its context first (real-repo FP)", () => {
    const s = extractGoDataSources(lines(`
req, _ := http.NewRequestWithContext(ctx, http.MethodPut, "https://garage.example.com/cars", body)
req2, _ := http.NewRequestWithContext(r.Context(), "DELETE", "/internal/cars", nil)
req3, _ := http.NewRequestWithContext(ctx, "POST", cs.garageAddr+"/get-quote", bytes.NewBuffer(body))
`));
    expect(s.filter((d) => d.kind === "api-call").map((d) => `${d.name} ${d.target}`)).toEqual([
      "PUT https://garage.example.com/cars",
      "DELETE /internal/cars",
      "POST ${cs.garageAddr}/get-quote",
    ]);
  });

  it("reads a sarama producer message as a publish to its topic", () => {
    const s = extractGoDataSources(lines(`
msg := sarama.ProducerMessage{
	Topic: "fixtures",
	Value: sarama.ByteEncoder(body),
}
producer.Input() <- &msg
`));
    expect(s.filter((d) => d.kind === "queue-publish").map((d) => `${d.target} @${d.line}`)).toEqual(["fixtures @2"]);
  });

  it("does not misread prose or non-DB receivers", () => {
    const s = extractGoDataSources(lines(`
log.Println("Select a file from the list")
cache.Find(&results)
`));
    expect(s.filter((d) => d.kind === "database")).toEqual([]);
  });
});

describe("Go routes: inline closures", () => {
  it("gives the one closure a function registers its own calls, never that function as handler", async () => {
    // `main` also migrates and prunes: anchored there, the route reached every table `main` touches.
    const { goSpec } = await import("./index.js");
    const src = `func main() {
	db.Exec("DELETE FROM fixtures WHERE played_at < now()")
	router.GET("/clubs/:uid", func(c *gin.Context) {
		club, err := query.ClubByUID(c.Param("uid"))
		c.JSON(http.StatusOK, club)
	})
	router.POST("/clubs", CreateClub)
}`;
    const routes = goSpec.extractRoutes!(lines(src), [], "cmd/main.go", [], []);
    expect(routes.map((r) => `${r.httpMethod} ${r.path} -> ${r.handler} [${r.calls.map((c) => c.name).join(", ")}]`)).toEqual([
      "GET /clubs/:uid -> null [query.ClubByUID, c.Param, c.JSON]",
      "POST /clubs -> CreateClub []",
    ]);
  });
});

describe("Go routes: several closures in one registering function", () => {
  it("gives each closure route its own body's calls, not the registering function as handler (real-repo FP)", async () => {
    const { goSpec } = await import("./index.js");
    const src = `func registerLeagueRoutes(m *web.Router) {
	m.Get("/change-password", func(ctx *context.Context) {
		ctx.Redirect(setting.AppSubURL + "/club/settings")
	})
	m.Group("/scout", func() {
		m.Get("", func(ctx *context.Context) {
			ctx.Redirect(setting.AppSubURL + "/scout/players")
		})
		m.Get("/players", scout.Players)
		m.Get("/fixtures", func(ctx *context.Context) {
			if fixtures.Disabled() {
				ctx.NotFound(nil)
			}
		}, scout.Fixtures)
		m.Get("/stadiums", func(ctx *context.Context) {
			if stadium.Disabled() {
				ctx.NotFound(nil)
				return
			}
			scout.Stadiums(ctx)
		})
	})
}`;
    const routes = goSpec.extractRoutes!(lines(src), [], "routers/web/web.go", [], []);
    const view = routes.map((r) => `${r.httpMethod} ${r.path} -> ${r.handler} [${r.calls.map((c) => c.name).join(", ")}]`);
    expect(view).toEqual([
      "GET /change-password -> null [ctx.Redirect]",
      "GET /scout -> null [ctx.Redirect]",
      "GET /scout/players -> scout.Players []",
      "GET /scout/fixtures -> scout.Fixtures []",
      "GET /scout/stadiums -> null [stadium.Disabled, ctx.NotFound, scout.Stadiums]",
    ]);
  });

  it("takes what follows the closure in its statement, and leaves the next statement to the function that registers it", async () => {
    const { goSpec } = await import("./index.js");
    const src = `func register(r *gin.Engine) {
	r.GET("/clubs", func(c *gin.Context) { clubs.List(c) }); warmUp()
	r.GET("/players", func(c *gin.Context) {
		players.List(c)
		players.Count(c) }).Bind(Quiet("a;)}"), limit(1)); refresh()
	if open { r.GET("/cups", func(c *gin.Context) { cups.List(c) }) } else { shut() }
	huma.Get(api, "/cars", func(ctx context.Context, in *In) (*Out, error) {
		return cars.List(ctx) }); polish()
}`;
    const routes = goSpec.extractRoutes!(lines(src), [], "web/routes.go", [], []);
    expect(routes.map((r) => `${r.path} [${r.calls.map((c) => c.name).join(", ")}]`)).toEqual(["/clubs [clubs.List]", "/players [players.List, players.Count, Quiet, limit]", "/cups [cups.List]", "/cars [cars.List]"]);
  });

  it("keeps what follows the closure when it is handed a function or a conversion", async () => {
    const { goSpec } = await import("./index.js");
    const src = `func register(r *Router) {
	r.Get("/clubs", func(c Ctx) { find(c) }).Bind(func(c Ctx) { audit(c) }, []byte(key(1))); stop()
}`;
    const routes = goSpec.extractRoutes!(lines(src), [], "web/routes.go", [], []);
    expect(routes.map((r) => r.calls.map((c) => c.name))).toEqual([["find", "audit", "key"]]);
  });

  it("reads a closure of any length to its end, and one that never closes no further than the next function", async () => {
    const { goSpec } = await import("./index.js");
    const src = `func registerTransfers(m *web.Router) {
	m.Post("/transfers", func(ctx *context.Context) {
${"\t\tctx.Note()\n".repeat(600)}		transfers.Sign(ctx)
	})
	m.Get("/broken", func(ctx *context.Context) {
}
func Later() {
	clubs.List()
}`;
    const routes = goSpec.extractRoutes!(lines(src), [], "routers/web/web.go", [], []);
    expect(routes[0]!.calls.map((c) => c.name)).toContain("transfers.Sign");
    expect(routes[1]!.calls.map((c) => c.name)).toEqual([]);
  });

  it("ends a closure at its own brace, whatever a string or a comment in it holds, in time linear in the function", async () => {
    const { goSpec } = await import("./index.js");
    const route = (n: number) => `	r.GET("/clubs/${n}", func(c *gin.Context) {
		if strings.HasPrefix(c.Query("name"), "{") { // an open {
			clubs.Find${n}(c)
		}
	})
`;
    const src = (count: number) => `func register(r *gin.Engine) {\n${Array.from({ length: count }, (_, n) => route(n)).join("")}}`;
    const calls = goSpec.extractRoutes!(lines(src(2)), [], "web/routes.go", [], []).map((r) => r.calls.map((c) => c.name).filter((c) => c.startsWith("clubs.")));
    expect(calls).toEqual([["clubs.Find0"], ["clubs.Find1"]]);
    const start = performance.now();
    expect(goSpec.extractRoutes!(lines(src(6000)), [], "web/routes.go", [], [])).toHaveLength(6000);
    expect(performance.now() - start).toBeLessThan(5000);
  });

  it("reads a switch for a feature as no check of the caller", () => {
    const route = extractGoRoutes(lines(`func register(m *web.Router) {
	m.Group("/clubs", func() {
		m.Get("/kits", clubs.Kits)
	}, badgeAuthEnabled)
	m.Group("/players", func() {
		m.Get("/kits", clubs.Kits)
	}, requireSessionEnabled)
}`));
    expect(route.map((r) => r.auth?.policies)).toEqual([undefined, ["requireSessionEnabled"]]);
  });
});

describe("a router built by groups of closures (real-repo shape)", () => {
  it("composes Group prefixes and reads Combo chains, verb-first Methods, empty and suffix paths (real-repo FP: ~98 of ~1,420 routes right)", () => {
    const src = `func registerWebRoutes(m *web.Router) {
	m.Group("/league/settings", func() {
		m.Get("", setting.Profile)
		m.Post("/update_preferences", setting.UpdatePreferences)
		m.Combo("/club").Get(setting.Club).
			Post(web.Bind(forms.ClubForm{}), setting.ClubPost)
		m.Group("/players", func() {
			m.Get("", setting.Players)
			m.Post("/{id}/transfer", setting.Transfer)
		})
	}, reqSignIn)
	m.Group("/{clubname}", func() {
		m.Get(".rss", feed.ClubRSS)
	})
	m.Methods("GET, POST", "/scout/userinfo", auth.ScoutInfo)
}`;
    const routes = extractGoRoutes(src.split("\n")).map((r) => `${r.httpMethod} ${r.path} ${r.handler}`);
    expect(routes).toEqual([
      "GET /league/settings setting.Profile",
      "POST /league/settings/update_preferences setting.UpdatePreferences",
      "GET /league/settings/club setting.Club",
      "POST /league/settings/club setting.ClubPost",
      "GET /league/settings/players setting.Players",
      "POST /league/settings/players/{id}/transfer setting.Transfer",
      "GET /{clubname}.rss feed.ClubRSS",
      "GET /scout/userinfo auth.ScoutInfo",
      "POST /scout/userinfo auth.ScoutInfo",
    ]);
  });
});

describe("Go routes: gorilla route builders and constant prefixes", () => {
  it("reads Methods().Path().Handler() chains, across lines too", () => {
    const routes = extractGoRoutes(lines(`
func main() {
	r := mux.NewRouter()
	r.Methods("POST").Path("/matches/{id}/goals").HandlerFunc(addGoal)
	r.Path("/players/{id}").
		Methods("GET", http.MethodPut).
		Handler(http.HandlerFunc(playerHandler))
}`));
    expect(routes.map((r) => `${r.httpMethod} ${r.path} ${r.handler}`)).toEqual([
      "POST /matches/{id}/goals addGoal",
      "GET /players/{id} playerHandler",
      "PUT /players/{id} playerHandler",
    ]);
  });

  it("puts a string constant the file declares in front of the path, where a base the deployment sets stays out", () => {
    const routes = extractGoRoutes(lines(`
const apiBase = "/league"

const (
	clubsPath = "/clubs"
)

func main() {
	r := mux.NewRouter()
	r.HandleFunc(apiBase+"/matches", listMatches).Methods("GET")
	r.HandleFunc(clubsPath, listClubs)
	r.HandleFunc(cfg.BasePath+"/cups", listCups)
	api := r.PathPrefix(apiBase).Subrouter()
	api.HandleFunc("/table", table)
}`));
    expect(routes.map((r) => r.path)).toEqual(["/league/matches", "/clubs", "/cups", "/league/table"]);
  });
});

describe("Go route handler receivers built for one type", () => {
  it("names the types the receiver's function fields return", () => {
    const src = `func registerAPIRoutes(a *echo.Group) {
	clubHandler := &handler.WebHandler{
		EmptyStruct: func() handler.CObject {
			return &models.Club{}
		},
	}
	a.GET("/clubs", clubHandler.ReadAllWeb)
	a.GET("/health", health.Check)
}

func other(a *echo.Group) {
	a.GET("/clubs/:club", clubHandler.ReadOneWeb)
}`;
    const routes = extractGoRoutes(src.split("\n"));
    expect(routes.map((r) => `${r.path} ${r.handlerTypes?.join(",") ?? "-"}`)).toEqual(["/clubs models.Club", "/health -", "/clubs/:club -"]);
  });
});

describe("Go in-process event bus keyed by event type", () => {
  it("publishes the type a dispatch builds and consumes it in the listener's Handle", () => {
    const src = `package models

func CreateMatch(s *xorm.Session, m *Match) error {
	events.DispatchOnCommit(s, &MatchCreatedEvent{
		Match: m,
	})
	return events.Dispatch(&league.MatchPlayedEvent{Match: m})
}

func Replay(event Event) error {
	return events.Dispatch(event)
}

type NotifyClub struct{}

func (n *NotifyClub) Handle(msg *message.Message) error { return nil }

func RegisterListeners() {
	events.RegisterListener((&MatchCreatedEvent{}).Name(), &NotifyClub{})
	events.RegisterListener((&MatchPlayedEvent{}).Name(), &ElsewhereListener{})
}`;
    const rows = extractGoDataSources(src.split("\n")).filter((d) => d.name.startsWith("Event:"));
    expect(rows.map((d) => `${d.kind} ${d.target} ${d.handler ?? "-"} @${d.line}`)).toEqual([
      "queue-publish MatchCreatedEvent - @4",
      "queue-publish MatchPlayedEvent - @7",
      // A listener this file does not declare names no handler: no row.
      "queue-consume MatchCreatedEvent NotifyClub.Handle @19",
    ]);
  });
});

describe("Go: an interpreter's generated symbol table (real-repo FP)", () => {
  it("is refused, its wrapper structs mirroring every interface of another package", async () => {
    const { goMeta } = await import("./meta.js");
    const table = `// Code generated by 'yaegi extract example.com/league/xorm'. DO NOT EDIT.

package yaegi_symbols

func init() {}

type _example_com_league_xorm_Session struct{ WSum func() int }

func (W _example_com_league_xorm_Session) Sum() int { return W.WSum() }
`;
    expect(goMeta.preprocess!(table, "pkg/yaegi_symbols/xorm.go")).toEqual({ skip: "generated interpreter symbol table (yaegi extract)" });
    expect(goMeta.preprocess!("// Code generated by protoc-gen-go. DO NOT EDIT.\npackage pb\n", "pkg/pb/club.pb.go")).toBeNull();
  });
});

describe("Go requests whose URL a local builds from a receiver's field (real-repo FP)", () => {
  it("names the field by the receiver's type, for the project's module values to fill", () => {
    const rows = extractGoDataSources(lines(`package main

func (fe *frontendServer) scoutHandler(w http.ResponseWriter, r *http.Request) {
	url := "http://" + fe.scoutSvcAddr
	req, err := http.NewRequest(http.MethodPost, url, r.Body)
}

func kitInfo(id string) {
	url := kitServiceUrl + "/" + id
	resp, err := http.Get(url)
}
`)).filter((d) => d.kind === "api-call");
    expect(rows.map((d) => `${d.name} ${d.target}`)).toEqual([
      "POST http://${frontendServer.scoutSvcAddr}",
      "GET ${kitServiceUrl}/${id}",
    ]);
  });
});

describe("Go routes: a client request is never a route", () => {
  it("leaves net/http's helpers and a *Client receiver to the data sources, keeping the router's own registration", () => {
    const src = lines(`
import (
	"net/http"
	"github.com/gin-gonic/gin"
)

func notifyLeague(base string) error {
	_, err := http.Post(base+"/v1/clubs", "application/json", nil)
	return err
}

func fetchFixtures(apiClient *http.Client) {
	apiClient.Get("/v1/fixtures")
}

func main() {
	r := gin.Default()
	v1 := r.Group("/v1")
	v1.POST("/clubs", createClub)
}
`);
    expect(extractGoRoutes(src).map((r) => `${r.httpMethod} ${r.path} ${r.handler}`)).toEqual(["POST /v1/clubs createClub"]);
    const calls = extractGoDataSources(src).filter((d) => d.kind === "api-call");
    expect(calls.map((c) => `${c.name} ${c.target}`)).toContain("POST ${base}/v1/clubs");
  });

  it("still reads a router variable named like a client", () => {
    const routes = extractGoRoutes(lines(`
func Register(apiClient *gin.RouterGroup) {
	apiClient.GET("/garages", ListGarages)
}
`));
    expect(routes.map((r) => `${r.httpMethod} ${r.path}`)).toEqual(["GET /garages"]);
  });
});

describe("Go routes: a group's relative path and ServeMux host patterns", () => {
  it("joins a path without a leading slash as its framework does: echo glues it, gin inserts the slash", () => {
    const body = `
func main() {
	api := e.Group("/api")
	u := api.Group("/users")
	u.GET("s", h.list)
	u.GET("/:id", h.one)
	u.GET("", h.list)
}
`;
    const paths = (imp: string) => extractGoRoutes(lines(`import "${imp}"\n${body}`)).map((r) => r.path);
    expect(paths("github.com/labstack/echo/v4")).toEqual(["/api/userss", "/api/users/:id", "/api/users"]);
    expect(paths("github.com/gin-gonic/gin")).toEqual(["/api/users/s", "/api/users/:id", "/api/users"]);
  });

  it("drops the host of a Go 1.22 pattern, keeps the method, and reads a host pattern without one as every verb", () => {
    const routes = extractGoRoutes(lines(`
func main() {
	mux.HandleFunc("GET api.league.example/clubs/{id}", h.one)
	mux.HandleFunc("api.league.example/players", h.list)
	mux.HandleFunc("POST /matches", h.list)
	mux.HandleFunc("DELETE   localhost:8080/matches/{id}", h.one)
	mux.HandleFunc("not.a.route", h.list)
}
`));
    expect(routes.map((r) => `${r.httpMethod ?? "*"} ${r.path}`)).toEqual([
      "GET /clubs/{id}",
      "* /players",
      "POST /matches",
      "DELETE /matches/{id}",
    ]);
  });
});

describe("Go routes: a path built by concatenation with values (real-repo FP)", () => {
  it("keeps the route with a placeholder segment per value, and still drops a configured base", () => {
    const routes = extractGoRoutes(lines(`
func (w *LeagueWeb) Register(g *echo.Group) {
	season := w.Season()
	g.GET("/"+season.Name()+"/table", w.Table)
	g.POST("/"+season.Name()+"/fixtures/"+id, w.Fixture)
	g.GET(baseUrl+"/standings", w.Standings)
}
`));
    expect(routes.map((r) => `${r.httpMethod} ${r.path}`)).toEqual([
      "GET /{Name}/table",
      "POST /{Name}/fixtures/{id}",
      "GET /standings",
    ]);
  });

  it("states a value read from a method call as fixed by the registering function, and no other name", () => {
    const routes = extractGoRoutes(lines(`
const clubIDPath = ":id"

func (w *LeagueWeb) Register(r chi.Router) {
	r.Get("/import/"+w.Name()+"/state", w.State)
	r.Get("/leagues/{Name}", w.League)
	r.Get("/clubs/"+clubIDPath, w.Club)
	r.Get("/clubs/"+params.ClubID+"/squad", w.Squad)
	r.Get("/clubs/"+kind+"/table", w.Table)
}

var setup = func(r chi.Router) {
	r.Get("/export/"+web.Name()+"/state", exportState)
}
`));
    expect(routes.map((r) => [r.path, r.registrar, r.registrarHoles?.map((h) => h.hole).join()])).toEqual([
      ["/import/{Name}/state", "LeagueWeb.Register", "{Name}"],
      ["/leagues/{Name}", undefined, undefined],
      ["/clubs/{clubIDPath}", undefined, undefined],
      ["/clubs/{ClubID}/squad", undefined, undefined],
      ["/clubs/{kind}/table", undefined, undefined],
      ["/export/{Name}/state", undefined, undefined],
    ]);
  });
});

describe("Go routes: the handler's place is the router's (real-repo FP)", () => {
  const show = (src: string) => extractGoRoutes(lines(src)).map((r) => `${r.httpMethod} ${r.path} -> ${r.handler} [${r.middleware.join(", ")}]`);

  it("takes Echo's handler first and the rest as middleware, a middleware that is a method value too", () => {
    expect(show(`
import "github.com/labstack/echo/v4"

func main() {
	e := echo.New()
	e.GET("/clubs/:club/players/:n", h.ReadPlayer, ResolveClub())
	e.GET("/players/:id", h.ReadPlayer, h.Auth)
	api := e.Group("/api/v2", h.Auth)
	api.POST("/players", h.CreatePlayer, ResolveClub())
	api.PUT("/players/:id/transfer", h.TransferPlayer,
		ResolveClub(),
	)
	e.Match([]string{"GET", "HEAD"}, "/table", h.Table, h.Auth)
	e.GET("/fixtures", func(c echo.Context) error {
		return c.NoContent(200)
	}, h.Auth)
}

func registerTransfers(g *echo.Group) {
	g.PATCH("/transfers/:id", h.TransferPlayer, h.Auth)
}
`)).toEqual([
      "GET /clubs/:club/players/:n -> h.ReadPlayer [ResolveClub()]",
      "GET /players/:id -> h.ReadPlayer [h.Auth]",
      "POST /api/v2/players -> h.CreatePlayer [h.Auth, ResolveClub()]",
      "PUT /api/v2/players/:id/transfer -> h.TransferPlayer [h.Auth, ResolveClub()]",
      "GET /table -> h.Table [h.Auth]",
      "HEAD /table -> h.Table [h.Auth]",
      // An inline closure is Echo's handler; what follows its close is middleware.
      "GET /fixtures -> null [h.Auth]",
      "PATCH /transfers/:id -> h.TransferPlayer [h.Auth]",
    ]);
  });

  it("keeps gin's and fiber's handler last, and reads each router by its own type in a file importing both", () => {
    expect(show(`
import "github.com/gin-gonic/gin"

func main() {
	r := gin.Default()
	r.GET("/garages/:id", h.Auth, h.ReadGarage)
	r.GET("/fixtures", func(c *gin.Context) {
		c.Status(200)
	}, h.Fixtures)
}
`)).toEqual([
      "GET /garages/:id -> h.ReadGarage [h.Auth]",
      "GET /fixtures -> h.Fixtures []",
    ]);
    expect(show(`
import (
	"github.com/gin-gonic/gin"
	"github.com/labstack/echo/v4"
)

func serve(e *echo.Echo, r *gin.Engine) {
	e.GET("/cars/:id", h.ReadCar, h.Auth)
	r.GET("/cars/:id", h.Auth, h.ReadCar)
	g := e.Group("/garage")
	g.DELETE("/cars/:id", h.SellCar, h.Auth)
	s.router.GET("/cars", h.Auth, h.ListCars)
}
`)).toEqual([
      "GET /cars/:id -> h.ReadCar [h.Auth]",
      "GET /cars/:id -> h.ReadCar [h.Auth]",
      "DELETE /garage/cars/:id -> h.SellCar [h.Auth]",
      // A receiver of unstated type, with two router libraries imported: the order most routers use.
      "GET /cars -> h.ListCars [h.Auth]",
    ]);
    expect(show(`
import "github.com/gofiber/fiber/v2"

func main() {
	app := fiber.New()
	app.Get("/players", h.Auth, h.ListPlayers)
}
`)).toEqual(["GET /players -> h.ListPlayers [h.Auth]"]);
  });
});

describe("Go routes: a handler wrapped in a call (real-repo FP)", () => {
  it("unwraps the one function value a wrapper holds, nested calls included, and keeps the wrapper as middleware", () => {
    const routes = extractGoRoutes(lines(`
import (
	"github.com/gin-contrib/timeout"
	"github.com/gin-gonic/gin"
)

func main() {
	r := gin.Default()
	r.GET("/ping", timeout.New(
		timeout.WithTimeout(5*time.Second),
		timeout.WithHandler(h.Ping),
		timeout.WithResponse(timeoutResponse),
	))
	r.GET("/cars", timeout.New(timeout.WithTimeout(time.Second), timeout.WithHandler(h.ListCars)))
	mux.Handle("GET /stats", otelhttp.NewHandler(http.HandlerFunc(h.Stats), "stats"))
	mux.HandleFunc("GET /table", middleware.Cache(h.Table))
	mux.HandleFunc("GET /fixtures", chain(h.Fixtures, h.Table))
	r.GET("/metrics", gin.WrapH(promhttp.Handler()))
}
`));
    expect(routes.map((r) => `${r.httpMethod} ${r.path} -> ${r.handler} [${r.middleware.join(", ")}]`)).toEqual([
      "GET /ping -> h.Ping [timeout.New(timeout.WithTimeout(5*time.Second), timeout.WithHandler(h.Ping), timeout.WithResponse(timeoutResponse))]",
      "GET /cars -> h.ListCars [timeout.New(timeout.WithTimeout(time.Second), timeout.WithHandler(h.ListCars))]",
      'GET /stats -> h.Stats [otelhttp.NewHandler(http.HandlerFunc(h.Stats), "stats")]',
      "GET /table -> h.Table [middleware.Cache(h.Table)]",
      // Two function values and no call saying which is the handler: none is chosen.
      "GET /fixtures -> null [chain(h.Fixtures, h.Table)]",
      "GET /metrics -> null []",
    ]);
  });
});
