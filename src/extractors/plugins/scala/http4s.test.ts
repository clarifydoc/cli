import { describe, it, expect } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";
import type { RouteFact } from "../../../types/analysis.js";
import { scalaSpec } from "./index.js";

const read = (src: string, facts?: RouteFact[]) => scalaSpec.extractRoutes!(src.split("\n"), [], "league/Clubs.scala", [], facts);
const shape = (src: string) => read(src).map((r) => `${r.httpMethod} ${r.path}`);

const HEAD = ["package league", "import org.http4s.HttpRoutes", "import org.http4s.dsl.Http4sDsl"];
const withBlock = (...cases: string[]) => [...HEAD, "object ClubRoutes {", "  def apply: HttpRoutes[IO] = HttpRoutes.of[IO] {", ...cases, "  }", "}"].join("\n");

describe("http4s: the cases of HttpRoutes.of", () => {
  it("reads the verb and the path of each top-level case", () => {
    expect(
      shape(
        withBlock(
          "    case GET -> Root / \"clubs\" => Ok(1)",
          "    case req @ POST -> Root / \"clubs\" / IntVar(id) / \"squad\" => Ok(2)",
          "    case DELETE -> Root / \"clubs\" / ClubId(id) => Ok(3)",
          "    case PUT -> Root / \"players\" / playerId => Ok(4)",
          "    case GET -> (Root / \"version\") => Ok(5)",
        ),
      ),
    ).toEqual(["GET /clubs", "POST /clubs/:id/squad", "DELETE /clubs/:id", "PUT /players/:playerId", "GET /version"]);
  });

  it("reads the cases around one whose extractor begins with a dot", () => {
    expect(shape(withBlock('    case GET -> Root / "clubs" / .Slug(id) => Ok(1)', '    case GET -> Root / "cars" / Slug(id) => Ok(2)'))).toEqual(["GET /clubs/:id", "GET /cars/:id"]);
  });

  it("reads alternatives, guards, query extractors, a rest path and a backticked constant", () => {
    const src = [
      ...HEAD,
      "import org.http4s.dsl.impl.OptionalQueryParamDecoderMatcher",
      "object Round extends OptionalQueryParamDecoderMatcher[Int](\"round\")",
      "object Fixtures {",
      "  private val fixtures = \"fixtures\"",
      "  def routes = HttpRoutes.of[IO] {",
      "    case (GET | HEAD) -> Root / `fixtures` :? Round(r) => Ok(1)",
      "    case GET -> Root / \"live\" / rest @ _* if rest.nonEmpty => Ok(2)",
      "    case GET -> \"clubs\" /: path => Ok(3)",
      "  }",
      "}",
    ].join("\n");
    const rows = read(src);
    expect(rows.map((r) => `${r.httpMethod} ${r.path}`)).toEqual(["GET /fixtures", "HEAD /fixtures", "GET /live/:rest", "GET /clubs/:path"]);
    expect(rows[0]!.params!.map((p) => `${p.name}:${p.binding}:${p.type}`)).toEqual(["round:query:Int"]);
  });

  it("reads an AuthedRoutes case that ends in `as user`", () => {
    const src = [...HEAD, "object R {", "  def referee = AuthedRoutes.of[Referee, IO] {", "    case POST -> Root / IntVar(id) / \"kickoff\" as referee => Ok(1)", "  }", "}"].join("\n");
    expect(shape(src)).toEqual(["POST /:id/kickoff"]);
  });

  it("does not take a nested match's case or a non-Root pattern as a route", () => {
    expect(
      shape(
        withBlock(
          "    case GET -> Root / \"clubs\" =>",
          "      club match {",
          "        case Some(c) => Ok(c)",
          "        case None => NotFound()",
          "      }",
          "    case other => NotFound()",
        ),
      ),
    ).toEqual(["GET /clubs"]);
  });

  it("names a handler only when the body is one call", () => {
    const rows = read(withBlock("    case GET -> Root / \"a\" => listClubs()", "    case GET -> Root / \"b\" => ClubHandler.show(req)", "    case GET -> Root / \"c\" => Ok(1)"));
    expect(rows.map((r) => r.handler)).toEqual(["listClubs", "ClubHandler.show", null]);
  });

  it("keeps the calls of a body spanning lines", () => {
    const rows = read(withBlock("    case req @ POST -> Root / \"clubs\" =>", "      for {", "        club <- req.as[Club]", "        saved = service.add(club)", "      } yield saved"));
    expect(rows[0]!.calls.map((c) => c.name)).toContain("service.add");
  });

  it("reads nothing from a file that does not use http4s", () => {
    const src = ["package league", "object R {", "  def x = HttpRoutes.of { case GET -> Root / \"a\" => 1 }", "}"].join("\n");
    expect(shape(src)).toEqual([]);
  });
});

