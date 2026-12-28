use super::super::handler::names_another_class;
use super::*;
use crate::tests::{call, class, classes, functions};
use SymbolLinkStrategy::{ClassName, Direct, ImportFile, UniqueGlobal, UniqueGlobalBlind};

const CLUB: &str = "src/club.ts";
const DECORATED: &str = r#""decorators":["Get"]"#;

#[test]
fn a_link_into_another_file_stays_as_it_is() {
    let own = classes(&[class("Club", [10, 50], &[function("list", [30, 35], DECORATED)], "")]);
    let project = Project::of([(ROUTES, own), (CLUB, String::new())]).means("list", (ROUTE, CLUB, "list", 4, ImportFile));
    assert_eq!(project.handler("list", ""), ["src/club.ts list:4 ImportFile Inferred"]);
}

#[test]
fn a_route_on_a_method_is_served_by_that_one() {
    let of_class = |name, span: [u32; 2], more| class(name, span, &[function("list", [span[0] + 1, span[1]], more)], "");
    let two = classes(&[of_class("Cup", [10, 20], DECORATED), of_class("Club", [29, 50], r#""decorators":["Get"],"column":5"#)]);
    let found = Project::of([(ROUTES, two.clone())]).means("list", (ROUTE, ROUTES, "Cup.list", 11, Direct));
    assert_eq!(found.handler("list", ""), ["src/routes.ts Club.list:30 Direct Inferred"]);
    let link =
        |project: &Project, more: &str| project.ask(&fields(&[r#""handler":"list""#, more]), |links| links.handler_links(links.cx.name("list")).unwrap()[0]);
    let made = link(&found, "");
    assert_eq!((made.target_column, made.declared, made.chosen), (model::Num::new(5), false, false));
    let none = Project::of([(ROUTES, two)]);
    assert_eq!(none.handler("list", ""), ["src/routes.ts Club.list:30 Direct Extracted"], "it is linked without a link of the rules too");
    assert_eq!(link(&none, r#""line":11"#).target_column, None, "the class says no column");
    assert_eq!(link(&none, "").source_line, 30);
}

#[test]
fn a_route_that_is_written_on_an_overload_means_no_other() {
    let two = [function("list", [22, 25], DECORATED), function("list", [30, 35], DECORATED)];
    let project = Project::of([(ROUTES, classes(&[class("Club", [20, 50], &two, "")]))]).means("list", (ROUTE, ROUTES, "Club.list", 22, Direct));
    project.ask(r#""handler":"list""#, |links| {
        let [link] = links.handler_links(links.cx.name("list")).unwrap()[..] else { panic!("one link") };
        assert_eq!((link.target_line, link.confidence, link.declared, link.chosen), (30, Some(Confidence::Extracted), true, true));
    });
}

#[test]
fn a_nested_function_is_the_handler_where_the_route_sees_it() {
    let nested = |span: [u32; 2]| functions(&[function("build", span, ""), function("list", [span[0] + 1, span[0] + 2], r#""column":3"#)]);
    let around = Project::of([(ROUTES, nested([20, 40]))]).means("list", (ROUTE, ROUTES, "list", 5, Direct));
    assert_eq!(around.handler("list", ""), ["src/routes.ts list:21 Direct Extracted"]);
    let other = Project::of([(ROUTES, nested([50, 60]))]);
    assert_eq!(other.handler("list", ""), ["src/routes.ts list:51 Direct Inferred"], "no link of the rules, and no sure one");
    // An import binds the name, so the nested function is not the handler, and the search passes over it.
    let import = importing("./views", "list", "");
    let bound = Project::of([(ROUTES, fields(&[&nested([50, 60]), &import]))]).means("list", (ROUTE, ROUTES, "list", 51, Direct));
    assert_eq!(bound.handler("list", ""), [""; 0]);
    let class = Project::of([(ROUTES, fields(&[&nested([50, 60]), &import]))]).means("list", (ROUTE, ROUTES, "Kit.list", 51, Direct));
    assert_eq!(class.handler("list", ""), ["src/routes.ts Kit.list:51 Direct Inferred"], "a link to something else than a function stays");
}

#[test]
fn a_name_that_the_file_passes_on_is_what_its_export_leads_to() {
    let clubs = || (CLUB, named_functions(&["rest", "listClubs"]));
    let exported = |more: &str, rest: &str| fields(&[&list("exports", &[format!(r#"{{"name":"GET","kind":"re-export","line":3{more}}}"#)]), rest]);
    let handed_on = r#","source":"src/club.ts","sourceName":"listClubs""#;
    let project = |own: String| {
        let project = Project::of([(ROUTES, own), clubs()]).means("GET", (ROUTE, ROUTES, "GET", 3, Direct));
        Project { hooks: &crate::tests::PATH_HOOKS, stated: crate::tests::BY_PATH, ..project }
    };
    assert_eq!(project(exported(handed_on, "")).handler("GET", ""), ["src/club.ts listClubs:2 Direct Inferred"]);
    project(exported(handed_on, "")).ask(r#""handler":"GET""#, |links| {
        assert_eq!(links.handler_links(links.cx.name("GET")).unwrap()[0].target_column, None, "that of the export says nothing there");
    });
    let lost = project(exported(r#","source":"src/lost.ts""#, ""));
    assert_eq!(lost.handler("GET", ""), ["src/routes.ts GET:3 Direct Inferred"], "it stays the export of the file");
    // Under another name of the file itself: a free function, and one that is nested in a function the route is not in.
    let own = |functions: &[String]| project(exported(r#","sourceName":"show""#, &list("functions", functions)));
    let show = || function("show", [52, 54], "");
    assert_eq!(own(&[show()]).handler("GET", ""), ["src/routes.ts show:52 Direct Inferred"]);
    assert_eq!(own(&[function("build", [50, 60], ""), show()]).handler("GET", ""), ["src/routes.ts GET:3 Direct Inferred"]);
    assert_eq!(own(&[function("build", [20, 60], ""), show()]).handler("GET", ""), ["src/routes.ts show:52 Direct Inferred"]);
}

#[test]
fn a_handler_that_names_its_class_is_no_method_of_another() {
    let by = |symbol, strategy| {
        let project = Project::of([(ROUTES, String::new()), (CLUB, named_functions(&["list"]))]);
        project.means("ClubPages.list", (ROUTE, CLUB, symbol, 4, strategy)).handler("ClubPages.list", "")
    };
    for strategy in [UniqueGlobal, UniqueGlobalBlind] {
        assert_eq!([by("CupPages.list", strategy), by("list", strategy), by("MyClubPages.list", strategy)], [(); 3].map(|()| Vec::<String>::new()));
        assert_eq!([by("ClubPages.list", strategy).len(), by("Web.ClubPages.list", strategy).len()], [1, 1]);
    }
    assert_eq!(by("CupPages.list", ClassName).len(), 1, "a rule that read the class knows better");
    let variable = Project::of([(ROUTES, String::new()), (CLUB, String::new())]).means("h.List", (ROUTE, CLUB, "CupPages.List", 4, UniqueGlobal));
    assert_eq!(variable.handler("h.List", "").len(), 1);
    assert!(names_another_class("ClubPages.list", "Cup.list") && !names_another_class("Web.ClubPages.list", "Cup.list"), "one class and its method");
}

/// A class in its own file, of the sub-project of this name.
fn module(name: &str, project: &str) -> String {
    fields(&[&format!(r#""projectId":"{project}""#), &classes(&[class(name, [1, 9], &[function("index", [3, 4], ""), function("kept?", [5, 6], "")], "")])])
}

#[test]
fn an_owner_with_points_is_the_one_module_that_ends_so() {
    let own = || r#""projectId":"web""#.to_owned();
    let one = Project::of([(ROUTES, own()), ("lib/club.ex", module("League.Web.Club", "api"))]);
    assert_eq!(one.handler("Web.Club.index", ""), ["lib/club.ex League.Web.Club.index:3 ClassName Inferred"]);
    assert_eq!(one.handler("Web.Club.kept?", ""), ["lib/club.ex League.Web.Club.kept?:5 ClassName Inferred"]);
    let two = |first, second| {
        let files = [(ROUTES, own()), ("lib/club.ex", module("League.Web.Club", first)), ("old/club.ex", module("Old.Web.Club", second))];
        Project::of(files).ask(r#""handler":"Web.Club.index""#, |links| told(links.cx, Ok(links.dotted_owner_handler(links.cx.name("Web.Club.index")))))
    };
    assert_eq!(two("api", "web"), ["old/club.ex Old.Web.Club.index:3 ClassName Inferred"], "that of the route's sub-project");
    assert_eq!([two("api", "api"), two("web", "web")], [[""; 0]; 2]);
    let none = |handler: &str| one.ask("\"handler\":null", |links| links.dotted_owner_handler(links.cx.name(handler)).is_none());
    assert!(["Web.Club.gone", "Cup.Club.index", "web.Club.index", "Web.Club.Index", "index"].into_iter().all(none));
}

#[test]
fn a_handler_is_read_with_the_names_of_the_function_around_the_route() {
    let club = class("Server", [20, 50], &[function("routes", [25, 40], "")], "");
    let holds = fields(&[&functions(&[function("open", [10, 45], ""), function("shut", [29, 44], "")]), &classes(&[club])]);
    let by =
        |registrar, strategy| Project::of([(ROUTES, holds.clone()), (CLUB, String::new())]).means("s.clubs.List", (registrar, CLUB, "Clubs.List", 7, strategy));
    assert_eq!(by("Server.routes", Direct).handler("s.clubs.List", ""), [""; 0], "of two that are as long the first one is asked, and methods come last");
    assert_eq!(by("shut", Direct).handler("s.clubs.List", "").len(), 1);
    assert_eq!(by("shut", Direct).handler("s.clubs.List", r#""line":42"#), ["src/club.ts Clubs.List:7 Direct Inferred"]);
    assert_eq!(by("Server.routes", Direct).handler("s.clubs.List", r#""line":26"#), ["src/club.ts Clubs.List:7 Direct Inferred"]);
    for strategy in [UniqueGlobal, UniqueGlobalBlind] {
        assert_eq!(by("open", strategy).handler("s.clubs.List", r#""line":12"#), [""; 0], "a last name says nothing");
    }
    assert_eq!(by("open", Direct).handler("s.clubs.List", r#""line":60"#), [""; 0], "no function is around it");
    let one = Project::of([(ROUTES, holds), (CLUB, String::new())]).means("List", ("open", CLUB, "List", 7, Direct));
    assert_eq!(one.handler("List", r#""line":12"#), [""; 0], "a name without a point is none of those");
}

#[test]
fn what_is_behind_the_last_mark_is_the_name() {
    let project = || Project::of([(ROUTES, String::new()), (CLUB, functions(&[function("list", [4, 5], &list("calls", &[call("rest", 4, "")]))]))]);
    assert_eq!(project().handler("list", ""), ["src/club.ts list:4 RouteScan Ambiguous"]);
    assert_eq!(project().handler("h.list", ""), [""; 0], "`h` is asked for as a class, and nothing of the file is called so");
    let own = |path, handler| Project::of([(ROUTES, String::new()), (path, named_functions(&["list"]))]).handler(handler, "");
    assert_eq!([own("src/h.ts", "h.list"), own("src/h.ts", "h#list"), own("src/h.ts", "x.h#list")].map(|links| links.len()), [1; 3]);
}
