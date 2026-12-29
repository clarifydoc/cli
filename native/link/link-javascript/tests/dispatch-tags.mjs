/** Worlds for the resolvers that follow what a component hands to the component of a tag: events, functions in props, slots and what it provides. */

const lines = (line, endLine = line) => ({ line, endLine });
/** A function with its lines; `more` are its parameters by their names, its calls and other facts. */
const fn = (name, line, endLine, { params = [], ...more } = {}) => ({ name, ...lines(line, endLine), params: params.map((param) => (typeof param === "string" ? { name: param, type: null, defaultValue: null } : param)), ...more });
const call = (name, line, more) => ({ name, line, ...more });
const tag = (name, importSource, line = 1, more) => ({ name, importSource, props: [], line, ...more });
/** An attribute of a tag that names a function: `<ClubDialog onSave={saveClub} />`. */
const on = (component, event, handler, line, more) => ({ element: "custom", component, event, handler, line, ...more });
const button = (handler, line, more) => ({ element: "button", event: "onClick", handler, line, ...more });
const reExport = (name, source, sourceName) => ({ name, kind: "re-export", line: 1, source, ...(sourceName ? { sourceName } : {}) });
const handed = (component, prop, handler, line, more) => ({ component, prop, handler, line, ...more });
/** A prop that a component hands on from its own. */
const handedOn = (component, prop, name, line) => ({ component, prop, line, origin: { kind: "prop", name } });
/** An event that a script emits; `sites` are the lines that do. */
const emits = (name, line, sites) => ({ name, params: [], line, ...(sites ? { sites } : {}) });
const field = (name, type) => ({ name, type, visibility: null, isStatic: false, isReadonly: false });
const uses = (...tags) => ({ subComponents: tags });
const ask = (...resolvers) => [["dispatch", resolvers.map((id) => `${id}.typescript`)]];

