//! The routes that no request can reach: those of a function that nothing in the project calls.

use crate::basics::names::after_last;
use crate::groups::Groups;
use crate::tail::{Links, Tail};
use crate::{Cx, Link, Res};
use link_api::{NumberMap, NumberSet, Text, TextBits};
use model::{said, FileId, FunctionInfo, Id, RouteInfo, RouteInfoKind};

/// The function that stands for the statements of a file outside of any function.
const SETUP: &str = "<setup>";

/// A function with its file.
type Declared = (FileId, Id<FunctionInfo>);

/// Drops the routes of a registrar that nothing calls, with the links that leave them. It says which in
/// [`Tail::dropped_routes`]: a file, and the place of the route in it.
///
/// A row whose caller two registrars share (one path, twice) takes only the links to its own handler with it.
// port: src/core/route-liveness.ts#dropUncalledRegistrarRoutes@08e7692a8faa
pub(in crate::tail) fn live(tail: &mut Tail) -> Res<()> {
    let (cx, model) = (tail.cx, tail.cx.run.model());
    let registered = |route: &RouteInfo| said(route.declared_in(model)).is_some() || !route.mounted_from(model).unwrap_or_default().is_empty();
    let may_go = |route: &RouteInfo| route.kind == RouteInfoKind::Api && route.consumed(model).is_none() && registered(route);
    let files = || cx.run.files().iter().filter(|file| file.routes.of(model).iter().any(may_go));
    // Most projects end here: no table is needed where no route asks.
    if files().next().is_none() {
        return Ok(());
    }

    let reached = Reached::of(cx, &tail.links);
    let mut paths: NumberMap<(FileId, Text), OfPath> = NumberMap::default();
    for file in files() {
        let path = file.file_path;
        let mut gone = Vec::new();
        for (at, route) in (0..).zip(file.routes.of(model)) {
            if may_go(route) && reached.registrar_is_dead(route, path)? {
                gone.push(at);
                let key = (path, cx.route_symbol_name(route));
                paths.entry(key).or_default().dead.extend(handler_names(cx, route));
            }
        }
        for (at, route) in (0..).zip(file.routes.of(model)) {
            if gone.is_empty() || gone.contains(&at) || route.kind != RouteInfoKind::Api {
                continue;
            }
            let key = (path, cx.route_symbol_name(route));
            if paths.contains_key(&key) {
                let shared = paths.entry(key).or_default();
                shared.survives = true;
                shared.alive.extend(handler_names(cx, route));
            }
        }
        tail.dropped_routes.extend(gone.into_iter().map(|at| (path, at)));
    }
    if !tail.dropped_routes.is_empty() {
        let goes = |file: FileId, symbol: Text, other: Text| paths.get(&(file, symbol)).is_some_and(|path| path.takes(other));
        let keeps =
            |link: &Link| !goes(link.source_file, link.source_symbol, link.target_symbol) && !goes(link.target_file, link.target_symbol, link.source_symbol);
        tail.links.retain(|_, link| keeps(link));
    }
    Ok(())
}

/// What the rows of one path say of it, where one of them is dropped: the names of their handlers.
#[derive(Default)]
struct OfPath {
    dead: Vec<Text>,
    alive: Vec<Text>,
    /// Another row of the file has the path and stays.
    survives: bool,
}

impl OfPath {
    /// Whether a link between the path and the symbol goes with the dropped row.
    fn takes(&self, symbol: Text) -> bool {
        !self.survives || self.dead.contains(&symbol) && !self.alive.contains(&symbol)
    }
}

/// The names under which a link has the handler of the route: as it is written, its last name, and that one inside the function
/// around the route.
fn handler_names(cx: Cx, route: &RouteInfo) -> Vec<Text> {
    let texts = &cx.run.texts;
    let Some(handler) = said(route.handler) else { return Vec::new() };
    let leaf = leaf_of(cx, handler.into());
    let within = said(route.declared_in(cx.run.model())).map(|around| texts.member(around.into(), leaf));
    [handler.into(), leaf].into_iter().chain(within).collect()
}

