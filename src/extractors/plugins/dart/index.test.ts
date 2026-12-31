import { describe, it, expect } from "vitest";
import { dartSpec } from "./index.js";
import {
  extractCallsFromBody,
  extractFunctionsWithSpec,
} from "../shared/regex-base.js";

const fns = (src: string) => extractFunctionsWithSpec(src.split("\n"), dartSpec);
const fnNames = (src: string) => fns(src).map((f) => f.name);
const classes = (src: string) => dartSpec.extractClasses!(src.split("\n"), []);
const imports = (src: string) => dartSpec.extractImports!(src.split("\n"));
const dataSources = (src: string) => dartSpec.extractDataSources!(src.split("\n"), []);
const routes = (src: string) => dartSpec.extractRoutes!(src.split("\n"), []);

describe("dartSpec — functions", () => {
  it("captures typed top-level functions, methods and arrow bodies", () => {
    const f = fns(`
      void main() {
        runApp(MyApp());
      }

      Future<Player> fetchPlayer(int id) async {
        return Player.fromJson({});
      }

      int add(int a, int b) => a + b;

      Widget build(BuildContext context) {
        return Container();
      }
    `);
    const byName = Object.fromEntries(f.map((x) => [x.name, x]));
    expect(Object.keys(byName).sort()).toEqual(["add", "build", "fetchPlayer", "main"]);
    expect(byName["fetchPlayer"]).toMatchObject({ isAsync: true, returnType: "Future<Player>" });
    expect(byName["add"]).toMatchObject({ returnType: "int" });
    expect(byName["main"]!.returnType).toBeNull(); // void → null
  });

  it("marks leading-underscore names as private (not exported)", () => {
    const f = fns(`
      String _secret() => 'x';
      String publicName() => 'y';
    `);
    expect(f.find((x) => x.name === "_secret")!.isExported).toBe(false);
    expect(f.find((x) => x.name === "publicName")!.isExported).toBe(true);
  });

  it("does NOT mistake Flutter trailing-closure calls for declarations", () => {
    const names = fnNames(`
      void build() {
        setState(() {
          counter++;
        });
        Future.delayed(Duration(seconds: 1), () {
          doThing();
        });
        items.where((e) {
          return e.active;
        });
      }
    `);
    // Only the real declaration `build` — never setState/Future/where/doThing.
    expect(names).toEqual(["build"]);
  });

  it("does NOT mistake control flow or assignments for declarations", () => {
    const names = fnNames(`
      void run() {
        if (ready) {
          start();
        }
        for (var x in items) {
          process(x);
        }
        while (going) {
          tick();
        }
        final cb = (int i) {
          return i;
        };
      }
    `);
    expect(names).toEqual(["run"]);
  });
});

describe("dartSpec — classes", () => {
  it("captures classes, mixins, extensions, enums with extends/with/implements", () => {
    const c = classes(`
      abstract class Repository<T> {
        Future<List<T>> getAll();
      }

      class HomePage extends StatefulWidget with WidgetsBindingObserver implements Disposable {
        Widget build(BuildContext context) {
          return Container();
        }
      }

      mixin Loggable on Object {
        void log(String m) => print(m);
      }

      extension StringExt on String {
        String shout() => toUpperCase();
      }

      enum Status { active, inactive }
    `);
    const byName = Object.fromEntries(c.map((x) => [x.name, x]));
    expect(Object.keys(byName).sort()).toEqual(
      ["HomePage", "Loggable", "Repository", "StringExt", "Status"].sort(),
    );
    expect(byName["HomePage"]).toMatchObject({ extends: "StatefulWidget" });
    expect(byName["HomePage"]!.implements.sort()).toEqual(["Disposable", "WidgetsBindingObserver"]);
    expect(byName["Loggable"]).toMatchObject({ extends: "Object" });
  });
});