describe("http4s: router mounts", () => {
  it("states one router-call per callee, nested Router under its pair's prefix, a wrapper's block, a relay", () => {
    const facts: RouteFact[] = [];
    read(
      [
        ...HEAD,
        "import org.http4s.server.Router",
        "class Server {",
        "  def secured: HttpRoutes[IO] =",
        "    Router(",
        '      "clubs" -> ClubRoutes(service),',
        '      "admin" -> Guard(cfg) { adminRoutes },',
        '      "internal" -> Router("pubsub" -> pubSub.receiveRoute),',
        '      "app" -> Middleware(templates.app)',
        "    )",
        "  def relay: HttpRoutes[IO] = new MatchRoutes[IO](x).public",
        "}",
      ].join("\n"),
      facts,
    );
    const calls = facts.map((f) => f.data as { callee: string; prefix: string });
    expect(calls.map((c) => `${c.prefix}|${c.callee}`)).toEqual([
      "clubs|ClubRoutes",
      "admin|Guard",
      "admin|adminRoutes",
      "/internal/pubsub|pubSub.receiveRoute",
      "app|Middleware",
      "app|templates.app",
      "|MatchRoutes.public",
    ]);
    expect(facts.every((f) => f.owner?.startsWith("Server."))).toBe(true);
  });

  it("does not take a method called on a value for a router function", () => {
    const facts: RouteFact[] = [];
    read([...HEAD, "import org.http4s.server.Router", "object S {", "  def r = Router(\"a\" -> backend.item.get(1))", "}"].join("\n"), facts);
    expect(facts.map((f) => (f.data as { callee: string }).callee)).toEqual([]);
  });
});

