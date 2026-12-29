/** Worlds for the dispatch resolvers of PHP. */

const method = (name, line, calls = [], types = []) => ({ name, line, endLine: line + 3, calls, params: types.map((type, at) => ({ name: `p${at}`, type })) });
const klass = (name, line, methods = [], base = null) => ({ name, extends: base, implements: [], line, endLine: line + 40, methods });
const file = (path, namespace, imports, classes, functions = []) => ({ path, imports, classes, functions, facts: { declaredNamespace: namespace } });

/** Each way to hand on an event or a job, and calls that only look like one. */
const events = [
  file("app/Listeners/Table.php", "App\\Listeners", [["App\\Events\\MatchPlayed", "MatchPlayed"]], [
    klass("UpdateTable", 5, [method("handle", 6, ["event", "new GoalScored"], ["MatchPlayed"]), method("__invoke", 12, [], ["?\\App\\Events\\GoalScored"]), method("play", 20, [], ["MatchPlayed"])]),
    klass("SendReport", 60, [method("handle", 61, [], ["MatchPlayed|App\\Events\\GoalScored| CardShown |int"]), method("__invoke", 66)]),
    klass("CheckFan", 110, [method("handle", 111, [], ["Request", "MatchPlayed"]), method("handle", 116, [], ["matchPlayed"])]),
  ]),
  file("app/Jobs/SettleFee.php", "\\App\\Jobs", [], [klass("SettleFee", 5, [method("handle", 6, ["SettleFee.dispatch"])]), klass("SyncClub", 50, [method("handle", 51)]), klass("NoJob", 100, [method("run", 101)])]),
  file("app/Other/SyncClub.php", "App\\Other", [], [klass("SyncClub", 5, [method("handle", 6)])]),
  file("lib/plain.php", undefined, [], [klass("PlainJob", 5, [method("handle", 6)]), klass("Twice", 50, [method("handle", 51)])]),
  file("lib/twice.php", undefined, [], [klass("Twice", 5, [method("handle", 6)]), klass("Twice", 60, [method("handle", 61)])]),
  file("app/Http/MatchController.php", "App\\Http", [
    ["\\App\\Jobs\\SettleFee", "SettleFee"], ["App\\Jobs", "Jobs"], { source: "App\\Other\\SyncClub", specifiers: ["SyncClub"], executes: true }, { source: "App\\Jobs\\SyncClub", specifiers: ["SyncClub"] },
  ], [
    klass("MatchController", 5, [
      method("event", 6, ["event", "new MatchPlayed"]), method("broadcast", 10, ["new \\App\\Events\\GoalScored", "broadcast", "new GoalScored", "new Request"]), method("facade", 14, ["Event.dispatch", "Event.until", "new CardShown"]),
      method("own", 18, ["this.events.dispatch", "new  MatchPlayed"]), method("other", 22, ["this.dispatcher.dispatch", "new \\\\MatchPlayed", "renew MatchPlayed", "newMatchPlayed", "new"]), method("alone", 26, ["new MatchPlayed", "Event.listen", "dispatches"]),
      method("itself", 30, ["MatchPlayed.dispatch", "MatchPlayed.dispatchIf", "GoalScored.dispatchUnless", "CardShown.broadcast", "Request.dispatch", "matchPlayed.dispatch", "MatchPlayed.fire", "App.MatchPlayed.dispatch"]),
      method("job", 34, ["SettleFee.dispatch", "SyncClub.dispatch", "PlainJob.dispatch", "NoJob.dispatch"]), method("queue", 38, ["dispatch", "Bus.dispatch", "new SettleFee", "new Jobs\\SyncClub", "new \\App\\Other\\SyncClub", "new \\app\\jobs\\syncclub", "new \\App\\Jobs\\SYNCCLUB"]),
      method("sync", 42, ["dispatch_sync", "new SyncClub"]), method("now", 46, ["dispatch_now", "new \\PlainJob"]), method("chain", 50, ["Bus.chain", "new Jobs\\SettleFee", "new Missing"]), method("both", 54, ["Bus.batch", "event", "new SettleFee", "new MatchPlayed"]),
      method("late", 58, ["Bus.dispatchSync", "new \\Twice"]), method("later", 62, ["Bus.dispatchNow", "new Twice"]),
    ]),
  ], [method("play_match", 100, ["event", "new MatchPlayed", "new MatchPlayed"])]),
  file("routes/jobs.php", undefined, [["App\\Jobs\\SyncClub", "Club"]], [], [method("place", 1, ["PlainJob.dispatch", "SettleFee.dispatch", "SyncClub.dispatch", "Twice.dispatch"]), method("made", 5, ["dispatch", "new PlainJob", "new Club", "new lib\\PlainJob", "new \\"])]),
  file("app/Jobs/Again.php", "App\\Jobs", [["Other\\PlainJob", "PlainJob"]], [], [method("again", 1, ["SettleFee.dispatch", "SyncClub.dispatch", "PlainJob.dispatch"])]),
];