const propCallback = [
  {
    // A dialog that calls its props in every way, and the pages that bind them.
    files: [
      {
        path: "src/ClubDialog.tsx",
        functions: [
          fn("ClubDialog", 1, 20, {
            params: ["props"],
            calls: [
              ...[call("props.onSave", 3), call("props.onSave", 3), call("this.props.onSave", 4), call("onSave", 5), call("this.onSave", 6), call("save", 7), call("props.onSaved", 7)],
              ...[call("props.onSave", 8, { passed: "argument" }), call("props.onSave", 9, { read: "getter" }), call("props.onClose", 10), call("props.onReset", 11), call("props.onCancel", 12)],
              ...[call("props.onPick", 13), call("props.onInline", 14), call("props.onHeld", 15), call("props.onPackage", 16), call("props.onEmpty", 17), call("props.onRooted", 18), call("props.onHidden", 19)],
            ],
          }),
          fn("onKick", 13, 14, { calls: [call("props.onSave", 13)] }),
        ],
        classes: [
          { name: "ClubForm", methods: [fn("submit", 30, 40, { calls: [call("this.props.onSave", 31)] }), fn("onCancel", 42, 43)] },
          { name: "DialogProps", kind: "interface", methods: [fn("onSave", 50, 50)] },
        ],
      },
      {
        path: "src/ClubPage.tsx",
        imports: [["./ClubDialog", "ClubDialog"], ["./bench", "resetBench"], ["lodash", "noop"], { source: "src/bench.ts", specifiers: ["clearBench"], rewritten: true }, { source: "src/stand.ts", specifiers: ["clearStand"], rewritten: true }],
        functions: [fn("ClubPage", 1, 60, { params: ["{ onHidden: resetBench2, resetBench }"] }), fn("saveClub", 5, 7), fn("saveClub", 8, 9), fn("<ClubDialog:onHeld@26>", 26, 26), fn("Row", 70, 80)],
        classes: [{ name: "PageStore", methods: [fn("closeAll", 40, 42)] }, { name: "PageProps", kind: "interface", methods: [fn("pick", 44, 44)] }],
        facts: {
          ...uses(tag("ClubDialog", "./ClubDialog"), tag("Chart", "charts"), tag("Row", "./nowhere")),
          interactiveElements: [
            ...[on("ClubDialog", "onSave", "saveClub", 20), on("ClubDialog", "onSave", "saveClub(club)", 21), on("ClubDialog", "onClose", "store.closeAll", 22), on("ClubDialog", "onReset", "resetBench", 63)],
            ...[on("ClubDialog", "onReset", "resetBench", 23), on("ClubDialog", "onCancel", "saveClub", 24), on("ClubDialog", "onPick", "pick", 25), on("ClubDialog", "onHeld", "<ClubDialog:onHeld@26>", 26), on("ClubDialog", "onHeld", "<ClubDialog:onHeld@99>", 26)],
            ...[on("ClubDialog", "onInline", "() => saveClub()", 27), on("ClubDialog", "onPackage", "noop", 28), on("ClubDialog", "onEmpty", "store.", 29), on("ClubDialog", "onRooted", "clearBench", 65), on("ClubDialog", "onRooted", "clearStand", 65), on("ClubDialog", "onHidden", "resetBench2", 66)],
            ...[on("ClubDialog", "save", "saveClub", 30), on("ClubDialog", "onSave", null, 31), on("ClubDialog", "onSave", "", 31), on("Chart", "onSave", "saveClub", 32), on("Missing", "onSave", "saveClub", 33), on("Row", "onSave", "saveClub", 34)],
            ...[on(undefined, "onSave", "saveClub", 35), button("saveClub", 36, { component: "ClubDialog" })],
          ],
        },
      },
      { path: "src/bench.ts", functions: [fn("resetBench", 2, 3), fn("clearBench", 5, 6)] },
      { path: "node_modules/lodash/noop.ts", functions: [fn("noop", 1, 1)] },
    ],
    ask: ask("prop-callback"),
  },
  {
    // Props that a component hands on from its own users: by another name, under a circle, and too many components up.
    files: [
      { path: "src/Button.tsx", functions: [fn("Button", 1, 9, { params: ["{ onPress, follow, act, order }"], calls: [call("onPress", 2), call("follow", 3), call("act", 4), call("order", 5)] })] },
      ...[1, 2, 3, 4, 5].map((level) => ({
        path: `src/Level${level}.tsx`,
        functions: [fn(`Level${level}`, 1, 9, { params: ["{ onPress }"] }), fn(`press${level}`, 20, 21)],
        facts: {
          ...uses(tag(level === 1 ? "Button" : `Level${level - 1}`, level === 1 ? "./Button" : `./Level${level - 1}`), tag("Level5", "./Level5")),
          interactiveElements: [on(level === 1 ? "Button" : `Level${level - 1}`, "onPress", "onPress", 5), on(level === 1 ? "Button" : `Level${level - 1}`, "onPress", `press${level}`, 6), ...(level === 2 ? [on("Level5", "onPress", "onPress", 7)] : [])],
        },
      })),
      {
        path: "src/FollowBar.tsx",
        functions: [fn("FollowBar", 1, 20, { params: ["{ onFollow, onAct: act2, onPress: press }"], calls: [call("mapToProps.onFollow", 5), call("mapToProps.onAct", 6), call("otherProps.onAct", 6), call("mapToProps.onOrder", 7, { passed: "argument" })] }), fn("mapToProps.onFollow", 30, 31), fn("mapToProps.onAct", 32, 33), fn("otherProps.onAct", 34, 35)],
        classes: [{ name: "Bar", methods: [fn("render", 40, 50, { calls: [call("Bar.onOrder", 42), call("Bar.onOrder", 43, { read: "getter" })] }), fn("onOrder", 51, 52)] }],
        facts: {
          ...uses(tag("Button", "./Button")),
          interactiveElements: [on("Button", "onPress", "press", 8)],
          propBindings: [handedOn("Button", "follow", "onFollow", 5), handedOn("Button", "act", "onAct", 6), handedOn("Button", "order", "onOrder", 42), handedOn("Button", "order", "onOrder", 43), handedOn("Button", "onFollow", "onFollow", 5), handedOn("Button", "order", "order", 7), { component: "Button", prop: "act", line: 5, origin: { kind: "literal", value: "onAct" } }],
        },
      },
      {
        path: "src/FollowPage.tsx",
        functions: [fn("FollowPage", 1, 20), fn("actNow", 22, 23), fn("pressNow", 24, 25)],
        facts: { ...uses(tag("FollowBar", "./FollowBar")), interactiveElements: [on("FollowBar", "onAct", "actNow", 3), on("FollowBar", "onPress", "pressNow", 4)] },
      },
      // A component beside its user: it is found by its name, and only its own calls count.
      {
        path: "src/Table.tsx",
        functions: [fn("Row", 1, 5, { calls: [call("props.onPress", 2)] }), fn("Table", 7, 20, { calls: [call("props.onPress", 8)] }), fn("press", 22, 23), fn("row", 24, 25)],
        facts: { interactiveElements: [on("Row", "onPress", "press", 9), on("row", "onPress", "press", 10), on("Cell", "onPress", "press", 11), on("Row", "onPick", "press", 12), button("onPick", 3), button("onPick", 14)] },
      },
      { path: "src/Loop.tsx", functions: [fn("Loop", 1, 5, { calls: [call("props.onPress", 2)] })], facts: { ...uses(tag("Loop", "./Loop")), interactiveElements: [on("Loop", "onPress", "onPress", 3)] } },
    ],
    ask: ask("prop-callback"),
  },
  {
    // A handler that comes from a mixin or from what a function of the project returns.
    files: [
      { path: "src/Dialog.tsx", functions: [fn("Dialog", 1, 40, { calls: ["Save", "Load", "Twice", "Deep", "TooDeep", "Hidden", "Release", "Renamed", "Object", "Gone", "Two", "Torn", "Context", "Other", "Behind", "Far"].map((name, at) => call(`props.on${name}`, at + 1)) })] },
      {
        path: "src/page.js",
        imports: [
          { source: "./clubMixin", specifiers: [], inScope: { module: "./clubMixin" } },
          { source: "./carMixin", specifiers: [], inScope: { module: "./carMixin", names: ["twice", "load"] } },
          { source: "./gone", specifiers: [], inScope: { module: "./gone" } },
          { source: "./clubMixin", specifiers: [], inScope: { module: "./clubMixin" } },
        ],
        functions: [
          fn("Page", 1, 50, {
            calls: [
              ...[call("release", 2, { via: "useSquad", target: "./hooks" }), call("release", 3, { via: "useSquad", target: "./hooks" }), call("drop", 4, { via: "useSquad", target: "./hooks", member: "release" })],
              ...[call("squad", 5, { via: "useSquad", target: "./hooks" }), call("gone", 6, { via: "useSquad", target: "./hooks" }), call("two", 7, { via: "useSquad", target: "./hooks" }), call("torn", 8, { via: "useSquad", target: "./hooks" }), call("torn", 9, { via: "useCars", target: "./hooks" })],
              ...[call("sign", 10, { via: "useLeague", target: "./hooks" }), call("other", 11, { via: "useOther", target: "./hooks" }), call("other", 11, { via: "useOther" }), call("other", 12, { target: "./hooks" }), call("behind", 13, { via: "useBench", target: "./barrel" }), call("far", 14, { via: "useFar", target: "./far1" })],
            ],
          }),
        ],
        facts: {
          ...uses(tag("Dialog", "./Dialog")),
          interactiveElements: [
            ...[["Save", "save"], ["Load", "load"], ["Twice", "twice"], ["Deep", "deep"], ["TooDeep", "tooDeep"], ["Hidden", "hidden"], ["Release", "release"], ["Renamed", "drop"], ["Object", "squad"], ["Gone", "gone"], ["Two", "two"], ["Torn", "torn"], ["Context", "sign"], ["Other", "other"], ["Behind", "behind"], ["Far", "far"]]
              .map(([event, handler], at) => on("Dialog", `on${event}`, handler, at + 20)),
          ],
        },
      },
      { path: "src/clubMixin.js", imports: [{ source: "./mixin1", specifiers: [], inScope: { module: "./mixin1" } }, { source: "./page", specifiers: [], inScope: { module: "./page" } }], functions: [fn("save", 1, 2), fn("twice", 3, 4)] },
      { path: "src/carMixin.js", functions: [fn("save", 1, 2), fn("twice", 3, 4), fn("load", 5, 6), fn("hidden", 7, 8)] },
      { path: "src/mixin1.js", imports: [{ source: "./mixin2", specifiers: [], inScope: { module: "./mixin2" } }], functions: [fn("save", 9, 9)] },
      { path: "src/mixin2.js", imports: [{ source: "./mixin3", specifiers: [], inScope: { module: "./mixin3" } }], functions: [fn("Club.deep", 1, 2)] },
      { path: "src/mixin3.js", imports: [{ source: "./mixin4", specifiers: [], inScope: { module: "./mixin4" } }], functions: [fn("deep", 1, 2)] },
      { path: "src/mixin4.js", functions: [fn("tooDeep", 1, 2)] },
      {
        path: "src/hooks.ts",
        functions: [
          fn("useSquad", 10, 30, {
            returnedMembers: [{ key: "release", kind: "function", local: "doRelease" }, { key: "squad", kind: "object" }, { key: "two", kind: "function" }, { key: "torn", kind: "function" }],
          }),
          ...[fn("doRelease", 5, 6), fn("doRelease", 12, 13), fn("two", 14, 15), fn("two", 16, 17), fn("torn", 18, 19), fn("squad", 20, 21), fn("gone", 22, 23)],
          fn("useCars", 31, 32, { returnedMembers: [{ key: "torn", kind: "function" }] }),
          fn("useLeague", 40, 41, { returnedFrom: ["useContext()"], calls: [call("useContext", 40, { args: ["LeagueContext"] }), call("useContext", 40, { args: ["LeagueContext", "cup"] }), call("useMemo", 40, { args: ["cup"] })] }),
          fn("LeagueProvider", 50, 70), fn("sign", 45, 46), fn("sign", 55, 56), fn("other", 57, 58),
          fn("useOther", 80, 81, { returnedFrom: ["React.useContext()"], calls: [call("React.useContext", 80, { args: ["OtherContext"] })] }),
        ],
        facts: uses(tag("LeagueContext.Provider", null, 60), tag("OtherContext.Provider", null, 61), tag("OtherContext.Provider", null, 62)),
      },
      { path: "src/barrel.ts", facts: { exports: [reExport("*", "./hooks"), reExport("useBench", "./nowhere"), reExport("useBench", "./bench", "useTheBench"), { name: "useBench", kind: "function", line: 1 }] } },
      { path: "src/bench.ts", functions: [fn("useTheBench", 1, 9, { returnedMembers: [{ key: "behind", kind: "function" }] }), fn("behind", 2, 3)] },
      ...[1, 2, 3, 4].map((step) => ({ path: `src/far${step}.ts`, facts: { exports: [reExport("*", `./far${step + 1}`), reExport("*", "./nowhere")] } })),
      { path: "src/far5.ts", functions: [fn("useFar", 1, 9, { returnedMembers: [{ key: "far", kind: "function" }] }), fn("far", 2, 3)] },
    ],
    ask: ask("prop-callback"),
  },
  {
    // Hooks that read a context in a way that names no provider.
    files: [
      { path: "src/Dialog.tsx", functions: [fn("Dialog", 1, 20, { calls: ["One", "Two", "Three", "Four", "Five", "Six"].map((name, at) => call(`props.on${name}`, at + 1)) })] },
      {
        path: "src/page.tsx",
        functions: [fn("Page", 1, 50, { calls: ["One", "Two", "Three", "Four", "Five", "Six"].map((name, at) => call(`do${name}`, at + 1, { via: `use${name}`, target: "./hooks" })) })],
        facts: { ...uses(tag("Dialog", "./Dialog")), interactiveElements: ["One", "Two", "Three", "Four", "Five", "Six"].map((name, at) => on("Dialog", `on${name}`, `do${name}`, at + 10)) },
      },
      {
        path: "src/hooks.ts",
        functions: [
          fn("useOne", 1, 2, { returnedFrom: ["useContext()", "useMemo()"], calls: [call("useContext", 1, { args: ["OneContext"] })] }),
          fn("useTwo", 3, 4, { calls: [call("useContext", 3, { args: ["OneContext"] })] }),
          fn("useThree", 5, 6, { returnedFrom: ["useStore()"], calls: [call("useContext", 5, { args: ["OneContext"] })] }),
          fn("useFour", 7, 8, { returnedFrom: ["useContext()"], calls: [call("useContext", 7, { args: ["OneContext"] }), call("useContext", 8, { args: ["TwoContext"] })] }),
          fn("useFive", 9, 10, { returnedFrom: ["useContext()"], calls: [call("useContext", 9, { args: ["league.cup"] }), call("useContext", 9)] }),
          fn("useSix", 11, 12, { returnedFrom: ["useContext()"], calls: [call("useContext", 11, { args: ["LooseContext"] })] }),
          ...["One", "Two", "Three", "Four", "Five", "Six"].map((name, at) => fn(`do${name}`, at + 21, at + 21)), fn("Provider", 20, 40),
        ],
        facts: uses(tag("OneContext.Provider", null, 35), tag("LooseContext.Provider", null, 60)),
      },
    ],
    ask: ask("prop-callback"),
  },
  {
    // How a component names its props, and the calls that are then theirs.
    files: [
      {
        path: "src/Row.tsx",
        functions: [
          fn("Row", 1, 30, {
            params: ["{ order, sell: remove, club: { id }, onDrop: drop = noop, actions, pair: [first, , third], ...rest }"],
            calls: [
              ...[call("order", 2), call("sell", 3), call("remove", 3), call("club", 4), call("id", 4), call("drop", 5), call("onDrop", 5), call("actions.run", 6), call("actions.sell", 7), call("props.actions.run", 8)],
              ...[call("rest.table.nextPage", 9), call("rest.table", 9), call("restless.table.nextPage", 9), call("table.nextPage", 10), call("first", 11), call("second", 11), call("third.run", 12), call("third", 12), call("action.run", 14), call("action.run", 40)],
              ...[call("pick", 16), call("rest.pick", 17), call("order", 18)],
            ],
          }),
          fn("order2", 18, 19, { params: ["{ order: other }"], calls: [call("order", 18), call("other", 19)] }),
        ],
        facts: { propElements: [{ source: "actions", local: "action", ...lines(13, 15) }, { source: "props.actions", local: "item", ...lines(13, 15) }] },
      },
      {
        path: "src/Whole.tsx",
        functions: [fn("Whole", 1, 30, { params: ["props"], calls: [call("order", 2), call("onDrop", 3), call("item.run", 4), call("action.run", 5), call("item.run", 30), call("table.nextPage", 6), call("pick", 7), call("one", 8)] })],
        facts: { propElements: [{ source: "props.actions", local: "item", ...lines(4, 5) }, { source: "this.props.actions", local: "action", ...lines(4, 5) }, { source: "actions", local: "one", ...lines(1, 30) }], declaredProps: ["pick", "table"] },
      },
      {
        path: "src/page.tsx",
        functions: [fn("Page", 1, 50), ...["order", "remove", "club", "drop", "run", "sell", "next", "first", "second", "third", "pick"].map((name, at) => fn(`do.${name}`, at + 60, at + 60))],
        facts: {
          ...uses(tag("Row", "./Row"), tag("Whole", "./Whole")),
          interactiveElements: [on("Row", "onDrop", "drop", 9), on("Whole", "onDrop", "drop", 9)],
          functionProps: ["Row", "Whole"].flatMap((name) => [
            ...[handed(name, "order", "order", 1), handed(name, "sell", "remove", 2), handed(name, "club", "club", 3), handed(name, "actions.run", "run", 4), handed(name, "actions.sell", "sell", 5), handed(name, "table.nextPage", "next", 6)],
            ...[handed(name, "pair.0", "first", 7), handed(name, "pair.1", "second", 7), handed(name, "pair.2.run", "third", 7), handed(name, "pair.99999999999999999999999", "third", 7), handed(name, "pick", "pick", 8)],
          ]),
        },
      },
    ],
    ask: ask("prop-callback"),
  },
  {
    // Vue: attributes with their inline functions, listeners, and templates that call what no script calls.
    files: [
      { path: "src/ClubCard.vue", functions: [fn("<setup>", 1, 5, { calls: [call("props.updateClub", 2), call("options.onClick", 3), call("pick", 4)] })], facts: { interactiveElements: [button("saveClub", 7), button("onRefresh", 8), button("extra.run", 9)] } },
      { path: "src/ClubMenu.vue", facts: { interactiveElements: [button(null, 1), button("a + b", 2), button("saveClub()", 3), button("x.run(club)", 4, { scope: [{ name: "x", fromProp: "extra" }] }), button("y.run()", 5, { scope: [{ name: "y", fromProp: "other" }] }), button("run", 5, { scope: [{ name: "z", fromProp: "extra" }] })] } },
      {
        path: "src/Tools.vue",
        functions: [fn("setup", 1, 9, { params: ["{ tools, sell, buy: purchase }"] })],
        facts: { interactiveElements: [button("sell", 3), button("buy", 3), button("purchase", 4), button("run", 5, { handlerObject: "tools" }), button("walk", 20, { handlerObject: "props.tools" }), button("jump", 21, { handlerObject: "this.props.tools" }), button("kick", 22, { handlerObject: "tools" }), button("kick", 23, { handlerObject: "other" })] },
      },
      { path: "src/Open.svelte", functions: [fn("close", 40, 41)], facts: { propLocals: { onClose: "shut", onOpen: "onOpen" }, interactiveElements: [button("onClose", 1), button("shut", 2), button("onPick", 3), button("onOpen", 4)] } },
      { path: "src/Shut.svelte", functions: [fn("<script>", 1, 9, { calls: [call("shut", 2), call("shut.run", 3), call("onClose", 4), call("onPick", 5)] })], facts: { propLocals: { onClose: "shut", tools: "" } } },
      { path: "src/Plain.jsx", functions: [fn("Plain", 1, 9, { params: ["props"] }), fn("Taken", 11, 19, { params: ["{ size }"] })], facts: { interactiveElements: [button("order", 12), button("order", 3), button("onPick", 12)] } },
      {
        path: "src/page.vue",
        imports: [["./bench", "saveBench"]],
        functions: [fn("<setup>", 1, 5), ...["<ClubCard:update-club@10>", "<ClubCard:options.onClick@11>", "<ClubCard@refresh@12>", "<ClubCard@save-club.once@13>", "save", "run"].map((name, at) => fn(name, at + 10, at + 10))],
        facts: {
          ...uses(tag("club-card", "./ClubCard.vue"), tag("ClubMenu", "./ClubMenu.vue"), tag("Tools", "./Tools.vue"), tag("Open", "./Open.svelte"), tag("Shut", "./Shut.svelte"), tag("Plain", "./Plain.jsx")),
          interactiveElements: [
            ...[on("ClubCard", ":update-club", "(club) => save(club)", 10), on("ClubCard", ":options.onClick", "() => save()", 11), on("ClubCard", "@refresh", "save()", 12), on("ClubCard", "@save-club.once", "save", 13), on("ClubCard", ":pick", "saveBench", 14), on("ClubCard", "@update:club", "save", 15)],
            ...[on("ClubMenu", ":save-club", "save", 20), on("Open", "onClose", "save", 21), on("Open", "onPick", "save", 21), on("Open", "onOpen", "run", 21), on("Shut", "onClose", "save", 22), on("Shut", "onPick", "save", 23)],
          ],
          functionProps: [
            ...[handed("ClubCard", "extra.run", "run", 16), handed("ClubMenu", "extra.run", "run", 17), handed("Plain", "order", "save", 24), handed("Plain", "onPick", "save", 24)],
            ...["sell", "buy", "tools.run", "tools.walk", "tools.jump", "tools.kick"].map((prop, at) => handed("Tools", prop, "save", at + 30)),
          ],
        },
      },
    ],
    ask: ask("prop-callback"),
  },
  {
    // Functions that a tag hands down by name: with the module of the component, with that of the function, and those of an object that a module holds.
    files: [
      { path: "src/Table.vue", facts: { declaredProps: ["actions", "confirm", "close"], interactiveElements: [button("actions.save", 2)] }, functions: [fn("<setup>", 1, 9, { calls: [call("confirm", 2), call("close", 3), call("actions.save", 4), call("actions.drop", 5), call("actions.sell", 6), call("actions.play", 7)] })] },
      {
        path: "src/page.vue",
        imports: [["./bench", "clear"]],
        functions: [fn("<setup>", 1, 5), fn("confirmSale", 7, 8)],
        facts: {
          ...uses(tag("Table", "./nowhere")),
          functionProps: [
            ...[handed("Table", "confirm", "confirmSale", 11, { importSource: "./Table.vue" }), handed("Table", "close", "clear", 12, { importSource: "./Table.vue", handlerImport: { source: "./bench", name: "clearBench" } }), handed("Table", "confirm", "confirmSale", 13), handed("Page", "confirm", "confirmSale", 14, { importSource: "" })],
            ...[handed("Table", "close", "other", 15, { importSource: "./Table.vue", handlerImport: { source: "./bench", name: "gone" } }), handed("Table", "close", "other", 15, { importSource: "./Table.vue", handlerImport: { source: "./gone", name: "clearBench" } })],
            ...["./maps", "./bench", "./gone"].map((source, at) => handed("Table", "actions", "ACTIONS", at + 16, { importSource: "./Table.vue", mapImport: { source, name: "ACTIONS" } })),
          ],
        },
      },
      { path: "src/maps.ts", facts: { exports: [reExport("*", "./empty"), reExport("*", "./actions"), reExport("ACTIONS", "./actions", "CLUB_ACTIONS")] } },
      { path: "src/empty.ts", functions: [fn("other", 1, 1)] },
      {
        path: "src/actions.ts",
        imports: [{ source: "./cars", specifiers: ["sellCar"], isType: true }, { source: "./cars", specifiers: ["sellCar"], isDefault: true }, { source: "./cars", specifiers: ["sellCar"], isNamespace: true }, { source: "./cars", specifiers: ["sellCar"], executes: true }, { source: "./cars", specifiers: ["sellCar", "play"], aliases: { sellCar: "sell" } }],
        functions: [
          fn("<setup>", 1, 1, {
            calls: [
              ...[["saveClub", "CLUB_ACTIONS.save"], ["saveClub", "CLUB_ACTIONS.save"], ["dropClub", "CLUB_ACTIONS.drop"], ["sellCar", "CLUB_ACTIONS.sell"], ["play", "CLUB_ACTIONS.play"], ["saveCar", "CAR_ACTIONS.save"], ["saveClub", "CLUB_ACTIONS[].save"], ["club.save", "CLUB_ACTIONS.save"]].map(([name, returnedAs], at) => call(name, at + 2, { passed: "property", returnedAs })),
              ...[call("runClub", 20, { passed: "property", returnedAs: "CLUB_ACTIONS.save", libraryOption: "onSave" }), call("runClub", 21, { passed: "argument", returnedAs: "CLUB_ACTIONS.save" }), call("runClub", 22, { passed: "property" }), call("saveClub", 23, { passed: "property", returnedAs: "ACTIONS.save" })],
            ],
          }),
          fn("<setup>", 2, 2, { calls: [call("saveClub", 2, { passed: "property", returnedAs: "CLUB_ACTIONS.other" })] }),
          ...[fn("saveClub", 30, 31), fn("dropClub", 32, 33), fn("saveCar", 34, 35), fn("runClub", 36, 37)],
        ],
      },
      { path: "src/cars.ts", functions: [fn("sell", 1, 2), fn("play", 3, 4), fn("sellCar", 5, 6)] },
      { path: "src/bench.ts", functions: [fn("clearBench", 1, 2), fn("clear", 3, 4)] },
    ],
    ask: ask("prop-callback"),
  },
  {
    // A prop that the component declares hides the import of its name, and is what its own users bind.
    files: [
      { path: "src/Row.vue", functions: [fn("<setup>", 1, 9, { calls: [call("props.onSell", 2), call("actions.save", 3), call("props.onSign", 4)] })], facts: { declaredProps: ["actions"] } },
      {
        path: "src/Table.vue",
        imports: [["./bench", "handleSell", "handleSign"]],
        functions: [fn("<setup>", 1, 15, { calls: [call("sign", 2, { via: "useLeague", target: "./hooks" })] })],
        facts: {
          ...uses(tag("Row", "./Row.vue")),
          declaredProps: ["handleSell"],
          interactiveElements: [on("Row", "onSell", "handleSell", 10), on("Row", "onSign", "sign", 11)],
          functionProps: [handed("Row", "actions", "ACTIONS", 12, { mapImport: { source: "./maps", name: "ACTIONS" } })],
          propBindings: [handedOn("Row", "sell", "onSell", 30)],
        },
      },
      { path: "src/page.vue", functions: [fn("sellCar", 3, 4)], facts: { ...uses(tag("Table", "./Table.vue")), functionProps: [handed("Table", "handleSell", "sellCar", 10)] } },
      { path: "src/bench.ts", functions: [fn("handleSell", 1, 2), fn("handleSign", 3, 4)] },
      { path: "src/maps.ts", facts: { exports: [reExport("*", "./bench"), reExport("CAR_ACTIONS", "./bench"), reExport("*", "./actions")] } },
      { path: "src/actions.ts", functions: [fn("<setup>", 1, 1, { calls: [call("saveClub", 1, { passed: "property", returnedAs: "ACTIONS.save" })] }), fn("saveClub", 5, 6)] },
      {
        path: "src/hooks.ts",
        functions: [fn("useLeague", 1, 2, { returnedFrom: ["useContext()"], calls: [call("useContext", 1, { args: ["LeagueContext"] })] }), fn("LeagueProvider", 10, 30), fn("sign", 11, 12), fn("sign", 13, 14)],
        facts: uses(tag("LeagueContext.Provider", null, 20)),
      },
    ],
    ask: ask("prop-callback"),
  },
  {
    // Tags of components that no file of the project declares.
    files: [{ path: "src/page.tsx", functions: [fn("Page", 1, 9), fn("saveClub", 10, 11)], facts: { ...uses(tag("Chart", "charts")), interactiveElements: [on("Chart", "onSave", "saveClub", 2)] } }],
    ask: ask("prop-callback"),
  },
];

