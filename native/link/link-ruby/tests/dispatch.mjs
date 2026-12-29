/** Worlds for the dispatch resolvers of Ruby. */

const method = (name, line, calls = [], rest = {}) => ({ name, line, endLine: line + 3, calls, ...rest });
const klass = (name, line, methods = [], rest = {}) => ({ name, extends: null, implements: [], line, endLine: line + 40, methods, ...rest });
const render = (key, line = 2) => ({ name: "json.partial!", key: `rails-view:${key}`, line });
const view = (path, ...calls) => ({ path, functions: [method("<setup>", 1, calls)] });

/** Views by the name of the action and by what a `render` names; controllers in modules by lines and by name. */
const views = [
  view("app/views/api/v1/clubs/index.json.jbuilder", render("partial:club", 3), render("partial:shared/player", 4), render("partial:missing"), render("template:index"), render("partial:club", 9), { name: "json.club", key: "other:club", line: 5 }, "json.name"),
  view("app/views/api/v1/clubs/_club.json.jbuilder"), view("engine/app/views/api/v1/clubs/_club.jbuilder"), view("app/views/shared/_player.jbuilder", render("partial:player")), view("app/views/shared/player.jbuilder"), view("app/views/top.jbuilder", render("partial:row")), view("app/views/_row.jbuilder"),
  view("app/views/clubs/show.jbuilder"), view("app/views/clubs/edit.jbuilder"), view("app/views/match_days/index.jbuilder"), view("app/views//odd.jbuilder"), { path: "app/views/clubs/empty.jbuilder", functions: [method("draw", 1)], classes: [klass("ClubsController", 2, [method("show", 3)])] }, { path: "app/views/clubs/plain.erb.rb", functions: [method("<setup>", 1)] },
  {
    path: "app/controllers/api/v1/clubs_controller.rb",
    classes: [
      klass("V1", 2, [], { endLine: 90 }), klass("Api", 1, [], { endLine: 91 }), klass("ClubsController", 3, [method("index", 4), method("show", 8, [render("template:clubs/show", 9), render("template:clubs/show", 10), render("partial:club", 11)]), method("edit", 14, [render("template:index", 15), "render"])], { endLine: 80 }),
      klass("Helper", 20, [method("index", 21)]), klass("BaseController", 1, [method("index", 2)], { endLine: 95 }), klass("Ended", 1, [], { endLine: 50 }),
    ],
  },
  { path: "app/controllers/clubs_controller.rb", classes: [klass("ClubsController", 1, [method("show", 2), method("edit", 6), method("empty", 10), method("plain", 14), method("odd", 18, [render("template:/odd", 19), render("template:", 20)])]), klass("MatchDaysController", 50, [method("index", 51)]), klass("Clubs", 100, [method("show", 101)])] },
  { path: "app/controllers/v1/clubs_controller.rb", classes: [klass("Api::V1::ClubsController", 1, [method("index", 2)])] }, { path: "app/controllers/other.rb", classes: [klass("V1::ClubsController", 1, [method("index", 2)]), klass("Api::V1", 50, [], { endLine: 200 }), klass("League::ClubsController", 60, [method("index", 61)]), klass("ClubsController", 120, [method("index", 121)])] },
];

const node = (name, line, ...params) => method(name, line, [], { params: params.map((one) => ({ name: one })) });
const typed = (name, receiverType, line = 2) => ({ name, receiverType, line });
const HTML = "CommonMarker::HtmlRenderer";

/** Renderers of the library and classes that only look like one; receivers with a type of their own, of a local, and with none. */
const renderers = [
  { path: "lib/league/renderer.rb", classes: [
    klass("League::ReportRenderer", 1, [node("link", 2, "node"), node("text", 6, "node"), node("text", 9, "node"), node("initialize", 10, "options"), node("render", 14, "node"), node("document", 15, "node"), node("out", 16, "node"), node("plain", 17, "node"), node("code_block_in_pre", 18, "node"), node("title=", 19, "text"), node("_own", 20, "node"), node("table", 21), node("row", 22, "node", "at")], { extends: HTML }),
    klass("PlainRenderer", 60, [node("link", 61, "node")], { extends: "::Commonmarker::Renderer" }), klass("SilentRenderer", 110, [node("out", 111, "node")], { extends: "CommonMarker::Renderer" }), klass("OtherRenderer", 160, [node("link", 161, "node")], { extends: "HtmlRenderer" }), klass("Base", 210, [node("link", 211, "node")]),
  ] },
  { path: "lib/cup/renderer.rb", classes: [klass("Cup::PlainRenderer", 1, [node("image", 2, "node")], { extends: "Commonmarker::HtmlRenderer" }), klass("Cup::KitRenderer", 50, [node("image", 51, "node")], { extends: "CommonMarker::Renderer" }), klass("Twice", 100, [node("image", 101, "node")], { extends: HTML }), klass("Twice", 150, [node("text", 151, "node")], { extends: HTML })] },
  {
    path: "app/report.rb",
    functions: [
      method("show", 1, [typed("renderer.render", "League::ReportRenderer"), typed("renderer.render", "::League::ReportRenderer", 3)]), method("leaf", 5, [typed("render", "ReportRenderer")]), method("other_space", 9, [typed("x.y.render", "Kit::KitRenderer")]), method("exact", 13, [typed("it.render", "PlainRenderer")]), method("two", 17, [typed("it.render", "League::PlainRenderer")]),
      method("twice", 21, [typed("it.render", "Twice")]), method("draw", 25, [typed("it.draw", "Twice"), typed("it.renderer", "PlainRenderer"), typed("it.render", ""), "it.render", typed("it.render", "OtherRenderer")]),
      method("local", 29, ["it.render", "that.render"], { localTypes: [{ name: "that", type: "PlainRenderer", from: "build()" }, { name: "it", type: "Cup::KitRenderer" }, { name: "it", type: "PlainRenderer" }] }),
      method("behind", 33, [typed("it.render", "Unknown")], { localTypes: [{ name: "it", type: "", from: "x" }, { name: "it", type: "Cup::PlainRenderer", from: "" }] }), method("bare", 37, ["render"], { localTypes: [{ name: "", type: "PlainRenderer" }] }), method("empty_type", 41, ["it.render"], { localTypes: [{ name: "it", type: "" }] }),
    ],
    classes: [klass("Report", 50, [method("print", 51, [typed("renderer.render", "PlainRenderer")])])],
  },
];

const asked = (files, id) => ({ files, ask: [["dispatch", [`${id}.ruby`]]] });
export const dispatchWorlds = [asked(views, "rails-view"), asked(views.slice(-4), "rails-view"), asked(renderers, "ruby-node-renderer"), asked(renderers.slice(-1), "ruby-node-renderer")];