describe("dartSpec — imports", () => {
  it("captures package/dart/relative imports with aliases and show clauses", () => {
    const imp = imports(`
      import 'package:flutter/material.dart';
      import 'package:http/http.dart' as http;
      import 'dart:convert';
      import '../models/player.dart' show Player, Game;
      export 'src/widget.dart';
    `);
    const bySource = Object.fromEntries(imp.map((x) => [x.source, x]));
    expect(bySource["package:flutter/material.dart"]).toBeDefined();
    expect(bySource["package:http/http.dart"]!.specifiers).toEqual(["http"]);
    expect(bySource["../models/player.dart"]!.specifiers).toEqual(["Player", "Game"]);
    expect(bySource["dart:convert"]).toBeDefined();
  });

  it("puts an unprefixed import's names in scope — those `show` names — and never a prefixed one's or an export's", () => {
    const imp = imports(`
      import 'src/util.dart';
      import 'src/kit.dart' show washCar, polishCar;
      import 'src/garage.dart' as garage;
      export 'src/widget.dart';
    `);
    expect(imp.map((x) => [x.source, x.inScope])).toEqual([
      ["src/util.dart", { module: "src/util.dart" }],
      ["src/kit.dart", { module: "src/kit.dart", names: ["washCar", "polishCar"] }],
      ["src/garage.dart", undefined],
      ["src/widget.dart", undefined],
    ]);
  });

  it("leaves the names out that an import hides, and binds none of them", async () => {
    const { extractWithRegex } = await import("../../../core/regex-extractor.js");
    const a = extractWithRegex(`
      import 'src/kit.dart' hide washCar, polishCar;
      import 'src/club.dart' show Club, hide
          hide Coach;
      import 'src/garage.dart' as garage hide Car;
      export 'src/league.dart' hide Table;
      export 'src/cup.dart' show Final hide Table;
    `, "lib/race.dart", "dart");
    expect(a.imports.map((i) => [i.source, i.specifiers, i.inScope])).toEqual([
      ["src/kit.dart", [], { module: "src/kit.dart", except: ["washCar", "polishCar"] }],
      ["src/club.dart", ["Club", "hide"], { module: "src/club.dart", names: ["Club", "hide"], except: ["Coach"] }],
      ["src/garage.dart", ["garage"], undefined],
      ["src/league.dart", [], undefined],
      ["src/cup.dart", ["Final"], undefined],
    ]);
    expect(a.exports.filter((e) => e.kind === "re-export").map((e) => [e.name, e.source])).toEqual([["*", "src/league.dart"], ["Final", "src/cup.dart"]]);
  });

  it("binds the prefix alone, whatever the import shows", () => {
    const imp = imports(`
      import 'src/garage.dart' as garage show Car;
      import 'src/pitch.dart' deferred as pitch;
      import 'src/club.dart' show Club;
    `);
    expect(imp.map((i) => [i.specifiers, i.isNamespace, i.namesOnly])).toEqual([[["garage"], true, true], [["pitch"], true, true], [["Club"], false, undefined]]);
  });

  it("reads every branch of a conditional import over several lines, the first one in scope", () => {
    const imp = imports(`
      import 'src/io_stub.dart'
          if (dart.library.io) 'src/io_native.dart'
          if (dart.library.html) 'src/io_web.dart'
          as io;
      import 'src/clock_stub.dart' if (dart.library.html) 'src/clock_web.dart';
    `);
    expect(imp.map((x) => [x.source, x.specifiers, x.inScope?.module ?? null, x.line])).toEqual([
      ["src/io_stub.dart", ["io"], null, 2],
      ["src/io_native.dart", ["io"], null, 2],
      ["src/io_web.dart", ["io"], null, 2],
      ["src/clock_stub.dart", [], "src/clock_stub.dart", 6],
      ["src/clock_web.dart", [], null, 6],
    ]);
  });

  it("reads a part as one scope with its library, and nothing from \`part of\`", () => {
    expect(imports(`part 'club.g.dart';`).map((x) => [x.source, x.inScope])).toEqual([["club.g.dart", { module: "club.g.dart", shared: true }]]);
    expect(imports(`part of 'club.dart';`)).toEqual([]);
  });
});

describe("dartSpec — calls", () => {
  it("names a call on what a static method returns as the tree-sitter front end does", () => {
    const lines = ["void main() {", "  ClubRepo.make().save(club);", "}"];
    const calls = extractCallsFromBody(lines, 0, 3, dartSpec.lineCommentPrefixes, dartSpec.callPatterns).map((c) => c.name);
    expect(calls).toContain("ClubRepo.make().save");
  });
});

