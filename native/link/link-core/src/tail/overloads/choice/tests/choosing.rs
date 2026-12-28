//! The choice of a link from the choices of its calls.

use super::*;
use crate::basics::arg_fit::Ranking;
use crate::tests::{class, classes};
use model::{SymbolLinkRelation, SymbolLinkStrategy};

const KEYS: &str = r#""calls":{"has":{"overloadTypeKey":true}}"#;

/// Calls of `pass` on line 5, each by a function of its own or all by one, and three definitions behind them.
fn on_a_line(calls: &[&[&str]], one_caller: bool) -> String {
    let call = |kinds: &&[&str]| call("pass", 5, &passing(kinds));
    let callers = match one_caller {
        true => vec![function("play", [1, 9], &list("calls", &calls.iter().map(call).collect::<Vec<_>>()))],
        false => calls.iter().map(|kinds| function("play", [5, 5], &list("calls", &[call(kinds)]))).collect(),
    };
    let defined = [takes("pass", 21, &["int"]), takes("pass", 22, &["string"]), takes("pass", 23, &["Club"])];
    functions(&[callers, defined.to_vec()].concat())
}

/// The choice of a link that knows no call and rests on the line.
fn of_line(holds: &str, line: u32) -> String {
    picking(stating(KEYS, &[(CLUB, holds)]), |picking| {
        let link = link_on(picking, 5, "pass");
        picking.rest_at(link, Line::of(line));
        shown(&picking.choose(&group_of(picking, "pass"), link, false).unwrap())
    })
}

#[test]
fn a_link_of_several_calls_chooses_what_all_of_them_choose() {
    assert_eq!(of_line(&on_a_line(&[&["int"]], true), 21), "21");
    assert_eq!(of_line(&on_a_line(&[&["string"], &["string"]], true), 21), "22");
    assert_eq!(of_line(&on_a_line(&[], true), 21), "-");
    // Two that choose apart are a tie only while the link rests on an overload of the group that neither of them fits.
    let apart: [&[&str]; 2] = [&["string"], &["Club"]];
    assert_eq!(of_line(&on_a_line(&apart, true), 21), "22|23");
    assert_eq!(of_line(&on_a_line(&apart, true), 22), "-");
    assert_eq!(of_line(&on_a_line(&apart, true), 40), "-");
    assert_eq!(of_line(&on_a_line(&apart, false), 21), "-");
    // One of them chooses nothing.
    assert_eq!(of_line(&on_a_line(&[&["string"], &["Club", "Club"]], true), 21), "-");
}

#[test]
fn calls_whose_labels_choose_apart_leave_the_link_on_what_the_first_means() {
    let part = |line, label: &str| function("pass", [line, line], &params(&[typed(label, "int")]));
    let labelled = |label: &str| call("pass", 5, &fields(&[&passing(&["int"]), &format!(r#""argLabels":["{label}"]"#)]));
    let holds = functions(&[function("play", [1, 9], &list("calls", &[labelled("by"), labelled("to")])), part(21, "to"), part(22, "by"), part(23, "of")]);
    let asked = |stated: &str| {
        let files = [(CLUB, holds.as_str())];
        picking(Given { stated, ..stating(KEYS, &files) }, |picking| {
            shown(&picking.choose(&group_of(picking, "pass"), link_on(picking, 5, "pass"), false).unwrap())
        })
    };
    assert_eq!(asked(r#""bindingLabels":true"#), "22");
}

#[test]
fn a_call_on_a_receiver_of_a_declared_type_never_reaches_a_method_of_an_anonymous_instance() {
    // The class holds `pass` on the lines 21 and 23. The body of an instance inside `run` writes the other one.
    let inner = |line, of: &[&str]| takes_with("pass", line, of, "");
    let holds = |of: [&str; 3]| {
        let methods = [inner(21, &[of[0]]), function("run", [30, 39], ""), inner(33, &[of[1]]), inner(23, &[of[2]])];
        fields(&[&functions(&[play("pass", &[passing(&["?"])], "")]), &classes(&[class("Club", [20, 40], &methods, "")])])
    };
    let asked = |of: [&str; 3], strategy: SymbolLinkStrategy, relation: SymbolLinkRelation, only: &[u32]| {
        picking(stating(KEYS, &[(CLUB, &holds(of))]), |picking| {
            let link = onto(picking, 0, "Club.pass");
            picking.change(link, |link| (link.strategy, link.relation) = (strategy, relation));
            let list: Vec<OverloadId> = only.iter().map(|line| overload(picking, "Club.pass", *line)).collect();
            shown(&picking.choose(&list, link, false).unwrap())
        })
    };
    let (typed, bare) = (SymbolLinkStrategy::Injection, SymbolLinkStrategy::ValueFlow);
    let (calls, refers) = (SymbolLinkRelation::Calls, SymbolLinkRelation::Reference);
    let differ = ["int", "string", "Club"];
    assert_eq!(asked(differ, typed, calls, &[21, 33]), "21");
    assert_eq!(asked(differ, bare, refers, &[21, 33]), "21");
    assert_eq!(asked(differ, bare, calls, &[21, 33]), "21|33");
    // Without it two are left, or none was there.
    assert_eq!(asked(differ, typed, calls, &[21, 33, 23]), "21|33|23");
    assert_eq!(asked(differ, typed, calls, &[21, 23]), "21|23");
}

#[test]
fn a_tie_leaves_out_what_takes_any_number_where_the_language_ranks() {
    let open = r#"{"name":"rest","type":"int","variadic":true}"#;
    let more = |line| function("pass", [line, line], &list("params", &[open]));
    let holds = functions(&[takes("pass", 1, &["int"]), more(2), takes("pass", 3, &["string"]), more(4)]);
    let ranks = r#""calls":{"conversionRanks":true,"has":{"overloadTypeKey":true}}"#;
    picking(stating(ranks, &[(CLUB, &holds)]), |picking| {
        let ranks = picking.overload(overload(picking, "pass", 1)).ranked;
        let tied = |lines: &[u32], ranked| {
            let family: Vec<OverloadId> = lines.iter().map(|line| overload(picking, "pass", *line)).collect();
            shown(&picking.tied(&family, ranked))
        };
        let asked = |ranked| [&[1, 2][..], &[1, 2, 3], &[2, 4], &[1], &[]].map(|lines| tied(lines, ranked));
        assert_eq!(asked(Ranking::default()), ["1|2", "1|2|3", "2|4", "-", "-"]);
        assert_eq!(asked(ranks), ["1", "1|3", "2|4", "-", "-"]);
    });
}

#[test]
fn a_choice_is_written_into_the_link() {
    let holds = functions(&[play("pass", &[passing(&["int"])], ""), takes("pass", 21, &["int"]), takes("pass", 22, &["string"])]);
    picking(stating(KEYS, &[(CLUB, &holds)]), |picking| {
        let settled = |choice: Option<Choice>| {
            let link = onto(picking, 0, "pass");
            let line = picking.settle(link, choice.as_ref()).map(Line::spelled);
            let link = picking.link(link);
            (line, link.chosen, link.overloads_fit.map(model::Num::get))
        };
        let line = Line::of;
        assert_eq!(settled(Some(Choice::one(line(21)))), (Some(21), true, None));
        assert_eq!(settled(Some(Choice::tie(vec![line(21), line(21)]))), (None, false, Some(2)));
        assert_eq!(settled(Some(Choice::None)), (None, false, None));
        assert_eq!(settled(Some(Choice::ClassOnly { constructor: line(21) })), (None, false, None));
        assert_eq!(settled(None), (None, false, None));
    });
}
