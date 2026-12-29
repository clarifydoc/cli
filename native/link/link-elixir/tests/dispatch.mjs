/** Worlds for the markup of Phoenix: events and requests of elements, the modules that answer them and the routes between. */

const method = (name, line, calls = []) => ({ name, line, endLine: line + 3, calls });
const klass = (name, line, endLine, methods = []) => ({ name, extends: null, implements: [], line, endLine, methods });
const clause = (event, line) => method(`handle_event("${event}")`, line);
const click = (handler, line, rest = {}) => ({ element: "button", event: "phx-click", handler, line, ...rest });
const asks = (method, target, line = 3, handler = `${method} ${target}`) => ({ element: "link", event: "click", handler, line, request: { method, target } });
const route = (httpMethod, path, handler, rest = {}) => ({ kind: "api", httpMethod, path, handler, calls: [], middleware: [], line: 2, ...rest });

const live = [
  {
    path: "lib/league/squad_live.ex",
    elements: [
      click("sign", 4), click("sign", 5), click("release", 24), click("sign", 25), click("sign", 45), click("none", 6), click("sign", 200), click("", 7), { ...click("sign", 26), event: "click" }, click("injure", 27), click("injure", 28, { targeted: true }),
      click("transfer", 29), click("twice", 8), { ...click("release", 9), event: "phx-submit", element: "form" },
    ],
    // written from the last line to the first, and two of one line
    classes: [
      klass("League.SquadLive.Row", 20, 40, [clause("release", 21), method("render", 22)]), klass("League.SquadLive", 1, 100, [clause("sign", 60), clause("sign", 70), clause("twice", 71)]), klass("League.Beside", 1, 100, [clause("twice", 80)]),
      klass("League.SquadLive.Next", 40, 50, [clause("transfer", 41)]),
    ],
  },
  { path: "lib/league/squad_live.html.heex", elements: [click("sign", 300), click("release", 1), click("none", 2), click("transfer", 3, { targeted: true })] },
  { path: "lib/league/kit_live.heex", elements: [click("wear", 1)] }, { path: "lib/league/kit_live.ex", classes: [klass("League.KitLive", 1, 9, [clause("wear", 2)])] },
  { path: "lib/league/old_live.html.leex", language: "heex", elements: [click("wear", 1)] }, { path: "lib/league/old_live.ex", classes: [klass("League.OldLive", 1, 9, [clause("wear", 3)])] },
  { path: "lib/league/plain.html", language: "heex", elements: [click("wear", 1)] }, { path: "lib/league/alone.html.heex", elements: [click("wear", 1)] },
  { path: "lib/league/taken.heex.html.heex", elements: [click("wear", 1)] }, { path: "lib/league/taken.heex.ex", classes: [klass("League.Taken", 1, 9, [clause("wear", 4)])] },
];

/** A component without a clause: the views that render it answer, by its whole name, by an alias, and not by a name without one. */
const rendered = [
  { path: "lib/player_card.ex", elements: [click("injure", 3), click("injure", 4), click("heal", 5), click("injure", 6, { targeted: true }), click("own", 7), click("injure", 90)], classes: [klass("League.PlayerCard", 1, 20, [clause("own", 2)])] },
  { path: "lib/bare_card.html.heex", elements: [click("injure", 3)] }, { path: "lib/bare_card.ex", classes: [klass("League.BareCard", 1, 20)] },
  { path: "lib/whole_live.ex", subComponents: [{ name: "League.PlayerCard", line: 5 }, { name: "League.PlayerCard", line: 6 }, { name: "League.BareCard", line: 7 }], classes: [klass("League.WholeLive", 1, 20, [clause("injure", 9), clause("own", 10)])] },
  { path: "lib/short_live.ex", imports: [{ source: "League.PlayerCard" }], subComponents: [{ name: "PlayerCard", line: 5 }], classes: [klass("League.ShortLive", 1, 20, [clause("injure", 9)]), klass("League.OtherLive", 21, 40, [clause("heal", 22)])] },
  { path: "lib/no_alias_live.ex", imports: [{ source: "League.Player" }], subComponents: [{ name: "PlayerCard", line: 5 }, { name: "Card", line: 6 }], classes: [klass("League.NoAliasLive", 1, 20, [clause("injure", 9)])] },
  { path: "lib/tail_live.ex", imports: [{ source: "League.PlayerCard" }], subComponents: [{ name: "Card", line: 5 }, { name: "", line: 6 }], classes: [klass("League.TailLive", 1, 20, [clause("injure", 9)])] },
  { path: "lib/below_live.ex", subComponents: [{ name: "League.PlayerCard", line: 50 }], classes: [klass("League.BelowLive", 1, 20, [clause("injure", 9)])] },
];