describe("dartSpec — data sources", () => {
  it("reads a client call whose verb is on the next line, and no Drift statement from a Bloc event or a cascade (real-repo FP)", () => {
    const ds = dataSources(`
      final response = await http
          .get(Uri.parse('https://api.example.com/fixtures'), headers: headers);
      context.read<MatchBloc>().add(MatchEvent.delete(widget.match));
      final delta = Delta()..delete(keyword.length);
      final rows = await (select(db.clubEntity)).get();
    `);
    expect(ds.filter((d) => d.kind === "api-call").map((d) => `${d.name} ${d.target} @${d.line}`)).toEqual([
      "http.get https://api.example.com/fixtures @3",
    ]);
    expect(ds.filter((d) => d.kind === "database").map((d) => d.entity)).toEqual(["ClubEntity"]);
  });

  it("surfaces http/dio client calls as api-call with the URL target", () => {
    const ds = dataSources(`
      final res = await http.get(Uri.parse('https://api.example.com/players'));
      final r2 = await _dio.post('/cars', data: body);
      final r3 = await apiClient.delete('/balls/42');
    `).filter((d) => d.kind === "api-call");
    const byName = Object.fromEntries(ds.map((d) => [d.name, d]));
    expect(byName["http.get"]).toMatchObject({ target: "https://api.example.com/players" });
    expect(byName["_dio.post"]).toMatchObject({ target: "/cars" });
    expect(byName["apiClient.delete"]).toMatchObject({ target: "/balls/42" });
  });

  it("reads a call on a class's static client, on one line or with the verb on the next (real-repo shape)", () => {
    const ds = dataSources(`
      final uri = Uri.parse('$url/users/me');
      final response = await NetworkRepository.client.get(uri);
      final res = await NetworkRepository.client
          .get(Uri.parse("$baseUrl/.well-known/league"))
          .timeout(const Duration(seconds: 5));
      final cached = Store.cache.get(key);
    `).filter((d) => d.kind === "api-call");
    expect(ds.map((d) => `${d.name} ${d.target} @${d.line}`)).toEqual([
      "client.get ${url}/users/me @3",
      "client.get ${baseUrl}/.well-known/league @5",
    ]);
  });

  it("reads a call on a client its declared type names, whatever the field is called (real-repo shape)", () => {
    const ds = dataSources(`
      class LeagueGateway {
        final Dio _leagueDio;
        final http.Client transport;
        LeagueGateway(this._leagueDio, this.transport);
        Future<void> load() async {
          final response = await _leagueDio.get("/clubs/sessions");
          await _leagueDio.post(
            "/clubs/restore",
            data: {"id": id},
          );
          await transport.get(Uri.parse('https://league.example.com/table'));
          final cached = _cache.get(key);
        }
      }
    `).filter((d) => d.kind === "api-call");
    expect(ds.map((d) => `${d.name} ${d.target} @${d.line}`)).toEqual([
      "_leagueDio.get /clubs/sessions @7",
      "_leagueDio.post /clubs/restore @8",
      "transport.get https://league.example.com/table @12",
    ]);
  });

  it("does NOT treat non-client receivers as HTTP calls", () => {
    const ds = dataSources(`
      list.get(0);
      map.put('k', 'v');
    `).filter((d) => d.kind === "api-call");
    expect(ds).toHaveLength(0);
  });

  it("surfaces Firestore collections and sqflite tables as database with entity", () => {
    const ds = dataSources(`
      final snap = await FirebaseFirestore.instance.collection('players').get();
      await db.insert('cars', row);
      final rows = await db.query('parts', where: 'id = ?');
    `).filter((d) => d.kind === "database");
    const entities = ds.map((d) => d.entity).sort();
    expect(entities).toEqual(["cars", "parts", "players"]);
  });
});

describe("dartSpec — routes", () => {
  it("captures shelf_router API routes", () => {
    const r = routes(`
      final router = Router();
      router.get('/players', listPlayers);
      router.post('/players', createPlayer);
      app.delete('/players/<id>', deletePlayer);
    `);
    expect(r).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: "/players", httpMethod: "GET", handler: "listPlayers", kind: "api" }),
        expect.objectContaining({ path: "/players", httpMethod: "POST", handler: "createPlayer" }),
        expect.objectContaining({ path: "/players/<id>", httpMethod: "DELETE", handler: "deletePlayer" }),
      ]),
    );
  });

  it("captures GoRouter declarative routes as frontend screens", () => {
    const r = routes(`
      GoRoute(path: '/home', builder: (context, state) => const HomePage()),
      GoRoute(path: '/profile/:id', builder: (c, s) => ProfilePage()),
    `);
    expect(r).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: "/home", kind: "frontend", handler: "HomePage" }),
        expect.objectContaining({ path: "/profile/:id", kind: "frontend", handler: "ProfilePage" }),
      ]),
    );
  });

  it("does not treat dio client calls (relative path) as server routes", () => {
    const r = routes(`final r = await dio.get('/players');`);
    expect(r).toHaveLength(0);
  });
});