const componentEmit = [
  {
    // A dialog that emits in every way, and a page that binds its events.
    files: [
      {
        path: "src/ClubDialog.vue",
        functions: [fn("submit", 1, 9), fn("", 10, 12), fn("reset", 13, 19), fn("inner", 14, 15)],
        facts: {
          events: [emits("save", 3, [3, 4, 14, 30]), emits("cancelSelection", 3), emits("early", 40), emits("noted", 40, [40]), emits("nameless", 11), emits("close", 13), emits("close", 14), emits("lost", 2)],
          interactiveElements: [button("$emit('delete', club.id)", 20), button("editing = false; $emit('Reset-All')", 21), button("$emit('reset-all')", 22), button(null, 23), button("club.emit('ghost')", 24), { ...button("read.emit", 25), event: "(click)" }, button("shut.emit", 26)],
        },
      },
      { path: "src/Declared.vue", functions: [fn("send", 1, 5)], facts: { declaredEmits: ["save", "never"], events: [emits("save", 2), emits("drop", 3)] } },
      { path: "src/main.js", facts: uses(tag("WideDialog", "./ClubDialog.vue", 1, { global: true })) },
      { path: "src/Closed.vue", functions: [fn("send", 1, 5)], facts: { declaredEmits: [], events: [emits("save", 2)] } },
      {
        path: "src/ClubPage.vue",
        functions: [fn("saveClub", 1, 2), fn("saveClub", 3, 4), fn("reload", 5, 6), fn("<club-dialog@save@12>", 12, 12), fn("<component@save@40>", 40, 40)],
        classes: [{ name: "ClubStore", methods: [fn("drop", 7, 8), fn("saveClub", 9, 9)] }],
        facts: {
          ...uses(tag("ClubDialog", "./ClubDialog.vue"), tag("Declared", "./Declared.vue"), tag("Closed", "./Closed.vue"), tag("Chart", "charts")),
          interactiveElements: [
            ...[on("ClubDialog", "@save", "saveClub", 10), on("ClubDialog", "@save.once", "saveClub(club)", 11), on("club-dialog", "@save", "page.set(1); reload()", 12), on("ClubDialog", "@save", "page.set(1); reload()", 13, { calls: ["reload", "store.drop", "gone"] })],
            ...[on("ClubDialog", "@cancel-selection", "reload", 14), on("ClubDialog", "@early", "reload", 15), on("ClubDialog", "@noted", "reload", 16), on("ClubDialog", "@nameless", "reload", 17), on("ClubDialog", "@close", "drop", 18), on("ClubDialog", "@lost", "gone", 19)],
            ...[on("ClubDialog", "@delete", "drop", 20), on("ClubDialog", "@resetAll", "drop", 21), on("ClubDialog", "@ghost", "drop", 22), on("ClubDialog", "@read", "drop", 23), on("ClubDialog", "@shut", "drop", 23), on("ClubDialog", "@click", "drop", 24), on("ClubDialog", "@save", "size + 1", 25), on("WideDialog", "@save", "drop", 26)],
            ...[on("Declared", "@save", "saveClub", 30), on("Declared", "@drop", "drop", 31), on("Declared", "@never", "drop", 32), on("Closed", "@save", "saveClub", 33), on("Chart", "@save", "saveClub", 34), on("Missing", "@save", "saveClub", 35)],
            ...[on(undefined, "@save", "drop", 36), on("ClubDialog", "@save", null, 36), on("ClubDialog", "@save", "", 36), on("ClubDialog", "onSave", "drop", 36), on("ClubDialog", "(save", "drop", 36), button("drop", 37, { event: "@save", component: "ClubDialog" })],
            ...[on("component", "@save", "page.set(2)", 40, { componentCandidates: ["ClubDialog", "Declared", "Missing"] }), on("ClubDialog", "@save", "drop", 41, { componentCandidates: [] })],
          ],
        },
      },
    ],
    ask: ask("component-emit"),
  },
  {
    // An event that each component passes on to its own users: as one and as several, in a circle, and too many components up.
    files: [
      { path: "src/Field.vue", functions: [fn("blur", 1, 3)], facts: { declaredEmits: ["pick"], events: [emits("pick", 2)] } },
      ...[1, 2, 3, 4, 5].map((level) => ({
        path: `src/Level${level}.vue`,
        functions: [fn(`pick${level}`, 20, 21)],
        facts: {
          ...uses(tag("Inner", level === 1 ? "./Field.vue" : `./Level${level - 1}.vue`), tag("Level4", "./Level4.vue")),
          interactiveElements: [
            ...[on("Inner", "@pick", ["$emit('pick', club)", "(club) => emit('pick', club)", "club => $emit('pick', club)", "$emit('pick'); $emit('Pick'); $emit('drop')", "$emit('pick')"][level - 1], 5), on("Inner", "@pick", `pick${level}`, 6)],
            ...(level === 2 ? [on("Level4", "@pick", "$emit('pick')", 7), on("Inner", "@pick", "$emit('pick'), store.emit('pick')", 8), on("Inner", "@pick", "$emit('nobody')", 9)] : []),
          ],
        },
      })),
      { path: "src/page.vue", functions: [fn("dropClub", 1, 2)], facts: { ...uses(tag("Level4", "./Level4.vue"), tag("Field", "./Field.vue")), interactiveElements: [on("Level4", "@drop", "dropClub", 3)] } },
    ],
    ask: ask("component-emit"),
  },
  {
    // Angular: the tag is a selector, the event an output, and the handler may be a method of a field.
    files: [
      {
        path: "src/dialog.component.ts",
        classes: [
          { name: "Dialog", decorators: ["Component({ selector: 'app-dialog', standalone: true })", "Injectable()"], methods: [fn("send", 1, 9)] },
          { name: "Other", decorators: ["Component({ template: '' })", "Component({ selector: 'app-twin' })", "NotComponent({ selector: 'app-page' })"], methods: [] },
        ],
        facts: { events: [emits("saved", 2), emits("closed", 3)] },
      },
      { path: "src/twin.component.ts", classes: [{ name: "Twin", decorators: ["Component({ selector: 'app-twin' })"], methods: [fn("send", 1, 9)] }], facts: { events: [emits("saved", 2)] } },
      {
        path: "src/page.component.ts",
        imports: [["./store", "ClubStore", "CarStore"], ["./stand", "StandStore"], ["./dialog.component", "Dialog"], { source: "src/page.component.ts", specifiers: ["OwnStore"], rewritten: true }],
        classes: [
          {
            name: "Page",
            decorators: ["Component({ selector: `app-page` })"],
            properties: [field("clubs", "ClubStore"), field("cars", null), field("list", "ClubStore[]"), field("local", "LocalStore"), field("gone", "GoneStore"), field("own", "OwnStore"), field("empty", ""), field("stand", "StandStore")],
            methods: [fn("reload", 10, 12), fn("constructor", 1, 2, { params: [{ name: "cars", type: "CarStore", defaultValue: null }, { name: "plain", type: null, defaultValue: null }, { name: "empty", type: "CarStore", defaultValue: null }] })],
          },
          { name: "LocalStore", properties: [field("clubs", "CarStore"), field("plain", "ClubStore")], methods: [fn("keep", 30, 31)] },
          { name: "OwnStore", methods: [fn("hold", 32, 33)] },
        ],
        facts: {
          interactiveElements: [
            ...["reload()", "this.clubs.save($event)", "clubs.save", "cars.save", "list.save", "local.keep", "gone.save", "own.hold", "empty.save", "plain.save", "plain.drop", "a.b.save", "nothing", "stand.reopen"].map((handler, at) => on("app-dialog", "(saved)", handler, at + 40)),
            ...[on("app-dialog", "(closed)", "done.emit($event)", 60), on("app-dialog", "(closed)", "this.done.emit", 61), on("app-twin", "(saved)", "reload", 62), on("Dialog", "(saved)", "reload", 63), on("app-dialog", "@saved", "reload", 64)],
          ],
        },
      },
      { path: "src/store.ts", classes: [{ name: "ClubStore", methods: [fn("save", 1, 2)] }, { name: "CarStore", methods: [fn("save", 3, 4)] }] },
      // Not a method: a function whose whole name is that of one. Nothing else holds the word after the dot.
      { path: "src/stand.ts", functions: [fn("StandStore.reopen", 5, 6)] },
      { path: "src/root.component.ts", classes: [{ name: "Root", methods: [fn("finish", 1, 2)] }], facts: { interactiveElements: [on("app-page", "(done)", "finish()", 3)] } },
      { path: "src/plain.ts" },
    ],
    ask: ask("component-emit"),
  },
  {
    // A list of buttons that emits by its data: the users state the events, on the tag or anywhere in the file.
    files: [
      { path: "src/Buttons.vue", functions: [fn("press", 1, 3)], facts: { dynamicEmits: [2, 3, 9], declaredEmits: ["delete", "sell", "keep"] } },
      { path: "src/Empty.vue", functions: [fn("press", 1, 3)], facts: { dynamicEmits: [] } },
      ...[
        { eventLiteralsByTag: { ClubButtons: ["delete"], "club-buttons": ["sell"] }, eventLiterals: ["keep"] },
        { eventLiteralsByTag: { Other: ["delete"] }, eventLiterals: ["Sell", "keep"] },
        { eventLiteralsByTag: { ClubButtons: [] }, eventLiterals: ["delete"] },
        {},
      ].map((stated, at) => ({
        path: `src/page${at}.vue`,
        functions: [fn("doDelete", 1, 2), fn("doSell", 3, 4), fn("doKeep", 5, 6)],
        facts: { ...uses(tag("ClubButtons", "./Buttons.vue"), tag("Empty", "./Empty.vue")), ...stated, interactiveElements: [on("ClubButtons", "@delete", "doDelete", 10), on("ClubButtons", "@sell", "doSell", 11), on("ClubButtons", "@keep", "doKeep", 12), on("ClubButtons", "@swap", "doKeep", 13), on("Empty", "@delete", "doDelete", 14)] },
      })),
    ],
    ask: ask("component-emit"),
  },
  {
    // Dialogs that code opens: their events, how they end, and those that a field of the class holds.
    files: [
      {
        path: "src/page.ts",
        imports: [["./dialog", "ClubDialog"], ["./edit", "EditDialog", "KitDialog"], ["./gone", "GoneDialog"], ["./dialog", "RenamedDialog"], ["", "NoDialog"]],
        functions: [fn("open", 60, 61)],
        classes: [
          {
            name: "Page",
            ...lines(1, 50),
            methods: [
              fn("edit", 5, 9),
              fn("ngOnInit", 10, 20, { calls: [call("ClubDialog", 11, { passed: "property", returnedAs: "this.dialog" }), call("ClubDialog", 12, { passed: "property", returnedAs: "this.dialog" }), call("EditDialog", 13, { passed: "property", returnedAs: "this.other" }), call("EditDialog", 13, { passed: "argument", returnedAs: "this.dialog" })] }),
            ],
          },
          { name: "Panel", ...lines(4, 9), methods: [fn("refresh", 6, 7, { calls: [call("KitDialog", 6, { passed: "property", returnedAs: "this.dialog" })] })] },
          { name: "SmallPage", extends: "Page<Club>", ...lines(51, 59), methods: [fn("ngOnInit", 52, 53, { calls: [call("EditDialog", 52, { passed: "property", returnedAs: "this.dialog" })] })] },
        ],
        facts: {
          componentSubscriptions: [
            ...[["ClubDialog", "confirmed", 11], ["ClubDialog", "confirmed", 12], ["KitDialog", "confirmed", 13], ["KitDialog", "deep", 14], ["KitDialog", "nowhere", 14], ["EditDialog", "tooDeep", 15], ["GoneDialog", "confirmed", 15], ["NoDialog", "confirmed", 15], ["Unknown", "confirmed", 15], ["ClubDialog", "nowhere", 15], ["ClubDialog", "confirmed", 70]],
            ...[["this.dialog", "confirmed", 12], ["this.dialog", "confirmed", 6], ["this.dialog", "confirmed", 60], ["this.other", "confirmed", 14]],
          ].map(([component, event, line]) => ({ component, event, line })).concat([
            ...[["ClubDialog", "close", 5], ["ClubDialog", "dismiss", 5], ["EditDialog", "close", 5], ["EditDialog", "dismiss", 5], ["KitDialog", "close", 8], ["RenamedDialog", "close", 8], ["ClubDialog", "close", 5]].map(([component, result, line]) => ({ component, event: "result", line, result })),
            ...[["ClubDialog", "close", 11], ["ClubDialog", "dismiss", 11], ["KitDialog", "dismiss", 11]].map(([component, result, line]) => ({ component, event: "result", line, result, takesResult: true })),
          ]),
        },
      },
      {
        path: "src/bigger.ts",
        imports: [["./page", "Page"], ["./dialog", "ClubDialog"]],
        classes: [{ name: "BigPage", extends: "Page", ...lines(1, 9), methods: [fn("ngOnInit", 2, 3, { calls: [call("ClubDialog", 2, { passed: "property", returnedAs: "this.dialog" })] })] }],
      },
      { path: "src/stranger.ts", classes: [{ name: "Stranger", extends: "Page", ...lines(1, 9), methods: [fn("ngOnInit", 2, 3, { calls: [call("ClubDialog", 2, { passed: "property", returnedAs: "this.dialog" })] })] }] },
      {
        path: "src/dialog.ts",
        classes: [
          {
            name: "ClubDialog",
            properties: [field("modal", "NgbActiveModal"), field("canvas", " NgbActiveOffcanvas<Club> "), field("plain", null), field("map", "Map<string, Club>")],
            methods: [
              ...[fn("confirm", 1, 3, { calls: [call("this.plain.close", 1), call("this.modal.close", 2, { argCount: 1 }), call("this.modal.close", 3, { argCount: 1 })] }), fn("cancel", 4, 5, { calls: [call("this.modal.close", 4, { argCount: 0 })] })],
              ...[fn("leave", 6, 7, { calls: [call("this.canvas.dismiss", 6, { argCount: 0 })] }), fn("shut", 8, 9, { calls: [call("this.canvas.close", 8)] })],
            ],
          },
        ],
        facts: { events: [emits("confirmed", 2, [2, 40]), emits("confirmed", 3)] },
      },
      { path: "src/edit.ts", imports: [["./base", "BaseDialog"]], classes: [{ name: "EditDialog", extends: "BaseDialog<Club>", properties: [field("ref", "MatDialogRef<EditDialog>")], methods: [fn("keep", 1, 2, { calls: [call("this.ref.dismiss", 1)] })] }, { name: "KitDialog", extends: "BaseDialog", methods: [] }] },
      { path: "src/base.ts", imports: [["./root", "RootDialog"]], classes: [{ name: "RootOptions", extends: "RootDialog", methods: [] }, { name: "BaseDialog", extends: "RootDialog", methods: [] }], facts: { events: [emits("confirmed", 5)] } },
      { path: "src/root.ts", imports: [["./deeper", "DeepDialog"]], classes: [{ name: "RootDialog", extends: "DeepDialog", properties: [field("ref", "MatDialogRef")], methods: [fn("finish", 1, 2, { calls: [call("this.ref.close", 1)] })] }], facts: { events: [emits("deep", 2)] } },
      { path: "src/deeper.ts", classes: [{ name: "DeepDialog", methods: [] }], facts: { events: [emits("tooDeep", 2)] } },
    ],
    ask: ask("component-emit"),
  },
  {
    // Composables that emit for the component that calls them.
    files: [
      {
        path: "src/ClubDialog.vue",
        functions: [
          fn("<setup>", 1, 40, {
            calls: [
              ...[call("useDialog", 5, { kind: "cross-file", target: "./useDialog", args: ["=>load", "=>emit"] }), call("kit.useKit", 12, { kind: "cross-file", target: "./useDialog", args: ["=>context.emit"] }), call("useDialog", 12, { kind: "cross-file", target: "./useDialog", args: ["=>emit"] })],
              ...[call("useTwice", 22, { kind: "cross-file", target: "./useDialog", args: ["=>emit"] }), call("usePackage", 25, { kind: "cross-file", target: "dialogs", args: ["=>emit"] }), call("useShort", 28, { kind: "cross-file", target: "./useDialog", args: ["club", "=>$emit"] }), call("useInner", 31, { kind: "internal", target: "./useDialog", args: ["=>emit"] })],
              ...[call("dialog.confirm", 33), call("dialog.confirm", 34), call("dialog.confirm", 34), call("dialog.hidden", 34), call("dialog.club.confirm", 34), call("typed.confirm", 35), call("other.confirm", 35), call("kit.confirm", 36), call("dialog", 36), call("late.confirm", 36)],
            ],
            localTypes: [{ name: "dialog", type: "", from: "useDialog('match')" }, { name: "typed", type: "Dialog", from: "useDialog()" }, { name: "other", type: "", from: "useOther()" }, { name: "nothing", type: "" }, { name: "kit", type: "", from: "useKit" }],
          }),
          fn("later", 41, 45, { calls: [call("late.confirm", 42)], localTypes: [{ name: "late", type: "", from: "useDialog" }] }),
        ],
        facts: { events: [emits("save", 6, [6, 60]), emits("near", 12), emits("twice", 23), emits("package", 26), emits("short", 29), emits("inner", 31), emits("unbound", 6), emits("drop", 14)] },
      },
      {
        path: "src/useDialog.ts",
        functions: [
          fn("useDialog", 1, 20, { params: ["load", "onSave"], calls: [call("onSave", 19)] }),
          ...[fn("useDialog.confirm", 2, 4, { calls: [call("onSave", 3)] }), fn("close", 5, 6, { calls: [call("onSave", 5, { kind: "cross-file" })] }), fn("<setup>", 7, 8, { calls: [call("onSave", 7)] }), fn("hidden", 9, 10, { calls: [call("load", 9)] })],
          fn("useKit", 30, 40, { params: ["send"] }), fn("confirm", 31, 32, { calls: [call("send", 31)] }), fn("far", 41, 42, { calls: [call("send", 41), call("onSave", 41)] }),
          ...[fn("useTwice", 50, 51, { params: ["send"] }), fn("useTwice", 52, 53, { params: ["send"] }), fn("useShort", 54, 55, { params: ["club"] }), fn("useInner", 56, 57, { params: ["send"], calls: [call("send", 56)] })],
        ],
      },
      { path: "src/page.vue", functions: [fn("saveClub", 1, 2), fn("dropClub", 3, 4)], facts: { ...uses(tag("ClubDialog", "./ClubDialog.vue")), interactiveElements: ["save", "near", "twice", "package", "short", "inner", "drop"].flatMap((event, at) => [on("ClubDialog", `@${event}`, "saveClub", at + 10), on("ClubDialog", `@${event}`, "dropClub", at + 10)]) } },
    ],
    ask: ask("component-emit"),
  },
];

