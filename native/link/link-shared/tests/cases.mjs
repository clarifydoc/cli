import { FILES } from "../../link-plugins/tests/answers.mjs";

const at = (path, more = {}) => ({ path, ...more });

/** A site with its scripts: relative paths, aliases, compiled endings, entry files, partials, files for one platform. */
const site = [
  at("src/pages/Match.tsx", { project: "web" }),
  at("src/pages/Match.vue", { project: "web" }),
  at("src/pages/match/Table.tsx", { project: "web" }),
  at("src/pages/Club/Table.tsx", { project: "web" }),
  at("src/pages/Club/index.ts", { project: "web" }),
  at("src/pages/Club.tsx", { project: "web" }),
  at("src/lib/router.ts", { project: "web" }),
  at("src/lib/Lineup.ios.tsx", { project: "web" }),
  at("src/lib/Lineup.android.tsx", { project: "web" }),
  at("src/lib/Bench.native.ts", { project: "web" }),
  at("src/lib/Bench.ts", { project: "web" }),
  at("src/lib/index.js", { project: "web" }),
  at("src/theme/_buttons.scss"),
  at("src/theme/_index.scss"),
  at("src/theme/colors.scss"),
  at("src/theme/colors.ts"),
  at("server/router.js", { project: "server" }),
  at("server/Referee.ts", { project: "server" }),
  at("server/Bench.ts", { project: "server" }),
  at("tools/referee.ts"),
  at("index.ts"),
  at(".kickoffrc.ts"),
  at("src/.graph.ts"),
  at("config/router"),
];
const SITE = [
  ...["./Match", "./Match.tsx", "./Match.vue", "./Match.js", "./Match.jsx", "./Match.css", "./match", "./match/Table", "./Club", "./Club/", "./Club/index", "./Club/index.js", "./Table", "../lib/router", "../lib/router.js"],
  ...["../lib/router.mjs", "../lib/router.js?raw", "../lib/router?raw#a", "../lib/router#a?b", "../lib/#router/x", "../lib", "../lib/", "../lib/.", "../lib//router", "..", "../", ".", "./", "../..", "../../index", "../../../index", "../../../../server/router"],
  ...["../lib/Lineup", "../lib/Lineup.ios", "../lib/Bench", "../lib/Bench.native", "../theme/buttons", "../theme/_buttons", "../theme", "../theme/colors", "../theme/colors.scss", "../theme/index", ".graph", "..graph", "..lib.router", "...server.router"],
  ...["....", ".kickoffrc", ".kickoffrc.ts", ".graph.ts", "@/lib/router", "~/lib/router", "@/lib/router.ts", "@/router", "@/router.js", "~/Lineup", "~/Lineup.ios", "@/lib/ROUTER", "@/", "@//router", "@/lib\n/router", "~router", "@lib/router"],
  ...["router", "Router", "ROUTER", "Referee", "referee", "Table", "table", "Bench", "Lineup", "Match", "Club", "colors", "buttons", "_buttons", "index", "Index", "src", "lib", "pages", "theme", "src/lib", "src/lib/router", "src/lib/router.js"],
  ...["lib/router", "lib/router.ts", "router.ts", "Referee.ts", "pages/Table.tsx", "Club/Table.tsx", "table.tsx", "server/router.js", "config/router", "theme/colors.scss", "colors.scss", "../pages/Match.tsx", "src/pages/../lib/router.ts"],
  ...["react", "react/jsx-runtime", "react.dom", "reactive", "@league/ui", "node:path", "path", "fs/promises", "", "/", "/src/lib/router", "//router", "src\\lib\\router", "\\lib\\router", "lib::router", "lib.router", "src.lib.router", "a b", "constructor", "__proto__", "toString"],
];

