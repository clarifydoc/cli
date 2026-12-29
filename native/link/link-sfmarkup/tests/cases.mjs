/** Questions about the links of Aura components and Visualforce pages, over invented ones. */

const at = (name, line, more) => ({ name, line, endLine: line + 1, ...more });
const calling = (name, line, ...calls) => ({ name, line, endLine: line + 20, calls: calls.map(([callName, target], place) => ({ name: callName, line: line + place + 1, target })) });
const cls = (name, line, methods) => ({ name, line, endLine: line + 30, methods });
/** An element of the markup: its line, the function it names, and what it is bound to. */
const element = (line, handler, more) => ({ element: "button", event: "onclick", handler, line, ...more });
const marks = (...markers) => ({ name: "<setup>", line: 1, endLine: 1, markers });
const screen = (path, formType) => ({ name: "Club", formType, caption: null, dimensions: null, components: [], filePath: path, routePath: null, navigatesTo: [] });
const markup = (path, formType, elements, { setup, shown = [], ...more } = {}) => ({
  path, language: "sfmarkup", functions: setup ? [setup] : [], ...more,
  facts: { ...(formType ? { screens: [screen(path, formType)] } : {}), interactiveElements: elements, subComponents: shown.map((name) => ({ name, importSource: null, props: [], line: 2 })) },
});
const aura = (name, elements, more) => markup(`aura/${name}/${name}.cmp`, "aura:component", elements, more);
const script = (name, kind, ...functions) => ({ path: `aura/${name}/${name}${kind}.js`, functions: functions.map((held) => ({ ...held, name: `${name}${kind}.${held.name}` })) });
const apex = (path, ...classes) => ({ path, language: "apex", classes });
const open = (name, line) => at(name, line, { decorators: ["AuraEnabled(cacheable=true)"] });
const ASK = [["dispatch", ["sf-markup.sfmarkup"]]];

/** The controller, the helper and the renderer of a component, and the class behind it. */
const components = {
  files: [
    aura("clubList", [element(3, "save"), element(4, "save"), element(4, "save"), element(5, "Save"), element(6, null), element(7, ""), element(8, "help"), element(9, "free"), element(10, "twice")], { setup: marks("Extension(Other)", "Controller( ClubController )", "Controller(Other)") }),
    script("clubList", "Controller", calling("save", 10, ["helper.save"], ["helper.missing"], ["this.save"], ["helper.kit.save"], ["myhelper.save"], ["helper.save", "aura-action:promote"], ["component.get", "aura-action:PROMOTE"], ["component.get", "aura-action:hidden"], ["component.get", "aura-action:none"], ["component.get", "aura-action:nearly"], ["component.get", "aura-actions:promote"], ["component.get", null], ["component.get", "aura-action:twice"]), at("twice", 40), at("twice", 44)),
    script("clubList", "Helper", calling("save", 10, ["this.help"], ["helper.help"], ["component.get", "aura-action:promote"], ["this.save"], ["this.none"]), at("help", 40)),
    script("clubList", "Renderer", calling("render", 10, ["helper.help"], ["this.help"])),
    { path: "aura/clubList/free.js", functions: [at("clubListController.free", 3), at("save", 6)] },
    apex("classes/ClubController.cls", { ...cls("CLUBcontroller", 3, [open("promote", 5), at("hidden", 9), at("nearly", 12, { decorators: ["auraEnabledToo", "TestVisible"] }), at("twice", 15), open("TWICE", 18)]) }),
    apex("classes/Other.cls", cls("Other", 3, [open("promote", 5)])),
    // Neither has all that is asked for: a class, a class that one file alone declares, a helper, a script, a name.
    aura("noClass", [element(3, "save")]), script("noClass", "Controller", calling("save", 3, ["component.get", "aura-action:promote"], ["helper.save"])),
    aura("twoClasses", [], { setup: marks("Controller(Twin)") }), script("twoClasses", "Controller", calling("save", 3, ["component.get", "aura-action:promote"])),
    apex("a/Twin.cls", cls("Twin", 3, [open("promote", 5)])), apex("b/Twin.cls", cls("twin", 3, [open("promote", 5)])),
    aura("alone", [element(3, "save")], { setup: marks("Controller(ClubController)") }),
    markup("app/Garage.app", "aura:application", [element(3, "open")]), { path: "app/GarageController.js", functions: [at("GarageController.open", 3)] },
    markup("Root.cmp", "aura:component", [element(3, "open")]), { path: "RootController.js", functions: [at("RootController.open", 3)] },
    // A folder with a line break in its name holds no component; the name of a component may have one.
    ...["old\nclubs/Garage", "app/New\nGarage"].flatMap((stem) => [markup(`${stem}.cmp`, "aura:component", [element(3, "open")]), { path: `${stem}Controller.js`, functions: [at(`${stem.split("/")[1]}Controller.open`, 3)] }]),
    markup("app/Kit.evt", "aura:event", [element(3, "open")]), { path: "app/KitController.js", functions: [at("KitController.open", 3)] },
    markup("app/.cmp", "aura:component", [element(3, "open")]), { path: "app/Controller.js", functions: [at("Controller.open", 3)] },
  ],
  ask: ASK,
};

