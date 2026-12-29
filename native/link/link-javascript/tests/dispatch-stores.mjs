/** Questions to the resolvers of `src/dispatch/stores/`, over invented stores and pages. */

const asks = (...resolvers) => [["dispatch", resolvers]];

/** A call: its line, its name and what else the facts say of it. */
const call = (line, name, more) => ({ line, name, ...more });
const saying = (line, name, key) => call(line, name, { key });
/** A function from one line to another, and one that only declares itself. */
const fn = (name, line, endLine, calls = [], more) => ({ name, line, endLine, calls, ...more });
const at = (name, line) => fn(name, line, line + 1);
const cls = (name, line, methods, more) => ({ name, line, endLine: line + 30, methods, ...more });
const exported = (name, more) => ({ name, kind: "variable", line: 1, ...more });
/** An import of a default, of all of a module, and of a name under another one. */
const byDefault = (source, name) => ({ source, specifiers: [name], isDefault: true });
const wholly = (source, name) => ({ source, specifiers: [name], isNamespace: true });
const renamed = (source, name, local) => ({ source, specifiers: [local], aliases: { [local]: name } });
const typeOnly = (source, ...specifiers) => ({ source, specifiers, isType: true });
const modules = (...names) => names.map((name, place) => (Array.isArray(name) ? { name: name[0], ref: name[1], line: place + 2 } : { name, ref: name, line: place + 2 }));

const ref = (name) => ({ ref: name });
const member = (of, key) => ({ member: of, key });
const calls = (of, ...args) => ({ call: of, args });
const key = (name, value) => ({ key: name, value });
const object = (...entries) => ({ object: entries });
const spread = (of) => ({ spread: of });
const inline = (line, end, returns) => ({ fn: line, ...(end === undefined ? {} : { end }), ...(returns ? { returns } : {}) });

/** The keys that a page says, each on a line of its own. */
const page = (path, imports, verb, keys, more) => ({ path, imports, functions: [fn("save", 1, 90, keys.map((said, place) => saying(place + 2, verb, said)))], ...more });
const loads = (path, action = "actions.load", more = {}) => ({ path, functions: [at(action, 3)], ...more });

const written = {
  files: [
    { path: "src/store/index.js", imports: [byDefault("./club", "clubStore"), byDefault("./players", "players"), ["./cars", "cars"], renamed("./cup", "cupStore", "cup"), wholly("./league", "league"), typeOnly("./staff", "staff"), byDefault("./gone", "gone")],
      functions: [at("actions.start", 40), at("mutations.START", 44), at("actions.[TYPES.RESET]", 48)], facts: { storeModules: modules(["club", "clubStore"], "players", "cars", "cup", "league", "staff", "gone", "unbound"), stringConstants: { "TYPES.RESET": "season/reset" } } },
    // `clubStore`: actions in a file of their own, one under a constant, and two tables that it spreads in.
    { path: "src/store/club.js", imports: [["./club-actions", "actions"], wholly("./types", "types"), ["./read", "readActions"], byDefault("./extra", "extraActions"), byDefault("./players", "players"), byDefault("./write", "writeActions")],
      functions: [at("mutations.SET", 20), at("mutations.[types.CLUB.DROP]", 24), fn("actions.refresh", 30, 38, [saying(31, "dispatch", "load"), saying(32, "commit", "SET"), saying(33, "context.dispatch", "/start"), saying(34, "dispatch", "players/load"), saying(35, "context.commit", "START"), saying(36, "store.dispatch", "load"), saying(37, "dispatch", "start")])],
      facts: { exports: [exported("default", { sourceName: "clubStore" })], storeModules: modules("players"), storeShapes: { namespaced: ["clubStore"], spreads: { actions: ["readActions", "extraActions", "writeActions", "ownActions", "nowhere"], ownActions: ["readActions"] } } } },
    { path: "src/store/club-actions.js", functions: [at("actions.load", 3), at("clubTable.actions.close", 7), at("reactions.score", 11), at("[actions].[types.CLUB.OPEN]", 13)], facts: { exports: [exported("actions")] } },
    { path: "src/store/read.js", imports: [["./deep", "deepActions"]], functions: [at("readActions.list", 3), at("readActionsOld.old", 7)], facts: { exports: [exported("readActions")], storeShapes: { spreads: { readActions: ["deepActions", "readActions"] } } } },
    { path: "src/store/deep.js", functions: [at("deepActions.deep", 3), at("deeper.deeper", 5), at("deepest.deepest", 7), at("tooDeep.tooDeep", 9)], facts: { exports: [exported("deepActions")], storeShapes: { spreads: { deepActions: ["deeper"], deeper: ["deepest"], deepest: ["tooDeep"], tooDeep: ["tooDeep"] } } } },
    { path: "src/store/extra.js", functions: [at("extra", 3), at("default.more", 6)], facts: { exports: [exported("default")] } },
    { path: "src/store/write.js", functions: [at("writes", 3), at("table.write", 6)], facts: { exports: [exported("default", { sourceName: "table" })] } },
    { path: "src/store/types.js", facts: { stringConstants: { "CLUB.DROP": "DROP", CLUB: "club", LOAD: "load", "PATHS.LOAD": "club/load", EMPTY: "" } } },
    loads("src/store/players.js", "actions.load", { facts: { storeShapes: { namespaced: ["default"] } } }),
    loads("src/store/cars.js", "actions.wash", { classes: [cls("Garage", 20, [fn("open", 22, 24, [saying(23, "this.$store.commit", "club/SET"), saying(23, "commit", "season/RESET")])])] }),
    loads("src/store/cup.js", "actions.draw", { facts: { exports: [exported("cupStore")] } }),
    loads("src/store/league.js", "actions.rank"),
    loads("src/store/staff.js", "actions.hire"),
    page("src/views/Club.vue", [], "store.dispatch", ["club/load", "club/list", "club/deep", "club/deeper", "club/deepest", "club/tooDeep", "club/extra", "club/more", "club/writes", "club/write", "club/close", "club/score", "club/old", "club/missing", "club/players/load", "players/load|club/refresh|", "/start", "start", "wash", "cars/wash", "cup/draw", "draw", "league/rank", "staff/hire", "gone/load", "load", "refresh", "season/reset", "reset", "/", "club//load", "//club/load/"]),
    page("src/views/Set.vue", [wholly("../store/types", "types")], "$store.commit", ["club/SET", "club/DROP", "START", "commit:club/SET", "commit:", "SET", "${types.CLUB}/SET", "${types.CLUB}/${types.NONE}", "${}club/SET", "${types.EMPTY}START", "${types.CLUB", "club/load"]),
    page("src/views/Bound.vue", [], "this.save", ["club/load", "commit:club/SET", "START"]),
    page("src/views/Slash.vue", [], "this.club/load", ["club/load"]),
    page("src/views/Other.vue", [], "clubRepo.commit", ["club/SET"]),
    page("src/views/Far.vue", [], "this.page.save", ["club/load"]),
    // The name is a constant, or what a prop hands over.
    { path: "src/views/Named.vue", imports: [wholly("../store/types", "types"), ["../store/types", "PATHS"]], functions: [fn("open", 1, 20, [
      call(2, "store.dispatch", { args: ["types.PATHS.LOAD"] }), call(3, "dispatch", { args: ["PATHS.LOAD", "types.CLUB"] }), call(4, "store.dispatch", { args: ["types.PATHS.LOAD"], passed: "argument" }), call(5, "store.dispatch", { args: ["PATHS.LOAD"], read: true }),
      call(6, "store.dispatch", { args: ["types.EMPTY"] }), call(7, "store.dispatch", { args: [] }), call(8, "store.dispatch"), call(9, "this.open", { args: ["PATHS.LOAD"] }), call(10, "store.dispatch", { args: ["PATHS.NONE"] }), call(11, "store.commit", { args: ["PATHS.LOAD"] }), call(12, "store.dispatch", { args: [""], key: "" })])] },
    { path: "src/views/Loader.vue", imports: [["../store/types", "PATHS"]], functions: [fn("open", 1, 20, [
      call(2, "dispatch", { argOrigins: [{ index: 1, origin: { kind: "prop", name: "other" } }, { index: 0, origin: { kind: "prop", name: "action" } }] }),
      call(3, "dispatch", { argOrigins: [{ index: 0, origin: { kind: "prop", name: "action" }, field: "name" }] }), call(4, "dispatch", { argOrigins: [{ index: 0, origin: { kind: "prop", name: "action" }, transform: "trim" }] }),
      call(5, "dispatch", { argOrigins: [{ index: 0, origin: { kind: "prop", name: "action" }, derivation: [] }] }), call(6, "dispatch", { argOrigins: [{ index: 0, origin: { kind: "param", name: "action", index: 0 } }], args: ["PATHS.LOAD"] }),
      call(7, "dispatch", { argOrigins: [{ index: 0, origin: { kind: "prop", name: "" } }], args: ["PATHS.LOAD"] }), call(8, "store.commit", { argOrigins: [{ index: 0, origin: { kind: "prop", name: "action" } }] })])] },
    { path: "src/views/Season.vue", facts: { subComponents: [{ name: "Loader", importSource: "./Loader.vue", props: [], line: 4 }],
      propBindings: [{ component: "Loader", prop: "action", line: 4, origin: { kind: "literal", value: "club/load" } }, { component: "loader", prop: "action", line: 5, origin: { kind: "literal", value: "club/SET" } }, { component: "Loader", prop: "action", line: 6, origin: { kind: "literal", value: "club/load" } }, { component: "Loader", prop: "action", line: 7, origin: { kind: "literal", value: "/start" } }] } },
  ],
  ask: asks("vuex-action.typescript"),
};

