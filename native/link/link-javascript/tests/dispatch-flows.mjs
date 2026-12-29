/** The questions to the resolvers of `src/dispatch/flows/`: each world has what gives a link beside what looks like it and gives none. */

const script = (path) => /\.sol$/.test(path) ? "solidity" : /\.jsx?$/.test(path) ? "javascript" : "typescript";
/** A function on the lines from `line` to `endLine`; a call is `name@line`, or the fields of one. */
const fn = (name, line, endLine, calls = [], more = {}) => ({ name, line, endLine, calls: calls.map(at), ...more });
const at = (call) => {
  if (typeof call !== "string") return call;
  const [name, line] = call.split("@");
  return { name, line: Number(line) };
};
const cls = (name, methods, more = {}) => ({ name, line: 1, endLine: 99, methods: methods.map((held) => (typeof held === "string" ? fn(held, methods.indexOf(held) + 2, methods.indexOf(held) + 2) : held)), ...more });
const file = (path, imports, functions, facts = {}, classes = []) => ({ path, language: script(path), imports, functions, classes, facts });
const local = (name, type, from, more = {}) => ({ name, type, ...(from === undefined ? {} : { from }), ...more });
const params = (...names) => ({ params: names.map((name) => (typeof name === "string" ? { name } : name)) });
const returned = (key, name, kind = "function") => ({ key, kind, ...(name === undefined ? {} : { local: name }) });
const used = (name, importSource, more = {}) => ({ name, importSource, props: [], line: 1, ...more });

const ask = (id) => [["dispatch", [`${id}.typescript`]]];

/** A class, a factory and what looks like one: the modules that the values come from. */
const VALUES = [
  file("src/api/ClubApi.ts", [], [], { exports: [{ name: "ClubApi", kind: "class", line: 1 }] }, [cls("ClubApi", ["load", "save", "load"]), cls("CupApi", ["load"])]),
  file("src/api/useClubApi.ts", [], [
    fn("useClubApi", 1, 20, [], { returnedMembers: [returned("load", "load"), returned("load", "save"), returned("size", "size", "value"), returned("bare"), returned("empty", ""), returned("save", "store"), returned("far", "far"), returned("lost", "lost")] }),
    fn("load", 30, 31), fn("load", 3, 4), fn("load", 5, 6), fn("size", 7, 8), fn("store", 9, 10), fn("far", 19, 21),
    fn("twice", 40, 41, [], { returnedMembers: [returned("load", "load")] }), fn("twice", 42, 43),
  ], { exports: [{ name: "default", kind: "default", line: 1 }, { name: "useClubApi", kind: "default", line: 1 }, { name: "twice", kind: "function", line: 40 }] }),
];

const binding = (component, prop, name, more = {}) => ({ component, prop, line: 5, local: name, writes: [], ...more });
const write = (name, line, spelling = "query.value") => ({ function: name, line, spelling });
const spread = (component) => binding(component, "...", "");
const tag = (component) => binding(component, "*", "");

const propWatchers = {
  files: [
    file("src/Club.vue", [], [fn("<watch@4>", 4, 6), fn("<watch@4>", 9, 9), fn("setup", 1, 20)], { propFlows: { watchers: [
      { prop: "query", function: "<watch@4>", line: 4, registeredBy: { function: "setup", hook: "watch" } },
      { prop: "other", function: "<watch@4>", line: 4, registeredBy: { function: "setup", hook: "watch" } },
      { prop: "query", function: "<watch@4>", line: 5, registeredBy: { function: "setup", hook: "watch" } },
      { prop: "query", function: "<gone@8>", line: 8, registeredBy: { function: "<setup>", hook: "watchEffect" } },
      { prop: "query", function: "setup", line: 9 },
    ] } }),
    file("src/None.ts", [], [], { propFlows: { bindings: [] } }),
  ],
  ask: ask("prop-flow"),
};

const vueProps = {
  files: [
    ...VALUES,
    file("src/ClubList.vue", [], [
      fn("setup", 1, 30, ["props.api.load@3", "props.api.load@3", "props.api.missing@4", { name: "props.api.save", line: 5, boundLocally: true }, "props.api@6", "props.api.load.now@7", "other.api.load@8", "props.query.load@9", "props.none.load@9", "props.mixed.load@10", "props.half.load@11", "props.state.save@12", "props.made.load@13"], {
        localTypes: [local("props", "", "defineProps<{ api: ClubApi }>()"), local("kit", "ClubApi"), local("late", "", "withDefaults( defineProps<{ api: ClubApi }>(), {})"), local("no", "", "definePropsLater()"), local("some", "", "x = defineProps()")],
      }),
      fn("onQuery", 11, 12, ["late.api.load@11", "no.api.load@12", "some.api.load@12"]), fn("onQuery", 13, 14), fn("onKit", 15, 16),
      fn("<template>", 31, 60, ["api.load@32", "kit.load@33", "cup.load@34", "onKit.load@34", "undeclared.load@35", "api.load.now@36", "api?.load@37", "load@38"]),
    ], {
      propFlows: { watchers: [{ prop: "query", function: "onQuery", line: 11 }, { prop: "query", function: "onKit", line: 15 }, { prop: "query", function: "gone", line: 17 }, { prop: "cup", function: "onKit", line: 15 }, { prop: "none", function: "onKit", line: 15 }] },
      declaredProps: ["api", "kit", "cup", "onKit"],
    }, [cls("Panel", [fn("open", 25, 26, ["props.api.save@26", "api.save@26"])])]),
    file("src/Page.vue", [["./ClubList.vue", "ClubList"], ["./api/ClubApi", "ClubApi", "CupApi"], { source: "./api/useClubApi", specifiers: ["useApi"], aliases: { useApi: "default" } }], [
      fn("setup", 1, 9, [], { localTypes: [local("clubApi", "", "new ClubApi()"), local("typed", "ClubApi"), local("cup", "CupApi"), local("made", "", "useApi ()"), local("part", "ClubApi", undefined, { destructured: true })] }),
      fn("other", 10, 19, [], { localTypes: [local("typed", "CupApi")] }),
      fn("search", 20, 22),
    ], {
      subComponents: [used("ClubList", "./ClubList.vue")],
      propFlows: { bindings: [
        binding("club-list", "query", "query", { writes: [write("search", 21), write("search", 21), write("search", 22), write("clear", 23, "query")] }),
        binding("ClubList", "api", "typed", { function: "setup" }), binding("ClubList", "cup", "typed"), binding("ClubList", "mixed", "typed", { function: "setup" }), binding("ClubList", "mixed", "cup", { function: "setup" }),
        binding("ClubList", "half", "typed", { function: "setup" }), binding("ClubList", "half", ""), binding("ClubList", "state", "", { state: { type: "ClubApi" } }), binding("ClubList", "made", "made"),
        binding("ClubList", "kit", "typed", { function: "setup" }), binding("Missing", "query", "query", { writes: [write("search", 21)] }),
      ] },
    }),
    file("src/Second.vue", [["./ClubList.vue", "ClubList"], ["./api/ClubApi", "ClubApi"]], [fn("setup", 1, 9, [], { localTypes: [local("api", "ClubApi")] })], {
      subComponents: [used("ClubList", "./ClubList.vue")],
      propFlows: { bindings: [binding("ClubList", "query", "query", { writes: [write("<template>", 4)] }), binding("ClubList", "api", "api", { function: "" })] },
    }),
    // A tag of its own is no user, and an app-wide component is found by its tag.
    file("src/Tree.vue", [], [fn("onNode", 2, 3)], { subComponents: [used("Tree", "./Tree.vue")], propFlows: { watchers: [{ prop: "node", function: "onNode", line: 2 }], bindings: [binding("Tree", "node", "node", { writes: [write("onNode", 3)] })] } }),
    file("src/main.ts", [["./Tree.vue", "Tree"]], [], { subComponents: [used("AppTree", "./Tree.vue", { global: true })] }),
    file("src/Forest.vue", [], [fn("plant", 2, 3)], { propFlows: { bindings: [binding("app-tree", "node", "node", { writes: [write("plant", 3)] })] } }),
  ],
  ask: ask("prop-flow"),
};