describe("http4s: routes joined through their mounts", () => {
  const club = [
    "package league",
    "import org.http4s.HttpRoutes",
    "object ClubRoutes {",
    "  def apply[F[_]](s: S): HttpRoutes[F] = HttpRoutes.of[F] {",
    '    case GET -> Root / IntVar(id) => Ok(s.find(id))',
    "  }",
    "}",
  ].join("\n");
  const match = [
    "package league",
    "import org.http4s.HttpRoutes",
    "class MatchRoutes[F[_]](s: S) {",
    "  def public: HttpRoutes[F] = HttpRoutes.of[F] {",
    '    case GET -> Root / "fixtures" => Ok(1)',
    "  }",
    "}",
    "object MatchRoutes {",
    "  def apply[F[_]](s: S): HttpRoutes[F] = new MatchRoutes[F](s).public",
    "}",
  ].join("\n");
  const server = [
    "package league",
    "import org.http4s.server.Router",
    "class Server {",
    "  def api: HttpRoutes[IO] = Router(\"clubs\" -> ClubRoutes[IO](s), \"matches/\" -> matchRoutes)",
    "  def matchRoutes: HttpRoutes[IO] = MatchRoutes[IO](s)",
    "  def app: HttpRoutes[IO] = Router(\"/api/v2\" -> api)",
    "}",
  ].join("\n");

  it("places each function's routes under every prefix its mounts reach it by", async () => {
    const scan = await scanFiles({
      "build.sbt": 'name := "league"\n',
      "src/main/scala/league/ClubRoutes.scala": club,
      "src/main/scala/league/MatchRoutes.scala": match,
      "src/main/scala/league/Server.scala": server,
    });
    try {
      const paths = scan.summary.routeMap.filter((r) => r.filePath?.endsWith(".scala")).map((r) => `${r.httpMethod} ${r.path}`).sort();
      expect(paths).toEqual(["GET /api/v2/clubs/:id", "GET /api/v2/matches/fixtures"]);
    } finally {
      await scan.done();
    }
  });

  it("keeps a brace that a mount's key only spells, where it names no value", async () => {
    const scan = await scanFiles({
      "build.sbt": 'name := "league"\n',
      "league/Server.scala": [
        "package league",
        "import org.http4s.HttpRoutes",
        "import org.http4s.server.Router",
        "object Server {",
        '  val clubs = HttpRoutes.of[IO] { case GET -> Root / "clubs" => Ok(1) }',
        '  val players = HttpRoutes.of[IO] { case GET -> Root / "players" => Ok(2) }',
        '  val app = Router("/api/{club-id}" -> clubs, "/api/{club}" -> players)',
        "}",
      ].join("\n"),
    });
    try {
      expect(scan.summary.routeMap.map((r) => `${r.httpMethod} ${r.path}`).sort()).toEqual(["GET /api/:club/players", "GET /api/{club-id}/clubs"]);
    } finally {
      await scan.done();
    }
  });

  it("tells same-named router functions of two modules apart by the nearest folder", async () => {
    const info = (name: string, path: string) =>
      ["package " + name, "import org.http4s.HttpRoutes", "object InfoRoutes {", "  def apply[F[_]](): HttpRoutes[F] = HttpRoutes.of[F] {", `    case GET -> Root / "${path}" => Ok(1)`, "  }", "}"].join("\n");
    const mount = (name: string, prefix: string) =>
      ["package " + name, "import org.http4s.server.Router", "object Main {", `  def app = Router("${prefix}" -> InfoRoutes())`, "}"].join("\n");
    const scan = await scanFiles({
      "build.sbt": 'name := "league"\n',
      "league/club/Info.scala": info("club", "stadium"),
      "league/club/Main.scala": mount("club", "/club"),
      "league/referee/Info.scala": info("referee", "whistle"),
      "league/referee/Main.scala": mount("referee", "/referee"),
    });
    try {
      const paths = scan.summary.routeMap.filter((r) => r.filePath?.endsWith(".scala")).map((r) => `${r.httpMethod} ${r.path}`).sort();
      expect(paths).toEqual(["GET /club/stadium", "GET /referee/whistle"]);
    } finally {
      await scan.done();
    }
  });

  it("does not give a local val's mount the prefix of a same-named router function elsewhere", async () => {
    const scan = await scanFiles({
      "build.sbt": 'name := "league"\n',
      "league/Server.scala": [
        "package league",
        "import org.http4s.HttpRoutes",
        "import org.http4s.server.Router",
        "object Server {",
        "  def build(s: S) = {",
        '    val routes = HttpRoutes.of[IO] { case GET -> Root / "clubs" => Ok(1) }',
        '    Router("/api" -> routes)',
        "  }",
        "}",
      ].join("\n"),
      "league/Admin.scala": [
        "package league",
        "import org.http4s.HttpRoutes",
        "object Admin {",
        "  def routes(s: S): HttpRoutes[IO] = HttpRoutes.of[IO] { case GET -> Root / \"stats\" => Ok(1) }",
        "}",
      ].join("\n"),
    });
    try {
      const paths = scan.summary.routeMap.filter((r) => r.filePath?.endsWith(".scala")).map((r) => `${r.httpMethod} ${r.path}`).sort();
      expect(paths).toContain("GET /stats");
      expect(paths).not.toContain("GET /api/stats");
    } finally {
      await scan.done();
    }
  });

  it("uses a package qualifier to pick between same-named router functions", async () => {
    const mod = (pkg: string, path: string) =>
      ["package " + pkg, "import org.http4s.HttpRoutes", "object ClubRoutes {", "  def apply[F[_]](): HttpRoutes[F] = HttpRoutes.of[F] {", `    case GET -> Root / "${path}" => Ok(1)`, "  }", "}"].join("\n");
    const scan = await scanFiles({
      "build.sbt": 'name := "league"\n',
      "a/ClubRoutes.scala": mod("a", "home"),
      "b/ClubRoutes.scala": mod("b", "away"),
      "main/Main.scala": ["package main", "import org.http4s.server.Router", "object Main {", '  def app = Router("/one" -> a.ClubRoutes(), "/two" -> b.ClubRoutes())', "}"].join("\n"),
    });
    try {
      const paths = scan.summary.routeMap.filter((r) => r.filePath?.endsWith(".scala")).map((r) => `${r.httpMethod} ${r.path}`).sort();
      expect(paths).toEqual(["GET /one/home", "GET /two/away"]);
    } finally {
      await scan.done();
    }
  });

  it("reads the sample fixture", async () => {
    const scan = await scanFiles({}, { copyFrom: "test-fixtures/sample-scala-http4s" });
    try {
      const paths = scan.summary.routeMap.filter((r) => r.filePath?.endsWith(".scala")).map((r) => `${r.httpMethod} ${r.path}`).sort();
      expect(paths).toEqual([
        "DELETE /api/:version/referees/reports/:id",
        "GET /api/:version/referees/reports/:id",
        "GET /api/:version/standings/table",
        "GET /api/:version/standings/table/:round",
        "GET /api/v2/clubs",
        "GET /api/v2/clubs/:clubId/squad",
        "GET /api/v2/clubs/:id",
        "GET /api/v2/matches/fixtures/:round",
        "GET /api/v2/matches/live/:rest",
        "GET /api/v3/players",
        "GET /api/v3/players/:id",
        "GET /api/v3/scorers",
        "GET /api/v3/transfers/offers",
        "GET /pings/ping",
        "GET /youth/players",
        "PATCH /:id",
        "POST /:id/kickoff",
        "POST /api/v2/clubs",
        "POST /api/v3/market/bids",
        "POST /api/v3/transfers/offers/:id/accept",
        "PUT /:id",
        "PUT /api/:version/referees/:name",
      ]);
    } finally {
      await scan.done();
    }
  });
});

