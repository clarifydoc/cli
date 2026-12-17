import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "../../../core/analyzer.js";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { loadReportSummary } from "../../../core/report-payload.js";

const read = (source: string) => {
  const a = extractWithRegex(source, "lib/club_api.dart", "dart");
  return {
    bases: a.httpClientBases ?? {},
    refs: Object.fromEntries((a.httpClientRegistrations ?? []).map((r) => [r.client, r.base])),
    clients: a.dataSources.filter((d) => d.kind === "api-call").map((d) => d.client),
  };
};
/** A class whose `_dio` is built with the given base expression. */
const withBase = (base: string, before = "") => read(`${before}
class ClubApi {
  final Dio _dio = Dio(BaseOptions(
    connectTimeout: const Duration(seconds: 10),
    baseUrl: ${base},
  ));
  Future<void> clubs() async { await _dio.get('/clubs'); }
}`);

describe("Dio clients built with a base URL", () => {
  it("reads the base of a field, keyed by its class, and names the client on the call", () => {
    expect(withBase("'http://league-api:8080/api/v2/'")).toEqual({
      bases: { "ClubApi._dio": "/api/v2" },
      refs: { "ClubApi._dio": { kind: "literal", key: "http://league-api:8080/api/v2/" } },
      clients: ["ClubApi._dio"],
    });
    expect(withBase("'/api/v2'")).toMatchObject({ bases: { "ClubApi._dio": "/api/v2" }, refs: {} });
  });

  it("reads a constant of the file and an environment value with its fallback", () => {
    expect(withBase("ClubConfig.base", "class ClubConfig {\n  static const String base = 'http://league-api/api/v3';\n}").bases).toEqual({ "ClubApi._dio": "/api/v3" });
    expect(withBase("'$_host/api/v3'", "const _host = 'http://league-api';")).toMatchObject({
      bases: { "ClubApi._dio": "/api/v3" }, refs: { "ClubApi._dio": { kind: "literal", key: "http://league-api/api/v3" } },
    });
    const env = { "ClubApi._dio": { kind: "env", key: "LEAGUE_URL", fallback: "http://localhost:3000/api" } };
    for (const expr of [
      "dotenv.env['LEAGUE_URL'] ?? 'http://localhost:3000/api'",
      "dotenv.get('LEAGUE_URL', fallback: 'http://localhost:3000/api')",
      "const String.fromEnvironment('LEAGUE_URL', defaultValue: 'http://localhost:3000/api')",
    ]) expect(withBase(expr), expr).toMatchObject({ bases: { "ClubApi._dio": "/api" }, refs: env });
    expect(withBase("dotenv.env['LEAGUE_URL']!")).toMatchObject({ bases: {}, refs: { "ClubApi._dio": { kind: "env", key: "LEAGUE_URL" } } });
  });

  it("states nothing for a base the file does not say", () => {
    for (const expr of ["endpoint", "Settings.leagueUrl", "'http://league-api/$tenant/api'", "settings.url()"]) {
      expect(withBase(expr), expr).toEqual({ bases: {}, refs: {}, clients: [undefined] });
    }
  });

  it("reads a constructor's assignment, options held in a variable, a top-level client and a local", () => {
    const r = read(`
final leagueDio = Dio(BaseOptions(baseUrl: '/league'));
class CarApi {
  late final Dio _dio;
  CarApi() {
    final options = BaseOptions(baseUrl: '/garage');
    _dio = Dio(options);
  }
  Future<void> cars() async { await _dio.get('/cars'); await leagueDio.get('/tables'); }
}
Future<void> injuries() async {
  final dio = Dio(BaseOptions(baseUrl: '/medical'));
  await dio.get('/injuries');
}
Future<void> other(Dio dio) async { await dio.get('/injuries'); }`);
    expect(r.bases).toEqual({ leagueDio: "/league", "CarApi._dio": "/garage", dio: "/medical" });
    expect(r.clients).toEqual(["CarApi._dio", "leagueDio", "dio", undefined]);
  });

  it("keeps two classes' clients of one name apart, and a parameter hides the field", () => {
    const r = read(`
class ClubApi {
  final Dio dio = Dio(BaseOptions(baseUrl: '/clubs-api'));
  Future<void> a() async { await dio.get('/x'); }
  Future<void> b(Dio dio) async { await dio.get('/x'); }
}
class CarApi {
  final Dio dio = Dio(BaseOptions(baseUrl: '/cars-api'));
  Future<void> a() async { await dio.get('/x'); }
}
class PlayerApi {
  final Dio dio;
  PlayerApi(this.dio);
  Future<void> a() async { await dio.get('/x'); }
}`);
    expect(r.bases).toEqual({ "ClubApi.dio": "/clubs-api", "CarApi.dio": "/cars-api" });
    expect(r.clients).toEqual(["ClubApi.dio", undefined, "CarApi.dio", undefined]);
  });

  it("states no base for a client built twice or whose base is written later", () => {
    const body = (later: string) => read(`
class ClubApi {
  Dio _dio = Dio(BaseOptions(baseUrl: '/api/v2'));
  void move(String url) { ${later} }
  Future<void> clubs() async { await _dio.get('/clubs'); }
}`);
    for (const later of ["_dio = Dio();", "_dio.options.baseUrl = url;", "_dio.options = BaseOptions(baseUrl: url);"]) {
      expect(body(later), later).toEqual({ bases: {}, refs: {}, clients: [undefined] });
    }
    // A comment or a string naming a client is none.
    expect(read("// final dio = Dio(BaseOptions(baseUrl: '/x'));\nconst help = \"final dio = Dio(BaseOptions(baseUrl: '/y'));\";").bases).toEqual({});
  });
});