describe("Flutter closure handlers", () => {
  it("names an inline closure handler and gives it the closure's calls; a forwarding closure keeps its target", async () => {
    const { extractWithRegex } = await import("../../../core/regex-extractor.js");
    const src = `class BackupPage extends ConsumerWidget {
  Widget build(BuildContext context, WidgetRef ref) {
    return Column(children: [
      ElevatedButton(
        onPressed: () => unawaited(ref.read(backupProvider.notifier).startBackup()),
        child: Text('Start'),
      ),
      IconButton(onPressed: () => _save(context), icon: Icon(Icons.save)),
      ListTile(
        onTap: () {
          setState(() => selected = true);
          context.pushRoute(const SettingsRoute());
        },
      ),
    ]);
  }
}`;
    const a = extractWithRegex(src, "lib/backup.page.dart", "dart");
    expect(a.interactiveElements.map((e) => `${e.event}@${e.line}=${e.handler}`)).toEqual([
      "onPressed@5=<onPressed@5>",
      "onPressed@8=_save",
      "onTap@10=<onTap@10>",
    ]);
    const fn = (n: string) => a.functions.find((f) => f.name === n);
    expect(fn("<onPressed@5>")?.calls.map((c) => [c.name, c.receiverQualifier ?? null])).toEqual(
      expect.arrayContaining([
        ["unawaited", null],
        ["ref.read(backupProvider.notifier).startBackup", "backupProvider"],
      ]),
    );
    expect(fn("<onTap@10>")?.calls.map((c) => c.name)).toContain("context.pushRoute");
  });
  it("names the handler branch of a conditional handler, not its condition (real-repo FP)", async () => {
    const { extractWithRegex } = await import("../../../core/regex-extractor.js");
    const src = `class KitButton extends StatelessWidget {
  Widget build(BuildContext context) {
    return Column(children: [
      InkWell(onTap: enable ? onTap : null, child: Text('Kit')),
      InkWell(onTap: busy ? null : _save, child: Text('Save')),
      InkWell(
        onTap: enable
            ? _pickKit
            : null,
      ),
      TextButton(
        onPressed: isActive
            ? null
            : () => context.read<KitBloc>(),
      ),
    ]);
  }
}`;
    const a = extractWithRegex(src, "lib/kit_button.dart", "dart");
    expect(a.interactiveElements.map((e) => `${e.event}@${e.line}=${e.handler}`)).toEqual(["onTap@4=onTap", "onTap@5=_save", "onTap@7=_pickKit", "onPressed@12=context.read"]);
  });
});

describe("dartSpec — request bodies", () => {
  it("states the map package:http's jsonEncode and Dio's data send, across lines and through a local", () => {
    const rows = dataSources(`
      Future<void> save(String name) async {
        await http.post(
          Uri.parse('https://api.example.com/players'),
          headers: {'Content-Type': 'application/json'},
          body: jsonEncode({'name': name, 'age': 3, 'tags': ['a'], 'address': {'city': 'x'}}),
        );
        final payload = {
          'title': 'hello',
          'done': false,
          ...extra,
        };
        await dio.put('/api/drills/1', data: payload);
        await dio.post('/api/ping');
        await dio.get('/api/drills', queryParameters: {'page': 1});
      }
    `).filter((d) => d.kind === "api-call").map((d) => [d.name, d.requestBody ?? null]);
    expect(rows).toEqual([
      ["http.post", { type: "object", properties: { name: {}, age: { type: "integer" }, tags: { type: "array", items: { type: "string" } }, address: { type: "object", properties: { city: { type: "string" } } } } }],
      ["dio.put", { type: "object", properties: { title: { type: "string" }, done: { type: "boolean" } }, additionalProperties: true }],
      ["dio.post", null],
      ["dio.get", null],
    ]);
  });
});