const league = (files: Record<string, string>) => scanFiles({ "build.sbt": 'name := "league"\n', ...files });
const served = async (files: Record<string, string>): Promise<string[]> => {
  const scan = await league(files);
  try {
    return scan.summary.routeMap.filter((r) => r.filePath?.endsWith(".scala")).map((r) => `${r.httpMethod} ${r.path}`).sort();
  } finally {
    await scan.done();
  }
};
const SCALA_HEAD = ["import org.http4s.HttpRoutes", "import org.http4s.server.Router", "import org.http4s.dsl.Http4sDsl"];
/** One router function: `object <name> { def apply: HttpRoutes[IO] = HttpRoutes.of[IO] { case GET -> Root / <path> => … } }`. */
const routesObject = (pkg: string, name: string, ...paths: string[]) =>
  [`package ${pkg}`, ...SCALA_HEAD, `object ${name} {`, "  def apply: HttpRoutes[IO] = HttpRoutes.of[IO] {", ...paths.map((p) => `    case GET -> Root / "${p}" => Ok(1)`), "  }", "}"].join("\n");

describe("http4s: composed routers", () => {
  it("mounts the routers a local val composes with <+> under the prefix that names the val", async () => {
    const paths = await served({
      "league/ClubRoutes.scala": routesObject("league", "ClubRoutes", "clubs"),
      "league/MatchRoutes.scala": routesObject("league", "MatchRoutes", "fixtures"),
      "league/Server.scala": ["package league", ...SCALA_HEAD, "class Server {", "  def app: HttpRoutes[IO] = {", "    val all = ClubRoutes() <+> MatchRoutes()", '    Router("/api" -> all)', "  }", "}"].join("\n"),
    });
    expect(paths).toEqual(["GET /api/clubs", "GET /api/fixtures"]);
  });

  it("mounts a parenthesised composition in a pair and a function that only returns one", async () => {
    const paths = await served({
      "league/ClubRoutes.scala": routesObject("league", "ClubRoutes", "clubs"),
      "league/MatchRoutes.scala": routesObject("league", "MatchRoutes", "fixtures"),
      "league/RefereeRoutes.scala": routesObject("league", "RefereeRoutes", "referees"),
      "league/Server.scala": [
        "package league",
        ...SCALA_HEAD,
        "class Server {",
        "  def both: HttpRoutes[IO] = ClubRoutes() <+> MatchRoutes()",
        "  def app: HttpRoutes[IO] = Router(",
        '    "/api" -> (both <+> RefereeRoutes()),',
        "  )",
        "}",
      ].join("\n"),
    });
    expect(paths).toEqual(["GET /api/clubs", "GET /api/fixtures", "GET /api/referees"]);
  });

  it("reads a router built from a local val of a class next to a block of its own", async () => {
    const paths = await served({
      "league/ScoutRoutes.scala": ["package league", ...SCALA_HEAD, "class ScoutRoutes {", "  def routes: HttpRoutes[IO] = HttpRoutes.of[IO] {", '    case GET -> Root / "scouts" => Ok(1)', "  }", "}"].join("\n"),
      "league/PlayerRoutes.scala": [
        "package league",
        ...SCALA_HEAD,
        "object PlayerRoutes {",
        "  def apply(): HttpRoutes[IO] = {",
        "    val scouts = ScoutRoutes()",
        "    scouts.routes <+>",
        "      HttpRoutes.of[IO] {",
        '        case GET -> Root / "players" => Ok(1)',
        "      }",
        "  }",
        "}",
        "object Mount {",
        '  def app = Router("/api" -> PlayerRoutes())',
        "}",
      ].join("\n"),
    });
    expect(paths).toEqual(["GET /api/players", "GET /api/scouts"]);
  });

  it("gives a Router written in a val its own prefix and no copy at the root when it is composed", async () => {
    const paths = await served({
      "league/KickoffRoutes.scala": routesObject("league", "KickoffRoutes", "kickoff"),
      "league/MatchRoutes.scala": routesObject("league", "MatchRoutes", "fixtures"),
      "league/Server.scala": [
        "package league",
        ...SCALA_HEAD,
        "class Server {",
        "  def app = {",
        '    val internal = Router("/internal" -> KickoffRoutes())',
        "    internal <+> MatchRoutes()",
        "  }",
        "}",
      ].join("\n"),
    });
    expect(paths).toEqual(["GET /fixtures", "GET /internal/kickoff"]);
  });
});

describe("http4s: a local val mounted in the def that writes it", () => {
  it("serves each val's block under the prefix its own pair gives it", async () => {
    const paths = await served({
      "league/TransferRoutes.scala": [
        "package league",
        ...SCALA_HEAD,
        "class TransferRoutes {",
        "  def routes: HttpRoutes[IO] = {",
        "    val offers = HttpRoutes.of[IO] {",
        '      case GET -> Root / "offers" => Ok(1)',
        "    }",
        "    val bids = HttpRoutes.of[IO] {",
        '      case GET -> Root / "bids" => Ok(2)',
        "    }",
        '    Router("/transfers" -> offers, "/market" -> bids)',
        "  }",
        "}",
        "object Mount {",
        '  def app = Router("/api" -> new TransferRoutes().routes)',
        "}",
      ].join("\n"),
    });
    expect(paths).toEqual(["GET /api/market/bids", "GET /api/transfers/offers"]);
  });

  it("hands a val nothing mounts on as the def's own router", async () => {
    const paths = await served({
      "league/ClubRoutes.scala": ["package league", ...SCALA_HEAD, "object ClubRoutes {", "  def apply(): HttpRoutes[IO] = {", "    val routes = HttpRoutes.of[IO] {", '      case GET -> Root / "clubs" => Ok(1)', "    }", "    routes", "  }", "}", "object Mount {", '  def app = Router("/api" -> ClubRoutes())', "}"].join("\n"),
    });
    expect(paths).toEqual(["GET /api/clubs"]);
  });
});

