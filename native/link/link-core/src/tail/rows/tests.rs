//! The rows of a list of links, with the callers and the overloads that keep two of them apart.

use super::dedupe::rows;
use crate::calls::CallRef;
use crate::tail::{Links, Made, Tail};
use crate::tests::{call, class, classes, fields, function, functions, list, method, param, params, typed, with_run, Given};
use crate::{Cx, Link};
use model::recording::Caller;
use model::{Confidence, Num, SymbolLinkStrategy};

/// The language keeps the lines of a class as a block and has overloads.
const LEXICAL: &str = r#""lexicalClassRanges":true,"overloadedMembers":true"#;
const OVERLOADED: &str = r#""overloadedMembers":true"#;

/// A link to make: what differs from a sure call `wash` of `Club.pick` on line 3 to `Kit.wash` on line 2 of the other file.
type Change<'c> = &'c dyn Fn(Cx, &mut Link);

/// Folds the links, the first `overloaded` of them being those whose line tells an overload, and shows what stays:
/// `Club.pick:3 -> wash:2`, with the marks, and in brackets the lines that it stands for beside its own.
fn left(stated: &str, club: &str, changes: &[Change], overloaded: usize, calls: &[Option<CallRef>]) -> Vec<String> {
    let kit = classes(&[
        class("Kit", [1, 9], &[method("wash", 2), function("wash", [3, 3], &params(&[param("all", r#""variadic":true"#)]))], ""),
        class("Car", [20, 29], &[function("Car", [21, 21], &params(&[typed("wheels", "int")]))], ""),
    ]);
    with_run(Given { language: "java", stated, files: &[("Club.java", club), ("Kit.java", &kit)], ..Given::default() }, |cx| {
        let made = changes.iter().enumerate().map(|(at, change)| {
            let mut link = Link {
                source_symbol: cx.name("Club.pick"),
                source_line: 3,
                call_name: cx.name("kit.wash"),
                target_file: cx.file_of("Kit.java"),
                target_symbol: cx.name("Kit.wash"),
                target_line: 2,
                confidence: Some(Confidence::Extracted),
                ..Link::blank(cx.file_of("Club.java"))
            };
            change(cx, &mut link);
            Made { link, call: calls.get(at).copied().flatten() }
        });
        let mut tail = Tail::new(cx, Links::from_made(made.collect()));
        tail.links.order()[..overloaded].to_vec().into_iter().for_each(|link| tail.overloaded.insert(link));
        rows(&mut tail).unwrap();
        tail.links.iter().map(|(_, link)| shown(cx, link)).collect()
    })
}

fn shown(cx: Cx, link: &Link) -> String {
    let text = |name| cx.run.texts.get(name);
    let mut shown = format!("{}:{} -> {}:{}", text(link.source_symbol), link.source_line, text(link.target_symbol), link.target_line);
    if let Some(column) = link.target_column {
        shown += &format!(":{column}", column = column.get());
    }
    if link.overload {
        shown += " overload";
    }
    if link.chosen {
        shown += " chosen";
    }
    if let Some(twin) = link.twin {
        shown += &format!(" of {}", text(twin));
    }
    if let Some(also) = link.also_at {
        let lines = cx.caches.calls.also_at_of(also).iter().map(|also| also.line).collect::<Vec<_>>();
        shown += &format!(" {lines:?}");
    }
    shown
}

fn ambiguous(link: &mut Link) {
    link.confidence = Some(Confidence::Ambiguous);
}

/// `Club` with one `pick` on the lines 2 to 5.
fn one_pick() -> String {
    classes(&[class("Club", [1, 40], &[function("pick", [2, 5], "")], "")])
}

/// `Club` with a `pick(int)` on the lines 2 to 5 and a `pick(String)` on the lines 6 to 9.
fn two_picks(name: &str) -> String {
    let pick = |lines, of| function(name, lines, &params(&[typed("rank", of)]));
    classes(&[class("Club", [1, 40], &[pick([2, 5], "int"), pick([6, 9], "String")], "")])
}

#[test]
fn the_surest_link_of_a_call_stays_at_the_earliest_line() {
    let changes: [Change; 5] = [
        &|_, link| ambiguous(link),
        &|cx, link| link.call_name = cx.name("kit.dry"),
        &|_, link| link.source_line = 5,
        &|_, link| (link.source_line, link.confidence) = (2, Some(Confidence::Inferred)),
        &|_, link| link.source_line = 4,
    ];
    assert_eq!(left("", &one_pick(), &changes, 0, &[]), ["Club.pick:2 -> Kit.wash:2", "Club.pick:3 -> Kit.wash:2"]);
}

#[test]
fn a_line_that_spells_the_call_beats_the_use_of_a_macro() {
    let by_macro = |line: u32| {
        move |cx: Cx, link: &mut Link| {
            link.via_macro = Some(cx.name("WASH"));
            link.source_line = line;
        }
    };
    let one = |changes: &[Change]| left("", &one_pick(), changes, 0, &[]).join("; ");
    assert_eq!(one(&[&by_macro(2), &|_, _| ()]), "Club.pick:3 -> Kit.wash:2");
    assert_eq!(one(&[&|_, _| (), &by_macro(2)]), "Club.pick:3 -> Kit.wash:2");
    assert_eq!(one(&[&by_macro(4), &by_macro(2)]), "Club.pick:2 -> Kit.wash:2");
    assert_eq!(one(&[&|_, link| ambiguous(link), &by_macro(2)]), "Club.pick:2 -> Kit.wash:2", "the surer one, whatever its line spells");
}

#[test]
fn the_line_of_an_overload_keeps_two_links_apart() {
    let onto = |line: u32| move |_: Cx, link: &mut Link| link.target_line = line;
    let changes: [Change; 3] = [&onto(2), &onto(3), &onto(2)];
    assert_eq!(left("", &one_pick(), &changes, 0, &[]).len(), 1);
    assert_eq!(left("", &one_pick(), &changes, 3, &[]), ["Club.pick:3 -> Kit.wash:2 overload", "Club.pick:3 -> Kit.wash:3 overload"]);
    let marked: [Change; 2] = [&|_, link| link.overload = true, &|_, link| (link.overload, link.target_line) = (true, 3)];
    assert_eq!(left("", &one_pick(), &marked, 0, &[]).len(), 2);
}

#[test]
fn a_row_of_a_sure_and_an_unsure_overload_has_no_mark() {
    let changes: [Change; 2] = [&|_, link| link.chosen = true, &|_, link| link.source_line = 5];
    assert_eq!(left("", &one_pick(), &changes, 0, &[]), ["Club.pick:3 -> Kit.wash:2"]);
    let both: [Change; 2] = [&|_, link| link.chosen = true, &|_, link| link.chosen = true];
    assert_eq!(left("", &one_pick(), &both, 0, &[]), ["Club.pick:3 -> Kit.wash:2 chosen"]);
}

#[test]
fn each_namesake_of_a_caller_has_its_own_row() {
    let scopes = [function("home", [1, 10], ""), function("save", [2, 5], ""), function("away", [20, 30], ""), function("save", [22, 25], "")];
    let from = |line: u32| {
        move |cx: Cx, link: &mut Link| {
            link.source_symbol = cx.name("save");
            link.source_line = line;
        }
    };
    let changes: [Change; 4] = [&from(3), &from(23), &from(4), &from(50)];
    assert_eq!(
        left("", &functions(&scopes), &changes, 0, &[]),
        ["save:3 -> Kit.wash:2 of home.save [4]", "save:23 -> Kit.wash:2 of away.save", "save:50 -> Kit.wash:2"]
    );
    // The target is one of them: its line says which, for a caller of the file.
    let onto = |line: u32| {
        move |cx: Cx, link: &mut Link| {
            (link.source_symbol, link.source_line) = (cx.name("home"), 9);
            (link.target_file, link.target_symbol, link.target_line) = (link.source_file, cx.name("save"), line);
            link.target_column = Num::new(4);
        }
    };
    let rows = left("", &functions(&scopes), &[&onto(2), &onto(22)], 0, &[]);
    assert_eq!(rows, ["home:9 -> save:2 overload", "home:9 -> save:22 overload"], "one function starts on each line: no column is said");
}

#[test]
fn another_file_reaches_a_nested_function_as_a_value_it_was_handed() {
    let scopes = [function("home", [1, 10], ""), function("save", [2, 5], ""), function("away", [20, 30], ""), function("save", [22, 25], "")];
    let onto = |line: u32, strategy| {
        move |cx: Cx, link: &mut Link| {
            let file = link.source_file;
            (link.source_file, link.source_symbol) = (link.target_file, cx.name("Kit.wash"));
            (link.target_file, link.target_symbol, link.target_line) = (file, cx.name("save"), line);
            link.strategy = strategy;
        }
    };
    let (direct, handed) = (SymbolLinkStrategy::Direct, SymbolLinkStrategy::ValueFlow);
    let rows = |changes: &[Change]| left("", &functions(&scopes), changes, 0, &[]);
    assert_eq!(rows(&[&onto(2, direct), &onto(22, direct)]), ["Kit.wash:3 -> save:2"]);
    assert_eq!(rows(&[&onto(2, direct), &onto(22, handed)]), ["Kit.wash:3 -> save:2 overload", "Kit.wash:3 -> save:22 overload"]);
}

#[test]
fn a_twin_class_tells_only_its_own_methods_apart() {
    let fan = |line: u32| class("Fan", [line, line + 6], &[function("cheer", [line + 1, line + 5], "")], "");
    let scopes = fields(&[&functions(&[function("home", [1, 10], ""), function("away", [20, 30], "")]), &classes(&[fan(2), fan(22)])]);
    let from = |caller: &'static str, line: u32| move |cx: Cx, link: &mut Link| (link.source_symbol, link.source_line) = (cx.name(caller), line);
    let changes: [Change; 4] = [&from("Fan.cheer", 4), &from("Fan.cheer", 24), &from("home", 9), &from("home", 10)];
    let rows = left(r#""lexicalClassRanges":true"#, &scopes, &changes, 0, &[]);
    assert_eq!(rows, ["Fan.cheer:4 -> Kit.wash:2 of home.Fan.cheer", "Fan.cheer:24 -> Kit.wash:2 of away.Fan.cheer", "home:9 -> Kit.wash:2"]);
}

#[test]
fn two_overloads_that_reach_one_callee_are_two_calls() {
    let from = |line: u32| move |_: Cx, link: &mut Link| link.source_line = line;
    let changes: [Change; 3] = [&from(3), &from(7), &from(4)];
    assert_eq!(
        left(LEXICAL, &two_picks("pick"), &changes, 0, &[]),
        ["Club.pick:3 -> Kit.wash:2 of Club.pick(int) [4]", "Club.pick:7 -> Kit.wash:2 of Club.pick(String)"]
    );
    assert_eq!(left(r#""lexicalClassRanges":true"#, &two_picks("pick"), &changes, 0, &[]), ["Club.pick:3 -> Kit.wash:2"]);
}

#[test]
fn a_link_that_only_repeats_a_settled_one_is_folded_into_it() {
    let repeated: Change = &|_, link| {
        ambiguous(link);
        link.source_line = 7;
    };
    let two = two_picks("pick");
    assert_eq!(left(LEXICAL, &two, &[repeated, &|_, _| ()], 0, &[]), ["Club.pick:3 -> Kit.wash:2 of Club.pick(int) [7]"], "whichever comes first");
    let alone = left(LEXICAL, &two, &[repeated, &|_, link| ambiguous(link)], 0, &[]);
    assert_eq!(alone, ["Club.pick:3 -> Kit.wash:2 [7]"], "no settled one: one row for both, of no overload");
}

#[test]
fn a_guess_stands_beside_the_row_of_a_sibling_and_not_of_its_own_overload() {
    let guess = |line: u32| {
        move |_: Cx, link: &mut Link| {
            link.overloads_fit = Num::new(2);
            link.source_line = line;
        }
    };
    let settled: Change = &|_, _| ();
    let two = two_picks("pick");
    assert_eq!(left(LEXICAL, &two, &[settled, &guess(4)], 0, &[]), ["Club.pick:3 -> Kit.wash:2 of Club.pick(int)"]);
    assert_eq!(left(LEXICAL, &two, &[settled, &guess(7)], 0, &[]), ["Club.pick:3 -> Kit.wash:2 of Club.pick(int)", "Club.pick:7 -> Kit.wash:2"]);
    assert_eq!(left(OVERLOADED, &two, &[settled, &guess(7)], 0, &[]), ["Club.pick:3 -> Kit.wash:2 of Club.pick(int) [7]"], "no block: it repeats");
    // A tie among constructors rests on the class, which the call names for certain.
    let onto_class = |cx: Cx, link: &mut Link| {
        guess(7)(cx, link);
        (link.target_symbol, link.target_line) = (cx.name("Car"), 20);
    };
    assert_eq!(left(LEXICAL, &two, &[&onto_class], 0, &[]), ["Club.pick:7 -> Car:20 of Club.pick(String)"]);
}

#[test]
fn the_tie_of_a_constructor_on_a_callee_that_takes_any_number_repeats() {
    let onto_variadic = |line: u32, fit: Option<Num>| {
        move |_: Cx, link: &mut Link| {
            link.overloads_fit = fit;
            (link.source_line, link.target_line) = (line, 3);
        }
    };
    let rows = |name: &str| {
        let caller = format!("Club.{name}");
        let named = |line, fit| {
            let caller = caller.clone();
            move |cx: Cx, link: &mut Link| {
                onto_variadic(line, fit)(cx, link);
                link.source_symbol = cx.name(&caller);
            }
        };
        left(LEXICAL, &two_picks(name), &[&named(3, None), &named(7, Num::new(2))], 0, &[])
    };
    assert_eq!(rows("Club"), ["Club.Club:3 -> Kit.wash:3 of Club.Club(int) [7]"]);
    assert_eq!(rows("pick"), ["Club.pick:3 -> Kit.wash:3 of Club.pick(int)", "Club.pick:7 -> Kit.wash:3"]);
}

#[test]
fn a_pick_for_a_call_that_was_not_counted_repeats() {
    let making = |more: &str| {
        let pick =
            |lines: [u32; 2], of| function("pick", lines, &fields(&[&params(&[typed("rank", of)]), &list("calls", &[call("kit.wash", lines[0] + 1, more)])]));
        classes(&[class("Club", [1, 40], &[pick([2, 5], "int"), pick([6, 9], "String")], "")])
    };
    let rows = |stated: &str, more: &str| {
        with_run(Given { language: "java", stated, files: &[("Club.java", ""), ("Kit.java", "")], ..Given::default() }, |cx| {
            let row = |method| Some(CallRef { file: cx.file_of("Club.java"), caller: Caller::Method { class: 0, method }, number: 0 });
            // The first is settled by the only function of its name, the second is a pick.
            left(stated, &making(more), &[&|_, link| link.source_line = 7, &|_, _| ()], 1, &[row(1), row(0)])
        })
    };
    let two = ["Club.pick:7 -> Kit.wash:2 overload of Club.pick(String)", "Club.pick:3 -> Kit.wash:2 of Club.pick(int)"];
    assert_eq!(rows(OVERLOADED, r#""argCount":0"#), two);
    assert_eq!(rows(LEXICAL, ""), two, "the lines of a class are a block");
    assert_eq!(rows(OVERLOADED, ""), ["Club.pick:7 -> Kit.wash:2 overload", "Club.pick:3 -> Kit.wash:2 of Club.pick(int)"]);
}

#[test]
fn a_body_that_states_the_parameters_of_a_requirement_answers_it() {
    let from = |line: u32, name: &'static str, of: u32| {
        move |cx: Cx, link: &mut Link| {
            link.strategy = SymbolLinkStrategy::InterfaceFanout;
            link.source_line = line;
            (link.target_symbol, link.target_line) = (cx.name(name), of);
        }
    };
    let settled = |cx: Cx, link: &mut Link| (link.target_symbol, link.target_line) = (cx.name("Car.Car"), 21);
    let rows = |changes: &[Change]| left(LEXICAL, &two_picks("pick"), changes, 0, &[]);
    assert_eq!(rows(&[&from(2, "Car.Car", 21)]), ["Club.pick:2 -> Car.Car:21 of Club.pick(int)"]);
    assert_eq!(rows(&[&from(6, "Car.Car", 21)]), ["Club.pick:6 -> Car.Car:21"], "of another type");
    assert_eq!(rows(&[&settled, &from(6, "Car.Car", 21)]), ["Club.pick:3 -> Car.Car:21 of Club.pick(int) [6]"]);
    assert_eq!(rows(&[&from(3, "Car.Car", 21)]), ["Club.pick:3 -> Car.Car:21"], "no requirement starts there");
}

#[test]
fn the_members_of_anonymous_instances_are_no_overloads() {
    let run = |lines: [u32; 2], of: &str| {
        let span = format!(r#""localTo":{{"line":{},"endLine":{}}}"#, lines[0], lines[1]);
        function("pick", lines, &fields(&[&params(&[typed("rank", of)]), &span]))
    };
    let club = classes(&[class("Club", [1, 40], &[run([2, 5], "int"), run([6, 9], "String")], "")]);
    let unsure = |line: u32| {
        move |_: Cx, link: &mut Link| {
            ambiguous(link);
            link.source_line = line;
        }
    };
    let rows = left(LEXICAL, &club, &[&unsure(3), &unsure(7)], 0, &[]);
    assert_eq!(rows, ["Club.pick:3 -> Kit.wash:2 of Club.pick(int)", "Club.pick:7 -> Kit.wash:2 of Club.pick(String)"], "however unsure");
}

#[test]
fn a_member_of_a_class_with_more_type_parameters_is_another_one() {
    let stated = r#""typeParameterCountNamesClass":true,"lexicalClassRanges":true"#;
    let outcome = |lines: [u32; 2], more: &str| class("Outcome", lines, &[function("log", [lines[0] + 1, lines[1] - 1], "")], more);
    let club = classes(&[outcome([1, 9], ""), outcome([20, 29], r#""typeParameters":["T"]"#)]);
    let from = |line: u32| move |cx: Cx, link: &mut Link| (link.source_symbol, link.source_line) = (cx.name("Outcome.log"), line);
    let rows = left(stated, &club, &[&from(3), &from(23)], 0, &[]);
    assert_eq!(rows, ["Outcome.log:3 -> Kit.wash:2 of ^Outcome@L1", "Outcome.log:23 -> Kit.wash:2 of ^Outcome@L20"]);
    let onto =
        |line: u32| move |cx: Cx, link: &mut Link| (link.target_file, link.target_symbol, link.target_line) = (link.source_file, cx.name("Outcome.log"), line);
    let rows = left(stated, &club, &[&onto(2), &onto(21), &onto(21)], 0, &[]);
    assert_eq!(rows, ["Club.pick:3 -> Outcome.log:2 overload", "Club.pick:3 -> Outcome.log:21 overload"]);
}

#[test]
fn a_fanout_onto_its_own_name_is_no_recursion() {
    let onto_itself = |line: u32, declared: bool| {
        move |cx: Cx, link: &mut Link| {
            (link.source_symbol, link.source_line) = (cx.name("Kit.wash"), line);
            link.source_file = link.target_file;
            (link.strategy, link.declared) = (SymbolLinkStrategy::InterfaceFanout, declared);
        }
    };
    let rows = |changes: &[Change]| left("", &one_pick(), changes, 0, &[]);
    assert_eq!(rows(&[&onto_itself(3, true), &onto_itself(4, true)]), ["Kit.wash:3 -> Kit.wash:2 of Kit.wash@3", "Kit.wash:4 -> Kit.wash:2 of Kit.wash@4"]);
    assert_eq!(rows(&[&onto_itself(3, false), &onto_itself(4, false)]), ["Kit.wash:3 -> Kit.wash:2"]);
}

#[test]
fn a_class_that_a_member_was_found_on_keeps_two_calls_apart() {
    let on = |class: &'static str| move |cx: Cx, link: &mut Link| link.via_type = Some(cx.name(class));
    assert_eq!(left("", &one_pick(), &[&on("Home"), &on("Away"), &on("Home")], 0, &[]).len(), 2);
}