/** A server in languages with packages, with namesakes in other packages. */
const league = [
  at("app/src/main/java/com/example/league/model/Club.java", { package: "com.example.league.model", classes: ["Club", "Club.Builder"], functions: ["Club"] }),
  at("app/src/main/java/com/example/league/service/ClubService.java", { package: "com.example.league.service", classes: ["ClubService"] }),
  at("app/src/main/java/com/example/league/service/Kit.java", { package: "com.example.league.service", classes: ["Helper"] }),
  at("app/src/main/java/com/example/cup/tables/Kit.java", { package: "com.example.cup.tables", classes: ["Kit"] }),
  at("app/src/main/java/com/example/cup/tables/Leagueclubs.java", { package: "com.example.cup.tables", classes: ["Leagueclubs"] }),
  at("app/src/main/java/com/example/cup/model/LeagueClubs.java", { package: "com.example.cup.model", classes: ["LeagueClubs"] }),
  at("app/src/main/kotlin/anywhere/Extras.kt", { package: "com.example.league.model", classes: ["Season"], functions: ["kickOff", "Club.rename", "<init>"] }),
  at("app/src/main/kotlin/anywhere/More.kt", { package: "com.example.league.model", classes: ["Season"], functions: ["halfTime"] }),
  at("app/src/main/kotlin/club.kt", { classes: ["Club"] }),
  at("League.Services/Clubs.cs", { package: "League.Services", classes: ["Clubs"] }),
  at("League/Services/Clubs.cs", { package: "League.Services", classes: ["Clubs"] }),
  at("League/Services/Cup/Rules.cs"),
  at("League/Other/Rules.cs"),
];
const LEAGUE = [
  ...["com.example.league.model.Club", "com.example.league.model.Club.Builder", "com.example.league.model.Club.Builder.Deep", "com.example.league.model.*", "com.example.league.model.Season", "com.example.league.model.kickOff", "com.example.league.model.rename"],
  ...["com.example.league.service.Kit", "com.example.league.model.Kit", "com.example.none.Kit", "com.example.cup.tables.Kit", "tables.Kit", "x.Kit", "com.example.cup.LeagueClubs", "com.example.cup.model.LeagueClubs", "x.leagueclubs", "Kit", "kit", "Club", "club"],
  ...["com.example.Leagueclubs", "java.util.List", "javafx", "java", "java.", "kotlin.text", "org.junit.Test", "League.Services.Clubs", "Services.Clubs", "League.Services.Cup.Rules", "League.Other.Rules", "League.Cup.Rules", "Rules", ".", "a.", ".a", "a..b", "Club."],
  ...["com/example/league/model/Club.java", "model/Club.java", "Kit.java", "tables/Kit.java", "tables/Kit.kt", "com.example.league.model.<init>", "com.example.league.model."],
];

/**
 * Dotted modules, in a language with import rules of its own and in one without, and names in camel case for files in snake
 * case. A Python file is only a candidate here: what its own imports name is not ported.
 */
const modules = [
  at("league/models/club.rb"),
  at("league/services/user_service.rb", { project: "a" }),
  at("cup/services/user_service.rb", { project: "b" }),
  at("cup/main.rb", { project: "b" }),
  at("cup/models.rb", { project: "b" }),
  at("cup/models/club/index.ts", { project: "b" }),
  at("cup/Makefile", { project: "b", language: "bash" }),
  at("league/__init__.py"),
  at("league/models/__init__.py"),
  at("league/models/club.py"),
  at("league/club.py"),
  at("league/services/user_service.py", { project: "a" }),
  at("cup/services/user_service.py", { project: "b" }),
  at("cup/main.py", { project: "b" }),
  at("cup/models.py", { project: "b" }),
  at("cup/club.ts", { project: "b" }),
  at("lib/league/match.ex"),
  at("lib/league/rules.ex"),
  at("lib/league/domain/cup/rules.ex"),
  at("lib/league/stats/query_runner.ex"),
  at("lib/league/http_client.ex"),
  at("lib/league/match/score.ex"),
  at("lib/league/cup/score.ex"),
  at("lib/league/cup.ex"),
  at("lib/league/kick-off/clock.ex"),
];
const MODULES = [
  ...["league", "league.models", "league.models.club", "league.club", "models.club", "models", "club", "services.user_service", "user_service", "league.services.user_service", "x.services.user_service", ".club", "..club", "..models.club", ".models"],
  ...["...club", "....club", ".", "..", "os.path", "os", "typing", "cloud.docs.models", "League.Rules", "League.Cup.Rules", "League.Stats.QueryRunner", "Stats.QueryRunner", "QueryRunner", "League.HTTPClient", "HTTPClient", "League.HttpClient", "Score", "score"],
  ...["League.Score", "League.KickOff.Clock", "KickOff.Clock", "League.Match", "Match", "Cup", "league.club.py", "League.StatsQuery.Runner", "MODELS.CLUB", "__init__", "league.__init__"],
];