describe("http4s: TSec partial-function endpoints", () => {
  const referee = [
    "package league",
    ...SCALA_HEAD,
    "import tsec.authentication.{SecuredRequestHandler, TSecAuthService, asAuthed}",
    "class RefereeEndpoints[F[_]] extends Http4sDsl[F] {",
    "  private def assignEndpoint: AuthEndpoint[F, A] = {",
    "    case req @ PUT -> Root / name asAuthed referee => Ok(name)",
    "  }",
    "  private def reportEndpoint: AuthEndpoint[F, A] = {",
    '    case GET -> Root / "reports" / IntVar(id) :? Season(s) asAuthed _ => Ok(id)',
    "  }",
    "  def endpoints(auth: SecuredRequestHandler[F, Long, Referee, Jwt[A, Long]]): HttpRoutes[F] = {",
    "    val authed: AuthService[F, A] =",
    "      Auth.adminOnly {",
    "        assignEndpoint.orElse(reportEndpoint)",
    "      }",
    "    auth.liftService(authed)",
    "  }",
    "  def pings(auth: SecuredRequestHandler[F, Long, Referee, Jwt[A, Long]]): HttpRoutes[F] =",
    "    auth.liftService(TSecAuthService[Referee, Jwt[A, Long], F] {",
    '      case GET -> Root / "ping" asAuthed _ => Ok("pong")',
    "    })",
    "}",
    "object RefereeEndpoints {",
    "  def endpoints[F[_]](auth: SecuredRequestHandler[F, Long, Referee, Jwt[A, Long]]): HttpRoutes[F] =",
    "    new RefereeEndpoints[F].endpoints(auth)",
    "}",
  ].join("\n");

  it("reads an asAuthed case, a def made of cases and an inline TSecAuthService, composed through liftService and orElse", async () => {
    const paths = await served({
      "league/RefereeEndpoints.scala": referee,
      "league/Server.scala": [
        "package league",
        ...SCALA_HEAD,
        "class Server {",
        "  def app = Router(",
        '    "/referees" -> RefereeEndpoints.endpoints[IO](auth),',
        '    "/pings" -> new RefereeEndpoints[IO]',
        "      .pings(auth)",
        "  )",
        "}",
      ].join("\n"),
    });
    expect(paths).toEqual(["GET /pings/ping", "GET /referees/reports/:id", "PUT /referees/:name"]);
  });

  it("reads the cases of such a def at the path they state when nothing mounts it", async () => {
    const paths = await served({ "league/RefereeEndpoints.scala": referee });
    expect(paths).toEqual(["GET /ping", "GET /reports/:id", "PUT /:name"]);
  });

  it("names an underscore path variable as a parameter", () => {
    expect(shape(withBlock('    case PUT -> Root / LongVar(_) => Ok(1)'))).toEqual(["PUT /:param"]);
  });
});