describe("Dart calls through a generated OpenAPI client", () => {
  it("makes a call on a typed *Api field the spec operation it names", async () => {
    const { extractWithRegex } = await import("../../../core/regex-extractor.js");
    const { clientProxyCalls } = await import("../../../core/client-proxies.js");
    const src = `import 'package:league_mobile/repositories/api.repository.dart';
// ignore: import_rule_openapi
import 'package:openapi/api.dart' hide SquadRole;

class SquadApiRepository extends ApiRepository {
  final SquadsApi _api;

  SquadApiRepository(this._api);

  Future<Squad> create(String name) async {
    final response = await checkNull(_api.createSquad(CreateSquadDto(name: name)));
    return Squad.fromDto(response);
  }
}`;
    const a = extractWithRegex(src, "mobile/lib/repositories/squad_api.repository.dart", "dart");
    expect(a.httpClientRegistrations?.map((r) => r.proxyOf)).toEqual(["SquadsApi"]);
    const calls = clientProxyCalls([a]);
    expect(calls.map((c) => `${c.contract?.type}#${c.contract?.method} @${c.line}`)).toEqual(["SquadsApi#createSquad @11"]);
  });
});

describe("Dart platform-channel Api types are not spec clients", () => {
  it("withdraws a pigeon host API from the proxies, keeps the generated client", async () => {
    const { extractWithRegex } = await import("../../../core/regex-extractor.js");
    const { clientProxyCalls } = await import("../../../core/client-proxies.js");
    const pigeon = extractWithRegex(`import 'package:pigeon/pigeon.dart';

@HostApi()
abstract class PitchSensorApi {
  int readLevel();
}`, "mobile/pigeon/pitch_sensor_api.dart", "dart");
    const user = extractWithRegex(`import 'package:openapi/api.dart';
import 'package:league_mobile/platform/pitch_sensor_api.g.dart';

class FixtureService {
  final LeaguesApi _api;
  final PitchSensorApi _sensor;
  FixtureService(this._api, this._sensor);

  Future<void> load() async {
    await _api.getFixtures();
    _sensor.readLevel();
  }
}

class Decoy {
  Future<void> getFixtures() async {}
}`, "mobile/lib/fixture_service.dart", "dart");
    const calls = clientProxyCalls([pigeon, user]);
    expect(calls.map((c) => `${c.contract?.type}#${c.contract?.method}`)).toEqual(["LeaguesApi#getFixtures"]);
  });

  const channelsOf = async (src: string) => {
    const { extractWithRegex } = await import("../../../core/regex-extractor.js");
    return (extractWithRegex(src, "mobile/pigeon/x.dart", "dart").httpClientRegistrations ?? []).filter((r) => r.notHttp).map((r) => r.client);
  };

  it("reads the declaration, not the text: skips comments, annotations and strings", async () => {
    expect(await channelsOf(`@HostApi()\n// one\n// two\n// three\n// four\n// five\n@ConfigurePigeon(PigeonOptions(\n  dartOut: 'x',\n))\nabstract interface class PitchSensorApi {}`)).toEqual(["PitchSensorApi"]);
    expect(await channelsOf(`class Box {\n  @FlutterApi()\n  void tick();\n}\nclass NotApi {}`)).toEqual([]);
    expect(await channelsOf(`/*\n@HostApi()\n*/\nclass NotApi {}\nconst s = '''\n@HostApi()\n''';\nclass AlsoNot {}`)).toEqual([]);
  });

  it("keeps a pigeon file's own generated-client registrations", async () => {
    const { extractWithRegex } = await import("../../../core/regex-extractor.js");
    const a = extractWithRegex(`import 'package:openapi/api.dart';\n\n@HostApi()\nabstract class PitchSensorApi {}\n\nclass S {\n  final LeaguesApi _api;\n  S(this._api);\n}`, "mobile/pigeon/y.dart", "dart");
    expect((a.httpClientRegistrations ?? []).map((r) => `${r.client}:${r.notHttp ? "no" : r.proxyOf}`).sort()).toEqual(["LeaguesApi:LeaguesApi", "PitchSensorApi:no"].sort());
  });

  it("withdraws a name only inside the sub-project that declares the channel", async () => {
    const { extractWithRegex } = await import("../../../core/regex-extractor.js");
    const { clientProxyCalls } = await import("../../../core/client-proxies.js");
    const pigeon = { ...extractWithRegex(`@HostApi()\nabstract class PitchSensorApi {}`, "app/pigeon/p.dart", "dart"), projectId: "app" };
    const user = (path: string, projectId: string) => ({
      ...extractWithRegex(`import 'package:openapi/api.dart';\nclass S {\n  final PitchSensorApi _api;\n  S(this._api);\n  void f() { _api.readLevel(); }\n}`, path, "dart"),
      projectId,
    });
    const calls = clientProxyCalls([pigeon, user("app/lib/a.dart", "app"), user("other/lib/b.dart", "other")]);
    expect(calls.map((c) => c.filePath)).toEqual(["other/lib/b.dart"]);
  });
});