/** A module that a function of the project builds. */
const built = {
  files: [
    { path: "src/store/index.js", imports: ["club", "car", "pick", "named", "deep", "loop", "wrong", "both", "late", "plain", "bare"].map((name) => byDefault(`./${name}`, name)), facts: { storeModules: modules("club", "car", "pick", "named", "deep", "loop", "wrong", "both", "late", "plain", "bare") } },
    { path: "src/lib/create.js", imports: [["./crud", "crud", "listAll"], renamed("./crud", "makeBase", "base")], functions: [at("saveClub", 60), at("<setup>", 70), at("drop", 74), at("plainFactory", 90)],
      facts: { exports: [exported("default", { sourceName: "createStore" }), exported("named")], storeShapes: { functions: {
        createStore: { params: ["options", null, "$2"], locals: { API: member(ref("options"), "API"), extra: { either: [calls(member(ref("options"), "actions"), ref("types")), object()] }, self: ref("self"), nothing: null },
          returns: [object(key("state", object()), key("actions", object(key("load", calls(ref("listAll"), ref("API"), ref("types"))), key("save", ref("saveClub")), spread(ref("extra")), key("twice", { either: [ref("saveClub"), ref("drop")] }), key("write", inline(74, 75)), key("setup", inline(70, 71)), key("none", null), key("self", ref("self")), key("nothing", ref("nothing")), key("unknown", ref("unknownName")), key("object", object())))), object(key("mutations", object(key("SET", ref("saveClub")))))] },
        named: { params: ["one", "one"], returns: [object(key("actions", ref("saveClub"))), object(key("actions", object(key("last", ref("one")))))] },
        nests: { params: ["depth"], returns: [calls(ref("nests"), ref("depth"))] },
        gives: { params: ["name"], returns: [inline(80, 82, [object(key("actions", object(key("given", ref("name")))))])] },
      } } } },
    { path: "src/lib/crud.js", imports: [["./again", "again"]], functions: [fn("listAll", 3, 9, [call(4, "api.list"), call(5, "api.none"), call(6, "types.SET"), call(7, "api.list.now"), call(8, "list"), call(8, "api."), call(8, ".list")], { params: [{ name: "api" }, { name: "types" }, { name: "rest" }] })], facts: { exports: [exported("listAll")], storeShapes: { functions: { makeBase: { params: ["name"], returns: [ref("name")] } } } } },
    // An instance of a class with two above it, and calls on it that stand in the module itself.
    { path: "src/api/clubs.js", imports: [["./base", "Base"]], classes: [cls("Clubs", 3, [at("list", 5), at("constructor", 4)].map((held, place) => (place ? { ...held, isConstructor: true } : held)), { extends: "Base" })], facts: { exports: [exported("default", { instanceOf: "Clubs" }), exported("Clubs")] } },
    { path: "src/api/base.js", classes: [cls("Base", 3, [at("find", 5)], { extends: "Top" }), cls("Top", 20, [at("reload", 22), { ...at("constructor", 21), isConstructor: true }], { extends: "Top" })], facts: { exports: [exported("Base")] } },
    { path: "src/store/club.js", imports: [byDefault("../lib/create", "createStore"), byDefault("../api/clubs", "clubs")], functions: [fn("<setup>", 1, 50, [call(12, "clubs.find"), call(12, "clubs.find"), call(13, "clubs.reload"), call(13, "clubs.constructor"), call(14, "clubs.missing"), call(15, "Local.run"), call(15, "Nobody.run"), call(31, "clubs.list")]), fn("around", 10, 20, [call(12, "clubs.list")])],
      classes: [cls("Local", 30, [at("run", 31)])],
      facts: { storeShapes: { values: { default: calls(ref("createStore"), object(key("API", ref("old")), key("API", ref("clubs")), key("actions", inline(11, 40, [object(key("own", inline(12, 16)), key("empty", inline(17, 18)), key("save", inline(12, 13)), key("open", inline(12)))])))) } } } },
    // Nothing is handed over; the value of the module is named by another one; it has two names.
    { path: "src/store/car.js", imports: [byDefault("../lib/create", "createStore")], facts: { exports: [exported("default", { sourceName: "carStore" })], storeShapes: { values: { carStore: ref("carValue"), carValue: calls(ref("createStore")) } } } },
    { path: "src/store/pick.js", imports: [["../lib/create", "createStore", "gives"]], functions: [at("pickMe", 3)], facts: { storeShapes: { values: { default: calls(calls(ref("gives"), ref("pickMe"))) } } } },
    { path: "src/store/named.js", imports: [["../lib/create", "named"]], functions: [at("first", 3), at("second", 6)], facts: { storeShapes: { values: { default: calls(ref("named"), ref("first"), ref("second")) } } } },
    { path: "src/store/deep.js", imports: [["../lib/create", "nests"]], facts: { storeShapes: { values: { default: calls(ref("nests"), ref("nests")) } } } },
    { path: "src/store/loop.js", facts: { storeShapes: { values: { default: ref("missing") } } } },
    { path: "src/store/wrong.js", imports: [["../lib/create", "plainFactory"], ["../lib/none", "none"]], facts: { storeShapes: { values: { default: { either: [calls(ref("plainFactory")), calls(ref("none")), calls(null), member(null, "actions"), calls(object()), member(ref("x"), "y")] } } } } },
    { path: "src/store/both.js", functions: [at("one", 3), at("two", 6)], facts: { storeShapes: { values: { default: { either: [object(key("actions", object(key("load", ref("one")), key("same", ref("one"))))), object(key("actions", object(key("load", ref("two")), key("same", ref("one"))))), object(key("actions", object(key("same", calls(ref("two"))))))] } } } } },
    // Tables five deep, and one more.
    { path: "src/store/late.js", functions: [at("one", 3)], facts: { storeShapes: { values: { default: object(key("actions", object(spread(object(spread(object(spread(object(spread(object(key("fourth", ref("one")), spread(object(key("fifth", ref("one")))))))))))), key("early", ref("one"))), key("actions", object(key("early", null), key("second", ref("one")))))) } } } },
    { path: "src/store/plain.js", facts: { storeShapes: { root: true } } },
    { path: "src/store/bare.js", facts: { storeShapes: { values: {} } } },
    page("src/views/Club.vue", [], "store.dispatch", ["club/load", "club/save", "club/own", "club/empty", "club/open", "club/twice", "club/write", "club/setup", "club/none", "club/self", "club/nothing", "club/unknown", "club/object", "club/missing", "car/load", "car/save", "pick/given", "named/save", "named/last", "deep/load", "loop/load", "wrong/load", "both/load", "both/same", "late/early", "late/second", "late/fourth", "late/fifth", "plain/load", "bare/load"]),
    page("src/views/Set.vue", [], "store.commit", ["club/SET", "car/SET", "both/load"]),
  ],
  ask: asks("vuex-action.typescript"),
};

