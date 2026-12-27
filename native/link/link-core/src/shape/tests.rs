use super::*;
use crate::tests::{calls, function, list, stop, with_run, Given};
use crate::Res;

const CLUB: &str = "club.go";

fn with_functions<T>(rows: &[String], test: impl FnOnce(Cx) -> T) -> T {
    with_run(Given { files: &[(CLUB, &list("functions", rows))], ..Given::default() }, test)
}

#[test]
fn a_shape_has_the_parts_that_the_run_has_as_texts() {
    with_functions(&[function("play", [1, 9], &calls("league.garage.Bay", 5, "")), function("league", [11, 12], ""), function("Bay", [13, 14], "")], |cx| {
        let shape = |name: &str| cx.shape(cx.name(name));
        let whole = shape("league.garage.Bay");
        assert_eq!(
            (whole.parts, whole.head, whole.tail, whole.owner),
            (3, Some(cx.name("league")), Some(cx.name("Bay")), None),
            "nothing has the text of the owner"
        );
        let bare = shape("play");
        assert_eq!((bare.parts, bare.head, bare.tail, bare.owner), (1, Some(cx.name("play")), Some(cx.name("play")), None));
        // `lastIndexOf(".") > 0`: what stands before a dot at the start is no owner.
        let dot_first = shape(".play");
        assert_eq!((dot_first.parts, dot_first.head, dot_first.tail, dot_first.owner), (2, Some(Text::EMPTY), Some(cx.name("play")), None));
        assert_eq!((shape("").parts, shape("").head), (1, Some(Text::EMPTY)));
        assert_eq!(shape("league.Bay").owner, Some(cx.name("league")));
    });
}

#[test]
fn a_name_that_the_run_makes_is_asked_for_by_its_text() {
    with_functions(&[function("PlayMatch", [1, 9], "")], |cx| {
        // `playmatch` is no text of the facts, so it has no bit; neither has what is made after the table.
        let leaves = &cx.tables.declared_leaves;
        assert_eq!(leaves.lowered.contains("playmatch"), cx.run.model().strings.find("playmatch").is_none());
        let made = [cx.name("garage.PLAYMATCH"), cx.name("garage.warm")];
        assert!(made.iter().all(|name| name.index() >= cx.run.model().strings.len()));
        assert_eq!(made.map(|name| cx.shape(name).is & NOTHING_DECLARED != 0), [false, true]);
        assert_eq!(["PlayMatch", "PLAYMATCH", "New", "warm", ""].map(|name| leaves.has(cx.run, name)), [true, true, true, false, false]);
    });
}

#[test]
fn a_member_that_nothing_declares_ends_the_search() {
    let nothing = |name: &str, more: &str| {
        with_functions(&[function("play", [1, 9], &calls(name, 5, more)), function("warm", [11, 12], "")], |cx| {
            let site = cx.site(CLUB, "play", 5);
            cx.names_nothing_declared(site, cx.shape(site.name))
        })
    };
    assert!(nothing("engine.cool", ""));
    assert!(!nothing("engine.Warm", ""), "in lower case");
    assert!(!nothing("cool", ""), "no dotted one");
    assert!(!nothing("engine.cool", r#""via":"garage""#));
    assert!(nothing("engine.cool", r#""via":"""#), "an empty text is false");
    assert!(!nothing("engine.cool", r#""moduleMember":true"#));
    assert!(!nothing("engine.cool<Car>", ""), "the type argument is asked for");
    assert!(nothing("engine.cool(1).turn", ""), "a chain");
    assert!(!nothing("engine.cool(1)", ""), "no plain name is last");
}

/// What `record_call` gives for the call on line 5 where it answers: the name of the target, or `Some(None)` for "no link".
fn recorded(name: &str, locals: [&str; 2], also: &[String]) -> Res<Option<Option<String>>> {
    let [own, setup] = locals.map(|locals| format!(r#""localTypes":[{locals}]"#));
    let play = function("play", [3, 9], &[own, calls(name, 5, "")].join(","));
    with_functions(&[&[play, function("<setup>", [1, 1], &setup)], also].concat(), |cx| {
        let site = cx.site(CLUB, "play", 5);
        let step = cx.record_call(site, cx.shape(site.name))?;
        Ok(step.break_value().map(|link| link.map(|link| cx.run.texts.get(link.target_symbol).to_owned())))
    })
}

/// The call is one on a record, and no entry of it is known.
const NO_LINK: Res<Option<Option<String>>> = Ok(Some(None));

fn local(name: &str, from: &str) -> String {
    format!(r#"{{"name":"{name}","type":"","from":"{from}"}}"#)
}

#[test]
fn a_record_is_that_of_the_innermost_scope_with_a_local_of_the_name() {
    let (garages, other) = (local("garages[]", "openGarage()"), local("garages", "openGarage()"));
    assert_eq!(recorded("garages[].park", [&garages, ""], &[]), NO_LINK, "no import brings the factory");
    assert_eq!(recorded("garages[].park", ["", &garages], &[]), NO_LINK, "the code of the file holds it");
    assert_eq!(recorded("garages[].park", [&other, &other], &[]), Ok(None));
    assert_eq!(recorded("garages.park", [&garages, ""], &[]), Ok(None), "a call on no record");
    let around = function("season", [2, 10], &list("localTypes", &[garages]));
    assert_eq!(recorded("garages[].park", ["", ""], &[around]), NO_LINK, "a function around the caller holds it");
}

#[test]
fn a_local_can_hold_a_member_of_a_record() {
    let locals = [local("bay", "garages[].bays"), local("garages[]", "openGarage()")].join(",");
    assert_eq!(recorded("bay.park", [&locals, ""], &[]), NO_LINK);
    assert_eq!(recorded("bay.park\\nagain", [&locals, ""], &[]), stop(12549), "`.` ends at a line end");
    let typed = locals.replacen(r#""type":"""#, r#""type":"Bay""#, 1);
    assert_eq!(recorded("bay.park", [&typed, ""], &[]), Ok(None), "a local with a type is no record's");
}