describe("http4s: router keys and imports", () => {
  it("keeps the literal head of a key built from a value, a template or a concatenation", async () => {
    const paths = await served({
      "league/StandingsRoutes.scala": routesObject("league", "StandingsRoutes", "table"),
      "league/RefereeRoutes.scala": routesObject("league", "RefereeRoutes", "referees"),
      "league/CupRoutes.scala": routesObject("league", "CupRoutes", "cups"),
      "league/Server.scala": [
        "package league",
        ...SCALA_HEAD,
        "class Server(version: String) {",
        '  private val base = "/season"',
        "  def app = Router(",
        '    s"/api/$version/standings" -> StandingsRoutes(),',
        '    "/api/" + version + "/referees" -> RefereeRoutes(),',
        '    base + "/cups" -> CupRoutes(),',
        '    cfg.prefix + "/lost" -> StandingsRoutes(),',
        "  )",
        "}",
      ].join("\n"),
    });
    // The key whose head is unknown (`cfg.prefix`) keeps its tail, marked unplaced (E-627).
    expect(paths).toEqual(["GET /api/:version/referees/referees", "GET /api/:version/standings/table", "GET /lost/table", "GET /season/cups/cups"]);
  });

  it("reads a pair written as a tuple", async () => {
    const paths = await served({ "league/ClubRoutes.scala": routesObject("league", "ClubRoutes", "clubs"), "league/Server.scala": ["package league", ...SCALA_HEAD, "class Server {", '  def app = Router(("/api", ClubRoutes()))', "}"].join("\n") });
    expect(paths).toEqual(["GET /api/clubs"]);
  });

  it("resolves a lowercase router function imported from an object in another file", async () => {
    const paths = await served({
      "league/season/StandingsRoutes.scala": [
        "package league.season",
        ...SCALA_HEAD,
        "object StandingsRoutes {",
        "  def table: HttpRoutes[IO] = HttpRoutes.of[IO] {",
        '    case GET -> Root / "table" => Ok(1)',
        "  }",
        "}",
      ].join("\n"),
      "league/Server.scala": ["package league", "import league.season.StandingsRoutes.table", ...SCALA_HEAD, "class Server {", '  def app = Router("/standings" -> table)', "}"].join("\n"),
    });
    expect(paths).toEqual(["GET /standings/table"]);
  });

  it("keeps a name the file declares itself, even when an object of that name is imported", async () => {
    const paths = await served({
      "league/season/StandingsRoutes.scala": routesObject("league.season", "StandingsRoutes", "table").replace("def apply", "def table"),
      "league/Server.scala": [
        "package league",
        "import league.season.StandingsRoutes.table",
        ...SCALA_HEAD,
        "class Server {",
        "  def table: HttpRoutes[IO] = HttpRoutes.of[IO] {",
        '    case GET -> Root / "own" => Ok(1)',
        "  }",
        '  def app = Router("/standings" -> table)',
        "}",
      ].join("\n"),
    });
    expect(paths).toEqual(["GET /season/own".replace("/season", "/standings"), "GET /table"]);
  });
});

describe("http4s: the same route in two files", () => {
  it("keeps a method and path two files state, unmounted and mounted", async () => {
    const files = {
      "league/ScoutRoutes.scala": routesObject("league", "ScoutRoutes", "players"),
      "league/AcademyRoutes.scala": routesObject("league", "AcademyRoutes", "players"),
    };
    expect(await served(files)).toEqual(["GET /players", "GET /players"]);
    const mounted = await served({
      ...files,
      "league/Server.scala": ["package league", ...SCALA_HEAD, "class Server {", '  def app = Router("/scouts" -> ScoutRoutes(), "/youth" -> AcademyRoutes())', "}"].join("\n"),
    });
    expect(mounted).toEqual(["GET /scouts/players", "GET /youth/players"]);
  });
});

describe("http4s: routers built in other shapes (E-627)", () => {
  const club = [
    "package league",
    ...SCALA_HEAD,
    "class ClubRoutes[F[_]](x: Int) {",
    '  def routes: HttpRoutes[F] = HttpRoutes.of[F] { case GET -> Root / "squad" => Ok(1) }',
    "}",
    "object ScoutRoutes {",
    '  def routes[F[_]]: HttpRoutes[F] = HttpRoutes.of[F] { case GET -> Root / "scouts" => Ok(1) }',
    "}",
  ].join("\n");
  const paths = async (extra: Record<string, string>): Promise<string[]> => {
    const scan = await scanFiles({ "build.sbt": 'name := "league"\n', "league/Club.scala": club, ...extra });
    try {
      return scan.summary.routeMap.filter((r) => r.filePath?.endsWith(".scala")).map((r) => `${r.httpMethod} ${r.path}${r.prefixUnresolved ? " (unplaced)" : ""}`).sort();
    } finally {
      await scan.done();
    }
  };

  it("hands on the router a Kleisli's for-comprehension builds and applies, in a file that names no router", async () => {
    const got = await paths({
      "league/Kick.scala": [
        "package league",
        "import org.http4s.HttpRoutes",
        "object KickoffRoutes {",
        "  def apply[F[_]](x: Int): HttpRoutes[F] =",
        "    Kleisli { req =>",
        "      for {",
        "        club <- find(req)",
        "        part = new ClubRoutes[F](club)",
        "        routes = part.routes",
        "        resp <- routes(req)",
        "      } yield resp",
        "    }",
        "}",
      ].join("\n"),
      "league/Server.scala": ["package league", ...SCALA_HEAD, "object Server {", '  def app = Router("/kick" -> KickoffRoutes(1))', "}"].join("\n"),
    });
    expect(got).toEqual(["GET /kick/squad", "GET /scouts"]);
  });

  it("reads a typed method parameter as the receiver of a composed router", async () => {
    const got = await paths({
      "league/Typed.scala": ["package league", ...SCALA_HEAD, "object Typed {", "  def all(club: ClubRoutes[IO]) = club.routes <+> ScoutRoutes.routes", "}"].join("\n"),
      "league/Server.scala": ["package league", ...SCALA_HEAD, "object Server {", '  def app(c: ClubRoutes[IO]) = Router("/typed" -> Typed.all(c))', "}"].join("\n"),
    });
    expect(got).toEqual(["GET /typed/scouts", "GET /typed/squad"]);
  });

  it("mounts a router whose key head is unknown at the key's tail, marked unplaced", async () => {
    const got = await paths({
      "league/Server.scala": ["package league", ...SCALA_HEAD, "object Server {", '  def app(cfg: Cfg) = Router(cfg.prefix + "/clubs" -> ScoutRoutes.routes, base -> ClubRoutes[IO](1).routes)', "}"].join("\n"),
    });
    expect(got).toContain("GET /clubs/scouts (unplaced)");
  });

  it("serves a routes block written inside a Router pair at the pair's prefix", async () => {
    const got = await paths({
      "league/Server.scala": ["package league", ...SCALA_HEAD, "object Server {", '  def app = Router("/api" -> HttpRoutes.of[IO] { case GET -> Root / "ping" => Ok() }, "/v2" -> Router("/pong" -> HttpRoutes.of[IO] { case GET -> Root / "x" => Ok() }))', "}"].join("\n"),
    });
    expect(got).toContain("GET /api/ping");
    expect(got).toContain("GET /v2/pong/x");
    expect(got).not.toContain("GET /ping");
  });
});

