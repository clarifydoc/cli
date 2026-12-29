use crate::tests::{borrowed, calls, class, classes, fields, function, functions, import, importing, imports, list, with_run, Given, BY_PATH, PATH_HOOKS};
use crate::{Cx, Link};
use link_api::Hooks;
use model::{Confidence, SymbolLinkRelation, SymbolLinkStrategy};

/// A member that says `home/` is for the files whose path starts so.
static HOOKS: Hooks = Hooks { sees_restricted_member: Some(|_, module, from, imports| imports.path(from).starts_with(module)), ..PATH_HOOKS };

const SCOPED: &str = r#""has":{"importedFile":true,"seesRestrictedMember":true},"pathCallTypesNeedScope":{"separator":"::","selfTypes":["Self"]}"#;
const HOME: &str = r#""restrictedTo":"home/""#;

/// Where a link ends: the file, the name, the line.
type End = (String, String, u32);

fn end(cx: Cx, link: Link) -> End {
    (cx.run.path(link.target_file).to_owned(), cx.run.texts.get(link.target_symbol).to_owned(), link.target_line)
}

fn at(file: &str, name: &str, line: u32) -> Option<End> {
    Some((file.to_owned(), name.to_owned(), line))
}

/// The call on line 5 of `play` in a file with these imports.
fn playing(name: &str, call: &str, sources: &[&str]) -> String {
    fields(&[&functions(&[function("play", [1, 9], &calls(name, 5, call))]), &importing(sources)])
}

#[test]
fn a_link_moves_to_the_constructor_in_its_file() {
    with_run(Given { files: &[("club.go", &playing("Kit", "", &[]))], ..Given::default() }, |cx| {
        let site = cx.site("club.go", "play", 5);
        let link = cx.call_link(site, (site.file, cx.name("Kit"), 20), Confidence::Inferred, SymbolLinkStrategy::Direct);
        let moved = cx.on_constructor(link, cx.name("Kit"), (cx.name("init"), 22));
        let (strategy, relation) = (SymbolLinkStrategy::Constructor, SymbolLinkRelation::Instantiates);
        assert_eq!(moved, Link { target_symbol: cx.name("Kit.init"), target_line: 22, strategy, relation, ..link });
    });
}

#[test]
fn a_class_that_a_function_declares_is_that_of_the_innermost_one_around_the_line() {
    let functions = [function("play", [1, 40], ""), function("rest", [10, 20], "")];
    let kit = |line, more: &str| class("Kit", [line, line + 1], &[], more);
    let rows = [kit(2, ""), kit(11, ""), kit(14, ""), kit(17, r#""extension":true"#), class("Bus.Kit", [30, 31], &[], ""), kit(50, "")];
    let held = fields(&[&list("functions", &functions), &classes(&rows)]);
    with_run(Given { files: &[("club.go", &held)], ..Given::default() }, |cx| {
        let on = |leaf: &str, line| {
            let file = cx.file_of("club.go");
            let class = cx.twins(file).function_local_class(cx.run, cx.name(leaf), line);
            class.map(|class| cx.run.analysis(file).classes.of(cx.run.model())[class as usize].line)
        };
        assert_eq!([on("Kit", 12), on("Kit", 30), on("Kit", 45), on("Bus.Kit", 35), on("Bus", 12)], [Some(11), Some(2), None, Some(30), None]);
    });
}

/// What becomes of a link to `Kit.warm` of `home/kit.go`, line 2, or to the name and the line that `link` states.
struct Hidden<'a> {
    name: &'a str,
    call: &'a str,
    stated: &'a str,
    sources: &'a [&'a str],
    /// The rows of the class that hides its member, and of two more that the project has under that name.
    home: String,
    others: [String; 2],
    link: (&'a str, u32),
}

fn kit(line: u32, more: &str) -> String {
    class("Kit", [line, line + 5], &[function("warm", [line + 1, line + 2], more)], "")
}

impl Default for Hidden<'_> {
    fn default() -> Self {
        let sources = &["away.go", "cup.go"];
        Hidden { name: "kit.warm", call: "", stated: SCOPED, sources, home: kit(1, HOME), others: [kit(11, ""), String::new()], link: ("Kit.warm", 2) }
    }
}