const spread = { props: ["club", "...spread"] };
const renders = [
  {
    // Users of components: only those whose tags anybody binds something on are told, and a tag that hands on everything apart.
    files: [
      ...["event", "listener", "callback", "prop", "function"].map((name) => ({ path: `src/bound/club-${name}.vue`, functions: [fn("other", 1, 2), fn("Shown", 3, 4), fn("Club-Listener", 5, 6)] })),
      { path: "src/Free.vue", functions: [fn("open", 1, 2)] },
      { path: "src/Empty.vue" },
      { path: "src/First.vue", functions: [fn("open", 1, 2)] },
      { path: "src/Second.vue", functions: [fn("open", 1, 2)] },
      { path: "src/Wide.vue", functions: [fn("open", 1, 2)] },
      { path: "src/NoEnding.", functions: [fn("open", 1, 2), fn("NoEnding.", 3, 4)] },
      { path: "src/kit/index.ts", classes: [{ name: "Kit", methods: [fn("show", 1, 2)] }] },
      { path: "src/main.js", facts: uses(tag("WideDialog", "./Wide.vue", 1, { global: true })) },
      {
        path: "src/binder.vue",
        functions: [fn("save", 1, 2)],
        facts: {
          ...uses(tag("ClubEvent", "./bound/club-event.vue", 3), tag("ClubListener", "./bound/club-listener.vue", 4), tag("ClubCallback", "./bound/club-callback.vue", 5), tag("ClubProp", "./bound/club-prop.vue", 6), tag("Free", "./Free.vue", 7), tag("Chart", "charts", 8), tag("First", "./First.vue", 9), tag("Second", "./Second.vue", 10), tag("Empty", "./Empty.vue"), tag("NoEnding", "src/NoEnding.", 11), tag("Kit", "./kit/index", 12)),
          interactiveElements: [
            ...[on("ClubEvent", "@update:club", "save", 20), on("ClubListener", "@save.once", "save", 20), on("ClubCallback", "onSave", "save", 20), on("ClubProp", ":save", "save", 20), on("Free", "click", "save", 20), on("Free", "@save", null, 20), on("Free", "@save", "", 20), button("save", 20, { component: "Free", event: "@save" })],
            ...[on("component", "@save", "save", 21, { componentCandidates: ["First", "Second", "Nothing"] }), on("Free", "@save", "save", 22, { componentCandidates: [] }), on(undefined, "@save", "save", 23), on("Chart", "@save", "save", 24), on("Empty", "@save", "save", 25), on("wide-dialog", "@save", "save", 26), on("NoEnding", "@save", "save", 27), on("Kit", "@save", "save", 28)],
          ],
        },
      },
      { path: "src/hander.vue", functions: [fn("save", 1, 2)], facts: { ...uses(tag("ClubFunction", "./bound/club-function.vue", 3), tag("ClubFunction", "./bound/club-function.vue", 4)), functionProps: [handed("ClubFunction", "club", "save", 5)] } },
      {
        path: "src/page.vue",
        facts: uses(
          ...[tag("Shown", "./bound/club-event.vue", 3), tag("ClubListener", "./bound/club-listener.vue", 4, spread), tag("Dialog", "./bound/club-callback.vue", 5), tag("Free", "./Free.vue", 6), tag("Chart", "charts", 7), tag("First", "./First.vue", 8, spread), tag("WideDialog", null, 9), tag("Wide", "./Wide.vue", 10, { global: true }), tag("Second", null, 11)],
        ),
      },
      { path: "src/Second.vue2", facts: uses(tag("Second", "./Second.vue", 1)) },
      { path: "src/bound/club-prop.ts", facts: uses(tag("ClubProp", "./club-prop.vue", 2)) },
      { path: "src/Self.vue", functions: [fn("open", 1, 2)], facts: { ...uses(tag("Self", "./Self.vue", 3)), interactiveElements: [on("Self", "@save", "open", 4)] } },
    ],
    ask: ask("renders", "renders-open"),
  },
  {
    // A component is asked for by the name of its file. Below a folder with a line break in its name that is the path from there on, which names nothing.
    files: [
      ...["old\nstand/Kit", "src/old\rstand/deep/Kit", "src/old\u2028stand/Kit", "src/old\u2029stand/Kit", "src/stand/Old\nKit"].map((stem) => ({ path: `${stem}.vue`, functions: [fn("open", 1, 2), fn("Kit", 3, 4), fn("Old\nKit", 5, 6)] })),
      {
        path: "page.vue",
        functions: [fn("save", 1, 2)],
        facts: {
          ...uses(...["./old\nstand/Kit", "./src/old\rstand/deep/Kit", "./src/old\u2028stand/Kit", "./src/old\u2029stand/Kit", "./src/stand/Old\nKit"].map((stem, at) => tag(`Shown${at}`, `${stem}.vue`, at + 3))),
          interactiveElements: [0, 1, 2, 3, 4].map((at) => on(`Shown${at}`, "@save", "save", at + 20)),
        },
      },
    ],
    ask: ask("renders"),
  },
];