describe("http4s: path constants overridden by named constructor arguments (E-635)", () => {
  const search = [
    "package league",
    ...SCALA_HEAD,
    "final class MatchSearch[F[_]](ops: Int, kind: String, searchPath: String = \"search\", statsPath: String = \"stats\") {",
    "  def routes: HttpRoutes[F] = HttpRoutes.of[F] {",
    "    case GET -> Root / `searchPath` => Ok(1)",
    "    case POST -> Root / `searchPath` / \"saved\" => Ok(2)",
    "    case GET -> Root / `statsPath` => Ok(3)",
    "  }",
    "}",
    "object MatchSearch {",
    "  def apply[F[_]](ops: Int, token: Int): MatchSearch[F] = new MatchSearch[F](ops, \"player\")",
    "  def apply[F[_]](ops: Int, share: Int, kind: String): MatchSearch[F] =",
    "    new MatchSearch[F](",
    "      ops,",
    "      kind,",
    "      searchPath = \"query\"",
    "    )",
    "}",
  ].join("\n");
  const caller = (name: string, args: string, mount: string) => ({
    [`league/${name}.scala`]: [
      "package league",
      ...SCALA_HEAD,
      `object ${name} {`,
      "  def apply[F[_]](ops: Int): HttpRoutes[F] =",
      "    Kleisli { req =>",
      "      for {",
      `        part = MatchSearch(${args})`,
      "        routes = part.routes",
      "        resp <- routes(req)",
      "      } yield resp",
      "    }",
      `  def app = Router("${mount}" -> ${name}(1))`,
      "}",
    ].join("\n"),
  });
  const paths = async (files: Record<string, string>): Promise<string[]> => {
    const scan = await scanFiles({ "build.sbt": 'name := "league"\n', "league/MatchSearch.scala": search, ...files });
    try {
      return scan.summary.routeMap.filter((r) => r.filePath?.endsWith(".scala")).map((r) => `${r.httpMethod} ${r.path}`).sort();
    } finally {
      await scan.done();
    }
  };

  it("serves the rows at the value the companion apply of that arity names, and the default for the other", async () => {
    const got = await paths({ ...caller("Shared", "ops, 1, \"x\"", "/shared"), ...caller("Own", "ops, 2", "/own") });
    expect(got).toEqual(["GET /own/search", "GET /own/stats", "GET /shared/query", "GET /shared/stats", "POST /own/search/saved", "POST /shared/query/saved"]);
  });

  it("serves the defaults when two applies take as many parameters and only one overrides", async () => {
    const twin = search.replace("object MatchSearch {", "object MatchSearch {\n  def apply[F[_]](ops: Int, share: Int, other: Int): MatchSearch[F] = new MatchSearch[F](ops, \"coach\")");
    const scan = await scanFiles({ "build.sbt": 'name := "league"\n', "league/MatchSearch.scala": twin, ...caller("Shared", "ops, 1, \"x\"", "/shared") });
    try {
      expect(scan.summary.routeMap.filter((r) => r.filePath?.endsWith(".scala")).map((r) => r.path).sort()).toEqual(["/shared/search", "/shared/search/saved", "/shared/stats"]);
    } finally {
      await scan.done();
    }
  });

  it("serves a relay that builds the router in its right side at the call's value, with no default row beside it (E-648)", async () => {
    const relay = (name: string, built: string, mount: string) => ({
      [`league/${name}.scala`]: [
        "package league",
        ...SCALA_HEAD,
        `final class ${name}[F[_]](ops: Int) {`,
        `  def routes: HttpRoutes[F] = ${built}`,
        "}",
        `object ${name}Server { def app = Router("${mount}" -> new ${name}(1).routes) }`,
      ].join("\n"),
    });
    const got = await paths({
      ...relay("Named", 'new MatchSearch[F](ops, "x", searchPath = "query").routes', "/named"),
      ...relay("Plain", 'new MatchSearch[F](ops, "y").routes', "/plain"),
    });
    expect(got).toEqual(["GET /named/query", "GET /named/stats", "GET /plain/search", "GET /plain/stats", "POST /named/query/saved", "POST /plain/search/saved"]);
  });

  it("serves a relay written as a block: a construction bound to a name, then a member of it (E-660)", async () => {
    const relay = (name: string, body: string[], mount: string) => ({
      [`league/${name}.scala`]: [
        "package league",
        ...SCALA_HEAD,
        `final class ${name}[F[_]](ops: Int) {`,
        "  def routes: HttpRoutes[F] = {",
        ...body.map((l) => `    ${l}`),
        "  }",
        "}",
        `object ${name}Server { def app = Router("${mount}" -> new ${name}(1).routes) }`,
      ].join("\n"),
    });
    const got = await paths({
      ...relay("Bound", ['val part = new MatchSearch[F](ops, "x", searchPath = "query")', "part.routes"], "/bound"),
      ...relay("Built", ['new MatchSearch[F](ops, "z", searchPath = "find").routes'], "/built"),
      ...relay("Plain", ['val part = new MatchSearch[F](ops, "y")', "part.routes"], "/plain"),
    });
    expect(got).toEqual([
      "GET /bound/query", "GET /bound/stats", "GET /built/find", "GET /built/stats", "GET /plain/search", "GET /plain/stats",
      "POST /bound/query/saved", "POST /built/find/saved", "POST /plain/search/saved",
    ]);
  });

  it("takes a value the call names itself over the apply's", async () => {
    const got = await paths(caller("Direct", "ops, 1, searchPath = \"find\"", "/direct"));
    expect(got).toEqual(["GET /direct/find", "GET /direct/stats", "POST /direct/find/saved"]);
  });
});

