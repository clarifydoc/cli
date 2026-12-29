/** Worlds for the dispatch resolver of ERB. */

const method = (name, line) => ({ name, line, endLine: line + 3, calls: [] });
const klass = (name, line, ...methods) => ({ name, extends: null, implements: [], line, endLine: line + 40, methods });
const route = (httpMethod, path, handler, rest = {}) => ({ path, httpMethod, kind: "api", handler, calls: [], middleware: [], line: 3, ...rest });
const element = (handler, line, method, target) => ({ element: "link", event: "click", handler, line, ...(method ? { request: { method, target } } : {}) });
const page = (path, elements) => ({ path, facts: { interactiveElements: elements } });

const ACTIONS = ["index", "show", "new", "create", "edit", "update", "destroy", "sell", "search"];
const controllers = [
  { path: "app/controllers/clubs_controller.rb", classes: [klass("Helper", 1, method("index", 2)), klass("ClubsController", 50, ...ACTIONS.map((name, at) => method(name, 51 + at)), method("index", 80))] },
  { path: "app/controllers/league/match_days_controller.rb", classes: [klass("League::MatchDaysController", 1, method("index", 2), method("show", 6))] },
  { path: "engine/app/controllers/league/match_days_controller.rb", classes: [klass("MatchDaysController", 1, method("index", 2), method("close", 6))] },
  { path: "app/models/players_controller.rb", classes: [klass("PlayersController", 1, method("index", 2))] },
  { path: "app/controllers/players_controller.rb", classes: [klass("Players", 1, method("index", 2))] },
];
const routes = [
  route("GET", "/clubs", "ClubsController#index"), route("GET", "/clubs", "ClubsController#index"), route("GET", "/clubs/:id", "ClubsController#show"), route("GET", "/clubs/new", "ClubsController#new"), route("POST", "/clubs", "ClubsController#create"), route("GET", "/clubs/:id/edit(.:format)", "ClubsController#edit"),
  route("PATCH", "/clubs/:id", "ClubsController#update"), route("PUT", "/clubs/:id", "ClubsController#update"), route("DELETE", "/clubs/:id", "ClubsController#destroy"), route("POST", "/clubs/:id/sell", "ClubsController#sell"), route(null, "/clubs/search", "ClubsController#search", { kind: "frontend" }),
  route("GET", "/", "ClubsController#index"), route("GET", "/league", "League::MatchDaysController#index"), route("GET", "/league/match-days", "League::MatchDaysController#index"), route("GET", "/league/match-days/:id/close", "League::MatchDaysController#close"), route("GET", "/files/*path", "League::MatchDaysController#show"),
  route("GET", "/table", "League::MatchDaysController#show", { name: "standings" }), route("GET", "/standings", "ClubsController#show"), route("GET", "/unnamed", "ClubsController#show", { name: "" }), route("GET", "/none", "ClubsController#index", { name: "" }), route("GET", "/players", "PlayersController#index"), route("GET", "/odd", "ClubsController#"), route("GET", "/odder", "#index"),
  route("GET", "/function", "list_clubs"), route("GET", "/nothing", null), route("GET", "/missing", "ClubsController#missing"), route("GET", "/named-by-nobody", "list", { name: "clubs" }), route("GET", "/a.b", "ClubsController#edit"),
];
const views = [
  page("app/views/clubs/index.html.erb", [
    ...["clubs_path", "clubs_url", "clubs", "route:clubs_path", "club_path", "new_club_path", "edit_club_path", "root_path", "league_path", "league_root_path", "league_match_days_path", "close_league_match_day_path", "files_path", "standings_path", "standings_root_path", "table_path", "players_path", "odd_path", "odder_path", "function_path", "missing_path", "_path", "unknown_path", "search_clubs_path", "named_by_nobody_path"]
      .map((name, at) => element(`to_${name}`, at + 1, "GET", name)),
    ...[["POST", "sell_club_path"], ["POST", "clubs_path"], ["PUT", "club_path"], ["PATCH", "club_path"], ["DELETE", "club_path"], ["DELETE", "clubs_path"], ["DELETE", "search_clubs_path"]].map(([verb, name], at) => element(`${verb}_${name}`, 40 + at, verb, name)),
    ...["/", "/clubs", "/clubs/", "/clubs/7", "/clubs/7/edit", "/clubs/search", "/files/a", "/files/a/b", "/league/match-days/3/close/", "/axb", "/a.b", "/unknown", "/odd", "/clubs//"].map((path, at) => element(`at_${path}`, 60 + at, "GET", path)), element("save", 80, "PATCH", "/clubs/7"),
    element("", 90, "GET", "clubs_path"), element(null, 91, "GET", "clubs_path"), element("plain", 92), element("to_clubs_path", 93, "GET", "/clubs"),
  ]),
  page("app/views/quiet.html.erb", [element("plain", 1)]),
];
const config = { path: "config/routes.rb", facts: { routes } };
/** A name with one colon too many keeps it in its last part. */
const colons = [
  { path: "app/controllers/league/:clubs_controller.rb", classes: [klass("ClubsController", 1, method("index", 2))] },
  { path: "config/routes.rb", facts: { routes: [route("GET", "/clubs", "League:::ClubsController#index", { name: "clubs" })] } },
  page("app/views/clubs/index.html.erb", [element("open", 1, "GET", "clubs_path")]),
];
const ask = [["dispatch", ["rails-view.erb"]]];

export const worlds = [{ files: [...controllers, config, ...views], ask }, { files: [...controllers, config, views[1]], ask }, { files: [...controllers, { path: "app/requests.rb", facts: { interactiveElements: [element("open", 1, "GET", "clubs_path")] } }, config], ask }, { files: [views[0]], ask }, { files: colons, ask }];
