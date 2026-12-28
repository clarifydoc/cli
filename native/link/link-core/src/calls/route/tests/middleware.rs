use super::*;
use crate::tests::functions;
use std::cell::RefCell;
use SymbolLinkStrategy::{Direct, ImportFile, UniqueGlobal, UniqueGlobalBlind};

const CLUB: &str = "src/club.ts";

/// The link of the middleware `name`, for a route on line 30.
fn through(project: &Project, name: &str, at_line: bool) -> Vec<String> {
    project.ask(r#""handler":null"#, |links| told(links.cx, links.middleware_link(links.file, links.cx.name(name), at_line)))
}

fn nested() -> String {
    functions(&[function("build", [50, 60], ""), function("signIn", [51, 52], r#""column":3"#)])
}

#[test]
fn a_middleware_is_what_a_handler_of_the_name_would_be() {
    let project = Project::of([(ROUTES, String::new()), (CLUB, String::new())]).means("signIn", (ROUTE, CLUB, "signIn", 4, UniqueGlobal));
    assert_eq!(through(&project, "signIn", true), ["src/club.ts signIn:4 UniqueGlobal Inferred"], "without an import a guess is taken");
    assert_eq!(through(&project, "other", true), [""; 0]);
}

#[test]
fn a_nested_namesake_is_one_only_where_the_route_sees_it() {
    let of = |file: String, symbol| Project::of([(ROUTES, file)]).means("signIn", (ROUTE, ROUTES, symbol, 51, Direct));
    let near = of(nested().replace("50", "20").replace("51", "21").replace("[52", "[22"), "signIn");
    assert_eq!(through(&near, "signIn", true), ["src/routes.ts signIn:51 Direct Inferred"], "the link is of no function of the file");
    let far = of(nested(), "signIn");
    assert_eq!(through(&far, "signIn", true), ["src/routes.ts signIn:51 Direct Inferred"]);
    far.ask(r#""handler":null"#, |links| {
        let link = |at_line| links.middleware_link(links.file, links.cx.name("signIn"), at_line).unwrap().unwrap();
        assert_eq!([link(true), link(false)].map(|link| link.target_column), [3, 9].map(model::Num::new), "a mount does not state its line");
    });
    let called = fields(&[&nested(), r#""moduleNames":[{"name":"signIn","line":2}]"#, &importing("./views", "signIn", r#""isType":true"#)]);
    let gone = of(called.replace("\"name\":\"build\"", "\"calls\":[{\"name\":\"rest\",\"line\":30,\"kind\":\"internal\"}],\"name\":\"build\""), "signIn");
    assert_eq!([through(&gone, "signIn", true).len(), through(&gone, "signIn", false).len()], [0, 1]);
}

#[test]
fn an_import_says_more_than_a_guess() {
    let bound = || importing("./auth", "auth", "");
    let project = || Project::of([(ROUTES, bound()), (CLUB, String::new())]);
    let blind = |strategy| project().means("auth.signIn", (ROUTE, CLUB, "Cup.signIn", 4, strategy));
    assert_eq!(through(&blind(UniqueGlobal), "auth.signIn", true), [""; 0]);
    assert_eq!(through(&blind(UniqueGlobalBlind), "auth.signIn", true), [""; 0]);
    assert_eq!(through(&blind(Direct), "auth.signIn", true), ["src/club.ts Cup.signIn:4 Direct Inferred"]);
    let read = blind(Direct).means(">auth.signIn", (ROUTE, CLUB, "signIn", 7, ImportFile));
    assert_eq!(through(&read, "auth.signIn", true), ["src/club.ts signIn:7 ImportFile Inferred"], "what the import leads to is first");
    let of_type = Project::of([(ROUTES, importing("./auth", "auth", r#""isType":true"#)), (CLUB, String::new())]);
    let of_type = of_type.means("auth.signIn", (ROUTE, CLUB, "Cup.signIn", 4, UniqueGlobal));
    assert_eq!(through(&of_type, "auth.signIn", true).len(), 1, "an import of a type binds no function");
}

#[test]
fn an_import_of_the_function_binds_the_name_that_it_gives_and_not_the_one_it_renames() {
    let own = import("./cup", r#""specifiers":["cupAuth","auth"],"aliases":{"cupAuth":"auth"},"scope":{"line":20,"endLine":40}"#);
    let bound = imports(&[import("./auth", r#""specifiers":["auth"]"#), own]);
    let through = |name: &str| {
        Project::of([(ROUTES, bound.clone())]).ask(r#""handler":null"#, |links| {
            let (cx, asked) = (links.cx, RefCell::<Vec<String>>::default());
            let resolve: super::super::Resolve = &|site| {
                asked.borrow_mut().extend(site.target.map(|source| cx.run.texts.get(source).to_owned()));
                Ok(None)
            };
            RouteLinks { resolve, ..links }.middleware_link(links.file, cx.name(name), true).unwrap();
            asked.take()
        })
    };
    assert_eq!([through("auth"), through("cupAuth")], [["./auth"], ["./cup"]]);
}
