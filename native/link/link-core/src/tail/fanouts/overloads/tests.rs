use super::*;
use crate::tests::{class, classes, fields, function, lines, params, typed, typed_with, with_run, Given};
use link_api::Hooks;
use model::ClassInfo;

/// What one requirement is asked with. The interface has the requirement on line 1 and the other methods of its name behind
/// it, and the class its own from line 11 on.
#[derive(Default)]
struct Asked<'a> {
    /// The fields of the requirement.
    of: &'a str,
    siblings: &'a [&'a str],
    class: &'a [&'a str],
    letters: &'a [&'static str],
    class_letters: &'a [&'static str],
    labels_bind: bool,
    count_binds: bool,
    /// The types are held against each other by [`first_letter`].
    has_keys: bool,
    bindings: &'a [(&'static str, &'static str)],
    ways: &'a [&'a [(&'a str, &'a str)]],
    elsewhere: &'a [&'a str],
}

/// Two types are one where they begin with one letter: enough to have two spellings of one type.
fn first_letter(written: &str) -> Cow<'_, str> {
    written.get(..1).unwrap_or_default().into()
}

fn sign(line: u32, more: &str) -> String {
    function("sign", [line, line], more)
}

fn taking(types: &[&str]) -> String {
    params(&types.iter().map(|of| typed("player", of)).collect::<Vec<_>>())
}