const offers = (slot, prop, handler, line) => ({ slot, prop, handler, line });
/** A variable that the content of a slot takes: `<ClubList #default="{ save }">`. */
const taken = (name, component, slot, prop) => ({ name, slot: { component, name: slot, prop } });
const slotScope = [
  {
    // A list that offers functions in its slots, and the pages that take one, all of them or what nobody offers.
    files: [
      {
        path: "src/ClubList.vue",
        functions: [fn("saveAll", 1, 2), fn("saveAll", 3, 4), fn("saveRow", 5, 6), fn("openFirst", 7, 8), fn("openSecond", 9, 10)],
        classes: [{ name: "ListStore", methods: [fn("drop", 20, 21)] }],
        facts: {
          slotFunctions: [
            ...[offers("default", "save", "saveAll", 30), offers("default", "save", "saveAll", 31), offers("default", "remove", "drop", 30), offers("row", "save", "saveRow", 32), offers("default", "load", "missing", 30)],
            ...[offers("default", "open", "openFirst", 33), offers("default", "open", "openSecond", 34), offers("default", "id", "All", 35)],
          ],
        },
      },
      { path: "src/ClubGrid.vue", functions: [fn("saveAll", 1, 2)] },
      { path: "src/WideList.vue", functions: [fn("saveWide", 1, 2)], facts: { slotFunctions: [offers("default", "save", "saveWide", 9)] } },
      { path: "src/main.js", facts: uses(tag("WideList", "./WideList.vue", 1, { global: true })) },
      {
        path: "src/page.vue",
        functions: [fn("saveAll", 1, 2)],
        facts: {
          ...uses(tag("ClubList", "./ClubList.vue"), tag("ClubGrid", "./ClubGrid.vue"), tag("Chart", "charts")),
          interactiveElements: [
            ...[button("save(club)", 10, { scope: [{ name: "club" }, taken("save", "club-list", "default", "save"), taken("drop", "ClubList", "default", "remove")] }), button(null, 11, { scope: [taken("save", "ClubList", "row", "save")] })],
            ...[button("load()", 12, { scope: [taken("load", "ClubList", "default", "load"), taken("open", "ClubList", "default", "open"), taken("save", "ClubList", "footer", "save"), taken("id", "ClubList", "default", "id"), taken("none", "ClubList", "default", "none")] })],
            ...[button("save()", 13, { scope: [taken("save", "ClubGrid", "default", "save"), taken("save", "Chart", "default", "save"), taken("save", "Missing", "default", "save"), taken("save", "wide-list", "default", "save")] })],
            ...[button("club.remove(club.id); club?.save(club); my.club.open(); myclub.save(); club.save()", 14, { scope: [taken("club", "ClubList", "default", "*")] }), button("$club.save(xclub.remove)", 15, { scope: [taken("$club", "ClubList", "default", "*")] })],
            ...[button(null, 16, { scope: [taken("club", "ClubList", "default", "*")] }), button("save()", 17, { scope: [{ name: "save" }] }), button("save()", 18)],
          ],
        },
      },
      { path: "src/other.vue", facts: { ...uses(tag("ClubList", "./ClubList.vue")), interactiveElements: [button("save()", 1, { scope: [{ name: "save" }] })] } },
    ],
    ask: ask("slot-scope"),
  },
  // Nobody offers anything.
  { files: [{ path: "src/page.vue", functions: [fn("save", 1, 2)], facts: { interactiveElements: [button("save()", 3, { scope: [taken("save", "Page", "default", "save")] })] } }], ask: ask("slot-scope", "provide-inject") },
];