/** Classes one above the other, the last too far away. */
const above = {
  files: [
    { path: "store.js", imports: [["./club", "club"]], facts: { storeModules: modules("club") } },
    { path: "club.js", imports: [["./api", "One", "Two"]], functions: [fn("<setup>", 1, 30, [call(5, "One.at0"), call(6, "One.at4"), call(7, "One.at5"), call(8, "Two.at1"), call(9, "One.at1"), call(10, "Two.at5")])],
      facts: { storeShapes: { values: { club: object(key("actions", object(...[5, 6, 7, 8, 9, 10].map((line) => key(`line${line}`, inline(line, line)))))) } } } },
    { path: "api.js", classes: ["One", "Two", "Three", "Four", "Five", "Six"].map((name, place, all) => cls(name, place * 10 + 1, [at(`at${place}`, place * 10 + 2)], { extends: all[place + 1] ?? "Gone" })) },
    page("page.js", [], "store.dispatch", [5, 6, 7, 8, 9, 10].map((line) => `club/line${line}`)),
  ],
  ask: asks("vuex-action.typescript"),
};

/** Modules in modules, one more than are followed. */
const nested = {
  files: [
    ...[0, 1, 2, 3, 4, 5, 6, 7, 8].map((depth) => ({ path: `m${depth}.js`, imports: [[`./m${depth + 1}`, "next"]], functions: [at(`actions.at${depth}`, 3)], facts: { storeModules: modules("next"), storeShapes: { namespaced: ["next"] } } })),
    page("page.js", [], "store.dispatch", [1, 2, 6, 7, 8].map((depth) => `${"next/".repeat(depth)}at${depth}`)),
  ],
  ask: asks("vuex-action.typescript"),
};