/** What a local can be that no single fact types, by the name of the prop that hands it down. */
const LOCALS = {
  plain: [local("plain", "ClubApi")], double: [local("double", "ClubApi"), local("double", "ClubApi")], element: [local("element", "ClubApi", undefined, { element: true })], iterator: [local("iterator", "ClubApi", undefined, { iterator: "iterated" })],
  member: [local("member", "ClubApi", undefined, { member: true })], field: [local("field", "ClubApi", undefined, { field: true })], alias: [local("alias", "ClubApi", undefined, { aliasOf: "plain" })], noAlias: [local("noAlias", "ClubApi", undefined, { aliasOf: "" })],
  generic: [local("generic", "Map<ClubApi>", "useClubApi()")], untyped: [local("untyped", "", "useClubApi().value")], awaited: [local("awaited", "", "await useClubApi()")], bare: [local("bare", "")], twice: [local("twice", "", "twice()")], lost: [local("lost", "LostApi")], none: [],
};
const values = {
  files: [
    ...VALUES,
    file("src/Kit.vue", [], [fn("setup", 1, 50, [...Object.keys(LOCALS), "stateBoth", "stateMade", "stateNothing", "stateEmpty", "stateGeneric"].flatMap((prop, place) => ["load", "save", "size", "bare", "empty", "far", "lost"].map((name) => `props.${prop}.${name}@${place + 1}`)), { localTypes: [local("props", "", "defineProps()")] })]),
    file("src/Page.vue", [["./Kit.vue", "Kit"], ["./api/ClubApi", "ClubApi"], { source: "./api/useClubApi", specifiers: ["useClubApi", "twice"] }, ["./lost", "LostApi"]], [fn("setup", 1, 9, [], { localTypes: Object.values(LOCALS).flat() })], {
      subComponents: [used("Kit", "./Kit.vue")],
      propFlows: { bindings: [
        ...Object.keys(LOCALS).map((name) => binding("Kit", name, name)), binding("Kit", "stateBoth", "", { state: { type: "ClubApi", factory: "useClubApi" } }), binding("Kit", "stateMade", "", { state: { factory: "useClubApi" } }),
        binding("Kit", "stateNothing", "plain", { state: {} }), binding("Kit", "stateEmpty", "", { state: { type: "", factory: "" } }), binding("Kit", "stateGeneric", "", { state: { type: "Set<Club>", factory: "useClubApi" } }),
      ] },
    }),
  ],
  ask: ask("prop-flow"),
};

/** The components of a script take their props as a parameter. */
const reactProps = {
  files: [
    ...VALUES,
    file("src/panel.tsx", [], [
      fn("ClubPanel", 1, 20, ["api.load@2", "client.load@3", "client.load@3", "props.api.load@4", { name: "api.save", line: 5, boundLocally: true }, "api@6", "api.load.now@7", "half.load@8", "spread.load@9", "size.load@9", "again.save@9"], params("{ api, team: client, half, size: again, deep: { api: inner } }")),
      fn("onClick", 10, 12, ["api.save@11"]), fn("hidden", 13, 14, ["api.save@14", "client.save@14"], params("api")), fn("outside", 30, 31, ["api.load@30"]), fn("over", 19, 21, ["api.load@20"]),
      fn("Whole", 40, 60, ["props.api.load@41", "api.load@42", "props.api@43", "props.api.load.now@44", "props.none.load@45", "other.api.load@46"], params("props", "ref")),
      fn("inner", 45, 46, ["props.api.save@46"]), fn("own", 47, 48, ["props.api.save@48"], params("props")),
      fn("Spread", 61, 70, ["api.load@62"], params("{ api }")), fn("NoParams", 71, 80, ["api.load@72"]), fn("Rest", 81, 90, ["api.load@82"], params("{ ...rest }")), fn("Two", 91, 92, ["api.load@91"], params("{ api }")), fn("Two", 93, 94, ["api.load@93"], params("{ api }")),
      fn("Same", 95, 99, ["it.load@96"], params("{ team: it, api: it }")),
    ], { exports: [{ name: "ClubPanel", kind: "default", line: 1 }] }),
    file("src/page.tsx", [{ source: "./panel", specifiers: ["Panel", "Whole", "Spread", "NoParams", "Rest", "Two", "Same"], aliases: { Panel: "default" } }, ["./api/ClubApi", "ClubApi", "CupApi"], ["./lost", "Lost"]], [
      fn("Page", 1, 30, [], { localTypes: [local("clubApi", "ClubApi"), local("cupApi", "CupApi")] }), fn("Local", 31, 40, ["api.load@32"], params("{ api }")),
    ], { propFlows: { bindings: [
      tag("Panel"), binding("Panel", "api", "clubApi"), binding("Panel", "team", "cupApi"), binding("Panel", "half", "clubApi"), binding("Panel", "size", "clubApi"), binding("Panel", "again", "clubApi"),
      tag("Panel"), binding("Panel", "api", "clubApi"), binding("Panel", "team", "cupApi"), binding("Panel", "size", "cupApi"),
      tag("Whole"), binding("Whole", "api", "clubApi"), tag("Spread"), binding("Spread", "api", "clubApi"), spread("Spread"), tag("NoParams"), binding("NoParams", "api", "clubApi"), tag("Rest"), binding("Rest", "api", "clubApi"),
      tag("Two"), binding("Two", "api", "clubApi"), tag("Lost"), binding("Lost", "api", "clubApi"), tag("Unknown"), binding("Unknown", "api", "clubApi"), tag("Local"), binding("Local", "api", "clubApi"), tag("Same"), binding("Same", "api", "clubApi"), binding("Same", "team", "cupApi"),
    ] } }),
  ],
  ask: ask("prop-flow"),
};

const passed = (callee, args, within = "start", more = {}) => ({ callee, line: 5, function: within, args, ...more });
const loads = (name) => fn(name, 1, 9);