describe("Flutter auto_route navigation", () => {
  it("navigates to the page a route class is generated for", async () => {
    const { extractWithRegex } = await import("../../../core/regex-extractor.js");
    const src = `import 'package:auto_route/auto_route.dart';

@RoutePage()
class SquadPage extends HookConsumerWidget {
  const SquadPage({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    return Scaffold(
      body: TextButton(
        onPressed: () => context.pushRoute(PlayerDetailRoute(playerId: id)),
        child: const Text('Player'),
      ),
      floatingActionButton: FloatingActionButton(onPressed: () => context.replaceRoute(const LoginRoute())),
      bottomNavigationBar: IconButton(onPressed: () => ref.read(appRouterProvider).navigate(const FixturesRoute())),
    );
  }
}`;
    const a = extractWithRegex(src, "mobile/lib/pages/squad.page.dart", "dart");
    expect(a.screens.find((sc) => sc.name === "SquadPage")?.navigatesTo.sort()).toEqual(["FixturesPage", "LoginPage", "PlayerDetailPage"]);
  });

  it("navigates through the widgets of its file it builds, never through another screen's (real-repo FP)", async () => {
    const { extractWithRegex } = await import("../../../core/regex-extractor.js");
    const src = `@RoutePage()
class GaragePage extends StatefulWidget {
  const GaragePage({super.key});
  @override
  State<GaragePage> createState() => _GaragePageState();
}

class _GaragePageState
    extends State<GaragePage> {
  @override
  Widget build(BuildContext context) {
    return Scaffold(body: Column(children: [const _CarList(), _ServiceCard(car: car)]));
  }
}

class _CarList extends StatelessWidget {
  const _CarList();
  @override
  Widget build(BuildContext context) => ListView(children: [_CarTile(car: car)]);
}

class _CarTile extends StatelessWidget {
  const _CarTile({required this.car});
  @override
  Widget build(BuildContext context) => ListTile(onTap: () => context.pushRoute(CarDetailRoute(id: car.id)));
}

class _ServiceCard extends StatelessWidget {
  const _ServiceCard({required this.car});
  @override
  Widget build(BuildContext context) => InkWell(onTap: () => context.pushRoute(const ServiceHistoryRoute()));
}

@RoutePage()
class ServiceHistoryPage extends StatelessWidget {
  const ServiceHistoryPage({super.key});
  @override
  Widget build(BuildContext context) => Scaffold(body: _Unused());
}

class _Unused extends StatelessWidget {
  @override
  Widget build(BuildContext context) => TextButton(onPressed: () => context.pushRoute(const TyreRoute()));
}`;
    const a = extractWithRegex(src, "mobile/lib/pages/garage.page.dart", "dart");
    expect(a.screens.map((sc) => `${sc.name} → ${sc.navigatesTo.sort().join(", ")}`)).toEqual([
      "GaragePage → CarDetailPage, ServiceHistoryPage",
      "ServiceHistoryPage → TyrePage",
    ]);
  });
});

