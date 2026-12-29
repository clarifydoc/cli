use super::*;
use crate::own_value;
use link_api::Stop;
use model::{Confidence, SymbolLinkRelation};

const JAVA: &[Language] = &[Language::Java, Language::Kotlin];

const CLUB: &str = r#""functions":[{"name":"<setup>","line":1},{"name":"play","line":2},{"name":"play","line":3}],
    "classes":[{"name":"Club","line":4,"methods":[{"name":"train","line":5}]},{"name":"Kit","line":7,"methods":[]}],
    "imports":[{"source":"league.Cup","specifiers":["Cup"],"line":1,"aliases":{"Cup":"Trophy"}}]"#;
const KIT: &str = r#""functions":[{"name":"wash","line":1}],"classes":[{"name":"Kit","line":2,"methods":[]},{"name":"KIT","line":4,"methods":[]}]"#;

fn asked<T>(ask: impl FnOnce(&DispatchCx) -> T) -> T {
    without_linker(&[["Club.java", "java", CLUB], ["Kit.kt", "kotlin", KIT], ["kit.go", "go", KIT]], JAVA, ask)
}

#[test]
fn a_function_and_a_class_of_a_file_by_name() {
    asked(|cx| {
        let run = cx.run;
        let [club, kit] = ["Club.java", "Kit.kt"].map(|path| run.analysis(run.file(path).unwrap()));
        let line = |name: &str| function_named(run, club, run.texts.keep(name)).map(|function| function.line);
        assert_eq!([line("play"), line("train"), line("lost")], [Some(2), None, None], "the first one, and no method");
        assert_eq!([club, kit].map(|file| setup_of(run, file).map(|function| function.line)), [Some(1), None]);
        let class = |name: &str| class_named(run, club, run.texts.keep(name)).map(|class| class.line);
        assert_eq!([class("Kit"), class("Cup")], [Some(7), None]);
    });
}

#[test]
fn the_classes_by_a_key_in_the_order_of_the_files() {
    asked(|cx| {
        let run = cx.run;
        let show = |found: &[ClassAt]| found.iter().map(|at| format!("{}:{}", run.path(at.file), at.class(run).line)).collect::<Vec<_>>();
        let classes = Classes::of(cx);
        assert_eq!(show(classes.written(run, "Kit")), ["Club.java:7", "Kit.kt:2"], "the resolver does not see the third file");
        assert_eq!(show(classes.named(run.texts.keep("KIT"))), ["Kit.kt:4"]);
        assert!(classes.written(run, "Cup").is_empty());
        assert!(Rc::ptr_eq(&classes, &Classes::of(cx)));
        assert_eq!(each_class(cx).count(), 4);

        let small = Classes::by(cx, |file, class| {
            let name = run.texts.get(run.class_name(class));
            (file.language == Language::Kotlin).then(|| run.texts.keep(&name.to_lowercase()))
        });
        assert_eq!(show(small.written(run, "kit")), ["Kit.kt:2", "Kit.kt:4"]);
        assert!(small.written(run, "Kit").is_empty());
    });
}

#[test]
fn an_end_of_a_link_and_the_ways_between_two() {
    asked(|cx| {
        let (run, file) = (cx.run, cx.run.file("Club.java").unwrap());
        let ends: Vec<_> = functions_of(run, run.analysis(file)).map(|(class, function)| Spot::of_method(run, file, class, function)).collect();
        let [_, play, again, train] = ends[..] else { panic!("four functions") };
        assert_eq!((run.texts.get(play.symbol), play.line), ("play", 2));
        assert_eq!((run.texts.get(train.symbol), train.line), ("Club.train", 5));
        assert_eq!(train.at(6), Spot { line: 6, ..train });

        let link = |source, target| DispatchLink::between(source, play.symbol, target, Confidence::Inferred);
        let stated = link(play, train).by_text();
        assert_eq!((stated.by_text, stated.relation), (true, Some(SymbolLinkRelation::Dispatch)));
        assert_eq!(DispatchLink { by_text: false, relation: None, ..stated }, link(play, train), "nothing else changes");

        let mut ways = Ways::default();
        for (source, target) in [(play, train), (again, train.at(9)), (train, play)] {
            ways.add(link(source, target));
        }
        assert_eq!(ways.into_links(), [link(play, train), link(train, play)], "the first line stays");
    });
}

#[test]
fn a_value_at_a_key_is_one_of_the_facts() {
    asked(|cx| {
        let (run, file) = (cx.run, cx.run.file("Club.java").unwrap());
        let aliases = run.imports_of(file)[0].aliases(run.model());
        let own = |key: &str| own_value(run, aliases, key).map(|value| run.text(value));
        assert_eq!([own("Cup"), own("Trophy"), own("toString"), own("play")], [Some("Trophy"), None, None, None]);
        assert_eq!(run.at_key(aliases, run.texts.keep("Cup")).map(|value| run.text(*value)), Some("Trophy"));
        assert_eq!(run.at_key(aliases, run.texts.keep("lost")), None, "a text that no fact has");
        assert_eq!(own_value::<Str>(run, None, "Cup"), None);
    });
}

#[test]
fn a_file_that_an_import_names_and_the_resolver_sees() {
    let files = [["club.ts", "typescript", ""], ["kit.ts", "typescript", ""], ["cup.html", "html", ""]];
    without_linker(&files, &[Language::Typescript], |cx| {
        let from = cx.run.file("club.ts").unwrap();
        let seen = |source: &str| cx.resolve_seen(source, from).unwrap().map(|file| cx.run.path(file));
        assert_eq!([seen("./kit.ts"), seen("./cup.html"), seen("./lost")], [Some("kit.ts"), None, None]);
    });
}

#[test]
fn data_of_another_form_is_named() {
    let facts = r#""routeFacts":[{"kind":"kit","line":1,"data":{"size":[]}}]"#;
    without_linker(&[["club.go", "go", facts]], &[Language::Go], |cx| {
        let file = cx.files().next().unwrap();
        let fact = facts_of(cx.run, file, "kit").next().unwrap();
        let read = read_data(cx.run, fact, &mut |data, _| data.text().map(|_| ()));
        assert_eq!(read, Err(Stop::unknown_form("another form of RouteFact.data")));
    });
}
