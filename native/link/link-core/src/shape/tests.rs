use super::*;
use crate::tests::{borrowed, calls, function, functions, import, imports, locals, object, renaming, stop, with_run, Given, BY_PATH, PATH_HOOKS};
use crate::{Link, Res};
use link_api::Hooks;

const CLUB: &str = "club.go";

fn with_functions<T>(rows: &[String], test: impl FnOnce(Cx) -> T) -> T {
    with_run(Given { files: &[(CLUB, &functions(rows))], ..Given::default() }, test)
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
fn the_shape_has_the_parts_that_the_dots_make() {
    with_functions(&[function("play", [1, 9], ""), function("Bay", [13, 14], "")], |cx| {
        for name in [
            "",
            ".",
            "play",
            ".play",
            "play.",
            "play.Bay",
            "play?.Bay",
            "play.warm",
            "garage.Bay",
            "Kit::Bay.play",
            "wash<a.b>",
            "wash(kit.size).play",
            "a.b.play",
            "a..b",
        ] {
            let text = cx.name(name);
            assert_eq!(cx.parts_by_shape(text, cx.shape(text)), cx.dotted_parts(text), "{name}");
        }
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
    let around = function("season", [2, 10], &locals(&[garages]));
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

/// Both keys of a record are asked for; the first is picked at line 7 of the file, the second at lines 7 and 8.
const PICKING: Hooks = Hooks {
    record_choice: Some(|file, prop, keys, _, _| {
        assert_eq!(keys, ["'race'", "'sport'"]);
        let picks = |lines: &[u32]| lines.iter().map(|line| link_api::Site { file, line: *line }).collect();
        Ok(match prop {
            "kind" => Some(vec![(1, picks(&[7, 8]))]),
            "both" => Some(vec![(0, picks(&[7])), (1, picks(&[7, 8]))]),
            "none" => Some(Vec::new()),
            _ => None,
        })
    }),
    ..PATH_HOOKS
};

/// The targets of a call on a record with two keys, each with the lines that pick it; `more` is what the call has beside
/// its name, `factories` what fills each entry.
fn picked(name: &str, more: &str, keys: [&str; 2], factories: [&str; 2], bay: &str) -> Vec<String> {
    let entry = |place: usize| {
        let key = Some(keys[place]).filter(|key| !key.is_empty()).map(|key| format!(r#""key":"{key}""#)).unwrap_or_default();
        object(&[&format!(r#""name":"garages[]","type":"","from":"{}()""#, factories[place]), &key])
    };
    let locals = locals(&[entry(0), entry(1), bay.to_owned()].into_iter().filter(|row| !row.is_empty()).collect::<Vec<_>>());
    let play = function("play", [3, 9], &[locals, calls(name, 5, more)].join(","));
    let bound = |source: &str, named: &str| import(source, &format!(r#""specifiers":["{named}"]"#));
    let club = [imports(&[bound("race.ts", "openRace"), bound("sport.ts", "openSport")]), functions(&[play])].join(",");
    let member = |factory: &str| functions(&[function(factory, [1, 9], ""), function("park", [2, 3], "")]);
    let files = [("club.ts", club), ("race.ts", member("openRace")), ("sport.ts", member("openSport"))];
    let given = Given { loaded: r#""hasLoaded":{"recordChoice":true}"#, ..Given::of(&PICKING, BY_PATH, &[]) };
    with_run(Given { files: &borrowed(&files), ..given }, |cx| {
        let site = cx.site("club.ts", "play", 5);
        let first = cx.record_call(site, cx.shape(site.name)).unwrap().break_value().flatten();
        let others = cx.caches.calls.extra.take();
        let shown = |link: &Link| {
            let lines = link.via_usage.map(|usages| cx.caches.calls.usages_of(usages).iter().map(|usage| usage.line).collect::<Vec<_>>());
            format!("{} {:?}", cx.run.path(link.target_file), lines.unwrap_or_default())
        };
        first.iter().chain(others.iter().map(|made| &made.link)).map(shown).collect()
    })
}

#[test]
fn users_of_a_component_pick_entries_of_a_record() {
    let (keys, factories) = (["'race'", "'sport'"], ["openRace", "openSport"]);
    let by = |kind: &str, name: &str| format!(r#""indexOrigin":{{"kind":"{kind}","name":"{name}"}}"#);
    let of_call = |more: &str| picked("garages[].park", more, keys, factories, "");
    let any = ["race.ts []", "sport.ts []"];
    assert_eq!(of_call(""), any, "nothing says what the index is");
    assert_eq!(of_call(&by("prop", "kind")), ["sport.ts [7, 8]"]);
    assert_eq!(of_call(&by("prop", "both")), ["race.ts [7]", "sport.ts [7, 8]"]);
    assert_eq!(of_call(&by("prop", "none")), [""; 0], "a choice of nothing");
    assert_eq!(of_call(&by("prop", "colour")), any, "no choice");
    assert_eq!(of_call(&by("param", "kind")), any, "no property of the component");
    let keyless = picked("garages[].park", &by("prop", "kind"), ["'race'", ""], factories, "");
    assert_eq!(keyless, any, "an entry without a key can always be meant");
    let one = picked("garages[].park", &by("prop", "both"), keys, ["openRace", "openRace"], "");
    assert_eq!(one, ["race.ts [7, 8]"], "two keys of one factory");
}

#[test]
fn a_local_read_from_a_record_says_what_indexes_it() {
    let (keys, factories) = (["'race'", "'sport'"], ["openRace", "openSport"]);
    let bay = r#"{"name":"bay","type":"","from":"garages[].bays","indexOrigin":{"kind":"prop","name":"kind"}}"#;
    assert_eq!(picked("bay.park", "", keys, factories, bay), ["sport.ts [7, 8]"]);
    let own = r#""indexOrigin":{"kind":"receiver"}"#;
    assert_eq!(picked("bay.park", own, keys, factories, bay), ["race.ts []", "sport.ts []"], "what the call says goes first");
}

#[test]
fn a_factory_that_the_function_renames_is_what_another_import_binds() {
    let of = |rows: &[String]| {
        let locals = locals(&[local("garages[]", "openRace()")]);
        let play = function("play", [3, 9], &[locals, calls("garages[].park", 5, "")].join(","));
        let club = [imports(rows), functions(&[play])].join(",");
        let race = functions(&[function("openRace", [1, 9], ""), function("park", [2, 3], "")]);
        with_run(Given::of(&PATH_HOOKS, BY_PATH, &[("club.ts", &club), ("race.ts", &race), ("sport.ts", &race)]), |cx| {
            let site = cx.site("club.ts", "play", 5);
            let link = cx.record_call(site, cx.shape(site.name)).unwrap().break_value().flatten();
            link.map(|link| cx.run.path(link.target_file).to_string())
        })
    };
    let rows = [import("race.ts", r#""specifiers":["openRace"]"#), renaming("sport.ts", "openRace")];
    assert_eq!([of(&rows), of(&rows[1..])].map(Option::unwrap_or_default), ["race.ts", "sport.ts"]);
}
