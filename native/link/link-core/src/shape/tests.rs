use super::*;
use crate::tests::{with_tables, Given};
use crate::Res;
use crate::{Stop, Tables};

const CLUB: &str = "club.go";

impl Cx<'_, '_> {
    /// The files of the tests have no language family: none of their families holds a map.
    pub(crate) fn no_family_holds_maps(self) {
        for file in self.run.files() {
            self.caches.shape.family_has_maps.of(file.file_path, || Some(false));
        }
    }
}

fn with_file(holds: &str, test: impl FnOnce(Cx)) {
    let made = |run: &Run, tables: &mut Tables| {
        tables.declared_leaves = declared_leaf_names(run, &tables.symbols);
        tables.map_families = family_holds_maps(run);
    };
    with_tables(Given { files: &[(CLUB, holds)], stated: "" }, made, |cx| {
        cx.no_family_holds_maps();
        test(cx)
    });
}

fn function(name: &str, [line, end]: [u32; 2], locals: &str, calls: &str) -> String {
    let locals = if locals.is_empty() { String::new() } else { format!(r#","localTypes":[{locals}]"#) };
    format!(r#"{{"name":"{name}","line":{line},"endLine":{end},"params":[],"calls":[{calls}]{locals}}}"#)
}

fn call(name: &str, line: u32) -> String {
    format!(r#"{{"name":"{name}","target":null,"line":{line},"kind":"internal"}}"#)
}

fn functions(rows: &[String]) -> String {
    format!(r#""functions":[{}]"#, rows.join(","))
}

#[test]
fn a_shape_has_the_parts_that_the_run_has_as_texts() {
    with_file(
        &functions(&[function("play", [1, 9], "", &call("league.garage.Bay", 5)), function("league", [11, 12], "", ""), function("Bay", [13, 14], "", "")]),
        |cx| {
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
        },
    );
}

#[test]
fn a_name_that_the_run_makes_is_asked_for_by_its_text() {
    with_file(&functions(&[function("PlayMatch", [1, 9], "", "")]), |cx| {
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
        let call = call(name, 5).replace(r#""kind":"internal""#, &format!(r#""kind":"internal"{more}"#));
        let mut found = Ok(false);
        with_file(&functions(&[function("play", [1, 9], "", &call), function("warm", [11, 12], "", "")]), |cx| {
            let site = cx.site(CLUB, "play", 5);
            found = cx.names_nothing_declared(site.call, cx.shape(site.name));
        });
        found
    };
    assert_eq!(nothing("engine.cool", ""), Ok(true));
    assert_eq!(nothing("engine.Warm", ""), Ok(false), "in lower case");
    assert_eq!(nothing("cool", ""), Ok(false), "no dotted one");
    assert_eq!(nothing("engine.cool", r#","via":"garage""#), Ok(false));
    assert_eq!(nothing("engine.cool", r#","via":"""#), Ok(true), "an empty text is false");
    assert_eq!(nothing("engine.cool", r#","moduleMember":true"#), Ok(false));
    assert_eq!(nothing("engine.cool<Car>", ""), Err(Stop::Outside(("symbol-linker", 12839))));
}

/// What `record_call` gives for the call on line 5, or on line 25 of the code of the file itself.
fn recorded(name: &str, locals: [&str; 2], also: &[String]) -> Res<Recorded> {
    let mut rows = vec![function("play", [3, 9], locals[0], &call(name, 5)), function("<setup>", [1, 1], locals[1], "")];
    rows.extend_from_slice(also);
    let mut found = Ok(Recorded::NoRecord);
    with_file(&functions(&rows), |cx| {
        let site = cx.site(CLUB, "play", 5);
        found = cx.record_call(site, cx.shape(site.name));
    });
    found
}

fn local(name: &str, from: &str) -> String {
    format!(r#"{{"name":"{name}","type":"","from":"{from}"}}"#)
}

#[test]
fn a_record_is_that_of_the_innermost_scope_with_a_local_of_the_name() {
    let (garages, other) = (local("garages[]", "openGarage()"), local("garages", "openGarage()"));
    assert_eq!(recorded("garages[].park", [&garages, ""], &[]), Ok(Recorded::NoLink), "no import brings the factory");
    assert_eq!(recorded("garages[].park", ["", &garages], &[]), Ok(Recorded::NoLink), "the code of the file holds it");
    assert_eq!(recorded("garages[].park", [&other, &other], &[]), Ok(Recorded::NoRecord));
    assert_eq!(recorded("garages.park", [&garages, ""], &[]), Ok(Recorded::NoRecord), "a call on no record");
    let around = function("season", [2, 10], &garages, "");
    assert_eq!(recorded("garages[].park", ["", ""], &[around]), Err(Stop::Outside(("symbol-linker", 12531))));
}

#[test]
fn a_local_can_hold_a_member_of_a_record() {
    let locals = [local("bay", "garages[].bays"), local("garages[]", "openGarage()")].join(",");
    assert_eq!(recorded("bay.park", [&locals, ""], &[]), Ok(Recorded::NoLink));
    assert_eq!(recorded("bay.park\\nagain", [&locals, ""], &[]), Err(Stop::Outside(("symbol-linker", 12549))), "`.` ends at a line end");
    let typed = locals.replacen(r#""type":"""#, r#""type":"Bay""#, 1);
    assert_eq!(recorded("bay.park", [&typed, ""], &[]), Ok(Recorded::NoRecord), "a local with a type is no record's");
}