describe("http4s: a constant after a segment written with a slash (E-635)", () => {
  it("replaces the constant, not the segment before it", async () => {
    const search = [
      "package league",
      ...SCALA_HEAD,
      "final class Roster[F[_]](ops: Int, listPath: String = \"all\") {",
      "  def routes: HttpRoutes[F] = HttpRoutes.of[F] {",
      "    case GET -> Root / \"clubs/players\" / `listPath` => Ok(1)",
      "  }",
      "}",
      "object Roster {",
      "  def apply[F[_]](ops: Int, x: Int): Roster[F] = new Roster[F](ops, listPath = \"squad\")",
      "}",
      "object Use {",
      "  def apply[F[_]](ops: Int): HttpRoutes[F] =",
      "    Kleisli { req =>",
      "      for {",
      "        part = Roster(ops, 1)",
      "        routes = part.routes",
      "        resp <- routes(req)",
      "      } yield resp",
      "    }",
      "  def app = Router(\"/api\" -> Use(1))",
      "}",
    ].join("\n");
    const scan = await scanFiles({ "build.sbt": 'name := "league"\n', "league/Roster.scala": search });
    try {
      const got = scan.summary.routeMap.filter((r) => r.filePath?.endsWith(".scala")).map((r) => r.path);
      expect(got).toContain("/api/clubs/players/squad");
      expect(got).not.toContain("/api/clubs/squad/all");
    } finally {
      await scan.done();
    }
  });
});

describe("http4s: linear on long input", () => {
  it("reads a long whitespace run and thousands of cases in well under a second", () => {
    const blanks = " ".repeat(100_000);
    const cases = Array.from({ length: 4000 }, (_, i) => `    case GET -> Root / "clubs${i}" / IntVar(id) =>${blanks.slice(0, 20)}Ok(${i})`);
    const src = [...HEAD, "import org.http4s.server.Router", "object R {", `  def r = HttpRoutes.of[IO] {${blanks}`, ...cases, "  }", `  def m = Router(${blanks}"a" ->${blanks}R.r)`, "}"].join("\n");
    const facts: RouteFact[] = [];
    const started = Date.now();
    const rows = read(src, facts);
    expect(rows).toHaveLength(4000);
    expect(facts).toHaveLength(1);
    expect(Date.now() - started).toBeLessThan(1500);
  });

  it("reads thousands of compositions and a long chain without a quadratic blow-up", () => {
    const blanks = " ".repeat(50_000);
    const parts = Array.from({ length: 3000 }, (_, i) => `    part${i}(x)${blanks.slice(0, 10)}<+>`);
    const src = [...HEAD, "import org.http4s.server.Router", "object R {", "  def all: HttpRoutes[IO] = {", ...parts, `    last${blanks}.routes`, "  }", `  def m = Router("a" ->${blanks}R.all\n${blanks}.routes)`, "}"].join("\n");
    const started = Date.now();
    read(src, []);
    expect(Date.now() - started).toBeLessThan(1500);
  });
});