/** A parameter without a type is what every caller passes. The caller has a local of each type. */
const paramTypes = {
  files: [
    ...VALUES,
    file("src/refresh.ts", [], [
      fn("refresh", 1, 20, ["api.load@2", "api.load@2", "api.save@3", { name: "api.save", line: 4, boundLocally: true }, "api.load.now@5", "other.load@6", "api.none@7", "team.load@8", "api@8", "cup.load@9", "own.load@9", "any.load@10"], {
        params: [{ name: "api", type: "any" }, { name: "team", type: "Team" }, { name: "cup", type: " unknown " }, { name: "own" }, { name: "{ any }", type: null }, { name: "late", type: "" }],
        localTypes: [local("own", "Team"), local("api", "any"), local("cup", "")],
      }),
      fn("inner", 10, 11, ["api.save@11"]), fn("hides", 12, 13, ["api.save@13"], params("api")), fn("outside", 19, 21, ["api.load@19"]), fn("before", 0, 3, ["api.load@1"]),
      fn("mixed", 31, 32, ["api.load@31"], params("api")), fn("handed", 33, 34, ["api.load@33"], params("api")), fn("double", 35, 36, ["api.load@35"], params("api")), fn("double", 37, 38, ["api.load@37"], params("api")),
      fn("few", 39, 40, ["api.load@39", "none.load@40"], params("api", "none")), fn("uncalled", 41, 42, ["api.load@41"], params("api")), fn("#own", 43, 44, ["api.load@43"], params("api")), fn("empty", 45, 46, ["api.load@45"], params("api")),
      fn("made", 47, 48, ["api.load@47"], params("api")), fn("elsewhere", 49, 50, ["api.load@49"], params("api")),
    ], { propFlows: { argLocals: [passed("#own", ["api"], "start")] } }),
    file("src/start.ts", [["./refresh", "refresh", "mixed", "handed", "double", "few", "empty", "made", "elsewhere", "Lost"], ["./api/ClubApi", "ClubApi", "CupApi"], ["./api/useClubApi", "useClubApi"], ["./lost", "lostOne"]], [
      fn("start", 1, 9, [], { localTypes: [local("api", "ClubApi"), local("cup", "CupApi"), local("made", "", "useClubApi()")] }), fn("again", 10, 19, [], { localTypes: [local("mine", "ClubApi"), local("cup", "CupApi")] }), fn("load", 20, 21), loads("own"),
    ], { propFlows: { argLocals: [
      passed("refresh", ["api", "api", "cup", "api", "api"]), passed("refresh", ["mine", "mine", "cup", "mine", "mine"], "again"), passed("mixed", ["api"]), passed("mixed", ["cup"]), passed("handed", ["api"]), passed("handed", [], "start", { reference: true }),
      passed("double", ["api"]), passed("few", ["api"]), passed("few", ["api", null]), passed("empty", [""]), passed("made", ["made"]), passed("elsewhere", ["mine"]), passed("lostOne", ["api"]), passed("Lost", ["api"]), passed("own", ["api"]),
    ] } }),
  ],
  ask: ask("param-type"),
};
const noParamTypes = { files: [file("src/refresh.ts", [], [fn("refresh", 1, 2, ["api.load@2"], params("api"))], { propFlows: { argLocals: [] } }), file("src/none.js", [], [])], ask: ask("param-type") };

const provides = (key, name, more = {}) => ({ kind: "provide-typed", key, name, line: 2, ...more });
const injects = (key, name, more = {}) => ({ kind: "inject-typed", key, name, line: 3, ...more });
const clicked = (...handlers) => handlers.map((handler, place) => ({ element: "button", event: "click", handler, line: place + 1 }));
const injected = {
  files: [
    ...VALUES,
    file("src/keys.ts", [], [], { exports: [{ name: "LeagueKey", kind: "variable", line: 1 }, { name: "CupKey", kind: "variable", line: 2 }] }),
    file("src/App.vue", [["./keys", "LeagueKey"], { source: "./keys", specifiers: ["Cup"], aliases: { Cup: "CupKey" } }, ["./api/useClubApi", "useClubApi"], ["./api/ClubApi", "ClubApi", "CupApi"], ["keys-kit", "FarKey"]], [
      fn("setup", 1, 9, [], { localTypes: [local("club", "ClubApi"), local("cup", "CupApi")] }), fn("other", 10, 11, [], { localTypes: [local("cup", "CupApi"), local("two", "ClubApi")] }), fn("third", 12, 13, [], { localTypes: [local("two", "ClubApi")] }),
    ], { contextValues: [
      { kind: "provide", key: "plain", name: "club", line: 1 }, provides("LeagueKey", "useClubApi", { keyRef: true, factory: true }), provides("Cup", "club", { keyRef: true }), provides("text", "club"), provides("LocalKey", "club", { keyRef: true }),
      provides("mixed", "club"), provides("open", "club"), provides("twice", "two"), provides("nothing", ""), provides("FarKey", "club", { keyRef: true }), provides("own", "club"),
    ] }),
    file("src/Second.vue", [["./api/ClubApi", "ClubApi", "CupApi"]], [fn("setup", 1, 9, [], { localTypes: [local("club", "ClubApi"), local("cup", "CupApi")] })], { contextValues: [provides("text", "club"), provides("mixed", "cup"), provides("open", "unknown")] }),
    file("src/Row.vue", [["./keys", "LeagueKey", "CupKey", "LocalKey"], ["./lost", "LostKey"]], [
      fn("setup", 1, 20, ["league.load@4", "league.load@4", "league.save@5", { name: "league.load", line: 6, boundLocally: true }, "league.load.now@7", "leagues.load@7", "league.missing@8", "text.load@9", "own.load@10", "mixed.load@11", "open.load@12", "twice.load@13", "nothing.load@14", "far.load@15", "plain.load@16", "local.load@17", "lost.load@18", "both.load@19"]),
    ], {
      contextValues: [
        injects("LeagueKey", "league", { keyRef: true }), injects("CupKey", "cup", { keyRef: true }), injects("text", "text"), injects("text", "text"), injects("own", "own"), provides("own", "unknown"), injects("mixed", "mixed"), injects("open", "open"), injects("twice", "twice"),
        injects("nothing", "nothing"), injects("FarKey", "far", { keyRef: true }), injects("plain", "plain"), injects("LocalKey", "local", { keyRef: true }), injects("LostKey", "lost", { keyRef: true }), injects("LeagueKey", "both"), injects("text", "$kit"),
      ],
      interactiveElements: clicked("cup.load()", " void  cup.save (1)", "await cup.load()", "voidcup.load()", "cup.load", "cup.load.now()", "cups.load()", "cup.missing()", "cup.1load()", "cup.", "!cup.load()", "void await cup.load()", null, "", "league.save()", "cup.load() || cup.save()", "$kit.load()", "xkit.load()", "cup.load\u00a0()", "cup.lo\u00e4d()"),
    }, [cls("Row", [fn("open", 30, 31, ["league.save@31"])])]),
    { ...file("src/Away.vue", [["./keys", "LeagueKey"]], [fn("setup", 1, 9, ["league.load@4", "text.load@5"])], { contextValues: [injects("LeagueKey", "league", { keyRef: true }), injects("text", "text")] }), project: "away" },
    file("src/Dead.vue", [["./keys", "LeagueKey"]], [fn("setup", 1, 9, ["league.missing@4"])], { contextValues: [injects("LeagueKey", "league", { keyRef: true })], interactiveElements: clicked("league.load()") }),
  ],
  ask: ask("provide-inject-typed"),
};
const nothingProvided = { files: [...VALUES, file("src/Row.vue", [], [fn("setup", 1, 9, ["league.load@4"])], { contextValues: [injects("league", "league"), provides("LostKey", "league")] }), file("src/Page.vue", [], [], {})], ask: ask("provide-inject-typed") };
const nothingInjected = { files: [file("src/Page.vue", [], [], { contextValues: [provides("league", "league")] })], ask: ask("provide-inject-typed") };

