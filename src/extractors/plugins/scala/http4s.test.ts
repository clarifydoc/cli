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
        "GET /api/v2/clubs",
        "GET /api/v2/clubs/:clubId/squad",
        "GET /api/v2/clubs/:id",
        "GET /api/v2/matches/fixtures/:round",
        "GET /api/v2/matches/live/:rest",
        "PATCH /:id",
        "POST /:id/kickoff",
        "POST /api/v2/clubs",
        "PUT /:id",
      ]);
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
});