describe("Dio base URLs in the route join, end to end", () => {
  let dir: string;
  let links: Array<{ url: string; routePath: string; confidence: string; matchedVia: string }>;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "clarifydoc-dio-"));
    const files: Record<string, string> = {
      "app/pubspec.yaml": "name: league_app\ndependencies:\n  dio: ^5.0.0\n",
      "app/lib/api_service.dart": `import 'package:dio/dio.dart';
class ApiService {
  static final Dio _dio = Dio(BaseOptions(baseUrl: 'http://localhost:3000/api/v1'));
  static Dio get dio => _dio;
}
`,
      "app/lib/club_screen.dart": "import 'api_service.dart';\nFuture<void> loadClubs() async {\n  await ApiService.dio.get('/clubs');\n}\n",
      // Two classes of one name: the name states no base.
      "app/lib/a/car_service.dart": "import 'package:dio/dio.dart';\nclass CarService {\n  static final Dio dio = Dio(BaseOptions(baseUrl: '/api/v1'));\n}\n",
      "app/lib/b/car_service.dart": "import 'package:dio/dio.dart';\nclass CarService {\n  static final Dio dio = Dio();\n}\n",
      "app/lib/car_screen.dart": "import 'b/car_service.dart';\nFuture<void> loadCars() async {\n  await CarService.dio.get('/cars');\n}\n",
      "api/package.json": JSON.stringify({ name: "league-api", dependencies: { express: "4" } }),
      "api/server.js": `const express = require('express');
const app = express();
app.get('/api/v1/clubs', (req, res) => res.json([]));
app.get('/api/v2/clubs', (req, res) => res.json([]));
app.get('/clubs', (req, res) => res.json([]));
app.get('/cars', (req, res) => res.json([]));
app.get('/api/v1/cars', (req, res) => res.json([]));
app.listen(3000);
`,
    };
    for (const [rel, text] of Object.entries(files)) {
      await mkdir(dirname(join(dir, "repo", rel)), { recursive: true });
      await writeFile(join(dir, "repo", rel), text);
    }
    await analyze({ projectRoot: join(dir, "repo"), outputDir: join(dir, "out"), lsp: false, gitHistory: false, stableOutput: true });
    links = ((await loadReportSummary(join(dir, "out"))) as Record<string, any>).apiRouteLinks;
  }, 60_000);
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it("joins a call through another file's static client at the base's version, never its namesakes", () => {
    expect(links.filter((l) => l.url.endsWith("/clubs")).map((l) => [l.routePath, l.confidence, l.matchedVia])).toEqual([["/api/v1/clubs", "EXTRACTED", "exact"]]);
  });

  it("leaves a client whose class two files declare without a base", () => {
    expect(links.filter((l) => l.url.endsWith("/cars")).map((l) => l.routePath)).toEqual(["/cars"]);
  });
});