/** A class without a name is no job, though `new \\` names one without a name. */
const nameless = [file("app/Jobs/Nameless.php", undefined, [], [klass("", 5, [method("handle", 6)])], [method("sign", 60, ["dispatch", "new \\"])])];

const element = (event, handler, line, request, rest = {}) => ({ element: "form", event, handler, line, ...(request ? { request: { method: request[0], target: request[1] } } : {}), ...rest });
const route = (httpMethod, path, handler, rest = {}) => ({ path, httpMethod, kind: "api", handler, calls: [], middleware: [], line: 3, ...rest });
const controller = (path, namespace, name, methods, rest = {}) => ({ ...file(path, namespace, [], [klass(name, 5, methods)]), ...rest });
const page = (path, elements, rest = {}) => ({ path, facts: { interactiveElements: elements }, ...rest });

/** A route by its name and by its path; controllers of one name in two namespaces and in two projects. */
const views = [
  controller("app/ClubController.php", "App", "ClubController", [method("index", 6), method("update", 10), method("show", 14), method("store", 18), method("show", 30)]),
  controller("app/Squad/ShowController.php", "\\App\\Squad", "ShowController", [method("show", 6)]), controller("app/Club/ShowController.php", "App\\Club", "ShowController", [method("show", 6)]), controller("app/plain.php", undefined, "ShowController", [method("show", 6), method("hide", 9)]),
  controller("shop/ClubController.php", "Shop", "ClubController", [method("index", 6)], { project: "shop" }),
  { path: "routes/shop.php", project: "shop", facts: { routes: [route("GET", "/clubs", "ClubController#index", { name: "clubs.index" })] } },
  { path: "routes/web.php", facts: { routes: [
    route("GET", "/clubs", "ClubController#index", { name: "clubs.index" }), route("PUT", "/clubs/{club}", "ClubController#update", { name: "clubs.update" }), route("POST", "/clubs", "ClubController#store"), route(null, "/clubs/{club?}", "ClubController#show"),
    route("GET", "/squad", "ShowController#show", { name: "squad", owner: "App\\Squad\\ShowController" }), route("GET", "/twice", "ShowController#show", { name: "twice" }), route("GET", "/short", "ShowController#show", { name: "short", owner: "ShowController" }), route("GET", "/none", "ShowController#show", { name: "none", owner: "Other\\ShowController" }),
    route("GET", "/hidden", "ShowController#hide", { name: "hide", owner: "Other\\ShowController" }), route("GET", "/missing", "ClubController#missing", { name: "missing" }), route("GET", "/other", "OtherController#index", { name: "other" }), route("GET", "/closure", "closure", { name: "closure" }), route("GET", "/a.b", "ClubController#index#now", { name: "" }),
    route("GET", "/clubs", "ClubController#update", { name: "screen", kind: "frontend" }), route("GET", "/", "ClubController#index", { name: "clubs.index" }), route("GET", "/nothing", null, { name: "nothing" }),
  ] } },
  page("resources/views/clubs.blade.php", [
    element("submit", "update", 3, ["POST", "route:clubs.update"]), element("click", "open", 5, ["GET", "/clubs"]), element("click", "open", 6, ["GET", "/clubs/"]), element("submit", "add", 7, ["POST", "/clubs"]), element("submit", "edit", 8, ["POST", "/clubs/:param"]), element("click", "show", 9, ["GET", "/clubs/:param/"]),
    element("click", "remove", 10, ["DELETE", "/clubs"]), element("click", "home", 11, ["GET", "/"]), element("click", "away", 12, ["GET", "https://example.com/clubs"]), element("click", "", 13, ["GET", "/clubs"]), element("click", null, 14, ["GET", "/clubs"]), element("click", "plain", 15),
    ...["clubs.index", "squad", "twice", "short", "none", "hide", "missing", "other", "closure", "screen", "nothing", "", "unknown"].map((name, at) => element("click", `to_${name}`, 20 + at, ["GET", `route:${name}`])), element("click", "dot", 40, ["GET", "/a.b"]), element("click", "nodot", 41, ["GET", "/axb"]), element("click", "short_way", 42, ["GET", "/clubs/a/b"]),
  ]),
  page("resources/views/shop.blade.php", [element("click", "open", 2, ["GET", "/clubs"]), element("click", "named", 3, ["GET", "route:clubs.index"]), element("click", "foreign", 4, ["GET", "route:squad"])], { project: "shop" }),
];

/** Two controllers of one name outside of every namespace, where the route names one with a backslash alone: it is neither. */
const unspaced = [
  controller("app/ClubController.php", "", "ClubController", [method("index", 6)]), controller("app/old/ClubController.php", undefined, "ClubController", [method("index", 6)]),
  { path: "routes/web.php", facts: { routes: [route("GET", "/clubs", "ClubController#index", { name: "clubs", owner: "\\ClubController" })] } },
  page("resources/views/clubs.blade.php", [element("click", "open", 2, ["GET", "route:clubs"])]),
];