/// The last name (`register` of `Club.register`).
// port: src/core/route-liveness.ts#leafOf@0390778b94b2
fn leaf_of(cx: Cx, name: Text) -> Text {
    let texts = &cx.run.texts;
    let name = texts.get(name);
    texts.keep(after_last(name, "."))
}

/// What the project says of its functions by their last names.
struct Reached<'r, 'm> {
    cx: Cx<'r, 'm>,
    /// The last names that a link leads to, and that a call writes.
    named: NumberSet<Text>,
    /// The functions by their last names, in the order of the files.
    functions: Groups<Declared>,
}

impl<'r, 'm> Reached<'r, 'm> {
    fn of(cx: Cx<'r, 'm>, links: &Links) -> Self {
        let model = cx.run.model();
        let mut functions = Vec::new();
        // A name is written at many calls and leads to one last name: it is cut once.
        let (mut seen, mut named) = (TextBits::default(), NumberSet::default());
        let mut name = |whole: Text| {
            if seen.insert(whole) {
                named.insert(leaf_of(cx, whole));
            }
        };
        links.iter().for_each(|(_, link)| name(link.target_symbol));
        for file in cx.run.files() {
            for id in cx.functions_of(file.file_path) {
                let function = id.of(model);
                function.calls.of(model).iter().for_each(|call| name(call.name.into()));
                functions.push((leaf_of(cx, function.name.into()), (file.file_path, id)));
            }
        }
        Reached { cx, named, functions: Groups::new(functions) }
    }