const reads = (factory, ...paths) => paths.map((path) => ({ factory, path }));
const watches = (name, line, of, more = {}) => ({ function: name, line, reads: of, ...more });
const stored = (store, path, name, line, more = {}) => ({ store, path, function: name, line, spelling: `this.${path}`, ...more });
const typed = (name, type, line = 1) => fn(name, line, line + 1, [], { returnType: type });

/** A watcher runs when what it reads of a store is written, in the store or by another component. */
const stores = {
  files: [
    file("src/stores/club.ts", [], [typed("useClubStore", "ClubStore"), typed("useBare", "Missing", 4), typed("useEmpty", "", 6)], { storeWatch: {
      writes: [
        stored("ClubStore", "filters", "setFilters", 5), stored("ClubStore", "filters.league", "setLeague", 6), stored("ClubStore", "filters.league.name", "setName", 7), stored("ClubStore", "picked.[]", "pick", 8), stored("ClubStore", "", "reset", 9, { spelling: "" }),
        stored("ClubStore", "page", "clear", 10, { falsy: true }), stored("ClubStore", "clubs", "load", 11), stored("OtherStore", "filters.league", "setOther", 12), stored("useClubStore", "filters.league", "setOuter", 13), stored("ClubStore", "filters.league", "setLeague", 6),
      ],
      derived: [{ store: "ClubStore", member: "total", reads: ["page"] }, { store: "ClubStore", member: "total", reads: ["clubs*", "picked"] }, { store: "OtherStore", member: "count", reads: ["filters"] }],
    } }, [cls("ClubStore", ["load"]), cls("OtherStore", [])]),
    file("src/stores/index.ts", [], [], { exports: [
      { name: "useKit", kind: "re-export", line: 1, source: "./kit" }, { name: "useClubStore", kind: "re-export", line: 1, source: "./lost" }, { name: "*", kind: "re-export", line: 2, source: "./kit" }, { name: "*", kind: "re-export", line: 3, source: "./club" },
      { name: "useRenamed", kind: "re-export", line: 4, source: "./club", sourceName: "useClubStore" }, { name: "useClubStore", kind: "function", line: 5 }, { name: "useClubStore", kind: "re-export", line: 5, source: "" },
    ] }),
    file("src/stores/kit.ts", [], [], { exports: [{ name: "*", kind: "re-export", line: 1, source: "./index" }] }),
    ...[1, 2, 3, 4, 5].map((hop) => file(`src/far/hop${hop}.ts`, [], [], { exports: [{ name: "*", kind: "re-export", line: 1, source: hop === 5 ? "../stores/club" : `./hop${hop + 1}` }] })),
    file("src/List.vue", [["../src/stores/club", "useClubStore", "useBare", "useEmpty"]], [
      fn("<setup>", 1, 30), ...["onLeague", "onFilters", "onAll", "onPicked", "onPage", "onTotal", "onTotalDeep", "onAny", "onOnce", "onKnown", "onEach"].map((name, place) => fn(name, place + 2, place + 2)), fn("onLeague", 40, 41),
    ], {
      reactiveCells: { writes: [], triggers: [{ cells: [], function: "onKnown", line: 12, immediate: true }, { cells: [], function: "onOnce", line: 11 }, { cells: [], function: "onOnce", line: 11, immediate: false }] },
      storeWatch: {
        watchers: [
          watches("onLeague", 2, reads("useClubStore", "filters.league")), watches("onFilters", 3, reads("useClubStore", "filters")), watches("onAll", 4, reads("useClubStore", "filters*")), watches("onPicked", 5, reads("useClubStore", "picked*", "picked")),
          watches("onPage", 6, reads("useClubStore", "page"), { truthyOnly: true }), watches("onPage", 6, reads("useClubStore", "page"), { truthyOnly: false }), watches("onTotal", 7, reads("useClubStore", "total.value")), watches("onTotalDeep", 8, reads("useClubStore", "total*")), watches("onAny", 9, reads("useClubStore", "*")),
          watches("onOnce", 11, reads("useClubStore", "none"), { immediate: true }), watches("onOnce", 11, [], { immediate: true }), watches("onKnown", 12, [], { immediate: true }), watches("<setup>", 1, reads("useClubStore", "page"), { immediate: true }), watches("onEach", 13, [], { immediate: false }), watches("gone", 14, reads("useClubStore", "filters")),
          watches("List.shown", 15, reads("useClubStore", "page")), watches("onPage", 16, [...reads("useBare", "page"), ...reads("useEmpty", "page"), ...reads("useNowhere", "page")]),
        ],
        writes: [stored("useClubStore", "page", "onPage", 6, { viaFactory: true }), stored("useClubStore", "page", "turn", 20, { viaFactory: true, spelling: "store.page" }), stored("useNowhere", "page", "turn", 21, { viaFactory: true }), stored("ClubStore", "page", "turn", 22)],
      },
    }, [cls("List", [fn("shown", 15, 16)])]),
    file("src/Barrel.vue", [{ source: "./stores", specifiers: ["useClubStore", "useRenamed", "useStore"], aliases: { useStore: "useClubStore" } }, ["./far/hop1", "useClubStore2"], { source: "./far/hop1", specifiers: ["useFar"], aliases: { useFar: "useClubStore" } }, { source: "./far/hop2", specifiers: ["useNear"], aliases: { useNear: "useClubStore" } }, ["pinia-kit", "useKitStore"]], [
      fn("a", 1, 2), fn("b", 3, 4), fn("c", 5, 6), fn("d", 7, 8), fn("e", 9, 10), fn("f", 11, 12),
    ], { storeWatch: { watchers: [["a", "useClubStore"], ["b", "useRenamed"], ["c", "useStore"], ["d", "useFar"], ["e", "useNear"], ["f", "useKitStore"]].map(([name, factory], place) => watches(name, place, reads(factory, "clubs"), { immediate: true })) } }),
    file("src/plain.ts", [], []),
  ],
  ask: ask("store-watch"),
};