/** Two apps with a store each, and pages that belong to one, to the other, to both and to none. */
const store = (app, ...more) => [
  { path: `src/${app}/store/index.js`, imports: [byDefault("./club", "club")], facts: { storeModules: modules("club") } },
  loads(`src/${app}/store/club.js`, "actions.load", ...more),
];
const says = (path, imports = []) => page(path, imports, "store.dispatch", ["club/load"]);
const apps = {
  files: [
    ...store("league"), ...store("garage"),
    { path: "src/entry/league.js", imports: [["../league/store", "store"], ["../pages/Match.vue", "Match"], ["../pages/Shared.vue", "Shared"], typeOnly("../pages/Typed.vue", "Typed")], facts: { appMount: { line: 1 } } },
    { path: "src/entry/garage.js", imports: [["./garage-setup", "setup"], ["../pages/Shared.vue", "Shared"]], facts: { appMount: { line: 1 } } },
    { path: "src/entry/garage-setup.js", imports: [["../garage/store", "store"], ["../pages/Car.vue", "Car"], ["./garage", "again"]] },
    { path: "src/entry/typed.js", imports: [typeOnly("../garage/store", "store"), ["../pages/Kit.vue", "Kit"]], facts: { appMount: { line: 1 } } },
    { path: "src/entry/bare.js", imports: [["../pages/Bare.vue", "Bare"]], facts: { appMount: { line: 1 } } },
    ...["src/pages/Match.vue", "src/pages/Car.vue", "src/pages/Shared.vue", "src/pages/Typed.vue", "src/pages/Kit.vue", "src/pages/Bare.vue", "src/league/Page.vue", "src/garage/store/Page.vue", "lib/Page.vue"].map((path) => says(path)),
  ],
  ask: asks("vuex-action.typescript"),
};

/** Stores without modules, one of them also registered; and files without any store. */
const alone = {
  files: [
    { path: "a/store.js", functions: [at("actions.load", 3), at("mutations.SET", 5)], facts: { storeShapes: { root: true } } },
    { path: "b/store.js", imports: [["./club", "club"]], functions: [at("actions.load", 3)], facts: { storeModules: modules("club"), storeShapes: { root: true } } },
    { path: "b/club.js", functions: [at("actions.open", 3)], facts: { storeShapes: { root: true } } },
    page("a/page.js", [], "store.dispatch", ["load", "open", "club/open"]), page("b/page.js", [], "store.dispatch", ["load", "open", "club/open"]), page("page.js", [], "store.dispatch", ["load", "open", "club/open"]),
  ],
  ask: asks("vuex-action.typescript"),
};
const storeless = { files: [loads("club.js"), page("page.js", [], "store.dispatch", ["load", "club/load"])], ask: asks("vuex-action.typescript") };

/** State that a page watches, by its path from the root or through a getter, and what the mutations of a file write. */
const reads = (...paths) => paths.map((path) => ({ factory: "$vuex", path }));
const watcher = (name, paths, more) => ({ reads: reads(...paths), function: name, line: 9, ...more });
const writes = (name, line, path, more) => ({ path, function: name, line, spelling: `state.${path || "all"}`, ...more });
const getter = (name, paths, more) => ({ name, table: "getters", paths, ...more });
/** A page with a watcher for each path, named after it. */
const watches = (path, paths, more = {}) => ({ path, functions: paths.map((read, place) => at(`on ${read}`, place + 3)), ...more, facts: { storeWatch: { watchers: paths.map((read) => watcher(`on ${read}`, [read])) }, ...more.facts } });