    /// Whether a named registrar of the route is a function of the project that nothing reaches. A name that no function has says
    /// nothing.
    fn registrar_is_dead(&self, route: &RouteInfo, file: FileId) -> Res<bool> {
        let (run, model) = (self.cx.run, self.cx.run.model());
        let own = said(route.declared_in(model)).map(|name| (Some(file), Text::from(name)));
        let mounts = route.mounted_from(model).unwrap_or_default().of(model).iter();
        let mounts = mounts.map(|mount| (said(Some(mount.file)).map_or(Some(file), |path| run.file(run.text(path))), Text::from(mount.r#fn)));
        for (hint, name) in own.into_iter().chain(mounts) {
            let found = self.resolve(hint, name);
            let mut alive = found.is_empty();
            for function in found {
                alive = alive || self.is_live(function)?;
            }
            if !alive {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// The functions that the name means: those of the file, where it has any of the name, else those of the project.
    fn resolve(&self, file: Option<FileId>, name: Text) -> Vec<Declared> {
        let (texts, model) = (&self.cx.run.texts, self.cx.run.model());
        if ["", SETUP].contains(&texts.get(name)) {
            return Vec::new();
        }
        let own = file.into_iter().flat_map(|file| self.cx.functions_of(file).map(move |function| (file, function)));
        let own: Vec<_> = own.filter(|(_, function)| self.matches_name(function.of(model), name)).collect();
        if own.is_empty() {
            self.functions.of(leaf_of(self.cx, name)).collect()
        } else {
            own
        }
    }

    // port: src/core/route-liveness.ts#matchesName@fbc6c32bb0f4
    fn matches_name(&self, function: &FunctionInfo, name: Text) -> bool {
        name == function.name.into() || leaf_of(self.cx, function.name.into()) == leaf_of(self.cx, name)
    }

    /// Whether something runs the function: an entry of the program, a link or a call of its last name, or another repository, as
    /// its language says.
    fn is_live(&self, (file, id): Declared) -> Res<bool> {
        let run = self.cx.run;
        let function = id.of(run.model());
        if self.is_entry(function, file) || self.named.contains(&leaf_of(self.cx, function.name.into())) {
            return Ok(true);
        }
        let kept = run.ask(run.language_of(file)).keep_uncalled_routes()?;
        Ok(kept.is_some_and(|keeps| keeps(function, file, run)))
    }

    // port: src/core/route-liveness.ts#isEntry@78e85bbcac7d
    fn is_entry(&self, function: &FunctionInfo, file: FileId) -> bool {
        let (run, model) = (self.cx.run, self.cx.run.model());
        let name = Text::from(function.name);
        let leaf = leaf_of(self.cx, name);
        if run.texts.get(name) == SETUP || run.texts.get(leaf) == "main" {
            return true;
        }
        let entries = run.analysis(file).entry_points(model).unwrap_or_default().of(model);
        let names = entries.iter().flat_map(|entry| [entry.handler, Some(entry.name)]).flatten().map(Text::from);
        names.into_iter().any(|entry| entry == name || entry == leaf)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tail::Made;
    use crate::tests::{borrowed, calls, fields, function, functions, list, with_run, Given};
    use link_api::Hooks;

    /// The route `GET <path>` of an API, on line 1.
    fn api(path: &str, more: &str) -> String {
        let more = if more.is_empty() { String::new() } else { format!(",{more}") };
        format!(r#"{{"path":"{path}","httpMethod":"GET","kind":"api","calls":[],"middleware":[],"line":1,"handler":null{more}}}"#)
    }

    fn within(registrar: &str) -> String {
        format!(r#""declaredIn":"{registrar}""#)
    }

    fn mounted(file: &str, registrar: &str) -> String {
        format!(r#""mountedFrom":[{{"file":"{file}","fn":"{registrar}"}}]"#)
    }

    fn holds(routes: &[String], named: &[&str], more: &str) -> String {
        let named: Vec<String> = named.iter().map(|name| function(name, [1, 9], "")).collect();
        fields(&[&list("routes", routes), &functions(&named), more])
    }

    /// What stays of the links `file caller -> file callee`, and the places of the routes that go.
    fn left(given: Given, links: &[[&str; 4]]) -> (Vec<String>, Vec<u32>) {
        with_run(given, |cx| {
            let made = links.iter().map(|[from, caller, to, callee]| Link {
                source_symbol: cx.name(caller),
                target_file: cx.file_of(to),
                target_symbol: cx.name(callee),
                ..Link::blank(cx.file_of(from))
            });
            let mut tail = Tail::new(cx, Links::from_made(made.map(|link| Made { link, call: None }).collect()));
            live(&mut tail).unwrap();
            let shown = tail.links.iter().map(|(_, link)| [link.source_symbol, link.target_symbol].map(|name| cx.run.texts.get(name)).join(" -> "));
            (shown.collect(), tail.dropped_routes.iter().map(|(_, at)| *at).collect())
        })
    }

    fn dropped(files: &[(&str, &str)], links: &[[&str; 4]]) -> Vec<u32> {
        left(Given { language: "javascript", files, ..Given::default() }, links).1
    }

    #[test]
    fn a_registrar_that_nothing_reaches_takes_its_routes_with_it() {
        let routes = [api("/old", &within("addOld")), api("/clubs", &within("addClubs")), api("/health", ""), api("/none", &within("addNone"))];
        let app = holds(&routes, &["addOld", "addClubs"], "");
        let boot = functions(&[function("boot", [1, 9], &calls("league.addClubs", 2, ""))]);
        assert_eq!(dropped(&[("app.js", &app), ("boot.js", &boot)], &[]), [0], "a name that no function has says nothing");
        assert_eq!(dropped(&[("app.js", &app), ("boot.js", &boot)], &[["boot.js", "boot", "boot.js", "League.addOld"]]), [0; 0]);
    }

    #[test]
    fn a_page_and_a_route_that_is_only_called_stay() {
        let page = api("/match", &within("addOld")).replace(r#""kind":"api""#, r#""kind":"frontend""#);
        let routes = [page, api("/table", r#""declaredIn":"addOld","consumed":true"#), api("/old", &within("addOld"))];
        assert_eq!(dropped(&[("app.js", &holds(&routes, &["addOld"], ""))], &[]), [2]);
    }

    #[test]
    fn an_entry_of_the_program_is_reached() {
        let routes = ["addOld", "Kit.wash", "stop", "main", "Club.main", "<setup>", "park"].map(|name| api("/clubs", &within(name)));
        let entries = [("kickoff", r#","handler":"addOld""#), ("wash", ""), ("Garage.park", r#","handler":"open""#)];
        let entries = entries.map(|(name, more)| format!(r#"{{"kind":"cli-command","name":"{name}","line":1{more}}}"#));
        let app = holds(&routes, &["addOld", "Kit.wash", "stop", "main", "Club.main", "<setup>", "park"], &list("entryPoints", &entries));
        assert_eq!(dropped(&[("app.js", &app)], &[]), [2, 6], "`Garage.park` is not the name of `park`");
    }

    #[test]
    fn a_mount_is_looked_up_in_the_file_that_mounts() {
        let clubs = holds(&[api("/list", &mounted("app.js", "addClubs")), api("/old", &mounted("", "addOld"))], &["addOld", "addClubs"], "");
        let app = holds(
            &[api("/cars", &mounted("gone.js", "addOld"))],
            &["addClubs"],
            &list("entryPoints", &[r#"{"kind":"cli-command","name":"addClubs","line":1}"#]),
        );
        assert_eq!(dropped(&[("app.js", &app), ("clubs.js", &clubs)], &[]), [0, 1], "the entry of `app.js` is no entry of `clubs.js`");
        let both = [r#""declaredIn":"addClubs""#.to_string(), mounted("clubs.js", "addOld")].join(",");
        let app = app.replace(&mounted("gone.js", "addOld"), &both);
        assert_eq!(dropped(&[("app.js", &app), ("clubs.js", &clubs)], &[]), [0, 1], "one registrar that nothing reaches is enough");
    }

    #[test]
    fn a_link_goes_with_the_route_it_leaves_or_reaches() {
        let app = holds(&[api("/old", &within("addOld")), api("/health", "")], &["addOld"], "");
        let links = [
            ["app.js", "route:GET /old", "app.js", "listOld"],
            ["app.js", "route:GET /health", "app.js", "check"],
            ["app.js", "play", "app.js", "route:GET /old"],
            ["other.js", "route:GET /old", "app.js", "check"],
        ];
        let given = Given { language: "javascript", files: &[("app.js", &app), ("other.js", "")], ..Given::default() };
        let (kept, _) = left(given, &links);
        assert_eq!(kept, ["route:GET /health -> check", "route:GET /old -> check"]);
    }

    #[test]
    fn of_two_routes_of_one_path_the_one_that_stays_keeps_its_links() {
        let row = |handler: &str, registrar: &str| api("/table", &within(registrar)).replace(r#""handler":null"#, &format!(r#""handler":"{handler}""#));
        let boot = functions(&[function("boot", [1, 9], &calls("addNew", 2, ""))]);
        let leaving = |callee| ["app.js", "route:GET /table", "app.js", callee];
        let links = ["Old.list", "list", "addOld.list", "addNew.list", "Old.show", "rank"].map(leaving);
        let left = |routes: &[String]| {
            let app = holds(routes, &["addOld", "addNew"], "");
            let given = Given { language: "javascript", files: &[("app.js", &app), ("boot.js", &boot)], ..Given::default() };
            let (kept, dropped) = left(given, &links);
            (kept.iter().map(|link| link.trim_start_matches("route:GET /table -> ").to_string()).collect::<Vec<_>>().join(" "), dropped)
        };
        let (old, new) = (row("Old.list", "addOld"), row("New.show", "addNew"));
        assert_eq!(left(&[old.clone(), new]), ("addNew.list Old.show rank".into(), vec![0]), "the handler of the dropped one goes by three names");
        assert_eq!(left(&[row("New.list", "addNew"), old.clone()]).0, "list addNew.list Old.show rank", "both have a `list`");
        assert_eq!(left(&[old.clone(), api("/table", "").replace("api", "frontend")]), (String::new(), vec![0]), "a page is no other row of the path");
        assert_eq!(left(&[old, api("/table", "")]).0, "addNew.list Old.show rank");
    }

    #[test]
    fn a_language_says_what_another_repository_may_call() {
        static HOOKS: Hooks = Hooks { keep_uncalled_routes: Some(|function, _, run| run.text(function.name).starts_with("Add")), ..Hooks::NONE };
        let routes = [api("/clubs", &within("AddClubs")), api("/cars", &within("addCars"))];
        let files = [("league.go", holds(&routes, &["AddClubs", "addCars"], ""))];
        let given = Given { hooks: &HOOKS, loaded: r#""hasLoaded":{"keepUncalledRoutes":true}"#, files: &borrowed(&files), ..Given::default() };
        assert_eq!(left(given, &[]).1, [1]);
    }
}