impl Hidden<'_> {
    fn end(self) -> Option<End> {
        let [away, cup] = self.others.map(|rows| classes(&[rows]));
        let files = [("play.go", playing(self.name, self.call, self.sources)), ("home/kit.go", classes(&[self.home])), ("away.go", away), ("cup.go", cup)];
        with_run(Given { hooks: &HOOKS, stated: self.stated, files: &borrowed(&files), ..Given::default() }, |cx| {
            let site = cx.site("play.go", "play", 5);
            let (name, line) = self.link;
            let link = cx.call_link(site, (cx.file_of("home/kit.go"), cx.name(name), line), Confidence::Extracted, SymbolLinkStrategy::Direct);
            let settled = cx.off_hidden_member(site, link).unwrap()?;
            assert_eq!(settled.confidence, Some(if settled == link { Confidence::Extracted } else { Confidence::Inferred }));
            Some(end(cx, settled))
        })
    }
}

#[test]
fn a_link_to_a_member_that_is_kept_from_the_caller_goes_to_the_open_one_of_the_name() {
    assert_eq!(Hidden::default().end(), at("away.go", "Kit.warm", 12));
    let kept = at("home/kit.go", "Kit.warm", 2);
    assert_eq!(Hidden { home: kit(1, ""), ..Hidden::default() }.end(), kept, "it is open");
    assert_eq!(Hidden { home: kit(1, r#""restrictedTo":"play""#), ..Hidden::default() }.end(), kept, "it is open to this file");
    let nothing = |hidden: Hidden, why: &str| assert_eq!(hidden.end(), None, "{why}");
    nothing(Hidden { others: [kit(11, HOME), String::new()], ..Hidden::default() }, "the other one is kept from it too");
    nothing(Hidden { others: [kit(11, ""), kit(21, "")], ..Hidden::default() }, "two are open");
    nothing(Hidden { others: [class("Kit", [11, 19], &[], ""), String::new()], ..Hidden::default() }, "the other one has no such member");
    nothing(Hidden { sources: &[], ..Hidden::default() }, "the caller does not have the other type");
    nothing(Hidden { name: "warm", ..Hidden::default() }, "a bare call states no type");
    let stated = r#""has":{"importedFile":true,"seesRestrictedMember":true}"#;
    nothing(Hidden { stated, ..Hidden::default() }, "the language has no scope of types to ask");
}

#[test]
fn a_path_that_names_another_member_than_the_hidden_one_says_nothing_of_it() {
    let by_path = |name: &str| Hidden { name, call: r#""receiverType":"Kit""#, ..Hidden::default() }.end();
    assert_eq!(by_path("Kit.warm"), at("away.go", "Kit.warm", 12));
    assert_eq!(by_path("Kit.new"), None);
    assert_eq!(by_path("kit.warm"), at("away.go", "Kit.warm", 12), "a value of the type is no path");
}

#[test]
fn a_link_to_a_hidden_member_of_a_nested_type_has_no_other() {
    let bag = class("Kit.Bag", [2, 5], &[function("warm", [3, 4], HOME)], "");
    let home = [class("Kit", [1, 6], &[], ""), bag].join(",");
    assert_eq!(Hidden { home, link: ("Kit.Bag.warm", 3), ..Hidden::default() }.end(), None);
}

#[test]
fn a_link_to_the_open_member_of_a_second_type_of_the_name_stays() {
    // The table answers for the member of an instance, which the second type has.
    let on = |first: &str, line| {
        let of_class = fields(&[r#""classLevel":true"#, first]);
        Hidden { home: [kit(1, &of_class), kit(11, HOME)].join(","), link: ("Kit.warm", line), ..Hidden::default() }.end()
    };
    let away = at("away.go", "Kit.warm", 12);
    assert_eq!(on("", 2), at("home/kit.go", "Kit.warm", 2));
    assert_eq!((on(HOME, 2), on("", 3), on("", 12)), (away.clone(), away.clone(), away));
}

/// Two tables that each nest an `Entry` with a member, and one that builds itself.
fn tables() -> String {
    let entry = |line: u32| class("Entry", [line, line + 2], &[function("show", [line + 1, line + 1], "")], "");
    let rows = classes(&[class("HomeTable", [1, 9], &[], ""), entry(2), class("AwayTable", [11, 19], &[], ""), entry(12)]);
    fields(&[r#""packageName":"cup.table""#, &rows])
}

/// Where a link that stands on the last `Entry`, or on its member, goes for a call of that name.
fn on_twin(name: &str, call: &str, on: (&str, u32), imported: &str) -> Option<End> {
    let play = fields(&[&functions(&[function("play", [21, 29], &calls(name, 25, call))]), imported]);
    let files = [("play.go", play), ("table.go", tables())];
    let given = Given { hooks: &PATH_HOOKS, stated: &[BY_PATH, r#""twinClassesByOwner":true"#].join(","), files: &borrowed(&files), ..Given::default() };
    with_run(given, |cx| {
        let site = cx.site("play.go", "play", 25);
        let link = cx.call_link(site, (cx.file_of("table.go"), cx.name(on.0), on.1), Confidence::Inferred, SymbolLinkStrategy::Direct);
        Some(end(cx, cx.onto_written_twin(site, link).unwrap()))
    })
}

#[test]
fn a_link_goes_to_the_twin_that_the_path_of_the_call_names() {
    let from_table = importing(&["table.go"]);
    let to = |name: &str, on: (&str, u32)| on_twin(name, "", on, &from_table);
    assert_eq!(to("HomeTable.Entry", ("Entry", 12)), at("table.go", "Entry", 2));
    assert_eq!(to("AwayTable.Entry", ("Entry", 12)), at("table.go", "Entry", 12));
    assert_eq!(to("HomeTable.Entry[Int]", ("Entry", 12)), at("table.go", "Entry", 2), "what is in brackets says no class");
    let show = to("HomeTable.Entry.show", ("Entry.show", 13)).unwrap();
    assert_eq!((show.1.starts_with("Entry"), show.2), (true, 3));
    assert_eq!(to("entry.show", ("Entry.show", 13)), at("table.go", "Entry.show", 13), "it says nothing of the class of `entry`");
    assert_eq!(to("HomeTable.Entry().show", ("Entry.show", 13)), at("table.go", "Entry.show", 13), "no path");
    assert_eq!(to("HomeTable.Entry.hide", ("Entry.hide", 13)), at("table.go", "Entry.hide", 13), "it has no such member");
    assert_eq!(to("HomeTable.play", ("HomeTable.play", 3)), at("table.go", "HomeTable.play", 3), "declared once");
}

#[test]
fn a_receiver_type_names_the_twin_of_a_member() {
    let from_table = importing(&["table.go"]);
    let typed = |receiver: &str| on_twin("entry.show", &format!(r#""receiverType":"{receiver}""#), ("Entry.show", 13), &from_table).unwrap().2;
    assert_eq!([typed("HomeTable.Entry"), typed("AwayTable.Entry"), typed("Badge")], [3, 13, 13]);
}

#[test]
fn an_import_that_renames_a_twin_names_it() {
    let renamed = imports(&[import("cup.table.HomeTable", r#""specifiers":["Row"],"aliases":{"Row":"Entry"}"#)]);
    let of = |name: &str| on_twin(name, "", ("Entry", 12), &renamed).unwrap().2;
    assert_eq!((of("Row"), of("Seat"), of("AwayTable.Row")), (2, 12, 12));
}

/// `Outcome`, `Outcome<T>` with a constructor of its own, and a class that is declared once.
fn outcomes() -> String {
    let won = |line: u32| function("Won", [line, line], r#""isStatic":true"#);
    let one = class("Outcome", [5, 9], &[won(6), function("constructor", [7, 8], "")], r#""typeParameters":["T"]"#);
    classes(&[class("Outcome", [1, 3], &[won(2)], ""), one])
}

const COUNTED: &str = r#""has":{"importedFile":true},"typeParameterCountNamesClass":true"#;

/// Where a link that stands on `on` of the file goes for that call, and how sure it is then.
fn counted(name: &str, call: &str, on: (&str, &str, u32), strategy: SymbolLinkStrategy, files: &[(&str, &str)]) -> (Option<End>, Option<Confidence>) {
    let play = playing(name, call, &["outcome.go"]);
    let files = [&[("play.go", play.as_str())], files].concat();
    with_run(Given { hooks: &PATH_HOOKS, stated: COUNTED, files: &files, ..Given::default() }, |cx| {
        let site = cx.site("play.go", "play", 5);
        let link = cx.call_link(site, (cx.file_of(on.0), cx.name(on.1), on.2), Confidence::Extracted, strategy);
        let settled = cx.onto_written_twin(site, link).unwrap();
        (Some(end(cx, settled)), settled.confidence)
    })
}

#[test]
fn a_link_goes_to_the_class_of_as_many_type_arguments() {
    let held = outcomes();
    let files = [("outcome.go", held.as_str())];
    let to = |name: &str, on: (&str, u32), strategy| counted(name, "", ("outcome.go", on.0, on.1), strategy, &files).0.unwrap().2;
    let direct = SymbolLinkStrategy::Direct;
    assert_eq!(to("Outcome<Club>.Won", ("Outcome.Won", 2), direct), 6);
    assert_eq!(to("Outcome.Won", ("Outcome.Won", 6), direct), 2);
    assert_eq!(to("Outcome.Won", ("Outcome.Won", 2), direct), 2, "it is there");
    assert_eq!(to("Outcome<Club>.Lost", ("Outcome.Lost", 2), direct), 2, "the class lacks the member");
    assert_eq!(to("new Outcome<Club>", ("Outcome", 1), direct), 7, "the constructor that it states");
    assert_eq!(to("new Outcome", ("Outcome", 5), direct), 1, "the class itself, which states none");
    assert_eq!(to("Find<Outcome<Club>>", ("Outcome", 1), SymbolLinkStrategy::TypeArgument), 7);
    assert_eq!(to("Find<Outcome>", ("Outcome", 5), SymbolLinkStrategy::TypeArgument), 1);
}

#[test]
fn a_receiver_type_says_no_number_of_type_arguments() {
    let held = outcomes();
    let on = ("outcome.go", "Outcome.Won", 2);
    let of = |call: &str| counted("Outcome<Club>.Won", call, on, SymbolLinkStrategy::Direct, &[("outcome.go", &held)]).0.unwrap().2;
    assert_eq!([of(""), of(r#""receiverType":"Outcome""#)], [6, 2]);
}

#[test]
fn a_class_of_another_file_is_less_sure_than_the_namesake_of_the_file() {
    let own = classes(&[class("Outcome", [11, 19], &[], "")]);
    let play = fields(&[&functions(&[function("play", [1, 9], &calls("new Outcome<Club>", 5, ""))]), &importing(&["outcome.go"]), &own]);
    let held = classes(&[class("Outcome", [5, 9], &[], r#""typeParameters":["T"]"#)]);
    with_run(Given { hooks: &PATH_HOOKS, stated: COUNTED, files: &[("play.go", &play), ("outcome.go", &held)], ..Given::default() }, |cx| {
        let site = cx.site("play.go", "play", 5);
        let from = |file: &str, line| {
            let link = cx.call_link(site, (cx.file_of(file), cx.name("Outcome"), line), Confidence::Extracted, SymbolLinkStrategy::Direct);
            let settled = cx.onto_written_twin(site, link).unwrap();
            (end(cx, settled), settled.confidence)
        };
        let there = at("outcome.go", "Outcome", 5).unwrap();
        assert_eq!(from("play.go", 11), (there.clone(), Some(Confidence::Inferred)));
        assert_eq!(from("outcome.go", 5), (there, Some(Confidence::Extracted)));
    });
}

/// Where a link to the type `Club` on line 11 goes, in a file with these classes and functions; the call as it is stated.
fn built(call: &str, rows: &[String], functions: &[String], more: &str) -> Option<(End, SymbolLinkRelation)> {
    let club = fields(&[&classes(rows), &list("functions", functions), more]);
    let files = [("play.go", playing("Club", call, &[])), ("away/club.go", club)];
    with_run(Given { hooks: &HOOKS, stated: SCOPED, files: &borrowed(&files), ..Given::default() }, |cx| {
        let site = cx.site("play.go", "play", 5);
        let link = cx.call_link(site, (cx.file_of("away/club.go"), cx.name("Club"), 11), Confidence::Extracted, SymbolLinkStrategy::Constructor);
        cx.on_built_type(site, link).unwrap().map(|link| (end(cx, link), link.relation))
    })
}

#[test]
fn a_link_leaves_a_type_that_no_call_builds() {
    let club = |line: u32, more: &str| class("Club", [line, line + 2], &[], more);
    let unbuilt = club(11, r#""callBuilds":false"#);
    let make = |more: &str| function("Club", [30, 32], more);
    let line = |to: Option<(End, SymbolLinkRelation)>| to.map(|(end, _)| end.2);
    let alone = std::slice::from_ref(&unbuilt);
    assert_eq!(line(built("", &[club(11, "")], &[make("")], "")), Some(11), "a call builds it");
    assert_eq!(line(built(r#""construction":"literal""#, alone, &[make("")], "")), Some(11), "a literal is no call");
    assert_eq!(line(built("", &[unbuilt.clone(), club(21, "")], &[make("")], "")), Some(21), "the twin of another build");
    assert_eq!(line(built("", &[unbuilt.clone(), club(21, r#""extension":true"#)], &[], "")), None, "a part is no twin");
    let (end, relation) = built("", alone, &[make("")], "").unwrap();
    assert_eq!((end.2, relation), (30, SymbolLinkRelation::Calls), "the function beside it");
    assert_eq!(built("", alone, &[make(HOME)], ""), None, "it is kept from the caller");
    assert_eq!(line(built("", alone, &[make(""), function("Club", [40, 41], HOME)], "")), Some(30));
    assert_eq!(built("", alone, &[], ""), None, "it means something else there");
}