/// A parameter under a label.
fn under(label: &str, of: &str) -> String {
    params(&[typed_with("player", of, &format!(r#""argumentLabel":"{label}""#))])
}

fn generic(names: &str) -> String {
    format!(r#""typeParameterNames":["{names}"]"#)
}

/// The lines of the methods that answer.
fn answer(asked: &Asked) -> Option<Vec<u32>> {
    let rows = |from: u32, all: &[&str]| -> Vec<String> { (from..).zip(all).map(|(line, more)| sign(line, more)).collect() };
    let stated = [&[asked.of], asked.siblings].concat();
    let file = classes(&[
        class("Transfers", [1, 9], &rows(1, &stated), ""),
        class("Club", [10, 19], &rows(11, asked.class), ""),
        class("Club", [20, 29], &rows(21, asked.elsewhere), ""),
    ]);
    with_run(Given::of(&Hooks::NONE, "", &[("league.ts", &file)]), |cx| {
        let (run, model) = (cx.run, cx.run.model());
        let of = |at: usize| -> Vec<Id<FunctionInfo>> { run.analysis(cx.file_of("league.ts")).classes.of(model)[at].methods.ids().collect() };
        let kept = |text: &str| run.texts.keep(text);
        let ways: Vec<ClosedOver> = asked.ways.iter().map(|way| way.iter().map(|(name, to)| (kept(name), kept(to))).collect()).collect();
        let requirement = Requirement {
            method: of(0)[0],
            letters: asked.letters,
            candidates: of(1),
            class_letters: asked.class_letters,
            same: Same { type_key: asked.has_keys.then_some(first_letter), labels_bind: asked.labels_bind },
            count_binds: asked.count_binds,
            siblings: of(0)[1..].to_vec(),
            bindings: asked.bindings.to_vec(),
            type_arguments: ways.into(),
            elsewhere: of(2),
        };
        implementing_overloads(run, &requirement).map(|own| lines(cx, own))
    })
}

/// The answer to a requirement that is asked with nothing but these methods.
fn plainly(of: &str, siblings: &[&str], class: &[&str]) -> Option<Vec<u32>> {
    answer(&Asked { of, siblings, class, ..Asked::default() })
}

#[test]
fn of_several_methods_the_one_with_the_types_of_the_requirement_answers() {
    let (player, coach) = (&*taking(&["Player"]), &*taking(&["Coach"]));
    assert_eq!(plainly(player, &[], &[coach, player]), Some(vec![12]));
    assert_eq!(plainly(player, &[], &[coach, coach]), Some(vec![]));
    assert_eq!(plainly(player, &[], &[coach]), None, "nothing tells of a lone one");
    assert_eq!(plainly(player, &[], &[]), None);
    assert_eq!(plainly(player, &[], &[player, player]), Some(vec![11, 12]), "both are as close");
    assert_eq!(plainly(&taking(&[""]), &[], &[coach, player]), Some(vec![11, 12]), "it states no type");
}

#[test]
fn a_type_under_one_key_is_less_close_than_one_in_the_same_spelling() {
    let of = |class: &[&str]| answer(&Asked { of: &taking(&["Player"]), class, has_keys: true, ..Asked::default() });
    let (player, pro, coach) = (&*taking(&["Player"]), &*taking(&["Pro"]), &*taking(&["Coach"]));
    assert_eq!(of(&[pro, player]), Some(vec![12]));
    assert_eq!(of(&[pro, coach]), Some(vec![11]));
}

#[test]
fn the_number_of_parameters_comes_before_the_types() {
    let (one, two) = (&*taking(&["Player"]), &*taking(&["Player", "Fee"]));
    let left = &*params(&[typed("player", "Player"), typed_with("fee", "Fee", r#""defaultValue":"0""#), typed_with("bonus", "Fee", r#""defaultValue":"0""#)]);
    assert_eq!(plainly(one, &[], &[two, one]), Some(vec![12]));
    assert_eq!(plainly(two, &[], &[one, left]), Some(vec![12]), "it can be called with two");
    assert_eq!(plainly(two, &[], &[one, one]), Some(vec![]));
    assert_eq!(plainly("", &[], &[one, one]), None, "the parameters of the requirement were not read");
    assert_eq!(plainly("", &[], &["", ""]), None, "neither side has any");
}

#[test]
fn where_the_number_binds_a_method_that_cannot_take_it_is_another_overload() {
    let of = |of: &str, class: &[&str]| answer(&Asked { of, class, count_binds: true, ..Asked::default() });
    let (one, two) = (&*taking(&["Player"]), &*taking(&["Player", "Fee"]));
    assert_eq!(of(one, &[two]), Some(vec![]));
    assert_eq!(of(one, &[one]), None);
    assert_eq!(of("", &["", "", one]), Some(vec![11, 12]), "the one that takes a parameter is out");
    assert_eq!(of("", &["", ""]), None);
}

#[test]
fn where_labels_bind_they_come_before_all_else() {
    let of = |of: &str, siblings: &[&str], class: &[&str]| answer(&Asked { of, siblings, class, labels_bind: true, ..Asked::default() });
    let (from, to, other) = (&*under("from", "Club"), &*under("to", "Club"), &*under("from", "League"));
    assert_eq!(of(from, &[], &[to, from]), Some(vec![12]));
    assert_eq!(of(from, &[], &[to, other]), Some(vec![12]), "whatever type it writes");
    assert_eq!(of(from, &[], &[to]), Some(vec![]));
    assert_eq!(of(from, &[], &[other]), None, "the lone one stays");
    assert_eq!(of(from, &[other], &[to, other]), Some(vec![]), "another requirement has the labels too");
    assert_eq!(of(from, &[other], &[to, from]), Some(vec![12]));
    assert_eq!(of("", &[], &["", "", to]), Some(vec![11, 12]), "none has a label");
}

#[test]
fn what_another_requirement_states_is_that_ones() {
    let (player, coach) = (&*taking(&["Player"]), &*taking(&["Coach"]));
    assert_eq!(plainly(player, &[coach], &[coach]), Some(vec![]), "even a lone one");
    assert_eq!(plainly(player, &[coach], &[player]), None);
    assert_eq!(plainly(player, &[coach], &[&taking(&["Alias"])]), None, "neither states it");
    assert_eq!(plainly(player, &[&taking(&["Player", "Fee"])], &[coach]), None, "the other one takes two");
    assert_eq!(plainly("", &[player], &["", "", player]), Some(vec![11, 12]), "the one with a parameter is the other one's");
    let (mine, theirs) = (&*taking(&["Player", "Fee"]), &*taking(&["Coach", "Fee"]));
    assert_eq!(plainly(mine, &[theirs], &[theirs]), Some(vec![]));
    let any = &*fields(&[&generic("T"), &taking(&["T", "Fee"])]);
    assert_eq!(plainly(mine, &[any], &[theirs]), None, "a type parameter does not state the type that differs");
}

#[test]
fn a_method_that_fits_two_requirements_is_that_ones_which_has_as_many_type_parameters() {
    let (plain, generic) = (&*taking(&["Path"]), &*fields(&[&generic("T"), &taking(&["Path"])]));
    assert_eq!(plainly(generic, &[plain], &[plain]), Some(vec![]));
    assert_eq!(plainly(plain, &[generic], &[plain]), None);
    assert_eq!(plainly(generic, &[plain], &[plain, generic]), Some(vec![12]));
    assert_eq!(plainly(generic, &[&taking(&["Road"])], &[plain]), None, "the other one does not fit");
    assert_eq!(plainly(plain, &[], &[generic, plain]), Some(vec![12]), "both are as close");
    let empty = r#""typeParameterNames":["T"]"#;
    assert_eq!(plainly("", &[], &[empty, ""]), Some(vec![12]), "nothing but the type parameters tells them apart");
}

#[test]
fn of_two_as_close_the_one_that_another_requirement_states_more_closely_is_out() {
    let (any, player) = (&*taking(&[""]), &*taking(&["Player"]));
    assert_eq!(plainly(any, &[player], &[player, any]), Some(vec![12]));
}

#[test]
fn a_private_method_answers_only_where_no_other_one_does() {
    let private = &*fields(&[r#""visibility":"private""#, &taking(&["Player"])]);
    let coach = &*taking(&["Coach"]);
    assert_eq!(plainly(&taking(&[""]), &[], &[private, coach]), Some(vec![12]));
    assert_eq!(plainly(&taking(&[""]), &[], &[private, private]), Some(vec![11, 12]));
}

#[test]
fn a_type_parameter_takes_any_type_where_nothing_binds_it() {
    let of = |class: &[&str], bindings: &[(&'static str, &'static str)]| {
        answer(&Asked { of: &taking(&["T"]), class, letters: &["T"], has_keys: true, bindings, ..Asked::default() })
    };
    let (player, pro, coach, letter) = (&*taking(&["Player"]), &*taking(&["Pro"]), &*taking(&["Coach"]), &*taking(&["T"]));
    assert_eq!(of(&[player, coach], &[]), Some(vec![11, 12]));
    assert_eq!(of(&[player, coach], &[("T", "Coach")]), Some(vec![12]));
    assert_eq!(of(&[pro, coach], &[("T", "Player")]), Some(vec![11]), "under one key");
    assert_eq!(of(&[coach, letter], &[("T", "Player")]), Some(vec![12]), "the class gives the name to its type");
    assert_eq!(of(&[player, letter], &[("T", "Player")]), Some(vec![12]), "and that is the closest");
    assert_eq!(of(&[coach, coach], &[("T", "Player")]), Some(vec![11, 12]), "no method takes it, so it takes any again");
}

#[test]
fn a_type_parameter_of_the_class_takes_what_the_interface_is_bound_to() {
    let of = |binding: &'static str, class: &[&str]| {
        answer(&Asked { of: &taking(&["T"]), class, letters: &["T"], class_letters: &["K", "V"], bindings: &[("T", binding)], ..Asked::default() })
    };
    let (key, value, player) = (&*taking(&["K"]), &*taking(&["V"]), &*taking(&["Player"]));
    assert_eq!(of("V", &[key, value]), Some(vec![12]));
    assert_eq!(of("V", &[key, player]), Some(vec![11]), "a type of its own is no type parameter");
}

#[test]
fn each_way_in_which_the_class_closes_the_type_has_its_answer() {
    let of = |class: &[&str], ways: &[&[(&str, &str)]], elsewhere: &[&str]| {
        answer(&Asked { of: &taking(&["T"]), class, letters: &["T"], ways, elsewhere, ..Asked::default() })
    };
    let (player, coach, fan) = (&*taking(&["Player"]), &*taking(&["Coach"]), &*taking(&["Fan"]));
    let both: &[&[(&str, &str)]] = &[&[("T", "Coach")], &[("T", "Player")]];
    assert_eq!(of(&[player, fan, coach], both, &[]), Some(vec![11, 13]), "in the order of the class");
    assert_eq!(of(&[player, fan], both, &[]), Some(vec![11, 12]), "no method takes a coach, so any may");
    assert_eq!(of(&[player, fan], both, &[coach]), Some(vec![11]), "another part of the class takes the coach");
    assert_eq!(of(&[player, fan], &[&[("T", "Player"), ("T", "Fan")]], &[]), Some(vec![12]), "the last that is stated holds");
}

#[test]
fn a_type_parameter_of_the_method_is_held_against_one_of_the_other() {
    let own = |of: &str| fields(&[&generic("T"), &taking(&[of])]);
    let (one, many, player) = (&*own("T"), &*own("T[]"), &*fields(&[&generic("T"), &taking(&["Player"])]));
    assert_eq!(plainly(one, &[], &[player, one]), Some(vec![12]), "both are written as one");
    assert_eq!(plainly(one, &[], &[many, one]), Some(vec![12]), "the marks around them are the same");
    let hidden = answer(&Asked { of: one, class: &[one, player], letters: &["T"], bindings: &[("T", "Player")], ..Asked::default() });
    assert_eq!(hidden, Some(vec![11]), "it hides the one of the type, which is bound");
    let bound = params(&[typed_with("player", "Player", r#""typeParameter":"T""#)]);
    assert_eq!(plainly(&bound, &[], &[player, &taking(&["Coach"])]), Some(vec![12]), "stated apart from the type that it extends, it takes any");
}

#[test]
fn without_overloads_the_last_body_of_the_kind_answers() {
    let of = |requirement: &str, class: &[&str]| {
        let rows: Vec<String> = (11..).zip(class).map(|(line, more)| sign(line, more)).collect();
        let file = classes(&[class_of(&[sign(1, requirement)]), class_of(&rows)]);
        with_run(Given::of(&Hooks::NONE, "", &[("league.ts", &file)]), |cx| {
            let model = cx.run.model();
            let [stated, club]: &[ClassInfo; 2] = cx.run.analysis(cx.file_of("league.ts")).classes.of(model).try_into().unwrap();
            let own: Vec<_> = club.methods.ids().collect();
            body_answering(cx.run, &stated.methods.of(model)[0], &own).map(|own| own.of(model).line)
        })
    };
    let (one, two) = (&*taking(&["Player"]), &*taking(&["Player", "Fee"]));
    assert_eq!(of(one, &[one, one]), Some(12), "a later one replaces an earlier one");
    assert_eq!(of(one, &[one, two]), Some(11), "the last that takes as many arguments");
    assert_eq!(of(one, &[two, two]), Some(12), "else the last");
    assert_eq!(of(one, &[]), None);
    let (fixed, getter) = (r#""isStatic":true"#, r#""accessor":"get""#);
    assert_eq!(of(fixed, &[fixed, ""]), Some(11), "a static one is not one of an instance");
    assert_eq!(of("", &["", getter]), Some(11));
    assert_eq!(of(getter, &["", fixed]), Some(12), "none is of the kind");
}

fn class_of(methods: &[String]) -> String {
    class("Club", [1, 99], methods, "")
}