/** Links and forms: by verb and path, with steps that hold a value, and controllers that are named below an alias. */
const requests = [
  {
    path: "lib/router.ex",
    routes: [
      route("GET", "/clubs", "ClubController.index"), route("GET", "/clubs/:id", "ClubController.show"), route("PUT", "/clubs/:id", "ClubController.update"), route("DELETE", "/clubs/:id", "ClubController.delete!"),
      route(null, "/any", "Admin.ClubController.is_open?"), route("GET", "/", "HomeController.index"), route("GET", "/files/*path", "FileController.show"), route("GET", "/twice", "TwiceController.index"),
      route("GET", "/live", "League.SquadLive"), route("GET", "/none", null), route("GET", "/lower", "club.index"), route("GET", "/unknown", "MissingController.index"), route("GET", "/no-action", "ClubController.missing"),
      route("GET", "/screen", "ClubController.index", { kind: "frontend" }), route("GET", "/a.b", "ClubController.index"), route("GET", "/clubs/:id/", "ClubController.edit"), route("GET", "/end", "Controller.index"),
    ],
  },
  {
    path: "lib/controllers.ex",
    classes: [
      klass("League.ClubController", 1, 90, [method("index", 2), method("show", 6), method("update", 10), method("delete!", 14), method("edit", 18), method("index", 22)]), klass("League.Admin.ClubController", 100, 190, [method("is_open?", 101)]),
      klass("HomeController", 200, 210, [method("index", 201)]), klass("League.FileController", 220, 230, [method("show", 221)]), klass("One.TwiceController", 240, 250, [method("index", 241)]), klass("Two.TwiceController", 260, 270, [method("index", 261)]),
    ],
  },
  {
    path: "lib/page.html.heex",
    elements: [
      ...["/clubs", "/clubs/", "/clubs/:id", "/clubs/7", "/clubs//", "/", "", "/files/kit", "/files/kit/home", "/twice", "/live", "/none", "/lower", "/unknown", "/no-action", "/screen", "/a.b", "/axb", "/end", "/any"].map((path, at) => asks("GET", path, at + 1)),
      asks("PATCH", "/clubs/:id"), asks("PUT", "/clubs/:id"), asks("DELETE", "/clubs/:id"), asks("POST", "/clubs"), asks("DELETE", "/any"), asks("GET", "/clubs", 60), asks("GET", "/clubs", 61, ""), asks("GET", "/clubs", 62, "open"), asks("GET", "/any", 63, "open"),
      { ...asks("GET", "/clubs", 64, "both"), event: "phx-click" },
    ],
  },
];

/** A file with its facts where a question reads them. */
const held = ({ elements = [], routes = [], subComponents = [], ...file }) => ({ ...file, facts: { interactiveElements: elements, routes, subComponents: subComponents.map((one) => ({ importSource: null, props: [], ...one })) } });
const asked = (files) => ({ files: files.map(held), ask: [["dispatch", ["phoenix-event.elixir"]]] });
export const dispatchWorlds = [asked(live), asked(rendered), asked(requests), asked([{ path: "lib/a.ex", classes: [klass("A", 1, 9, [clause("sign", 2)])] }])];
