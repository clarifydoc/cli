import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import type { ProjectAnalysis } from "../../../types/analysis.js";
import { goRoutes } from "./go-router.js";

/** GoRoutes whose path is a screen's `routeName` constant, declared in the screen's file (real-repo FP: 0 of 35 routes read). */
const FILES: Record<string, string> = {
  "pubspec.yaml": "name: league\ndependencies:\n  flutter:\n    sdk: flutter\n  go_router: ^14.0.0\n",
  "lib/screens/club_screen.dart": `import 'package:flutter/material.dart';

class ClubScreen extends StatelessWidget {
  static const routeName = '/clubs';
  const ClubScreen({super.key});
  Widget build(BuildContext context) => TextButton(
        onPressed: () => context.push(MatchScreen.routeName),
        child: const Text('Matches'),
      );
}
`,
  "lib/screens/match_screen.dart": `import 'package:flutter/material.dart';

class MatchScreen extends StatelessWidget {
  static const routeName = '/matches';
  const MatchScreen({super.key});
  Widget build(BuildContext context) => const Text('Matches');
}
`,
  "lib/router.dart": `import 'package:go_router/go_router.dart';
import 'screens/club_screen.dart';
import 'screens/match_screen.dart';

final router = GoRouter(routes: [
  GoRoute(
    path: ClubScreen.routeName,
    pageBuilder: (context, state) => FadePage(
      child: const ClubScreen(),
      name: ClubScreen.routeName,
    ),
  ),
  GoRoute(
    name: MatchScreen.routeName,
    path: MatchScreen.routeName,
    builder: (context, state) => const MatchScreen(),
  ),
]);
`,
};

describe("GoRouter routes", () => {
  it("read a literal path written on the line after GoRoute(, and leave a child route's path to the child", () => {
    const routes = goRoutes(`GoRoute(
  path: '/league',
  builder: (c, s) => const LeaguePage(),
  routes: [
    GoRoute(path: 'table', builder: (c, s) => const TablePage()),
  ],
)`.split("\n"), []);
    expect(routes.map((r) => `${r.path} ${r.handler} @${r.line}`)).toEqual(["/league LeaguePage @1", "table TablePage @5"]);
    const shell = goRoutes(["GoRoute(path: '/', pageBuilder: (c, s) => FadePage(child: child))"], []);
    expect(shell.map((r) => `${r.path} ${r.handler}`)).toEqual(["/ null"]);
  });
});

describe("GoRouter routes through a screen's constant", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-gorouter-"));
    for (const [rel, text] of Object.entries(FILES)) {
      await mkdir(dirname(join(dir, "app", rel)), { recursive: true });
      await writeFile(join(dir, "app", rel), text);
    }
    await analyze({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    summary = await loadReportSummary(join(dir, "out"));
  }, 60_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("are served at the constant's value and render the widget the page builds", () => {
    const routes = summary.routeMap.filter((r) => r.filePath === "lib/router.dart").map((r) => `${r.path} ${r.handler}`).sort();
    expect(routes).toEqual(["/clubs ClubScreen", "/matches MatchScreen"]);
    expect(summary.screens.filter((s) => s.routePath).map((s) => `${s.filePath} ${s.routePath}`).sort()).toEqual([
      "lib/screens/club_screen.dart /clubs",
      "lib/screens/match_screen.dart /matches",
    ]);
  });

  it("let a screen navigate to another through the other's constant", () => {
    expect(summary.screens.find((s) => s.name === "ClubScreen")?.navigatesTo).toEqual(["MatchScreen"]);
  });
});

describe("the screen an app opens on", () => {
  it("marks the GoRoute `initialLocation` names, and a MaterialApp `home:` and `initialRoute`", async () => {
    const { materialRoutes } = await import("./go-router.js");
    const go = goRoutes(`final router = GoRouter(
  initialLocation: '/kickoff',
  routes: [
    GoRoute(path: '/clubs', builder: (c, s) => ClubsPage()),
    GoRoute(path: '/kickoff', builder: (c, s) => KickoffPage()),
  ],
);`.split("\n"), undefined);
    expect(go.filter((r) => r.startup).map((r) => r.path)).toEqual(["/kickoff"]);
    const home = materialRoutes(`return MaterialApp(home: const KickoffPage());`.split("\n"), undefined);
    expect(home).toMatchObject([{ componentPath: "KickoffPage", navigation: true, startup: "main" }]);
    const table = materialRoutes(`MaterialApp(initialRoute: '/clubs', routes: {'/clubs': (c) => ClubsPage(), '/kickoff': (c) => KickoffPage()})`.split("\n"), undefined);
    expect(table.filter((r) => r.startup).map((r) => r.componentPath)).toEqual(["ClubsPage"]);
  });
});