const loopItemCallback = [
  {
    // The items of a menu with their functions, and markup that calls those of the item.
    files: [
      {
        path: "src/menu.vue",
        functions: [fn("sell", 1, 2), fn("sell", 3, 4), fn("resell", 5, 6), fn("<items[].run@12>", 12, 12), fn("<items[].run@14>", 14, 14), fn("<items[].runAll@15>", 15, 15), fn("toString", 16, 16), fn("wash", 17, 18)],
        classes: [{ name: "Garage", methods: [fn("repair", 20, 21), fn("wash", 22, 23)] }],
        facts: {
          interactiveElements: [
            ...[button("item.action()", 30, { scope: [{ name: "item", callbacks: { action: ["sell", "repair", "sell", "missing", "wash"], run: ["<items[].run@"] } }] })],
            ...[button("item?.run(item.action, item.label, item.toString()); item.action()", 31, { scope: [{ name: "row" }, { name: "item", callbacks: { action: ["sell"], run: ["<items[].run@", "<items[].load@"] } }] })],
            ...[button("my.item.action(); myitem.action()", 32, { scope: [{ name: "item", callbacks: { action: ["sell"] } }] }), button("$item.action()", 33, { scope: [{ name: "$item", callbacks: { action: ["sell"] } }, { name: "item", callbacks: { action: ["repair"] } }] })],
            ...[button(null, 34, { scope: [{ name: "item", callbacks: { action: ["sell"] } }] }), button("", 34, { scope: [{ name: "item", callbacks: { action: ["sell"] } }] }), button("item.action()", 35, { scope: [{ name: "item" }] }), button("item.action()", 36)],
            ...[button("item.action()", 30, { event: "onFocus", scope: [{ name: "item", callbacks: { action: ["sell", "resell"] } }] })],
          ],
        },
      },
      { path: "src/plain.vue", functions: [fn("sell", 1, 2)] },
      { path: "src/other.vue", functions: [fn("sell", 1, 2)], facts: { interactiveElements: [button("item.action()", 30, { scope: [{ name: "item", callbacks: { action: ["sell", "repair"] } }] })] } },
    ],
    ask: ask("loop-item-callback"),
  },
];