const watched = {
  files: [
    { path: "src/store/index.js", imports: ["club", "cup", "league", "built", "dotted"].map((name) => byDefault(`./${name}`, name)).concat([["./root-mutations", "rootMutations"], ["./helper", "helper"]]), functions: [at("mutations.START", 30), at("mutations.RESET", 34), at("helper.touch", 38)],
      facts: { storeModules: [...modules("club", "cup", "league", "built"), { name: "car.park", ref: "dotted", line: 9 }], storeShapes: { spreads: { mutations: ["rootMutations"] } },
        storeWatch: { stateWrites: [writes("mutations.START", 31, "started", { falsy: false }), writes("mutations.START", 32, "started"), writes("mutations.RESET", 35, ""), writes("mutations.STOP", 36, "started", { falsy: true })],
          getterReads: [getter("isOn", ["started"]), getter("whole", ["started"], { getters: ["isOn", "whole"], rootGetters: ["club/total"] }), getter("shared", ["started"])] } } },
    { path: "src/store/root-mutations.js", functions: [at("rootMutations.SEASON", 3), at("other.SEASON", 6), at("SEASON", 9)], facts: { exports: [exported("rootMutations")], storeWatch: { stateWrites: [writes("rootMutations.SEASON", 4, "season"), writes("other.SEASON", 7, "season"), writes("SEASON", 10, "season")] } } },
    { path: "src/store/helper.js", functions: [at("helper.touch", 3), at("mutations.TOUCH", 6), at("deep.mutations.TOUCH", 9), at("permutations.TOUCH", 12)], facts: { storeWatch: { stateWrites: [writes("helper.touch", 4, "started"), writes("mutations.TOUCH", 7, "started"), writes("deep.mutations.TOUCH", 10, "started"), writes("permutations.TOUCH", 13, "started")] } } },
    { path: "src/store/club.js", imports: [["./club-base", "baseMutations"], byDefault("./players", "players"), ["./club-getters", "getters"]], functions: [at("mutations.SET", 20), at("mutations.CLEAR", 24)],
      facts: { storeModules: modules("players"), storeShapes: { namespaced: ["default"], spreads: { mutations: ["baseMutations"] } },
        storeWatch: { stateWrites: [writes("mutations.SET", 21, "players"), writes("mutations.CLEAR", 25, "", { spelling: "" }), writes("mutations.SET", 22, "coach.name", { spelling: "" })],
          getterReads: [getter("total", ["players", "coach.name"], { getters: ["first", "players/best"], rootPaths: ["season"], rootGetters: ["isOn", "cup/round"] }), getter("first", ["ground"]), { ...getter("loose", ["ground"]), table: "computed" }] } } },
    { path: "src/store/club-base.js", imports: [["./club-deep", "deepMutations"]], functions: [at("baseMutations.KEEP", 3), at("mine.KEEP", 6)], facts: { exports: [exported("baseMutations")], storeShapes: { spreads: { baseMutations: ["deepMutations", "baseMutations"] } }, storeWatch: { stateWrites: [writes("baseMutations.KEEP", 4, "ground"), writes("mine.KEEP", 7, "ground")] } } },
    { path: "src/store/club-deep.js", functions: [at("deepMutations.KEEP", 3)], facts: { exports: [exported("deepMutations")], storeWatch: { stateWrites: [writes("deepMutations.KEEP", 4, "ground")] } } },
    { path: "src/store/club-getters.js", facts: { exports: [exported("getters")], storeWatch: { getterReads: [getter("captain", ["players"]), { ...getter("reader", ["players"]), table: "readers" }] } } },
    { path: "src/store/players.js", functions: [at("mutations.RANK", 3)], facts: { storeWatch: { stateWrites: [writes("mutations.RANK", 4, "best")], getterReads: [getter("best", ["best"]), getter("captain", ["best"])] } } },
    // Neither says `namespaced`: their getters answer to the bare name, where only one has it.
    { path: "src/store/cup.js", functions: [at("mutations.DRAW", 3)], facts: { storeWatch: { stateWrites: [writes("mutations.DRAW", 4, "round")], getterReads: [getter("round", ["round"]), getter("shared", ["round"]), getter("two", ["round"])] } } },
    { path: "src/store/league.js", functions: [at("mutations.RANK", 3)], facts: { storeWatch: { stateWrites: [writes("mutations.RANK", 4, "table")], getterReads: [getter("two", ["table"])] } } },
    { path: "src/store/dotted.js", functions: [at("mutations.PARK", 3)], facts: { storeWatch: { stateWrites: [writes("mutations.PARK", 4, "cars")] } } },
    // Mutations that a function of the project makes, and one that is written in place in the call.
    { path: "src/store/built.js", imports: [["./make", "addTo", "make"]], facts: { storeShapes: { values: { default: object(key("mutations", object(key("ADD", ref("addTo")), key("PUT", calls(ref("make"), inline(4)))))) } } } },
    { path: "src/store/make.js", functions: [at("addTo", 3), at("make", 7), at("dropFrom", 12)], facts: { exports: [exported("addTo"), exported("make")], storeWatch: { stateWrites: [writes("addTo", 4, "items"), writes("make", 8, "items"), writes("dropFrom", 13, "items")] } } },
    { path: "src/lib/nobody.js", functions: [at("mutations.SET", 3)], facts: { storeWatch: { stateWrites: [writes("mutations.SET", 4, "started")] } } },
    watches("src/views/Paths.vue", ["started", "started*", "started.at", "season", "club", "club*", "club.players", "club.players.first", "club.coach", "club.coach*", "club.ground", "club.players.best", "clubs", "cup.round", "league.table", "built.items", "car.park.cars", "", "*", "@getter:"]),
    watches("src/views/Getters.vue", ["isOn", "whole", "shared", "total", "club/total", "club/first", "club/loose", "club/captain", "club/reader", "club/players/best", "club/best", "players/best", "round", "cup/round", "two", "league/two", "gone/two", "gone", "/", "//club//total/"].map((name) => `@getter:${name}`)),
    // A watcher that runs for true values only, two reads in one, a watcher in a class, one of no function and one of another store.
    { path: "src/views/More.vue", functions: [at("onTrue", 3), at("onTwo", 6), at("onOther", 9), at("Page.onClass", 12)], classes: [cls("Page", 40, [at("onClass", 42), at("onMethod", 44)])],
      facts: { storeWatch: { watchers: [watcher("onTrue", ["started"], { truthyOnly: true }), watcher("onTwo", ["started", "started*", "club.players"]), watcher("onTwo", ["started"]), { reads: [{ factory: "useClub", path: "started" }], function: "onOther", line: 9 }, { reads: [{ factory: "useClub", path: "started" }, ...reads("season")], function: "onOther", line: 9 }, watcher("Page.onClass", ["started"]), watcher("Page.onMethod", ["started"]), watcher("onNothing", ["started"])] } } },
    // A file of the store that watches what it writes itself.
    { path: "src/store/club-watch.js", facts: { storeWatch: { watchers: [] } } },
  ],
  ask: asks("vuex-state-watch.typescript"),
};
/** A root store that watches its own state. */
const self = {
  files: [
    { path: "store.js", functions: [at("mutations.SET", 3), at("mutations.CLEAR", 6)], facts: { storeShapes: { root: true }, storeWatch: { watchers: [watcher("mutations.SET", ["open"])], stateWrites: [writes("mutations.SET", 4, "open"), writes("mutations.CLEAR", 7, "open")] } } },
  ],
  ask: asks("vuex-state-watch.typescript"),
};
/** Getters that read one another, one more than are followed. */
const chained = {
  files: [
    { path: "store.js", functions: [at("mutations.SET", 3)], facts: { storeShapes: { root: true }, storeWatch: {
      stateWrites: [23, 24, 25, 26].map((depth) => writes("mutations.SET", depth, `at${depth}`)), getterReads: Array.from({ length: 28 }, (_, depth) => getter(`g${depth}`, [`at${depth}`], { getters: [`g${depth + 1}`] })) } } },
    watches("page.js", ["@getter:g0", "@getter:g1"]),
  ],
  ask: asks("vuex-state-watch.typescript"),
};
/** Two apps: a page sees the state of its own store, and one that belongs to neither sees none. */
const stateOf = (app) => [
  { path: `src/${app}/store/index.js`, imports: [byDefault("../../shared/kit", "kit"), ["../../shared/free", "free"]], functions: [at("mutations.SET", 3)], facts: { storeModules: modules("kit"), storeWatch: { stateWrites: [writes("mutations.SET", 4, "open")] } } },
  watches(`src/${app}/views/Page.vue`, ["open", "kit.size"]),
];
const twoStates = {
  files: [
    ...stateOf("league"), ...stateOf("garage"),
    { path: "src/shared/kit.js", functions: [at("mutations.SIZE", 3)], facts: { storeWatch: { stateWrites: [writes("mutations.SIZE", 4, "size")] } } },
    { path: "src/shared/free.js", functions: [at("mutations.FREE", 3)], facts: { storeWatch: { stateWrites: [writes("mutations.FREE", 4, "open")] } } },
    watches("lib/Page.vue", ["open"]),
  ],
  ask: asks("vuex-state-watch.typescript"),
};
const without = (...files) => ({ files, ask: asks("vuex-state-watch.typescript") });
const unwatched = [without(self.files[0], { path: "x.js" }), without({ path: "store.js", facts: { storeShapes: { root: true }, storeWatch: { stateWrites: [writes("mutations.SET", 4, "open")] } } }), without(watches("page.js", ["open"])), without(watches("page.js", ["open"]), { path: "store.js", facts: { storeWatch: { stateWrites: [writes("mutations.SET", 4, "open")] } } })];