/** A store without an import: the one function of the project, and a composable without a type only where Nuxt finds it. */
const nuxtStores = {
  files: [
    { ...file("web/nuxt.config.ts", [], []), project: "web" }, { ...file("shop/nuxt.config.json.ts", [], []), project: "shop" },
    ...["web", "shop", "app"].map((project) => ({ ...file(`${project}/stores/club.ts`, [], [typed("useClubStore", "ClubStore"), fn("useClubs", 5, 6), ...(project === "app" ? [] : [typed("useTwice", "ClubStore", 7), typed("useTwice", "ClubStore", 9)]), ...(project === "web" ? [typed("useOnce", "ClubStore", 11), fn("useWeb", 13, 14), fn("useWeb", 15, 16)] : [])], {
      storeWatch: { writes: [stored("ClubStore", "page", "turn", 3), stored("useClubs", "clubs", "load", 6), stored("other", "clubs", "load", 6), ...(project === "web" ? [stored("useWeb", "clubs", "load", 15)] : [])] },
    }, [cls("ClubStore", [])]), project })),
    ...["web", "shop", "app", "none"].map((project) => ({ ...file(`${project}/Page.vue`, [], [fn("onPage", 1, 2), fn("onClubs", 3, 4), fn("onTwice", 5, 6), fn("onOnce", 7, 8), fn("onWeb", 9, 10)], { storeWatch: { watchers: [
      watches("onPage", 1, reads("useClubStore", "page")), watches("onClubs", 3, reads("useClubs", "clubs")), watches("onTwice", 5, reads("useTwice", "page")), watches("onOnce", 7, reads("useOnce", "page")), watches("onWeb", 9, reads("useWeb", "clubs")),
    ] } }), ...(project === "none" ? {} : { project }) })),
  ],
  ask: ask("store-watch"),
};

/** The state that each call of a composable makes anew is changed only by what the component itself calls. */
const composables = {
  files: [
    file("src/useClubs.ts", [], [fn("useClubs", 1, 20), fn("load", 3, 4), fn("reload", 5, 6), fn("useCount", 30, 31), fn("useNothing", 33, 34)], { storeWatch: {
      writes: [stored("useClubs", "clubs", "load", 4, { instance: true }), stored("useClubs", "clubs", "reload", 6, { instance: true }), stored("useClubs", "clubs", "drop", 7), stored("useClubs", "~seen", "drop", 8), stored("useNothing", "clubs", "drop", 9, { viaFactory: true })],
      derived: [{ store: "useCount", member: "total", reads: ["clubs"] }, { store: "useClubs", member: "total", reads: ["clubs*", "~seen"] }],
    } }),
    file("src/Bare.vue", [["./useClubs", "useClubs", "useCount", "useNothing"]], [fn("onClubs", 1, 2, ["load@2", "xreload@2"]), fn("onTotal", 3, 4)], { storeWatch: { watchers: [watches("onClubs", 1, reads("useClubs", "clubs")), watches("onTotal", 3, [...reads("useClubs", "total"), ...reads("useCount", "total"), ...reads("useNothing", "clubs")])] } }),
    file("src/Member.vue", [["./useClubs", "useClubs"]], [fn("onClubs", 1, 2)], { storeWatch: { watchers: [watches("onClubs", 1, reads("useClubs", "clubs"))] } }, [cls("Member", [fn("open", 5, 6, ["clubs.reload@5"])])]),
  ],
  ask: ask("store-watch"),
};
const nothingWatched = { files: [file("src/a.ts", [], [fn("onPage", 1, 2)], { storeWatch: { watchers: [watches("onPage", 1, [], { immediate: true })] } }), file("src/b.ts", [], [], { storeWatch: { writes: [] } })], ask: ask("store-watch") };

const holds = (field, more = {}) => ({ class: "ClubService", field, ...more });
const next = (name, cls, field, line, via) => ({ function: name, class: cls, field, line, ...(via === undefined ? {} : { via }) });
const listens = (name, cls, field, via = "clubs", more = {}) => ({ function: name, class: cls, field, via, line: 3, ...more });
const chain = Array.from({ length: 8 }, (_, place) => holds(`hop${place}$`, { observes: `hop${place + 1}$` }));

/** Two services have a subject of the same name; a member of a service can show one of its own, or one of a service it holds. */
const subjects = {
  files: [
    file("src/club.service.ts", [["./cup.service", "CupService"]], [], { subjectFlows: {
      subjects: [holds("changes$"), holds("shown$", { observes: "changes$" }), holds("same$", { observes: "same$" }), holds("same$"), holds("only$", { observes: "only$" }), holds("cup$", { observes: "changes$", via: "cup" }), holds("cup2$", { observes: "cup2$", via: "cup" }), holds("lost$", { observes: "changes$", via: "lost" }), holds("round$", { observes: "about$" }), holds("about$", { observes: "round$" }), ...chain, holds("hop8$")],
      nexts: [next("ClubService.save", "ClubService", "changes$", 2), next("ClubService.save", "ClubService", "changes$", 3), next("ClubService.save", "ClubService", "same$", 4), next("ClubService.save", "ClubService", "only$", 4), next("ClubService.load", "ClubService", "hop1$", 5), next("ClubService.load", "ClubService", "hop8$", 6), next("ClubService.load", "ClubService", "none$", 7), next("ClubService.load", "ClubService", "round$", 8), next("ClubService.load", "ClubService", "changes$", 9, "")],
      listens: [listens("ClubService.watch", "ClubService", "changes$", "self"), listens("ClubService.save", "ClubService", "changes$", "self"), listens("Watcher.see", "Watcher", "changes$", "self")],
      types: { ClubService: { cup: "CupService", self: "ClubService" }, Watcher: { self: "ClubService" } },
    } }, [cls("ClubService", ["save", "load", "watch"]), cls("Watcher", ["see"])]),
    file("src/cup.service.ts", [], [], { subjectFlows: { subjects: [{ class: "CupService", field: "changes$" }, { class: "CupService", field: "cup2$" }, { class: "OtherService", field: "changes$" }], nexts: [next("CupService.draw", "CupService", "changes$", 2), next("CupService.draw", "CupService", "cup2$", 3), next("OtherService.draw", "OtherService", "changes$", 9)] } }, [cls("CupService", ["draw"]), cls("OtherService", ["draw"])]),
    file("src/list.component.ts", [{ source: "./club.service", specifiers: ["ClubService"], isType: true }, { source: "./club.service", specifiers: ["Clubs"], aliases: { Clubs: "ClubService" } }, ["./cup.service", "CupService"], ["@league/kit", "KitService"]], [fn("onChange", 20, 21), fn("onChange", 30, 31), fn("onCup", 22, 23)], { subjectFlows: {
      listens: [
        listens("onChange", "ListComponent", "changes$"), listens("onChange", "ListComponent", "changes$"), listens("ListComponent.reload", "ListComponent", "shown$"), listens("onCup", "ListComponent", "cup$"), listens("onCup", "ListComponent", "cup2$"), listens("ListComponent.reload", "ListComponent", "hop1$"), listens("onCup", "ListComponent", "hop3$"),
        listens("onCup", "ListComponent", "hop2$"), listens("gone", "ListComponent", "changes$"), listens("onCup", "ListComponent", "changes$", "typed"), listens("onCup", "ListComponent", "changes$", "kit"), listens("onCup", "ListComponent", "changes$", "here"), listens("onCup", "ListComponent", "changes$", "none"), listens("onCup", "ListComponent", "changes$", "empty"), listens("onCup", "NoComponent", "changes$"), listens("onCup", "ListComponent", "lost$"), listens("onCup", "ListComponent", "round$"), listens("onCup", "ListComponent", "same$", "clubs", { member: "rows$" }), listens("onCup", "ListComponent", "only$"),
      ],
      nexts: [next("ListComponent.clear", "ListComponent", "changes$", 5, "clubs"), next("onChange", "ListComponent", "changes$", 21, "clubs"), next("ListComponent.clear", "ListComponent", "changes$", 6, "typed"), next("ListComponent.clear", "ListComponent", "shown$", 7, "clubs"), next("ListComponent.clear", "ListComponent", "changes$", 8, "constructor")],
      types: { ListComponent: { clubs: "Clubs", typed: "ClubService", kit: "KitService", here: "HereService", empty: "" } },
    } }, [cls("ListComponent", ["reload", "clear"])]),
    file("src/list.component.spec.ts", [["./club.service", "ClubService"]], [fn("sees", 1, 2)], { subjectFlows: { listens: [listens("sees", "Spec", "changes$")], nexts: [next("sees", "Spec", "changes$", 2, "clubs"), next("fires", "Spec", "changes$", 3, "clubs")], types: { Spec: { clubs: "ClubService" } } } }),
    file("src/plain.ts", [], [fn("plain", 1, 2)]),
  ],
  ask: ask("subject"),
};

