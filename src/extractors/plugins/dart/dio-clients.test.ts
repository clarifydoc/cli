import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "../../../core/analyzer.js";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import { dioClients } from "./dio-clients.js";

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

describe("Dio clients by scope", () => {
  const V1 = "Dio(BaseOptions(baseUrl: '/api/v1'))";
  const V2 = "Dio(BaseOptions(baseUrl: '/api/v2'))";

  it("reads a base's name where it is written, never a namesake of another scope or class", () => {
    const of = (source: string) => read(source).bases;
    const other = "class MediaLinks {\n  static const base = '/api/v1';\n  void open() { final url = '/api/v1'; print(url); }\n}\nconst endpoint = '/api/v1';\n";
    for (const member of [
      "late final Dio _dio;\n  ClubApi(String url) { _dio = Dio(BaseOptions(baseUrl: url)); }",
      "late final Dio _dio;\n  ClubApi(String endpoint) { _dio = Dio(BaseOptions(baseUrl: endpoint)); }",
      "late final Dio _dio;\n  ClubApi({required endpoint}) { _dio = Dio(BaseOptions(baseUrl: endpoint)); }",
      "final String base;\n  final Dio _dio;\n  ClubApi(this.base) : _dio = Dio(BaseOptions(baseUrl: base));",
      "final String endpoint;\n  late final Dio _dio;\n  ClubApi(this.endpoint) { _dio = Dio(BaseOptions(baseUrl: endpoint)); }",
      "final Dio _dio = Dio(BaseOptions(baseUrl: LeagueConfig.base));",
      "final Dio _dio = Dio(BaseOptions(baseUrl: base));",
    ]) expect(of(`${other}class ClubApi {\n  ${member}\n}`), member).toEqual({});
    expect(of(`${other}class ClubApi { final Dio a = Dio(BaseOptions(baseUrl: MediaLinks.base)); static const base = '/api/v2'; final Dio b = Dio(BaseOptions(baseUrl: base)); final Dio c = Dio(BaseOptions(baseUrl: endpoint)); }`))
      .toEqual({ "ClubApi.a": "/api/v1", "ClubApi.b": "/api/v2", "ClubApi.c": "/api/v1" });
  });

  it("keeps the class of a receiver whose verb is on the next line", () => {
    const r = read(`
class ClubScreen {
  final Dio dio = ${V1};
  Future<void> a() async {
    await ClubService.dio
        .get('/clubs');
    await dio
        .get('/clubs');
    await this.dio
        .get('/clubs');
  }
}`);
    expect(r.clients).toEqual(["ClubService.dio", "ClubScreen.dio", "ClubScreen.dio"]);
    expect(read("Future<void> a() async {\n  await ClubService.dio\n      .get('/clubs');\n}").clients).toEqual(["ClubService.dio"]);
  });

  it("states no base for a client re-based by a cascade, a getter, an alias or code outside its class", () => {
    const body = (member: string, outside = "") => read(`
class ClubApi {
  static Dio _dio = ${V1};
  static Dio get dio => _dio;
  ${member}
  Future<void> clubs() async { await _dio.get('/clubs'); }
}
${outside}`);
    expect(body("").bases).toEqual({ "ClubApi._dio": "/api/v1", "ClubApi.dio": "/api/v1" });
    for (const member of [
      "void move(String url) { _dio.options..baseUrl = url..connectTimeout = null; }",
      "void move(String url) { _dio.options\n    ..connectTimeout = const Duration(seconds: 1)\n    ..baseUrl = url; }",
      "void move(String url) { _dio..options.baseUrl = url; }",
      "void move(String url) { dio.options.baseUrl = url; }",
      "void move(String url) => this._dio.options.baseUrl = url;",
      "void move(String url) { final options = _dio.options; options.baseUrl = url; }",
      "void move(String url) { final held = dio; held.options.baseUrl = url; }",
    ]) expect(body(member), member).toEqual({ bases: {}, refs: {}, clients: [undefined] });
    for (const write of [
      "ClubApi.dio.options.baseUrl = url;", "ClubApi._dio = Dio();", "ClubApi().dio.options.baseUrl = url;", "api.dio.options.baseUrl = url;",
    ]) expect(body("", `void setup(ClubApi api, String url) { ${write} }`).bases, write).toEqual({});
    // Another object's options, a local of the name, a header: none of them moves the client.
    for (const write of ["_dio.options.headers['a'] = url;", "final dio = Dio(); dio.options.baseUrl = url;", "carApi.options.baseUrl = url;"]) {
      expect(body(`void move(String url) { ${write} }`).bases, write).toEqual({ "ClubApi._dio": "/api/v1", "ClubApi.dio": "/api/v1" });
    }
  });

  it("states no base for options changed before the client is built with them", () => {
    const built = (code: string) => read(`class ClubApi {\n  late final Dio _dio;\n  ClubApi(String url) { ${code} }\n}`).bases;
    expect(built("final options = BaseOptions(baseUrl: '/api/v1'); _dio = Dio(options);")).toEqual({ "ClubApi._dio": "/api/v1" });
    for (const code of [
      "final options = BaseOptions(baseUrl: '/api/v1'); options.baseUrl = url; _dio = Dio(options);",
      "final options = BaseOptions(baseUrl: '/api/v1'); options..connectTimeout = null..baseUrl = url; _dio = Dio(options);",
      "final options = BaseOptions(baseUrl: '/api/v1')..baseUrl = url; _dio = Dio(options);",
      "_dio = Dio(BaseOptions(baseUrl: '/api/v1'))..options.baseUrl = url;",
    ]) expect(built(code), code).toEqual({});
  });

  it("names the rebased clients of other files", () => {
    const of = (code: string) => extractWithRegex(code, "lib/main.dart", "dart").httpClientRebases;
    expect(of("void main() { ClubApi.dio.options.baseUrl = 'http://localhost:3000/api/v2'; }")).toEqual(["ClubApi.dio"]);
    expect(of("void main() { ClubApi.dio = Dio(); leagueDio.options..baseUrl = url; locator<CarApi>().dio.options = BaseOptions(baseUrl: url); }")).toEqual([".dio", "ClubApi.dio", "leagueDio"]);
    expect(of("class CarApi extends LeagueApi {\n  CarApi() { dio.options.baseUrl = '/cars'; }\n}")).toEqual(["LeagueApi.dio", "dio"]);
    expect(of("void boot(ClubRepo repo, Dio client) { final cars = CarRepo(); repo.dio = client; cars.dio.options.baseUrl = url; }")).toEqual(["CarRepo.dio", "ClubRepo.dio"]);
    expect(of("void boot(repo, api) { repo.dio = Dio(); leagueApi.leagueDio.options.baseUrl = url; }")).toEqual([".dio", ".leagueDio", "leagueDio"]);
    // A client of the file's own, a parameter, a member that is no client.
    expect(of(`class CarApi {\n  final Dio dio = ${V1};\n  void a(Dio other) { dio.options.baseUrl = '/x'; other.options.baseUrl = '/x'; club.name = 'x'; }\n}`)).toBeUndefined();
  });

  it("gives no client to a name a closure, a loop, a pattern or a parameter of any type declares", () => {
    const inClass = (member: string) => read(`final leagueDio = ${V2};\nclass ClubApi {\n  final Dio dio = ${V1};\n  ${member}\n}`).clients;
    for (const member of [
      "Future<void> a(Pool pool) async { await pool.use((dio) => dio.get('/x')); }",
      "Future<void> a(Pool pool) async { await pool.use((club, dio) async { await dio.get('/x'); }); }",
      "Future<void> a(List<Dio> all) async { for (final dio in all) { await dio.get('/x'); } }",
      "Future<void> a(List<Dio> all) async { for (final dio in all) await dio.get('/x'); }",
      "Future<void> a(Pool pool) async { final (dio, _) = pool.take(); await dio.get('/x'); }",
      "Future<void> a(LeagueClient dio) => dio.get('/x');",
      "Future<void> a({required LeagueClient dio}) => dio.get('/x');",
      "Future<void> a() async { late LeagueClient dio; dio = take(); await dio.get('/x'); }",
    ]) expect(inClass(member), member).toEqual([undefined]);
    expect(inClass("Future<void> a(LeagueDio leagueDio) => leagueDio.get('/x');")).toEqual([]);
    // Outside the closure, and with `this.`, the field is meant again.
    expect(inClass("Future<void> a(Pool pool) async {\n    pool.use((dio) => dio.close());\n    await dio.get('/x');\n  }\n  Future<void> b(Dio dio) => this.dio.get('/x');")).toEqual(["ClubApi.dio", "ClubApi.dio"]);
    expect(inClass("Future<void> a() => leagueDio.get('/x');")).toEqual(["leagueDio"]);
    // The last call of an initializer list takes arguments, not parameters: the body still means the field and the file's client.
    expect(inClass("final ClubRepo _repo;\n  ClubApi() : _repo = ClubRepo(dio, leagueDio) {\n    dio.get('/x');\n    leagueDio.get('/y');\n  }"))
      .toEqual(["ClubApi.dio", "leagueDio"]);
  });

  it("takes a client given to another object for nobody's of this class", () => {
    const r = read(`class ClubSetup {\n  final Dio dio;\n  ClubSetup(this.dio);\n  void boot(ClubRepo repo) { repo.dio = ${V1}; }\n  Future<void> a() async { await dio.get('/x'); }\n}`);
    expect(r).toEqual({ bases: {}, refs: {}, clients: [undefined] });
  });

  it("reads a class alias and a mixin class by their own names", () => {
    expect(read(`mixin Log {}\nclass Held = Base with Log;\nclass ClubApi { static final Dio dio = ${V2}; }\nmixin class CarApi { final Dio _dio = ${V1}; }`).bases)
      .toEqual({ "ClubApi.dio": "/api/v2", "CarApi._dio": "/api/v1" });
  });

  it("answers for a file's every request without reading the class again", () => {
    const rows = Array.from({ length: 12_000 }, (_, i) => `  Future<void> load${i}() async { await leagueDio.get('/clubs/${i}'); }`);
    const lines = [`final leagueDio = ${V2};`, "class ClubApi {", ...rows, "}"];
    const start = performance.now();
    const dio = dioClients(lines);
    expect(rows.every((_, i) => dio.clientAt(i + 2, lines[i + 2]!.indexOf("leagueDio"), "leagueDio") === "leagueDio")).toBe(true);
    // Re-reading the class for each request takes over 7 s here.
    expect(performance.now() - start).toBeLessThan(3000);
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
      // The program's start gives the client another base: the one it was built with is not stated.
      "app/lib/match_service.dart": "import 'package:dio/dio.dart';\nclass MatchService {\n  static final Dio _dio = Dio(BaseOptions(baseUrl: 'http://localhost:3000/api/v1'));\n  static Dio get dio => _dio;\n  static Future<void> own() async { await _dio.get('/matches/own'); }\n}\n",
      "app/lib/main.dart": "import 'match_service.dart';\nFuture<void> main() async {\n  MatchService.dio.options.baseUrl = 'http://localhost:3000/api/v2';\n  await MatchService.dio.get('/matches');\n}\n",
      // The Android emulator's name for the developer's machine, and that machine's address on the local network.
      "app/lib/player_api.dart": "import 'package:dio/dio.dart';\nclass PlayerApi {\n  final Dio _dio = Dio(BaseOptions(baseUrl: 'http://10.0.2.2:3000/api/v2'));\n  Future<void> a() async { await _dio.get('/players'); }\n}\n",
      // The ticket office's own server on the local network: no server here listens on its port.
      "app/lib/ticket_api.dart": "import 'package:dio/dio.dart';\nclass TicketApi {\n  final Dio _dio = Dio(BaseOptions(baseUrl: 'http://10.20.0.7:8443'));\n  Future<void> a() async { await _dio.get('/referees'); }\n}\n",
      "app/lib/staff_api.dart": "import 'package:dio/dio.dart';\nclass StaffApi {\n  final Dio _dio = Dio(BaseOptions(baseUrl: 'http://192.168.1.20:3000/api/v2'));\n  Future<void> a() async { await _dio.get('/staff'); }\n}\n",
      "api/package.json": JSON.stringify({ name: "league-api", dependencies: { express: "4" } }),
      "api/server.js": `const express = require('express');
const app = express();
app.get('/api/v1/clubs', (req, res) => res.json([]));
app.get('/api/v2/clubs', (req, res) => res.json([]));
app.get('/clubs', (req, res) => res.json([]));
app.get('/cars', (req, res) => res.json([]));
app.get('/api/v1/cars', (req, res) => res.json([]));
app.get('/api/v1/matches', (req, res) => res.json([]));
app.get('/api/v2/matches', (req, res) => res.json([]));
app.get('/api/v1/matches/own', (req, res) => res.json([]));
app.get('/api/v2/matches/own', (req, res) => res.json([]));
app.get('/api/v1/players', (req, res) => res.json([]));
app.get('/api/v2/players', (req, res) => res.json([]));
app.get('/api/v1/staff', (req, res) => res.json([]));
app.get('/api/v2/staff', (req, res) => res.json([]));
app.get('/referees', (req, res) => res.json([]));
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

  it("links no call at the base another file replaces", () => {
    const exact = links.filter((l) => l.url.includes("/matches") && l.matchedVia === "exact");
    expect(exact).toEqual([]);
    expect(links.some((l) => l.url.includes("/matches") && l.confidence === "EXTRACTED")).toBe(false);
  });

  it("links a base on the emulator's host or a private address to the routes here", () => {
    expect(links.filter((l) => l.url.endsWith("/players")).map((l) => [l.url, l.routePath, l.matchedVia])).toEqual([["/api/v2/players", "/api/v2/players", "exact"]]);
    expect(links.filter((l) => l.url.endsWith("/staff")).map((l) => [l.url, l.routePath, l.matchedVia])).toEqual([["/api/v2/staff", "/api/v2/staff", "exact"]]);
  });

  it("links no call to a private address on a port no server here listens on", () => {
    expect(links.filter((l) => l.url.endsWith("/referees"))).toEqual([]);
  });

  it("leaves a client whose class two files declare without a base", () => {
    expect(links.filter((l) => l.url.endsWith("/cars")).map((l) => l.routePath)).toEqual(["/cars"]);
  });
});