/** Headers and scripts by their written path, fragments, `\` and `::` names. */
const written = [
  at("engine/league/club.h"),
  at("engine/league/club.cc"),
  at("engine/league/Club.h"),
  at("engine/barrier.h"),
  at("engine/barrier.cc"),
  at("engine/barrier/wall.cc"),
  at("vendor/league/table.h"),
  at("extra/league/table.h"),
  at("engine/tokens.def"),
  at("engine/ops/more.inc"),
  at("inc/header.php"),
  at("inc/db.inc"),
  at("web/index.php"),
  at("web/inc/header.php"),
  at("app/Services/Auth/ClubService.php"),
  at("app/Services/ClubService.php"),
  at("app/Models/Club.php"),
  at("other/Models/Club.php"),
  at("crates/site/src/read.rs"),
  at("crates/site/src/pages/mod.rs"),
  at("crates/site/src/pages/read.rs"),
  at("crates/site/src/bay.rs"),
  at("crates/site/src/super.rs"),
  at("scripts/run.sh"),
  at("scripts/lib/tools.sh"),
  at("mod.rs"),
];
const WRITTEN = [
  ...["league/club.h", "league/club.cc", "club.h", "Club.h", "CLUB.H", "league/CLUB.h", "league/table.h", "table.h", "barrier", "barrier.h", "barrier/wall.cc", "wall.cc", "wall", "tokens.def", "engine/tokens.def", "ops/more.inc", "ops/MORE.INC", "more.inc", "../engine/barrier.h"],
  ...["./club.h", "x/../club.h", "league//club.h", "league/./club.h", "/league/club.h", "league/club.h/", "league/club.hh", "inc/header.php", "header.php", "db.inc", "inc/db.inc", "lib/db.inc", "inc/header.PHP", "lib/tools.sh", "tools.sh", "scripts/lib/tools.sh"],
  ...["App\\Services\\Auth\\ClubService", "\\App\\Services\\ClubService", "App\\Models\\Club", "Models\\Club", "Club\\", "\\\\", "\\Club", "App\\\\Models\\\\Club", "Illuminate\\Support\\Str", "Illuminate"],
  ...["league_crud::site::read", "site::read", "site::pages", "pages::read", "pages::mod", "crate::pages::read", "crate::bay", "self::bay", "super::super::bay", "super::super", "crate::super", "::bay", "bay::", "::", ":::", "a:.b", "a.::b", "std::string", "std", "x::read", "x::bay", "x::none", "mod", "x::mod", "read"],
];

/** Names of other scripts: letters that have no case, change their length with it or need two UTF-16 units. */
const letters = [
  at("src/ΌΣΟΣ.ts"),
  at("src/όσος.py"),
  at("src/İzmir.ts"),
  at("src/straße.ts"),
  at("src/STRASSE.ts"),
  at("src/\u{1f697}.ts"),
  at("src/\u{1f698}.ts"),
  at("src/\u{1f697}/index.ts"),
  at("src/ǅ/ŉ.ts"),
  at("lib/\u{1f697}/bay.ts"),
  at("lib/\u{1f698}/bay.ts"),
  at("lib/Ωmega_Two/bay-one.ts"),
  at("lib/\u{212a}it.ts"),
  at("line\nbreak/bay.ts"),
  at("src/a.b.c.ts"),
  at("src/...ts"),
  at("src/.ts"),
];
const LETTERS = [
  ...["ΌΣΟΣ", "όσος", "όσοσ", "ΌΣΟΣ.ts", "./όσος", "@/όσος", "@/ΌΣΟΣ.ts", "İzmir", "i\u{307}zmir", "izmir", "IZMIR", "straße", "STRASSE", "STRAẞE", "\u{1f697}", "\u{1f698}", "\u{1f699}", "./\u{1f697}", "./\u{1f697}/", "\u{1f697}/bay", "\u{1f697}.bay", "\u{1f698}::bay"],
  ...["\u{1f697}\\bay", "ǆ.ŉ", "ǅ.ŉ", "ǅ/ŉ.ts", "ωmegaTwo.bayOne", "Ωmega_Two.bay-one", "kit", "Kit", "\u{212a}it", "@/kit", "@/line\nbreak/bay", "line\nbreak.bay", "a.b.c", "./a.b.c", "./a.b", "a.b", "src.a.b.c", "x/\u{1f697}.\u{1f697}/", "./.", "./..", "...", "./...ts", "./.ts", ".ts", "src/.ts"],
];