/** Elements of pages: each a line, what it runs and what else the facts say of it. */
const element = (line, handler, more) => ({ element: "button", event: "onclick", handler, line, ...more });
const loading = (...sources) => sources.map((source) => [source]);
const markup = (path, sources, elements, more = {}) => ({ path, language: "html", imports: loading(...sources), ...more, facts: { interactiveElements: elements, ...more.facts } });
const registered = (name, value, kind = "component") => ({ kind, name, line: 1, ...(value === undefined ? {} : { value }) });
const inside = (scope, line, handler, more) => element(line, handler, { componentScope: scope, ...more });
const PAGES = asks("scoped-handler.typescript", "dom-binding.typescript");

/** Elements in a component, and what a component is: a class, an object that a function gives back, or only that function. */
const scoped = {
  files: [
    { path: "js/register.js", imports: [["./club-form", "clubForm"], renamed("./cup", "makeCup", "cup"), ["./gone", "gone"], ["lib/garage.js", "garage"], ["cars.js", "cars"]], functions: [at("inlineForm.save", 40), at("bare", 50), at("bare", 54), at("clubForm.save", 60)],
      facts: { scopeRegistrations: [registered("clubForm", "clubForm"), registered("cupPage", "cup"), registered("gonePage", "gone"), registered("garagePage", "garage"), registered("carsPage", "cars"), registered("inline", "inlineForm"), registered("barePage", "bare"), registered("none"), registered("empty", ""),
        registered("two", "inlineForm"), registered("two", "bare"),
        registered("/views/club.html", "ClubCtrl", "template"), registered("~/views/cup.html?v=1", "CupCtrl", "template"), registered("../views/both.html", "ClubCtrl", "template"), registered("views/both.html", "CupCtrl", "template"), registered("views/twice.html", "ClubCtrl", "template"), registered("./views/twice.html", "ClubCtrl", "template"), registered("views/unbound.html", undefined, "template"), registered("?", "ClubCtrl", "template"), registered("iews/late.html", "ClubCtrl", "template")] } },
    { path: "js/club-form.js", functions: [at("clubForm.save", 3), at("clubForm.save", 7), at("save", 11), at("clubForm.edit.save", 13)], classes: [cls("clubForm", 20, [at("save", 22), at("drop", 24)])] },
    { path: "js/cup.js", functions: [at("cup", 3), at("cup", 9), at("makeCup.draw", 12)] },
    { path: "js/cup-copy.js", functions: [at("cup", 3), at("cup.draw", 12)] },
    { path: "src/lib/garage.js", functions: [at("garage.open", 3)] },
    { path: "other/lib/garages.js", functions: [at("garage.open", 3)] },
    { path: "src/cars.js", functions: [at("cars.wash", 3)] },
    { path: "js/controllers.ts", classes: [cls("ClubCtrl", 3, [at("save", 5), at("load", 7)]), cls("CupCtrl", 30, [at("save", 32)])], functions: [at("ClubCtrl.save", 50)] },
    markup("index.html", [], [inside("clubForm", 3, "save"), inside("clubForm", 3, "save"), inside("clubForm", 4, "vm.save"), inside("clubForm", 5, "drop"), inside("clubForm", 6, "missing"), inside("clubForm", 7, "save", { event: "submit" }), inside("clubForm", 8, null), inside("clubForm", 9, ""), inside("clubForm", 10, "save", { request: { method: "GET", target: "/clubs" } }), inside("clubForm", 11, "vm."),
      inside("cupPage", 12, "draw"), inside("cupPage", 13, "anything"), inside("gonePage", 14, "save"), inside("garagePage", 15, "open"), inside("carsPage", 16, "wash"), inside("inline", 17, "save"), inside("inline", 18, "other"), inside("barePage", 19, "save"), inside("none", 20, "save"), inside("empty", 21, "save"), inside("two", 22, "save"), inside("two", 23, "drop"), inside("ClubCtrl", 24, "save"), inside("", 25, "save"), element(26, "save"), inside("nobody", 27, "save")]),
    ...["views/club.html", "app/views/cup.html", "app/views/both.html", "app/views/twice.html", "views/unbound.html", "app/views/late.html", "myviews/club.html"].map((path) => markup(path, [], [element(3, "save"), inside("", 4, "save"), inside("CupCtrl", 5, "save"), element(6, "load")])),
  ],
  ask: PAGES,
};