/** Nothing is subscribed, or only to what no service of the files holds. */
const noListener = {
  files: [
    file("src/club.service.ts", [], [], { subjectFlows: { subjects: [holds("changes$")], nexts: [next("ClubService.save", "ClubService", "changes$", 2)] } }, [cls("ClubService", ["save"])]),
    file("src/page.ts", [["./gone", "ClubService"]], [fn("onChange", 1, 2)], { subjectFlows: { listens: [listens("onChange", "Page", "changes$")], types: { Page: { clubs: "ClubService" } } } }),
  ],
  ask: ask("subject"),
};

const emits = (event, line, bus = "emitter", more = {}) => ({ kind: "emit", bus, line, ...(event === undefined ? {} : { event }), ...more });
const hears = (event, handler, bus = "emitter", more = {}) => ({ kind: "listen", bus, line: 1, ...(event === undefined ? {} : { event }), ...(handler === undefined ? {} : { handler }), ...more });
const calls = (bus, ...args) => ({ kind: "call", bus, args, line: 1 });
const bus = (...sites) => ({ busEvents: sites });
const BUS = file("src/bus.ts", [], [fn("useBus", 1, 5), fn("useLate", 6, 9), fn("Board.useHeld", 10, 11), fn("same", 12, 13)], bus(
  hears("#0", "#1", "emitter", { within: "useBus" }), hears("#1", "#0", "emitter", { within: "useLate" }), hears("#0", "same", "emitter", { within: "same" }), hears("'saved'", "#1", "emitter", { within: "half" }), hears("#0", "#1", "emitter", { within: "" }), hears("#0", "#1"), hears("#0", "#9", "emitter", { within: "useFar" }), hears("#0", "#1", "emitter", { within: "twice" }), hears("#1", "#0", "emitter", { within: "twice" }),
  emits("'own'", 3), hears("'own'", "useBus"), hears("'own'", "useLate"),
));

/** The bus is what the import leads to, the event a text or a constant of a module. */
const buses = {
  files: [
    BUS,
    file("src/events.ts", [], [], { exports: [] }),
    file("src/save.ts", [["./bus", "emitter", "other"], ["./events", "SAVED", "LEAGUE"], { source: "./events", specifiers: ["events"], isNamespace: true }, { source: "./events", specifiers: ["GONE"], isType: true }, ["mitt", "mitt"], { source: "./bus", specifiers: ["bus"], isNamespace: true }], [fn("save", 1, 20), fn("inner", 5, 6), fn("twin", 5, 6)], bus(
      emits("'saved'", 2), emits("'saved'", 3), emits("'saved'", 5), emits("'saved'", 90), emits("SAVED", 4), emits("LEAGUE.WON", 4), emits("events.WON", 4), emits("events.LEAGUE.WON", 4), emits("GONE", 4), emits("#0", 4, "emitter", { within: "save" }), emits(undefined, 4), emits("'saved'", 4, "mitt"), emits("'saved'", 4, "local"), emits("'saved'", 4, "bus.emitter"), emits("'other'", 4, "bus"), emits("'saved'", 4, "other"), emits("WON", 4), emits("'none'", 4),
    )),
    file("src/list.ts", [{ source: "./bus", specifiers: ["em"], aliases: { em: "emitter" } }, { source: "./events", specifiers: ["S", "LEAGUE"], aliases: { S: "SAVED" } }, { source: "./events", specifiers: ["ev"], isNamespace: true }, { source: "./bus", specifiers: ["useBus", "late", "useFar", "twice", "half"], aliases: { late: "useLate" } }, ["./lost", "useLost"], { source: "./bus", specifiers: ["star"], isNamespace: true }], [fn("onSaved", 1, 2), fn("onWon", 3, 4), fn("onLeague", 5, 6), fn("saved", 7, 8), fn("a.onDot", 9, 10)], bus(
      hears("'saved'", "onSaved", "em"), hears("'saved'", "onSaved", "em"), hears("'saved'", "this.refresh", "em"), hears("'saved'", "refresh", "em"), hears("'saved'", "Saved", "em"), hears("'saved'", "gone", "em"), hears("'saved'", "", "em"), hears("'saved'", undefined, "em"), hears("'saved'", "#1", "em"), hears("#0", "onWon", "em"), hears("'saved'", "onDot", "star.emitter"),
      hears("S", "onWon", "em"), hears("LEAGUE.WON", "onLeague", "em"), hears("ev.WON", "saved", "em"), hears(undefined, "saved", "em"), hears("'other'", "saved", "star"), hears("'saved'", "saved", "gone"),
      calls("useBus", "'called'", "onSaved"), calls("useBus", "S", "this.refresh"), calls("late", "onWon", "'called'"), calls("useFar", "'called'", "onLeague"), calls("useBus", "'called'"), calls("useBus", "'called'", ""), calls("useBus"), { kind: "call", bus: "useBus", line: 1 }, calls("twice", "saved", "'called'"), calls("half", "'called'", "onDot"), calls("useLost", "'called'", "onDot"), calls("none", "'called'", "onDot"), calls("useBus", "#1", "onDot"),
    ), [cls("Board", ["refresh", "onSaved"])]),
    file("src/call.ts", [["./bus", "emitter"], ["./events", "SAVED"]], [fn("call", 1, 9)], bus(emits("'called'", 2), emits("SAVED", 3), emits("LOCAL", 4), hears("LOCAL", "call"), hears("LOCAL", "refresh"), emits(undefined, 5), hears(undefined, "refresh")), [cls("Call", ["refresh"])]),
    file("src/list.test.ts", [["./bus", "emitter"]], [fn("sees", 1, 2), fn("fires", 3, 4)], bus(hears("'saved'", "sees"), emits("'saved'", 4))),
    file("src/list.stories.tsx", [["./bus", "emitter"]], [fn("shows", 1, 2)], bus(hears("'saved'", "shows"))),
    ...Array.from({ length: 10 }, (_, place) => file(`src/many${place}.ts`, [["./bus", "emitter"]], [fn("onMany", 1, 2)], bus(hears("'many'", "onMany"), ...(place === 3 ? [emits("'many'", 2)] : [])))),
    file("src/empty.ts", [], [fn("empty", 1, 2)], bus()),
  ],
  ask: ask("event-bus"),
};