/** The members of a Visualforce page: those of its extensions first. */
const reads = (...names) => ({ calls: names.map((name, place) => ({ name, line: place + 20, target: "vf-binding:" })) });
const pages = {
  files: [
    markup("pages/Clubs.page", "apex:page", [element(3, "save"), element(4, "SAVE"), element(5, "drop"), element(6, "missing"), element(7, null), element(8, "getClubs"), element(8, "getClubs"), element(9, "")],
      { setup: { ...marks("Controller(ClubController)", "Extension(ClubTable)", "Extension(Twin)", "Extension()", "Extension(Gone)", "Extension(a(b))", "Extensions(Late)", "My Extension(Late)", "Extension(Late) "), calls: [...reads("clubs", "Cars", "title", "none", "clubs").calls, { name: "clubs", line: 40 }, { name: "clubs", line: 41, target: "club" }] } }),
    apex("classes/ClubController.cls", cls("ClubController", 3, [at("save", 5), at("drop", 7), at("getClubs", 9), at("Title", 11), at("cars", 13)])),
    apex("classes/ClubTable.cls", cls("ClubTable", 3, [at("Save", 5), at("save", 7), at("getTitle", 9), at("getcars", 11)]), cls("Late", 60, [at("missing", 62), at("none", 64)])),
    apex("a/Twin.cls", cls("Twin", 3, [at("missing", 5)])), apex("b/Twin.cls", cls("Twin", 3, [at("missing", 5)])),
    markup("pages/Only.page", "apex:page", [element(3, "getTitle")], { setup: marks("Extension(ClubTable)") }), markup("pages/Bare.page", undefined, [element(3, "save")], { setup: marks("Controller(clubcontroller)") }),
    markup("pages/None.page", "apex:page", [element(3, "save")]), markup("pages/Unknown.page", "apex:page", [element(3, "save")], { setup: marks("Controller(Gone)") }), markup("pages/Component.page", "my:aura:page", [element(3, "drop")], { setup: marks("Controller(ClubController)") }),
  ],
  ask: ASK,
};

/** Events that a component fires, and who binds something to them. */
const on = (line, handler, event, component) => element(line, handler, { event, ...(component === undefined ? {} : { component }) });
const events = {
  files: [
    aura("clubTile", [on(3, "own", "clubSelected", "aura:handler"), on(4, "own", "app:c:refreshed", "aura:handler")]),
    script("clubTile", "Controller", at("own", 40), calling("pick", 3, ["component.getEvent", "aura-event:clubSelected"], ["component.getEvent", "aura-event:"], ["$A.get", "aura-app-event:c:Refreshed"], ["$A.get", "aura-app-event:"], ["component.getEvent", "aura-event:other"], ["component.getEvent"])),
    script("clubTile", "Helper", calling("fire", 3, ["component.getEvent", "aura-event:CLUBSELECTED"])), script("clubTile", "Renderer", calling("render", 3, ["component.getEvent", "aura-event:clubSelected"])),
    // One binds it on the tag, twice on one line; one in a handler of its own, since it shows the tile in one of two ways; the last shows none.
    aura("onTag", [on(3, "picked", "clubselected", "c:clubTile"), on(3, "picked", "clubSelected", "CLUBTILE"), on(4, "picked", "onclick", "c:clubTile"), on(5, "missing", "clubSelected", "c:clubTile"), on(6, null, "clubSelected", "c:clubTile"), on(7, "other", "clubSelected", "c:clubRow"), on(8, "other", "clubSelected")]), script("onTag", "Controller", at("picked", 3), at("other", 6)),
    aura("byHandler", [on(3, "picked", "clubSelected", "aura:handler"), on(4, "other", "clubSelected", "Aura:handler"), on(5, "other", "clubSelected", "aura:handlers"), on(6, "refresh", "app:c:refreshed", "aura:handler"), on(7, "refresh", "app:refreshed", "aura:handler")], { shown: ["ClubTile"] }), script("byHandler", "Controller", at("picked", 3), at("other", 6), at("refresh", 9)),
    aura("byElement", [on(3, "picked", "clubSelected", "aura:handler"), on(4, null, "onclick", "c:clubTile")]), script("byElement", "Controller", at("picked", 3)),
    aura("shownElsewhere", [on(3, "picked", "clubSelected", "aura:handler")], { shown: ["clubRow", "clubTiles"] }), script("shownElsewhere", "Controller", at("picked", 3)),
    aura("scriptless", [on(3, "picked", "clubSelected", "c:clubTile")]),
  ],
  ask: ASK,
};

export const worlds = [components, pages, events, { files: [apex("A.cls", cls("A", 3, [open("save", 5)])), { path: "a.js", functions: [at("save", 3)] }], ask: ASK }];