describe("Flutter navigation helpers", () => {
  it("names a function that pushes the widget it is handed, and the widgets a page hands to a function", async () => {
    const { extractWithRegex } = await import("../../../core/regex-extractor.js");
    const util = extractWithRegex(`import 'package:flutter/material.dart';

Future<T?> openPage<T extends Object>(
  BuildContext context,
  Widget page, {
  bool fade = false,
}) {
  return Navigator.of(context).push(_buildPageRoute(page));
}

PageRouteBuilder<T> _buildPageRoute<T extends Object>(Widget page) {
  return PageRouteBuilder(pageBuilder: (context, a, b) => page);
}

void logTap(BuildContext context, Widget source) {
  print(source);
}
`, "packages/pit_utils/lib/navigation.dart", "dart");
    expect(util.navigationHelpers).toEqual(["openPage"]);

    const page = extractWithRegex(`class GaragePage extends StatelessWidget {
  const GaragePage({super.key});
  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: ListTile(
        onTap: () async {
          await openPage<bool>(
            context,
            const ServiceHistoryPage(),
          );
          openPage(context, CarDetailPage(car: car));
        },
      ),
    );
  }
}`, "lib/ui/garage_page.dart", "dart");
    expect(page.uiComponents?.find((c) => c.name === "GaragePage")?.navigatesVia).toEqual({ openPage: ["CarDetailPage", "ServiceHistoryPage"] });
  });

  it("makes a StatefulWidget a screen when its State renders the Scaffold, but not a private body widget (real-repo shape)", async () => {
    const { extractWithRegex } = await import("../../../core/regex-extractor.js");
    const a = extractWithRegex(`class TyreSettings extends StatefulWidget {
  const TyreSettings({super.key});
  @override
  State<TyreSettings> createState() => _TyreSettingsState();
}

class _TyreSettingsState
    extends State<TyreSettings> {
  @override
  Widget build(BuildContext context) => Scaffold(body: const _TyreBody());
}

class _TyreBody extends StatefulWidget {
  const _TyreBody();
  @override
  State<_TyreBody> createState() => _TyreBodyState();
}

class _TyreBodyState extends State<_TyreBody> {
  @override
  Widget build(BuildContext context) => Scaffold(body: Text("tyres"));
}`, "lib/ui/settings/tyre_settings.dart", "dart");
    expect(a.screens.map((sc) => sc.name)).toEqual(["TyreSettings"]);
  });
});

describe("Flutter UI components", () => {
  it("reports what each widget builds from other files, the arguments it passes and its constructor's default widgets", async () => {
    const { extractWithRegex } = await import("../../../core/regex-extractor.js");
    const src = `class Timeline extends ConsumerStatefulWidget {
  const Timeline({super.key, this.appBar = const MainAppBar(floating: true), this.bottomSheet});
  final Widget? appBar;
  @override
  ConsumerState<Timeline> createState() => _TimelineState();
}

class _TimelineState extends ConsumerState<Timeline> {
  @override
  Widget build(BuildContext context) => Stack(children: [const StatusButton(), _Grid(onTap: () => showDialog(context: context, builder: (_) => const PitDialog()))]);
}

class _Grid extends StatelessWidget {
  const _Grid({required this.onTap});
  @override
  Widget build(BuildContext context) => InkWell(onTap: () => context.pushRoute(CarDetailRoute(id: 7)));
}

class PitStopAction extends ActionBuilder {
  const PitStopAction();
  ActionItem create(BuildContext context) => ActionItem(onAction: () => context.pushRoute(const PitStopRoute()));
}`;
    const a = extractWithRegex(src, "lib/widgets/timeline.dart", "dart");
    expect(a.uiComponents).toEqual([
      {
        name: "Timeline", line: 1,
        builds: ["InkWell", "Stack", "StatusButton"],
        navigatesTo: ["CarDetailPage", "PitDialog"],
        passes: { InkWell: ["onTap"], Stack: ["children"] },
        defaults: { appBar: ["MainAppBar"] },
      },
      { name: "PitStopAction", line: 19, builds: [], navigatesTo: ["PitStopPage"] },
    ]);
    const page = extractWithRegex(`@RoutePage()
class ShowroomPage extends StatelessWidget {
  const ShowroomPage({super.key});
  @override
  Widget build(BuildContext context) => Scaffold(body: Timeline(appBar: ShowroomBar(title: 'Cars'), bottomSheet: const GarageSheet()));
}`, "lib/pages/showroom.page.dart", "dart");
    expect(page.uiComponents).toEqual([
      { name: "ShowroomPage", line: 2, builds: ["GarageSheet", "Scaffold", "ShowroomBar", "Timeline"], navigatesTo: [], passes: { Scaffold: ["body"], ShowroomBar: ["title"], Timeline: ["appBar", "bottomSheet"] } },
    ]);
  });

  it("folds a widget of its own file without the default its builder overrides", async () => {
    const { extractWithRegex } = await import("../../../core/regex-extractor.js");
    const a = extractWithRegex(`class Timeline extends StatelessWidget {
  const Timeline({super.key, this.appBar = const _MainAppBar()});
  @override
  Widget build(BuildContext context) => Column(children: [appBar]);
}

class _MainAppBar extends StatelessWidget {
  const _MainAppBar();
  @override
  Widget build(BuildContext context) => IconButton(onPressed: () => context.pushRoute(const PitRoute()));
}

@RoutePage()
class ShowroomPage extends StatelessWidget {
  @override
  Widget build(BuildContext context) => Scaffold(body: Timeline(appBar: Text('Cars')));
}

@RoutePage()
class GaragePage extends StatelessWidget {
  @override
  Widget build(BuildContext context) => Scaffold(body: const Timeline());
}`, "lib/pages/cars.page.dart", "dart");
    expect(a.screens.map((sc) => `${sc.name} → ${sc.navigatesTo.join(", ")}`)).toEqual(["ShowroomPage → ", "GaragePage → PitPage"]);
  });
});