/** Each app has a bus of its own; what no app reaches may be in any page. */
const pageFiles = (apps) => [
  file("src/bus.ts", [], []),
  ...apps.map((name) => file(`src/${name}/main.ts`, [[`./${name}`, "App"], ["../bus", "emitter"], ["./gone", "Gone"], ["vue", "createApp"]], [], { appMount: { line: 1 } })),
  ...apps.map((name) => file(`src/${name}/${name}.ts`, [["../bus", "emitter"], ["./main", "main"], ...(name === "app2" ? [["../shared", "shared"]] : [])], [fn("on", 1, 2), fn("say", 3, 4)], bus(emits("'saved'", 4), hears("'saved'", "on")))),
  file("src/shared.ts", [["./bus", "emitter"]], [fn("on", 1, 2), fn("say", 3, 4)], bus(emits("'saved'", 4), hears("'saved'", "on"))),
  file("src/free.ts", [["./bus", "emitter"]], [fn("on", 1, 2), fn("say", 3, 4)], bus(emits("'saved'", 4), hears("'saved'", "on"))),
];
const otherPages = { files: pageFiles(["app1", "app2", "app3"]), ask: ask("event-bus") };
/** The most apps that are told apart, and one more. */
const [mostPages, manyPages] = [30, 31].map((length) => ({ files: pageFiles(Array.from({ length }, (_, place) => `app${place}`)), ask: ask("event-bus") }));

/** Without a function that listens for others a call says nothing. */
const wrapperless = {
  files: [file("src/bus.ts", [], [fn("useBus", 1, 5)], bus(emits("'called'", 2))), file("src/list.ts", [["./bus", "useBus", "emitter"]], [fn("onSaved", 1, 2)], bus(calls("useBus", "'called'", "onSaved")))],
  ask: ask("event-bus"),
};

const queues = (key, line) => ({ name: "this.jobs.queue", line, ...(key === undefined ? {} : { key }) });
const handles = (name, line, ...decorators) => ({ ...fn(name, line, line), decorators });
const runs = (from) => fn("start", from, from + 9, ["job:JobName.Report", "event:ClubUpdate", "job:JobName.Report|job:JobName.Mail", "job:JobName.Mail|job:JobName.None|job:JobName.Mail", "|event:ClubUpdate|", "job:none", "event:JobName.Report", "event:one'two", "", undefined, "job:JobName.Report"].map((key, place) => queues(key, from + place)));

/** What is decorated for a name, and decorators that only look like it. */
const jobs = {
  files: [
    file("src/report.service.ts", [], [runs(50)], {}, [cls("ReportService", [
      handles("onReport", 2, "OnJob({ name: JobName.Report, queue: QueueName.Media })"), handles("onAlso", 3, "OnJob ( { queue: 'cup',\n name : JobName.Report })", "OnJob({ name: 'JobName.Mail' })"), handles("onTwice", 4, "OnJob({ name: JobName.Mail })", "OnJob({ name: \"JobName.Mail\" })"),
      handles("onBare", 5, "OnJob(JobName.Report)", "OnJob({ name: Report })", "OnJob({ data: { a: 1 }, name: JobName.Report })", "onJob({ name: JobName.Report })", "@OnJob({ name: JobName.Report })", "OnJob({ rename: JobName.Report })", "OnJob({ name: '' })", "OnJob"),
      handles("onClub", 6, "OnEvent({ name: 'ClubUpdate' })"), handles("onClubToo", 7, "OnEvent('ClubUpdate')"), handles("onClubThree", 8, "OnEvent( \"ClubUpdate\", { async: true })"), handles("onConstant", 9, "OnEvent(ClubUpdate)", "OnEvent({ name: Club.Update })", "OnEvents('ClubUpdate')", "OnEvent({ other: 1 }, 'ClubUpdate')"), handles("onQuote", 10, "OnEvent(\"one'two\")", "OnEvent({ priority: 1, name: \"none\" })"), handles("onMixed", 11, "OnJob({ name: \"\" }) OnEvent('ClubUpdate')", "OnEvent('')"),
      runs(20),
    ])]),
    file("src/report.js", [], [runs(1), handles("onReport", 60, "OnJob({ name: JobName.Report })")], {}, [cls("Mailer", [handles("onMail", 2, "OnJob({ name: JobName.Mail })")])]),
  ],
  ask: ask("job-event"),
};
const noHandler = { files: [file("src/report.ts", [], [runs(1)], {}, [cls("Report", [runs(20)])])], ask: ask("job-event") };

const calledIn = (name, line, ...names) => fn(name, line, line + 5, names.map((called, place) => `${called}@${line + place}`));
const bound = (name, importSource, refs, more = {}) => used(name, importSource, { refs, ...more });
const REF_CALLS = [
  "form.value.save", "form.value?.save", "form?.value?.save", "this.$refs.form.save", "$refs.form?.save", "$refs['club-form'].save", "this.$refs[ \"form\" ].save", "form.current.save", "this.panel.current.save", "form.current?.save", "form.save", "form.value.value", "form.value", "form.value.save.now", "$refs.form", "refs.form.save", "that.$refs.form.save",
  "both.value.save", "same.value.save", "gone.value.save", "none.value.save", "form.value.lost", "form.value.toString", "card.value.open", "card.value.name", "two.value.open", "app.value.save", "auto.value.save", "source.value.save", "again.value.save", "form ?.save", "form?.[0].save",
];

/** A child that carries the name, and what stands for no child or for two. */
const refs = {
  files: [
    file("src/ClubForm.vue", [], [fn("save", 3, 4), fn("save", 5, 6), fn("Form.lost", 7, 8)], {}, [cls("Form", ["save", "lost"])]),
    file("src/ClubCard.tsx", [], [fn("ClubCard", 1, 9)], {}, [cls("ClubCard", ["open", "open"])]),
    file("src/TwoCards.tsx", [], [], {}, [cls("One", ["open"]), cls("Two", ["open"])]),
    file("src/CupForm.vue", [], [fn("save", 3, 4)]),
    file("src/components/AutoForm.vue", [], [fn("save", 3, 4)]),
    file("src/main.ts", [["./CupForm.vue", "CupForm"]], [], { subComponents: [used("AppForm", "./CupForm.vue", { global: true })] }),
    file("nuxt.config.ts", [], []),
    file("src/Page.vue", [["./ClubForm.vue", "ClubForm"], ["./CupForm.vue", "CupForm"]], [calledIn("setup", 10, ...REF_CALLS), calledIn("<setup>", 100, ...REF_CALLS), calledIn("<ClubHeader@edit@12>", 200, "form.save", "form?.save", "form.value.save")], { subComponents: [
      bound("ClubForm", "./ClubForm.vue", ["form", "club-form", "this.panel", "both", "same", "again"]), bound("CupForm", "./CupForm.vue", ["both", "again"]), bound("ClubForm", "./ClubForm.vue", ["same", "again"]), bound("Lost", "./Lost.vue", ["gone", "form"]), bound("Empty", "./CupForm.vue", []), used("Bare", "./CupForm.vue"),
      bound("ClubCard", "./ClubCard", ["card"]), bound("TwoCards", "./TwoCards", ["two"]), bound("app-form", undefined, ["app"]), bound("AutoForm", undefined, ["auto"]), bound("OwnForm", "./ClubForm.vue", ["source"], { global: true }),
    ] }, [cls("Page", [fn("submit", 300, 305, ["this.form.current.save@301", "form.value.save@302", "form.save@303", "this.panel.current.save@304"])]), cls("<Page", [fn("submit", 310, 312, ["form.save@311"])])]),
  ],
  ask: ask("template-ref"),
};
const noRefs = { files: [file("src/Page.vue", [["./ClubForm.vue", "ClubForm"]], [fn("setup", 1, 5, ["form.value.save@2"])], { subComponents: [used("ClubForm", "./ClubForm.vue"), bound("ClubForm", "./ClubForm.vue", [])] }), file("src/ClubForm.vue", [], [fn("save", 3, 4)])], ask: ask("template-ref") };