/**
 * Files between which one rule alone decides: the sub-project of the importer before the nearer file, `__init__` before
 * `index`, the case of an ending, a folder in another spelling, a class known by a nested one, two folders of one name.
 */
const pairs = [
  at("league/table/team.ts", { project: "web" }),
  at("league/other/deep/team.ts", { project: "server" }),
  at("league/table/web.ts", { project: "web" }),
  at("league/table/server.ts", { project: "server" }),
  at("league/table/none.ts"),
  at("cup/index.ts"),
  at("cup/__init__.ts"),
  at("cup/final/__init__.js"),
  at("cup/final/index.js"),
  at("cup/Draw/index.ts"),
  at("cup/Draw/__init__.ts"),
  at("shop/Draw/index.js"),
  at("_index.scss"),
  at("print/_index.scss"),
  at("print.scss"),
  at(".../lift.ts"),
  // two languages, but one key in the cache of the answers: `extname` finds no ending in either
  at("bay/.razor"),
  at("bay/.heex"),
  at("wash/tools/polish.cs"),
  at("wash/tools/polish.ex"),
  at("bay/lift.TS"),
  at("bay/lift.js"),
  at("bay/kick_off/clock.ts"),
  at("bay/kick/off/clock.ts"),
  at("bay/half-time/clock.ts"),
  at("site/pages/mod.rs"),
  at("home/gym/hall/mod.rs"),
  at("away/gym/hall/mod.rs"),
  at("hall.ts"),
  // the script takes the name `stand`, so the other language looks for the entry files one by one
  at("stand.ts"),
  at("stand/__init__.rb"),
  at("stand/index.rb"),
  at("row.rb"),
  at("ops/more.inc"),
  at("ops/list.cc"),
  at("src/A.java", { package: "com.example.club", classes: ["Player.Builder"], functions: ["goal"] }),
  at("src/B.java", { package: "com.example.club.Player", classes: ["Card"] }),
  at("src/C.java", { package: "com.example.club*", classes: ["Kit", "*"] }),
];
const PAIRS = [
  ...["team", "table.team", "cup", "./cup", "../cup", "@/cup", "final", "cup.final", "Draw", "draw", "x.Draw", "x.draw", "cup.Draw", "cup.draw", "cup::Draw", "print", "./print", "../print", "@/print", ".", "./", "..", "../", "@/index"],
  ...["lift", ".../lift.ts", "bay/lift", "@/bay/lift", "./lift", "bay.lift", "KickOff.clock", "Kick_Off.clock", "kick-off.clock", "HalfTime.clock", "half_time.clock", "clock", "@/pages", "~/pages", "pages", "x::pages", "gym::hall", "home::gym::hall", "polish", "stand", "./stand"],
  ...["ops/more.inc", "ops/more.inc/", "more.inc/", "x/more.inc/", "ops/more.inc//", "com.example.club.Player", "com.example.club.Player.Builder", "com.example.club.Player.Card", "com.example.club.*", "com.example.club*.Kit", "com.example.club*.*", "com.example.*"],
];

