use super::*;
use crate::tests::{call, class, classes, params, typed};
use SymbolLinkStrategy::Direct;

const CLUB: &str = "src/club.ts";
const CUP: &str = "src/cup.ts";

/// `Rest` with the handler `byId` around the route, which makes these calls.
fn rest(calls: &[&str], more: &str) -> String {
    let rows: Vec<String> = (31..).zip(calls).map(|(line, name)| call(name, line, "")).collect();
    let methods = [function("byId", [29, 40], &list("calls", &rows)), function("find", [41, 42], ""), function("save", [43, 44], "")];
    classes(&[class("Rest", [20, 50], &methods, more)])
}

fn overriding(project: &Project, owner: &str, handler: &str) -> Vec<String> {
    project.ask(r#""handler":null"#, |links| told(links.cx, links.owner_override_links(links.cx.name(owner), links.cx.name(handler))))
}

fn club(methods: &[&str], more: &str) -> String {
    let methods: Vec<String> = (3..).zip(methods).map(|(line, name)| function(name, [line, line], "")).collect();
    classes(&[class("Club", [2, 19], &methods, &fields(&[r#""extends":"Rest""#, more]))])
}

/// What stands before a member of the object itself.
const WORDS: &str = r#""ownObjectWords":{"methods":["this","self","base"],"fields":["this"]}"#;

const BODY: &str = "src/club.ts Club:2 RouteOverride Inferred";

#[test]
fn the_class_of_a_route_gives_what_it_overrides() {
    let calls = rest(&["this.find", "save", "self.byId", "base.save", "kit.find", "rest"], "");
    let project = Project { stated: WORDS, ..Project::of([(ROUTES, calls), (CLUB, club(&["find", "byId", "rest"], ""))]) };
    assert_eq!(overriding(&project, "Club", "Rest.byId"), [BODY, "src/club.ts Club.find:3 RouteOverride Inferred"]);
    assert_eq!(overriding(&project, "Club", "Rest#byId").len(), 2);
    project.ask(r#""handler":null"#, |links| {
        let made = links.owner_override_links(links.cx.name("Club"), links.cx.name("byId")).unwrap();
        assert_eq!(made.iter().map(|link| link.source_line).collect::<Vec<_>>(), [30, 31], "that of the route, and that of the call");
        assert!(made.iter().all(|link| link.target_column.is_none() && link.type_args.is_none()));
    });
    assert_eq!(overriding(&project, "Cup", "byId"), [""; 0], "no class of the name");
}

#[test]
fn of_two_methods_of_the_name_the_one_around_the_route_handles_it() {
    let by_id = |span: [u32; 2], name: &str| function("byId", span, &list("calls", &[call(name, span[0], "")]));
    let host = |spans: [[u32; 2]; 2]| {
        let methods = [by_id(spans[0], "find"), by_id(spans[1], "save"), function("find", [41, 42], ""), function("save", [43, 44], "")];
        let project = Project::of([(ROUTES, classes(&[class("Rest", [20, 50], &methods, "")])), (CLUB, club(&["find", "save"], ""))]);
        overriding(&project, "Club", "byId").pop().unwrap()
    };
    assert_eq!(host([[21, 25], [30, 35]]), "src/club.ts Club.save:4 RouteOverride Inferred");
    assert_eq!(host([[21, 25], [31, 35]]), "src/club.ts Club.find:3 RouteOverride Inferred", "none is, so the first");
}

#[test]
fn a_handler_of_the_framework_leaves_the_body_of_the_class() {
    let of = |own: String, files: [(&'static str, String); 1]| {
        let [file] = files;
        overriding(&Project::of([(ROUTES, own), file]), "Club", "create")
    };
    assert_eq!(of(String::new(), [(CLUB, club(&["find"], ""))]), [BODY]);
    assert_eq!(of(String::new(), [(CLUB, club(&["create"], ""))]), [""; 0], "the class declares the handler");
    let base = class("Base", [21, 29], &[function("create", [22, 23], "")], "");
    let inherits = classes(&[class("Club", [2, 19], &[], r#""extends":"Base""#), base]);
    assert_eq!(of(String::new(), [(CLUB, inherits)]), [""; 0], "and so does its base");
    let two = Project::of([(ROUTES, String::new()), (CLUB, club(&[], "")), (CUP, club(&[], ""))]);
    assert_eq!(overriding(&two, "Club", "create"), [""; 0], "two classes of the name");
}

#[test]
fn a_field_that_the_class_hands_its_base_has_the_type_it_hands() {
    let fields_of_rest = r#""fieldValues":{"_kits":"${kits}"}"#;
    let build = function("constructor", [21, 22], &fields(&[r#""isConstructor":true"#, &params(&[typed("kits", "Store<T>")])]));
    let host = |call_name: &str| {
        let by_id = function("byId", [29, 40], &list("calls", &[call(call_name, 31, "")]));
        classes(&[class("Rest", [20, 50], &[build.clone(), by_id], fields_of_rest)])
    };
    let own = function("constructor", [3, 4], &fields(&[r#""isConstructor":true"#, &params(&[typed("store", "KitStore")])]));
    let club = |base: &str| classes(&[class("Club", [2, 19], std::slice::from_ref(&own), &format!(r#""extends":"{base}","superArgs":["${{store}}"]"#))]);
    let project = |call_name: &'static str, base: &str| {
        let files = [(ROUTES, host(call_name)), (CLUB, club(base)), (CUP, String::new())];
        Project { stated: WORDS, ..Project::of(files) }.means(call_name, (ROUTE, CUP, "KitStore.all", 6, Direct))
    };
    let linked = [BODY, "src/cup.ts KitStore.all:6 RouteOverride Inferred"];
    for (call_name, base) in [("this._kits.all", "Rest"), ("_kits.all", "Rest<Kit>")] {
        assert_eq!(overriding(&project(call_name, base), "Club", "byId"), linked);
    }
    assert_eq!(overriding(&project("this._kits.all", "Base"), "Club", "byId"), [BODY], "it hands the field to another class");
    assert_eq!(overriding(&project("this._kits.cup.all", "Rest"), "Club", "byId"), [BODY], "a longer chain is of another object");
    assert_eq!(overriding(&project("base._kits.all", "Rest"), "Club", "byId"), [BODY], "a word that stands before methods only");
    assert_eq!(overriding(&project("this._cars.all", "Rest"), "Club", "byId"), [BODY], "a field that is not handed on");
}

#[test]
fn the_question_for_a_handed_field_is_read_in_the_file_of_the_class() {
    let own = |params: String| function("constructor", [3, 4], &fields(&[r#""isConstructor":true"#, &params]));
    let build = own(params(&[typed("kits", "Store<T>")])).replace("\"line\":3,\"endLine\":4", "\"line\":21,\"endLine\":22");
    let by_id = function("byId", [29, 40], &list("calls", &[call("_kits.all", 31, "")]));
    let host = classes(&[class("Rest", [20, 50], &[build, by_id], r#""fieldValues":{"_kits":"${kits}"}"#)]);
    let of_club = classes(&[class("Club", [2, 19], &[own(params(&[typed("store", "Store<Kit>")]))], r#""extends":"Rest","superArgs":["${store}"]"#)]);
    let store = classes(&[class("Store", [2, 9], &[function("all", [3, 4], "")], r#""typeParameters":["T"]"#)]);
    let files = [(ROUTES, host.as_str()), (CLUB, &of_club), (CUP, &store)];
    let first = fields(&[&host, r#""routes":[{"httpMethod":"GET","path":"/clubs","middleware":[],"calls":[],"line":30,"kind":"api","handler":null}]"#]);
    let files = [(files[0].0, first.as_str()), files[1], files[2]];
    crate::tests::with_run(Given { files: &files, language: "typescript", ..Given::default() }, |cx| {
        let asked = std::cell::RefCell::new(Vec::new());
        let resolve: super::super::Resolve = &|site| {
            let texts = &cx.run.texts;
            asked.borrow_mut().push((texts.get(site.receiver_type.unwrap()).to_owned(), cx.caches.calls.receiver_written_in.get()));
            Ok(Some(cx.call_link(site, (cx.file_of(CUP), cx.name("Store.all"), 3), Confidence::Extracted, Direct)))
        };
        let file = cx.file_of(ROUTES);
        let route = &cx.run.analysis(file).routes.of(cx.run.model())[0];
        let links = RouteLinks { cx, resolve, file, route, symbol: cx.name(ROUTE) };
        let made = links.owner_override_links(cx.name("Club"), cx.name("byId")).unwrap();
        assert_eq!(asked.take(), [("Store<Kit>".to_owned(), Some(cx.file_of(CLUB)))]);
        assert_eq!((made[1].confidence, made[1].source_line), (Some(Confidence::Extracted), 31));
        assert!(made[1].type_args.is_some() && cx.caches.calls.nothing_is_open());
    });
}

/// The calls of the inherited handler that reach what the class of the route overrides.
fn own_calls(stated: &'static str, calls: &[&str]) -> usize {
    let project = Project { stated, ..Project::of([(ROUTES, rest(calls, "")), (CLUB, club(&["find", "save"], ""))]) };
    overriding(&project, "Club", "byId").len() - 1
}

#[test]
fn a_language_says_what_stands_before_a_member_of_the_object_itself() {
    let mine = r#""ownObjectWords":{"methods":["mine","base"],"fields":["mine"]}"#;
    let own = |name: &str| own_calls(mine, &[name]) == 1;
    assert_eq!(["find", "mine.find", "base.find"].map(own), [true; 3]);
    assert_eq!(["this.find", "minefind", "mine", "mine.", "kit.find", "mine.kit.find", "mine.base.find", ""].map(own), [false; 8]);
    assert_eq!(["find", "this.find", "self.find", "base.find"].map(|name| own_calls("", &[name])), [1, 0, 0, 0], "a language without a word");
}