/** Two apps with a component of one name: that of the page's own project counts. */
const project = (name) => [
  { path: `${name}/a.js`, project: name, functions: [at("form.save", 3)] },
  markup(`${name}/page.html`, [], [inside("form", 4, "save")], { project: name }),
];
const twoForms = {
  files: [...project("league"), ...project("garage"), { path: "garage/b.js", project: "garage", functions: [at("form.drop", 3)] }, { path: "garage/c.js", project: "garage", functions: [at("form.drop", 3)] }, { path: "league/d.js", project: "league", functions: [at("form.drop", 3)] },
    markup("lib/page.html", [], [inside("form", 4, "save")], { project: "lib" }), markup("garage/drop.html", [], [inside("form", 4, "drop")], { project: "garage" }), markup("league/drop.html", [], [inside("form", 4, "drop")], { project: "league" })],
  ask: PAGES,
};
/** No page says a component, though one is registered. */
const unscoped = { files: [{ path: "a.js", functions: [at("form.save", 3)], facts: { scopeRegistrations: [registered("form", "form")] } }, markup("page.html", ["a.js"], [element(3, "save"), inside("", 4, "save")])], ask: PAGES };
const scriptless = { files: [markup("page.html", ["a.js"], [inside("form", 4, "save"), element(3, "save", { selector: "button.save" })])], ask: PAGES };

/** Elements that name their function: in what the page loads, further down, and through the pages that a part lies in. */
const inlineHandlers = {
  files: [
    markup("web/clubs.html", ["../js/clubs.js?v=2", "js/more.js#a", "clubs.html", "https://league.example/js/library.js", "js/gone.js"], ["save", "drop", "twice", "deep", "deeper", "deepest", "own", "save", "dates.move", "shift", "none", "vm.save", "save()", "$pick", "unique"].map((name, place) => element(place + 3, name)).concat([element(30, "drop", { request: { method: "POST", target: "/clubs" } }), element(31, "drop", { event: "change" }), element(32, null)]), { functions: [at("own", 90)] }),
    { path: "js/clubs.js", imports: [["./deep", "deep"], ["./more", "twice"]], functions: [at("save", 3), at("twice", 6), at("own", 9), at("dates.move", 12), at("dates.shift", 15), at("dateshift", 18), at("vm.$pick", 21)] },
    { path: "js/more.js", functions: [at("drop", 3), at("twice", 6), at("resave", 9)] },
    { path: "js/deep.js", imports: [["./deeper", "deeper"], ["./clubs", "save"], ["../web/clubs.html", "page"]], functions: [at("deep", 3), at("save", 6)] },
    { path: "js/deeper.js", imports: [["./deepest", "deepest"]], functions: [at("deeper", 3)] },
    { path: "js/deepest.js", functions: [at("deepest", 3)] },
    { path: "js/library.js", functions: [at("unique", 3)] },
    // Two files of one name: the end of the path decides, and nothing where neither ends so.
    { path: "a/js/kit.js", functions: [at("kit", 3)] }, { path: "b/js/kit.js", functions: [at("kit", 3)] },
    markup("web/kit.html", ["b/js/kit.js"], [element(3, "kit")]), markup("web/kits.html", ["js/kit.js"], [element(3, "kit")]), markup("web/nokit.html", ["c/kit.js"], [element(3, "kit")]),
    // A part of pages, each with a function of its own; one that is five pages deep, and pages in a circle.
    markup("parts/form.html", [], [element(3, "store"), element(4, "far"), element(5, "near")]),
    markup("web/a.html", ["parts/form.html", "js/a.js"], []), markup("web/b.html", ["parts/form.html", "js/b.js"], []), markup("web/c.html", ["parts/form.html", "web/a.html"], []),
    { path: "js/a.js", functions: [at("store", 3)] }, { path: "js/b.js", functions: [at("store", 3)] },
    markup("web/d.html", ["web/c.html", "js/d.js"], []), markup("web/e.html", ["web/d.html", "js/e.js", "web/f.html"], []), markup("web/f.html", ["web/e.html", "js/f.js"], []),
    { path: "js/d.js", functions: [at("near", 3)] }, { path: "js/e.js", functions: [at("near", 3), at("other", 6)] }, { path: "js/f.js", functions: [at("far", 3)] },
  ],
  ask: PAGES,
};
const farAbove = {
  files: [markup("p0.html", [], [element(3, "atFour"), element(4, "atFive")]), ...[1, 2, 3, 4, 5].map((depth) => markup(`p${depth}.html`, [`p${depth - 1}.html`, `s${depth}.js`], [])), { path: "s4.js", functions: [at("atFour", 3)] }, { path: "s5.js", functions: [at("atFive", 3)] }],
  ask: PAGES,
};

/** What a script binds by a selector. */
const binding = (selector, line, handler = null) => ({ selector, event: "click", handler, line });
const SELECTORS = ["button.save", "button", "#drop", ".save.big", "[data-club]", "button[ data-club = 'one' ]", "[data-club=\"two\"]", "[DATA-CLUB^=one]", "div.list > button.save", "div.list  button.save ", ".list+.save", ".save:hover", ".save:not(.big)", "a.save, #drop", "a, b", "", ">", "INPUT.name", "[x-on:click]", "#other#drop", ".save >", "button.save.missing", "a.save"];
const bindings = {
  files: [
    markup("web/clubs.html", ["js/clubs.js", "js/more.js", "/js/clubs.js", "../js/shared.js"], ["button.save", "button.save.big", "button#drop", "button[data-club=one]", "BUTTON[Data-Club=\"two\"]", "button[data-club]", "input.name", "a[x-on:click=go].save", "", "*", "button.big.save#drop[data-club=one][title='a b']"].map((selector, place) => element(place + 3, null, { selector })).concat([element(40, null)])),
    markup("web/none.html", ["js/clubs.js"], [element(3, null)]), markup("web/unloaded.html", [], [element(3, null, { selector: "button.save" })]), markup("web/other.html", ["clubs.js", "js/twin.js", "x/twin.js"], [element(3, null, { selector: "button.save" })]),
    { path: "js/clubs.js", functions: [fn("ready", 1, 60), fn("bind", 20, 24), fn("bindToo", 20, 30), at("save", 70), at("save", 74), at("both", 80)], facts: { domBindings: [...SELECTORS.map((selector, place) => binding(selector, place + 2, "save")), binding(".save", 22), binding(".save", 28), binding(".save", 3), binding(".save", 65), binding(".save", 30, ""), binding(".save", 30, "drop"), binding(".save", 30, "both"), binding(".save", 30, "nobody"), binding(".save", 30, "shut")] } },
    { path: "js/more.js", functions: [at("drop", 3), at("both", 6)] }, { path: "js/shared.js", functions: [at("drop", 3)], facts: { domBindings: [binding("#drop", 3, "both")] } }, { path: "js/unloaded.js", functions: [at("shut", 3)] },
    { path: "a/js/twin.js", functions: [at("save", 3)], facts: { domBindings: [binding(".save", 3, "save")] } }, { path: "b/x/twin.js", functions: [at("save", 3)], facts: { domBindings: [binding(".save", 3, "save")] } },
  ],
  ask: PAGES,
};