const abiCall = (functionName, line, abi, argCount) => ({ functionName, via: "options", line, ...(abi === undefined ? {} : { abi }), ...(argCount === undefined ? {} : { argCount }) });
const open = (name, line, count = 0, more = {}) => ({ ...fn(name, line, line), isExported: true, ...params(...Array.from({ length: count }, (_, place) => `value${place}`)), ...more });
const contract = (name, methods, more = {}) => ({ ...cls(name, methods), kind: "class", isExported: true, ...more });
const CONTRACT_CALLS = [
  ["rosterOf"], ["rosterOf", "clubAbi"], ["rosterOf", "ClubABI"], ["rosterOf", "ClubContract"], ["rosterOf", "Club__factory"], ["rosterOf", "IClubAbi"], ["rosterOf", "InvoiceAbi"], ["rosterOf", "Iclub"], ["rosterOf", "abi"], ["rosterOf", "Abi"], ["rosterOf", ""], ["rosterOf", "iclubAbi"],
  ["transfer", "clubAbi", 0], ["transfer", "clubAbi", 1], ["transfer", "clubAbi", 2], ["transfer", "clubAbi", 7], ["transfer", "clubAbi"], ["transfer", undefined, 2], ["transfer", "cupAbi", 1], ["transfer", "leagueAbi", 1], ["draw", "goldAbi"], ["draw", "cupAbi"], ["draw", "vaultAbi"], ["seat", "vaultAbi"], ["seat"], ["hidden", "clubAbi"], ["Club", "clubAbi"], ["mocked"], ["mocked", "mockAbi"], ["mocked", "realAbi"], ["listed"], ["listed", "listedAbi"],
  ["owned"], ["owned", "ownedAbi"], ["many"], ["many", "stadiumAbi"], ["none"], ["toString"], ["draw", "cAbi"], ["shared", "twinAbi"], ["shared"], ["apart", "apartAbi"],
];
const front = (path, more = []) => file(path, [], [fn("load", 50, 90), ...CONTRACT_CALLS.map((_, place) => fn(`load${place + 1}`, place + 1, place + 1))], { contractCalls: [...CONTRACT_CALLS.map(([name, abi, count], place) => abiCall(name, place + 1, abi, count)), abiCall("rosterOf", 60), abiCall("rosterOf", 61, "clubAbi"), abiCall("rosterOf", 62), abiCall("rosterOf", 95), ...more] }, [cls("Page", [fn("reload", 61, 62)])]);

/** Contracts whose names an ABI spells, ends or starts, and what a frontend cannot name. */
const contracts = {
  files: [
    front("src/page.ts"), front("src/page.js"), front("src/page.test.ts"),
    file("contracts/Club.sol", [], [fn("rosterOf", 1, 2)], {}, [
      contract("Club", [open("rosterOf", 3), open("transfer", 4, 1), open("transfer", 5, 2), open("transfer", 6, 2), open("hidden", 7, 0, { isExported: false }), open("Club", 8), open("shared", 9)], { implements: ["IClub", "Base"] }),
      contract("IClub", [open("rosterOf", 13), open("transfer", 14, 1), open("listed", 15)], { kind: "interface" }), contract("ICup", [open("rosterOf", 23), open("seat", 24)], { kind: "interface", extends: "Club" }),
      contract("Base", [open("draw", 33), open("transfer", 34, 1), open("seat", 35, 0, { isExported: false })]), contract("GoldCup", [open("rosterOf", 43)], { extends: "Base" }), contract("SilverCup", [], { extends: "Base" }), contract("CupVault", [open("draw", 53)]), contract("SeasonVault", [], { extends: "ICup" }), contract("Empty", []),
      contract("TwinOne", [], { extends: "Pair" }), contract("TwinTwo", [], { extends: "Pair" }), contract("Pair", [open("shared", 61), open("shared", 61)]), contract("Owned", [open("owned", 71)], { extends: "IOwned" }), contract("IOwned", [open("owned", 72)], { kind: "interface", extends: "" }), contract("Club", [open("rosterOf", 81)]),
    ]),
    file("contracts/league/Club.sol", [], [], {}, [contract("Club", [open("rosterOf", 5), open("transfer", 6, 1)]), contract("ILeague", [open("transfer", 9, 1)], { kind: "interface" })]),
    file("contracts/mocks/Mock.sol", [], [], {}, [contract("Mock", [open("mocked", 2)]), contract("MockReal", [open("mocked", 3)]), contract("Listed", [open("listed", 4)], { implements: ["IClub"] })]),
    file("contracts/Lib/Real.sol", [], [], {}, [contract("Real", [open("mocked", 2)])]), file("contracts/Club.t.sol", [], [], {}, [contract("ClubTest", [open("rosterOf", 2)])]), file("contracts/Club.S.sol", [], [], {}, [contract("ClubScript", [open("rosterOf", 2)])]), file("tests/Apart.sol", [], [], {}, [contract("Apart", [open("apart", 2)])]), file("spec/Apart.sol", [], [], {}, [contract("ApartToo", [open("apart", 2)])]), file("contracts/ApartTest.sol", [], [], {}, [contract("ApartTest", [open("apart", 2)])]),
    ...Array.from({ length: 10 }, (_, place) => file(`contracts/stands/Stadium${place}.sol`, [], [], {}, [contract(`Stadium${place}`, [open("many", place + 1)])])),
  ],
  ask: ask("contract-call"),
};

/** A frontend without a contract beside it, and a contract that nobody calls. */
const noContract = { files: [front("src/page.ts"), file("contracts/Empty.sol", [], [], {}, [contract("Empty", [])])], ask: ask("contract-call") };
const noCaller = { files: [file("src/page.ts", [], [fn("load", 1, 9)], { contractCalls: [] }), file("contracts/Club.sol", [], [], { contractCalls: [abiCall("rosterOf", 1)] }, [contract("Club", [open("rosterOf", 3)])])], ask: ask("contract-call") };

export const flows = [propWatchers, vueProps, values, reactProps, paramTypes, noParamTypes, injected, nothingProvided, nothingInjected, stores, nuxtStores, composables, nothingWatched, subjects, noListener, buses, otherPages, mostPages, manyPages, wrapperless, jobs, noHandler, refs, noRefs, contracts, noContract, noCaller];