const provides = (key, name, line, more) => ({ kind: "provide", key, name, line, ...more });
const injects = (key, name = key, line = 1) => ({ kind: "inject", key, name, line });
const values = (...contextValues) => ({ contextValues });
/** A call that hands a function back: `return { transfer: doTransfer }`. */
const handsBack = (name, returnedAs, line) => call(name, line, { passed: "return", returnedAs });
/** A page that provides a function of its own, with what it renders. */
const above = (name, below, ...keys) => ({ path: `src/${name}.vue`, functions: [fn(`by${name}`, 1, 2)], facts: { ...values(...keys.map((key) => provides(key, `by${name}`, 3))), ...uses(...below.map((child) => tag(child, `./${child}.vue`))) } });
const provideInject = [
  {
    // One provider of each key: whoever takes it gets that function, from wherever it is rendered.
    files: [
      {
        path: "src/page.vue",
        functions: [fn("onTransfer", 1, 2), fn("onTransfer", 3, 4), fn("useBench", 10, 20, { calls: [handsBack("doBench", "bench", 19), handsBack("doBench", "seat", 19)] }), fn("doBench", 5, 6), fn("doBench", 12, 13), fn("doBench", 30, 31)],
        classes: [{ name: "PageStore", methods: [fn("reset", 40, 41)] }],
        imports: [["./squad", "useSquad", "useStand"], ["squads", "usePackage"], ["./squad", "useNothing"]],
        facts: values(
          ...[provides("transfer", "onTransfer", 50), provides("reset", "reset", 51), provides("bench", "bench", 52, { from: "useBench", member: "bench" }), provides("missing", "missing", 53), provides("half", "half", 54, { from: "useBench" })],
          ...["swap", "after", "tail", "dotted", "argument", "gone", "unknown"].map((name) => provides(name, name, 60, { from: "useSquad", member: name })),
          ...[provides("package", "package", 61, { from: "usePackage", member: "swap" }), provides("nothing", "nothing", 62, { from: "useNothing", member: "swap" }), provides("unimported", "unimported", 63, { from: "useOther", member: "swap" }), provides("stand", "stand", 64, { from: "useStand", member: "stand" })],
          ...[{ kind: "provide-typed", key: "typed", name: "onTransfer", line: 65 }, injects("transfer")],
        ),
      },
      {
        path: "src/squad.ts",
        functions: [
          fn("useSquad", 10, 30, { calls: [handsBack("doSwap", "swap", 29), handsBack("doAfter", "after", 29), handsBack("doTail", "tail", 29), handsBack("squad.dotted", "dotted", 29), call("doArgument", 29, { passed: "argument", returnedAs: "argument" }), handsBack("doGone", "gone", 29), handsBack("doOther", "other", 29)] }),
          ...[fn("doSwap", 1, 2), fn("doSwap", 10, 11), fn("doSwap", 12, 13), fn("doSwap", 14, 15), fn("doAfter", 3, 4), fn("doAfter", 25, 31), fn("doTail", 20, 30), fn("dotted", 5, 6), fn("doArgument", 7, 8)],
          fn("useStand", 40, 50, { calls: [handsBack("stand", "stand", 49)] }),
        ],
        classes: [{ name: "Squad", methods: [fn("stand", 60, 61)] }],
      },
      {
        path: "src/deep.vue",
        functions: [
          fn("send", 1, 9, { calls: [call("transfer", 2, { boundLocally: true }), call("transfer", 3), call("transfer", 4), call("this.transfer", 5)] }),
          fn("local", 11, 19, { calls: [call("transfer", 12, { boundLocally: true })] }),
          fn("all", 21, 29, { calls: ["back", "bench", "missing", "half", "swap", "after", "tail", "dotted", "argument", "gone", "unknown", "package", "nothing", "unimported", "stand", "typed", "nobody"].map((name) => call(name, 22)) }),
        ],
        classes: [{ name: "DeepStore", methods: [fn("send", 31, 39, { calls: [call("transfer", 32)] })] }],
        facts: {
          ...values(injects("transfer"), injects("reset", "back"), ...["bench", "missing", "half", "swap", "after", "tail", "dotted", "argument", "gone", "unknown", "package", "nothing", "unimported", "stand", "typed", "nobody"].map((key) => injects(key)), { kind: "inject-typed", key: "transfer", name: "all", line: 1 }),
          interactiveElements: [button("transfer()", 60)],
        },
      },
      { path: "src/markup.vue", facts: { ...values(injects("transfer", "move"), injects("reset")), interactiveElements: [button(null, 1), button("remove()", 2), button("() => move()", 3), button("move(player)", 4), button("move", 5)] } },
      { path: "tools/page.vue", functions: [fn("onTools", 1, 2)], project: "tools", facts: values(provides("transfer", "onTools", 3)) },
      { path: "tools/deep.vue", functions: [fn("send", 1, 2, { calls: [call("transfer", 2), call("reset", 2)] })], project: "tools", facts: values(injects("transfer"), injects("reset")) },
    ],
    ask: ask("provide-inject"),
  },
  {
    // Several providers: the nearest of those whose markup leads to the component.
    files: [
      ...[above("Top", ["Middle", "Top"], "save"), above("Middle", ["Row", "Row", "Chart"], "save", "open"), above("Side", ["Row"], "save"), above("Alone", [], "save", "open", "far", "lone"), above("Else", [], "lone")],
      ...["A", "B", "C", "D", "E"].map((name) => above(`Many${name}`, ["Cell"], "pick")),
      ...[above("Far1", ["Far2"], "far"), above("Far2", ["Far3"], "deep"), above("Far3", ["Far4"]), above("Far4", ["Far5", "Far3"]), above("Far5", ["Far6"]), above("Far6", ["Far7"]), above("Far7", ["Cell"]), above("Other", [], "deep")],
      { path: "src/Row.vue", functions: [fn("send", 1, 2, { calls: [call("save", 1), call("open", 2), call("lone", 2)] })], facts: { ...values(injects("save"), provides("save", "send", 1), injects("open"), injects("lone")) } },
      { path: "src/Cell.vue", functions: [fn("send", 1, 2, { calls: [call("pick", 1), call("far", 2), call("deep", 2)] })], facts: values(injects("pick"), injects("far"), injects("deep")) },
      { path: "src/Far7Row.vue", functions: [fn("send", 1, 2, { calls: [call("far", 1), call("wide", 2)] })], facts: values(injects("far"), injects("wide")) },
      { path: "src/Wide.vue", functions: [fn("wide", 1, 2)], facts: { ...values(provides("wide", "wide", 3)), ...uses(tag("WideRow", null)) } },
      { path: "src/Wider.vue", functions: [fn("wide", 1, 2)], facts: values(provides("wide", "wide", 3)) },
      { path: "src/main.js", facts: uses(tag("WideRow", "./Far7Row.vue", 1, { global: true })) },
      { path: "src/Second.vue", facts: uses(tag("Far7Row", "./Far7Row.vue"), tag("Chart", "charts"), tag("Missing", null)) },
    ],
    ask: ask("provide-inject"),
  },
  // Nobody provides anything.
  { files: [{ path: "src/deep.vue", functions: [fn("send", 1, 2, { calls: [call("transfer", 1)] })], facts: values(injects("transfer")) }], ask: ask("provide-inject") },
];

export const worlds = [...propCallback, ...componentEmit, ...renders, ...slotScope, ...loopItemCallback, ...provideInject];