const keyed = (name, key, line) => ({ name, key, line });
const wire = [["Livewire\\Component", "Component"]];

/** Views of Livewire, by what `render` names and by the rule for names; classes that are none. */
const livewire = [
  page("resources/views/livewire/squad/player-list.blade.php", [element("click", "release", 3), element("submit", "sign", 4), element("submit", "sign", 4), element("bind", "search", 5), element("bind", "filter.city", 6), element("click", "missing", 7), element("bind", "missing", 8), element("click", "", 9), element("click", null, 10), element("click", "render", 11)]),
  page("resources/views/shared/table.blade.php", [element("click", "sort", 3)]), page("other/views/shared/table.blade.php", [element("click", "sort", 33)]), page("resources/views/livewire/empty.blade.php", []), page("resources/views/livewire/lone.blade.php", [element("click", "play", 1)]), page("resources/views/livewire/shop.blade.php", [element("click", "play", 2)], { project: "shop" }),
  file("app/Livewire/Squad/PlayerList.php", "\\App\\Livewire\\Squad", wire, [
    klass("PlayerList", 5, [method("mount", 6), method("release", 9), method("sign", 12), method("sign", 40), method("updatedSearch", 15), method("updatedFilter", 18), method("render", 21, ["view"])], "Component"),
    klass("Helper", 60, [method("mount", 61)]), klass("Table", 110, [method("sort", 111), method("render", 114, [keyed("view", "laravel-view:shared.table", 115), keyed("view", "ci-view:livewire/lone", 116), keyed("view", "ci-view:", 117), keyed("view", "GET:x", 118), keyed("view", "laravel-view:missing", 119)]), method("play", 130)], "\\Livewire\\Component"),
    klass("Empty", 160, [method("render", 161)], "Component"),
  ]),
  file("app/Livewire/Lone.php", "App\\Livewire", [], [klass("Lone", 5, [method("play", 6)], "BaseList"), klass("Shop", 50, [method("play", 51)], "Component")]),
  file("app/Http/Lone.php", "App\\Http", wire, [klass("Lone", 5, [method("play", 6)], "BaseList"), klass("Lone", 50, [method("play", 51)], "Component"), klass("Named", 100, [method("play", 101), method("render", 104, [keyed("view", "laravel-view:livewire.lone", 105)])], "Component")]),
  file("app/Other/Lone.php", "App\\LivewireKit", [["App\\Livewire\\Component", "Component"]], [klass("Lone", 5, [method("play", 6), method("render", 9, [keyed("view", "laravel-view:livewire.lone", 10)])], "Component")]),
  file("lib/Lone.php", undefined, [["livewire\\Volt\\Component", "Component"]], [klass("Lone", 5, [method("play", 6), method("render", 9, [keyed("view", "laravel-view:livewire.lone", 10)])], "ListComponent"), klass("Bare", 50, [method("play", 51)], "Component")]),
];

/** Views of CodeIgniter: case, projects, a view that renders itself, and files that are no view. */
const setup = (...calls) => [method("<setup>", 1, calls)];
const codeigniter = [
  { path: "application/views/clubs/edit.php", functions: setup(keyed("this.load.view", "ci-view:parts/header", 2), keyed("this.load.view", "ci-view:clubs/edit", 3)) }, { path: "application/views/parts/Header.php", functions: setup() },
  { path: "application/views/clubs/list.php", functions: [method("draw", 4)] }, { path: "application/views/mail.blade.php", functions: setup() }, { path: "shop/views/clubs/edit.php", project: "shop", functions: setup() }, { path: "old/views/parts/header.php", functions: [method("draw", 2), ...setup()] },
  {
    path: "application/controllers/Clubs.php",
    functions: [method("show", 2, [keyed("view", "ci-view:clubs/edit", 3)])],
    classes: [klass("Clubs", 10, [
      method("edit", 11, [keyed("this.load.view", "ci-view:Parts/HEADER", 12), keyed("this.load.view", "ci-view:clubs/edit", 13), keyed("view", "ci-view:clubs/edit", 14)]),
      method("list", 20, [keyed("view", "ci-view:clubs/list", 21), keyed("view", "ci-view:mail", 22), keyed("view", "ci-view:missing", 23), keyed("view", "laravel-view:clubs/edit", 24), "view"]),
    ])],
  },
];

const asked = (files, ...ids) => ({ files, ask: [["dispatch", ids.map((id) => `${id}.php`)]] });
export const dispatchWorlds = [
  asked(events, "laravel-events"), asked(events.slice(5, 6), "laravel-events"), asked(nameless, "laravel-events"),
  asked(views, "laravel-view"), asked([...views.slice(0, 5), ...views.slice(-1)], "laravel-view"), asked(views.filter((one) => !one.facts?.interactiveElements), "laravel-view"), asked(unspaced, "laravel-view"),
  asked(livewire, "livewire-view"), asked(livewire.slice(6), "livewire-view"),
  asked(codeigniter, "codeigniter-view"), asked(codeigniter.slice(6), "codeigniter-view"),
];
