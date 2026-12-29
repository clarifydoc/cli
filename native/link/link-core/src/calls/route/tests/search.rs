use super::super::search::{namespace_before, stem};
use super::*;
use crate::tests::{call, class, classes, functions, BY_PATH, PATH_HOOKS};

const PAGE: &str = "src/pages/club.tsx";

/// The links of a page route to `ClubPage`, with the component it states.
fn page(files: &[(&str, String)], component: Option<&str>, more: &str) -> Vec<String> {
    let project = Project { files: files.to_vec(), hooks: &PATH_HOOKS, stated: BY_PATH, ..Project::of([]) };
    let component = component.map_or(String::new(), |path| format!(r#""componentPath":"{path}""#));
    project.handler("ClubPage", &fields(&[r#""kind":"frontend""#, &component, more]))
}

#[test]
fn a_page_shows_the_component_that_its_import_or_its_path_names() {
    let shows = |own: String, holds: String, component| page(&[(ROUTES, own), (PAGE, holds)], component, "");
    let bound = || importing(PAGE, "ClubPage", "");
    assert_eq!(shows(bound(), named_functions(&["rest", "ClubPage"]), None), ["src/pages/club.tsx ClubPage:2 RouteComponent Extracted"]);
    assert_eq!(shows(bound(), named_functions(&["club", "<setup>"]), None), ["src/pages/club.tsx <setup>:2 RouteComponent Extracted"], "its root");
    assert_eq!(shows(bound(), named_functions(&["rest", "club"]), None), ["src/pages/club.tsx club:2 RouteComponent Extracted"], "as the file is called");
    assert_eq!(shows(bound(), named_functions(&["rest"]), None), ["src/pages/club.tsx <component>:1 RouteComponent Extracted"]);
    assert_eq!(shows(String::new(), named_functions(&["ClubPage"]), Some("./pages/club")), ["src/pages/club.tsx ClubPage:1 RouteComponent Extracted"]);
    assert_eq!(shows(importing(PAGE, "ClubPage", r#""isType":true"#), String::new(), None), [""; 0], "the import of a type shows nothing");
    let renamed = importing(PAGE, "ClubPage", r#""aliases":{"ClubPage":"Squad"}"#);
    assert_eq!(shows(renamed, named_functions(&["ClubPage", "Squad"]), None), ["src/pages/club.tsx Squad:2 RouteComponent Extracted"]);
}

#[test]
fn an_import_decides_over_a_component_that_is_stated_by_its_name() {
    let kit = "src/pages/kit.tsx";
    let shows = |own: String| page(&[(ROUTES, own), (PAGE, String::new()), (kit, String::new())], Some(kit), "");
    let of_kit = ["src/pages/kit.tsx <component>:1 RouteComponent Extracted"];
    assert_eq!(shows(String::new()), of_kit, "no import binds the name");
    // The name that is bound is the stated component's.
    assert_eq!(shows(importing(PAGE, kit, "")), ["src/pages/club.tsx <component>:1 RouteComponent Extracted"]);
    assert_eq!(shows(importing("./gone", kit, "")), [""; 0], "a relative import that leads nowhere is not another file of the name");
    assert_eq!(shows(importing("@/gone", kit, "")), of_kit, "an alias that nothing resolves");
    // The function around the route takes a component of that name too, and gives it another.
    let own = import("./gone", &format!(r#""specifiers":["Kit","{kit}"],"aliases":{{"Kit":"{kit}"}},"scope":{{"line":20,"endLine":40}}"#));
    let both = imports(&[import(PAGE, &format!(r#""specifiers":["{kit}"]"#)), own]);
    assert_eq!(shows(both), ["src/pages/club.tsx <component>:1 RouteComponent Extracted"]);
}

#[test]
fn the_file_of_a_page_is_its_own_component() {
    let stated = |stated, path, holds: String, kind: &str| Project { stated, ..Project::of([(path, holds)]) }.handler("ClubPage", kind);
    let own = |path, holds: String, kind: &str| stated(r#""componentExtensions":[".kit",".tsx"]"#, path, holds, kind);
    let front = r#""kind":"frontend""#;
    assert_eq!(own(PAGE, String::new(), front), ["src/pages/club.tsx <component>:30 RouteSelf Extracted"]);
    assert_eq!(own(PAGE, named_functions(&["<setup>"]), front), ["src/pages/club.tsx <setup>:1 RouteSelf Extracted"]);
    assert_eq!([own(PAGE, String::new(), ""), own(ROUTES, String::new(), front)], [[""; 0]; 2]);
    assert_eq!(stated("", PAGE, String::new(), front), [""; 0], "a language that says of no file that it is a component");
}

#[test]
fn a_module_of_an_api_gives_out_what_it_exports() {
    let exported = |name: &str, more: &str| list("exports", &[format!(r#"{{"name":"{name}","kind":"re-export","line":3{more}}}"#)]);
    let default = |more: &str| exported("default", more).replace("re-export", "default");
    let gives = |import_more: &str, holds: String| {
        let project = Project::of([(ROUTES, importing(CLUB, "list", import_more)), (CLUB, holds)]);
        Project { hooks: &PATH_HOOKS, stated: BY_PATH, ..project }.handler("list", "")
    };
    let whole = r#""isDefault":true"#;
    let served = fields(&[&named_functions(&["list", "show"]), &default(r#","sourceName":"show""#)]);
    assert_eq!(gives(whole, served.clone()), ["src/club.ts show:2 RouteComponent Extracted"]);
    assert_eq!(gives("", served), ["src/club.ts list:1 RouteComponent Extracted"], "the import does not bind the default export");
    let hidden = fields(&[&named_functions(&["list", "show"]), &exported("list", r#","sourceName":"show""#)]);
    assert_eq!(gives("", hidden), ["src/club.ts show:2 RouteComponent Extracted"], "the private namesake is not what it exports");
}

const CLUB: &str = "src/club.ts";

/// What the search over all files links: files with a class or functions, for a route of `src/routes.ts`.
fn scanned(handler: &str, more: &str, files: &[(&str, String)]) -> Vec<String> {
    let files = [&[(ROUTES, String::new())], files].concat();
    Project { files, ..Project::of([]) }.handler(handler, more)
}

fn club(name: &str, method: &str) -> String {
    classes(&[class(name, [1, 9], &[function(method, [3, 4], "")], "")])
}

#[test]
fn a_name_alone_is_linked_to_the_first_function_of_it_as_a_guess() {
    let list_of = || named_functions(&["list"]);
    assert_eq!(scanned("list", "", &[(CLUB, list_of()), ("src/cup.ts", list_of())]), ["src/club.ts list:1 RouteScan Ambiguous"]);
    assert_eq!(scanned("list", "", &[("src/club.py", list_of())]), [""; 0], "a language that calls no function of the route's");
    let hidden = fields(&[&named_functions(&["list", "show"]), r#""exports":[{"name":"list","kind":"re-export","line":3,"sourceName":"show"}]"#]);
    assert_eq!(scanned("list", "", &[(CLUB, hidden)]), [""; 0], "the file exports something else as `list`");
}

#[test]
fn a_nested_function_of_the_file_is_not_found_again() {
    let nested = functions(&[function("build", [50, 60], &list("calls", &[call("rest", 51, "")])), function("list", [51, 52], "")]);
    let own = |more: &str| Project::of([(ROUTES, fields(&[&nested, more])), (CLUB, named_functions(&["list"]))]).handler("list", "");
    assert_eq!(own(&importing("./views", "list", "")), ["src/club.ts list:1 RouteScan Ambiguous"]);
}

#[test]
fn a_named_class_leaves_only_what_can_be_its_own() {
    let one = |handler: &str, path: &str, holds: String| scanned(handler, "", &[(path, holds)]);
    assert_eq!(one("Club.list", CLUB, club("Club", "list")), ["src/club.ts Club.list:3 RouteScan Inferred"], "one file, and the method is the class's");
    assert_eq!(one("Club#list", CLUB, club("Club", "list")).len(), 1);
    assert_eq!(one("Club.list", CLUB, club("Cup", "list")), [""; 0]);
    assert_eq!(one("Club.list", "src/Club.ts", named_functions(&["list"])), ["src/Club.ts list:1 RouteScan Ambiguous"], "the file is called like the class");
    assert_eq!(one("Club.list", CLUB, named_functions(&["list"])), [""; 0]);
    let around = |span| fields(&[&classes(&[class("Club", span, &[], "")]), &functions(&[function("list", [12, 13], "")])]);
    assert_eq!([one("Club.list", CLUB, around([1, 9])).len(), one("Club.list", CLUB, around([10, 20])).len()], [0, 1]);
    let two = [(CLUB, club("Club", "list")), ("src/cup.ts", club("Club", "list"))];
    assert_eq!(scanned("Club.list", "", &two), ["src/club.ts Club.list:3 RouteScan Ambiguous"]);
}

#[test]
fn a_class_with_a_namespace_before_its_name_is_the_named_one() {
    let files = [(ROUTES, String::new()), (CLUB, club("Club", "list"))];
    Project::of(files).ask("\"handler\":null", |links| {
        let cx = links.cx;
        let class = crate::TypeRef { name: cx.name("Club"), file: cx.file_of(CLUB) };
        let may = |symbol: &str, line| links.may_be_of(class, cx.name(symbol), line);
        assert_eq!(["Club.list", "Web.Club.list", "Web\\Club.list", "web::Club.list"].map(|symbol| may(symbol, 40)), [true; 4]);
        assert_eq!(["MyClub.list", "Cup.list", "Web:Club.list"].map(|symbol| may(symbol, 3)), [false; 3]);
        assert_eq!([may("list", 9), may("list", 10)], [true, false]);
    });
}

#[test]
fn the_namespace_of_the_route_says_which_class_is_meant() {
    let of = |namespace: &str| fields(&[&format!(r#""declaredNamespace":"{namespace}""#), &club("Club", "list")]);
    let two = [(CLUB, of("League\\\\Cup")), ("src/squad.ts", of("League.Squad"))];
    let own = |owner: &str| scanned("Club.list", &format!(r#""owner":"{owner}""#), &two);
    assert_eq!(own("league::squad::Club"), ["src/squad.ts Club.list:3 RouteScan Inferred"]);
    let guessed = ["src/club.ts Club.list:3 RouteScan Ambiguous"];
    assert_eq!([own("League.Kit.Club"), own("League.Squad.Cup"), own("Club")], [guessed; 3]);
}

#[test]
fn an_interface_leads_to_what_runs_for_it() {
    let interface = classes(&[class("Club", [1, 9], &[function("list", [3, 3], "")], r#""kind":"interface""#)]);
    let runs = |name, more| classes(&[class(name, [1, 9], &[function("list", [5, 6], "")], more)]);
    let implementing = r#""implements":["Club"]"#;
    let files = [(CLUB, interface), ("src/home.ts", runs("HomeClub", implementing)), ("src/away.ts", runs("AwayClub", implementing))];
    let declared = "src/club.ts Club.list:3 RouteScan Inferred";
    assert_eq!(scanned("Club.list", "", &files[..2]), [declared, "src/home.ts HomeClub.list:5 InterfaceRedirect Inferred"]);
    assert_eq!(scanned("Club.list", "", &files), [declared], "never one of two");
}

#[test]
fn a_route_on_the_line_of_its_method_is_served_by_it() {
    let nested = class("Club", [20, 50], &[function("list", [30, 35], "")], "");
    let twin = fields(&[&classes(&[nested]), &importing("./views", "list", "")]);
    let project = Project::of([(ROUTES, twin)]);
    assert_eq!(project.handler("x.list", ""), ["src/routes.ts Club.list:30 RouteScan Inferred"], "the name before the point is no question here");
    assert_eq!(project.handler("x.list", r#""line":31"#), [""; 0]);
}

#[test]
fn a_stem_has_no_folder_and_no_ending() {
    let cases =
        [("src/Club.vue", "Club"), ("club.page.tsx", "club.page"), ("a.b/club", "club"), ("club.", "club."), ("club.t-x", "club.t-x"), ("src/.env", "")];
    assert_eq!(cases.map(|(path, _)| stem(path)), cases.map(|(_, stem)| stem));
}

#[test]
fn a_namespace_is_read_with_any_of_the_marks() {
    let of = |owner| namespace_before(owner, "Club");
    assert_eq!(of("League\\Http\\Club").as_deref(), Some("league\\http"));
    assert_eq!([of("League.Http.Club"), of("League::Http::Club"), of("\\League\\Http\\Club")], [(); 3].map(|()| Some("league\\http".to_owned())));
    assert_eq!([of("Club").as_deref(), of("League.Cup").as_deref(), of("League.club").as_deref()], [Some(""), None, None]);
}