const TEXTS = [
  ...["", ".", "..", "...", "/", "//", "a", "a/", "a//", "/a", "a/b", "a/b/", "a/b.c", "a/b.c.d", "a/.b", "a/b.", "a/..", "a/../..", "a/../../b", "../a", "./a", "/..", "/../a", "a/./b", "a//b", ".a", ".a.b", "..a", "..a.b", "...a", "... a", ".a-b", "..é"],
  ...["./x?raw", "./x#a?b", "./a?b/c", ".#", ".?/", "x?raw", "Map<K, List<V>>", "Map<K", "a>b", "<<a>>", "a<b>c<d>e", "><", "<>", "league::Player", "::league::Player", "league::", "league::1", "a::b\n", "std::string", "boost::x", "std:", "xstd::y", "éa::b"],
  ...["\u{1f697}/\u{1f698}", "\u{1f697}.\u{1f698}", "\u{1f697}<\u{1f698}>", "a/b/c/d.e", "a\\b", "C:/a.b", "a/b..", "a/...", "..../a", ".a/b", "a.b/c", " ", "\n", "a\n.b"],
];

export const worlds = [
  { files: site, ask: [["resolveTarget", SITE, FILES], ["isStandardImport", ["src/lib/router.ts", "src/theme/colors.scss"], SITE], ["isExternalPackage", SITE], ["ownModuleRules", FILES]] },
  { files: [...site].reverse(), ask: [["resolveTarget", SITE, ["src/pages/Match.tsx", "server/router.js", "src/theme/colors.scss", "tools/referee.ts"]]] },
  { files: league, ask: [["resolveTarget", LEAGUE, FILES], ["resolveTarget", LEAGUE, FILES], ["isExternalPackage", LEAGUE]] },
  { files: modules, ask: [["resolveTarget", MODULES, modules.map((file) => file.path).filter((path) => !path.endsWith(".py"))], ["ownModuleRules", FILES]] },
  {
    files: written,
    ask: [
      ["resolveTarget", WRITTEN, FILES],
      ["resolveViewBySuffix", ["/inc/header", "header", "inc/header.php", "Models/Club", "\\Models\\Club", "/", "", "x+y", "read.rs", "nc/header"], ["web/index.php", "other/Models/Club.php", "mod.rs"]],
      ["extensionFamily", FILES],
      ["isFragmentExtension", ["cfam", "php", "", null], [".def", ".inc", ".INC", ".h", ""]],
    ],
  },
  { files: pairs, ask: [["resolveTarget", PAIRS, FILES]] },
  { files: [...pairs].reverse(), ask: [["resolveTarget", PAIRS, FILES]] },
  { files: letters, ask: [["resolveTarget", LETTERS, letters.map((file) => file.path).filter((path) => !path.endsWith(".py"))], ["resolveViewBySuffix", ["\u{1f697}", "/ΌΣΟΣ", "a", "a.b", "bay", "b.c"], FILES]] },
  {
    files: [
      at("crates/club/src/lib.rs", { imports: [["self", "goal"], ["goal::*", "*"], { source: "goal::Net", specifiers: ["Mesh", "Post"], aliases: { Mesh: "Net" } }, ["./goal/post.rs", "post"], ["self", "logging"]], functions: ["kick", "Pitch.mow"] }),
      at("crates/club/src/logging.rs", { imports: [{ source: "goal::Bar", specifiers: ["Bar"], isType: true }, { source: "goal/bench.h", specifiers: [], includeStem: "bench" }, ["super"]] }),
      at("crates/club/src/goal/post.rs", { classes: ["Net", "Post.Pad"], functions: ["paint"] }),
      at("crates/club/src/goal.rs", { imports: [["std::fmt", "Display"], ["super", "kick", "*"]], classes: ["Net"], pathReferences: ["../data/goals.json", "x"] }),
      at("crates/club/build.rs"),
    ],
    packages: [
      ...[["cargo", "club", "crates/club"], ["cargo", "goal", "crates/club/src", true], ["cargo", "kit", "crates\\kit"], ["cargo", "kit", "crates/kit/"], ["cargo", "bay", "crates/bay", true], ["cargo", "bay", "crates/bay"]],
      ...[["npm", "club", "web"], ["npm", "twice", "a"], ["npm", "twice", "b"], ["maven", "org:club", ""]],
    ],
    ask: [
      ["resolveTarget", ["goal", "logging", "post", "goal::Net", "club::goal", "./goal/post.rs", "std::fmt", "serde", "self", "super", "crate::goal"], FILES],
      ["declares", FILES, ["kick", "mow", "Pitch.mow", "Net", "Post", "Post.Pad", "goal", ""]],
      ["declaredBy", ["kick", "Net", "Pad", "Post.Pad", "none", "", "constructor"]],
      ["globImportsOf", FILES],
      ["namedImportOf", FILES, ["goal", "Mesh", "Net", "Post", "post", "kick", "Display", "Bar", "bench", "*", "none"]],
      ["pathReferencesOf", FILES],
      ["packageRoot", ["cargo", "npm", "maven"], ["club", "goal", "kit", "bay", "twice", "org:club", "none"]],
    ],
  },
  // What a sub-project states: a root of backslashes or with slashes at its end, a package that is declared and required, one
  // with a root of its own, an empty name.
  {
    files: [at("a.ts")],
    subProjects: [
      { root: "web\\club//", packageName: "club", packageEcosystem: "npm", requiredPackages: [{ ecosystem: "npm", name: "kit" }, { ecosystem: "npm", name: "bay" }] },
      { root: "kits", packageName: "", packageEcosystem: "npm", packages: [{ ecosystem: "npm", name: "kit" }, { ecosystem: "npm", name: "goal", root: "goals/" }, { ecosystem: "maven", name: "club" }] },
      { root: "/", packageName: "league", packageEcosystem: "npm", packages: [{ ecosystem: "npm", name: "cup" }, { ecosystem: "npm", name: "cup", root: "cups" }] },
      { root: "none", packageName: "pitch" },
    ],
    ask: [["packageRoot", ["npm", "maven"], ["club", "kit", "bay", "goal", "league", "cup", "pitch", ""]]],
  },
  {
    files: [at("a.ts")],
    ask: [
      ...["relativeModulePath", "stripTypeArguments", "stripAngleGroups", "trimTrailingSlashes", "isNamespacePath", "inStandardNamespace", "dirOf", "ancestorDirs", "dirname", "extname", "normalize", "isExternalPackage"].map((name) => [name, TEXTS]),
      ["join", TEXTS.slice(0, 45), TEXTS.slice(0, 32)],
      ["relative", ["a", "a/b", "a/b/", ".", "", "./a/../c", "a/bc"], ["a", "a/b/club.ts", "a/bc/club.ts", "club.ts", "c//club.ts", ".", ""]],
      ["commonPrefixLength", TEXTS.slice(-20), TEXTS.slice(-20)],
      ["pickByPathAffinity", [[], ["a/b", "a/c", "a/b"], ["\u{1f698}/a", "\u{1f697}/b", "x"], ["", "a"]], ["a/c/d", "\u{1f697}/c", "", "x/y"]],
    ],
  },
  // Small worlds in which one rule alone decides: an entry file that has only its folder's name, a folder with a dot in its
  // name, files of no family, the second way to write a name in capitals in snake case.
  { files: [at("Club/index.ts"), at("src/Match.ts")], ask: [["resolveTarget", ["League::Club"], ["src/Match.ts"]]] },
  { files: [at("src/League.Cup/Rules.cs"), at("src/League.Other/Rules.cs"), at("src/League.Other/Table.cs")], ask: [["resolveTarget", ["League.Cup.Rules"], FILES]] },
  { files: [at("src/pitch.sql"), at("src/_grass.scss"), at("src/Match.ts")], ask: [["extensionFamily", ["a.sql", "a.scss", "a.ts"]], ["resolveTarget", ["./pitch", "./grass"], ["src/Match.ts"]]] },
  { files: [at("lib/league/goal_http_client.cs"), at("lib/match.cs")], ask: [["resolveTarget", ["League.GoalHTTPClient"], ["lib/match.cs"]]] },
  // The two cars share their first half.
  { files: [at("a.ts")], ask: [["commonPrefixLength", ["a\u{1f697}"], ["a\u{1f698}"]], ["isExternalPackage", ["os", "os::club", "os\\club"]]] },
];