/** Lightning web components: the script and the template of one name in a folder of this name. */
const lightning = (methods, more) => cls("ClubList", 3, methods, { extends: "LightningElement", ...more });
const FROM_LWC = [["lwc", "LightningElement", "api"]];
const component = (name, classes, more = {}) => ({ path: `app/lwc/${name}/${name}.js`, imports: FROM_LWC, classes, ...more });
const template = (name, ...handlers) => markup(`app/lwc/${name}/${name}.html`, [], handlers.map((handler, place) => element(place + 3, handler)));
const setup = (calls = [call(4, "getClubs")]) => fn("<setup>", 2, 9, calls);
const templates = {
  files: [
    component("clubList", [cls("Helper", 1, [at("save", 2), at("help", 2)]), lightning([at("save", 5), at("save", 9), at("connectedCallback", 12), at("drop", 15)]), lightning([at("late", 40)], { name: "Second" })], { functions: [setup([]), at("free", 50), setup()] }),
    template("clubList", "save", "save", null, "", "missing", "help", "late", "free", "drop", "connectedCallback"),
    { path: "app/lwc/clubList/clubRow.js", imports: FROM_LWC, classes: [lightning([at("save", 5)])] }, markup("app/lwc/clubList/clubRow.html", [], [element(3, "save")]),
    component("wired", [lightning([at("load", 5)])], { functions: [setup()] }), template("wired", "load"),
    component("other", [lightning([at("load", 5)])], { imports: [["lwc/kit", "LightningElement"]] }), template("other", "load"),
    component("plain", [cls("Plain", 3, [at("load", 5)], { extends: "Element" }), cls("Bare", 40, [at("load", 42)])], { functions: [setup()] }), template("plain", "load"),
    component("alone", [lightning([at("load", 5)])]),
    // A template with two scripts: what both name on one line is linked to the first.
    component("twin", [lightning([at("load", 5), at("connectedCallback", 8)])], { functions: [setup()] }), { ...component("twin", [lightning([at("load", 25), at("save", 28)])], { functions: [setup()] }), path: "app/lwc/twin/twin.ts" }, template("twin", "load", "save"),
    // Below a folder with a line break in its name none is a component; in the name of the component itself it may stand.
    ...["old\nclubs/lwc/garage/garage", "app/lwc/new\ngarage/new\ngarage"].flatMap((stem) => [{ path: `${stem}.js`, imports: FROM_LWC, classes: [lightning([at("load", 5)])] }, markup(`${stem}.html`, [], [element(3, "load")])]),
    { path: "web/clubList/clubList.js", imports: FROM_LWC, classes: [lightning([at("save", 5)])] }, markup("web/clubList/clubList.html", [], [element(3, "save")]),
  ],
  ask: asks("lwc-template.typescript"),
};

/** Modules under names that every object has, and factories with locals made of themselves. */
const reached = (path, of, functions = {}) => ({ path, functions: [at("actions.load", 3), at("mutations.SET", 5)], facts: { exports: [exported(of)], storeShapes: { values: { extra: calls(ref("createExtra")) }, functions } } });
const kitHome = member(ref("kit"), "home");
const ringed = (name, home, more = {}) => ({
  path: `src/store/${name}.js`, functions: [at("load", 30), at("wash", 34)],
  facts: { exports: [exported(name)], storeShapes: { values: { [name]: calls(ref("create"), object()) }, functions: { create: { params: ["options"], locals: { kit: object(key("load", ref("load")), key("home", home)), ...more }, returns: [object(key("actions", object(key("load", member(ref("kit"), "load")), key("wash", kitHome))))] } } } },
});
const either = (...branches) => ({ either: branches });
const circles = {
  files: [
    { path: "src/store/index.js", imports: [["./sign", "toString"], ["./build", "constructor"], ["./worth", "worth"], ["./ring", "ring"], ["./fork", "fork"], ["./saved", "saved"], ["./round", "round"], ["./handed", "handed"], ["./plain", "plain"]],
      facts: { storeModules: modules(["sign", "toString"], ["build", "constructor"], "worth", "ring", "fork", "saved", "round", "handed", "plain") } },
    reached("src/store/sign.js", "toString"), reached("src/store/build.js", "constructor"),
    { path: "src/store/worth.js", functions: [at("actions.load", 3)], facts: { exports: [exported("worth")], storeShapes: { values: { worth: ref("valueOf") } } } },
    ringed("ring", kitHome), ringed("fork", either(kitHome, kitHome)), ringed("saved", either(kitHome, ref("wash"))),
    ringed("round", ref("away"), { away: member(ref("far"), "home"), far: object(key("home", ref("away"))) }),
    ringed("handed", calls(ref("create"), object(key("kit", kitHome)))), ringed("plain", ref("wash")),
  ],
  ask: [...asks("vuex-action.typescript")],
};
circles.files.push(page("src/views/Circles.vue", [], "store.dispatch", ["sign", "build", "worth", "ring", "fork", "saved", "round", "handed", "plain"].flatMap((name) => [`${name}/load`, `${name}/wash`, `commit:${name}/SET`])));

export const storeWorlds = [written, built, above, nested, apps, alone, storeless, watched, self, chained, twoStates, ...unwatched, scoped, twoForms, unscoped, scriptless, inlineHandlers, farAbove, bindings, templates, circles];