describe("MaterialApp with both home and initialRoute", () => {
  it("opens on the initialRoute when it is not '/', else on home", async () => {
    const { materialRoutes } = await import("./go-router.js");
    const started = (src: string) => materialRoutes([src], undefined).filter((r) => r.startup).map((r) => r.componentPath);
    const table = "routes: {'/match': (c) => MatchPage(), '/': (c) => KickoffPage()}";
    expect(started(`MaterialApp(home: KickoffPage(), initialRoute: '/match', ${table})`)).toEqual(["MatchPage"]);
    expect(started(`MaterialApp(home: KickoffPage(), initialRoute: '/', ${table})`)).toEqual(["KickoffPage"]);
  });
});

describe("GoRouter whose routes are built outside the call", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  const files: Record<string, string> = {
    "pubspec.yaml": "name: league\ndependencies:\n  flutter:\n    sdk: flutter\n  go_router: ^14.0.0\n",
    "lib/router.dart": `import 'package:go_router/go_router.dart';
import 'routes.dart';

final router = GoRouter(
  observers: [LeagueObserver()],
  initialLocation: '/',
  routes: leagueRoutes(),
);
`,
    "lib/routes.dart": `import 'package:go_router/go_router.dart';
import 'pages.dart';

List<RouteBase> leagueRoutes() => [
  GoRoute(path: '/', builder: (_, __) => const KickoffPage()),
  GoRoute(path: '/squad', builder: (_, __) => const SquadPage()),
];
`,
    "lib/pages.dart": `import 'package:flutter/material.dart';
class KickoffPage extends StatelessWidget { const KickoffPage({super.key}); Widget build(BuildContext c) => const Text('Kickoff'); }
class SquadPage extends StatelessWidget { const SquadPage({super.key}); Widget build(BuildContext c) => const Text('Squad'); }
`,
    "example/pubspec.yaml": "name: league_example\ndependencies:\n  flutter:\n    sdk: flutter\n  go_router: ^14.0.0\n",
    "example/lib/main.dart": `import 'package:go_router/go_router.dart';
import 'package:flutter/material.dart';
final demo = GoRouter(initialLocation: '/', routes: [GoRoute(path: '/', builder: (_, __) => const DemoPage())]);
class DemoPage extends StatelessWidget { const DemoPage({super.key}); Widget build(BuildContext c) => const Text('Demo'); }
`,
    "test/router_test.dart": `import 'package:go_router/go_router.dart';
import 'package:flutter/material.dart';
final fake = [GoRoute(path: '/', builder: (_, __) => const FakeStartPage())];
class FakeStartPage extends StatelessWidget { const FakeStartPage({super.key}); Widget build(BuildContext c) => const Text('Fake'); }
`,
  };
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-gorouter-out-"));
    for (const [rel, text] of Object.entries(files)) {
      await mkdir(dirname(join(dir, "app", rel)), { recursive: true });
      await writeFile(join(dir, "app", rel), text);
    }
    await analyze({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    summary = await loadReportSummary(join(dir, "out"));
  }, 60_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("opens on the route of the initial location declared in another file, not a test's or an example's", () => {
    const started = summary.routeMap.filter((r) => r.startup).map((r) => `${r.filePath} ${r.path} ${r.handler}`).sort();
    expect(started).toEqual(["example/lib/main.dart / DemoPage", "lib/routes.dart / KickoffPage"]);
    expect(summary.screens.filter((s) => s.startup).map((s) => s.name).sort()).toEqual(["KickoffPage"]);
  });

  it("composes a nested route's path to match an initial location", () => {
    const nested = (loc: string) => {
      const facts: import("../../../types/analysis.js").RouteFact[] = [];
      const routes = goRoutes(`final r = GoRouter(initialLocation: '${loc}', routes: [
  GoRoute(path: '/league', builder: (c, s) => const LeaguePage(), routes: [
    GoRoute(path: 'table', builder: (c, s) => const TablePage()),
  ]),
]);`.split("\n"), facts);
      return routes.filter((r) => r.startup).map((r) => r.componentPath);
    };
    expect(nested("/league/table")).toEqual(["TablePage"]);
    expect(nested("/league")).toEqual(["LeaguePage"]);
  });
});