describe("Dart raw SQL", () => {
  it("reads the tables Drift custom statements and sqflite raw queries name", async () => {
    const { extractWithRegex } = await import("../../../core/regex-extractor.js");
    const src = "class LogRepository {\n" +
      "  Future<int> count() async {\n" +
      "    final rows = await logDb.customSelect('SELECT COUNT(*) FROM logger_messages').get();\n" +
      "    return rows.length;\n" +
      "  }\n" +
      "  Future<void> migrate() async {\n" +
      "    await _db.customStatement('''\n" +
      "      UPDATE remote_fixture_entity SET kickoff = NULL WHERE id = $id\n" +
      "    ''');\n" +
      "  }\n" +
      "  Future<List<Map>> squad(Database db) => db.rawQuery('SELECT * FROM players WHERE club_id = ?', [1]);\n" +
      "}\n";
    const a = extractWithRegex(src, "mobile/lib/repositories/log.repository.dart", "dart");
    expect(a.dataSources.filter((d) => d.kind === "database" && d.entity).map((d) => `${d.name} ${d.entity} ${d.access} @${d.line}`)).toEqual([
      "db.customSelect logger_messages read @3",
      "db.customStatement remote_fixture_entity write @7",
      "db.rawQuery players read @11",
    ]);
  });
});

describe("dartSpec — `$` in identifiers and barrel exports", () => {
  it("reads a function and a call whose name holds a `$`", () => {
    const src = `void make$Club() {}\nvoid go() {\n  make$Club();\n  repo.load$All();\n  print('$name(x)');\n}\n`;
    expect(fnNames(src)).toEqual(["make$Club", "go"]);
    const go = fns(src).find((f) => f.name === "go")!;
    expect(go.calls.map((c) => c.name)).toEqual(["make$Club", "repo.load$All"]);
  });

  it("records a barrel's `export` as a re-export, the `show` names one by one", () => {
    const rows = (src: string) => dartSpec.extractReExports!(src.split("\n")).map((e) => `${e.name} ${e.source}`);
    expect(rows(`export 'src/club.dart';\nimport 'src/other.dart';\n`)).toEqual(["* src/club.dart"]);
    expect(rows(`export 'src/club.dart' show Club, Match;\n`)).toEqual(["Club src/club.dart", "Match src/club.dart"]);
  });
});

describe("Flutter closure handlers — a call through a class's static field (real-repo FP)", () => {
  it("names `Garage.instance.park()` in a closure from the class head, never `instance.park` with its head cut", async () => {
    const { extractWithRegex } = await import("../../../core/regex-extractor.js");
    const src = `class ParkButton extends StatelessWidget {
  Widget build(BuildContext context) {
    return GestureDetector(
      onDoubleTap: () async => Garage.instance.park(),
      child: Text('Park'),
    );
  }
}`;
    const a = extractWithRegex(src, "lib/park_button.dart", "dart");
    const calls = a.functions.find((f) => f.name === "<onDoubleTap@4>")?.calls ?? [];
    expect(calls.map((c) => c.name)).toContain("Garage.instance.park");
    expect(calls.some((c) => c.name === "instance.park")).toBe(false);
  });
});