describe("auto_route start screen", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  const page = (name: string) => `import 'package:flutter/material.dart';
import 'package:auto_route/auto_route.dart';
@RoutePage()
class ${name} extends StatelessWidget { const ${name}({super.key}); Widget build(BuildContext c) => const Text('x'); }
`;
  const files: Record<string, string> = {
    "pubspec.yaml": "name: league\ndependencies:\n  flutter:\n    sdk: flutter\n  auto_route: ^9.0.0\n",
    "lib/routing/router.dart": `import 'package:auto_route/auto_route.dart';
@AutoRouterConfig(replaceInRouteName: 'Page,Route')
class AppRouter extends RootStackRouter {
  @override
  late final List<AutoRoute> routes = [
    AutoRoute(page: KickoffRoute.page, initial: true),
    AutoRoute(page: LoginRoute.page),
    AutoRoute(
      page: TabShellRoute.page,
      children: [
        AutoRoute(page: SquadRoute.page, initial: true),
        AutoRoute(page: FixturesRoute.page),
      ],
    ),
  ];
}
`,
    "lib/pages/kickoff.page.dart": page("KickoffPage"),
    "lib/pages/login.page.dart": page("LoginPage"),
    "lib/pages/tab_shell.page.dart": page("TabShellPage"),
    "lib/pages/squad.page.dart": page("SquadPage"),
    "lib/pages/fixtures.page.dart": page("FixturesPage"),
    "example/pubspec.yaml": "name: league_example\ndependencies:\n  flutter:\n    sdk: flutter\n  auto_route: ^9.0.0\n",
    "example/lib/router.dart": `import 'package:auto_route/auto_route.dart';
class DemoRouter extends RootStackRouter {
  late final List<AutoRoute> routes = [AutoRoute(page: DemoRoute.page, initial: true)];
}
`,
    "example/lib/demo.page.dart": page("DemoPage"),
    "test/router_test.dart": `import 'package:auto_route/auto_route.dart';
final fake = [AutoRoute(page: LoginRoute.page, initial: true)];
`,
  };
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-autoroute-"));
    for (const [rel, text] of Object.entries(files)) {
      await mkdir(dirname(join(dir, "app", rel)), { recursive: true });
      await writeFile(join(dir, "app", rel), text);
    }
    await analyze({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    summary = await loadReportSummary(join(dir, "out"));
  }, 60_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("marks the page of a top-level `initial: true` route, not a nested default child or a test's route (an example project keeps its own)", () => {
    expect(summary.screens.filter((s) => s.startup).map((s) => `${s.filePath} ${s.name}`).sort()).toEqual(["example/lib/demo.page.dart DemoPage", "lib/pages/kickoff.page.dart KickoffPage"]);
  });
});

describe("start screen review fixes", () => {
  const initials = async (src: string) => {
    const { autoRouteInitials } = await import("./go-router.js");
    const facts: import("../../../types/analysis.js").RouteFact[] = [];
    autoRouteInitials(src.split("\n"), facts);
    return facts.map((f) => (f.data as { page: string }).page);
  };

  it("auto_route: a child list held in a variable is not the router's routes", async () => {
    expect(await initials(`final tabChildren = [
  AutoRoute(page: SquadTabRoute.page, initial: true),
];
class AppRouter extends RootStackRouter {
  late final List<AutoRoute> routes = [
    AutoRoute(page: ShellRoute.page, children: tabChildren),
    AutoRoute(page: KickoffRoute.page),
  ];
}`)).toEqual([]);
  });

  it("auto_route: an `initial` after `children: [...]` is read, and a getter's list is the routes", async () => {
    expect(await initials(`class AppRouter extends RootStackRouter {
  List<AutoRoute> get routes => [
    AutoRoute(page: KickoffRoute.page, children: [AutoRoute(page: SquadRoute.page, initial: true)], initial: true),
  ];
}`)).toEqual(["KickoffPage"]);
  });

  it("go_router: a parent longer than 30 lines still composes its child's path", () => {
    const filler = Array.from({ length: 40 }, (_, i) => `    // line ${i}`).join("\n");
    const routes = goRoutes(`final r = GoRouter(initialLocation: '/league/table/:id/', routes: [
  GoRoute(path: '/league', builder: (c, s) => const LeaguePage(), routes: [
${filler}
    GoRoute(path: 'table/:id', builder: (c, s) => const TablePage()),
  ]),
]);`.split("\n"), []);
    expect(routes.filter((r) => r.startup).map((r) => r.componentPath)).toEqual(["TablePage"]);
  });

  it("go_router: an own-file route without a widget claims the path and marks nothing", () => {
    const facts: import("../../../types/analysis.js").RouteFact[] = [];
    goRoutes(`final r = GoRouter(initialLocation: '/', routes: [GoRoute(path: '/', builder: (c, s) => child)]);`.split("\n"), facts);
    expect(facts.filter((f) => f.kind === "dart:go-initial")).toEqual([]);
  });
});

describe("two GoRoutes on one line", () => {
  it("each keeps its own full path when matching the initial location", () => {
    const routes = goRoutes(`final r = GoRouter(initialLocation: '/league/', routes: [
  GoRoute(path: '/', builder: (c, s) => const KickoffPage()), GoRoute(path: '/league', builder: (c, s) => const TablePage()),
]);`.split("\n"), []);
    expect(routes.filter((r) => r.startup).map((r) => r.componentPath)).toEqual(["TablePage"]);
  });
});

describe("routes with parentheses that never close", () => {
  it("reads 12,000 unbalanced GoRoute( lines in linear time", () => {
    const lines = Array.from({ length: 12000 }, (_, i) => `    GoRoute(path: '/club${i}',`);
    const began = performance.now();
    const routes = goRoutes(lines, []);
    expect(performance.now() - began).toBeLessThan(1000);
    expect(routes).toHaveLength(12000);
  });
});
